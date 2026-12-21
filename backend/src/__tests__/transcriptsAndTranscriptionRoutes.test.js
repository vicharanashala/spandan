// Real integration tests for /api/transcripts and /api/transcription routes (auth, ownership,
// falsy segmentIndex=0 handling, null/missing fields, invalid ObjectIds, and upstream proxy errors).
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Transcript from '../models/Transcript.js'
import transcriptRoutes from '../routes/transcripts.js'
import transcriptionRoutes from '../routes/transcription.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/transcripts', transcriptRoutes)
app.use('/api/transcription', transcriptionRoutes)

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
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'transcriptsRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  jest.restoreAllMocks()
  await Promise.all([User.deleteMany({}), Room.deleteMany({}), RoomMember.deleteMany({}), Transcript.deleteMany({})])
})

describe('/api/transcripts', () => {
  it('requires auth, room ownership for POST, and validates null/missing/invalid inputs', async () => {
    expect((await request(app).post('/api/transcripts').send({})).status).toBe(401)

    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const s = await makeUser('student')
    const room = await Room.create({ name: 'T Room', teacher: t1._id })
    await RoomMember.create({ roomId: room._id, studentId: s._id })

    for (const payload of [
      {},
      { roomId: null, segmentIndex: 1, text: 'hello' },
      { roomId: String(room._id), segmentIndex: null, text: 'hello' },
      { roomId: String(room._id), segmentIndex: 1, text: null },
      { roomId: String(room._id), segmentIndex: 1, text: '' },
      { roomId: String(room._id), text: 'hello' }
    ]) {
      const res = await request(app).post('/api/transcripts').set(auth(t1)).send(payload)
      expect(res.status).toBe(400)
    }

    expect((await request(app).post('/api/transcripts').set(auth(t1)).send({ roomId: 'bad-id', segmentIndex: 1, text: 'hi' })).status).toBe(400)
    expect((await request(app).post('/api/transcripts').set(auth(t1)).send({ roomId: String(new mongoose.Types.ObjectId()), segmentIndex: 1, text: 'hi' })).status).toBe(404)
    expect((await request(app).post('/api/transcripts').set(auth(t2)).send({ roomId: String(room._id), segmentIndex: 1, text: 'hi' })).status).toBe(403)
    expect((await request(app).post('/api/transcripts').set(auth(s)).send({ roomId: String(room._id), segmentIndex: 1, text: 'hi' })).status).toBe(403)

    // segmentIndex = 0 (falsy number) must succeed and save
    const zeroSeg = await request(app).post('/api/transcripts').set(auth(t1)).send({
      roomId: String(room._id),
      segmentIndex: 0,
      text: 'Opening remarks about databases',
      source: 'paste'
    })
    expect(zeroSeg.status).toBe(201)
    expect(zeroSeg.body.transcript.segmentIndex).toBe(0)
    expect(zeroSeg.body.transcript.source).toBe('paste')
  })

  it('allows owner and room members to read transcripts, blocks outsiders, and handles bad IDs cleanly', async () => {
    const t = await makeUser('teacher')
    const member = await makeUser('student')
    const outsider = await makeUser('student')
    const room = await Room.create({ name: 'T Room', teacher: t._id })
    await RoomMember.create({ roomId: room._id, studentId: member._id })
    await Transcript.create({ roomId: room._id, segmentIndex: 1, teacherId: t._id, text: 'Segment one', wordCount: 2 })

    expect((await request(app).get(`/api/transcripts/room/${room._id}`).set(auth(t))).status).toBe(200)
    const mRes = await request(app).get(`/api/transcripts/room/${room._id}`).set(auth(member))
    expect(mRes.status).toBe(200)
    expect(mRes.body.transcripts).toHaveLength(1)

    expect((await request(app).get(`/api/transcripts/room/${room._id}`).set(auth(outsider))).status).toBe(403)
    expect((await request(app).get(`/api/transcripts/room/${new mongoose.Types.ObjectId()}`).set(auth(t))).status).toBe(404)
    expect((await request(app).get('/api/transcripts/room/not-an-id').set(auth(t))).status).toBe(400)

    expect((await request(app).get(`/api/transcripts/${room._id}/1`).set(auth(member))).status).toBe(200)
    expect((await request(app).get(`/api/transcripts/${room._id}/99`).set(auth(member))).status).toBe(404)
    expect((await request(app).get('/api/transcripts/not-an-id/1').set(auth(t))).status).toBe(400)
  })
})

describe('/api/transcription', () => {
  it('enforces auth/approved-teacher, rejects missing/null audio, and handles upstream failure/timeout', async () => {
    const student = await makeUser('student')
    const pendingTeacher = await makeUser('teacher', { teacherApprovalStatus: 'pending' })
    const teacher = await makeUser('teacher')

    expect((await request(app).get('/api/transcription/status')).status).toBe(401)
    expect((await request(app).post('/api/transcription/transcribe').set(auth(student)).send({ audio: 'abc' })).status).toBe(403)
    expect((await request(app).post('/api/transcription/transcribe').set(auth(pendingTeacher)).send({ audio: 'abc' })).status).toBe(401)

    for (const payload of [{}, { audio: null }, { audio: '' }]) {
      const res = await request(app).post('/api/transcription/transcribe').set(auth(teacher)).send(payload)
      expect(res.status).toBe(400)
    }

    jest.spyOn(global, 'fetch').mockResolvedValueOnce({
      status: 200,
      json: async () => ({ loaded: true, model: 'base' })
    })
    const statusOk = await request(app).get('/api/transcription/status').set(auth(teacher))
    expect(statusOk.status).toBe(200)
    expect(statusOk.body).toEqual({ status: 'ready', model: 'base' })

    const err = new Error('Timed out')
    err.name = 'TimeoutError'
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(err)
    const timeoutRes = await request(app).post('/api/transcription/transcribe').set(auth(teacher)).send({ audio: 'data' })
    expect(timeoutRes.status).toBe(502)
  })
})
