import { API_URL } from '../config.js'
import api from '../lib/api'
import useAuthStore from '../stores/authStore.js'

// Get available AI providers
export const getAIProviders = async () => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/questions/providers`, {
    headers: token ? { 'Authorization': `Bearer ${token}` } : {}
  })
  const data = await response.json()
  return data
}

// Request question generation and return { success, questions } | { success:false, error }.
// The backend may respond either SYNCHRONOUSLY (no Redis) with the questions, or ASYNCHRONOUSLY
// (Phase 2D) with a jobId — in which case we POLL the job here, ONLY for the lifetime of this
// call (i.e. only while the caller is showing its "Generating…" UI). Polling tears itself down
// as soon as the job completes/fails/times out; one request in flight at a time; an optional
// AbortSignal cancels it (e.g. on unmount). No background polling ever runs.
export const requestQuestionGeneration = async (transcript, config, opts = {}) => {
  const token = useAuthStore.getState().token
  const authHeader = { 'Authorization': `Bearer ${token}` }
  const { signal } = opts
  const pollIntervalMs = opts.pollIntervalMs || 2500
  const maxWaitMs = opts.maxWaitMs || 6 * 60 * 1000

  const res = await fetch(`${API_URL}/questions/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeader },
    body: JSON.stringify({ transcript, config }),
    signal
  })
  const data = await res.json()

  // Sync path (no Redis): questions returned directly (already carries resolvedDifficulty).
  if (!data.async || !data.jobId) return data

  // Async path: poll the job until done. Await each poll so only one request is in flight.
  // resolvedDifficulty is resolved before enqueue, so it's already on the initial response —
  // the job's own return value (just the questions array) never carries it.
  const jobId = data.jobId
  const resolvedDifficulty = data.resolvedDifficulty
  const adaptiveMeta = data.adaptiveMeta
  const start = Date.now()
  while (true) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    if (Date.now() - start > maxWaitMs) return { success: false, error: 'Generation timed out' }
    await new Promise((r) => setTimeout(r, pollIntervalMs))
    let s
    try {
      const sres = await fetch(`${API_URL}/questions/jobs/${jobId}`, { headers: authHeader, signal })
      s = await sres.json()
    } catch (e) {
      if (signal?.aborted) throw e
      continue // transient network error — keep polling until the ceiling
    }
    if (s.status === 'completed') return { success: true, questions: s.questions || [], resolvedDifficulty, adaptiveMeta }
    if (s.status === 'failed') return { success: false, error: s.error || 'Generation failed' }
    // 'processing' / transient 'not_found' — keep polling
  }
}

// Backward-compatible wrapper — now normalizes async↔sync via requestQuestionGeneration.
export const generateQuestions = async (transcript, config) => requestQuestionGeneration(transcript, config)

// Fetch ALL questions for a room, transparently paging past the API's per-page cap (default 50,
// max 100). Callers that show a room's full question list / count must use this — a plain
// `?roomId=` fetch silently returns only the first 50, so a 94-question room shows "50".
export const fetchAllRoomQuestions = async (roomId) => {
  const token = useAuthStore.getState().token
  const authHeader = token ? { 'Authorization': `Bearer ${token}` } : {}
  const limit = 100 // request the API's max page size to minimize round-trips
  const getPage = async (page) => {
    const res = await fetch(`${API_URL}/questions?roomId=${roomId}&limit=${limit}&page=${page}`, { headers: authHeader })
    if (!res.ok) throw new Error('Failed to load questions')
    return res.json()
  }
  const first = await getPage(1)
  let all = first.questions || []
  const pages = first.pagination?.pages || 1
  for (let p = 2; p <= pages; p++) {
    const d = await getPage(p)
    all = all.concat(d.questions || [])
  }
  return all
}

// Log the teacher's review of generated questions (rejected / skipped; approvals ride on POST /questions).
// Fire-and-forget: never awaited by the review flow and never throws. keepalive lets the request finish
// even if the page is closing.
export const logQuestionReviews = (roomId, entries) => {
  if (!roomId || !Array.isArray(entries) || entries.length === 0) return
  const token = useAuthStore.getState().token
  fetch(`${API_URL}/questions/reviews`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({ roomId, entries }),
    keepalive: true
  }).catch((err) => console.error('[review-log] failed to log question reviews:', err))
}
