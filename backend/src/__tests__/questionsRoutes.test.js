// Real integration tests for /api/questions routes (/providers, /generate, POST /, GET /)
// including null/non-string edge cases, ownership/member gates, math `<`/`>` preservation,
// invalid ObjectIds, and answer/status stripping for students.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import questionRoutes from '../routes/questions.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/questions', questionRoutes)

const makeUser = (role, overrides = {}) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Password1!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date(),
  ...overrides
})

const auth = (u) => ({ Authorization: `Bearer ${generateToken(u._id)}` })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'questionsRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  await Promise.all([
    User.deleteMany({}),
    Room.deleteMany({}),
    RoomMember.deleteMany({}),
    Question.deleteMany({})
  ])
})

describe('GET /api/questions/providers & POST /api/questions/generate', () => {
  it('lists providers for authenticated users and rejects unauthenticated callers', async () => {
    expect((await request(app).get('/api/questions/providers')).status).toBe(401)
    const student = await makeUser('student')
    const res = await request(app).get('/api/questions/providers').set(auth(student))
    expect(res.status).toBe(200)
    expect(Array.isArray(res.body.providers)).toBe(true)
  })

  it('rejects null, empty, whitespace, and non-string transcripts with 400 (never 500)', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    expect((await request(app).post('/api/questions/generate').set(auth(student)).send({ transcript: 'some text' })).status).toBe(403)

    for (const payload of [
      {},
      { transcript: null },
      { transcript: '' },
      { transcript: '   ' },
      { transcript: 12345 },
      { transcript: ['array transcript'] }
    ]) {
      const res = await request(app).post('/api/questions/generate').set(auth(teacher)).send(payload)
      expect(res.status).toBe(400)
    }
  })
})

describe('POST /api/questions', () => {
  it('enforces auth, approved teacher, ownership, required fields, and invalid ObjectId handling', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Q Room', teacher: t1._id })

    const valid = {
      roomId: String(room._id),
      type: 'MCQ',
      question: '2+2?',
      options: [{ text: '4', isCorrect: true }, { text: '5', isCorrect: false }]
    }

    expect((await request(app).post('/api/questions').send(valid)).status).toBe(401)
    expect((await request(app).post('/api/questions').set(auth(student)).send(valid)).status).toBe(403)
    expect((await request(app).post('/api/questions').set(auth(t2)).send(valid)).status).toBe(403)

    for (const bad of [
      {},
      { ...valid, roomId: null },
      { ...valid, type: null },
      { ...valid, question: null },
      { ...valid, options: null },
      { ...valid, type: 'ESSAY' },
      { ...valid, roomId: 'not-an-id' }
    ]) {
      const res = await request(app).post('/api/questions').set(auth(t1)).send(bad)
      expect(res.status).toBe(400)
    }

    const missingRoom = await request(app).post('/api/questions').set(auth(t1)).send({
      ...valid,
      roomId: String(new mongoose.Types.ObjectId())
    })
    expect(missingRoom.status).toBe(404)
  })

  it('preserves mathematical `<` and `>` comparisons and code generics in question text and options', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'Math/CS', teacher: teacher._id })

    const text = 'If x < 5 and y > 3, what is List<String> size vs x < y?'
    const res = await request(app).post('/api/questions').set(auth(teacher)).send({
      roomId: String(room._id),
      type: 'MCQ',
      question: text,
      options: [
        { text: 'x < y && y > 3', isCorrect: true },
        { text: 'x > y && y < 3', isCorrect: false }
      ],
      explanation: 'Because 0 < x < 5 and y > 3'
    })
    expect(res.status).toBe(201)
    expect(res.body.question.question).toBe(text)
    expect(res.body.question.options[0].text).toBe('x < y && y > 3')
    expect(res.body.question.explanation).toBe('Because 0 < x < 5 and y > 3')
  })
})

describe('GET /api/questions', () => {
  it('validates roomId (missing/null/invalid), enforces membership, and strips answers & unapproved items for students', async () => {
    const teacher = await makeUser('teacher')
    const member = await makeUser('student')
    const outsider = await makeUser('student')
    const room = await Room.create({ name: 'Read Q', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: member._id })

    await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Live Q', status: 'approved',
      options: [{ text: 'Yes', isCorrect: true }, { text: 'No', isCorrect: false }],
      explanation: 'Secret rationale'
    })
    await Question.create({
      roomId: room._id, type: 'TF', question: 'Draft Q', status: 'pending',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })

    expect((await request(app).get('/api/questions').set(auth(teacher))).status).toBe(400)
    expect((await request(app).get('/api/questions?roomId=not-an-id').set(auth(teacher))).status).toBe(400)
    expect((await request(app).get(`/api/questions?roomId=${room._id}`).set(auth(outsider))).status).toBe(403)

    const sRes = await request(app).get(`/api/questions?roomId=${room._id}`).set(auth(member))
    expect(sRes.status).toBe(200)
    expect(sRes.body.questions).toHaveLength(1)
    expect(sRes.body.questions[0].question).toBe('Live Q')
    expect(sRes.body.questions[0]).not.toHaveProperty('explanation')
    expect(sRes.body.questions[0].options.every((o) => !('isCorrect' in o))).toBe(true)
  })
})
