import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import research from '../routes/research.js'
import Room from '../models/Room.js'
import User from '../models/User.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import { buildSnapshot } from '../services/resultsSnapshot.js'

const app = express()
app.use('/research', research)
const originalKey = process.env.RESEARCH_API_KEY
const id = () => new mongoose.Types.ObjectId()
const roomId = id()
const questionId = id()
const [included, excluded, silent, withdrawn, missing] = Array.from({ length: 5 }, id)

beforeAll(async () => {
  process.env.RESEARCH_API_KEY = 'local-test-key'
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'researchConsentTest' })
  await Room.collection.insertOne({ _id: roomId, name: 'Test', endedAt: new Date() })
  await Question.collection.insertOne({ _id: questionId, roomId, status: 'approved',
    question: 'Example', type: 'TF', options: [], points: 100, createdAt: new Date() })
  await User.collection.insertMany([
  {
    _id: included,
    name: 'Legacy',
    email: 'legacy@example.com'
  },
  {
    _id: excluded,
    name: 'Private',
    email: 'private@example.com',
    researchOptOut: true
  },
  {
    _id: silent,
    name: 'Silent',
    email: 'silent@example.com',
    researchOptOut: false
  },
  {
    _id: withdrawn,
    name: 'Withdrawn',
    email: 'withdrawn@example.com',
    researchOptOut: true
  }
])
  await RoomMember.collection.insertMany([included, silent, withdrawn, missing].map(studentId => ({ roomId, studentId })))
  // The top scorer answered but is no longer on the roster.
  await Response.collection.insertMany([excluded, included].map((studentId, i) => ({
    roomId, questionId, studentId, points: i ? 0 : 100, isCorrect: !i, selectedOption: i
  })))
})

afterAll(async () => {
  if (originalKey === undefined) delete process.env.RESEARCH_API_KEY
  else process.env.RESEARCH_API_KEY = originalKey

  await Promise.all([
    Response.deleteMany({ roomId }),
    RoomMember.deleteMany({ roomId }),
    Question.deleteMany({ roomId }),
    Room.deleteOne({ _id: roomId }),
    User.deleteMany({
      _id: { $in: [included, excluded, silent, withdrawn] }
    })
  ])

  await mongoose.disconnect()
})

async function exportSession() {
  const { body } = await request(app).get('/research/sessions').set('X-Research-Key', 'local-test-key').expect(200)
  expect(body.count).toBe(1)
  expect(body.nextCursor).toBe(body.sessions[0].endedAt)
  return body.sessions[0]
}

it('filters responders and silent members, recomputes ranks and rates, and leaves classroom scores intact', async () => {
  const session = await exportSession()
  expect(session.students.map(s => s.studentName)).toEqual(['Legacy', 'Silent'])
  expect(session.students[0]).toMatchObject({ rank: 1, answers: { Q1: 'incorrect' } })
  expect(session.students[1]).toMatchObject({ rank: null, answers: { Q1: null } })
  expect(session.questions[0]).toMatchObject({ responses: 1, correctPct: 0 })
  expect(JSON.stringify(session)).not.toContain('researchOptOut')
  const snapshot = await buildSnapshot(String(roomId))
  expect(snapshot.leaderboard.map(s => s.rank)).toEqual([1, 2])
  expect(snapshot.stats.totalResponses).toBe(2)
})

it('rechecks preferences on every pull, including full withdrawal and re-entry', async () => {
  try {
    await User.updateMany(
      { _id: { $in: [included, excluded, silent, withdrawn] } },
      { $set: { researchOptOut: true } }
    )
    const empty = await exportSession()
    expect(empty.students).toEqual([])
    expect(empty.questions[0]).toMatchObject({ responses: 0, correctPct: null })
    await User.updateOne({ _id: excluded }, { $set: { researchOptOut: false } })
    const restored = await exportSession()
    expect(restored.students.map(s => s.studentName)).toEqual(['Private'])
    expect(restored.questions[0]).toMatchObject({ responses: 1, correctPct: 100 })
  } finally {
    await User.updateOne({ _id: excluded }, { $set: { researchOptOut: true } })
    await User.updateOne({ _id: included }, { $unset: { researchOptOut: 1 } })
    await User.updateOne({ _id: silent }, { $set: { researchOptOut: false } })
  }
})
