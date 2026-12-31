// Browser transcription with the server as fallback: which engine each 10 s window goes to.
jest.mock('../config.js', () => ({ API_URL: '/spandan/api', BASE_PATH: '/spandan', SOCKET_URL: '' }))

let mockWorker
jest.mock('../lib/whisperWorkerFactory', () => ({
  createWhisperWorker: jest.fn(() => mockWorker)
}))

import { createWhisperWorker } from '../lib/whisperWorkerFactory'
import {
  startBrowserTranscriber, stopBrowserTranscriber, transcribeWindow, getEngineState, subscribeEngine,
  MAX_FAILURES, WINDOW_TIMEOUT_MS, SPEED_LIMIT_MS, FORCE_SERVER_KEY, speechSeconds, isRepetitive, keepModelCached, isSilenceFiller
} from '../services/browserTranscriber'
import { engineLabel } from '../components/TranscriptionEngineNote'

// A worker whose replies the test controls. reply = (msg) => data | undefined (no reply).
const makeWorker = (reply = () => undefined) => {
  const w = {
    posted: [],
    terminated: false,
    onmessage: null,
    postMessage: jest.fn((msg, transfer) => {
      w.posted.push({ msg, transfer })
      const data = reply(msg)
      if (data) Promise.resolve().then(() => w.onmessage?.({ data }))
    }),
    terminate: jest.fn(() => { w.terminated = true }),
    emit: (data) => w.onmessage?.({ data })
  }
  return w
}

// 10 s windows: speech-like tone, digital silence, room noise, and a short burst of speech in quiet
const loud = () => Float32Array.from({ length: 160000 }, (_, i) => 0.2 * Math.sin(i / 5))
const quiet = () => new Float32Array(160000)
const roomNoise = () => Float32Array.from({ length: 160000 }, () => (Math.random() - 0.5) * 0.008)
const burst = (speechSecs) => Float32Array.from({ length: 160000 }, (_, i) =>
  i < speechSecs * 16000 ? 0.05 * Math.sin(i / 5) : (Math.random() - 0.5) * 0.002)
const server = (text = 'server words here for this window') => jest.fn(async () => ({ text }))
const words = (n) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

// Puts the engine in device mode with a worker that answers each window with `text`.
const readyDevice = (answer = () => ({ text: ' ' + words(12), ms: 400 })) => {
  mockWorker = makeWorker((msg) => (msg.type === 'transcribe' ? { type: 'result', id: msg.id, ...answer(msg) } : undefined))
  startBrowserTranscriber()
  mockWorker.emit({ type: 'ready', warmupMs: 600 })
}

describe('browserTranscriber', () => {
  let logs
  beforeEach(() => {
    logs = ['log', 'warn'].map((m) => jest.spyOn(console, m).mockImplementation(() => {}))
    navigator.gpu = {}
    global.Worker = function Worker() {}
    localStorage.clear()
    createWhisperWorker.mockClear()
  })
  afterEach(() => {
    stopBrowserTranscriber()
    jest.useRealTimers()
    logs.forEach((s) => s.mockRestore())
    delete navigator.gpu
  })

  it('uses the server while the model is loading, then the device once ready', async () => {
    mockWorker = makeWorker((msg) => (msg.type === 'transcribe' ? { type: 'result', id: msg.id, text: words(8), ms: 300 } : undefined))
    startBrowserTranscriber()
    expect(getEngineState().mode).toBe('loading')
    expect(mockWorker.posted[0].msg).toMatchObject({
      type: 'load', runtimeUrl: '/spandan/models/transformers-4.3.2/', modelBaseUrl: '/spandan/models/', modelId: 'whisper-base-27a07b4'
    })

    const send = server()
    expect(await transcribeWindow(loud(), send)).toEqual({ text: 'server words here for this window', engine: 'server' })
    expect(send).toHaveBeenCalledTimes(1)

    mockWorker.emit({ type: 'progress', loaded: 50, total: 200 })
    expect(getEngineState().progress).toBe(0.25)
    mockWorker.emit({ type: 'ready', warmupMs: 500 })
    expect(getEngineState().mode).toBe('device')

    const send2 = server()
    expect(await transcribeWindow(loud(), send2)).toEqual({ text: words(8), engine: 'device' })
    expect(send2).not.toHaveBeenCalled()
  })

  it('hands the samples to the worker by transfer', async () => {
    readyDevice()
    const pcm = loud()
    await transcribeWindow(pcm, server())
    const sent = mockWorker.posted.find((p) => p.msg.type === 'transcribe')
    expect(sent.transfer).toEqual([sent.msg.pcm.buffer])
  })

  it('starts only once', () => {
    mockWorker = makeWorker()
    startBrowserTranscriber()
    startBrowserTranscriber()
    expect(createWhisperWorker).toHaveBeenCalledTimes(1)
  })

  it('goes straight to the server without WebGPU, and downloads nothing', async () => {
    delete navigator.gpu
    startBrowserTranscriber()
    expect(getEngineState()).toMatchObject({ mode: 'server', reason: 'no-webgpu' })
    expect(createWhisperWorker).not.toHaveBeenCalled()
    expect((await transcribeWindow(loud(), server())).engine).toBe('server')
  })

  it.each([[{ saveData: true }], [{ type: 'cellular' }]])('stays on the server on mobile data / Data Saver (%o), downloading nothing', (connection) => {
    Object.defineProperty(navigator, 'connection', { value: connection, configurable: true })
    try {
      startBrowserTranscriber()
      expect(getEngineState()).toMatchObject({ mode: 'server', reason: 'mobile-data' })
      expect(createWhisperWorker).not.toHaveBeenCalled()
    } finally {
      delete navigator.connection
    }
  })

  it('loads on Wi-Fi', () => {
    Object.defineProperty(navigator, 'connection', { value: { type: 'wifi', saveData: false }, configurable: true })
    try {
      mockWorker = makeWorker()
      startBrowserTranscriber()
      expect(getEngineState().mode).toBe('loading')
    } finally {
      delete navigator.connection
    }
  })

  it('honours the hidden support flag that forces the server', () => {
    localStorage.setItem(FORCE_SERVER_KEY, 'server')
    startBrowserTranscriber()
    expect(getEngineState()).toMatchObject({ mode: 'server', reason: 'forced' })
    expect(createWhisperWorker).not.toHaveBeenCalled()
  })

  it.each([
    [{ type: 'unsupported', reason: 'no-f16' }, 'no-f16'],
    [{ type: 'load-error', message: '404 model' }, 'load-failed'],
    [{ type: 'ready', warmupMs: SPEED_LIMIT_MS + 1 }, 'slow-device']
  ])('switches to the server and frees the worker on %o', (msg, reason) => {
    mockWorker = makeWorker()
    startBrowserTranscriber()
    mockWorker.emit(msg)
    expect(getEngineState()).toMatchObject({ mode: 'server', reason })
    expect(mockWorker.terminated).toBe(true)
  })

  it('a worker crash falls back to the server', () => {
    mockWorker = makeWorker()
    startBrowserTranscriber()
    mockWorker.onerror({ preventDefault: () => {} })
    expect(getEngineState()).toMatchObject({ mode: 'server', reason: 'worker-failed' })
  })

  it('sends a window that errors on the device to the server', async () => {
    readyDevice()
    mockWorker.postMessage.mockImplementationOnce((msg) => {
      Promise.resolve().then(() => mockWorker.emit({ type: 'error', id: msg.id, message: 'GPU lost' }))
    })
    const send = server('from server')
    expect(await transcribeWindow(loud(), send)).toEqual({ text: 'from server', engine: 'server' })
    expect(getEngineState().mode).toBe('device') // one failure is not enough to give up
  })

  it('sends a window that takes longer than 8 s to the server and ignores the late answer', async () => {
    jest.useFakeTimers()
    readyDevice()
    mockWorker.postMessage.mockImplementationOnce(() => {}) // never answers in time
    const send = server('from server')
    const result = transcribeWindow(loud(), send)
    jest.advanceTimersByTime(WINDOW_TIMEOUT_MS)
    expect(await result).toEqual({ text: 'from server', engine: 'server' })
    mockWorker.emit({ type: 'result', id: 1, text: 'late', ms: 9000 }) // no throw, no effect
  })

  it(`stays on the server for the rest of the visit after ${MAX_FAILURES} failed windows`, async () => {
    readyDevice()
    const worker = mockWorker
    worker.postMessage.mockImplementation((msg) => {
      Promise.resolve().then(() => worker.emit({ type: 'error', id: msg.id, message: 'bad' }))
    })
    for (let i = 0; i < MAX_FAILURES; i++) await transcribeWindow(loud(), server())
    expect(getEngineState()).toMatchObject({ mode: 'server', reason: 'too-many-failures' })
    expect(worker.terminated).toBe(true)
    worker.postMessage.mockClear()
    const send = server()
    expect((await transcribeWindow(loud(), send)).engine).toBe('server')
    expect(worker.postMessage).not.toHaveBeenCalled()
  })

  it('asks the server when the device returns under 5 words for a window with sound', async () => {
    readyDevice(() => ({ text: ' you', ms: 200 }))
    const send = server('the full sentence the server heard')
    expect(await transcribeWindow(loud(), send)).toEqual({ text: 'the full sentence the server heard', engine: 'server' })
    expect(getEngineState().mode).toBe('device') // not counted as a failure
  })

  it('asks the server when a window gives far fewer words per second than the recent ones', async () => {
    const counts = [30, 31, 29, 8, 30]
    let i = 0
    readyDevice(() => ({ text: words(counts[i++]), ms: 300 }))
    const tenSeconds = () => Float32Array.from({ length: 160000 }, (_, k) => 0.2 * Math.sin(k / 5))
    const engines = []
    for (let k = 0; k < counts.length; k++) {
      engines.push((await transcribeWindow(tenSeconds(), server(words(25)))).engine)
    }
    expect(engines).toEqual(['device', 'device', 'device', 'server', 'device'])
    expect(getEngineState().mode).toBe('device') // not counted as a failure
  })

  it('judges a short final window by words per second, not by its word count', async () => {
    const counts = [30, 31, 29, 9]
    let i = 0
    readyDevice(() => ({ text: words(counts[i++]), ms: 300 }))
    const audio = (secs) => Float32Array.from({ length: 16000 * secs }, (_, k) => 0.2 * Math.sin(k / 5))
    const engines = []
    for (const secs of [10, 10, 10, 3]) engines.push((await transcribeWindow(audio(secs), server())).engine)
    expect(engines).toEqual(['device', 'device', 'device', 'device'])
  })

  it('does not run a silent window: gives nothing, like the server (no "Thank you.")', async () => {
    readyDevice(() => ({ text: ' Thank you.', ms: 200 }))
    for (const pcm of [quiet(), roomNoise()]) {
      const send = server()
      expect(await transcribeWindow(pcm, send)).toEqual({ text: '', engine: 'device' })
      expect(send).not.toHaveBeenCalled()
    }
    expect(mockWorker.posted.filter((p) => p.msg.type === 'transcribe')).toHaveLength(0)
  })

  it('treats a few seconds of speech in a quiet window as speech: a 2-word answer goes to the server', async () => {
    readyDevice(() => ({ text: ' Thank you.', ms: 200 }))
    const send = server('Good evening everyone and welcome back')
    expect(await transcribeWindow(burst(4), send)).toEqual({ text: 'Good evening everyone and welcome back', engine: 'server' })
  })

  it('asks the server when the device loops on a phrase', async () => {
    readyDevice(() => ({ text: " So, I'm going to say," + " I'm going to say,".repeat(15), ms: 2000 }))
    const send = server('from server')
    expect(await transcribeWindow(loud(), send)).toEqual({ text: 'from server', engine: 'server' })
    expect(getEngineState().mode).toBe('device') // not counted as a failure
  })

  it('asks the server when a window has more words than anyone can say in it', async () => {
    readyDevice(() => ({ text: words(90), ms: 900 }))
    const send = server('from server')
    expect((await transcribeWindow(loud(), send)).engine).toBe('server')
  })

  it('gives each window its own answer when two are in flight', async () => {
    // Ordering is the console queue's job (sequence numbers); each call must resolve with its own text.
    readyDevice((msg) => ({ text: `${words(6)} #${msg.id}`, ms: 100 }))
    const [a, b] = await Promise.all([transcribeWindow(loud(), server()), transcribeWindow(loud(), server())])
    const [idA, idB] = mockWorker.posted.filter((p) => p.msg.type === 'transcribe').map((p) => p.msg.id)
    expect(a.text.endsWith(`#${idA}`)).toBe(true)
    expect(b.text.endsWith(`#${idB}`)).toBe(true)
    expect(idA).not.toBe(idB)
  })

  it('closing the console stops the worker, and a window in flight goes to the server', async () => {
    readyDevice()
    mockWorker.postMessage.mockImplementationOnce(() => {})
    const send = server('from server')
    const result = transcribeWindow(loud(), send)
    const worker = mockWorker
    stopBrowserTranscriber()
    expect(await result).toEqual({ text: 'from server', engine: 'server' })
    expect(worker.terminated).toBe(true)
    expect(getEngineState().mode).toBe('off')
  })

  it('notifies subscribers of every change', () => {
    const seen = []
    const unsub = subscribeEngine((s) => seen.push(s.mode))
    mockWorker = makeWorker()
    startBrowserTranscriber()
    mockWorker.emit({ type: 'ready', warmupMs: 100 })
    unsub()
    expect(seen).toEqual(['loading', 'device'])
  })

  it('drops a server answer that is only a silence filler or a loop, on any engine path', async () => {
    readyDevice(() => ({ text: ' Thank you.', ms: 200 }))
    for (const junk of ['Thank you.', ' Thank you very much. ', 'You', "It's going to be a little bit of a bit of a little bit of a little bit."]) {
      expect(await transcribeWindow(burst(4), server(junk))).toEqual({ text: '', engine: 'server' })
    }
    // a real sentence from the server is kept
    expect(await transcribeWindow(burst(4), server('Good evening everyone and welcome back'))).toEqual({ text: 'Good evening everyone and welcome back', engine: 'server' })
  })

  it('applies the same filter when the console is on the server (no device)', async () => {
    delete navigator.gpu
    startBrowserTranscriber()
    expect(await transcribeWindow(loud(), server('Thank you.'))).toEqual({ text: '', engine: 'server' })
    expect((await transcribeWindow(loud(), server('Thank you all for joining, let us begin.'))).text).toBe('Thank you all for joining, let us begin.')
  })

  it('knows the silence fillers', () => {
    expect(isSilenceFiller('Thank you.')).toBe(true)
    expect(isSilenceFiller(' thank you very much!')).toBe(true)
    expect(isSilenceFiller('Thank you, that is a good question.')).toBe(false)
    expect(isSilenceFiller('')).toBe(false)
  })

  it('measures seconds of sound', () => {
    expect(speechSeconds(quiet())).toBe(0)
    expect(speechSeconds(roomNoise())).toBeLessThan(0.5)
    expect(speechSeconds(loud())).toBeGreaterThan(9.5)
    const b = speechSeconds(burst(4))
    expect(b).toBeGreaterThan(3.5)
    expect(b).toBeLessThan(4.5)
  })

  it('spots a loop but not ordinary speech', () => {
    expect(isRepetitive("I'm going to say, ".repeat(20))).toBe(true)
    expect(isRepetitive('Two phase locking says that a transaction first acquires all the locks it needs and only then starts releasing them')).toBe(false)
    expect(isRepetitive('I am not going to be a scientist.')).toBe(false) // too short to judge
    expect(isRepetitive("It's going to be a little bit of a bit of a little bit of a little bit.")).toBe(true)
    expect(isRepetitive('I am not going to be a scientist. I am not going to be a scientist. I am not going to be a scientist.')).toBe(true)
    // ordinary windows from today's tests are not loops
    expect(isRepetitive('Okay, today we are going to talk about machine learning which is a branch of artificial intelligence that deals with creating systems that can take decisions')).toBe(false)
    expect(isRepetitive('When many transactions run at the same time, each one should behave as if it were running alone. Without isolation we can see problems such as dirty reads')).toBe(false)
  })
})

describe('keepModelCached', () => {
  afterEach(() => { delete navigator.userAgentData; delete navigator.storage })
  const setup = (brands, persisted) => {
    Object.defineProperty(navigator, 'userAgentData', { value: { brands }, configurable: true })
    const storage = { persisted: jest.fn(async () => persisted), persist: jest.fn(async () => true) }
    Object.defineProperty(navigator, 'storage', { value: storage, configurable: true })
    return storage
  }
  it('asks Chrome / Edge to keep the cache', async () => {
    const storage = setup([{ brand: 'Chromium' }, { brand: 'Google Chrome' }], false)
    await keepModelCached()
    expect(storage.persist).toHaveBeenCalledTimes(1)
  })
  it('does not ask again when already kept', async () => {
    const storage = setup([{ brand: 'Chromium' }], true)
    await keepModelCached()
    expect(storage.persist).not.toHaveBeenCalled()
  })
  it('never asks in other browsers (they may show a prompt)', async () => {
    const storage = setup(undefined, false)
    delete navigator.userAgentData
    await keepModelCached()
    expect(storage.persist).not.toHaveBeenCalled()
  })
})

describe('engine label', () => {
  it.each([
    [{ mode: 'device' }, 'Transcribing on this device'],
    [{ mode: 'server' }, 'Transcribing on server'],
    [{ mode: 'loading', progress: null }, 'Transcribing on server · preparing this device'],
    [{ mode: 'loading', progress: 0.426 }, 'Transcribing on server · preparing this device 42%'],
    [{ mode: 'off' }, null]
  ])('%o -> %s', (state, label) => {
    expect(engineLabel(state)).toBe(label)
  })
})
