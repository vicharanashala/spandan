import LectureTopic from '../models/LectureTopic.js'
import { callLLM, pickAvailableProvider } from './questionService.js'
import { stripHtml } from '../utils/sanitize.js'

const MIN_TEXT_CHARS = 30
const MAX_TRANSCRIPT_CHARS = 12000
const MAX_KEYWORDS = 8
const MAX_TOPICS = 3
export const MAX_TOPIC_RPM = 10

// In-memory de-duplication guard so concurrent calls never trigger two LLM calls for the same segment.
const inFlight = new Set()
// App-wide rate-limit queue (<= 10 req/min, below Gemini free tier 15 req/min). Delays instead of dropping.
const requestTimestamps = []
let queueTail = Promise.resolve()
const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

export function resetTopicRateLimitForTests() {
  requestTimestamps.length = 0
  inFlight.clear()
}

export function enqueueTopicLLM(fn, { sleep = defaultSleep, now = () => Date.now(), maxRpm = MAX_TOPIC_RPM } = {}) {
  const run = queueTail.then(async () => {
    const windowStart = now() - 60000
    while (requestTimestamps.length > 0 && requestTimestamps[0] <= windowStart) {
      requestTimestamps.shift()
    }
    if (requestTimestamps.length >= maxRpm) {
      const waitMs = Math.max(requestTimestamps[0] + 60000 - now() + 50, 50)
      console.log(`[topics] rate limit queued: delaying ${waitMs}ms (limit=${maxRpm}/min)`)
      await sleep(waitMs)
    }
    requestTimestamps.push(now())
    return fn()
  })
  queueTail = run.catch(() => {})
  return run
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

/**
 * Extract keywords and topics for ONE room segment and store them in LectureTopic.
 * Safe to call repeatedly: skips if already extracted or currently in flight.
 * Never throws; logs one clear line on failure.
 */
export async function extractAndSaveTopics({
  roomId,
  roomCode,
  segmentNumber,
  text,
  provider,
  io,
  llmCaller = callLLM
} = {}) {
  const seg = Number(segmentNumber)
  if (!roomId || !Number.isFinite(seg)) {
    console.warn(`[topics] skipped: invalid roomId or segmentNumber (room=${roomId}, segment=${segmentNumber})`)
    return null
  }
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length < MIN_TEXT_CHARS) {
    console.log(`[topics] skipped: text too short (${body.length} < ${MIN_TEXT_CHARS} chars, room=${roomId}, segment=${seg})`)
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
      console.log(`[topics] skipped: already extracted (room=${roomId}, segment=${seg})`)
      return existing
    }

    const activeProvider = pickAvailableProvider(provider)
    console.log(`[topics] started room=${roomId} segment=${seg} provider=${activeProvider} chars=${body.length}`)
    const raw = await enqueueTopicLLM(() => llmCaller(buildTopicPrompt(body), activeProvider))
    const parsed = parseTopicsJson(raw)
    if (!parsed || (parsed.keywords.length === 0 && parsed.topics.length === 0)) {
      console.warn(`[topics] extraction returned no usable topics (room=${roomId}, segment=${seg})`)
      return null
    }

    let doc
    try {
      doc = await LectureTopic.create({
        room: roomId,
        segmentNumber: seg,
        keywords: parsed.keywords,
        topics: parsed.topics
      })
    } catch (err) {
      if (err?.code === 11000) {
        return LectureTopic.findOne({ room: roomId, segmentNumber: seg }).lean()
      }
      throw err
    }

    const payload = doc.toObject ? doc.toObject() : doc
    console.log(`[topics] succeeded room=${roomId} segment=${seg} keywords=${payload.keywords.length} topics=${payload.topics.length}`)
    if (io && roomCode) {
      io.to(roomCode).emit('topics:updated', { topic: payload })
    }
    return payload
  } catch (err) {
    console.warn(`[topics] extraction failed (room=${roomId}, segment=${seg}): ${err.message}`)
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
      console.warn(`[topics] background extraction failed: ${err.message}`)
    })
  })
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
