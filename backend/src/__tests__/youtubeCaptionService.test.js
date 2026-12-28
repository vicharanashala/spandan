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
  buildPrioritizedCueBatches,
  getRoomVideoCaptions,
  getCachedGoodCuesForTests,
  getTranslatedTrackCacheEntryForTests,
  PARTIAL_TRACK_CACHE_TTL_MS,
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

    it('returns pending cues (text="" pending=true) while background translation is in progress instead of English fallback', async () => {
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) return { ok: true, text: async () => SAMPLE_WATCH_HTML }
        return { ok: true, json: async () => SAMPLE_JSON3 }
      })
      const batchTranslator = jest.fn(async (texts, lang) => {
        await new Promise(r => setTimeout(r, 40))
        return JSON.stringify(texts.map(t => `[${lang}] ${t}`))
      })
      const room = { _id: 'r_prog', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

      const immediate = await getRoomVideoCaptions({ room, language: 'te', fetcher, batchTranslator, skipQueue: true })
      expect(immediate.source).toBe('youtube-track')
      expect(immediate.status).toBe('translating')
      expect(immediate.cues[0].pending).toBe(true)
      expect(immediate.cues[0].text).toBe('')
      expect(immediate.cues[0].originalText).toBe('Hello students welcome to physics')

      // After background batch finishes, next poll gets status=ready with Telugu cues from cache
      await new Promise(r => setTimeout(r, 80))
      const ready = await getRoomVideoCaptions({ room, language: 'te', fetcher, batchTranslator, skipQueue: true })
      expect(ready.status).toBe('ready')
      expect(ready.cues[0].pending).toBe(false)
      expect(ready.cues[0].text).toBe('[te] Hello students welcome to physics')
      expect(batchTranslator).toHaveBeenCalledTimes(1)
    })

    it('translates the first playhead window as a small batch (6-8 cues) then larger batches', () => {
      const cues = Array.from({ length: 40 }, (_, i) => ({
        startMs: i * 10000,
        endMs: i * 10000 + 5000,
        text: `cue-${i}`
      }))
      const batches = buildPrioritizedCueBatches(cues, 0, 25, 7)
      expect(batches[0].isFirst).toBe(true)
      expect(batches[0].slice).toHaveLength(7)
      expect(batches[1].slice.length).toBeGreaterThan(7)
    })

    it('skips translation when no viewers are watching and cancels remaining batches when viewers leave', async () => {
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) return { ok: true, text: async () => SAMPLE_WATCH_HTML }
        return { ok: true, json: async () => SAMPLE_JSON3 }
      })
      const batchTranslator = jest.fn(async (texts, lang) => JSON.stringify(texts.map(t => `[${lang}] ${t}`)))
      const room = { _id: 'r_noview', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

      const skipped = await getRoomVideoCaptions({
        room,
        language: 'ml',
        fetcher,
        batchTranslator,
        skipQueue: true,
        hasViewers: () => false
      })
      expect(skipped.status).toBe('waiting')
      expect(skipped.cues).toEqual([])
      expect(batchTranslator).not.toHaveBeenCalled()

      // Viewer leaves after first batch
      let watching = true
      const leavingTranslator = jest.fn(async (texts, lang) => {
        watching = false
        return JSON.stringify(texts.map(t => `[${lang}] ${t}`))
      })
      await getRoomVideoCaptions({
        room: { _id: 'r_leave', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } },
        language: 'gu',
        fetcher,
        batchTranslator: leavingTranslator,
        skipQueue: true,
        waitForTranslation: true,
        batchSize: 1,
        firstBatchSize: 1,
        hasViewers: () => watching
      })
      expect(leavingTranslator).toHaveBeenCalledTimes(1)
    })

    it('prioritizes caption batches for the next ~3 minutes ahead of the playhead first', () => {
      const cues = [
        { startMs: 0, endMs: 5000, text: 'seg0' },
        { startMs: 60000, endMs: 65000, text: 'seg1' },
        { startMs: 300000, endMs: 305000, text: 'at5min' },
        { startMs: 420000, endMs: 425000, text: 'at7min' },
        { startMs: 600000, endMs: 605000, text: 'at10min' }
      ]
      const ordered = buildPrioritizedCueBatches(cues, 300000, 1)
      expect(ordered.map(b => b.slice[0].text)).toEqual(['at5min', 'at7min', 'seg0', 'seg1', 'at10min'])
    })

    it('re-queues echoed cues up to 2 times, caches only good cues, uses short TTL on partial failure, and logs summary', async () => {
      const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
      try {
        const fetcher = jest.fn(async (url) => {
          if (url.includes('/watch?v=')) return { ok: true, text: async () => SAMPLE_WATCH_HTML }
          return { ok: true, json: async () => SAMPLE_JSON3 }
        })
        const sleep = jest.fn(async () => {})
        let calls = 0
        // First pass translates cue 0 and echoes cue 1; retries keep echoing cue 1 until retry limit expires.
        const batchTranslator = jest.fn(async (texts) => {
          calls += 1
          return JSON.stringify(texts.map((t) => {
            if (t.includes('gravity')) return t // echoed English!
            return `[te] ${t}`
          }))
        })
        const room = { _id: 'r_echo', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

        const tBefore = Date.now()
        const res = await getRoomVideoCaptions({
          room,
          language: 'te',
          fetcher,
          batchTranslator,
          skipQueue: true,
          waitForTranslation: true,
          maxRetries: 2,
          retryBatchSize: 1,
          retryDelayMs: 50,
          sleep
        })

        expect(res.status).toBe('ready')
        // 1 initial pass + 2 retries = 3 calls
        expect(calls).toBe(3)
        expect(sleep).toHaveBeenCalledTimes(2)
        // Cue 0 translated, cue 1 fell back to English after retries (never stuck pending=true!)
        expect(res.cues[0]).toMatchObject({ pending: false, fallback: false, text: '[te] Hello students welcome to physics' })
        expect(res.cues[1]).toMatchObject({ pending: false, fallback: true, text: 'Today we study gravity' })

        // Good cue cache stores ONLY cue 0, never echoed cue 1
        const good = getCachedGoodCuesForTests('dQw4w9WgXcQ', 'te')
        expect(good[0]).toBeTruthy()
        expect(good[1]).toBeUndefined()

        // Partial track cache uses short TTL (<= 2 minutes), NOT 30 minutes
        const entry = getTranslatedTrackCacheEntryForTests('dQw4w9WgXcQ', 'te')
        expect(entry).toBeTruthy()
        expect(entry.expiresAt - tBefore).toBeLessThanOrEqual(PARTIAL_TRACK_CACHE_TTL_MS + 2000)

        const logs = logSpy.mock.calls.map(c => c.join(' '))
        expect(logs.some(l =>
          l.includes('[captions] track summary') &&
          l.includes('translated=1') &&
          l.includes('pending=0') &&
          l.includes('fallback=1') &&
          l.includes('reasons=echoed:1')
        )).toBe(true)
      } finally {
        logSpy.mockRestore()
      }
    })

    it('recovers echoed cues on retry without marking them fallback', async () => {
      const fetcher = jest.fn(async (url) => {
        if (url.includes('/watch?v=')) return { ok: true, text: async () => SAMPLE_WATCH_HTML }
        return { ok: true, json: async () => SAMPLE_JSON3 }
      })
      const sleep = jest.fn(async () => {})
      let pass = 0
      const batchTranslator = jest.fn(async (texts) => {
        pass += 1
        return JSON.stringify(texts.map((t) => {
          if (pass === 1 && t.includes('gravity')) return t // echoed only on pass 1
          return `[te] ${t}`
        }))
      })
      const room = { _id: 'r_recover', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }

      const res = await getRoomVideoCaptions({
        room,
        language: 'te',
        fetcher,
        batchTranslator,
        skipQueue: true,
        waitForTranslation: true,
        maxRetries: 2,
        retryBatchSize: 1,
        retryDelayMs: 10,
        sleep
      })

      expect(pass).toBe(2)
      expect(res.cues[0]).toMatchObject({ pending: false, fallback: false, text: '[te] Hello students welcome to physics' })
      expect(res.cues[1]).toMatchObject({ pending: false, fallback: false, text: '[te] Today we study gravity' })
    })

    it('falls back to audio-fallback when video has no caption tracks', async () => {
      const fetcher = jest.fn(async () => ({
        ok: true,
        text: async () => '<html><body>no captions here</body></html>'
      }))
      const room = { _id: 'r2', settings: { mode: 'video', videoUrl: 'https://www.youtube.com/live/dQw4w9WgXcQ' } }

      const res = await getRoomVideoCaptions({ room, language: 'gu', fetcher })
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

    it('strips inline <s> XML tags without injecting spaces inside words or apostrophes', () => {
      const xml = '<timedtext format="3"><body><p t="1000" d="2000">right<s t="50"> </s>so then okay, it<s t="100">&#39;s</s> just wh<s t="150">at</s></p></body></timedtext>'
      const cues = parseXmlCaptions(xml)
      expect(cues).toEqual([{ startMs: 1000, endMs: 3000, text: "right so then okay, it's just what" }])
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
