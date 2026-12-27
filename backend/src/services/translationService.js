import crypto from 'crypto'
import { isRedisReady, getRedisClient } from '../config/redis.js'
import { callLLM, pickAvailableProvider } from './questionService.js'

export const SUBTITLE_LANGUAGES = [
  { code: 'hi', name: 'Hindi' },
  { code: 'mr', name: 'Marathi' },
  { code: 'ta', name: 'Tamil' },
  { code: 'bn', name: 'Bengali' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'ar', name: 'Arabic' },
  { code: 'zh', name: 'Chinese' },
  { code: 'ja', name: 'Japanese' }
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
const llmRequestTimestamps = []
let llmQueueTail = Promise.resolve()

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
 * Cap and normalize a live transcript chunk before translating.
 */
export function capChunkText(text) {
  if (typeof text !== 'string') return ''
  const trimmed = text.trim()
  if (trimmed.length <= MAX_CHUNK_CHARS) return trimmed
  return trimmed.slice(0, MAX_CHUNK_CHARS).trim()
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
  llmRequestTimestamps.length = 0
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
 * Queue LLM calls so we stay under MAX_LLM_RPM (10 req/min < 15 free-tier limit).
 */
export function enqueueLLMRequest(fn, { sleep = defaultSleep, now = () => Date.now(), maxRpm = MAX_LLM_RPM } = {}) {
  const run = llmQueueTail.then(async () => {
    const windowStart = now() - 60000
    while (llmRequestTimestamps.length > 0 && llmRequestTimestamps[0] <= windowStart) {
      llmRequestTimestamps.shift()
    }
    if (llmRequestTimestamps.length >= maxRpm) {
      const waitMs = Math.max(llmRequestTimestamps[0] + 60000 - now() + 50, 50)
      await sleep(waitMs)
    }
    llmRequestTimestamps.push(now())
    return fn()
  })
  llmQueueTail = run.catch(() => {})
  return run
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
  return [
    `Translate each of the following ${texts.length} lecture caption lines into ${targetLanguageName}.`,
    `Return ONLY a valid JSON array of exactly ${texts.length} strings in the exact same order, with no extra keys or commentary.`,
    '',
    JSON.stringify(texts)
  ].join('\n')
}

async function defaultBatchTranslator(texts, lang, { provider, signal }) {
  const langName = LANGUAGE_MAP.get(lang)
  if (!langName) throw new Error(`Unsupported language: ${lang}`)
  const activeProvider = pickAvailableProvider(provider)
  const prompt = buildBatchTranslationPrompt(texts, langName)
  return callLLM(prompt, activeProvider, {
    signal,
    temperature: 0.2,
    maxTokens: Math.min(4000, Math.max(800, texts.length * 120))
  })
}

async function runBatchAttempt(texts, lang, { provider, batchTranslator, timeoutMs, sleep, skipQueue }) {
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
  const queued = skipQueue ? exec : () => enqueueLLMRequest(exec, { sleep })
  return callWith429Retry(queued, { sleep })
}

/**
 * Translate a batch of caption strings into `lang`, returning a JSON array of the exact same length.
 * Retries once on array-length/parse mismatch, then falls back to original texts for that batch only.
 */
export async function translateBatch(texts, lang, options = {}) {
  const t0 = Date.now()
  const originals = (texts || []).map(capChunkText)
  if (originals.length === 0 || !isSupportedTargetLanguage(lang)) {
    return originals.map(text => ({ text, originalText: text, fallback: true }))
  }

  const timeoutMs = options.timeoutMs ?? BATCH_TRANSLATION_TIMEOUT_MS
  const batchTranslator = options.batchTranslator || defaultBatchTranslator
  const sleep = options.sleep || defaultSleep
  const skipQueue = options.skipQueue === true

  let translatedList = null
  let lastReason = 'mismatch'

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await runBatchAttempt(originals, lang, {
        provider: options.provider,
        batchTranslator,
        timeoutMs,
        sleep,
        skipQueue
      })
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

  const durationMs = Date.now() - t0
  if (translatedList) {
    console.log(`[captions] batch lang=${lang} size=${originals.length} durationMs=${durationMs} cache=miss fallback=false`)
    return originals.map((orig, i) => ({ text: translatedList[i], originalText: orig, fallback: false }))
  }

  console.warn(`[captions] batch lang=${lang} size=${originals.length} durationMs=${durationMs} cache=miss fallback=true reason=${lastReason}`)
  return originals.map(orig => ({ text: orig, originalText: orig, fallback: true }))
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
