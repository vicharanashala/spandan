import mongoose from 'mongoose'
import express from 'express'
import request from 'supertest'

jest.mock('../services/questionService.js', () => ({
  callLLM: jest.fn(),
  pickAvailableProvider: () => 'google'
}))

let currentAuthUser = null
jest.mock('../middleware/auth.js', () => ({
  authenticate: (req, _res, next) => { req.user = currentAuthUser; next() }
}))

const {
  extractAndSaveTopics,
  sanitizeExtractedPayload,
  listTopicsByRoom,
  computeTopicsToReview,
  enqueueTopicLLM,
  resetTopicRateLimitForTests
} = require('../services/topicService.js')
const transcriptsRouter = require('../routes/transcripts.js').default
const LectureTopic = require('../models/LectureTopic.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default

describe('Key Topics service & routes', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'topicServiceTest' })
  })

  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  beforeEach(async () => {
    resetTopicRateLimitForTests()
    await LectureTopic.deleteMany({})
    await Room.deleteMany({})
    await RoomMember.deleteMany({})
  })

  it('strips HTML tags from keywords, topic titles, and summaries', () => {
    const cleaned = sanitizeExtractedPayload({
      keywords: ['<b>Inertia</b>', '<script>alert(1)</script>Force', 'inertia'],
      topics: [{ title: '<i>Newton</i> Law', summary: 'Objects stay <a href="x">at rest</a>.' }]
    })
    expect(cleaned.keywords).toEqual(['Inertia', 'alert(1)Force'])
    expect(cleaned.topics).toEqual([{ title: 'Newton Law', summary: 'Objects stay at rest.' }])
  })

  it('returns null without throwing when LLM extraction fails', async () => {
    const roomId = new mongoose.Types.ObjectId()
    const llmCaller = jest.fn(async () => { throw new Error('Provider quota exceeded') })
    const res = await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 1,
      text: 'Newton first law states that an object remains at rest unless acted upon.',
      llmCaller
    })
    expect(res).toBeNull()
    expect(await LectureTopic.countDocuments({ room: roomId })).toBe(0)
  })

  it('de-duplicates extraction so the same room + segment is never extracted twice', async () => {
    const roomId = new mongoose.Types.ObjectId()
    const emitted = []
    const io = { to: (room) => ({ emit: (ev, payload) => emitted.push({ room, ev, payload }) }) }
    const llmCaller = jest.fn(async () => JSON.stringify({
      keywords: ['Gravity', 'Orbit', 'Mass'],
      topics: [{ title: 'Gravitation', summary: 'Masses attract each other.' }]
    }))

    const first = await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 2,
      text: 'Today we discuss universal gravitation and planetary orbits in detail.',
      io,
      llmCaller
    })
    const second = await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 2,
      text: 'Today we discuss universal gravitation and planetary orbits in detail.',
      io,
      llmCaller
    })

    expect(llmCaller).toHaveBeenCalledTimes(1)
    expect(first.segmentNumber).toBe(2)
    expect(second.segmentNumber).toBe(2)
    expect(await LectureTopic.countDocuments({ room: roomId })).toBe(1)
    expect(emitted).toHaveLength(1)
    expect(emitted[0]).toMatchObject({ room: 'PHY101', ev: 'topics:updated' })
  })

  it('enforces access control on GET /api/transcripts/topics/room/:roomId (403 for non-members)', async () => {
    const teacherId = new mongoose.Types.ObjectId()
    const studentId = new mongoose.Types.ObjectId()
    const outsiderId = new mongoose.Types.ObjectId()
    const room = await Room.create({
      name: 'Physics',
      code: 'TOP101',
      teacher: teacherId,
      isActive: true
    })
    await RoomMember.create({ roomId: room._id, studentId })
    await LectureTopic.create([
      { room: room._id, segmentNumber: 0, keywords: ['Vectors'], topics: [{ title: 'Vectors', summary: 'Intro' }] },
      { room: room._id, segmentNumber: 1, keywords: ['Force'], topics: [{ title: 'Forces', summary: 'Push or pull' }] }
    ])

    const app = express()
    app.use('/api/transcripts', transcriptsRouter)

    // Owner teacher -> 200, newest segment first
    currentAuthUser = { _id: teacherId, role: 'teacher' }
    const teacherRes = await request(app).get(`/api/transcripts/topics/room/${room._id}`)
    expect(teacherRes.status).toBe(200)
    expect(teacherRes.body.topics.map(t => t.segmentNumber)).toEqual([1, 0])

    // Joined student -> 200
    currentAuthUser = { _id: studentId, role: 'student' }
    const studentRes = await request(app).get(`/api/transcripts/topics/room/${room._id}`)
    expect(studentRes.status).toBe(200)
    expect(studentRes.body.topics).toHaveLength(2)

    // Non-member -> 403
    currentAuthUser = { _id: outsiderId, role: 'student' }
    const outsiderRes = await request(app).get(`/api/transcripts/topics/room/${room._id}`)
    expect(outsiderRes.status).toBe(403)
  })

  it('computes topics to review from wrong or missed poll segments only', () => {
    const topicDocs = [
      { segmentNumber: 0, keywords: ['Kinematics'], topics: [{ title: 'Motion', summary: 'Speed and velocity' }] },
      { segmentNumber: 1, keywords: ['Force'], topics: [{ title: 'Newton Laws', summary: 'F = ma' }] },
      { segmentNumber: 2, keywords: ['Energy'], topics: [{ title: 'Work & Energy', summary: 'Conservation' }] }
    ]
    const studentQuestions = [
      { segmentIndex: 0, answered: true, isCorrect: true },   // got it right -> excluded
      { segmentIndex: 1, answered: true, isCorrect: false },  // wrong -> include
      { segmentIndex: 2, answered: false, isCorrect: false }  // missed -> include
    ]
    const review = computeTopicsToReview(topicDocs, studentQuestions)
    expect(review.map(t => t.segmentNumber)).toEqual([2, 1])
  })

  it('lists topics sorted newest segment first', async () => {
    const roomId = new mongoose.Types.ObjectId()
    await LectureTopic.create([
      { room: roomId, segmentNumber: 1, keywords: ['A'], topics: [] },
      { room: roomId, segmentNumber: 3, keywords: ['C'], topics: [] },
      { room: roomId, segmentNumber: 2, keywords: ['B'], topics: [] }
    ])
    const list = await listTopicsByRoom(roomId)
    expect(list.map(t => t.segmentNumber)).toEqual([3, 2, 1])
  })

  it('extracts separate rolling chunks with distinct segment numbers and no duplicates on repeat', async () => {
    const roomId = new mongoose.Types.ObjectId()
    const llmCaller = jest.fn(async () => JSON.stringify({
      keywords: ['Wave', 'Frequency', 'Amplitude'],
      topics: [{ title: 'Wave Motion', summary: 'Energy travels through waves.' }]
    }))

    await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 0,
      text: 'First two minutes of lecture covering wave properties and amplitude.',
      llmCaller
    })
    await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 1,
      text: 'Next two minutes of lecture covering frequency and wavelength equations.',
      llmCaller
    })
    // Repeat trigger for segment 0 (e.g. timer close after rolling chunk already ran)
    await extractAndSaveTopics({
      roomId,
      roomCode: 'PHY101',
      segmentNumber: 0,
      text: 'First two minutes of lecture covering wave properties and amplitude.',
      llmCaller
    })

    expect(llmCaller).toHaveBeenCalledTimes(2)
    const list = await listTopicsByRoom(roomId)
    expect(list.map(t => t.segmentNumber)).toEqual([1, 0])
  })

  it('delays rather than drops LLM requests when rate limit is reached', async () => {
    const sleep = jest.fn(async () => {})
    let fakeNow = 100000
    const now = () => fakeNow
    const results = []

    const p1 = enqueueTopicLLM(async () => 'first', { sleep, now, maxRpm: 2 })
    const p2 = enqueueTopicLLM(async () => 'second', { sleep, now, maxRpm: 2 })
    const p3 = enqueueTopicLLM(async () => 'third', { sleep, now, maxRpm: 2 })
    results.push(...await Promise.all([p1, p2, p3]))

    expect(results).toEqual(['first', 'second', 'third'])
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep.mock.calls[0][0]).toBeGreaterThanOrEqual(50)
  })
})
