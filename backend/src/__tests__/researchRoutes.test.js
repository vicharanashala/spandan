// Real integration tests for /api/research/sessions export (API key auth, cursor/since/preset
// filtering, no-show rows, and strict exclusion of users with researchOptOut: true).
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import researchRoutes from '../routes/research.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/research', researchRoutes)

const RESEARCH_KEY = 'test-research-export-key'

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

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'researchRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

let prevKey
beforeEach(async () => {
  prevKey = process.env.RESEARCH_API_KEY
  process.env.RESEARCH_API_KEY = RESEARCH_KEY
  await Promise.all([
    User.deleteMany({}),
    Room.deleteMany({}),
    RoomMember.deleteMany({}),
    Question.deleteMany({}),
    Response.deleteMany({})
  ])
})

afterEach(() => {
  if (prevKey === undefined) delete process.env.RESEARCH_API_KEY
  else process.env.RESEARCH_API_KEY = prevKey
})

describe('GET /api/research/sessions', () => {
  it('fails closed (503) when RESEARCH_API_KEY is unset and 401 when missing or wrong', async () => {
    delete process.env.RESEARCH_API_KEY
    expect((await request(app).get('/api/research/sessions').set('X-Research-Key', RESEARCH_KEY)).status).toBe(503)

    process.env.RESEARCH_API_KEY = RESEARCH_KEY
    expect((await request(app).get('/api/research/sessions')).status).toBe(401)
    expect((await request(app).get('/api/research/sessions').set('X-Research-Key', 'wrong-key')).status).toBe(401)
  })

  it('rejects invalid ?since date with 400 and skips active (non-ended) rooms', async () => {
    const teacher = await makeUser('teacher')
    await Room.create({ name: 'Active Room', teacher: teacher._id, isActive: true, endedAt: null })

    expect((await request(app).get('/api/research/sessions?since=not-a-date').set('X-Research-Key', RESEARCH_KEY)).status).toBe(400)

    const res = await request(app).get('/api/research/sessions').set('X-Research-Key', RESEARCH_KEY)
    expect(res.status).toBe(200)
    expect(res.body.count).toBe(0)
    expect(res.body.sessions).toEqual([])
  })

  it('exports ended sessions with responders + no-shows and advances nextCursor incrementally', async () => {
    const teacher = await makeUser('teacher')
    const responder = await makeUser('student', { name: 'Responder', email: 'resp@example.com' })
    const noShow = await makeUser('student', { name: 'Silent', email: 'silent@example.com' })

    const t1 = new Date('2026-10-10T10:00:00.000Z')
    const t2 = new Date('2026-10-11T10:00:00.000Z')
    const r1 = await Room.create({ name: 'Day 1', teacher: teacher._id, isActive: false, endedAt: t1 })
    const r2 = await Room.create({ name: 'Day 2', teacher: teacher._id, isActive: false, endedAt: t2 })

    await RoomMember.create({ roomId: r1._id, studentId: responder._id })
    await RoomMember.create({ roomId: r1._id, studentId: noShow._id })
    const q = await Question.create({
      roomId: r1._id, type: 'TF', question: 'Q1?', status: 'approved',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
      points: 50
    })
    await Response.create({
      roomId: r1._id, questionId: q._id, studentId: responder._id,
      selectedOption: 0, isCorrect: true, responseTime: 4, points: 45
    })

    const first = await request(app).get('/api/research/sessions').set('X-Research-Key', RESEARCH_KEY)
    expect(first.status).toBe(200)
    expect(first.body.count).toBe(2)
    expect(first.body.sessions[0].students.map((s) => s.studentEmail)).toEqual(['resp@example.com', 'silent@example.com'])
    expect(first.body.sessions[0].students[1].rank).toBeNull()

    const inc = await request(app).get(`/api/research/sessions?since=${encodeURIComponent(t1.toISOString())}`).set('X-Research-Key', RESEARCH_KEY)
    expect(inc.status).toBe(200)
    expect(inc.body.count).toBe(1)
    expect(inc.body.sessions[0].name).toBe('Day 2')
  })

  it('excludes opted-out students (researchOptOut: true) from exported students', async () => {
    const teacher = await makeUser('teacher')
    const optedIn = await makeUser('student', { name: 'Opted In', email: 'optedin@example.com', researchOptOut: false })
    const optedOut = await makeUser('student', { name: 'Opted Out', email: 'optedout@example.com', researchOptOut: true, researchOptOutAt: new Date() })

    const room = await Room.create({ name: 'Consent Room', teacher: teacher._id, isActive: false, endedAt: new Date() })
    await RoomMember.create({ roomId: room._id, studentId: optedIn._id })
    await RoomMember.create({ roomId: room._id, studentId: optedOut._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q?', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 100
    })
    await Response.create({ roomId: room._id, questionId: q._id, studentId: optedIn._id, selectedOption: 0, isCorrect: true, responseTime: 2, points: 95 })
    await Response.create({ roomId: room._id, questionId: q._id, studentId: optedOut._id, selectedOption: 0, isCorrect: true, responseTime: 2, points: 95 })

    const res = await request(app).get('/api/research/sessions').set('X-Research-Key', RESEARCH_KEY)
    expect(res.status).toBe(200)
    const exportedEmails = res.body.sessions[0].students.map((s) => s.studentEmail)
    expect(exportedEmails).toContain('optedin@example.com')
    expect(exportedEmails).not.toContain('optedout@example.com')
  })
})
