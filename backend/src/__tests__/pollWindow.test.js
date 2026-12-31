// A poll ends when its time is over: a refreshing student gets only a still-running question, with the
// seconds really left and never its answer, and POST /responses refuses late answers.
// Runs the real routes + middleware against the in-memory MongoDB from the jest-mongodb preset.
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
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'
import { answerDeadline, secondsLeft, supersededCloseAt, sanitizeQuestionForStudents } from '../services/pollWindow.js'

const app = express()
app.use(express.json())
app.use('/api/rooms', roomRoutes)
app.use('/api/responses', responseRoutes)

const ago = (s) => new Date(Date.now() - s * 1000)
const makeUser = (role) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'pollWindowTest' })
})
afterAll(async () => {
  await mongoose.disconnect()
})

let room, question, auth
// A room whose 30-second question was launched `launched` (Date) ago; null = no launch time stored.
const setup = async (launched, createdAt = new Date()) => {
  question = await Question.create({
    roomId: room._id, type: 'MCQ', question: '2 + 2 = ?', status: 'approved', timeToAnswer: 30, points: 100,
    options: [{ text: '3' }, { text: '4', isCorrect: true }], explanation: 'Because 2+2=4', createdAt
  })
  await Room.updateOne({ _id: room._id }, { currentQuestion: question._id, currentQuestionLaunchedAt: launched })
}
const join = async () => (await request(app).get(`/api/rooms/join/${room.code}`).set(auth)).body.room
const answer = () => request(app).post('/api/responses').set(auth)
  .send({ roomId: room._id, questionId: question._id, selectedOptions: [1], responseTime: 0 })

beforeEach(async () => {
  clearUserCache()
  await Promise.all([User, Room, RoomMember, Question, Response].map(M => M.deleteMany({})))
  const [teacher, student] = await Promise.all([makeUser('teacher'), makeUser('student')])
  auth = { Authorization: `Bearer ${generateToken(student._id)}` }
  room = await Room.create({ name: 'Poll window', teacher: teacher._id })
  await RoomMember.create({ roomId: room._id, studentId: student._id })
})

describe('joining or refreshing a room', () => {
  it('returns a running question with the seconds really left and without its answer', async () => {
    await setup(ago(12))
    const body = await join()
    expect(body.currentQuestion.question).toBe('2 + 2 = ?')
    expect(body.currentQuestion.secondsLeft).toBeGreaterThanOrEqual(15)
    expect(body.currentQuestion.secondsLeft).toBeLessThanOrEqual(18)
    expect(body.currentQuestion.options.map(o => o.text)).toEqual(['3', '4'])
    expect(JSON.stringify(body)).not.toMatch(/isCorrect|explanation|Because/)
  })

  it('returns no question once its time is over', async () => {
    await setup(ago(31))
    const body = await join()
    expect(body.currentQuestion).toBeNull()
    expect(body.code).toBe(room.code)
  })

  it('falls back to the creation time for a question launched before launch times were stored', async () => {
    await setup(null, ago(60))
    expect((await join()).currentQuestion).toBeNull()
  })

  it('works in a room where nothing was launched yet', async () => {
    expect((await join()).currentQuestion).toBeNull()
  })
})

describe('answering', () => {
  it('is accepted while the question runs and during the short grace after it', async () => {
    await setup(ago(35))
    expect((await answer()).status).toBe(201)
  })

  it('is refused after that, even though no other question was launched', async () => {
    await setup(ago(41))
    const res = await answer()
    expect(res.status).toBe(409)
    expect(res.body.error).toBe('poll_closed')
    expect(await Response.countDocuments({})).toBe(0)
  })
})

describe('poll window helpers', () => {
  const t = 1_000_000
  it('counts whole seconds down to 0 and never above the full time', () => {
    expect(secondsLeft(t, 30, t)).toBe(30)
    expect(secondsLeft(t, 30, t + 29_500)).toBe(1)
    expect(secondsLeft(t, 30, t + 30_000)).toBe(0)
    expect(secondsLeft(t, 30, t - 5_000)).toBe(30)
    expect(secondsLeft(null, 30)).toBe(0)
  })

  it('sets no deadline when the launch time is unknown', () => {
    expect(answerDeadline(null, 30)).toBeNull()
    expect(answerDeadline(t, 30)).toBe(t + 40_000)
  })

  it('gives a replaced poll a grace, but never re-opens one that had already ended', () => {
    expect(supersededCloseAt(t, 30, t + 5_000).getTime()).toBe(t + 15_000)
    expect(supersededCloseAt(t, 30, t + 300_000).getTime()).toBe(t + 40_000)
    expect(supersededCloseAt(null, 30, t).getTime()).toBe(t + 10_000)
  })

  it('strips the answer but keeps option order', () => {
    expect(sanitizeQuestionForStudents({ question: 'Q', explanation: 'x', options: [{ text: 'A', isCorrect: true }, { text: 'B' }] }))
      .toEqual({ question: 'Q', options: [{ text: 'A' }, { text: 'B' }] })
  })
})
