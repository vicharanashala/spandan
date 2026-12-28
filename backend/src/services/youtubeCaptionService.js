// NOTE: Uses YouTube's unofficial InnerTube / watch-page caption endpoints, which may change
// or be rate-limited by YouTube without notice. Always falls back cleanly on any failure.

import { isRedisReady, getRedisClient } from '../config/redis.js'
import { isSupportedTargetLanguage, translateBatch, BATCH_SIZE } from './translationService.js'
import { scheduleVideoTopicExtraction } from './topicService.js'
import { cleanCaptionText } from '../utils/captionCleaner.js'

// Easy-to-update InnerTube client settings & key extractor
const INNERTUBE_CONFIG = {
  clientName: 'ANDROID',
  clientVersion: '20.10.38',
  playerEndpoint: 'https://www.youtube.com/youtubei/v1/player',
  apiKeyRegex: /"INNERTUBE_API_KEY":"([^"]+)"/
}

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/
const YOUTUBE_URL_RE = /(?:youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
const ALLOWED_YOUTUBE_PREFIX = 'https://www.youtube.com/'
const FETCH_TIMEOUT_MS = 8000
const VIDEO_CACHE_TTL_MS = 30 * 60 * 1000
const VIDEO_CACHE_TTL_SECONDS = 1800
export const PARTIAL_TRACK_CACHE_TTL_MS = 2 * 60 * 1000
export const PARTIAL_TRACK_CACHE_TTL_SECONDS = 120
export const MAX_CUE_RETRIES = 2
export const FIRST_BATCH_SIZE = 7
export const RETRY_BATCH_SIZE = 10
export const RETRY_DELAY_MS = 1500
const MAX_VIDEO_CACHE_ENTRIES = 50
const MAX_CUE_GROUP_CHARS = 220
const MAX_CUE_GROUP_MS = 8000
const MAX_CUES_PER_VIDEO = 300
export const PRIORITY_WINDOW_MS = 3 * 60 * 1000

const videoCueCache = new Map()
const translatedTrackCache = new Map()
// Per-track map of ONLY successfully translated cues (fallback === false), never poisoned by failed/echoed cues.
const goodCueCache = new Map()
const inFlightTrackTranslations = new Map()
const inFlightTrackProgress = new Map()

/**
 * Validate a bare 11-character YouTube video ID.
 */
export function isValidYouTubeVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_RE.test(id)
}

/**
 * Extract and validate an 11-character YouTube video ID from a URL.
 */
export function extractYouTubeVideoId(url) {
  if (typeof url !== 'string') return null
  const match = url.trim().match(YOUTUBE_URL_RE)
  if (!match) return null
  return isValidYouTubeVideoId(match[1]) ? match[1] : null
}

/**
 * Allow only https://www.youtube.com/ (including https://www.youtube.com/youtubei/...) URLs.
 */
export function isAllowedYouTubeFetchUrl(url) {
  if (typeof url !== 'string') return false
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.hostname === 'www.youtube.com' && url.startsWith(ALLOWED_YOUTUBE_PREFIX)
  } catch {
    return false
  }
}

export function clearYouTubeCaptionCache() {
  videoCueCache.clear()
  translatedTrackCache.clear()
  goodCueCache.clear()
  inFlightTrackTranslations.clear()
  inFlightTrackProgress.clear()
}

async function getBoundedCache(map, memKey, redisKey) {
  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().get(redisKey)
      if (raw) return JSON.parse(raw)
    } catch {
      // Fall through to memory cache
    }
  }
  const entry = map.get(memKey)
  if (!entry) return null
  if (Date.now() > entry.expiresAt) {
    map.delete(memKey)
    return null
  }
  return entry.value
}

async function setBoundedCache(map, memKey, redisKey, value, ttlMs = VIDEO_CACHE_TTL_MS, ttlSeconds = VIDEO_CACHE_TTL_SECONDS) {
  if (isRedisReady()) {
    try {
      await getRedisClient().set(redisKey, JSON.stringify(value), { EX: ttlSeconds })
    } catch {
      // Ignore Redis write failure
    }
  }
  if (map.has(memKey)) {
    map.delete(memKey)
  } else if (map.size >= MAX_VIDEO_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(memKey, { value, expiresAt: Date.now() + ttlMs })
}

async function getCachedCues(videoId) {
  return getBoundedCache(videoCueCache, videoId, `ytcaptions:${videoId}`)
}

async function setCachedCues(videoId, cues) {
  return setBoundedCache(videoCueCache, videoId, `ytcaptions:${videoId}`, cues)
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function groupRawCues(rawCues) {
  if (!rawCues || rawCues.length === 0) return []
  const grouped = []
  let current = { ...rawCues[0] }
  for (let i = 1; i < rawCues.length; i++) {
    const next = rawCues[i]
    const combinedText = `${current.text} ${next.text}`
    const spanMs = next.endMs - current.startMs
    if (combinedText.length <= MAX_CUE_GROUP_CHARS && spanMs <= MAX_CUE_GROUP_MS) {
      current.text = combinedText
      current.endMs = Math.max(current.endMs, next.endMs)
    } else {
      grouped.push(current)
      current = { ...next }
      if (grouped.length >= MAX_CUES_PER_VIDEO) break
    }
  }
  if (grouped.length < MAX_CUES_PER_VIDEO) {
    grouped.push(current)
  }
  return grouped
}

/**
 * Parse YouTube's json3 timedtext payload into grouped, readable caption cues.
 */
export function parseJson3Captions(json3) {
  const events = Array.isArray(json3?.events) ? json3.events : []
  const rawCues = []
  for (const ev of events) {
    if (!Array.isArray(ev?.segs) || typeof ev.tStartMs !== 'number') continue
    const rawText = ev.segs.map(s => s?.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    const text = cleanCaptionText(rawText)
    if (!text) continue
    rawCues.push({
      startMs: ev.tStartMs,
      endMs: ev.tStartMs + (typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 3000),
      text
    })
  }
  return groupRawCues(rawCues)
}

function stripInlineXmlTags(raw) {
  return raw
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr)>/gi, ' ')
    .replace(/<[^>]+>/g, '')
}

/**
 * Parse YouTube's XML timedtext payload (<p t="..." d="..."> or <text start="..." dur="...">).
 */
export function parseXmlCaptions(xml) {
  if (typeof xml !== 'string' || !xml.includes('<')) return []
  const rawCues = []

  // Format 3: <p t="4220" d="1180">...</p>
  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/g
  let match
  while ((match = pRegex.exec(xml)) !== null) {
    const attrs = match[1]
    const tMatch = attrs.match(/\bt="(\d+)"/)
    if (!tMatch) continue
    const dMatch = attrs.match(/\bd="(\d+)"/)
    const startMs = Number(tMatch[1])
    const durMs = dMatch ? Number(dMatch[1]) : 3000
    const rawText = decodeHtmlEntities(stripInlineXmlTags(match[2])).replace(/\s+/g, ' ').trim()
    const text = cleanCaptionText(rawText)
    if (!text) continue
    rawCues.push({ startMs, endMs: startMs + (durMs > 0 ? durMs : 3000), text })
  }
  if (rawCues.length > 0) return groupRawCues(rawCues)

  // Legacy XML: <text start="1.2" dur="3.4">...</text>
  const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/g
  while ((match = textRegex.exec(xml)) !== null) {
    const attrs = match[1]
    const sMatch = attrs.match(/\bstart="([\d.]+)"/)
    if (!sMatch) continue
    const dMatch = attrs.match(/\bdur="([\d.]+)"/)
    const startMs = Math.round(Number(sMatch[1]) * 1000)
    const durMs = dMatch ? Math.round(Number(dMatch[1]) * 1000) : 3000
    const rawText = decodeHtmlEntities(stripInlineXmlTags(match[2])).replace(/\s+/g, ' ').trim()
    const text = cleanCaptionText(rawText)
    if (!text) continue
    rawCues.push({ startMs, endMs: startMs + (durMs > 0 ? durMs : 3000), text })
  }
  return groupRawCues(rawCues)
}

function parseCaptionBody(bodyText) {
  if (typeof bodyText !== 'string' || !bodyText.trim()) return []
  const trimmed = bodyText.trim()
  if (trimmed.startsWith('{')) {
    try {
      return parseJson3Captions(JSON.parse(trimmed))
    } catch {
      return []
    }
  }
  return parseXmlCaptions(trimmed)
}

function pickBestCaptionTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null
  const valid = tracks.filter(t => isAllowedYouTubeFetchUrl(t?.baseUrl))
  if (valid.length === 0) return null

  const manualEn = valid.find(t => /^en(-|$)/i.test(t.languageCode || '') && t.kind !== 'asr')
  if (manualEn) return manualEn
  const autoEn = valid.find(t => /^en(-|$)/i.test(t.languageCode || ''))
  if (autoEn) return autoEn
  const anyManual = valid.find(t => t.kind !== 'asr')
  return anyManual || valid[0]
}

function extractCaptionTracksFromHtml(html) {
  if (typeof html !== 'string') return null
  const match = html.match(/"captionTracks"\s*:\s*(\[[\s\S]*?\])/)
  if (!match) return null
  try {
    return JSON.parse(match[1])
  } catch {
    return null
  }
}

async function defaultFetch(url, options) {
  return fetch(url, options)
}

async function safeYouTubeFetch(fetcher, url, options) {
  if (!isAllowedYouTubeFetchUrl(url)) {
    throw new Error(`Rejected non-YouTube URL host: ${url}`)
  }
  return fetcher(url, options)
}

async function fetchTrackViaInnerTube(videoId, html, fetcher) {
  const keyMatch = typeof html === 'string' ? html.match(INNERTUBE_CONFIG.apiKeyRegex) : null
  if (!keyMatch?.[1]) return null

  const playerUrl = `${INNERTUBE_CONFIG.playerEndpoint}?key=${encodeURIComponent(keyMatch[1])}`
  const res = await safeYouTubeFetch(fetcher, playerUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      videoId,
      context: {
        client: {
          clientName: INNERTUBE_CONFIG.clientName,
          clientVersion: INNERTUBE_CONFIG.clientVersion
        }
      }
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!res?.ok) return null
  const data = await res.json()
  return pickBestCaptionTrack(data?.captions?.playerCaptionsTracklistRenderer?.captionTracks)
}

/**
 * Fetch and cache YouTube's existing caption track for a validated videoId.
 * Returns grouped cues, or null when captions are unavailable (e.g. live stream or disabled).
 */
export async function fetchYouTubeCaptionCues(videoId, { fetcher = defaultFetch } = {}) {
  if (!isValidYouTubeVideoId(videoId)) return null

  const cached = await getCachedCues(videoId)
  if (cached) return cached

  try {
    const watchUrl = `${ALLOWED_YOUTUBE_PREFIX}watch?v=${videoId}`
    const watchRes = await safeYouTubeFetch(fetcher, watchUrl, {
      headers: {
        'Accept-Language': 'en-US,en;q=0.9',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!watchRes?.ok) {
      console.warn(`[captions] watch page HTTP ${watchRes?.status ?? 'error'} for videoId=${videoId}`)
      return null
    }
    const html = await watchRes.text()

    // Prefer InnerTube ANDROID client tracks (watch-page timedtext URLs often return 0 bytes)
    let track = await fetchTrackViaInnerTube(videoId, html, fetcher).catch((err) => {
      console.warn(`[captions] InnerTube lookup failed (${videoId}): ${err.message}`)
      return null
    })
    if (!track) {
      track = pickBestCaptionTrack(extractCaptionTracksFromHtml(html))
    }
    if (!track) {
      console.warn(`[captions] no usable YouTube caption track found for videoId=${videoId}`)
      return null
    }

    const sep = track.baseUrl.includes('?') ? '&' : '?'
    const captionUrl = `${track.baseUrl}${sep}fmt=json3`
    const captionRes = await safeYouTubeFetch(fetcher, captionUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })
    if (!captionRes?.ok) {
      console.warn(`[captions] timedtext HTTP ${captionRes?.status ?? 'error'} for videoId=${videoId}`)
      return null
    }

    const bodyText = typeof captionRes.text === 'function'
      ? await captionRes.text()
      : JSON.stringify(await captionRes.json())
    const cues = parseCaptionBody(bodyText)
    if (cues.length === 0) {
      console.warn(`[captions] empty or unparseable caption body (${bodyText?.length || 0} bytes) for videoId=${videoId}`)
      return null
    }

    await setCachedCues(videoId, cues)
    return cues
  } catch (err) {
    console.warn(`[captions] YouTube track fetch failed (${videoId}): ${err.message}`)
    return null
  }
}

/**
 * Split cues into batches ordered with the FIRST playhead window as one small batch
 * (~6-8 cues, FIRST_BATCH_SIZE = 7) at the front so the first translation shows quickly,
 * then larger batches (batchSize = 25) for lookahead and the rest.
 */
export function buildPrioritizedCueBatches(rawCues, playheadMs = 0, batchSize = BATCH_SIZE, firstBatchSize = FIRST_BATCH_SIZE) {
  if (!Array.isArray(rawCues) || rawCues.length === 0) return []
  const safePlayhead = Number.isFinite(playheadMs) && playheadMs > 0 ? playheadMs : 0
  const windowStart = Math.max(0, safePlayhead - 10000)
  const windowEnd = safePlayhead + PRIORITY_WINDOW_MS

  const batches = []
  const firstIdx = rawCues.findIndex(c => c.endMs >= windowStart && c.startMs <= windowEnd)
  if (firstIdx >= 0 && firstBatchSize > 0 && batchSize > firstBatchSize) {
    const firstEnd = Math.min(rawCues.length, firstIdx + firstBatchSize)
    batches.push({ start: firstIdx, end: firstEnd, slice: rawCues.slice(firstIdx, firstEnd), isFirst: true })

    // Remaining cues split into larger batches, prioritizing the rest of the 3-minute window first.
    const rest = []
    for (let i = 0; i < firstIdx; i++) rest.push(rawCues[i])
    const afterStart = firstEnd
    const priorityAfter = []
    const later = []
    for (let i = afterStart; i < rawCues.length; i++) {
      if (rawCues[i].startMs <= windowEnd) priorityAfter.push(rawCues[i])
      else later.push(rawCues[i])
    }

    const pushChunks = (arr, startOffset = 0) => {
      for (let i = 0; i < arr.length; i += batchSize) {
        const slice = arr.slice(i, i + batchSize)
        batches.push({ start: startOffset + i, end: startOffset + i + slice.length, slice })
      }
    }
    pushChunks(priorityAfter, afterStart)
    pushChunks(rest, 0)
    pushChunks(later, afterStart + priorityAfter.length)
    return batches
  }

  const priorityBatches = []
  const remainingBatches = []
  for (let start = 0; start < rawCues.length; start += batchSize) {
    const end = Math.min(rawCues.length, start + batchSize)
    const slice = rawCues.slice(start, end)
    const overlapsWindow = slice.some(c => c.endMs >= windowStart && c.startMs <= windowEnd)
    const batch = { start, end, slice }
    if (overlapsWindow) {
      priorityBatches.push(batch)
    } else {
      remainingBatches.push(batch)
    }
  }
  return [...priorityBatches, ...remainingBatches]
}

function buildPendingCues(videoId, rawCues) {
  return rawCues.map((c, idx) => ({
    id: `${videoId}-${idx}`,
    startMs: c.startMs,
    endMs: c.endMs,
    text: '',
    originalText: c.text,
    pending: true,
    fallback: false
  }))
}

const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

function formatReasons(reasonCounts) {
  const entries = Object.entries(reasonCounts)
  if (entries.length === 0) return 'none'
  return entries.map(([reason, count]) => `${reason}:${count}`).join(',')
}

function recordGoodCues(trackKey, cues) {
  const existing = goodCueCache.get(trackKey)
  const map = existing && Date.now() <= existing.expiresAt ? existing.value : {}
  let added = 0
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]
    if (c && !c.pending && !c.fallback && c.text) {
      map[i] = { ...c }
      added += 1
    }
  }
  if (added > 0) {
    goodCueCache.set(trackKey, { value: map, expiresAt: Date.now() + VIDEO_CACHE_TTL_MS })
  }
}

export function getCachedGoodCuesForTests(videoId, language) {
  const entry = goodCueCache.get(`${videoId}:${language}`)
  if (!entry || Date.now() > entry.expiresAt) return {}
  return entry.value
}

export function getTranslatedTrackCacheEntryForTests(videoId, language) {
  return translatedTrackCache.get(`${videoId}:${language}`) || null
}

function startTrackTranslation({
  room,
  videoId,
  rawCues,
  language,
  playheadMs = 0,
  batchTranslator,
  skipQueue,
  batchSize,
  firstBatchSize = FIRST_BATCH_SIZE,
  retryBatchSize = RETRY_BATCH_SIZE,
  retryDelayMs = RETRY_DELAY_MS,
  maxRetries = MAX_CUE_RETRIES,
  hasViewers = null,
  sleep = defaultSleep
}) {
  const trackKey = `${videoId}:${language}`
  if (inFlightTrackTranslations.has(trackKey)) {
    return inFlightTrackTranslations.get(trackKey)
  }

  const cachedGoodEntry = goodCueCache.get(trackKey)
  const cachedGood = cachedGoodEntry && Date.now() <= cachedGoodEntry.expiresAt ? cachedGoodEntry.value : {}

  const progressCues = buildPendingCues(videoId, rawCues).map((pendingCue, idx) =>
    cachedGood[idx] ? { ...cachedGood[idx] } : pendingCue
  )
  inFlightTrackProgress.set(trackKey, progressCues)

  const shouldCancel = typeof hasViewers === 'function' ? () => !hasViewers() : null

  const job = (async () => {
    const reasonCounts = {}
    const bumpReason = (reason) => {
      const key = String(reason || 'unknown').replace(/\s+/g, '_')
      reasonCounts[key] = (reasonCounts[key] || 0) + 1
    }

    try {
      const missingIndices = []
      for (let i = 0; i < progressCues.length; i++) {
        if (progressCues[i].pending) missingIndices.push(i)
      }

      // Pass 0: small first batch (~6-8 cues) at playhead, then larger batches for lookahead & rest.
      const missingCues = missingIndices.map(idx => ({ ...rawCues[idx], __idx: idx }))
      const orderedBatches = buildPrioritizedCueBatches(missingCues, playheadMs, batchSize || BATCH_SIZE, firstBatchSize)
      let failedIndices = []
      const lastReasonsByIdx = new Map()
      let cancelledByNoViewers = false

      for (const { slice } of orderedBatches) {
        if (shouldCancel && shouldCancel()) {
          cancelledByNoViewers = true
          console.log(`[captions] cancelled remaining batches (no viewers) videoId=${videoId} lang=${language}`)
          break
        }
        const firstIdx = slice[0]?.__idx ?? 0
        const lastIdx = slice[slice.length - 1]?.__idx ?? firstIdx
        const translated = await translateBatch(slice.map(c => c.text), language, {
          provider: room?.settings?.aiProvider,
          batchTranslator,
          skipQueue,
          dedupeKey: `ytcap:${videoId}:${language}:${firstIdx}-${lastIdx}`,
          shouldCancel,
          sleep
        })
        if (translated.every(t => t.cancelled)) {
          cancelledByNoViewers = true
          break
        }
        for (let j = 0; j < slice.length; j++) {
          const origIdx = slice[j].__idx
          const item = translated[j]
          if (!item.fallback) {
            progressCues[origIdx] = {
              id: `${videoId}-${origIdx}`,
              startMs: slice[j].startMs,
              endMs: slice[j].endMs,
              text: item.text,
              originalText: item.originalText,
              pending: false,
              fallback: false
            }
            lastReasonsByIdx.delete(origIdx)
          } else {
            // Keep pending=true and text='' during retries so UI shows "Translating..." instead of English.
            progressCues[origIdx] = {
              id: `${videoId}-${origIdx}`,
              startMs: slice[j].startMs,
              endMs: slice[j].endMs,
              text: '',
              originalText: item.originalText,
              pending: true,
              fallback: false
            }
            lastReasonsByIdx.set(origIdx, item.reason || (item.echoed ? 'echoed' : 'failed'))
            failedIndices.push(origIdx)
          }
        }
      }

      // Retry passes: re-queue failed/echoed cues up to maxRetries times using smaller batches and a short delay.
      for (let retry = 1; retry <= maxRetries && failedIndices.length > 0 && !cancelledByNoViewers; retry++) {
        if (shouldCancel && shouldCancel()) {
          cancelledByNoViewers = true
          break
        }
        if (retryDelayMs > 0) {
          await sleep(retryDelayMs)
        }
        const toRetry = [...failedIndices]
        failedIndices = []
        const rSize = Math.max(1, retryBatchSize)
        console.log(`[captions] re-queuing ${toRetry.length} cues videoId=${videoId} lang=${language} retry=${retry}/${maxRetries} batchSize=${rSize}`)

        for (let i = 0; i < toRetry.length; i += rSize) {
          if (shouldCancel && shouldCancel()) {
            cancelledByNoViewers = true
            break
          }
          const idxSlice = toRetry.slice(i, i + rSize)
          const texts = idxSlice.map(idx => rawCues[idx].text)
          const translated = await translateBatch(texts, language, {
            provider: room?.settings?.aiProvider,
            batchTranslator,
            skipQueue,
            dedupeKey: `ytcap:${videoId}:${language}:retry${retry}:${idxSlice[0]}-${idxSlice[idxSlice.length - 1]}`,
            shouldCancel,
            sleep
          })
          if (translated.every(t => t.cancelled)) {
            cancelledByNoViewers = true
            break
          }
          for (let j = 0; j < idxSlice.length; j++) {
            const origIdx = idxSlice[j]
            const item = translated[j]
            if (!item.fallback) {
              progressCues[origIdx] = {
                id: `${videoId}-${origIdx}`,
                startMs: rawCues[origIdx].startMs,
                endMs: rawCues[origIdx].endMs,
                text: item.text,
                originalText: item.originalText,
                pending: false,
                fallback: false
              }
              lastReasonsByIdx.delete(origIdx)
            } else {
              lastReasonsByIdx.set(origIdx, item.reason || (item.echoed ? 'echoed' : 'failed'))
              failedIndices.push(origIdx)
            }
          }
        }
      }

      // After the last retry, never leave any cue stuck on "Translating..." forever:
      // fall back to original English for that specific cue only.
      for (const origIdx of failedIndices) {
        const reason = lastReasonsByIdx.get(origIdx) || 'failed'
        bumpReason(reason)
        progressCues[origIdx] = {
          id: `${videoId}-${origIdx}`,
          startMs: rawCues[origIdx].startMs,
          endMs: rawCues[origIdx].endMs,
          text: progressCues[origIdx].originalText || rawCues[origIdx].text,
          originalText: progressCues[origIdx].originalText || rawCues[origIdx].text,
          pending: false,
          fallback: true
        }
      }

      const translatedCount = progressCues.filter(c => !c.pending && !c.fallback).length
      const pendingCount = progressCues.filter(c => c.pending).length
      const fallbackCount = progressCues.filter(c => !c.pending && c.fallback).length

      recordGoodCues(trackKey, progressCues)

      // Full track succeeded -> cache for full 30m TTL.
      // Partial success -> cache only briefly (2m) so failed cues get retried soon; never cache all-failed tracks.
      if (translatedCount > 0 && fallbackCount === 0) {
        await setBoundedCache(translatedTrackCache, trackKey, `yttranslated:${trackKey}`, progressCues, VIDEO_CACHE_TTL_MS, VIDEO_CACHE_TTL_SECONDS)
      } else if (translatedCount > 0) {
        await setBoundedCache(translatedTrackCache, trackKey, `yttranslated:${trackKey}`, progressCues, PARTIAL_TRACK_CACHE_TTL_MS, PARTIAL_TRACK_CACHE_TTL_SECONDS)
      }

      console.log(
        `[captions] track summary videoId=${videoId} lang=${language} translated=${translatedCount} pending=${pendingCount} fallback=${fallbackCount} reasons=${formatReasons(reasonCounts)}`
      )
      console.log(`[captions] produced source=youtube-track room=${room._id} videoId=${videoId} lang=${language} cues=${progressCues.length}`)
      return progressCues
    } finally {
      inFlightTrackTranslations.delete(trackKey)
      inFlightTrackProgress.delete(trackKey)
    }
  })()

  inFlightTrackTranslations.set(trackKey, job)
  return job
}

/**
 * Load/cache YouTube caption cues for a Video Mode room and automatically schedule
 * Key Topic extraction for each ~2-minute segment. Never throws.
 */
export async function preloadVideoCaptionsAndTopics({ room, fetcher, io, llmCaller } = {}) {
  try {
    if (room?.settings?.mode !== 'video') {
      return { videoId: null, cues: [], scheduled: 0 }
    }
    const videoId = extractYouTubeVideoId(room?.settings?.videoUrl)
    if (!videoId) {
      console.log(`[topics] skipped: room has no valid YouTube videoUrl (room=${room?._id})`)
      return { videoId: null, cues: [], scheduled: 0 }
    }
    const cues = await fetchYouTubeCaptionCues(videoId, { fetcher })
    if (!cues || cues.length === 0) {
      console.log(`[topics] skipped: no YouTube caption cues loaded (room=${room?._id}, videoId=${videoId})`)
      return { videoId, cues: [], scheduled: 0 }
    }
    const scheduled = scheduleVideoTopicExtraction({ room, videoId, cues, io, llmCaller })
    return { videoId, cues, scheduled }
  } catch (err) {
    console.warn(`[topics] failed: video caption preload error (room=${room?._id}): ${err.message}`)
    return { videoId: null, cues: [], scheduled: 0 }
  }
}

/**
 * Resolve captions for a Video Mode room using the fallback chain:
 * 1) Cached translated track for videoId + language (serves all students from cache)
 * 2) Pre-translate whole track in ~25-cue batches in the background, prioritizing the
 *    next ~3 minutes ahead of playheadMs. While a cue's translation isn't ready, returns
 *    pending=true and text='' so the UI shows "Translating..." instead of English.
 * 3) 'audio-fallback' when YouTube has no track (e.g. live stream / disabled captions)
 * 4) 'unavailable' when the room has no valid YouTube video
 * Also triggers background Key Topic extraction once cues are loaded (never blocks or breaks captions).
 * Never throws.
 */
export async function getRoomVideoCaptions({
  room,
  language,
  playheadMs = 0,
  fetcher,
  batchTranslator,
  skipQueue = false,
  waitForTranslation = false,
  batchSize,
  firstBatchSize,
  retryBatchSize,
  retryDelayMs,
  maxRetries,
  hasViewers = null,
  sleep,
  io,
  topicLlmCaller
} = {}) {
  try {
    const videoId = extractYouTubeVideoId(room?.settings?.videoUrl)
    if (!videoId) {
      console.warn('[captions] unavailable: room has no valid YouTube videoUrl')
      return { source: 'unavailable', status: 'unavailable', videoId: null, cues: [] }
    }

    const rawCues = await fetchYouTubeCaptionCues(videoId, { fetcher })
    if (!rawCues || rawCues.length === 0) {
      console.log(`[captions] no YouTube track for videoId=${videoId}; using audio-fallback`)
      return { source: 'audio-fallback', status: 'waiting', videoId, cues: [] }
    }

    if (room?.settings?.mode === 'video') {
      try {
        scheduleVideoTopicExtraction({ room, videoId, cues: rawCues, io, llmCaller: topicLlmCaller })
      } catch (err) {
        console.warn(`[topics] failed: could not schedule from captions (room=${room?._id}, videoId=${videoId}): ${err.message}`)
      }
    }

    if (!isSupportedTargetLanguage(language)) {
      return { source: 'youtube-track', status: 'ready', videoId, cues: [] }
    }

    const trackKey = `${videoId}:${language}`
    const cached = await getBoundedCache(translatedTrackCache, trackKey, `yttranslated:${trackKey}`)
    if (cached) {
      console.log(`[captions] batch lang=${language} size=${cached.length} durationMs=0 cache=hit videoId=${videoId}`)
      return { source: 'youtube-track', status: 'ready', videoId, language, cues: cached }
    }

    if (typeof hasViewers === 'function' && !hasViewers()) {
      console.log(`[captions] skipped: no viewers watching videoId=${videoId} lang=${language}`)
      return { source: 'youtube-track', status: 'waiting', videoId, language, cues: [] }
    }

    const job = startTrackTranslation({
      room,
      videoId,
      rawCues,
      language,
      playheadMs,
      batchTranslator,
      skipQueue,
      batchSize,
      firstBatchSize,
      retryBatchSize,
      retryDelayMs,
      maxRetries,
      hasViewers,
      sleep
    })
    if (waitForTranslation) {
      const cues = await job
      return { source: 'youtube-track', status: 'ready', videoId, language, cues }
    }

    // Return incremental progress cues (untranslated cues have pending=true, text='') while batches translate.
    const progress = inFlightTrackProgress.get(trackKey) || buildPendingCues(videoId, rawCues)
    return { source: 'youtube-track', status: 'translating', videoId, language, cues: progress.map(c => ({ ...c })) }
  } catch (err) {
    console.warn(`[captions] unexpected error in getRoomVideoCaptions: ${err.message}`)
    return { source: 'audio-fallback', status: 'waiting', videoId: null, cues: [] }
  }
}
