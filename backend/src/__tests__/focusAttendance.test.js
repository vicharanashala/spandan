// Focus & Attendance HUD backend tests: schema validation, bounded attendance metrics,
// owner-only GET /api/rooms/:id/attendance endpoint, and conditional CSV export columns.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import roomRoutes from '../routes/rooms.js'
import responseRoutes from '../routes/responses.js'
import { authenticate, generateToken, clearUserCache } from '../middleware/auth.js'
import { createRoomSchema, roomSettingsSchema } from '../middleware/validation.js'
import { computeAttendanceMetrics, recordAttendanceTick, getRoomAttendanceSummary } from '../services/attendanceService.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/rooms', roomRoutes)
app.use('/api/responses', authenticate, responseRoutes)

const makeUser = (role) => User.create({
  name: `Focus ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})

const auth = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'focusAttendanceTest' })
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

describe('focusHud validation schemas', () => {
  it('accepts valid Focus HUD room creation and settings updates', () => {
    const created = createRoomSchema.parse({
      name: 'OS Lecture',
      settings: { mode: 'normal', focusHudEnabled: true, classDurationMinutes: 60, attendanceQualifyPercent: 75 }
    })
    expect(created.settings.focusHudEnabled).toBe(true)
    expect(created.settings.classDurationMinutes).toBe(60)

    const updated = roomSettingsSchema.parse({
      focusHudEnabled: true,
      classDurationMinutes: 90,
      attendanceQualifyPercent: 80
    })
    expect(updated.classDurationMinutes).toBe(90)
    expect(updated.attendanceQualifyPercent).toBe(80)
  })

  it('rejects out-of-range duration or qualify threshold', () => {
    expect(() => roomSettingsSchema.parse({ classDurationMinutes: 2 })).toThrow()
    expect(() => roomSettingsSchema.parse({ classDurationMinutes: 500 })).toThrow()
    expect(() => roomSettingsSchema.parse({ attendanceQualifyPercent: 5 })).toThrow()
    expect(() => roomSettingsSchema.parse({ attendanceQualifyPercent: 105 })).toThrow()
  })
})

describe('computeAttendanceMetrics', () => {
  it('clamps forged durations and calculates qualification accurately', () => {
    const bounded = computeAttendanceMetrics({
      totalSeconds: 999999,
      attentiveSeconds: 800000,
      focusStatus: 'attentive',
      qualifyPercent: 75,
      maxElapsedSeconds: 600
    })
    expect(bounded.totalAttendedSeconds).toBe(600)
    expect(bounded.activeAttentiveSeconds).toBe(600)
    expect(bounded.attendanceScore).toBe(100)
    expect(bounded.isQualified).toBe(true)

    const low = computeAttendanceMetrics({
      totalSeconds: 100,
      attentiveSeconds: 50,
      focusStatus: 'paused',
      qualifyPercent: 75,
      maxElapsedSeconds: 1000
    })
    expect(low.attendanceScore).toBe(50)
    expect(low.isQualified).toBe(false)
    expect(low.focusStatus).toBe('paused')
  })

  it('sanitizes negative values and unknown status strings', () => {
    const m = computeAttendanceMetrics({
      totalSeconds: -10,
      attentiveSeconds: 50,
      focusStatus: 'hacked'
    })
    expect(m.totalAttendedSeconds).toBe(0)
    expect(m.activeAttentiveSeconds).toBe(0)
    expect(m.attendanceScore).toBe(100)
    expect(m.focusStatus).toBe('attentive')
  })
})

describe('recordAttendanceTick & GET /api/rooms/:id/attendance', () => {
  it('records attendance only when focusHudEnabled is true and exposes summary only to room owner', async () => {
    const teacher = await makeUser('teacher')
    const otherTeacher = await makeUser('teacher')
    const student = await makeUser('student')

    const room = await Room.create({
      name: 'Networks 101',
      teacher: teacher._id,
      code: 'NET101',
      settings: { focusHudEnabled: true, classDurationMinutes: 60, attendanceQualifyPercent: 75 }
    })
    await RoomMember.create({ roomId: room._id, studentId: student._id })

    const recorded = await recordAttendanceTick({
      room,
      studentId: student._id,
      totalSeconds: 50,
      attentiveSeconds: 45,
      focusStatus: 'attentive'
    })
    expect(recorded.attendanceScore).toBe(90)
    expect(recorded.isQualified).toBe(true)

    // Student cannot fetch room attendance summary
    const stuRes = await request(app)
      .get(`/api/rooms/${room._id}/attendance`)
      .set(auth(student))
    expect(stuRes.status).toBe(403)

    // Non-owner teacher cannot fetch room attendance summary
    const otherRes = await request(app)
      .get(`/api/rooms/${room._id}/attendance`)
      .set(auth(otherTeacher))
    expect(otherRes.status).toBe(403)

    // Owner teacher gets live summary + student breakdown (without emails)
    const ownerRes = await request(app)
      .get(`/api/rooms/${room._id}/attendance`)
      .set(auth(teacher))
    expect(ownerRes.status).toBe(200)
    expect(ownerRes.body.enabled).toBe(true)
    expect(ownerRes.body.summary.attentiveCount).toBe(1)
    expect(ownerRes.body.summary.averageScore).toBe(90)
    expect(ownerRes.body.students).toHaveLength(1)
    expect(ownerRes.body.students[0].name).toBe(student.name)
    expect(ownerRes.body.students[0].email).toBeUndefined()
  })

  it('ignores ticks when focusHudEnabled is false or room has ended', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const disabledRoom = await Room.create({
      name: 'Standard Room',
      teacher: teacher._id,
      code: 'STD001',
      settings: { focusHudEnabled: false }
    })
    await RoomMember.create({ roomId: disabledRoom._id, studentId: student._id })

    const res = await recordAttendanceTick({
      room: disabledRoom,
      studentId: student._id,
      totalSeconds: 40,
      attentiveSeconds: 20,
      focusStatus: 'paused'
    })
    expect(res).toBeNull()

    const summary = await getRoomAttendanceSummary(disabledRoom._id)
    expect(summary.summary.totalTracked).toBe(1)
    expect(summary.students[0].attendanceScore).toBe(100)
  })
})

describe('CSV export attendance columns', () => {
  it('adds attendance and attentive_mins columns only when focusHudEnabled is true', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')

    const makeSession = async (code, focusHudEnabled) => {
      const room = await Room.create({
        name: `Room ${code}`,
        teacher: teacher._id,
        code,
        isActive: false,
        endedAt: new Date(),
        settings: { focusHudEnabled }
      })
      await RoomMember.create({
        roomId: room._id,
        studentId: student._id,
        totalAttendedSeconds: 3600,
        activeAttentiveSeconds: 3000,
        attendanceScore: 83,
        isQualified: true
      })
      const q = await Question.create({
        roomId: room._id,
        type: 'TF',
        question: 'TCP is connection-oriented.',
        options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
        status: 'approved',
        points: 100
      })
      await Response.create({
        roomId: room._id,
        questionId: q._id,
        studentId: student._id,
        selectedOption: 0,
        selectedOptions: [0],
        isCorrect: true,
        responseTime: 3,
        points: 95
      })
      return room
    }

    const focusRoom = await makeSession('FOC101', true)
    const legacyRoom = await makeSession('LEG101', false)

    const focusCsv = await request(app)
      .get(`/api/responses/room/${focusRoom._id}/export`)
      .set(auth(teacher))
    expect(focusCsv.status).toBe(200)
    expect(focusCsv.text).toContain('student,email,attendance,attentive_mins,points,rank,correct,accuracy,Q1')
    expect(focusCsv.text).toContain('83%,50,95,1,1/1,1.00,✓')

    const legacyCsv = await request(app)
      .get(`/api/responses/room/${legacyRoom._id}/export`)
      .set(auth(teacher))
    expect(legacyCsv.status).toBe(200)
    expect(legacyCsv.text).toContain('student,email,points,rank,correct,accuracy,Q1')
    expect(legacyCsv.text).not.toContain('attentive_mins')
  })
})
