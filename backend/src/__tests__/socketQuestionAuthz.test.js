// Tests for socket poll-launch verification (services/socketQuestionAuthz.js) against real
// Room and Question documents in in-memory MongoDB.
import mongoose from 'mongoose'
import User from '../models/User.js'
import Room from '../models/Room.js'
import Question from '../models/Question.js'
import { resolveApprovedRoomQuestion, isSocketAccountAllowed, normalizeObjectId } from '../services/socketQuestionAuthz.js'
import { TERMS_VERSION } from '../config/terms.js'

let teacher
beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'socketQuestionAuthzTest' })
  teacher = await User.create({
    name: 'Prof Socket',
    email: 'profsocket@example.com',
    password: 'Password1!',
    role: 'teacher',
    teacherApprovalStatus: 'approved',
    termsVersion: TERMS_VERSION,
    termsAcceptedAt: new Date()
  })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  await Promise.all([Room.deleteMany({}), Question.deleteMany({})])
})

describe('normalizeObjectId', () => {
  it('accepts valid ObjectId instances and 24-hex strings while rejecting null, bad strings, and operator objects', () => {
    const id = new mongoose.Types.ObjectId()
    expect(normalizeObjectId(id)).toBe(id.toString())
    expect(normalizeObjectId(id.toString())).toBe(id.toString())
    for (const bad of [null, undefined, '', 'not-an-id', '123', 42, { $ne: null }, [id.toString()]]) {
      expect(normalizeObjectId(bad)).toBeNull()
    }
  })
})

describe('resolveApprovedRoomQuestion', () => {
  const opts = [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }]

  it('returns the DB question when the room is active and the question is approved in that room', async () => {
    const room = await Room.create({ name: 'Active Room', teacher: teacher._id })
    const q = await Question.create({ roomId: room._id, type: 'MCQ', question: 'DB Q', status: 'approved', options: opts })

    const resolved = await resolveApprovedRoomQuestion({ room, rawQuestionId: String(q._id) })
    expect(resolved).not.toBeNull()
    expect(String(resolved._id)).toBe(String(q._id))
    expect(resolved.question).toBe('DB Q')
  })

  it('rejects ended rooms even for an approved question in that room', async () => {
    const endedByDate = await Room.create({ name: 'Ended Date', teacher: teacher._id, endedAt: new Date() })
    const endedByFlag = await Room.create({ name: 'Ended Flag', teacher: teacher._id, isActive: false })
    const q1 = await Question.create({ roomId: endedByDate._id, type: 'MCQ', question: 'Q1', status: 'approved', options: opts })
    const q2 = await Question.create({ roomId: endedByFlag._id, type: 'MCQ', question: 'Q2', status: 'approved', options: opts })

    expect(await resolveApprovedRoomQuestion({ room: endedByDate, rawQuestionId: String(q1._id) })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: endedByFlag, rawQuestionId: String(q2._id) })).toBeNull()
  })

  it('rejects cross-room questionIds, non-approved questions, non-existent IDs, and malformed values', async () => {
    const roomA = await Room.create({ name: 'Room A', teacher: teacher._id })
    const roomB = await Room.create({ name: 'Room B', teacher: teacher._id })

    const otherRoomQ = await Question.create({ roomId: roomB._id, type: 'MCQ', question: 'Other', status: 'approved', options: opts })
    const pendingQ = await Question.create({ roomId: roomA._id, type: 'MCQ', question: 'Draft', status: 'pending', options: opts })
    const rejectedQ = await Question.create({ roomId: roomA._id, type: 'MCQ', question: 'Rejected', status: 'rejected', options: opts })

    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: String(otherRoomQ._id) })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: String(pendingQ._id) })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: String(rejectedQ._id) })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: String(new mongoose.Types.ObjectId()) })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: 'not-an-id' })).toBeNull()
    expect(await resolveApprovedRoomQuestion({ room: roomA, rawQuestionId: { $ne: null } })).toBeNull()
  })
})

describe('isSocketAccountAllowed', () => {
  it('blocks missing, inactive, and unapproved/rejected teacher accounts while allowing approved users', () => {
    expect(isSocketAccountAllowed(null)).toBe(false)
    expect(isSocketAccountAllowed({ role: 'student', isActive: false })).toBe(false)
    expect(isSocketAccountAllowed({ role: 'teacher', teacherApprovalStatus: 'pending', isActive: true })).toBe(false)
    expect(isSocketAccountAllowed({ role: 'teacher', teacherApprovalStatus: 'rejected', isActive: true })).toBe(false)
    expect(isSocketAccountAllowed({ role: 'teacher', teacherApprovalStatus: 'approved', isActive: true })).toBe(true)
    expect(isSocketAccountAllowed({ role: 'student', isActive: true })).toBe(true)
  })
})
