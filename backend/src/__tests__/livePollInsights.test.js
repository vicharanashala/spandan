import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import { jest } from '@jest/globals'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import responseRoutes from '../routes/responses.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'
import {
  DEFAULT_MISCONCEPTION_THRESHOLDS,
  computeLivePollInsights,
  getLivePollInsightsForRoom,
  emitTeacherLivePollInsights
} from '../services/livePollInsights.js'

const app = express()
app.use(express.json())
app.use('/api/responses', responseRoutes)

const makeUser = (role, extra = {}) => User.create({
  name: `Test ${role}`,
  email: `${role}-${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date(),
  ...extra
})

const authHeader = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })

const mcqQuestion = {
  _id: new mongoose.Types.ObjectId(),
  type: 'MCQ',
  question: 'Which HTTP status code indicates an unauthenticated request?',
  options: [
    { text: '401 Unauthorized', isCorrect: true },
    { text: '403 Forbidden', isCorrect: false },
    { text: '404 Not Found', isCorrect: false },
    { text: '500 Server Error', isCorrect: false }
  ]
}

const tfQuestion = {
  _id: new mongoose.Types.ObjectId(),
  type: 'TF',
  question: 'MongoDB compound indexes can serve queries on their leading prefix.',
  options: [
    { text: 'True', isCorrect: true },
    { text: 'False', isCorrect: false }
  ]
}

const msqQuestion = {
  _id: new mongoose.Types.ObjectId(),
  type: 'MSQ',
  question: 'Which of these are valid HTTP methods?',
  options: [
    { text: 'GET', isCorrect: true },
    { text: 'POST', isCorrect: true },
    { text: 'FETCH_ALL', isCorrect: false },
    { text: 'PUSH_IT', isCorrect: false }
  ]
}

const row = (optionIndex, isCorrect, count) => ({
  _id: { optionIndex, isCorrect },
  count
})

describe('computeLivePollInsights (pure calculation & thresholds)', () => {
  it('exposes the documented default thresholds', () => {
    expect(DEFAULT_MISCONCEPTION_THRESHOLDS).toEqual({
      minTotalResponses: 5,
      minIncorrectResponses: 3,
      minDominantDistractorPct: 50
    })
  })

  it('handles no responses without triggering an alert', () => {
    const res = computeLivePollInsights({ question: mcqQuestion, aggregatedRows: [] })
    expect(res.active).toBe(true)
    expect(res.supported).toBe(true)
    expect(res.totalResponses).toBe(0)
    expect(res.correctCount).toBe(0)
    expect(res.incorrectCount).toBe(0)
    expect(res.correctPercentage).toBe(0)
    expect(res.incorrectPercentage).toBe(0)
    expect(res.topIncorrectOption).toBeNull()
    expect(res.hasMisconceptionSignal).toBe(false)
    expect(res.signalReason).toBe('insufficient_total_responses')
    expect(res.suggestion).toBeNull()
  })

  it('suppresses alerts when fewer than 5 total responses are submitted', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(1, false, 4)]
    })
    expect(res.totalResponses).toBe(4)
    expect(res.incorrectCount).toBe(4)
    expect(res.hasMisconceptionSignal).toBe(false)
    expect(res.signalReason).toBe('insufficient_total_responses')
  })

  it('suppresses alerts when there are no incorrect responses', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(0, true, 12)]
    })
    expect(res.totalResponses).toBe(12)
    expect(res.correctCount).toBe(12)
    expect(res.incorrectCount).toBe(0)
    expect(res.correctPercentage).toBe(100)
    expect(res.incorrectPercentage).toBe(0)
    expect(res.topIncorrectOption).toBeNull()
    expect(res.hasMisconceptionSignal).toBe(false)
    expect(res.signalReason).toBe('insufficient_incorrect_responses')
  })

  it('detects misconception when only incorrect responses exist with a dominant distractor', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(1, false, 4), row(2, false, 1)]
    })
    expect(res.totalResponses).toBe(5)
    expect(res.correctCount).toBe(0)
    expect(res.incorrectCount).toBe(5)
    expect(res.correctPercentage).toBe(0)
    expect(res.incorrectPercentage).toBe(100)
    expect(res.topIncorrectOption).toMatchObject({
      index: 1,
      label: 'B',
      text: '403 Forbidden',
      count: 4,
      percentageOfIncorrect: 80
    })
    expect(res.hasMisconceptionSignal).toBe(true)
    expect(res.suggestion).toBeTruthy()
    expect(res.suggestion.toLowerCase()).not.toContain('confidence')
    expect(res.suggestion.toLowerCase()).not.toContain('emotion')
  })

  it('triggers signal when one distractor dominates across several incorrect options (20 responses example)', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [
        row(0, true, 8),
        row(1, false, 8),
        row(2, false, 3),
        row(3, false, 1)
      ]
    })
    expect(res.totalResponses).toBe(20)
    expect(res.correctCount).toBe(8)
    expect(res.incorrectCount).toBe(12)
    expect(res.correctPercentage).toBe(40)
    expect(res.incorrectPercentage).toBe(60)
    expect(res.topIncorrectOption).toEqual({
      index: 1,
      label: 'B',
      text: '403 Forbidden',
      count: 8,
      percentageOfTotal: 40,
      percentageOfIncorrect: 66.7
    })
    expect(res.hasMisconceptionSignal).toBe(true)
    expect(res.optionCounts.map(o => o.count)).toEqual([8, 8, 3, 1])
  })

  it('suppresses signal when incorrect responses are scattered with no dominant distractor (< 50%)', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [
        row(0, true, 4),
        row(1, false, 2),
        row(2, false, 2),
        row(3, false, 2)
      ]
    })
    expect(res.totalResponses).toBe(10)
    expect(res.incorrectCount).toBe(6)
    expect(res.topIncorrectOption.percentageOfIncorrect).toBe(33.3)
    expect(res.hasMisconceptionSignal).toBe(false)
    expect(res.signalReason).toBe('no_dominant_distractor')
    expect(res.suggestion).toBeNull()
  })

  it('respects exact threshold boundaries and configurable overrides', () => {
    // Exactly 5 total, 3 incorrect, 2 on B (66.7% >= 50%) -> triggers
    expect(computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(0, true, 2), row(1, false, 2), row(2, false, 1)]
    }).hasMisconceptionSignal).toBe(true)

    // Exactly 6 total, 4 incorrect, 2 on B (50.0% >= 50%) -> triggers
    expect(computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(0, true, 2), row(1, false, 2), row(2, false, 1), row(3, false, 1)]
    }).hasMisconceptionSignal).toBe(true)

    // 5 total, 2 incorrect (both on B = 100%, but < 3 incorrect) -> suppressed
    expect(computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(0, true, 3), row(1, false, 2)]
    }).hasMisconceptionSignal).toBe(false)

    // Custom thresholds override
    const custom = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [row(0, true, 2), row(1, false, 2), row(2, false, 1)],
      thresholds: { minTotalResponses: 6, minIncorrectResponses: 3, minDominantDistractorPct: 70 }
    })
    expect(custom.hasMisconceptionSignal).toBe(false)
    expect(custom.thresholds).toEqual({
      minTotalResponses: 6,
      minIncorrectResponses: 3,
      minDominantDistractorPct: 70
    })
  })

  it('supports True/False (TF) questions', () => {
    const res = computeLivePollInsights({
      question: tfQuestion,
      aggregatedRows: [row(0, true, 3), row(1, false, 7)]
    })
    expect(res.supported).toBe(true)
    expect(res.questionType).toBe('TF')
    expect(res.totalResponses).toBe(10)
    expect(res.correctPercentage).toBe(30)
    expect(res.incorrectPercentage).toBe(70)
    expect(res.topIncorrectOption).toMatchObject({
      index: 1,
      label: 'B',
      text: 'False',
      count: 7,
      percentageOfIncorrect: 100
    })
    expect(res.hasMisconceptionSignal).toBe(true)
  })

  it('excludes Multi-Select (MSQ) questions without misinterpreting option counts', () => {
    const res = computeLivePollInsights({
      question: msqQuestion,
      aggregatedRows: [row(0, true, 2), row(2, false, 6)]
    })
    expect(res.active).toBe(true)
    expect(res.supported).toBe(false)
    expect(res.questionType).toBe('MSQ')
    expect(res.hasMisconceptionSignal).toBe(false)
    expect(res.signalReason).toBe('unsupported_question_type')
    expect(res.optionCounts).toEqual([])
    expect(res.topIncorrectOption).toBeNull()
  })

  it('handles invalid or missing option indexes safely', () => {
    const res = computeLivePollInsights({
      question: mcqQuestion,
      aggregatedRows: [
        row(0, true, 2),
        row(-1, false, 2),
        row(99, false, 2),
        row(null, false, 1),
        row(1, false, 3)
      ]
    })
    expect(res.totalResponses).toBe(10)
    expect(res.correctCount).toBe(2)
    expect(res.incorrectCount).toBe(8)
    expect(res.optionCounts.map(o => o.count)).toEqual([2, 3, 0, 0])
    expect(res.topIncorrectOption).toMatchObject({
      index: 1,
      label: 'B',
      count: 3,
      percentageOfIncorrect: 37.5
    })
    expect(res.hasMisconceptionSignal).toBe(false)
  })

  it('returns inactive when room has ended or active question is missing', () => {
    const ended = computeLivePollInsights({
      room: { _id: new mongoose.Types.ObjectId(), endedAt: new Date() },
      question: mcqQuestion,
      aggregatedRows: [row(1, false, 10)]
    })
    expect(ended.active).toBe(false)
    expect(ended.hasMisconceptionSignal).toBe(false)
    expect(ended.signalReason).toBe('room_ended')

    const noQ = computeLivePollInsights({ question: null, aggregatedRows: [] })
    expect(noQ.active).toBe(false)
    expect(noQ.hasMisconceptionSignal).toBe(false)
    expect(noQ.signalReason).toBe('no_active_question')
  })
})

describe('Live poll insights DB integration, authorization, and channel isolation', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'livePollInsightsTest' })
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

  it('enforces teacher ownership and ignores client-supplied questionId/teacherId on GET /live-insights/:roomId', async () => {
    const ownerTeacher = await makeUser('teacher')
    const otherTeacher = await makeUser('teacher')
    const pendingTeacher = await makeUser('teacher', { teacherApprovalStatus: 'pending' })
    const student = await makeUser('student')

    const room = await Room.create({ name: 'Live Room', teacher: ownerTeacher._id, code: 'LIVE01' })
    await RoomMember.create({ roomId: room._id, studentId: student._id })

    const activeQ = await Question.create({
      roomId: room._id,
      type: 'MCQ',
      question: 'Active poll question?',
      options: [
        { text: 'Right', isCorrect: true },
        { text: 'Common trap', isCorrect: false },
        { text: 'Other', isCorrect: false }
      ],
      status: 'approved'
    })
    const oldQ = await Question.create({
      roomId: room._id,
      type: 'MCQ',
      question: 'Old question?',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }],
      status: 'approved'
    })
    room.currentQuestion = activeQ._id
    await room.save()

    // Seed 6 responses for activeQ: 2 correct (0), 3 trap (1), 1 other (2) -> 75% of incorrect on B
    const students = await Promise.all(Array.from({ length: 6 }, () => makeUser('student')))
    await Response.insertMany([
      { roomId: room._id, questionId: activeQ._id, studentId: students[0]._id, selectedOption: 0, selectedOptions: [0], isCorrect: true },
      { roomId: room._id, questionId: activeQ._id, studentId: students[1]._id, selectedOption: 0, selectedOptions: [0], isCorrect: true },
      { roomId: room._id, questionId: activeQ._id, studentId: students[2]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false },
      { roomId: room._id, questionId: activeQ._id, studentId: students[3]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false },
      { roomId: room._id, questionId: activeQ._id, studentId: students[4]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false },
      { roomId: room._id, questionId: activeQ._id, studentId: students[5]._id, selectedOption: 2, selectedOptions: [2], isCorrect: false }
    ])

    // Unauthenticated -> 401
    expect((await request(app).get(`/api/responses/live-insights/${room._id}`)).status).toBe(401)
    // Student -> 403
    expect((await request(app).get(`/api/responses/live-insights/${room._id}`).set(authHeader(student))).status).toBe(403)
    // Another teacher -> 403
    expect((await request(app).get(`/api/responses/live-insights/${room._id}`).set(authHeader(otherTeacher))).status).toBe(403)
    // Unapproved teacher -> 401
    expect((await request(app).get(`/api/responses/live-insights/${room._id}`).set(authHeader(pendingTeacher))).status).toBe(401)
    // Invalid room id -> 400
    expect((await request(app).get('/api/responses/live-insights/not-an-id').set(authHeader(ownerTeacher))).status).toBe(400)

    // Owning teacher -> 200 and strictly resolves server-side Room.currentQuestion (ignoring query params)
    const okRes = await request(app)
      .get(`/api/responses/live-insights/${room._id}?questionId=${oldQ._id}&teacherId=${otherTeacher._id}`)
      .set(authHeader(ownerTeacher))

    expect(okRes.status).toBe(200)
    expect(okRes.body.success).toBe(true)
    expect(okRes.body.insight.questionId).toBe(String(activeQ._id))
    expect(okRes.body.insight.totalResponses).toBe(6)
    expect(okRes.body.insight.hasMisconceptionSignal).toBe(true)
    expect(okRes.body.insight.topIncorrectOption).toMatchObject({
      index: 1,
      label: 'B',
      count: 3,
      percentageOfIncorrect: 75
    })
  })

  it('returns inactive state when room is ended or has no currentQuestion', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'No Q Room', teacher: teacher._id, code: 'NOQ001' })

    const noQ = await getLivePollInsightsForRoom({ Room, Question, Response, roomId: room._id })
    expect(noQ.insight.active).toBe(false)
    expect(noQ.insight.hasMisconceptionSignal).toBe(false)
    expect(noQ.insight.signalReason).toBe('no_active_question')

    const q = await Question.create({
      roomId: room._id,
      type: 'TF',
      question: 'True or False?',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
      status: 'approved'
    })
    room.currentQuestion = q._id
    room.endedAt = new Date()
    room.isActive = false
    await room.save()

    const ended = await getLivePollInsightsForRoom({ Room, Question, Response, roomId: room._id })
    expect(ended.insight.active).toBe(false)
    expect(ended.insight.hasMisconceptionSignal).toBe(false)
    expect(ended.insight.signalReason).toBe('room_ended')
  })

  it('emits live_poll:misconception ONLY to user:<teacherId>, never to public room or student channels', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Private Channel Room', teacher: teacher._id, code: 'PRIV01' })
    const q = await Question.create({
      roomId: room._id,
      type: 'MCQ',
      question: 'What is 2+2?',
      options: [{ text: '4', isCorrect: true }, { text: '5', isCorrect: false }],
      status: 'approved'
    })
    room.currentQuestion = q._id
    await room.save()

    const students = await Promise.all(Array.from({ length: 5 }, () => makeUser('student')))
    await Response.insertMany([
      { roomId: room._id, questionId: q._id, studentId: students[0]._id, selectedOption: 0, selectedOptions: [0], isCorrect: true },
      { roomId: room._id, questionId: q._id, studentId: students[1]._id, selectedOption: 0, selectedOptions: [0], isCorrect: true },
      { roomId: room._id, questionId: q._id, studentId: students[2]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false },
      { roomId: room._id, questionId: q._id, studentId: students[3]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false },
      { roomId: room._id, questionId: q._id, studentId: students[4]._id, selectedOption: 1, selectedOptions: [1], isCorrect: false }
    ])

    const emitted = []
    const mockIo = {
      to: jest.fn((channel) => ({
        emit: jest.fn((event, payload) => emitted.push({ channel, event, payload }))
      }))
    }

    await emitTeacherLivePollInsights({ io: mockIo, Room, Question, Response, roomId: room._id })

    expect(emitted).toHaveLength(1)
    expect(emitted[0].channel).toBe(`user:${teacher._id}`)
    expect(emitted[0].event).toBe('live_poll:misconception')
    expect(emitted[0].payload.hasMisconceptionSignal).toBe(true)
    expect(emitted.some(e => e.channel === room.code)).toBe(false)
    expect(emitted.some(e => e.channel === `user:${student._id}`)).toBe(false)

    // Also verify student-facing response endpoints do NOT expose correct answer or misconception stats while live
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    const postRes = await request(app)
      .post('/api/responses')
      .set(authHeader(student))
      .send({ roomId: String(room._id), questionId: String(q._id), selectedOptions: [1], responseTime: 4 })
    expect(postRes.status).toBe(201)
    expect(postRes.body.response).not.toHaveProperty('isCorrect')
    expect(postRes.body).not.toHaveProperty('misconception')

    const studentHistory = await request(app)
      .get(`/api/responses/room/${room._id}/student/${student._id}`)
      .set(authHeader(student))
    expect(studentHistory.status).toBe(200)
    expect(studentHistory.body.questions[0].options.every(o => !('isCorrect' in o))).toBe(true)
    expect(studentHistory.body.questions[0]).not.toHaveProperty('topIncorrectOption')
  })
})
