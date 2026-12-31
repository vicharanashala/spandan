// Unit + integration tests for server-authoritative atomic question launch and mid-poll recovery.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import Question from '../models/Question.js'
import questionRoutes from '../routes/questions.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'
import { updateRoom } from '../services/roomService.js'
import {
  sanitizeQuestionForStudents,
  computePollEndsAt,
  setActivePoll,
  getActivePoll,
  clearActivePoll,
  launchLiveQuestion,
  pollRemainingMs,
  _resetActivePollLocal
} from '../services/livePollService.js'

const makeFakeIo = (onEmit) => {
  const emitted = []
  const io = {
    emitted,
    to: (channel) => ({
      emit: (event, payload) => {
        if (onEmit) onEmit(channel, event, payload)
        emitted.push({ channel, event, payload })
      }
    })
  }
  return io
}

const makeApp = (io) => {
  const app = express()
  app.use(express.json())
  if (io) app.set('io', io)
  app.use('/api/questions', questionRoutes)
  return app
}

const makeTeacher = () => User.create({
  name: 'Teacher',
  email: `t${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role: 'teacher',
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})
const auth = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })
const makeRoom = (teacher) => Room.create({
  name: 'Live Poll Room',
  teacher: teacher._id,
  code: 'P' + Math.random().toString(36).slice(2, 7).toUpperCase()
})

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'livePollServiceTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  _resetActivePollLocal()
  await Promise.all([User.deleteMany({}), Room.deleteMany({}), Question.deleteMany({})])
})

describe('livePollService helpers', () => {
  it('sanitizeQuestionForStudents strips explanation and isCorrect without mutating input', () => {
    const input = {
      _id: 'q1',
      type: 'MCQ',
      question: '2+2?',
      explanation: 'Basic arithmetic',
      options: [{ text: '3', isCorrect: false }, { text: '4', isCorrect: true }]
    }
    const clean = sanitizeQuestionForStudents(input)
    expect(clean.explanation).toBeUndefined()
    expect(clean.options[0]).not.toHaveProperty('isCorrect')
    expect(clean.options[1]).not.toHaveProperty('isCorrect')
    expect(clean.options.map(o => o.text)).toEqual(['3', '4'])
    // Original untouched
    expect(input.explanation).toBe('Basic arithmetic')
    expect(input.options[1].isCorrect).toBe(true)
  })

  it('computePollEndsAt clamps duration between 0 and 600s', () => {
    expect(computePollEndsAt(30, 1000)).toBe(31000)
    expect(computePollEndsAt(9999, 1000)).toBe(601000)
    expect(computePollEndsAt(-5, 1000)).toBe(1000)
  })

  it('caches an active poll, reports remainingSec, expires cleanly, and clears on demand', async () => {
    const now = 1_000_000
    await setActivePoll('roomA', {
      _id: 'q1',
      type: 'TF',
      question: 'Sky is blue',
      explanation: 'Rayleigh scattering',
      timeToAnswer: 30,
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    }, { now })

    const active = await getActivePoll('roomA', { now: now + 10_200 })
    expect(active).not.toBeNull()
    expect(active.questionId).toBe('q1')
    expect(active.endsAt).toBe(now + 30_000)
    expect(active.remainingSec).toBe(20)
    expect(active.question.explanation).toBeUndefined()
    expect(active.question.options[0]).not.toHaveProperty('isCorrect')
    expect(await pollRemainingMs('roomA', { now: now + 10_000 })).toBe(20_000)

    // Expired
    expect(await getActivePoll('roomA', { now: now + 30_001 })).toBeNull()

    // Manual clear
    await setActivePoll('roomB', { _id: 'q2', type: 'TF', question: 'Q2', timeToAnswer: 60, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }, { now })
    await clearActivePoll('roomB')
    expect(await getActivePoll('roomB', { now })).toBeNull()
  })
})

describe('atomic launchLiveQuestion & POST /api/questions', () => {
  it('writes Room.currentQuestion and stamps outgoing closeAt BEFORE emitting new_question', async () => {
    const teacher = await makeTeacher()
    const room = await makeRoom(teacher)
    const q1 = await Question.create({
      roomId: room._id, type: 'TF', question: 'Q1', timeToAnswer: 30, status: 'approved',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }]
    })
    const q2 = await Question.create({
      roomId: room._id, type: 'TF', question: 'Q2', timeToAnswer: 45, status: 'approved', closeAt: new Date(Date.now() - 5000),
      options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }]
    })

    await launchLiveQuestion({ io: makeFakeIo(), room, question: q1 })

    let currentDuringEmit = null
    let q1CloseDuringEmit = null
    let q2CloseDuringEmit = null
    const io = makeFakeIo(async () => {
      // NOTE: launchLiveQuestion awaits setLiveQuestion before calling emit synchronously.
    })
    const emittedPromise = []
    const checkingIo = {
      to: (ch) => ({
        emit: (ev, payload) => {
          emittedPromise.push(
            Promise.all([
              Room.findById(room._id).lean(),
              Question.findById(q1._id).lean(),
              Question.findById(q2._id).lean()
            ]).then(([r, doc1, doc2]) => {
              currentDuringEmit = String(r.currentQuestion)
              q1CloseDuringEmit = doc1.closeAt
              q2CloseDuringEmit = doc2.closeAt
            })
          )
          io.to(ch).emit(ev, payload)
        }
      })
    }

    const res = await launchLiveQuestion({ io: checkingIo, room, question: q2 })
    await Promise.all(emittedPromise)

    expect(currentDuringEmit).toBe(String(q2._id))
    expect(q1CloseDuringEmit).not.toBeNull()
    expect(q2CloseDuringEmit).toBeNull()
    expect(io.emitted).toHaveLength(1)
    expect(io.emitted[0].channel).toBe(room.code)
    expect(io.emitted[0].event).toBe('new_question')
    expect(io.emitted[0].payload.endsAt).toBe(res.endsAt)
    expect(io.emitted[0].payload.options[0]).not.toHaveProperty('isCorrect')
  })

  it('POST /api/questions with status=approved broadcasts server-side and returns endsAt', async () => {
    const teacher = await makeTeacher()
    const room = await makeRoom(teacher)
    const io = makeFakeIo()
    const app = makeApp(io)

    const res = await request(app).post('/api/questions').set(auth(teacher)).send({
      roomId: String(room._id),
      type: 'MCQ',
      question: 'Capital of France?',
      explanation: 'Paris is the capital.',
      options: [{ text: 'London', isCorrect: false }, { text: 'Paris', isCorrect: true }],
      timeToAnswer: 40,
      points: 100,
      status: 'approved'
    })

    expect(res.status).toBe(201)
    expect(res.body.launched).toBe(true)
    expect(typeof res.body.endsAt).toBe('number')
    expect(io.emitted).toHaveLength(1)
    expect(io.emitted[0].event).toBe('new_question')
    expect(io.emitted[0].payload.explanation).toBeUndefined()
    expect(io.emitted[0].payload.options[1]).not.toHaveProperty('isCorrect')

    const freshRoom = await Room.findById(room._id).lean()
    expect(String(freshRoom.currentQuestion)).toBe(String(res.body.question._id))

    const active = await getActivePoll(room._id)
    expect(active.questionId).toBe(String(res.body.question._id))

    // Ending the room clears the active poll cache so late joiners never see it.
    await updateRoom(room._id, { isActive: false, endedAt: new Date() })
    expect(await getActivePoll(room._id)).toBeNull()
  })

  it('POST /api/questions with status=pending does not launch or broadcast', async () => {
    const teacher = await makeTeacher()
    const room = await makeRoom(teacher)
    const io = makeFakeIo()
    const app = makeApp(io)

    const res = await request(app).post('/api/questions').set(auth(teacher)).send({
      roomId: String(room._id),
      type: 'TF',
      question: 'Draft question?',
      options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }],
      timeToAnswer: 30,
      points: 100,
      status: 'pending'
    })

    expect(res.status).toBe(201)
    expect(res.body.launched).toBeUndefined()
    expect(io.emitted).toHaveLength(0)
    expect(await getActivePoll(room._id)).toBeNull()
  })
})
