// Real integration tests for /api/rooms routes (CRUD, join by code, student active/history,
// room update validation & partial settings preservation, ending, and cascade delete).
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import QuestionReview from '../models/QuestionReview.js'
import Response from '../models/Response.js'
import Transcript from '../models/Transcript.js'
import roomRoutes from '../routes/rooms.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const ioEmit = jest.fn()
const app = express()
app.use(express.json())
app.set('io', { to: () => ({ emit: ioEmit }) })
app.use('/api/rooms', roomRoutes)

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
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'roomsRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  ioEmit.mockClear()
  await Promise.all([
    User.deleteMany({}),
    Room.deleteMany({}),
    RoomMember.deleteMany({}),
    Question.deleteMany({}),
    QuestionReview.deleteMany({}),
    Response.deleteMany({}),
    Transcript.deleteMany({})
  ])
})

describe('POST /api/rooms', () => {
  it('requires auth and approved teacher role', async () => {
    expect((await request(app).post('/api/rooms').send({ name: 'Physics' })).status).toBe(401)
    const student = await makeUser('student')
    const pendingTeacher = await makeUser('teacher', { teacherApprovalStatus: 'pending' })
    expect((await request(app).post('/api/rooms').set(auth(student)).send({ name: 'Physics' })).status).toBe(403)
    expect((await request(app).post('/api/rooms').set(auth(pendingTeacher)).send({ name: 'Physics' })).status).toBe(401)
  })

  it('rejects null, empty, non-string, or out-of-range settings', async () => {
    const teacher = await makeUser('teacher')
    for (const body of [
      {},
      { name: null },
      { name: '' },
      { name: '   ' },
      { name: 123 },
      { name: 'Physics', settings: null },
      { name: 'Physics', settings: { mode: 'invalid-mode' } }
    ]) {
      const res = await request(app).post('/api/rooms').set(auth(teacher)).send(body)
      expect(res.status).toBe(400)
    }
  })

  it('creates rooms in normal, video, and meeting modes with 6-char join code', async () => {
    const teacher = await makeUser('teacher')
    for (const mode of ['normal', 'video', 'meeting']) {
      const res = await request(app).post('/api/rooms').set(auth(teacher)).send({
        name: `Room ${mode}`,
        settings: { mode, ...(mode === 'video' ? { videoUrl: 'https://youtu.be/dQw4w9WgXcQ' } : {}) }
      })
      expect(res.status).toBe(201)
      expect(res.body.room.code).toMatch(/^[A-Z0-9]{6}$/)
      expect(res.body.room.settings.mode).toBe(mode)
    }
  })
})

describe('GET /api/rooms & GET /api/rooms/:id', () => {
  it('lists only owning teacher rooms, paginates cleanly, and handles bad page/limit params', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const student = await makeUser('student')
    await Room.create({ name: 'T1-A', teacher: t1._id })
    await Room.create({ name: 'T1-B', teacher: t1._id })
    await Room.create({ name: 'T2-A', teacher: t2._id })

    expect((await request(app).get('/api/rooms').set(auth(student))).status).toBe(403)

    const res = await request(app).get('/api/rooms?page=-5&limit=abc').set(auth(t1))
    expect(res.status).toBe(200)
    expect(res.body.rooms).toHaveLength(2)
    expect(res.body.pagination.total).toBe(2)
    expect(res.body.pagination.page).toBe(1)
  })

  it('enforces owner/member access on GET /api/rooms/:id and returns 400 on invalid ObjectId (not 500)', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const sMember = await makeUser('student')
    const sOutsider = await makeUser('student')
    const room = await Room.create({ name: 'Bio', teacher: t1._id })
    await RoomMember.create({ roomId: room._id, studentId: sMember._id })

    expect((await request(app).get(`/api/rooms/${room._id}`).set(auth(t1))).status).toBe(200)
    expect((await request(app).get(`/api/rooms/${room._id}`).set(auth(sMember))).status).toBe(200)
    expect((await request(app).get(`/api/rooms/${room._id}`).set(auth(t2))).status).toBe(403)
    expect((await request(app).get(`/api/rooms/${room._id}`).set(auth(sOutsider))).status).toBe(403)
    expect((await request(app).get(`/api/rooms/${new mongoose.Types.ObjectId()}`).set(auth(t1))).status).toBe(404)

    const invalid = await request(app).get('/api/rooms/not-an-objectid').set(auth(t1))
    expect(invalid.status).toBe(400)
  })
})

describe('GET /api/rooms/join/:code, /student/active, & /student/room-history', () => {
  it('allows idempotent student join by code, blocks teachers and ended rooms, and handles unknown codes', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const active = await Room.create({ name: 'Active', teacher: teacher._id })
    const ended = await Room.create({ name: 'Ended', teacher: teacher._id, isActive: false, endedAt: new Date() })

    expect((await request(app).get(`/api/rooms/join/${active.code}`).set(auth(teacher))).status).toBe(403)
    expect((await request(app).get('/api/rooms/join/NOPE99').set(auth(student))).status).toBe(404)
    expect((await request(app).get(`/api/rooms/join/${ended.code}`).set(auth(student))).status).toBe(400)

    const j1 = await request(app).get(`/api/rooms/join/${active.code.toLowerCase()}`).set(auth(student))
    const j2 = await request(app).get(`/api/rooms/join/${active.code}`).set(auth(student))
    expect(j1.status).toBe(200)
    expect(j2.status).toBe(200)
    expect(await RoomMember.countDocuments({ roomId: active._id, studentId: student._id })).toBe(1)
  })

  it('counts ONLY approved questions in student room-history (excluding pending and rejected)', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'History', teacher: teacher._id, isActive: false, endedAt: new Date() })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    await Question.create({
      roomId: room._id, type: 'TF', question: 'Approved?', status: 'approved',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    await Question.create({
      roomId: room._id, type: 'TF', question: 'Pending?', status: 'pending',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    await Question.create({
      roomId: room._id, type: 'TF', question: 'Rejected?', status: 'rejected',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })

    const res = await request(app).get('/api/rooms/student/room-history').set(auth(student))
    expect(res.status).toBe(200)
    expect(res.body.rooms).toHaveLength(1)
    expect(res.body.rooms[0].questionCount).toBe(1)
  })
})

describe('PUT /api/rooms/:id & DELETE /api/rooms/:id', () => {
  it('blocks non-owners, rejects invalid ObjectIds with 400, and validates settings', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const room = await Room.create({ name: 'Owned', teacher: t1._id })

    expect((await request(app).put(`/api/rooms/${room._id}`).set(auth(t2)).send({ isActive: false })).status).toBe(403)
    expect((await request(app).put('/api/rooms/bad-id').set(auth(t1)).send({ isActive: false })).status).toBe(400)
    expect((await request(app).put(`/api/rooms/${room._id}`).set(auth(t1)).send({ settings: { segmentTime: 0 } })).status).toBe(400)
    expect((await request(app).put(`/api/rooms/${room._id}`).set(auth(t1)).send({ settings: { mode: null } })).status).toBe(400)
  })

  it('ignores non-whitelisted fields (teacher, code) and preserves existing settings on partial updates', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const room = await Room.create({
      name: 'Meeting Room',
      teacher: t1._id,
      settings: { mode: 'meeting', videoUrl: 'https://youtu.be/abc12345678', points: 250, timeToAnswer: 45, segmentTime: 4 }
    })
    const originalCode = room.code

    const res = await request(app).put(`/api/rooms/${room._id}`).set(auth(t1)).send({
      teacher: String(t2._id),
      code: 'HACKED',
      settings: { anonymousLeaderboard: true }
    })
    expect(res.status).toBe(200)

    const updated = await Room.findById(room._id).lean()
    expect(String(updated.teacher)).toBe(String(t1._id))
    expect(updated.code).toBe(originalCode)
    expect(updated.settings.anonymousLeaderboard).toBe(true)
    expect(updated.settings.mode).toBe('meeting')
    expect(updated.settings.points).toBe(250)
    expect(updated.settings.segmentTime).toBe(4)
  })

  it('prevents reactivating an ended room and emits room:ended when closing', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'Closing', teacher: teacher._id })

    const endRes = await request(app).put(`/api/rooms/${room._id}`).set(auth(teacher)).send({
      isActive: false,
      endedAt: new Date().toISOString()
    })
    expect(endRes.status).toBe(200)
    expect(ioEmit).toHaveBeenCalledWith('room:ended', expect.objectContaining({ roomId: room._id }))

    const reopenRes = await request(app).put(`/api/rooms/${room._id}`).set(auth(teacher)).send({ isActive: true })
    expect(reopenRes.status).toBe(400)
  })

  it('enforces owner-only delete, returns 400 on bad ObjectId, and cascades child records', async () => {
    const t1 = await makeUser('teacher')
    const t2 = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'DeleteMe', teacher: t1._id })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const q = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Q', status: 'approved',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }]
    })
    await Response.create({ roomId: room._id, questionId: q._id, studentId: student._id, selectedOption: 0, isCorrect: true, responseTime: 3, points: 100 })
    await Transcript.create({ roomId: room._id, segmentIndex: 1, teacherId: t1._id, text: 'Hello' })
    await QuestionReview.create({
      roomId: room._id, teacherId: t1._id, decision: 'rejected', batchId: 'b1', position: 0, source: 'segment',
      generated: { type: 'MCQ', question: 'G', options: [{ text: 'A', isCorrect: true }], explanation: '' }
    })

    expect((await request(app).delete('/api/rooms/bad-id').set(auth(t1))).status).toBe(400)
    expect((await request(app).delete(`/api/rooms/${room._id}`).set(auth(t2))).status).toBe(403)

    const del = await request(app).delete(`/api/rooms/${room._id}`).set(auth(t1))
    expect(del.status).toBe(200)
    expect(await Room.countDocuments({ _id: room._id })).toBe(0)
    expect(await RoomMember.countDocuments({ roomId: room._id })).toBe(0)
    expect(await Question.countDocuments({ roomId: room._id })).toBe(0)
    expect(await Response.countDocuments({ roomId: room._id })).toBe(0)
    expect(await Transcript.countDocuments({ roomId: room._id })).toBe(0)
    expect(await QuestionReview.countDocuments({ roomId: room._id })).toBe(0)
  })
})
