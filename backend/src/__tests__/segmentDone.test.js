// A batch's LAST question has no next launch to supersede it, so the live-poll pointer
// (room.currentQuestion) would otherwise stay on it forever — see setLiveQuestion's "never cleared,
// only overwritten by the next launch" comment in index.js. POST /responses/leaderboard/:id/segment-done
// is the one place the frontend reliably calls exactly once whenever a review pop-up closes (see the
// approvalPopupWasOpenRef watcher in RoomDetailPage.jsx), so it also closes out the live question the
// same way a supersede would: grace period on it, then clear the pointer.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const Question = require('../models/Question.js').default
const RoomMember = require('../models/RoomMember.js').default

const app = express()
app.use(express.json())
app.use('/api/responses', require('../middleware/auth.js').authenticate, require('../routes/responses.js').default)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const as = (u) => ({
  get: (p) => request(app).get(p).set('Authorization', 'Bearer ' + tokenFor(u)),
  post: (p, b) => request(app).post(p).set('Authorization', 'Bearer ' + tokenFor(u)).send(b)
})

let n = 0
describe('segment-done closes out the batch\'s last live question', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'segmentDoneTest' })
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  it('reveals a student\'s pending result and clears room.currentQuestion', async () => {
    const teacher = await User.create({ ...base, name: 'Teacher', email: `t${++n}@x.com`, password: 'password123', role: 'teacher' })
    const student = await User.create({ ...base, name: 'Student', email: `s${n}@x.com`, password: 'password123', role: 'student' })
    const room = await Room.create({ name: 'R' + n, code: `SEG${String(n).padStart(3, '0')}`, teacher: teacher._id })
    const question = await Question.create({
      roomId: room._id, type: 'TF', question: 'Q?', status: 'approved', timeToAnswer: 30, points: 100,
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    // Simulate what the socket layer's setLiveQuestion does on launch (no socket server in this harness).
    await Room.updateOne({ _id: room._id }, { $set: { currentQuestion: question._id } })
    await RoomMember.create({ roomId: room._id, studentId: student._id })

    const submit = await as(student).post('/api/responses', {
      roomId: String(room._id), questionId: String(question._id), selectedOptions: [0], responseTime: 10
    })
    expect(submit.status).toBe(201)

    const before = await as(teacher).get(`/api/responses/room/${room._id}/student/${student._id}`)
    const beforeQ = before.body.questions.find(q => q._id === String(question._id))
    expect(beforeQ.resultPending).toBe(true)
    expect(beforeQ.isCorrect).toBeUndefined()

    const done = await as(teacher).post(`/api/responses/leaderboard/${room._id}/segment-done`)
    expect(done.status).toBe(202)

    const roomAfter = await Room.findById(room._id)
    expect(roomAfter.currentQuestion).toBeNull()
    const questionAfter = await Question.findById(question._id)
    expect(questionAfter.closeAt).not.toBeNull()

    const after = await as(teacher).get(`/api/responses/room/${room._id}/student/${student._id}`)
    const afterQ = after.body.questions.find(q => q._id === String(question._id))
    expect(afterQ.resultPending).toBeUndefined()
    expect(afterQ.isCorrect).toBe(true)
  })

  it('is a no-op when there is no live question (e.g. called twice in a row)', async () => {
    const teacher = await User.create({ ...base, name: 'TeacherTwo', email: `t${++n}@x.com`, password: 'password123', role: 'teacher' })
    const room = await Room.create({ name: 'R' + n, code: `SEG${String(n).padStart(3, '0')}`, teacher: teacher._id })
    const first = await as(teacher).post(`/api/responses/leaderboard/${room._id}/segment-done`)
    expect(first.status).toBe(202)
    const second = await as(teacher).post(`/api/responses/leaderboard/${room._id}/segment-done`)
    expect(second.status).toBe(202)
  })
})
