import crypto from 'crypto'
import { isRedisReady, getRedisClient } from '../config/redis.js'
import { callLLM, pickAvailableProvider } from './questionService.js'
import { cleanCaptionText } from '../utils/captionCleaner.js'
import { enqueueSharedLLM, PRIORITY_CAPTION, resetSharedLLMQueueForTests } from './llmQueue.js'

export const SUBTITLE_LANGUAGES = [
  { code: 'hi', name: 'Hindi' },
  { code: 'mr', name: 'Marathi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'bn', name: 'Bengali' },
  { code: 'te', name: 'Telugu' },
  { code: 'ml', name: 'Malayalam' },
  { code: 'gu', name: 'Gujarati' }
]

const LANGUAGE_MAP = new Map(SUBTITLE_LANGUAGES.map(l => [l.code, l.name]))

export const MAX_CHUNK_CHARS = 600
export const TRANSLATION_TIMEOUT_MS = 5000
export const BATCH_TRANSLATION_TIMEOUT_MS = 20000
export const BATCH_SIZE = 25
export const MAX_LLM_RPM = 10
export const MAX_CACHE_ENTRIES = 500
export const CACHE_TTL_SECONDS = 3600
export const ROOM_RATE_WINDOW_MS = 60000
export const ROOM_RATE_MAX_CHUNKS = 15

const memoryCache = new Map()
const inFlight = new Map()
const roomRateBuckets = new Map()

/**
 * Validate a student's subtitle preference ('off' or a supported language code).
 */
export function isValidSubtitleLanguage(code) {
  return code === 'off' || LANGUAGE_MAP.has(code)
}

/**
 * Validate a target translation language code (excludes 'off').
 */
export function isSupportedTargetLanguage(code) {
  return LANGUAGE_MAP.has(code)
}

/**
 * Build the Socket.IO room name for a room's language channel.
 */
export function langRoomName(roomId, lang) {
  return `room:${roomId}:lang:${lang}`
}

/**
 * Clean, cap, and normalize a caption chunk before translating or displaying.
 */
export function capChunkText(text) {
  if (typeof text !== 'string') return ''
  const cleaned = cleanCaptionText(text)
  if (!cleaned) return ''
  if (cleaned.length <= MAX_CHUNK_CHARS) return cleaned
  return cleaned.slice(0, MAX_CHUNK_CHARS).trim()
}

function makeCacheKey(text, lang) {
  const hash = crypto.createHash('sha256').update(`${lang}:${text}`).digest('hex').slice(0, 24)
  return `caption:${lang}:${hash}`
}

async function getCachedTranslation(key) {
  if (isRedisReady()) {
    try {
      const val = await getRedisClient().get(key)
      if (val) return val
    } catch {
      // Fall through to in-memory cache if Redis read fails
    }
  }
  return memoryCache.get(key) || null
}

async function setCachedTranslation(key, value) {
  if (isRedisReady()) {
    try {
      await getRedisClient().set(key, value, { EX: CACHE_TTL_SECONDS })
    } catch {
      // Ignore Redis write error; still store in bounded memory cache
    }
  }
  if (memoryCache.has(key)) {
    memoryCache.delete(key)
  } else if (memoryCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value
    if (oldestKey !== undefined) memoryCache.delete(oldestKey)
  }
  memoryCache.set(key, value)
}

/**
 * Clear in-memory translation cache and rate-limit state (used in tests).
 */
export function clearTranslationState() {
  memoryCache.clear()
  inFlight.clear()
  roomRateBuckets.clear()
  resetSharedLLMQueueForTests()
}

/**
 * Check per-room translation rate limit. Returns true if allowed, false if throttled.
 */
export function checkRoomTranslationRate(roomId, now = Date.now()) {
  const key = String(roomId)
  let bucket = roomRateBuckets.get(key)
  if (!bucket || now - bucket.windowStart >= ROOM_RATE_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 }
    roomRateBuckets.set(key, bucket)
  }
  if (bucket.count >= ROOM_RATE_MAX_CHUNKS) {
    return false
  }
  bucket.count += 1
  return true
}

function buildTranslationPrompt(text, targetLanguageName) {
  return [
    `Translate the following live lecture caption into ${targetLanguageName}.`,
    'Return ONLY the translated text with no quotes, labels, or explanations.',
    '',
    text
  ].join('\n')
}

async function defaultTranslator(text, lang, { provider, signal }) {
  const langName = LANGUAGE_MAP.get(lang)
  if (!langName) throw new Error(`Unsupported language: ${lang}`)
  const activeProvider = pickAvailableProvider(provider)
  const prompt = buildTranslationPrompt(text, langName)
  const result = await callLLM(prompt, activeProvider, {
    signal,
    temperature: 0.2,
    maxTokens: 400
  })
  const cleaned = typeof result === 'string' ? result.trim() : ''
  if (!cleaned) throw new Error('Empty translation response')
  return cleaned
}

/**
 * Translate a single chunk into one target language with caching, 5s timeout, and fallback.
 */
export async function translateChunk(text, lang, options = {}) {
  const capped = capChunkText(text)
  if (!capped || !isSupportedTargetLanguage(lang)) {
    return { text: capped, originalText: capped, lang, fallback: true, cached: false }
  }

  const key = makeCacheKey(capped, lang)
  const cached = await getCachedTranslation(key)
  if (cached) {
    return { text: cached, originalText: capped, lang, fallback: false, cached: true }
  }

  if (inFlight.has(key)) {
    return inFlight.get(key)
  }

  const timeoutMs = options.timeoutMs ?? TRANSLATION_TIMEOUT_MS
  const translator = options.translator || defaultTranslator

  const task = (async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const translated = await Promise.race([
        translator(capped, lang, { provider: options.provider, signal: controller.signal }),
        new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('Translation timeout')), { once: true })
        })
      ])
      const cleanText = typeof translated === 'string' ? translated.trim() : ''
      if (!cleanText) throw new Error('Empty translation')
      await setCachedTranslation(key, cleanText)
      return { text: cleanText, originalText: capped, lang, fallback: false, cached: false }
    } catch (err) {
      console.warn(`[captions] translation fallback (${lang}): ${err.message}`)
      return { text: capped, originalText: capped, lang, fallback: true, cached: false }
    } finally {
      clearTimeout(timer)
      inFlight.delete(key)
    }
  })()

  inFlight.set(key, task)
  return task
}

/**
 * Translate a chunk once per requested language. Skips work if no languages are active
 * or if the room has exceeded its translation rate limit (falling back to original text).
 */
export async function translateChunkForLanguages({ roomId, text, languages, provider, translator, timeoutMs }) {
  const capped = capChunkText(text)
  if (!capped) return new Map()

  const uniqueLangs = [...new Set((languages || []).filter(isSupportedTargetLanguage))]
  if (uniqueLangs.length === 0) return new Map()

  if (!checkRoomTranslationRate(roomId)) {
    const fallbackMap = new Map()
    for (const lang of uniqueLangs) {
      fallbackMap.set(lang, { text: capped, originalText: capped, lang, fallback: true, cached: false })
    }
    return fallbackMap
  }

  const entries = await Promise.all(
    uniqueLangs.map(async (lang) => {
      const res = await translateChunk(capped, lang, { provider, translator, timeoutMs })
      return [lang, res]
    })
  )
  return new Map(entries)
}

const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Parse a "retry in Ns" hint from a 429 error message (clamped to 200ms..25s).
 */
export function parseRetryDelayMs(err) {
  const msg = String(err?.message || err || '')
  const is429 = err?.status === 429 || /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)
  if (!is429) return null
  const match = msg.match(/retry\s+in\s+([\d.]+)\s*s/i)
  if (!match) return 2000
  const secs = Number(match[1])
  if (!Number.isFinite(secs) || secs <= 0) return 2000
  return Math.min(Math.max(Math.ceil(secs * 1000), 200), 25000)
}

/**
 * Queue LLM calls in the shared priority queue so caption translation always
 * takes priority over Key Topic extraction while staying under MAX_LLM_RPM.
 */
export function enqueueLLMRequest(fn, {
  sleep = defaultSleep,
  now = () => Date.now(),
  maxRpm = MAX_LLM_RPM,
  label = 'caption',
  dedupeKey = null,
  shouldCancel = null,
  onStart = null
} = {}) {
  return enqueueSharedLLM(fn, { priority: PRIORITY_CAPTION, label, dedupeKey, shouldCancel, onStart, sleep, now, maxRpm })
}

async function callWith429Retry(fn, { sleep = defaultSleep } = {}) {
  try {
    return await fn()
  } catch (err) {
    const waitMs = parseRetryDelayMs(err)
    if (waitMs === null) throw err
    console.warn(`[captions] 429 rate limit hit; waiting ${waitMs}ms before retry`)
    await sleep(waitMs)
    return fn()
  }
}

export function parseBatchJsonArray(raw, expectedLength) {
  if (typeof raw !== 'string') return null
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    const parsed = JSON.parse(stripped)
    if (!Array.isArray(parsed) || parsed.length !== expectedLength) return null
    const cleaned = parsed.map(item => (typeof item === 'string' ? item.trim() : ''))
    if (cleaned.some(s => !s)) return null
    return cleaned
  } catch {
    return null
  }
}

function buildBatchTranslationPrompt(texts, targetLanguageName) {
  return `Translate to ${targetLanguageName}. Return ONLY a compact JSON array of ${texts.length} strings in the same order:\n${JSON.stringify(texts)}`
}

async function defaultBatchTranslator(texts, lang, { provider, signal }) {
  const langName = LANGUAGE_MAP.get(lang)
  if (!langName) throw new Error(`Unsupported language: ${lang}`)
  const activeProvider = pickAvailableProvider(provider)
  const prompt = buildBatchTranslationPrompt(texts, langName)
  return callLLM(prompt, activeProvider, {
    signal,
    temperature: 0.2,
    // Generous headroom for Indic scripts (Malayalam/Telugu/Hindi tokenize heavily) + JSON array wrapper.
    maxTokens: Math.min(4096, Math.max(1024, texts.length * 160)),
    lowLatency: true
  })
}

async function runBatchAttempt(texts, lang, { provider, batchTranslator, timeoutMs, sleep, skipQueue, dedupeKey, shouldCancel, onStart }) {
  const exec = async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const raw = await Promise.race([
        batchTranslator(texts, lang, { provider, signal: controller.signal }),
        new Promise((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(new Error('Translation timeout')), { once: true })
        })
      ])
      return raw
    } finally {
      clearTimeout(timer)
    }
  }
  const queued = skipQueue
    ? () => {
      if (typeof onStart === 'function') onStart(0)
      return exec()
    }
    : () => enqueueLLMRequest(exec, { sleep, label: `caption:${lang}`, dedupeKey, shouldCancel, onStart })
  return callWith429Retry(queued, { sleep })
}

function normalizeForEchoCheck(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isLikelyMathOrNumber(text) {
  const s = String(text || '').trim()
  if (!s) return true
  if (/^[\d\s.,:%+\-*/^=()[\]{}<>≤≥≈≠±×÷√π∑∫]+$/.test(s)) return true
  if (/[=^∑∫√≤≥≈≠±×÷]/.test(s)) return true
  // Mostly digits/symbols rather than prose
  const letters = (s.match(/[A-Za-z]/g) || []).length
  const digits = (s.match(/\d/g) || []).length
  if (letters === 0 || (digits > 0 && digits >= letters)) return true
  return false
}

function isLikelyProperNameOnly(text) {
  const words = String(text || '')
    .replace(/[.,!?;:"'()[\]{}]+/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0 || words.length > 3) return false
  // 1-3 capitalized words with no common lowercase verbs/articles (e.g. "Isaac Newton", "Vishnu Kumar")
  return words.every(w => /^[A-Z][a-z]+$/.test(w))
}

/**
 * Detect when the model echoed the entire source line unchanged for a non-English target.
 * Conservative: skips English target, very short cues, numbers, math expressions, and names.
 */
export function isEchoedTranslation(source, translated, lang) {
  if (!lang || /^en(-|$)/i.test(String(lang))) return false
  if (typeof source !== 'string' || typeof translated !== 'string') return false
  const src = source.trim()
  const dst = translated.trim()
  if (!src || !dst) return false
  if (isLikelyMathOrNumber(src)) return false
  if (isLikelyProperNameOnly(src)) return false

  const normSrc = normalizeForEchoCheck(src)
  const normDst = normalizeForEchoCheck(dst)
  if (!normSrc || !normDst) return false

  const words = normSrc.split(' ').filter(Boolean)
  const alphaLen = (normSrc.match(/[a-z]/g) || []).length
  // Skip very short cues (fewer than 3 words or fewer than 12 letters)
  if (words.length < 3 || alphaLen < 12) return false

  return normSrc === normDst
}

/**
 * Translate a batch of caption strings into `lang`, returning a JSON array of the exact same length.
 * Retries once on array-length/parse mismatch, then marks failing or echoed cues with fallback=true.
 */
export async function translateBatch(texts, lang, options = {}) {
  const t0 = Date.now()
  const originals = (texts || []).map(capChunkText)
  if (originals.length === 0 || !isSupportedTargetLanguage(lang)) {
    return originals.map(text => ({ text, originalText: text, fallback: true, reason: 'unsupported' }))
  }

  const timeoutMs = options.timeoutMs ?? BATCH_TRANSLATION_TIMEOUT_MS
  const batchTranslator = options.batchTranslator || defaultBatchTranslator
  const sleep = options.sleep || defaultSleep
  const skipQueue = options.skipQueue === true
  const dedupeKey = options.dedupeKey || null
  const shouldCancel = typeof options.shouldCancel === 'function' ? options.shouldCancel : null

  let translatedList = null
  let lastReason = 'mismatch'
  let waitedMs = 0
  let execStartedAt = t0
  let cancelled = false

  for (let attempt = 0; attempt < 2; attempt++) {
    if (shouldCancel && shouldCancel()) {
      cancelled = true
      lastReason = 'cancelled'
      break
    }
    try {
      const raw = await runBatchAttempt(originals, lang, {
        provider: options.provider,
        batchTranslator,
        timeoutMs,
        sleep,
        skipQueue,
        dedupeKey: attempt === 0 ? dedupeKey : null,
        shouldCancel,
        onStart: (w) => {
          waitedMs = w
          execStartedAt = Date.now()
        }
      })
      if (raw === undefined && shouldCancel && shouldCancel()) {
        cancelled = true
        lastReason = 'cancelled'
        break
      }
      const parsed = Array.isArray(raw)
        ? (raw.length === originals.length ? raw.map(s => String(s || '').trim()) : null)
        : parseBatchJsonArray(raw, originals.length)
      if (parsed && parsed.every(Boolean)) {
        translatedList = parsed
        break
      }
      lastReason = 'array-length mismatch'
      if (attempt === 0) {
        console.warn(`[captions] batch ${lastReason} (${lang}, size=${originals.length}); retrying once`)
      }
    } catch (err) {
      lastReason = err.message
      if (attempt === 0) {
        console.warn(`[captions] batch attempt failed (${lang}, size=${originals.length}): ${lastReason}; retrying once`)
      }
    }
  }

  const durationMs = Math.max(0, Date.now() - execStartedAt)
  if (cancelled) {
    console.log(`[captions] batch lang=${lang} size=${originals.length} waitedMs=${waitedMs} durationMs=0 cache=miss fallback=true reason=cancelled`)
    return originals.map(orig => ({ text: orig, originalText: orig, fallback: true, cancelled: true, reason: 'cancelled' }))
  }
  if (translatedList) {
    let echoedCount = 0
    const results = originals.map((orig, i) => {
      if (isEchoedTranslation(orig, translatedList[i], lang)) {
        echoedCount += 1
        return { text: orig, originalText: orig, fallback: true, echoed: true, reason: 'echoed' }
      }
      return { text: translatedList[i], originalText: orig, fallback: false }
    })
    if (echoedCount > 0) {
      console.warn(`[captions] unchanged output detected (${lang}, count=${echoedCount}/${originals.length})`)
    }
    console.log(`[captions] batch lang=${lang} size=${originals.length} waitedMs=${waitedMs} durationMs=${durationMs} cache=miss fallback=${echoedCount === originals.length} echoed=${echoedCount}`)
    return results
  }

  console.warn(`[captions] batch lang=${lang} size=${originals.length} waitedMs=${waitedMs} durationMs=${durationMs} cache=miss fallback=true reason=${lastReason}`)
  return originals.map(orig => ({ text: orig, originalText: orig, fallback: true, reason: lastReason }))
}

/**
 * Translate a full list of cues in batches of ~BATCH_SIZE (25) sequentially.
 */
export async function translateCueBatches(cues, lang, options = {}) {
  const batchSize = options.batchSize || BATCH_SIZE
  const out = []
  for (let i = 0; i < cues.length; i += batchSize) {
    const slice = cues.slice(i, i + batchSize)
    const translated = await translateBatch(slice.map(c => c.text), lang, options)
    for (let j = 0; j < slice.length; j++) {
      out.push({
        ...slice[j],
        text: translated[j].text,
        originalText: translated[j].originalText,
        fallback: translated[j].fallback
      })
    }
  }
  return out
}
