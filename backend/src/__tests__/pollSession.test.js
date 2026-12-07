import mongoose from 'mongoose'
import User from '../models/User.js'
import Room from '../models/Room.js'
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import RoomMember from '../models/RoomMember.js'
import { createPollSession } from '../services/pollSession.js'
import { TERMS_VERSION } from '../config/terms.js'

function mockIo() {
  const events = []
  return {
    events,
    to(room) {
      return { emit: (ev, payload) => events.push({ room, ev, payload }) }
    }
  }
}

async function fixture() {
  const teacher = await User.create({
    name: 'Teacher', email: `t${Math.random().toString(36).slice(2)}@example.com`,
    password: 'Passw0rd!', role: 'teacher', teacherApprovalStatus: 'approved',
    termsVersion: TERMS_VERSION, termsAcceptedAt: new Date()
  })
  const room = await Room.create({ name: 'Poll room', teacher: teacher._id, code: `P${Math.random().toString(36).slice(2, 8).toUpperCase()}` })
  const question = await Question.create({
    roomId: room._id, type: 'MCQ', question: 'Which option?', status: 'approved',
    timeToAnswer: 30, points: 100, createdBy: teacher._id,
    options: [
      { text: 'A', isCorrect: true }, { text: 'B', isCorrect: false },
      { text: 'C', isCorrect: false }, { text: 'D', isCorrect: false }
    ]
  })
  return { teacher, room, question }
}

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'pollSessionTest' })
})
afterAll(async () => { await mongoose.disconnect() })
beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}), Room.deleteMany({}), Question.deleteMany({}),
    Response.deleteMany({}), RoomMember.deleteMany({})
  ])
})

describe('poll session lifecycle', () => {
  it('closes once when the deadline path and a second caller both run', async () => {
    const { room, question } = await fixture()
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    io.events.length = 0

    const first = await session.endQuestion(question._id, { roomCode: room.code, roomId: room._id })
    const second = await session.endQuestion(question._id, { roomCode: room.code, roomId: room._id })
    expect(first.closed).toBe(true)
    expect(second.closed).toBe(false)

    const ended = io.events.filter(e => e.ev === 'question:ended')
    expect(ended).toHaveLength(1)
    expect(ended[0].room).toBe(room.code)
    expect(ended[0].payload).toEqual({ questionId: String(question._id), closed: true })
    expect(JSON.stringify(ended[0].payload)).not.toMatch(/isCorrect|results/)

    const saved = await Question.findById(question._id).lean()
    expect(saved.closedAt).toBeTruthy()
    expect(String(saved.roomId)).toBe(String(room._id))
    session.dispose()
  })

  it('does not let an older close change a newer question or stored points', async () => {
    const { teacher, room, question } = await fixture()
    const next = await Question.create({
      roomId: room._id, type: 'MCQ', question: 'Next?', status: 'approved',
      timeToAnswer: 20, points: 100, createdBy: teacher._id,
      options: [{ text: 'Yes', isCorrect: true }, { text: 'No', isCorrect: false }]
    })
    const student = await User.create({
      name: 'Student', email: `s${Math.random().toString(36).slice(2)}@example.com`,
      password: 'Passw0rd!', role: 'student', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date()
    })
    await Response.create({
      roomId: room._id, questionId: question._id, studentId: student._id,
      selectedOption: 0, selectedOptions: [0], isCorrect: true, responseTime: 10, points: 67
    })
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    await session.openLiveQuestion(room, next._id)

    const first = await Question.findById(question._id).lean()
    const second = await Question.findById(next._id).lean()
    const live = await Room.findById(room._id).lean()
    expect(first.closedAt).toBeTruthy()
    expect(second.closedAt).toBeNull()
    expect(second.endsAt).toBeTruthy()
    expect(String(live.currentQuestion)).toBe(String(next._id))
    expect(live.endedAt).toBeNull()

    await session.endQuestion(question._id, { roomCode: room.code, roomId: room._id })
    const still = await Question.findById(next._id).lean()
    expect(still.closedAt).toBeNull()
    const scored = await Response.findOne({ questionId: question._id }).lean()
    expect(scored.points).toBe(67)
    expect(scored.isCorrect).toBe(true)
    session.dispose()
  })

  it('closes a poll with no responses and keeps the distribution free of identities', async () => {
    const { room, question } = await fixture()
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    io.events.length = 0
    await session.endQuestion(question._id, { roomCode: room.code, roomId: room._id })
    const dist = io.events.filter(e => e.ev === 'poll:distribution').at(-1)
    expect(dist.room).toBe(`teacher:${room._id}`)
    expect(dist.payload.answered).toBe(0)
    expect(dist.payload.options.every(o => o.percentage === 0)).toBe(true)
    expect(dist.payload.open).toBe(false)
    expect(JSON.stringify(dist.payload)).not.toMatch(/isCorrect|studentId|explanation/)
    const roomEvents = io.events.filter(e => e.room === room.code)
    expect(roomEvents.every(e => e.ev !== 'poll:distribution')).toBe(true)
    session.dispose()
  })

  it('reconcile closes only polls whose deadline has passed', async () => {
    const { teacher, room, question } = await fixture()
    const future = await Question.create({
      roomId: room._id, type: 'TF', question: 'Later?', status: 'approved',
      timeToAnswer: 30, options: [{ text: 'T', isCorrect: true }, { text: 'F', isCorrect: false }],
      startedAt: new Date(), endsAt: new Date(Date.now() + 60_000), createdBy: teacher._id
    })
    await Question.updateOne({ _id: question._id }, {
      $set: { startedAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() - 1000), closedAt: null }
    })
    const io = mockIo()
    const session = createPollSession(io)
    const n = await session.reconcile()
    expect(n).toBe(1)
    expect((await Question.findById(question._id).lean()).closedAt).toBeTruthy()
    expect((await Question.findById(future._id).lean()).closedAt).toBeNull()
    session.dispose()
  })

  it('sendState returns the live deadline and the distribution only to the owner', async () => {
    const { teacher, room, question } = await fixture()
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    const live = await Room.findById(room._id)
    io.events.length = 0

    const studentSocket = { data: { role: 'student', userId: 'student-1' }, emit: jest.fn() }
    await session.sendState(studentSocket, live)
    expect(studentSocket.emit).toHaveBeenCalledWith('poll:state', expect.objectContaining({
      questionId: String(question._id),
      open: true
    }))
    const studentState = studentSocket.emit.mock.calls[0][1]
    expect(studentState.endsAt).toBeTruthy()
    expect(studentState.question.options[0].isCorrect).toBeUndefined()
    expect(studentState.question.explanation).toBeUndefined()
    expect(io.events.filter(e => e.ev === 'poll:distribution')).toHaveLength(0)

    const ownerSocket = { data: { role: 'teacher', userId: String(teacher._id) }, emit: jest.fn() }
    await session.sendState(ownerSocket, live)
    const dist = io.events.filter(e => e.ev === 'poll:distribution')
    expect(dist).toHaveLength(1)
    expect(dist[0].room).toBe(`teacher:${room._id}`)

    const other = { data: { role: 'teacher', userId: new mongoose.Types.ObjectId().toString() }, emit: jest.fn() }
    io.events.length = 0
    await session.sendState(other, live)
    expect(other.emit.mock.calls[0][1].question.options[0].isCorrect).toBeUndefined()
    expect(io.events.filter(e => e.ev === 'poll:distribution')).toHaveLength(0)

    const anon = { data: { role: null, userId: null }, emit: jest.fn() }
    await session.sendState(anon, live)
    expect(anon.emit.mock.calls[0][1].question.options[0].isCorrect).toBeUndefined()
    session.dispose()
  })

  it('closes the current question when the room ends, without waiting on another launch', async () => {
    const { room, question } = await fixture()
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    const live = await Room.findById(room._id)
    const result = await session.endCurrent(live)
    expect(result.closed).toBe(true)
    const saved = await Question.findById(question._id).lean()
    const still = await Room.findById(room._id).lean()
    expect(saved.closedAt).toBeTruthy()
    expect(String(still.currentQuestion)).toBe(String(question._id))
    expect(still.endedAt).toBeNull()
    session.dispose()
  })

  it('updates the teacher distribution as valid answers arrive', async () => {
    const { teacher, room, question } = await fixture()
    const students = await Promise.all([1, 2, 3].map((n) => User.create({
      name: `S${n}`, email: `p${n}${Math.random().toString(36).slice(2)}@example.com`,
      password: 'Passw0rd!', role: 'student', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date()
    })))
    await RoomMember.create(students.map(s => ({ roomId: room._id, studentId: s._id })))
    const io = mockIo()
    const session = createPollSession(io)
    await session.openLiveQuestion(room, question._id)
    await Response.create({
      roomId: room._id, questionId: question._id, studentId: students[0]._id,
      selectedOption: 0, selectedOptions: [0], isCorrect: true, responseTime: 4, points: 80
    })
    const first = await session.emitDistribution(room._id, question._id)
    expect(first.answered).toBe(1)
    expect(first.options[0]).toMatchObject({ count: 1, percentage: 100 })
    expect(first.unanswered).toBe(2)
    await Response.create({
      roomId: room._id, questionId: question._id, studentId: students[1]._id,
      selectedOption: 1, selectedOptions: [1], isCorrect: false, responseTime: 8, points: 0
    })
    const second = await session.emitDistribution(room._id, question._id)
    expect(second.answered).toBe(2)
    expect(second.options.map(o => o.count)).toEqual([1, 1, 0, 0])
    expect(second.options.map(o => o.percentage)).toEqual([50, 50, 0, 0])
    expect(JSON.stringify(second)).not.toMatch(/isCorrect|studentId|explanation/)
    expect(teacher._id).toBeTruthy()
    session.dispose()
  })
})
