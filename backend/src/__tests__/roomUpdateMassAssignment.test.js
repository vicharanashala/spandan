// PUT /rooms/:id used to $set the raw request body: the owning teacher could change `teacher`, `code`,
// `currentQuestion`, reopen an ended room with endedAt: null, or bypass the settings validation with a
// dotted key ("settings.difficulty"). Only the validated fields are applied now.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const roomRoutes = require('../routes/rooms.js').default

const app = express()
app.use(express.json())
app.set('io', { to: () => ({ emit: () => {} }) })
app.use('/api/rooms', roomRoutes)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
let owner, other, tok
const put = (id, body) => request(app).put(`/api/rooms/${id}`).set('Authorization', 'Bearer ' + tok).send(body)
const reload = (id) => Room.findById(id).lean()

describe('PUT /rooms/:id applies only validated fields', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'roomUpdateMassAssignmentTest' })
    owner = await User.create({ ...base, name: 'Owner', email: 'owner@example.com', password: 'Teacher1!x', role: 'teacher' })
    other = await User.create({ ...base, name: 'Other', email: 'other@example.com', password: 'Teacher1!x', role: 'teacher' })
    tok = tokenFor(owner)
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  it('ignores teacher / code / currentQuestion / name and dotted settings keys', async () => {
    const room = await Room.create({ name: 'Live', code: 'LIVE21', teacher: owner._id })
    const res = await put(room._id, {
      teacher: String(other._id), code: 'HACK01', currentQuestion: String(new mongoose.Types.ObjectId()), name: 'Renamed',
      'settings.difficulty': 'brutal', 'settings.questionProvider': 'llama'
    })
    expect(res.status).toBe(200)
    const after = await reload(room._id)
    expect(String(after.teacher)).toBe(String(owner._id))
    expect(after.code).toBe('LIVE21')
    expect(after.currentQuestion ?? null).toBeNull()
    expect(after.name).toBe('Live')
    expect(after.settings.difficulty).toBe('medium')
    expect(after.settings.questionProvider).toBe('minimax')
  })

  it('cannot reopen an ended room (endedAt: null or isActive: true)', async () => {
    const endedAt = new Date()
    const room = await Room.create({ name: 'Ended', code: 'ENDE21', teacher: owner._id, isActive: false, endedAt })
    expect((await put(room._id, { endedAt: null })).status).toBe(400)
    expect((await put(room._id, { isActive: true })).status).toBe(400)
    const after = await reload(room._id)
    expect(after.endedAt).toEqual(endedAt)
    expect(after.isActive).toBe(false)
  })

  it('normal use still works: full settings save keeps every setting, End Room ends it', async () => {
    const room = await Room.create({ name: 'Normal', code: 'NORM21', teacher: owner._id })
    const settings = { ...(await reload(room._id)).settings }
    const saved = await put(room._id, { settings: { ...settings, difficulty: 'hard', classChime: false, questionTypeMix: { MCQ: 20, TF: 50, MSQ: 30 } } })
    expect(saved.status).toBe(200)
    let after = await reload(room._id)
    expect(after.settings.difficulty).toBe('hard')
    expect(after.settings.classChime).toBe(false)
    expect(after.settings.segmentTime).toBe(10)
    expect(after.settings.questionsPerSegment).toBe(5)
    expect(after.settings.questionTypeMix).toEqual({ MCQ: 20, TF: 50, MSQ: 30 })

    const ended = await put(room._id, { isActive: false, endedAt: new Date().toISOString() })
    expect(ended.status).toBe(200)
    after = await reload(room._id)
    expect(after.isActive).toBe(false)
    expect(after.endedAt).toBeTruthy()
  })
})
