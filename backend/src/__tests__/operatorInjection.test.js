// NoSQL operator injection on ids. `GET /questions?roomId[$gte]=<own room id>` used to pass the owner
// check on the caller's own room and then list every later room's questions WITH answers; an array
// (?roomId=a&roomId=b) did the same through Mongoose's implicit $in. Now: any $-key in body/query is
// refused (rejectOperatorKeys) and ids must be single 24-hex strings (isObjectIdString).
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const { rejectOperatorKeys, hasOperatorKey, isObjectIdString } = require('../middleware/noOperators.js')
const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default
const Question = require('../models/Question.js').default
const questionRoutes = require('../routes/questions.js').default
const responseRoutes = require('../routes/responses.js').default

const app = express()
app.use(express.json())
app.use('/api/', rejectOperatorKeys)
app.use('/api/questions', questionRoutes)
app.use('/api/responses', responseRoutes)

const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
let teacherA, teacherB, student, roomA, roomB, tA, tS

describe('operator injection on ids', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'operatorInjectionTest' })
    teacherA = await User.create({ ...base, name: 'Teacher A', email: 'a@example.com', password: 'Teacher1!x', role: 'teacher' })
    teacherB = await User.create({ ...base, name: 'Teacher B', email: 'b@example.com', password: 'Teacher1!x', role: 'teacher' })
    student = await User.create({ ...base, name: 'Student S', email: 's@example.com', password: 'Student1!x', role: 'student' })
    roomA = await Room.create({ name: 'A room', code: 'AROOM1', teacher: teacherA._id }) // created first: smaller _id
    roomB = await Room.create({ name: 'B room', code: 'BROOM1', teacher: teacherB._id })
    await RoomMember.create({ roomId: roomA._id, studentId: student._id })
    const q = (roomId, text, status) => ({ roomId, type: 'MCQ', question: text, status, options: [{ text: 'Right', isCorrect: true }, { text: 'Wrong', isCorrect: false }] })
    await Question.create([q(roomA._id, 'A question', 'approved'), q(roomB._id, 'B SECRET approved', 'approved'), q(roomB._id, 'B SECRET pending', 'pending')])
    tA = tokenFor(teacherA); tS = tokenFor(student)
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  const get = (path, tok) => request(app).get(path).set('Authorization', 'Bearer ' + tok)
  const leaksB = (res) => JSON.stringify(res.body).includes('B SECRET')

  it.each([
    ['$gte on own room id', () => `/api/questions?roomId[$gte]=${roomA._id}`],
    ['$in with own + other room', () => `/api/questions?roomId[$in][]=${roomA._id}&roomId[$in][]=${roomB._id}`],
    ['array of own + other room', () => `/api/questions?roomId=${roomA._id}&roomId=${roomB._id}`]
  ])('teacher A cannot list teacher B\'s questions (%s)', async (_label, path) => {
    const res = await get(path(), tA)
    expect(res.status).toBe(400)
    expect(leaksB(res)).toBe(false)
  })

  it('student cannot list questions of rooms they never joined ($ne)', async () => {
    const res = await get('/api/questions?roomId[$ne]=000000000000000000000000', tS)
    expect(res.status).toBe(400)
    expect(leaksB(res)).toBe(false)
  })

  it.each([
    ['$gte', () => `/api/responses?roomId[$gte]=${roomA._id}`],
    ['array', () => `/api/responses?roomId=${roomA._id}&roomId=${roomB._id}`],
    ['studentId object', () => `/api/responses?roomId=${roomA._id}&studentId[$ne]=x`]
  ])('responses listing refuses %s', async (_label, path) => {
    expect((await get(path(), tA)).status).toBe(400)
  })

  it('answer submit refuses object ids in the body', async () => {
    const res = await request(app).post('/api/responses').set('Authorization', 'Bearer ' + tS)
      .send({ roomId: { $ne: null }, questionId: { $ne: null }, selectedOptions: [0], responseTime: 1 })
    expect(res.status).toBe(400)
  })

  it('normal use still works: own room 200, other room 403, student gets approved questions without answers', async () => {
    const own = await get(`/api/questions?roomId=${roomA._id}`, tA)
    expect(own.status).toBe(200)
    expect(own.body.questions.map(q => q.question)).toEqual(['A question'])

    expect((await get(`/api/questions?roomId=${roomB._id}`, tA)).status).toBe(403)

    const stu = await get(`/api/questions?roomId=${roomA._id}`, tS)
    expect(stu.status).toBe(200)
    expect(stu.body.questions).toHaveLength(1)
    expect(JSON.stringify(stu.body)).not.toContain('isCorrect')
  })
})

describe('helpers', () => {
  it('hasOperatorKey: $-keys at any depth, but $ in values is fine', () => {
    expect(hasOperatorKey({ roomId: { $gte: 'x' } })).toBe(true)
    expect(hasOperatorKey({ a: [{ b: { $where: '1' } }] })).toBe(true)
    expect(hasOperatorKey({ question: 'Costs $5?', options: [{ text: '$10' }] })).toBe(false)
    expect(hasOperatorKey(undefined)).toBe(false)
  })
  it('isObjectIdString: one 24-hex string only', () => {
    expect(isObjectIdString('64b7f0c2a1b2c3d4e5f60718')).toBe(true)
    expect(isObjectIdString(['64b7f0c2a1b2c3d4e5f60718'])).toBe(false)
    expect(isObjectIdString({ $gte: '64b7f0c2a1b2c3d4e5f60718' })).toBe(false)
    expect(isObjectIdString('abc')).toBe(false)
  })
})
