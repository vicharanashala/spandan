import mongoose from 'mongoose'
import express from 'express'
import request from 'supertest'

const mockRedis = { enabled: false, client: null }
jest.mock('../config/redis.js', () => ({
  isRedisEnabled: () => mockRedis.enabled,
  isRedisReady: () => mockRedis.enabled && !!mockRedis.client?.isReady,
  getRedisClient: () => mockRedis.client
}))

const mockCallLLM = jest.fn()
jest.mock('../services/questionService.js', () => ({
  callLLM: (...args) => mockCallLLM(...args),
  pickAvailableProvider: () => 'google'
}))

let currentAuthUser = null
jest.mock('../middleware/auth.js', () => ({
  authenticate: (req, _res, next) => { req.user = currentAuthUser; next() }
}))

const {
  SUBTITLE_LANGUAGES,
  isValidSubtitleLanguage,
  isSupportedTargetLanguage,
  isEchoedTranslation,
  translateChunk,
  translateChunkForLanguages,
  translateBatch,
  translateCueBatches,
  parseRetryDelayMs,
  clearTranslationState,
  MAX_CHUNK_CHARS
} = require('../services/translationService.js')
const transcriptsRouter = require('../routes/transcripts.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default
const Transcript = require('../models/Transcript.js').default

function createFakeIO() {
  const rooms = new Map() // roomName -> Set<socketId>
  const userSockets = new Map() // userChannel -> Set<socketId>
  const emitted = []

  const ensureSet = (map, key) => {
    if (!map.has(key)) map.set(key, new Set())
    return map.get(key)
  }

  return {
    rooms,
    userSockets,
    emitted,
    registerUserSocket(userId, socketId) {
      ensureSet(userSockets, `user:${userId}`).add(socketId)
    },
    sockets: { adapter: { rooms } },
    in(target) {
      const ids = userSockets.get(target) || new Set()
      return {
        socketsJoin(roomName) {
          const set = ensureSet(rooms, roomName)
          for (const id of ids) set.add(id)
        },
        socketsLeave(roomName) {
          const set = rooms.get(roomName)
          if (!set) return
          for (const id of ids) set.delete(id)
          if (set.size === 0) rooms.delete(roomName)
        }
      }
    },
    to(roomName) {
      return {
        emit(event, payload) {
          const recipients = [...(rooms.get(roomName) || [])]
          emitted.push({ roomName, event, payload, recipients })
        }
      }
    }
  }
}

describe('Live subtitle translation service & routes', () => {
  beforeEach(() => {
    clearTranslationState()
    mockCallLLM.mockReset()
    mockRedis.enabled = false
    mockRedis.client = null
  })

  describe('Language list validation', () => {
    it('supports off and all 7 expected languages', () => {
      const codes = SUBTITLE_LANGUAGES.map(l => l.code)
      expect(codes).toEqual(['hi', 'mr', 'ta', 'bn', 'te', 'ml', 'gu'])
      expect(isValidSubtitleLanguage('off')).toBe(true)
      for (const code of codes) {
        expect(isValidSubtitleLanguage(code)).toBe(true)
        expect(isSupportedTargetLanguage(code)).toBe(true)
      }
    })

    it('rejects removed, unsupported, or invalid language codes', () => {
      expect(isSupportedTargetLanguage('off')).toBe(false)
      for (const removed of ['es', 'fr', 'de', 'ar', 'zh', 'ja']) {
        expect(isValidSubtitleLanguage(removed)).toBe(false)
        expect(isSupportedTargetLanguage(removed)).toBe(false)
      }
      expect(isValidSubtitleLanguage('xx')).toBe(false)
      expect(isValidSubtitleLanguage('')).toBe(false)
      expect(isValidSubtitleLanguage(null)).toBe(false)
      expect(isValidSubtitleLanguage('english')).toBe(false)
    })

    it('names the language in full in translation prompts', async () => {
      mockCallLLM.mockResolvedValueOnce('నమస్కారం')
      await translateChunk('Hello', 'te')
      expect(mockCallLLM).toHaveBeenCalledTimes(1)
      expect(mockCallLLM.mock.calls[0][0]).toContain('into Telugu.')

      mockCallLLM.mockResolvedValueOnce(JSON.stringify(['നമസ്കാരം']))
      await translateBatch(['Hello'], 'ml', { skipQueue: true })
      expect(mockCallLLM).toHaveBeenCalledTimes(2)
      expect(mockCallLLM.mock.calls[1][0]).toContain('Translate to Malayalam.')
    })

    it('detects echoed English lines without false positives on numbers, math, names, short cues, or English', () => {
      expect(isEchoedTranslation('Today we study Newton laws of motion', 'Today we study Newton laws of motion', 'te')).toBe(true)
      expect(isEchoedTranslation('Today we study Newton laws of motion.', 'today we study newton laws of motion', 'hi')).toBe(true)
      expect(isEchoedTranslation('Today we study Newton laws of motion', 'నేడు మనం న్యూటన్ గమన నియమాలను అధ్యయనం చేస్తాము', 'te')).toBe(false)

      // False-positive guards
      expect(isEchoedTranslation('Today we study Newton laws of motion', 'Today we study Newton laws of motion', 'en')).toBe(false)
      expect(isEchoedTranslation('2026', '2026', 'hi')).toBe(false)
      expect(isEchoedTranslation('42', '42', 'te')).toBe(false)
      expect(isEchoedTranslation('f(x) = x^2 + 2x + 1', 'f(x) = x^2 + 2x + 1', 'hi')).toBe(false)
      expect(isEchoedTranslation('Isaac Newton', 'Isaac Newton', 'ta')).toBe(false)
      expect(isEchoedTranslation('Vishnu Kumar', 'Vishnu Kumar', 'ml')).toBe(false)
      expect(isEchoedTranslation('ok yes', 'ok yes', 'gu')).toBe(false)
    })
  })

  describe('Translate-once-per-language caching', () => {
    it('translates once per language and serves repeated requests from in-memory cache', async () => {
      const translator = jest.fn(async (text, lang) => `[${lang}] ${text}`)

      const first = await translateChunkForLanguages({
        roomId: 'room-1',
        text: 'Hello class',
        languages: ['hi', 'te', 'hi'], // duplicate language in same request
        translator
      })
      expect(translator).toHaveBeenCalledTimes(2)
      expect(first.get('hi').text).toBe('[hi] Hello class')
      expect(first.get('te').text).toBe('[te] Hello class')

      const second = await translateChunkForLanguages({
        roomId: 'room-1',
        text: 'Hello class',
        languages: ['hi', 'te'],
        translator
      })
      expect(translator).toHaveBeenCalledTimes(2)
      expect(second.get('hi').cached).toBe(true)
      expect(second.get('te').cached).toBe(true)
    })

    it('uses Redis cache when configured and ready', async () => {
      const store = new Map()
      mockRedis.enabled = true
      mockRedis.client = {
        isReady: true,
        get: jest.fn(async (k) => store.get(k) || null),
        set: jest.fn(async (k, v) => { store.set(k, v); return 'OK' })
      }
      const translator = jest.fn(async (text, lang) => `[${lang}] ${text}`)

      await translateChunk('Photosynthesis', 'ml', { translator })
      expect(mockRedis.client.set).toHaveBeenCalledTimes(1)

      // Clear in-memory cache to verify Redis hit works across instances
      clearTranslationState()
      const hit = await translateChunk('Photosynthesis', 'ml', { translator })
      expect(translator).toHaveBeenCalledTimes(1)
      expect(hit.cached).toBe(true)
      expect(hit.text).toBe('[ml] Photosynthesis')
    })

    it('caps overly long chunks before translating', async () => {
      const longText = 'a'.repeat(MAX_CHUNK_CHARS + 200)
      const translator = jest.fn(async (text) => text.toUpperCase())
      const res = await translateChunk(longText, 'gu', { translator })
      expect(translator.mock.calls[0][0]).toHaveLength(MAX_CHUNK_CHARS)
      expect(res.originalText).toHaveLength(MAX_CHUNK_CHARS)
    })
  })

  describe('Fallback on failure or timeout', () => {
    it('falls back to original text when translator throws', async () => {
      const translator = jest.fn(async () => { throw new Error('Provider down') })
      const res = await translateChunk('Newton first law', 'hi', { translator })
      expect(res.fallback).toBe(true)
      expect(res.text).toBe('Newton first law')
      expect(res.originalText).toBe('Newton first law')
    })

    it('falls back to original text on timeout and does not cache the failure', async () => {
      let calls = 0
      const translator = jest.fn(async (text) => {
        calls += 1
        if (calls === 1) {
          await new Promise(resolve => setTimeout(resolve, 60))
          return 'too late'
        }
        return 'Translated OK'
      })

      const timedOut = await translateChunk('Gravity', 'mr', { translator, timeoutMs: 15 })
      expect(timedOut.fallback).toBe(true)
      expect(timedOut.text).toBe('Gravity')

      const recovered = await translateChunk('Gravity', 'mr', { translator, timeoutMs: 500 })
      expect(recovered.fallback).toBe(false)
      expect(recovered.text).toBe('Translated OK')
    })
  })

  describe('Batch translation, mismatch retry, and 429 handling', () => {
    it('batches cues into groups of 25 and preserves order', async () => {
      const cues = Array.from({ length: 30 }, (_, i) => ({ startMs: i * 1000, endMs: (i + 1) * 1000, text: `Line ${i}` }))
      const batchTranslator = jest.fn(async (texts, lang) => JSON.stringify(texts.map(t => `[${lang}] ${t}`)))

      const result = await translateCueBatches(cues, 'hi', { batchTranslator, skipQueue: true })
      expect(batchTranslator).toHaveBeenCalledTimes(2)
      expect(batchTranslator.mock.calls[0][0]).toHaveLength(25)
      expect(batchTranslator.mock.calls[1][0]).toHaveLength(5)
      expect(result).toHaveLength(30)
      expect(result[0].text).toBe('[hi] Line 0')
      expect(result[29].text).toBe('[hi] Line 29')
    })

    it('retries once on array-length mismatch and falls back only for the failing batch', async () => {
      let calls = 0
      const batchTranslator = jest.fn(async (texts) => {
        calls += 1
        if (calls <= 2) return JSON.stringify(['only one item']) // both attempts mismatch for batch 1
        return JSON.stringify(texts.map(t => `OK:${t}`))
      })

      const cues = [
        { startMs: 0, endMs: 1000, text: 'A' },
        { startMs: 1000, endMs: 2000, text: 'B' },
        { startMs: 2000, endMs: 3000, text: 'C' },
        { startMs: 3000, endMs: 4000, text: 'D' }
      ]
      const res = await translateCueBatches(cues, 'te', { batchSize: 2, batchTranslator, skipQueue: true })
      expect(batchTranslator).toHaveBeenCalledTimes(3) // 2 attempts for batch 1 + 1 for batch 2
      expect(res[0]).toMatchObject({ text: 'A', fallback: true })
      expect(res[1]).toMatchObject({ text: 'B', fallback: true })
      expect(res[2]).toMatchObject({ text: 'OK:C', fallback: false })
      expect(res[3]).toMatchObject({ text: 'OK:D', fallback: false })
    })

    it('reads "retry in Ns" on 429, waits, and retries once', async () => {
      expect(parseRetryDelayMs(new Error('429 Please retry in 3.2s'))).toBe(3200)
      const sleep = jest.fn(async () => {})
      let calls = 0
      const batchTranslator = jest.fn(async (texts) => {
        calls += 1
        if (calls === 1) throw new Error('Google API error: 429 - Please retry in 1.5s.')
        return JSON.stringify(texts.map(t => `HI:${t}`))
      })

      const res = await translateBatch(['Hello'], 'hi', { batchTranslator, sleep, skipQueue: true })
      expect(sleep).toHaveBeenCalledWith(1500)
      expect(batchTranslator).toHaveBeenCalledTimes(2)
      expect(res[0]).toMatchObject({ text: 'HI:Hello', fallback: false })
    })
  })

  describe('Delivery & no-language skip (routes + in-memory Mongo)', () => {
    let app, io, teacherId, studentAId, studentBId, room

    beforeAll(async () => {
      await mongoose.connect(process.env.MONGO_URL, { dbName: 'translationServiceTest' })
    })

    afterAll(async () => {
      await mongoose.connection.dropDatabase()
      await mongoose.disconnect()
    })

    beforeEach(async () => {
      teacherId = new mongoose.Types.ObjectId()
      studentAId = new mongoose.Types.ObjectId()
      studentBId = new mongoose.Types.ObjectId()
      room = await Room.create({
        name: 'Physics 101',
        code: `PHY${Math.floor(100 + Math.random() * 899)}`,
        teacher: teacherId,
        isActive: true
      })
      await RoomMember.create({ roomId: room._id, studentId: studentAId })
      await RoomMember.create({ roomId: room._id, studentId: studentBId })

      io = createFakeIO()
      io.registerUserSocket(studentAId, 'sock-a')
      io.registerUserSocket(studentBId, 'sock-b')

      app = express()
      app.use(express.json())
      app.set('io', io)
      app.use('/api/transcripts', transcriptsRouter)
    })

    it('skips translation completely when no student has chosen a language', async () => {
      currentAuthUser = { _id: teacherId, role: 'teacher' }
      const res = await request(app)
        .post('/api/transcripts/live-chunk')
        .send({ roomId: String(room._id), sequence: 1, text: 'Welcome to class' })

      expect(res.status).toBe(200)
      expect(res.body.skipped).toBe(true)
      expect(mockCallLLM).not.toHaveBeenCalled()
      expect(io.emitted).toHaveLength(0)
      expect(await Transcript.countDocuments({ roomId: room._id })).toBe(0)
    })

    it('delivers captions only to students who chose a language and nothing to students with off', async () => {
      // Student A chooses Hindi; Student B leaves subtitles off
      currentAuthUser = { _id: studentAId, role: 'student' }
      const subRes = await request(app)
        .post('/api/transcripts/subtitle-language')
        .send({ roomId: String(room._id), language: 'hi' })
      expect(subRes.status).toBe(200)

      currentAuthUser = { _id: studentBId, role: 'student' }
      const offRes = await request(app)
        .post('/api/transcripts/subtitle-language')
        .send({ roomId: String(room._id), language: 'off' })
      expect(offRes.status).toBe(200)

      mockCallLLM.mockResolvedValue('कक्षा में स्वागत है')
      currentAuthUser = { _id: teacherId, role: 'teacher' }
      const chunkRes = await request(app)
        .post('/api/transcripts/live-chunk')
        .send({ roomId: String(room._id), sequence: 2, text: 'Welcome to class' })

      expect(chunkRes.status).toBe(200)
      expect(mockCallLLM).toHaveBeenCalledTimes(1)
      expect(io.emitted).toHaveLength(1)
      expect(io.emitted[0].roomName).toBe(`room:${room._id}:lang:hi`)
      expect(io.emitted[0].recipients).toEqual(['sock-a'])
      expect(io.emitted[0].payload.text).toBe('कक्षा में स्वागत है')
      expect(io.emitted[0].payload.originalText).toBe('Welcome to class')
      // Display-only: nothing stored in Transcript collection
      expect(await Transcript.countDocuments({ roomId: room._id })).toBe(0)
    })
  })
})
