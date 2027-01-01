// Integration tests for POST /api/responses: verifies input/ObjectId/selectedOptions validation
// before DB queries, out-of-range index blocking, and cross-room question ownership enforcement.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import responseRoutes from '../routes/responses.js'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/responses', responseRoutes)

const makeUser = (role) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Password1!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})

const authHeader = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })

const makeLiveQuestion = (room, overrides = {}) => Question.create({
  roomId: room._id,
  type: 'MCQ',
  question: 'Which HTTP status indicates bad input?',
  options: [
    { text: '200', isCorrect: false },
    { text: '400', isCorrect: true },
    { text: '500', isCorrect: false }
  ],
  status: 'approved',
  points: 100,
  timeToAnswer: 30,
  ...overrides
})

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'responseSubmissionTest' })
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

describe('POST /api/responses — cross-room & input validation', () => {
  it('blocks submitting a question from Room B into Room A even when the student is a member of Room A', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')

    const roomA = await Room.create({ name: 'Room A', teacher: teacher._id, code: 'ROOMA1' })
    const roomB = await Room.create({ name: 'Room B', teacher: teacher._id, code: 'ROOMB1' })
    await RoomMember.create({ roomId: roomA._id, studentId: student._id })

    const questionA = await makeLiveQuestion(roomA)
    const questionB = await makeLiveQuestion(roomB, {
      points: 500,
      closeAt: new Date(Date.now() + 60000)
    })
    roomA.currentQuestion = questionA._id
    roomB.currentQuestion = questionB._id
    await Promise.all([roomA.save(), roomB.save()])

    const res = await request(app)
      .post('/api/responses')
      .set(authHeader(student))
      .send({
        roomId: String(roomA._id),
        questionId: String(questionB._id),
        selectedOptions: [1],
        responseTime: 2
      })

    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/does not belong to this room/i)
    expect(await Response.countDocuments({})).toBe(0)
  })

  it('returns 400 cleanly for missing fields, malformed IDs, and invalid/empty selectedOptions without 500 CastError/ValidationError', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Room A', teacher: teacher._id, code: 'ROOMA2' })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const question = await makeLiveQuestion(room)
    room.currentQuestion = question._id
    await room.save()

    const badPayloads = [
      {},
      { roomId: 'not-an-id', questionId: String(question._id), selectedOptions: [1] },
      { roomId: '123456789012', questionId: String(question._id), selectedOptions: [1] },
      { roomId: String(room._id), questionId: { $ne: '' }, selectedOptions: [1] },
      { roomId: String(room._id), questionId: String(question._id), selectedOptions: [] },
      { roomId: String(room._id), questionId: String(question._id), selectedOptions: ['1'] },
      { roomId: String(room._id), questionId: String(question._id), selectedOptions: [-1] },
      { roomId: String(room._id), questionId: String(question._id), selectedOptions: [1.5] },
      { roomId: String(room._id), questionId: String(question._id), selectedOptions: [9] }
    ]

    for (const payload of badPayloads) {
      const res = await request(app)
        .post('/api/responses')
        .set(authHeader(student))
        .send(payload)

      expect(res.status).toBe(400)
    }

    expect(await Response.countDocuments({})).toBe(0)
  })

  it('rejects non-member students with 403 and accepts a valid same-room response with 201', async () => {
    const teacher = await makeUser('teacher')
    const member = await makeUser('student')
    const outsider = await makeUser('student')

    const room = await Room.create({ name: 'Live Room', teacher: teacher._id, code: 'ROOMA3' })
    await RoomMember.create({ roomId: room._id, studentId: member._id })
    const question = await makeLiveQuestion(room)
    room.currentQuestion = question._id
    await room.save()

    const denied = await request(app)
      .post('/api/responses')
      .set(authHeader(outsider))
      .send({ roomId: String(room._id), questionId: String(question._id), selectedOptions: [1], responseTime: 1 })
    expect(denied.status).toBe(403)

    const ok = await request(app)
      .post('/api/responses')
      .set(authHeader(member))
      .send({ roomId: String(room._id), questionId: String(question._id), selectedOptions: [1], responseTime: 2 })
    expect(ok.status).toBe(201)
    expect(ok.body.success).toBe(true)
    expect(ok.body.response).not.toHaveProperty('isCorrect')
    expect(ok.body.response).not.toHaveProperty('points')

    const saved = await Response.findOne({ roomId: room._id, questionId: question._id, studentId: member._id })
    expect(saved).not.toBeNull()
    expect(saved.isCorrect).toBe(true)
    expect(saved.points).toBeGreaterThan(0)

    const duplicate = await request(app)
      .post('/api/responses')
      .set(authHeader(member))
      .send({ roomId: String(room._id), questionId: String(question._id), selectedOptions: [1], responseTime: 2 })
    expect(duplicate.status).toBe(409)
  })
})
