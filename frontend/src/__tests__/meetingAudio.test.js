import { startMeetingCapture, MeetingCaptureError } from '../lib/meetingAudio'

// Minimal fakes for the browser media + Web Audio APIs (jsdom has neither).
const makeTrack = (kind) => {
  const listeners = {}
  return {
    kind,
    enabled: true,
    stopped: false,
    stop: jest.fn(function () { this.stopped = true }),
    addEventListener: (ev, fn) => { listeners[ev] = fn },
    fire: (ev) => listeners[ev]?.()
  }
}
const makeStream = (tracks) => ({
  getTracks: () => tracks,
  getAudioTracks: () => tracks.filter(t => t.kind === 'audio'),
  getVideoTracks: () => tracks.filter(t => t.kind === 'video')
})

let ctx, destTrack, sources
class FakeAudioContext {
  constructor() {
    ctx = this
    this.state = 'running'
    this.close = jest.fn(() => Promise.resolve())
    this.resume = jest.fn(() => Promise.resolve())
    destTrack = makeTrack('audio')
    this.dest = { stream: makeStream([destTrack]) }
  }
  createMediaStreamDestination() { return this.dest }
  createMediaStreamSource(stream) {
    const src = { stream, connect: jest.fn() }
    sources.push(src)
    return src
  }
  createGain() {
    this.gain = { gain: { value: 1 }, connect: jest.fn() }
    return this.gain
  }
}

let tabAudio, tabVideo, micTrack
beforeEach(() => {
  sources = []
  tabAudio = makeTrack('audio')
  tabVideo = makeTrack('video')
  micTrack = makeTrack('audio')
  window.AudioContext = FakeAudioContext
  global.MediaStream = function (tracks) { return makeStream(tracks) }
  navigator.mediaDevices = {
    getDisplayMedia: jest.fn(() => Promise.resolve(makeStream([tabVideo, tabAudio]))),
    getUserMedia: jest.fn(() => Promise.resolve(makeStream([micTrack])))
  }
})

describe('startMeetingCapture', () => {
  it('captures only the tab audio, drops the video, and records the mixed destination stream', async () => {
    const cap = await startMeetingCapture()
    expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: true, selfBrowserSurface: 'exclude' }))
    expect(tabVideo.stop).toHaveBeenCalled()
    expect(tabAudio.stop).not.toHaveBeenCalled()
    expect(cap.stream).toBe(ctx.dest.stream)
    expect(sources).toHaveLength(1)
    expect(sources[0].connect).toHaveBeenCalledWith(ctx.dest)
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled() // mic is off by default
    expect(cap.isMicOn()).toBe(false)
  })

  it('throws no-audio and releases the share when "share tab audio" was not ticked', async () => {
    navigator.mediaDevices.getDisplayMedia.mockResolvedValueOnce(makeStream([tabVideo]))
    await expect(startMeetingCapture()).rejects.toMatchObject({ code: 'no-audio' })
    expect(tabVideo.stop).toHaveBeenCalled()
  })

  it('throws cancelled when the share picker is dismissed', async () => {
    navigator.mediaDevices.getDisplayMedia.mockRejectedValueOnce(new Error('NotAllowedError'))
    await expect(startMeetingCapture()).rejects.toMatchObject({ code: 'cancelled' })
  })

  it('throws unsupported without getDisplayMedia (e.g. phones)', async () => {
    navigator.mediaDevices = { getUserMedia: jest.fn() }
    const err = await startMeetingCapture().catch(e => e)
    expect(err).toBeInstanceOf(MeetingCaptureError)
    expect(err.code).toBe('unsupported')
  })

  it('adds the mic on first enable, then mutes/unmutes it without asking again', async () => {
    const cap = await startMeetingCapture()
    expect(await cap.setMicEnabled(true)).toBe(true)
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1)
    expect(navigator.mediaDevices.getUserMedia.mock.calls[0][0].audio).toMatchObject({ echoCancellation: true })
    expect(ctx.gain.connect).toHaveBeenCalledWith(ctx.dest)
    expect(ctx.gain.gain.value).toBe(1)

    expect(await cap.setMicEnabled(false)).toBe(false)
    expect(ctx.gain.gain.value).toBe(0)
    expect(micTrack.enabled).toBe(false)

    expect(await cap.setMicEnabled(true)).toBe(true)
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1)
    expect(micTrack.enabled).toBe(true)
    expect(cap.stream).toBe(ctx.dest.stream) // the recorded stream never changes
  })

  it('propagates a denied mic and stays off', async () => {
    const cap = await startMeetingCapture()
    navigator.mediaDevices.getUserMedia.mockRejectedValueOnce(new Error('NotAllowedError'))
    await expect(cap.setMicEnabled(true)).rejects.toThrow()
    expect(cap.isMicOn()).toBe(false)
  })

  it('stop() releases the tab, the mic and the audio context once', async () => {
    const cap = await startMeetingCapture()
    await cap.setMicEnabled(true)
    cap.stop()
    cap.stop()
    expect(tabAudio.stop).toHaveBeenCalledTimes(1)
    expect(micTrack.stop).toHaveBeenCalledTimes(1)
    expect(destTrack.stop).toHaveBeenCalledTimes(1)
    expect(ctx.close).toHaveBeenCalledTimes(1)
    expect(cap.isStopped()).toBe(true)
    expect(await cap.setMicEnabled(true)).toBe(false)
  })

  it('the browser "Stop sharing" bar ends the capture and calls onEnded', async () => {
    const onEnded = jest.fn()
    const cap = await startMeetingCapture({ onEnded })
    tabAudio.fire('ended')
    expect(onEnded).toHaveBeenCalledTimes(1)
    expect(cap.isStopped()).toBe(true)
    expect(ctx.close).toHaveBeenCalled()
  })

  it('a programmatic stop() does not call onEnded', async () => {
    const onEnded = jest.fn()
    const cap = await startMeetingCapture({ onEnded })
    cap.stop()
    tabAudio.fire('ended')
    expect(onEnded).not.toHaveBeenCalled()
  })
})
