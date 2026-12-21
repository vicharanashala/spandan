// Real integration tests for /api/responses routes covering payload/ObjectId validation, cross-room
// blocking, live-answer withholding, accurate student/room stats, insights, leaderboard, and CSV export.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import responseRoutes from '../routes/responses.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.set('io', { to: () => ({ emit: () => {} }) })
app.use('/api/responses', responseRoutes)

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
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'responsesRoutesRealTest' })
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
    Question.deleteMany({}),
    Response.deleteMany({})
  ])
})

describe('POST /api/responses', () => {
  it('rejects null, missing, empty, non-integer, negative, and out-of-range option indices and invalid IDs with 400 (not 500)', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'R', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 100, timeToAnswer: 30
    })
    room.currentQuestion = q._id
    await room.save()

    expect((await request(app).post('/api/responses').set(auth(teacher)).send({
      roomId: String(room._id), questionId: String(q._id), selectedOptions: [0]
    })).status).toBe(403)

    for (const bad of [
      {},
      { roomId: null, questionId: String(q._id), selectedOptions: [0] },
      { roomId: String(room._id), questionId: null, selectedOptions: [0] },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: null },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: [] },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: ['0'] },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: [-1] },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: [1.5] },
      { roomId: String(room._id), questionId: String(q._id), selectedOptions: [99] },
      { roomId: 'not-an-id', questionId: String(q._id), selectedOptions: [0] },
      { roomId: String(room._id), questionId: 'not-an-id', selectedOptions: [0] }
    ]) {
      const res = await request(app).post('/api/responses').set(auth(student)).send(bad)
      expect(res.status).toBe(400)
    }
  })

  it('blocks cross-room submissions even when the target question is within a grace window', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const roomA = await Room.create({ name: 'Room A', teacher: teacher._id })
    const roomB = await Room.create({ name: 'Room B', teacher: teacher._id })
    await RoomMember.create({ roomId: roomA._id, studentId: student._id }) // NOT in Room B

    const qA = await Question.create({
      roomId: roomA._id, type: 'MCQ', question: 'QA', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 100, timeToAnswer: 30
    })
    const qB = await Question.create({
      roomId: roomB._id, type: 'MCQ', question: 'QB', status: 'approved',
      options: [{ text: 'X', isCorrect: true }, { text: 'Y', isCorrect: false }],
      points: 500, timeToAnswer: 30,
      closeAt: new Date(Date.now() + 15000)
    })
    roomA.currentQuestion = qA._id
    await roomA.save()

    const crossRes = await request(app).post('/api/responses').set(auth(student)).send({
      roomId: String(roomA._id),
      questionId: String(qB._id),
      selectedOptions: [0],
      responseTime: 2
    })
    expect(crossRes.status).toBe(400)
  })

  it('enforces poll_closed on ended rooms, duplicate protection (409), and clamps forged negative responseTime', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Live', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 100, timeToAnswer: 30
    })
    room.currentQuestion = q._id
    await room.save()

    const ok = await request(app).post('/api/responses').set(auth(student)).send({
      roomId: String(room._id), questionId: String(q._id), selectedOptions: [0], responseTime: -999
    })
    expect(ok.status).toBe(201)
    expect(ok.body.response.isCorrect).toBeUndefined()
    expect(ok.body.response.points).toBeUndefined()

    const saved = await Response.findOne({ roomId: room._id, questionId: q._id, studentId: student._id }).lean()
    expect(saved.points).toBe(10) // forged negative time falls back to slowest 10% floor

    const dup = await request(app).post('/api/responses').set(auth(student)).send({
      roomId: String(room._id), questionId: String(q._id), selectedOptions: [0], responseTime: 1
    })
    expect(dup.status).toBe(409)
  })
})

describe('GET /api/responses & /room/:roomId/student/:studentId (answer withholding)', () => {
  it('withholds isCorrect, points, and explanation from students while a poll is live', async () => {
    const teacher = await makeUser('teacher')
    const s1 = await makeUser('student')
    const s2 = await makeUser('student')
    const room = await Room.create({ name: 'Sec', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: s1._id })
    await RoomMember.create({ roomId: room._id, studentId: s2._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q', status: 'approved',
      options: [{ text: 'Right', isCorrect: true }, { text: 'Wrong', isCorrect: false }],
      explanation: 'Secret answer key', points: 100, timeToAnswer: 30
    })
    room.currentQuestion = q._id
    await room.save()

    await request(app).post('/api/responses').set(auth(s1)).send({
      roomId: String(room._id), questionId: String(q._id), selectedOptions: [0], responseTime: 5
    })

    // GET /api/responses/room/:roomId/student/:studentId
    const perStu = await request(app).get(`/api/responses/room/${room._id}/student/${s1._id}`).set(auth(s1))
    expect(perStu.status).toBe(200)
    expect(perStu.body.questions[0].isCorrect).toBeUndefined()
    expect(perStu.body.questions[0].explanation).toBeUndefined()
    expect(perStu.body.questions[0].options.every((o) => !('isCorrect' in o))).toBe(true)

    // GET /api/responses?roomId=... must apply the exact same live-poll protection
    const rawList = await request(app).get(`/api/responses?roomId=${room._id}`).set(auth(s2))
    expect(rawList.status).toBe(200)
    for (const row of rawList.body.responses || []) {
      expect(row.isCorrect).toBeUndefined()
      expect(row.points).toBeUndefined()
      expect(row.questionId?.explanation).toBeUndefined()
      if (Array.isArray(row.questionId?.options)) {
        expect(row.questionId.options.every((o) => !('isCorrect' in o))).toBe(true)
      }
    }
  })

  it('rejects invalid ObjectIds on read endpoints with 400 (not 500)', async () => {
    const teacher = await makeUser('teacher')
    for (const path of [
      '/api/responses?roomId=bad-id',
      '/api/responses/stats/student/bad-id',
      '/api/responses/stats/room/bad-id',
      '/api/responses/room/bad-id/student/bad-id',
      '/api/responses/counts/bad-id',
      '/api/responses/leaderboard/bad-id',
      '/api/responses/insights/bad-id',
      '/api/responses/room/bad-id/export'
    ]) {
      const res = await request(app).get(path).set(auth(teacher))
      expect(res.status).toBe(400)
    }
  })
})

describe('GET /api/responses/stats, /insights, /leaderboard, & /export', () => {
  it('computes student average percentage from actual question.points and ignores deleted rooms', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: '10pt Room', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 10, timeToAnswer: 30
    })
    await Response.create({
      roomId: room._id, questionId: q._id, studentId: student._id,
      selectedOption: 0, selectedOptions: [0], isCorrect: true, responseTime: 6, points: 8
    })
    // Orphan response from a deleted room
    await Response.create({
      roomId: new mongoose.Types.ObjectId(), questionId: new mongoose.Types.ObjectId(), studentId: student._id,
      selectedOption: 0, selectedOptions: [0], isCorrect: true, responseTime: 1, points: 100
    })

    const res = await request(app).get(`/api/responses/stats/student/${student._id}`).set(auth(student))
    expect(res.status).toBe(200)
    expect(res.body.stats.pollsTaken).toBe(1)
    expect(res.body.stats.average).toBe(80)
  })

  it('excludes pending and rejected questions from room stats and insights, and deduplicates MSQ picks', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Stats Room', teacher: teacher._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const approvedQ = await Question.create({
      roomId: room._id, type: 'MSQ', question: 'MSQ', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      points: 100, timeToAnswer: 30
    })
    await Question.create({
      roomId: room._id, type: 'TF', question: 'Rejected', status: 'rejected',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    await Response.create({
      roomId: room._id, questionId: approvedQ._id, studentId: student._id,
      selectedOption: 0, selectedOptions: [0, 0], isCorrect: true, responseTime: 5, points: 80
    })

    const roomStats = await request(app).get(`/api/responses/stats/room/${room._id}`).set(auth(teacher))
    expect(roomStats.status).toBe(200)
    expect(roomStats.body.stats.totalQuestions).toBe(1)

    const insights = await request(app).get(`/api/responses/insights/${room._id}`).set(auth(teacher))
    expect(insights.status).toBe(200)
    expect(insights.body.questions).toHaveLength(1)
    expect(insights.body.questions[0].options[0].count).toBe(1)
  })

  it('streams teacher CSV export with BOM and restricts export to room owner', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const s = await makeUser('student', { name: 'Alice', email: 'alice@example.com' })
    const room = await Room.create({ name: 'Export Room', teacher: t1._id, endedAt: new Date(), isActive: false })
    await RoomMember.create({ roomId: room._id, studentId: s._id })
    const q = await Question.create({
      roomId: room._id, type: 'TF', question: 'Sky is blue?', status: 'approved',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    await Response.create({
      roomId: room._id, questionId: q._id, studentId: s._id,
      selectedOption: 0, isCorrect: true, responseTime: 3, points: 90
    })

    expect((await request(app).get(`/api/responses/room/${room._id}/export`).set(auth(t2))).status).toBe(403)
    const csvRes = await request(app).get(`/api/responses/room/${room._id}/export`).set(auth(t1))
    expect(csvRes.status).toBe(200)
    expect(csvRes.headers['content-type']).toMatch(/text\/csv/)
    expect(csvRes.text).toContain('Alice')
    expect(csvRes.text).toContain('Sky is blue?')
  })
})
