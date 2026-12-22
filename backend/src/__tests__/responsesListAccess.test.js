// GET /api/responses returns rows with the populated question INCLUDING its correct options. A student
// who answered the live poll could call it for their own row and read the answer key while the poll was
// still open. The list is now for the room-owning teacher only.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default
const Question = require('../models/Question.js').default
const Response = require('../models/Response.js').default
const responseRoutes = require('../routes/responses.js').default

const app = express()
app.use(express.json())
app.use('/api/responses', responseRoutes)

const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
let owner, otherTeacher, student, room

describe('GET /api/responses (response list) access', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'responsesListAccessTest' })
    owner = await User.create({ ...base, name: 'Owner', email: 'owner@example.com', password: 'Teacher1!x', role: 'teacher' })
    otherTeacher = await User.create({ ...base, name: 'Other', email: 'other@example.com', password: 'Teacher1!x', role: 'teacher' })
    student = await User.create({ ...base, name: 'Student', email: 'student@example.com', password: 'Student1!x', role: 'student' })
    room = await Room.create({ name: 'Live room', code: 'LIVE11', teacher: owner._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const q = await Question.create({ roomId: room._id, type: 'MCQ', question: 'Live poll?', status: 'approved', explanation: 'Because B', options: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: true }] })
    await Room.updateOne({ _id: room._id }, { currentQuestion: q._id }) // poll still live
    await Response.create({ roomId: room._id, questionId: q._id, studentId: student._id, selectedOption: 0, selectedOptions: [0], isCorrect: false, points: 0 })
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  const get = (tok, qs = '') => request(app).get(`/api/responses?roomId=${room._id}${qs}`).set('Authorization', 'Bearer ' + tok)

  it('a student who answered the live poll cannot read its answer key here', async () => {
    const res = await get(tokenFor(student))
    expect(res.status).toBe(403)
    expect(JSON.stringify(res.body)).not.toContain('isCorrect')
    expect(JSON.stringify(res.body)).not.toContain('Because B')
  })

  it('a student cannot read it even when asking for their own id', async () => {
    expect((await get(tokenFor(student), `&studentId=${student._id}`)).status).toBe(403)
  })

  it('another teacher is refused', async () => {
    expect((await get(tokenFor(otherTeacher))).status).toBe(403)
  })

  it('the room-owning teacher still gets the list (and can narrow to one student)', async () => {
    const all = await get(tokenFor(owner))
    expect(all.status).toBe(200)
    expect(all.body.responses).toHaveLength(1)
    const one = await get(tokenFor(owner), `&studentId=${student._id}`)
    expect(one.status).toBe(200)
    expect(one.body.responses).toHaveLength(1)
  })
})
