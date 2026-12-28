import mongoose from 'mongoose'
import express from 'express'
import request from 'supertest'

jest.mock('../config/redis.js', () => ({
  isRedisEnabled: () => false,
  isRedisReady: () => false,
  getRedisClient: () => null
}))

const mockCallLLM = jest.fn()
jest.mock('../services/questionService.js', () => ({
  callLLM: (...args) => mockCallLLM(...args),
  pickAvailableProvider: () => 'google'
}))

let currentAuthUser = null
jest.mock('../middleware/auth.js', () => ({
  authenticate: (req, _res, next) => { req.user = currentAuthUser; next() },
  authorize: () => (_req, _res, next) => next(),
  requireApprovedTeacher: (_req, _res, next) => next()
}))

const {
  groupCuesIntoSegments,
  extractAndSaveTopics,
  scheduleVideoTopicExtraction,
  listTopicsByRoom,
  resetTopicRateLimitForTests,
  MAX_TOPIC_RPM,
  VIDEO_TOPIC_SEGMENT_MS
} = require('../services/topicService.js')
const {
  getRoomVideoCaptions,
  preloadVideoCaptionsAndTopics,
  clearYouTubeCaptionCache
} = require('../services/youtubeCaptionService.js')
const { clearTranslationState } = require('../services/translationService.js')
const roomsRouter = require('../routes/rooms.js').default
const transcriptsRouter = require('../routes/transcripts.js').default
const LectureTopic = require('../models/LectureTopic.js').default
const Room = require('../models/Room.js').default
require('../models/User.js')

const VIDEO_ID = 'dQw4w9WgXcQ'
const VIDEO_URL = `https://www.youtube.com/watch?v=${VIDEO_ID}`

const SAMPLE_WATCH_HTML = `
  <html><body><script>
    var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=${VIDEO_ID}&lang=en","languageCode":"en","kind":"asr"}]}}};
  </script></body></html>
`

const SAMPLE_JSON3_MULTI_SEG = {
  events: [
    { tStartMs: 0, dDurationMs: 5000, segs: [{ utf8: 'Welcome to physics where we study Newton laws of motion and inertia.' }] },
    { tStartMs: 60000, dDurationMs: 5000, segs: [{ utf8: 'Objects remain at rest unless acted upon by an external unbalanced force.' }] },
    { tStartMs: 120000, dDurationMs: 5000, segs: [{ utf8: 'Now in the second segment we explore energy conservation and kinetic energy.' }] },
    { tStartMs: 185000, dDurationMs: 5000, segs: [{ utf8: 'Potential energy transforms into kinetic energy as objects fall under gravity.' }] },
    { tStartMs: 250000, dDurationMs: 2000, segs: [{ utf8: 'Too short.' }] }
  ]
}

function makeYouTubeFetcher(json3 = SAMPLE_JSON3_MULTI_SEG) {
  return jest.fn(async (url) => {
    if (url.includes('/watch?v=')) {
      return { ok: true, text: async () => SAMPLE_WATCH_HTML }
    }
    return { ok: true, json: async () => json3 }
  })
}

async function flushAsync() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setTimeout(resolve, 40))
}

describe('Video caption -> Key Topics integration', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'videoTopicExtractionTest' })
  })

  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  beforeEach(async () => {
    resetTopicRateLimitForTests()
    clearYouTubeCaptionCache()
    clearTranslationState()
    mockCallLLM.mockReset()
    await LectureTopic.deleteMany({})
    await Room.deleteMany({})
  })

  it('uses a queue limit strictly under 12 requests per minute', () => {
    expect(MAX_TOPIC_RPM).toBeLessThan(12)
    expect(VIDEO_TOPIC_SEGMENT_MS).toBe(120000)
  })

  it('groups timestamped caption cues into ~2-minute segments', () => {
    const segments = groupCuesIntoSegments([
      { startMs: 0, endMs: 4000, text: 'First cue' },
      { startMs: 119000, endMs: 120000, text: 'Still segment zero' },
      { startMs: 120000, endMs: 125000, text: 'Starts segment one' },
      { startMs: 245000, endMs: 250000, text: 'Starts segment two' },
      { startMs: 255000, endMs: 260000, text: '   ' }
    ])

    expect(segments).toEqual([
      { segmentNumber: 0, text: 'First cue Still segment zero' },
      { segmentNumber: 1, text: 'Starts segment one' },
      { segmentNumber: 2, text: 'Starts segment two' }
    ])
  })

  it('caches extracted topics by videoId + segmentNumber so a second room reuses them with one LLM call', async () => {
    const roomA = new mongoose.Types.ObjectId()
    const roomB = new mongoose.Types.ObjectId()
    const emitted = []
    const io = { to: (code) => ({ emit: (ev, payload) => emitted.push({ code, ev, payload }) }) }
    const llmCaller = jest.fn(async () => JSON.stringify({
      keywords: ['Inertia', 'Force', 'Motion'],
      topics: [{ title: 'Newton First Law', summary: 'Objects keep their state of motion unless acted upon.' }]
    }))

    const text = 'Welcome to physics where we study Newton laws of motion and inertia in detail.'
    const first = await extractAndSaveTopics({
      roomId: roomA,
      roomCode: 'RMAAAA',
      segmentNumber: 0,
      text,
      io,
      llmCaller,
      videoId: VIDEO_ID
    })
    const second = await extractAndSaveTopics({
      roomId: roomB,
      roomCode: 'RMBBBB',
      segmentNumber: 0,
      text,
      io,
      llmCaller,
      videoId: VIDEO_ID
    })

    expect(llmCaller).toHaveBeenCalledTimes(1)
    expect(first.keywords).toEqual(['Inertia', 'Force', 'Motion'])
    expect(second.keywords).toEqual(['Inertia', 'Force', 'Motion'])
    expect(await LectureTopic.countDocuments({ room: roomA })).toBe(1)
    expect(await LectureTopic.countDocuments({ room: roomB })).toBe(1)
    expect(emitted.map(e => e.code)).toEqual(['RMAAAA', 'RMBBBB'])
    expect(emitted.every(e => e.ev === 'topics:updated')).toBe(true)
  })

  it('shares a single in-flight LLM call when two rooms load the same videoId + segment concurrently', async () => {
    const roomA = new mongoose.Types.ObjectId()
    const roomB = new mongoose.Types.ObjectId()
    const llmCaller = jest.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 25))
      return JSON.stringify({
        keywords: ['Energy', 'Gravity'],
        topics: [{ title: 'Conservation of Energy', summary: 'Energy transforms between potential and kinetic.' }]
      })
    })
    const text = 'Potential energy transforms into kinetic energy as objects fall under gravity.'

    const [a, b] = await Promise.all([
      extractAndSaveTopics({ roomId: roomA, roomCode: 'CONCA1', segmentNumber: 1, text, llmCaller, videoId: VIDEO_ID }),
      extractAndSaveTopics({ roomId: roomB, roomCode: 'CONCB1', segmentNumber: 1, text, llmCaller, videoId: VIDEO_ID })
    ])

    expect(llmCaller).toHaveBeenCalledTimes(1)
    expect(a.segmentNumber).toBe(1)
    expect(b.segmentNumber).toBe(1)
    expect(await LectureTopic.countDocuments({ room: roomA })).toBe(1)
    expect(await LectureTopic.countDocuments({ room: roomB })).toBe(1)
  })

  it('skips segments under 30 chars, saves valid ~2-min segments, and logs started/skipped/succeeded', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const room = await Room.create({
        name: 'Video Physics',
        code: 'VPHY01',
        teacher: new mongoose.Types.ObjectId(),
        settings: { mode: 'video', videoUrl: VIDEO_URL }
      })
      const llmCaller = jest.fn(async (_prompt) => JSON.stringify({
        keywords: ['Physics', 'Concept'],
        topics: [{ title: 'Lecture Topic', summary: 'Summary of segment.' }]
      }))
      const cues = [
        { startMs: 0, endMs: 5000, text: 'Welcome to physics where we study Newton laws of motion and inertia.' },
        { startMs: 120000, endMs: 125000, text: 'Now we explore conservation of energy and kinetic energy calculations.' },
        { startMs: 250000, endMs: 252000, text: 'Too short.' }
      ]

      const scheduled = scheduleVideoTopicExtraction({ room, videoId: VIDEO_ID, cues, llmCaller })
      await flushAsync()

      expect(scheduled).toBe(2)
      expect(llmCaller).toHaveBeenCalledTimes(2)
      const docs = await listTopicsByRoom(room._id)
      expect(docs.map(d => d.segmentNumber)).toEqual([1, 0])

      const logs = logSpy.mock.calls.map(c => c.join(' '))
      expect(logs.some(l => l.includes('[topics] started'))).toBe(true)
      expect(logs.some(l => l.includes('[topics] skipped: text too short'))).toBe(true)
      expect(logs.some(l => l.includes('[topics] succeeded') && l.includes('keywords=2') && l.includes('topics=1'))).toBe(true)
    } finally {
      logSpy.mockRestore()
    }
  })

  it('starts the video topic queue only once per roomId+videoId and skips logging when all segments already exist', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const room = await Room.create({
        name: 'Single Start Room',
        code: 'VONE01',
        teacher: new mongoose.Types.ObjectId(),
        settings: { mode: 'video', videoUrl: VIDEO_URL }
      })
      const llmCaller = jest.fn(async () => JSON.stringify({
        keywords: ['Optics'],
        topics: [{ title: 'Light Waves', summary: 'Reflection and refraction.' }]
      }))
      const cues = [
        { startMs: 0, endMs: 5000, text: 'Welcome to optics where we study light waves, reflection, and refraction.' },
        { startMs: 120000, endMs: 125000, text: 'Now we derive Snell law and calculate the refractive index of glass.' }
      ]

      const first = scheduleVideoTopicExtraction({ room, videoId: VIDEO_URL.slice(-11), cues, llmCaller })
      const second = scheduleVideoTopicExtraction({ room, videoId: VIDEO_URL.slice(-11), cues, llmCaller })
      await flushAsync()

      expect(first).toBe(2)
      expect(second).toBe(0)
      expect(llmCaller).toHaveBeenCalledTimes(2)
      const startedLogs = logSpy.mock.calls.map(c => c.join(' ')).filter(l => l.includes('[topics] started video topic queue'))
      expect(startedLogs).toHaveLength(1)

      // Reset in-memory started set to simulate a server restart when all segments already exist in DB.
      resetTopicRateLimitForTests()
      logSpy.mockClear()
      llmCaller.mockClear()

      scheduleVideoTopicExtraction({ room, videoId: VIDEO_URL.slice(-11), cues, llmCaller })
      await flushAsync()

      expect(llmCaller).not.toHaveBeenCalled()
      const restartedLogs = logSpy.mock.calls.map(c => c.join(' ')).filter(l => l.includes('[topics] started video topic queue'))
      expect(restartedLogs).toHaveLength(0)
    } finally {
      logSpy.mockRestore()
    }
  })

  it('never breaks captions when LLM extraction fails and logs failed reason', async () => {
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const room = await Room.create({
        name: 'Resilient Video Room',
        code: 'VRES01',
        teacher: new mongoose.Types.ObjectId(),
        settings: { mode: 'video', videoUrl: VIDEO_URL }
      })
      const fetcher = makeYouTubeFetcher()
      const batchTranslator = jest.fn(async (texts, lang) => JSON.stringify(texts.map(t => `[${lang}] ${t}`)))
      const failingLlm = jest.fn(async () => { throw new Error('Quota exhausted') })

      const res = await getRoomVideoCaptions({
        room,
        language: 'hi',
        fetcher,
        batchTranslator,
        skipQueue: true,
        waitForTranslation: true,
        topicLlmCaller: failingLlm
      })
      await flushAsync()

      expect(res.source).toBe('youtube-track')
      expect(res.status).toBe('ready')
      expect(res.cues.length).toBeGreaterThan(0)
      expect(await LectureTopic.countDocuments({ room: room._id })).toBe(0)

      const warnings = warnSpy.mock.calls.map(c => c.join(' '))
      expect(warnings.some(w => w.includes('[topics] failed') && w.includes('Quota exhausted'))).toBe(true)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('preloadVideoCaptionsAndTopics loads cues and saves LectureTopic docs readable via existing API', async () => {
    const teacherId = new mongoose.Types.ObjectId()
    const room = await Room.create({
      name: 'Preload Video Room',
      code: 'VPRE01',
      teacher: teacherId,
      settings: { mode: 'video', videoUrl: VIDEO_URL }
    })
    const fetcher = makeYouTubeFetcher()
    const llmCaller = jest.fn(async () => JSON.stringify({
      keywords: ['Motion', 'Energy'],
      topics: [{ title: 'Core Concept', summary: 'Key concept from video.' }]
    }))

    const result = await preloadVideoCaptionsAndTopics({ room, fetcher, llmCaller })
    await flushAsync()

    expect(result.videoId).toBe(VIDEO_ID)
    expect(result.scheduled).toBe(2)

    const app = express()
    app.use('/api/transcripts', transcriptsRouter)
    currentAuthUser = { _id: teacherId, role: 'teacher' }
    const apiRes = await request(app).get(`/api/transcripts/topics/room/${room._id}`)
    expect(apiRes.status).toBe(200)
    expect(apiRes.body.topics.map(t => t.segmentNumber)).toEqual([1, 0])
  })

  it('automatically triggers caption preload and topic extraction on POST /api/rooms and PUT /api/rooms/:id', async () => {
    const teacherId = new mongoose.Types.ObjectId()
    await mongoose.connection.collection('users').insertOne({
      _id: teacherId,
      name: 'Test Teacher',
      email: 'teacher-video-topics@example.com',
      role: 'teacher',
      authProvider: 'google'
    })
    currentAuthUser = { _id: teacherId, role: 'teacher' }
    const originalFetch = global.fetch
    global.fetch = makeYouTubeFetcher()
    mockCallLLM.mockResolvedValue(JSON.stringify({
      keywords: ['Inertia', 'Energy'],
      topics: [{ title: 'Auto Topic', summary: 'Extracted automatically on server.' }]
    }))

    try {
      const app = express()
      app.use(express.json())
      app.use('/api/rooms', roomsRouter)

      // 1) POST /api/rooms with Video Mode + videoUrl
      const createRes = await request(app).post('/api/rooms').send({
        name: 'Auto Video Room',
        settings: { mode: 'video', videoUrl: VIDEO_URL }
      })
      expect(createRes.status).toBe(201)
      await flushAsync()
      await flushAsync()

      expect(await LectureTopic.countDocuments({ room: createRes.body.room._id })).toBe(2)

      // 2) PUT /api/rooms/:id switching a normal room into Video Mode with same videoUrl (cache hit -> 0 extra LLM calls)
      const callsAfterCreate = mockCallLLM.mock.calls.length
      const normalRoom = await Room.create({
        name: 'Switched Room',
        code: 'VSWI01',
        teacher: teacherId,
        settings: { mode: 'normal', videoUrl: '' }
      })
      const updateRes = await request(app).put(`/api/rooms/${normalRoom._id}`).send({
        settings: { mode: 'video', videoUrl: VIDEO_URL }
      })
      expect(updateRes.status).toBe(200)
      await flushAsync()
      await flushAsync()

      expect(await LectureTopic.countDocuments({ room: normalRoom._id })).toBe(2)
      expect(mockCallLLM.mock.calls.length).toBe(callsAfterCreate)
    } finally {
      global.fetch = originalFetch
    }
  })
})
