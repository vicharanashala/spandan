// NOTE: Uses YouTube's unofficial InnerTube / watch-page caption endpoints, which may change
// or be rate-limited by YouTube without notice. Always falls back cleanly on any failure.

import { isRedisReady, getRedisClient } from '../config/redis.js'
import { isSupportedTargetLanguage, translateCueBatches } from './translationService.js'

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
const MAX_VIDEO_CACHE_ENTRIES = 50
const MAX_CUE_GROUP_CHARS = 220
const MAX_CUE_GROUP_MS = 8000
const MAX_CUES_PER_VIDEO = 300

const videoCueCache = new Map()
const translatedTrackCache = new Map()
const inFlightTrackTranslations = new Map()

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
  inFlightTrackTranslations.clear()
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

async function setBoundedCache(map, memKey, redisKey, value) {
  if (isRedisReady()) {
    try {
      await getRedisClient().set(redisKey, JSON.stringify(value), { EX: VIDEO_CACHE_TTL_SECONDS })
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
  map.set(memKey, { value, expiresAt: Date.now() + VIDEO_CACHE_TTL_MS })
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
    const text = ev.segs.map(s => s?.utf8 || '').join('').replace(/\s+/g, ' ').trim()
    if (!text) continue
    rawCues.push({
      startMs: ev.tStartMs,
      endMs: ev.tStartMs + (typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 3000),
      text
    })
  }
  return groupRawCues(rawCues)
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
    const text = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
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
    const text = decodeHtmlEntities(match[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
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

function startTrackTranslation({ room, videoId, rawCues, language, batchTranslator, skipQueue }) {
  const trackKey = `${videoId}:${language}`
  if (inFlightTrackTranslations.has(trackKey)) {
    return inFlightTrackTranslations.get(trackKey)
  }

  const job = (async () => {
    try {
      const translated = await translateCueBatches(rawCues, language, {
        provider: room?.settings?.aiProvider,
        batchTranslator,
        skipQueue
      })
      const cues = translated.map((c, idx) => ({
        id: `${videoId}-${idx}`,
        startMs: c.startMs,
        endMs: c.endMs,
        text: c.text,
        originalText: c.originalText,
        fallback: c.fallback
      }))
      const anyTranslated = cues.some(c => !c.fallback)
      if (anyTranslated) {
        await setBoundedCache(translatedTrackCache, trackKey, `yttranslated:${trackKey}`, cues)
      }
      console.log(`[captions] produced source=youtube-track room=${room._id} videoId=${videoId} lang=${language} cues=${cues.length}`)
      return cues
    } finally {
      inFlightTrackTranslations.delete(trackKey)
    }
  })()

  inFlightTrackTranslations.set(trackKey, job)
  return job
}

/**
 * Resolve captions for a Video Mode room using the fallback chain:
 * 1) Cached translated track for videoId + language (serves all students from cache)
 * 2) Pre-translate whole track in ~25-cue batches in the background, returning English cues
 *    immediately with status='translating' (or waiting if waitForTranslation=true)
 * 3) 'audio-fallback' when YouTube has no track (e.g. live stream / disabled captions)
 * 4) 'unavailable' when the room has no valid YouTube video
 * Never throws.
 */
export async function getRoomVideoCaptions({
  room,
  language,
  fetcher,
  batchTranslator,
  skipQueue = false,
  waitForTranslation = false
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

    if (!isSupportedTargetLanguage(language)) {
      return { source: 'youtube-track', status: 'ready', videoId, cues: [] }
    }

    const trackKey = `${videoId}:${language}`
    const cached = await getBoundedCache(translatedTrackCache, trackKey, `yttranslated:${trackKey}`)
    if (cached) {
      console.log(`[captions] batch lang=${language} size=${cached.length} durationMs=0 cache=hit videoId=${videoId}`)
      return { source: 'youtube-track', status: 'ready', videoId, language, cues: cached }
    }

    const job = startTrackTranslation({ room, videoId, rawCues, language, batchTranslator, skipQueue })
    if (waitForTranslation) {
      const cues = await job
      return { source: 'youtube-track', status: 'ready', videoId, language, cues }
    }

    // Return original English cues immediately while batches translate in the background
    const englishCues = rawCues.map((c, idx) => ({
      id: `${videoId}-${idx}`,
      startMs: c.startMs,
      endMs: c.endMs,
      text: c.text,
      originalText: c.text,
      fallback: false
    }))
    return { source: 'youtube-track', status: 'translating', videoId, language, cues: englishCues }
  } catch (err) {
    console.warn(`[captions] unexpected error in getRoomVideoCaptions: ${err.message}`)
    return { source: 'audio-fallback', status: 'waiting', videoId: null, cues: [] }
  }
}
