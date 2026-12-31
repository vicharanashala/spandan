import { BASE_PATH } from '../config.js'
import { createWhisperWorker } from '../lib/whisperWorkerFactory'

// Browser transcription with the server as fallback. Each 10 s window is transcribed on the
// teacher's device (Whisper base, WebGPU, in whisperWorker.js) when the device can keep up;
// otherwise, and on any error, it goes to the server exactly as before.
//   - No WebGPU / no fp16, model not ready yet, or a slow device (warm-up > 4 s for 10 s of audio)
//     -> server.
//   - A window that errors or takes > 8 s -> that window to the server; after 3 such failures the
//     console stays on the server for the rest of the visit.
//   - Silence: a window with under 0.5 s of sound (30 ms slices louder than the room's noise) is
//     not run at all and gives '' (as the server does). On silence the browser model writes
//     "Thank you." or loops on a phrase (live mic test 2026-12-24, issues #9, #5).
//   - Fewer than 5 words from a window with speech, or far fewer words per second OF SPEECH than
//     the recent windows (under 60 % of their median; pauses don't count, so lost words stand out)
//     -> that window to the server. The browser can lose the
//     start of a window that begins mid-sentence, and now and then replaces most of a window with a
//     short made-up phrase (lecture test 2026-12-24: one window of 15 gave 8 words instead of ~30).
//   - A loop ("I'm going to say," x 90) or more words per second than anyone speaks -> server.
//   - Whichever engine answers, an answer that is only a silence filler ("Thank you.", "Thank you very
//     much.", "You", ...) or a loop is dropped: both Whisper engines write these for silent rooms (server
//     too, even with its voice filter: 3 of 7 silent windows in the 2026-12-24 silent-room test).
//   - Data Saver on, or a mobile-data connection -> server, so a phone never downloads the model
//     (~180 MB) over mobile data.
// Support can force the server on one device: localStorage 'spandan.transcription' = 'server'.

// Versioned folder names: the files are cached as immutable, so a new version needs a new name.
const RUNTIME_URL = `${BASE_PATH}/models/transformers-4.3.2/`
const MODEL_BASE_URL = `${BASE_PATH}/models/`
const MODEL_ID = 'whisper-base-27a07b4'

export const SPEED_LIMIT_MS = 4000
export const WINDOW_TIMEOUT_MS = 8000
export const MAX_FAILURES = 3
export const MIN_WORDS = 5
export const RATE_DROP = 0.6
const RATE_HISTORY = 6
// Speech detector: 30 ms slices; a slice has sound when it is 3x louder than the room's noise
// (the quietest tenth of the slices, lowest over recent windows), at least SOUND_FLOOR and at
// most SOUND_CAP (anything louder always counts).
const SLICE = 480
export const SOUND_FLOOR = 0.003
export const SOUND_CAP = 0.02
export const MIN_SPEECH_SECONDS = 0.5
const FLOOR_HISTORY = 6
// Loops: under 70 % of the word pairs are different (ordinary speech: ~95 %+ in a 10 s window), or more
// words per second than anyone speaks
export const MAX_WORDS_PER_SECOND = 7
export const MIN_DISTINCT_PAIRS = 0.7
const MIN_WORDS_FOR_LOOP = 10
// What Whisper writes for silence, when that is ALL a window says
const SILENCE_FILLERS = new Set(['thank you', 'thank you very much', 'thank you so much', 'thanks', 'thanks for watching',
  'thank you for watching', 'you', 'bye', 'bye bye', 'yeah'])
export const FORCE_SERVER_KEY = 'spandan.transcription'

// mode: 'off' (not started) | 'loading' (download / warm-up; server meanwhile) | 'device' | 'server'
let state = { mode: 'off', progress: null, reason: null }
const listeners = new Set()
let worker = null
let failures = 0
let nextId = 1
let recentRates = [] // words per second of speech of the last accepted on-device windows
let recentFloors = [] // noise level (quietest tenth of slices) of recent windows
const pending = new Map()

const setState = (patch) => {
  state = { ...state, ...patch }
  listeners.forEach((fn) => fn(state))
}

export const getEngineState = () => state

export const subscribeEngine = (fn) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

const forcedServer = () => {
  try {
    return localStorage.getItem(FORCE_SERVER_KEY) === 'server'
  } catch {
    return false
  }
}

const rejectPending = (message) => {
  for (const [id, job] of pending) {
    clearTimeout(job.timer)
    job.reject(new Error(message))
    pending.delete(id)
  }
}

const switchToServer = (reason) => {
  if (state.mode !== 'server') console.warn(`[TRANSCRIPTION] Using the server (${reason})`)
  if (worker) {
    worker.terminate()
    worker = null
  }
  rejectPending(reason)
  setState({ mode: 'server', progress: null, reason })
}

const onWorkerMessage = ({ data }) => {
  switch (data.type) {
    case 'progress':
      setState({ progress: data.total ? data.loaded / data.total : null })
      break
    case 'unsupported':
      switchToServer(data.reason)
      break
    case 'load-error':
      console.warn('[TRANSCRIPTION] On-device model failed to load:', data.message)
      switchToServer('load-failed')
      break
    case 'ready':
      if (data.warmupMs > SPEED_LIMIT_MS) {
        switchToServer('slow-device')
      } else {
        console.log(`[TRANSCRIPTION] On-device transcription ready (10 s in ${data.warmupMs} ms)`)
        setState({ mode: 'device', progress: null, reason: null })
        keepModelCached()
      }
      break
    case 'result':
    case 'error': {
      const job = pending.get(data.id)
      if (!job) return // timed out already; that window went to the server
      pending.delete(data.id)
      clearTimeout(job.timer)
      if (data.type === 'result') job.resolve(data)
      else job.reject(new Error(data.message))
      break
    }
    default:
      break
  }
}

// Ask the browser not to clear the ~180 MB model when disk space runs low (else it downloads again).
// Chrome / Edge decide by themselves and never ask; other browsers may show a prompt, so skip them.
export const keepModelCached = async () => {
  try {
    const chromium = navigator.userAgentData?.brands?.some((b) => /Chromium/.test(b.brand))
    if (!chromium || !navigator.storage?.persist) return
    if (await navigator.storage.persisted()) return
    console.log(`[TRANSCRIPTION] Keep model cached: ${(await navigator.storage.persist()) ? 'granted' : 'not granted (browser may clear it when space is low)'}`)
  } catch {
    // never let this affect transcription
  }
}

// Called by the teacher console when a live room opens. Safe to call more than once.
export const startBrowserTranscriber = () => {
  if (state.mode !== 'off') return
  if (forcedServer()) return switchToServer('forced')
  if (typeof Worker === 'undefined' || typeof navigator === 'undefined' || !navigator.gpu) {
    return switchToServer('no-webgpu')
  }
  const connection = navigator.connection
  if (connection && (connection.saveData || connection.type === 'cellular')) return switchToServer('mobile-data')
  failures = 0
  setState({ mode: 'loading', progress: null, reason: null })
  try {
    worker = createWhisperWorker()
  } catch (error) {
    console.warn('[TRANSCRIPTION] Could not start the on-device worker:', error?.message)
    return switchToServer('worker-failed')
  }
  worker.onmessage = onWorkerMessage
  worker.onerror = (event) => {
    event?.preventDefault?.()
    switchToServer('worker-failed')
  }
  worker.postMessage({ type: 'load', runtimeUrl: RUNTIME_URL, modelBaseUrl: MODEL_BASE_URL, modelId: MODEL_ID })
}

// Called when the console closes: frees the model's GPU memory. The next visit starts afresh.
export const stopBrowserTranscriber = () => {
  if (worker) {
    worker.terminate()
    worker = null
  }
  rejectPending('stopped')
  failures = 0
  recentRates = []
  recentFloors = []
  setState({ mode: 'off', progress: null, reason: null })
}

const runOnDevice = (pcm) => new Promise((resolve, reject) => {
  const id = nextId++
  const timer = setTimeout(() => {
    pending.delete(id)
    reject(new Error('timeout'))
  }, WINDOW_TIMEOUT_MS)
  pending.set(id, { resolve, reject, timer })
  // Transfer, not copy: the caller has already built the WAV for a server fallback.
  worker.postMessage({ type: 'transcribe', id, pcm }, [pcm.buffer])
})

// Seconds of sound in a window (see the speech detector above). Updates the noise history.
export const speechSeconds = (pcm) => {
  const slices = Math.floor((pcm?.length || 0) / SLICE)
  if (!slices) return 0
  const levels = new Float32Array(slices)
  for (let k = 0; k < slices; k++) {
    let sum = 0
    for (let i = k * SLICE; i < (k + 1) * SLICE; i++) sum += pcm[i] * pcm[i]
    levels[k] = Math.sqrt(sum / SLICE)
  }
  const quiet = [...levels].sort((a, b) => a - b)[Math.floor(slices * 0.1)]
  recentFloors = [...recentFloors, quiet].slice(-FLOOR_HISTORY)
  const threshold = Math.min(SOUND_CAP, Math.max(SOUND_FLOOR, 3 * Math.min(...recentFloors)))
  let loud = 0
  for (let k = 0; k < slices; k++) if (levels[k] > threshold) loud++
  return (loud * SLICE) / 16000
}

const words = (text) => (text || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean)

export const isSilenceFiller = (text) => SILENCE_FILLERS.has(words(text).join(' '))

// A decoding loop: the same few words over and over
export const isRepetitive = (text) => {
  const list = words(text)
  if (list.length < MIN_WORDS_FOR_LOOP) return false
  const pairs = new Set()
  for (let i = 0; i + 1 < list.length; i++) pairs.add(list[i] + ' ' + list[i + 1])
  return pairs.size / (list.length - 1) < MIN_DISTINCT_PAIRS
}

const wordCount = (text) => (text || '').trim().split(/\s+/).filter(Boolean).length

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// Transcribes one window. pcm = 16 kHz mono Float32Array (handed over to the worker);
// sendToServer() = today's server request for the same window, resolving to { text }.
// Resolves to { text, engine: 'device' | 'server' }.
export const transcribeWindow = async (pcm, sendToServer) => {
  const viaServer = async () => {
    const text = (await sendToServer())?.text || ''
    if (text.trim() && (isSilenceFiller(text) || isRepetitive(text))) {
      console.log(`[TRANSCRIPTION] Dropped "${text.trim().slice(0, 60)}" from the server (silence filler or loop)`)
      return { text: '', engine: 'server' }
    }
    return { text, engine: 'server' }
  }
  if (state.mode !== 'device' || !worker) return viaServer()

  // Measured before the samples are handed over to the worker
  const seconds = pcm.length / 16000
  const speech = speechSeconds(pcm)
  if (speech < MIN_SPEECH_SECONDS) {
    console.log(`[TRANSCRIPTION] Silent window (${speech.toFixed(1)} s of sound), nothing to transcribe`)
    return { text: '', engine: 'device' }
  }
  try {
    const { text, ms } = await runOnDevice(pcm)
    const words = wordCount(text)
    const rate = seconds > 0 ? words / seconds : 0
    const speechRate = words / speech
    if (rate > MAX_WORDS_PER_SECOND || isRepetitive(text)) {
      console.warn(`[TRANSCRIPTION] Repeated or too many words on this device (${words} words); asking the server`)
      return viaServer()
    }
    const usual = recentRates.length >= 3 ? median(recentRates) : null
    if (words < MIN_WORDS || (usual && speechRate < RATE_DROP * usual)) {
      console.warn(`[TRANSCRIPTION] Only "${text.trim()}" on this device for a window with ${speech.toFixed(1)} s of sound; asking the server`)
      return viaServer()
    }
    recentRates = [...recentRates, speechRate].slice(-RATE_HISTORY)
    console.log(`[TRANSCRIPTION] On device in ${ms} ms (${speech.toFixed(1)} s of sound, ${speechRate.toFixed(2)} words/s${usual ? `, usual ${usual.toFixed(2)}` : ''})`)
    return { text, engine: 'device' }
  } catch (error) {
    if (state.mode === 'device') {
      failures++
      console.warn(`[TRANSCRIPTION] On-device window failed (${error.message}), ${failures}/${MAX_FAILURES}; asking the server`)
      if (failures >= MAX_FAILURES) switchToServer('too-many-failures')
    }
    return viaServer()
  }
}
