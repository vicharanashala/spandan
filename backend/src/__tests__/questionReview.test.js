// Teacher review log for AI-generated questions: approvals are logged by POST /api/questions (with the
// generated original, the stored final version and what changed), rejections and skips by
// POST /api/questions/reviews. Runs the real routes + middleware against the in-memory MongoDB from the
// jest-mongodb preset.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import Question from '../models/Question.js'
import QuestionReview from '../models/QuestionReview.js'
import questionRoutes from '../routes/questions.js'
import { computeChanges, toSnapshot } from '../services/questionReviewService.js'
import { deleteRoom } from '../services/roomService.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/questions', questionRoutes)

const makeUser = (role) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})
const auth = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })
const makeRoom = (teacher) => Room.create({ name: 'Review room', teacher: teacher._id, code: 'R' + Math.random().toString(36).slice(2, 7).toUpperCase() })

const generated = () => ({
  type: 'MCQ',
  question: 'Which normal form removes partial dependencies?',
  options: [{ text: '1NF', isCorrect: true }, { text: '2NF', isCorrect: false }, { text: '3NF', isCorrect: false }],
  explanation: '2NF removes partial dependencies on a composite key.',
  timeToAnswer: 30, points: 100, segmentIndex: 2
})
const approveBody = (roomId, q, review) => ({
  roomId: String(roomId), type: q.type, question: q.question, options: q.options, explanation: q.explanation,
  segmentIndex: q.segmentIndex, timeToAnswer: 30, points: 100, status: 'approved', review
})
const meta = (overrides = {}) => ({ generated: generated(), batchId: 'batch-1', position: 0, source: 'segment', segmentIndex: 2, ...overrides })

// The approval log is written after the response goes out, so wait for it.
const waitForReview = async (filter) => {
  for (let i = 0; i < 50; i++) {
    const doc = await QuestionReview.findOne(filter).lean()
    if (doc) return doc
    await new Promise((r) => setTimeout(r, 20))
  }
  return null
}

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'questionReviewTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  await Promise.all([User.deleteMany({}), Room.deleteMany({}), Question.deleteMany({}), QuestionReview.deleteMany({})])
})

describe('computeChanges', () => {
  const snap = (q) => toSnapshot({ ...generated(), ...q })

  it('reports no change for an unedited question', () => {
    expect(computeChanges(snap({}), snap({}))).toEqual({
      edited: false,
      changes: { question: false, optionText: false, correctAnswer: false, optionCount: false, type: false }
    })
  })

  it('flags reworded question text only', () => {
    const r = computeChanges(snap({}), snap({ question: 'Which normal form removes PARTIAL dependencies?' }))
    expect(r.edited).toBe(true)
    expect(r.changes).toEqual({ question: true, optionText: false, correctAnswer: false, optionCount: false, type: false })
  })

  it('flags a corrected answer key without an option-text change', () => {
    const fixed = [{ text: '1NF', isCorrect: false }, { text: '2NF', isCorrect: true }, { text: '3NF', isCorrect: false }]
    const r = computeChanges(snap({}), snap({ options: fixed }))
    expect(r.changes.correctAnswer).toBe(true)
    expect(r.changes.optionText).toBe(false)
  })

  it('flags an added option and a type change', () => {
    const more = [...generated().options, { text: 'BCNF', isCorrect: false }]
    const r = computeChanges(snap({}), snap({ type: 'MSQ', options: more }))
    expect(r.changes).toMatchObject({ optionCount: true, optionText: true, type: true })
  })

  it('ignores whitespace-only differences', () => {
    expect(computeChanges(snap({}), snap({ question: '  Which normal form removes partial dependencies? ' })).edited).toBe(false)
  })
})

describe('POST /api/questions with review metadata', () => {
  it('logs an unedited approval linked to the stored question', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const res = await request(app).post('/api/questions').set(auth(teacher)).send(approveBody(room._id, generated(), meta()))
    expect(res.status).toBe(201)

    const log = await waitForReview({ questionId: res.body.question._id })
    expect(log).toMatchObject({ decision: 'approved', edited: false, source: 'segment', segmentIndex: 2, batchId: 'batch-1', position: 0 })
    expect(String(log.teacherId)).toBe(String(teacher._id))
    expect(log.final.question).toBe(generated().question)
  })

  it('logs an edited approval with the original, the final version and what changed', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const edited = { ...generated(), question: 'Which normal form removes PARTIAL dependencies?',
      options: [{ text: '1NF', isCorrect: false }, { text: '2NF', isCorrect: true }, { text: '3NF', isCorrect: false }] }
    const res = await request(app).post('/api/questions').set(auth(teacher)).send(approveBody(room._id, edited, meta()))

    const log = await waitForReview({ questionId: res.body.question._id })
    expect(log.edited).toBe(true)
    expect(log.changes).toEqual({ question: true, optionText: false, correctAnswer: true, optionCount: false, type: false })
    expect(log.generated.question).toBe(generated().question)
    expect(log.generated.options[0].isCorrect).toBe(true)
    expect(log.final.question).toBe(edited.question)
    expect(log.final.options[1].isCorrect).toBe(true)
  })

  it('does not log a manually created question (no review metadata)', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const res = await request(app).post('/api/questions').set(auth(teacher)).send(approveBody(room._id, generated()))
    expect(res.status).toBe(201)
    await new Promise((r) => setTimeout(r, 100))
    expect(await QuestionReview.countDocuments({})).toBe(0)
  })

  it('still creates the question when the review metadata is unusable', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const res = await request(app).post('/api/questions').set(auth(teacher)).send(approveBody(room._id, generated(), { generated: 'nonsense' }))
    expect(res.status).toBe(201)
    expect(await Question.countDocuments({})).toBe(1)
    await new Promise((r) => setTimeout(r, 100))
    expect(await QuestionReview.countDocuments({})).toBe(0)
  })
})

describe('POST /api/questions/reviews', () => {
  it('logs rejected and skipped questions with their originals, outside the Question collection', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const res = await request(app).post('/api/questions/reviews').set(auth(teacher)).send({
      roomId: String(room._id),
      entries: [
        { ...meta({ position: 1 }), decision: 'rejected' },
        { ...meta({ position: 2, source: 'paste', segmentIndex: -1 }), decision: 'skipped' }
      ]
    })
    expect(res.status).toBe(201)
    expect(res.body.logged).toBe(2)

    const logs = await QuestionReview.find({}).sort({ position: 1 }).lean()
    expect(logs.map((l) => l.decision)).toEqual(['rejected', 'skipped'])
    expect(logs[0].generated.question).toBe(generated().question)
    expect(logs[0].generated.options).toHaveLength(3)
    expect(logs[0].final).toBeNull()
    expect(logs[0].questionId).toBeNull()
    expect(logs[1]).toMatchObject({ source: 'paste', segmentIndex: -1 })
    expect(await Question.countDocuments({})).toBe(0)
  })

  it('strips HTML from logged text', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    await request(app).post('/api/questions/reviews').set(auth(teacher)).send({
      roomId: String(room._id),
      entries: [{ ...meta({ generated: { ...generated(), question: 'What is <b>2NF</b>?<script>x()</script>' } }), decision: 'rejected' }]
    })
    expect((await QuestionReview.findOne({}).lean()).generated.question).toBe('What is 2NF?x()')
  })

  it('drops entries with an unknown decision or no usable original', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const res = await request(app).post('/api/questions/reviews').set(auth(teacher)).send({
      roomId: String(room._id),
      entries: [
        { ...meta(), decision: 'approved' },
        { ...meta({ generated: { type: 'ESSAY', question: 'x', options: [] } }), decision: 'rejected' },
        { ...meta({ batchId: '' }), decision: 'rejected' },
        { ...meta(), decision: 'rejected' }
      ]
    })
    expect(res.body.logged).toBe(1)
  })

  it('only lets the room owner log', async () => {
    const owner = await makeUser('teacher')
    const other = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await makeRoom(owner)
    const body = { roomId: String(room._id), entries: [{ ...meta(), decision: 'rejected' }] }
    expect((await request(app).post('/api/questions/reviews').set(auth(other)).send(body)).status).toBe(403)
    expect((await request(app).post('/api/questions/reviews').set(auth(student)).send(body)).status).toBe(403)
    expect((await request(app).post('/api/questions/reviews').send(body)).status).toBe(401)
    expect(await QuestionReview.countDocuments({})).toBe(0)
  })

  it('rejects an empty or oversized batch', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    const send = (entries) => request(app).post('/api/questions/reviews').set(auth(teacher)).send({ roomId: String(room._id), entries })
    expect((await send([])).status).toBe(400)
    expect((await send(Array.from({ length: 51 }, () => ({ ...meta(), decision: 'skipped' })))).status).toBe(400)
  })
})

describe('room deletion', () => {
  it('removes the room\'s review log with it', async () => {
    const teacher = await makeUser('teacher')
    const room = await makeRoom(teacher)
    await request(app).post('/api/questions/reviews').set(auth(teacher))
      .send({ roomId: String(room._id), entries: [{ ...meta(), decision: 'rejected' }] })
    expect(await QuestionReview.countDocuments({ roomId: room._id })).toBe(1)
    await deleteRoom(room._id)
    expect(await QuestionReview.countDocuments({ roomId: room._id })).toBe(0)
  })
})
