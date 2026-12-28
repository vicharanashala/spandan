import mongoose from 'mongoose'
import LectureTopic from '../models/LectureTopic.js'
import { callLLM, pickAvailableProvider } from './questionService.js'
import { stripHtml } from '../utils/sanitize.js'
import { isRedisReady, getRedisClient } from '../config/redis.js'
import { enqueueSharedLLM, PRIORITY_TOPIC, MAX_SHARED_LLM_RPM, resetSharedLLMQueueForTests } from './llmQueue.js'

const MIN_TEXT_CHARS = 30
const MAX_TRANSCRIPT_CHARS = 12000
const MAX_KEYWORDS = 8
const MAX_TOPICS = 3
export const MAX_TOPIC_RPM = MAX_SHARED_LLM_RPM
export const VIDEO_TOPIC_SEGMENT_MS = 2 * 60 * 1000
export const VIDEO_TOPIC_BATCH_LIMIT = 3
const VIDEO_TOPIC_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const VIDEO_TOPIC_CACHE_TTL_SECONDS = 86400
const MAX_VIDEO_TOPIC_CACHE_ENTRIES = 200

// In-memory de-duplication guard so concurrent calls never trigger two LLM calls for the same segment.
const inFlight = new Set()
// Shared in-flight promises keyed by videoId:segmentNumber so two rooms loading the same video make one LLM call.
const inFlightVideoTopics = new Map()
// In-memory guard so the video topic queue starts only ONCE per roomId+videoId.
const startedVideoTopicRooms = new Set()
// Bounded in-memory cache keyed by videoId:segmentNumber (backed by Redis when ready).
const videoTopicCache = new Map()
const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

export function resetTopicRateLimitForTests() {
  resetSharedLLMQueueForTests()
  inFlight.clear()
  inFlightVideoTopics.clear()
  startedVideoTopicRooms.clear()
  videoTopicCache.clear()
}

async function getCachedVideoTopics(videoId, segmentNumber) {
  const memKey = `${videoId}:${segmentNumber}`
  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().get(`ytvideotopics:${memKey}`)
      if (raw) return JSON.parse(raw)
    } catch {
      // Fall through to memory cache
    }
  }
  const entry = videoTopicCache.get(memKey)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    videoTopicCache.delete(memKey)
    return null
  }
  return entry.value
}

async function setCachedVideoTopics(videoId, segmentNumber, value) {
  const memKey = `${videoId}:${segmentNumber}`
  if (isRedisReady()) {
    try {
      await getRedisClient().set(`ytvideotopics:${memKey}`, JSON.stringify(value), { EX: VIDEO_TOPIC_CACHE_TTL_SECONDS })
    } catch {
      // Ignore Redis write failure
    }
  }
  if (videoTopicCache.has(memKey)) {
    videoTopicCache.delete(memKey)
  } else if (videoTopicCache.size >= MAX_VIDEO_TOPIC_CACHE_ENTRIES) {
    const oldest = videoTopicCache.keys().next().value
    if (oldest !== undefined) videoTopicCache.delete(oldest)
  }
  videoTopicCache.set(memKey, { value, expiresAt: Date.now() + VIDEO_TOPIC_CACHE_TTL_MS })
}

/**
 * Group timestamped caption cues into ~2-minute video segments.
 * Returns [{ segmentNumber, text }] sorted by segmentNumber ascending.
 */
export function groupCuesIntoSegments(cues, segmentMs = VIDEO_TOPIC_SEGMENT_MS) {
  if (!Array.isArray(cues) || cues.length === 0) return []
  const sizeMs = Number.isFinite(segmentMs) && segmentMs > 0 ? segmentMs : VIDEO_TOPIC_SEGMENT_MS
  const buckets = new Map()

  for (const cue of cues) {
    const text = typeof cue?.text === 'string' ? cue.text.replace(/\s+/g, ' ').trim() : ''
    if (!text) continue
    const startMs = typeof cue?.startMs === 'number' && Number.isFinite(cue.startMs) && cue.startMs > 0 ? cue.startMs : 0
    const segmentNumber = Math.floor(startMs / sizeMs)
    const parts = buckets.get(segmentNumber)
    if (parts) {
      parts.push(text)
    } else {
      buckets.set(segmentNumber, [text])
    }
  }

  return Array.from(buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([segmentNumber, parts]) => ({
      segmentNumber,
      text: parts.join(' ').replace(/\s+/g, ' ').trim()
    }))
    .filter(seg => seg.text.length > 0)
}

export function enqueueTopicLLM(fn, { sleep = defaultSleep, now = () => Date.now(), maxRpm = MAX_TOPIC_RPM, label = 'topic' } = {}) {
  return enqueueSharedLLM(fn, { priority: PRIORITY_TOPIC, label, sleep, now, maxRpm })
}

function cleanText(val, maxLen = 300) {
  if (typeof val !== 'string') return ''
  return stripHtml(val).replace(/\s+/g, ' ').trim().slice(0, maxLen)
}

export function sanitizeExtractedPayload(parsed) {
  const rawKeywords = Array.isArray(parsed?.keywords) ? parsed.keywords : []
  const seenKw = new Set()
  const keywords = []
  for (const kw of rawKeywords) {
    const cleaned = cleanText(String(kw ?? ''), 60)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seenKw.has(key)) continue
    seenKw.add(key)
    keywords.push(cleaned)
    if (keywords.length >= MAX_KEYWORDS) break
  }

  const rawTopics = Array.isArray(parsed?.topics) ? parsed.topics : []
  const topics = []
  for (const item of rawTopics) {
    const title = cleanText(String(item?.title ?? ''), 120)
    const summary = cleanText(String(item?.summary ?? ''), 320)
    if (!title) continue
    topics.push({ title, summary })
    if (topics.length >= MAX_TOPICS) break
  }

  return { keywords, topics }
}

export function parseTopicsJson(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    return sanitizeExtractedPayload(JSON.parse(stripped))
  } catch {
    const match = stripped.match(/\{[\s\S]*\}/)
    if (!match) return null
    try {
      return sanitizeExtractedPayload(JSON.parse(match[0]))
    } catch {
      return null
    }
  }
}

function buildTopicPrompt(text) {
  return [
    'Extract key study concepts from this lecture segment.',
    'Return ONLY valid JSON with this exact shape:',
    '{"keywords":["term1","term2","term3"],"topics":[{"title":"Short topic title","summary":"One concise sentence."}]}',
    'Rules: 3 to 8 short keywords, 1 to 3 topics, plain text only (no HTML or markdown).',
    '',
    text.slice(0, MAX_TRANSCRIPT_CHARS)
  ].join('\n')
}

async function saveTopicDoc({ roomId, roomCode, segmentNumber, keywords, topics, io, source = 'transcript' }) {
  let doc
  try {
    doc = await LectureTopic.create({
      room: roomId,
      segmentNumber,
      keywords,
      topics
    })
  } catch (err) {
    if (err?.code === 11000) {
      return LectureTopic.findOne({ room: roomId, segmentNumber }).lean()
    }
    throw err
  }

  const payload = doc.toObject ? doc.toObject() : doc
  console.log(`[topics] succeeded room=${roomId} segment=${segmentNumber} source=${source} keywords=${payload.keywords.length} topics=${payload.topics.length}`)
  if (io && roomCode) {
    io.to(roomCode).emit('topics:updated', { topic: payload })
  }
  return payload
}

async function runVideoTopicExtraction({ videoId, seg, body, roomId, provider, llmCaller }) {
  const videoKey = `${videoId}:${seg}`
  if (inFlightVideoTopics.has(videoKey)) {
    console.log(`[topics] skipped: video extraction already in flight, awaiting shared result (videoId=${videoId}, segment=${seg}, room=${roomId})`)
    return inFlightVideoTopics.get(videoKey)
  }

  const job = (async () => {
    const activeProvider = pickAvailableProvider(provider)
    console.log(`[topics] started room=${roomId} videoId=${videoId} segment=${seg} provider=${activeProvider} chars=${body.length}`)
    const raw = await enqueueTopicLLM(() => llmCaller(buildTopicPrompt(body), activeProvider))
    const parsed = parseTopicsJson(raw)
    if (!parsed || (parsed.keywords.length === 0 && parsed.topics.length === 0)) {
      console.warn(`[topics] failed: no usable topics returned (videoId=${videoId}, room=${roomId}, segment=${seg})`)
      return null
    }
    await setCachedVideoTopics(videoId, seg, { keywords: parsed.keywords, topics: parsed.topics })
    return { keywords: parsed.keywords, topics: parsed.topics }
  })()

  inFlightVideoTopics.set(videoKey, job)
  try {
    return await job
  } finally {
    inFlightVideoTopics.delete(videoKey)
  }
}

/**
 * Extract keywords and topics for ONE room segment and store them in LectureTopic.
 * When videoId is provided, caches extracted results by videoId + segmentNumber so
 * the same video segment only triggers one LLM call across rooms/requests.
 * Safe to call repeatedly: skips if already extracted or currently in flight.
 * Never throws; logs one clear line for started/skipped/succeeded/failed.
 */
export async function extractAndSaveTopics({
  roomId,
  roomCode,
  segmentNumber,
  text,
  provider,
  io,
  llmCaller = callLLM,
  videoId = null
} = {}) {
  const seg = Number(segmentNumber)
  if (!roomId || !mongoose.isValidObjectId(roomId) || !Number.isFinite(seg)) {
    console.warn(`[topics] skipped: invalid roomId or segmentNumber (room=${roomId}, segment=${segmentNumber})`)
    return null
  }
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length < MIN_TEXT_CHARS) {
    console.log(`[topics] skipped: text too short (${body.length} < ${MIN_TEXT_CHARS} chars, room=${roomId}, segment=${seg}${videoId ? `, videoId=${videoId}` : ''})`)
    return null
  }

  const dedupeKey = `${roomId}:${seg}`
  if (inFlight.has(dedupeKey)) {
    console.log(`[topics] skipped: already in flight (room=${roomId}, segment=${seg})`)
    return null
  }
  inFlight.add(dedupeKey)

  try {
    const existing = await LectureTopic.findOne({ room: roomId, segmentNumber: seg }).lean()
    if (existing) {
      console.log(`[topics] skipped: already extracted (room=${roomId}, segment=${seg}${videoId ? `, videoId=${videoId}` : ''})`)
      return existing
    }

    if (videoId) {
      const cached = await getCachedVideoTopics(videoId, seg)
      if (cached && (Array.isArray(cached.keywords) || Array.isArray(cached.topics))) {
        console.log(`[topics] skipped: video cache hit (videoId=${videoId}, segment=${seg}, room=${roomId})`)
        return saveTopicDoc({
          roomId,
          roomCode,
          segmentNumber: seg,
          keywords: cached.keywords || [],
          topics: cached.topics || [],
          io,
          source: `video-cache:${videoId}`
        })
      }

      const extracted = await runVideoTopicExtraction({ videoId, seg, body, roomId, provider, llmCaller })
      if (!extracted) return null
      return saveTopicDoc({
        roomId,
        roomCode,
        segmentNumber: seg,
        keywords: extracted.keywords,
        topics: extracted.topics,
        io,
        source: `video:${videoId}`
      })
    }

    const activeProvider = pickAvailableProvider(provider)
    console.log(`[topics] started room=${roomId} segment=${seg} provider=${activeProvider} chars=${body.length}`)
    const raw = await enqueueTopicLLM(() => llmCaller(buildTopicPrompt(body), activeProvider))
    const parsed = parseTopicsJson(raw)
    if (!parsed || (parsed.keywords.length === 0 && parsed.topics.length === 0)) {
      console.warn(`[topics] failed: no usable topics returned (room=${roomId}, segment=${seg})`)
      return null
    }

    return saveTopicDoc({
      roomId,
      roomCode,
      segmentNumber: seg,
      keywords: parsed.keywords,
      topics: parsed.topics,
      io
    })
  } catch (err) {
    console.warn(`[topics] failed (room=${roomId}, segment=${seg}${videoId ? `, videoId=${videoId}` : ''}): ${err.message}`)
    return null
  } finally {
    inFlight.delete(dedupeKey)
  }
}

/**
 * Schedule topic extraction off the request path so it never blocks or breaks question generation.
 */
export function scheduleTopicExtraction(args) {
  setImmediate(() => {
    extractAndSaveTopics(args).catch((err) => {
      console.warn(`[topics] failed: background extraction error: ${err.message}`)
    })
  })
}

/**
 * Group Video Mode caption cues into ~2-minute segments and schedule Key Topic extraction
 * for each segment using the existing scheduleTopicExtraction -> LectureTopic path.
 * Never throws and never blocks captions or room updates.
 */
export function scheduleVideoTopicExtraction({ room, videoId, cues, io, llmCaller } = {}) {
  try {
    if (room?.settings?.mode !== 'video') {
      console.log(`[topics] skipped: room is not in video mode (room=${room?._id})`)
      return 0
    }
    if (!room?._id || !mongoose.isValidObjectId(room._id)) {
      console.log(`[topics] skipped: invalid roomId for video topic extraction (room=${room?._id}, videoId=${videoId})`)
      return 0
    }
    if (!videoId) {
      console.log(`[topics] skipped: missing videoId (room=${room._id})`)
      return 0
    }
    if (!Array.isArray(cues) || cues.length === 0) {
      console.log(`[topics] skipped: no caption cues available (room=${room._id}, videoId=${videoId})`)
      return 0
    }

    const roomVideoKey = `${room._id}:${videoId}`
    if (startedVideoTopicRooms.has(roomVideoKey)) {
      return 0
    }

    const segments = groupCuesIntoSegments(cues, VIDEO_TOPIC_SEGMENT_MS)
    if (segments.length === 0) {
      console.log(`[topics] skipped: no non-empty video segments (room=${room._id}, videoId=${videoId})`)
      return 0
    }

    const eligible = []
    for (const seg of segments) {
      if (seg.text.length < MIN_TEXT_CHARS) {
        console.log(`[topics] skipped: text too short (${seg.text.length} < ${MIN_TEXT_CHARS} chars, room=${room._id}, videoId=${videoId}, segment=${seg.segmentNumber})`)
        continue
      }
      eligible.push(seg)
    }

    if (eligible.length === 0) return 0

    // Mark started immediately so repeated caption polls / room requests never start a second queue.
    startedVideoTopicRooms.add(roomVideoKey)

    // Check existing LectureTopic docs before logging or enqueuing anything; extract only missing segments.
    setImmediate(async () => {
      try {
        const existingDocs = await LectureTopic.find({ room: room._id }, { segmentNumber: 1 }).lean()
        const existingSet = new Set(existingDocs.map(d => d.segmentNumber))
        const remaining = eligible.filter(seg => !existingSet.has(seg.segmentNumber))
        if (remaining.length === 0) {
          return
        }

        console.log(`[topics] started video topic queue room=${room._id} videoId=${videoId} segments=${remaining.length} batchLimit=${VIDEO_TOPIC_BATCH_LIMIT}`)

        for (let i = 0; i < remaining.length; i += VIDEO_TOPIC_BATCH_LIMIT) {
          const batch = remaining.slice(i, i + VIDEO_TOPIC_BATCH_LIMIT)
          await Promise.all(
            batch.map((seg) =>
              extractAndSaveTopics({
                roomId: room._id,
                roomCode: room.code,
                segmentNumber: seg.segmentNumber,
                text: seg.text,
                provider: room.settings?.questionProvider,
                io,
                llmCaller,
                videoId
              }).catch((err) => {
                console.warn(`[topics] failed: background extraction error (room=${room._id}, videoId=${videoId}, segment=${seg.segmentNumber}): ${err.message}`)
              })
            )
          )
        }
      } catch (err) {
        startedVideoTopicRooms.delete(roomVideoKey)
        console.warn(`[topics] failed: video topic queue error (room=${room._id}, videoId=${videoId}): ${err.message}`)
      }
    })

    return eligible.length
  } catch (err) {
    console.warn(`[topics] failed: video topic scheduling error (room=${room?._id}, videoId=${videoId}): ${err.message}`)
    return 0
  }
}

/**
 * Fetch topics for a room grouped by segment, newest first.
 */
export async function listTopicsByRoom(roomId) {
  return LectureTopic.find({ room: roomId }).sort({ segmentNumber: -1, createdAt: -1 }).lean()
}

/**
 * Compute student "Topics to review" from segments where they answered wrong or missed a poll.
 * Based strictly on poll answers — never claims to prove understanding.
 */
export function computeTopicsToReview(topicDocs, studentQuestions) {
  if (!Array.isArray(topicDocs) || !Array.isArray(studentQuestions)) return []
  const flaggedSegments = new Set()
  for (const q of studentQuestions) {
    const seg = q?.segmentIndex
    if (!Number.isFinite(seg)) continue
    const missed = !q.answered
    const wrong = q.answered && q.isCorrect === false
    if (missed || wrong) flaggedSegments.add(seg)
  }
  if (flaggedSegments.size === 0) return []
  return topicDocs
    .filter(doc => flaggedSegments.has(doc.segmentNumber))
    .sort((a, b) => b.segmentNumber - a.segmentNumber)
}
