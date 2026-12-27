import mongoose from 'mongoose'
import express from 'express'
import request from 'supertest'

jest.mock('../config/redis.js', () => ({
  isRedisEnabled: () => false,
  isRedisReady: () => false,
  getRedisClient: () => null
}))

jest.mock('../services/questionService.js', () => ({
  callLLM: jest.fn(),
  pickAvailableProvider: () => 'google'
}))

let currentAuthUser = null
jest.mock('../middleware/auth.js', () => ({
  authenticate: (req, _res, next) => { req.user = currentAuthUser; next() }
}))

const {
  isValidYouTubeVideoId,
  extractYouTubeVideoId,
  isAllowedYouTubeFetchUrl,
  parseJson3Captions,
  parseXmlCaptions,
  getRoomVideoCaptions,
  clearYouTubeCaptionCache
} = require('../services/youtubeCaptionService.js')
const { clearTranslationState } = require('../services/translationService.js')
const transcriptsRouter = require('../routes/transcripts.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default
const Transcript = require('../models/Transcript.js').default

const SAMPLE_WATCH_HTML = `
  <html><body><script>
    var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en","languageCode":"en","kind":"asr"}]}}};
  </script></body></html>
`

const SAMPLE_JSON3 = {
  events: [
    { tStartMs: 0, dDurationMs: 2500, segs: [{ utf8: 'Hello students' }] },
    { tStartMs: 2500, dDurationMs: 2500, segs: [{ utf8: 'welcome to physics' }] },
    { tStartMs: 12000, dDurationMs: 3000, segs: [{ utf8: 'Today we study gravity' }] }
  ]
}

describe('YouTube caption service & fallback chain', () => {
  beforeEach(() => {
    clearYouTubeCaptionCache()
    clearTranslationState()
  })

  describe('Video ID validation', () => {
    it('accepts valid 11-character YouTube IDs and URLs', () => {
      expect(isValidYouTubeVideoId('dQw4w9WgXcQ')).toBe(true)
      expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
      expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10')).toBe('dQw4w9WgXcQ')
      expect(extractYouTubeVideoId('https://www.youtube.com/live/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
      expect(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    })

    it('rejects arbitrary URLs and malformed IDs', () => {
      expect(isValidYouTubeVideoId('short')).toBe(false)
      expect(isValidYouTubeVideoId('../../../etc')).toBe(false)
      expect(extractYouTubeVideoId('https://evil.example.com/watch?v=dQw4w9WgXcQ')).toBeNull()
      expect(extractYouTubeVideoId('http://127.0.0.1:3000/secret')).toBeNull()
      expect(extractYouTubeVideoId('')).toBeNull()
      expect(extractYouTubeVideoId(null)).toBeNull()
    })

    it('allows only https://www.youtube.com/ hosts and rejects all others', () => {
      expect(isAllowedYouTubeFetchUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true)
      expect(isAllowedYouTubeFetchUrl('https://www.youtube.com/youtubei/v1/player?key=abc')).toBe(true)
      expect(isAllowedYouTubeFetchUrl('https://video.google.com/timedtext?v=123')).toBe(false)
      expect(isAllowedYouTubeFetchUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(false)
      expect(isAllowedYouTubeFetchUrl('https://evil.example.com/https://www.youtube.com/')).toBe(false)
    })
  })

  describe('Fallback order & translate-once caching', () => {
    it('returns youtube-track with grouped translated cues and caches both cues and translations', async () => {
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) {
          return { ok: true, text: async () => SAMPLE_WATCH_HTML }
        }
        return { ok: true, json: async () => SAMPLE_JSON3 }
      })
      const batchTranslator = jest.fn(async (texts, lang) => JSON.stringify(texts.map(t => `[${lang}] ${t}`)))
      const room = { _id: 'r1', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

      const first = await getRoomVideoCaptions({ room, language: 'hi', fetcher, batchTranslator, skipQueue: true, waitForTranslation: true })
      expect(first.source).toBe('youtube-track')
      expect(first.status).toBe('ready')
      expect(first.cues).toHaveLength(2)
      expect(first.cues[0]).toMatchObject({
        startMs: 0,
        endMs: 5000,
        text: '[hi] Hello students welcome to physics',
        originalText: 'Hello students welcome to physics'
      })
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(batchTranslator).toHaveBeenCalledTimes(1) // 1 batch for all cues

      // Second student requesting same video & language hits per-video+language cache
      const second = await getRoomVideoCaptions({ room, language: 'hi', fetcher, batchTranslator, skipQueue: true })
      expect(second.status).toBe('ready')
      expect(second.cues).toHaveLength(2)
      expect(fetcher).toHaveBeenCalledTimes(2)
      expect(batchTranslator).toHaveBeenCalledTimes(1)
    })

    it('returns English cues with status=translating immediately when background translation is in progress', async () => {
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) return { ok: true, text: async () => SAMPLE_WATCH_HTML }
        return { ok: true, json: async () => SAMPLE_JSON3 }
      })
      const batchTranslator = jest.fn(async (texts, lang) => {
        await new Promise(r => setTimeout(r, 40))
        return JSON.stringify(texts.map(t => `[${lang}] ${t}`))
      })
      const room = { _id: 'r_prog', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

      const immediate = await getRoomVideoCaptions({ room, language: 'fr', fetcher, batchTranslator, skipQueue: true })
      expect(immediate.source).toBe('youtube-track')
      expect(immediate.status).toBe('translating')
      expect(immediate.cues[0].text).toBe('Hello students welcome to physics')

      // After background batch finishes, next poll gets status=ready with French cues from cache
      await new Promise(r => setTimeout(r, 80))
      const ready = await getRoomVideoCaptions({ room, language: 'fr', fetcher, batchTranslator, skipQueue: true })
      expect(ready.status).toBe('ready')
      expect(ready.cues[0].text).toBe('[fr] Hello students welcome to physics')
      expect(batchTranslator).toHaveBeenCalledTimes(1)
    })

    it('falls back to audio-fallback when video has no caption tracks', async () => {
      const fetcher = jest.fn(async () => ({
        ok: true,
        text: async () => '<html><body>no captions here</body></html>'
      }))
      const room = { _id: 'r2', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/live/dQw4w9WgXcQ' } }

      const res = await getRoomVideoCaptions({ room, language: 'es', fetcher })
      expect(res.source).toBe('audio-fallback')
      expect(res.cues).toEqual([])
    })

    it('returns unavailable when room has no valid YouTube video URL', async () => {
      const fetcher = jest.fn()
      const room = { _id: 'r3', settings: { mode: 'video', videoUrl: 'https://evil.example.com/v.mp4' } }

      const res = await getRoomVideoCaptions({ room, language: 'hi', fetcher })
      expect(res.source).toBe('unavailable')
      expect(res.cues).toEqual([])
      expect(fetcher).not.toHaveBeenCalled()
    })

    it('parses empty json3 cleanly', () => {
      expect(parseJson3Captions({ events: [] })).toEqual([])
    })

    it('uses InnerTube player API and parses XML timedtext format 3 with HTML entities', async () => {
      const watchHtmlWithKey = `
        <html><script>
          var cfg = {"INNERTUBE_API_KEY":"test_key_123"};
          var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://evil.example.com/bad","languageCode":"en"}]}}};
        </script></html>
      `
      const xmlBody = `<?xml version="1.0" encoding="utf-8" ?><timedtext format="3"><body><p t="1000" d="2000">Newton&#39;s first law &amp; inertia</p></body></timedtext>`
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) return { ok: true, text: async () => watchHtmlWithKey }
        if (url.includes('/youtubei/v1/player')) {
          return {
            ok: true,
            json: async () => ({
              captions: {
                playerCaptionsTracklistRenderer: {
                  captionTracks: [
                    { baseUrl: 'https://evil.example.com/hijack', languageCode: 'en' },
                    { baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en', languageCode: 'en' }
                  ]
                }
              }
            })
          }
        }
        return { ok: true, text: async () => xmlBody }
      })
      const batchTranslator = jest.fn(async (texts, lang) => JSON.stringify(texts.map(t => `[${lang}] ${t}`)))
      const room = { _id: 'r4', settings: { mode: 'video', videoUrl: 'https://youtu.be/dQw4w9WgXcQ' } }

      const res = await getRoomVideoCaptions({ room, language: 'hi', fetcher, batchTranslator, skipQueue: true, waitForTranslation: true })
      expect(res.source).toBe('youtube-track')
      expect(res.cues).toHaveLength(1)
      expect(res.cues[0].originalText).toBe("Newton's first law & inertia")
      expect(res.cues[0].text).toBe("[hi] Newton's first law & inertia")
      expect(fetcher).toHaveBeenCalledTimes(3)
    })

    it('parses legacy <text start="" dur=""> XML captions', () => {
      const legacy = '<transcript><text start="1.5" dur="2.0">Hello &quot;world&quot;</text></transcript>'
      const cues = parseXmlCaptions(legacy)
      expect(cues).toEqual([{ startMs: 1500, endMs: 3500, text: 'Hello "world"' }])
    })
  })

  describe('GET /api/transcripts/video-captions/:roomId', () => {
    let app, teacherId, studentId

    beforeAll(async () => {
      await mongoose.connect(process.env.MONGO_URL, { dbName: 'youtubeCaptionRouteTest' })
    })

    afterAll(async () => {
      await mongoose.connection.dropDatabase()
      await mongoose.disconnect()
    })

    beforeEach(async () => {
      teacherId = new mongoose.Types.ObjectId()
      studentId = new mongoose.Types.ObjectId()
      app = express()
      app.use('/api/transcripts', transcriptsRouter)
    })

    it('returns unavailable when Video Mode room has invalid videoUrl and stores nothing in DB', async () => {
      const room = await Room.create({
        name: 'Video Room',
        code: `VID${Math.floor(100 + Math.random() * 899)}`,
        teacher: teacherId,
        settings: { mode: 'video', videoUrl: 'not-a-youtube-url' }
      })
      await RoomMember.create({ roomId: room._id, studentId })

      currentAuthUser = { _id: studentId, role: 'student' }
      const res = await request(app).get(`/api/transcripts/video-captions/${room._id}?lang=hi`)

      expect(res.status).toBe(200)
      expect(res.body.source).toBe('unavailable')
      expect(res.body.cues).toEqual([])
      expect(await Transcript.countDocuments({ roomId: room._id })).toBe(0)
    })

    it('rejects unsupported language codes with 400', async () => {
      const room = await Room.create({
        name: 'Video Room 2',
        code: `VID${Math.floor(100 + Math.random() * 899)}`,
        teacher: teacherId,
        settings: { mode: 'video', videoUrl: 'https://youtu.be/dQw4w9WgXcQ' }
      })
      currentAuthUser = { _id: studentId, role: 'student' }
      const res = await request(app).get(`/api/transcripts/video-captions/${room._id}?lang=zz`)
      expect(res.status).toBe(400)
    })
  })
})
