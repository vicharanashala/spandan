import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import responseRoutes from '../routes/responses.js'
import { createPollSession } from '../services/pollSession.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { computeRanked } from '../services/leaderboardAgg.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/responses', responseRoutes)

const makeUser = (role) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})

const auth = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })

async function liveQuestion({ timeToAnswer = 30, endsAt, closedAt, endedAt } = {}) {
  const teacher = await makeUser('teacher')
  const student = await makeUser('student')
  const room = await Room.create({
    name: 'Window room', teacher: teacher._id,
    code: `W${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    endedAt: endedAt || null
  })
  const question = await Question.create({
    roomId: room._id, type: 'MCQ', status: 'approved', question: 'Which option best describes it?',
    timeToAnswer, points: 100, createdBy: teacher._id,
    startedAt: new Date(), endsAt: endsAt === undefined ? new Date(Date.now() + timeToAnswer * 1000) : endsAt,
    closedAt: closedAt || null,
    options: [
      { text: 'A', isCorrect: true }, { text: 'B', isCorrect: false },
      { text: 'C', isCorrect: false }, { text: 'D', isCorrect: false }
    ]
  })
  await Room.updateOne({ _id: room._id }, { currentQuestion: question._id })
  await RoomMember.create({ roomId: room._id, studentId: student._id })
  return { teacher, student, room, question }
}

const postAnswer = (student, room, question, responseTime = 10, selectedOptions = [0], initiatedAt) => request(app)
  .post('/api/responses')
  .set(auth(student))
  .send({ roomId: room._id, questionId: question._id, selectedOptions, responseTime, initiatedAt })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'pollSubmissionTest' })
})
afterAll(async () => { await mongoose.disconnect() })
beforeEach(async () => {
  clearUserCache()
  delete process.env.POLL_RESPONSE_GRACE_MS
  await Promise.all([
    User.deleteMany({}), Room.deleteMany({}), RoomMember.deleteMany({}),
    Question.deleteMany({}), Response.deleteMany({})
  ])
})

describe('server deadline on submit', () => {
  it('keeps click-time scoring and withholds correctness from the student', async () => {
    const { student, room, question } = await liveQuestion()
    const res = await postAnswer(student, room, question, 10)
    expect(res.status).toBe(201)
    expect(res.body.response.isCorrect).toBeUndefined()
    expect(res.body.response.points).toBeUndefined()
    const saved = await Response.findOne({ questionId: question._id }).lean()
    expect(saved.isCorrect).toBe(true)
    expect(saved.responseTime).toBe(10)
    expect(saved.points).toBe(67)
    const board = await computeRanked(room._id)
    expect(board.full[0].totalPoints).toBe(67)
    expect(board.full[0].correctCount).toBe(1)
  })

  it('rejects a new vote after the deadline and accepts one locked in before it', async () => {
    process.env.POLL_RESPONSE_GRACE_MS = '0'
    const late = await liveQuestion({ endsAt: new Date(Date.now() - 1000) })
    const rejected = await postAnswer(late.student, late.room, late.question)
    expect(rejected.status).toBe(409)
    expect(rejected.body.error).toBe('poll_closed')
    expect(await Response.countDocuments({ questionId: late.question._id })).toBe(0)

    process.env.POLL_RESPONSE_GRACE_MS = '5000'
    const endsAt = new Date(Date.now() - 1000)
    const inside = await liveQuestion({ endsAt })
    const freshVote = await postAnswer(inside.student, inside.room, inside.question, 10, [0], new Date().toISOString())
    expect(freshVote.status).toBe(409)
    expect(await Response.countDocuments({ questionId: inside.question._id })).toBe(0)

    const other = await makeUser('student')
    await RoomMember.create({ roomId: inside.room._id, studentId: other._id })
    const inFlight = await postAnswer(
      other, inside.room, inside.question, 10, [0], new Date(endsAt.getTime() - 500).toISOString()
    )
    expect(inFlight.status).toBe(201)
    expect((await Response.findOne({ questionId: inside.question._id, studentId: other._id }).lean()).points).toBe(67)
  })

  it('rejects once the question is closed, when the room has ended, and on a duplicate', async () => {
    process.env.POLL_RESPONSE_GRACE_MS = '0'
    const closed = await liveQuestion({ closedAt: new Date(Date.now() - 1000) })
    expect((await postAnswer(closed.student, closed.room, closed.question)).status).toBe(409)

    // responseTime 0 would be full points, and initiatedAt is before the
    // deadline. Neither one is consulted once the room has ended.
    const ended = await liveQuestion({ endedAt: new Date() })
    const endedPost = await postAnswer(
      ended.student, ended.room, ended.question, 0, [0], new Date(Date.now() - 5000).toISOString()
    )
    expect(endedPost.status).toBe(409)
    expect(endedPost.body.error).toBe('poll_closed')
    expect(await Response.countDocuments({ questionId: ended.question._id })).toBe(0)

    const open = await liveQuestion()
    expect((await postAnswer(open.student, open.room, open.question, 10)).status).toBe(201)
    const again = await postAnswer(open.student, open.room, open.question, 1, [1])
    expect(again.status).toBe(409)
    expect(await Response.countDocuments({ questionId: open.question._id })).toBe(1)
    expect((await Response.findOne({ questionId: open.question._id }).lean()).points).toBe(67)
  })

  it('accepts a burst inside the window and rejects a burst after it', async () => {
    process.env.POLL_RESPONSE_GRACE_MS = '0'
    const { room, question } = await liveQuestion()
    const students = await Promise.all([1, 2, 3, 4].map(() => makeUser('student')))
    await RoomMember.create(students.map(s => ({ roomId: room._id, studentId: s._id })))
    const results = await Promise.all(students.map(s => postAnswer(s, room, question, 10)))
    expect(results.map(r => r.status)).toEqual([201, 201, 201, 201])
    expect(await Response.countDocuments({ questionId: question._id })).toBe(4)

    await Question.updateOne({ _id: question._id }, { $set: { endsAt: new Date(Date.now() - 1000), closedAt: new Date(Date.now() - 1000) } })
    const { primeQuestionWindow } = await import('../routes/responses.js')
    primeQuestionWindow(question._id, { endsAt: new Date(Date.now() - 1000), closedAt: new Date(Date.now() - 1000) })
    const lateStudents = await Promise.all([1, 2, 3].map(() => makeUser('student')))
    await RoomMember.create(lateStudents.map(s => ({ roomId: room._id, studentId: s._id })))
    const late = await Promise.all(lateStudents.map(s => postAnswer(s, room, question, 1)))
    expect(late.every(r => r.status === 409)).toBe(true)
    expect(await Response.countDocuments({ questionId: question._id })).toBe(4)
  })

  it('closes the previous poll when the next one launches, and the last poll without ending the room', async () => {
    process.env.POLL_RESPONSE_GRACE_MS = '0'
    const { teacher, student, room, question } = await liveQuestion({ timeToAnswer: 30 })
    const next = await Question.create({
      roomId: room._id, type: 'MCQ', status: 'approved', question: 'Second?',
      timeToAnswer: 30, points: 100, createdBy: teacher._id,
      options: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: true }]
    })
    const io = { to: () => ({ emit: () => {} }) }
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    await session.openLiveQuestion(room, next._id)
    const first = await postAnswer(student, room, question, 10)
    expect(first.status).toBe(409)
    const second = await postAnswer(student, room, next, 10, [1])
    expect(second.status).toBe(201)
    expect((await Response.findOne({ questionId: next._id }).lean()).points).toBe(67)

    await session.endQuestion(next._id, { roomCode: room.code, roomId: room._id })
    const roomAfter = await Room.findById(room._id).lean()
    expect(roomAfter.endedAt).toBeNull()
    expect((await postAnswer(student, room, next, 10, [1])).status).toBe(409)
    session.dispose()
  })

  it('keeps a click from before the next launch and rejects one started after it', async () => {
    process.env.POLL_RESPONSE_GRACE_MS = '5000'
    const { teacher, room, question } = await liveQuestion({ timeToAnswer: 30 })
    const early = await makeUser('student')
    const late = await makeUser('student')
    await RoomMember.create([
      { roomId: room._id, studentId: early._id },
      { roomId: room._id, studentId: late._id }
    ])
    const next = await Question.create({
      roomId: room._id, type: 'MCQ', status: 'approved', question: 'Second?',
      timeToAnswer: 30, points: 100, createdBy: teacher._id,
      options: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: true }]
    })
    const io = { to: () => ({ emit: () => {} }) }
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    const clickedAt = new Date()
    await session.openLiveQuestion(room, next._id)
    const kept = await postAnswer(early, room, question, 12, [0], clickedAt.toISOString())
    expect(kept.status).toBe(201)
    expect((await Response.findOne({ questionId: question._id }).lean()).points).toBe(60)
    const startedAfter = await postAnswer(late, room, question, 1, [1], new Date().toISOString())
    expect(startedAfter.status).toBe(409)
    expect(await Response.countDocuments({ questionId: question._id })).toBe(1)
    const onNext = await postAnswer(late, room, next, 10, [1])
    expect(onNext.status).toBe(201)
    session.dispose()
  })

  it('still hides the answer key while the question is current, including after it closes', async () => {
    const { teacher, student, room, question } = await liveQuestion({
      endsAt: new Date(Date.now() - 5000),
      closedAt: new Date()
    })
    await Response.create({
      roomId: room._id, questionId: question._id, studentId: student._id,
      selectedOption: 0, selectedOptions: [0], isCorrect: true, responseTime: 10, points: 67
    })
    const hidden = await request(app)
      .get(`/api/responses/room/${room._id}/student/${student._id}`)
      .set(auth(student))
    expect(hidden.status).toBe(200)
    const row = hidden.body.questions.find(q => q._id === String(question._id))
    expect(row.resultPending).toBe(true)
    expect(row.isCorrect).toBeUndefined()
    expect(row.pointsEarned).toBeUndefined()
    expect(row.options.every(o => !('isCorrect' in o))).toBe(true)

    const other = await Question.create({
      roomId: room._id, type: 'TF', status: 'approved', question: 'Other',
      options: [{ text: 'T', isCorrect: true }, { text: 'F', isCorrect: false }],
      createdBy: teacher._id
    })
    await Room.updateOne({ _id: room._id }, { currentQuestion: other._id })
    const revealed = await request(app)
      .get(`/api/responses/room/${room._id}/student/${student._id}`)
      .set(auth(student))
    const past = revealed.body.questions.find(q => q._id === String(question._id))
    expect(past.resultPending).toBeUndefined()
    expect(past.isCorrect).toBe(true)
    expect(past.pointsEarned).toBe(67)
  })

  it('serves room-wide counts as totals only', async () => {
    const { teacher, student, room, question } = await liveQuestion()
    await postAnswer(student, room, question, 10)
    const res = await request(app).get(`/api/responses/counts/${room._id}`).set(auth(teacher))
    expect(res.status).toBe(200)
    expect(res.body.counts[String(question._id)]).toBe(1)
    expect(JSON.stringify(res.body)).not.toMatch(/percentage|isCorrect|options/)
    const stranger = await makeUser('teacher')
    const denied = await request(app).get(`/api/responses/counts/${room._id}`).set(auth(stranger))
    expect(denied.status).toBe(403)
    const anon = await request(app).post('/api/responses').send({ roomId: room._id, questionId: question._id, selectedOptions: [0] })
    expect(anon.status).toBe(401)
  })
})
