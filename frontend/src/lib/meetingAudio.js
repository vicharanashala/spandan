// Meeting mode audio: a moderator runs the room beside a meeting (Webex, Meet, Zoom web) that is open
// in ANOTHER browser tab. We capture that tab's audio once and hand the existing 10 s transcription
// loop ONE MediaStream. The moderator's own voice is not in the tab's audio (the browser never plays
// your own mic back), so it is mixed in only when the moderator turns "Include my mic" on.
//
// Tab audio and mic both feed a Web Audio destination, so toggling the mic never changes the stream
// the MediaRecorder is recording (no recorder restart, no second share prompt).

export class MeetingCaptureError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MeetingCaptureError'
    this.code = code // 'unsupported' | 'cancelled' | 'no-audio'
  }
}

export async function startMeetingCapture({ onEnded } = {}) {
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined
  const AudioCtx = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : undefined
  if (!md?.getDisplayMedia || !AudioCtx) {
    throw new MeetingCaptureError('unsupported', 'Meeting mode needs Chrome or Edge on a computer')
  }

  let display
  try {
    // selfBrowserSurface 'exclude' hides THIS (Spandan) tab from the picker: the meeting is elsewhere.
    display = await md.getDisplayMedia({ video: true, audio: true, selfBrowserSurface: 'exclude' })
  } catch (err) {
    throw new MeetingCaptureError('cancelled', 'Tab share cancelled')
  }

  const tabTracks = display.getAudioTracks()
  if (!tabTracks.length) {
    display.getTracks().forEach(t => t.stop())
    throw new MeetingCaptureError('no-audio', 'No tab audio - share the meeting tab again and keep "Also share tab audio" on')
  }
  display.getVideoTracks().forEach(t => t.stop()) // only the audio is needed

  const ctx = new AudioCtx()
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
  const destination = ctx.createMediaStreamDestination()
  ctx.createMediaStreamSource(new MediaStream(tabTracks)).connect(destination)

  let micStream = null
  let micGain = null
  let micOn = false
  let stopped = false

  const stop = () => {
    if (stopped) return
    stopped = true
    tabTracks.forEach(t => t.stop())
    micStream?.getTracks().forEach(t => t.stop())
    destination.stream.getTracks().forEach(t => t.stop())
    ctx.close?.().catch?.(() => {})
  }

  // The moderator clicked the browser's own "Stop sharing" bar (or closed the meeting tab).
  tabTracks[0].addEventListener('ended', () => {
    if (stopped) return
    stop()
    onEnded?.()
  })

  // Turn the moderator's mic into / out of the mix. The mic is requested the first time it is turned
  // on; after that the toggle only mutes it. Resolves to the new state; throws if mic access is denied.
  const setMicEnabled = async (on) => {
    if (stopped) return false
    if (on && !micStream) {
      const stream = await md.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
      if (stopped) { stream.getTracks().forEach(t => t.stop()); return false }
      micStream = stream
      micGain = ctx.createGain()
      ctx.createMediaStreamSource(micStream).connect(micGain)
      micGain.connect(destination)
    }
    micOn = !!on
    if (micGain) micGain.gain.value = micOn ? 1 : 0
    micStream?.getAudioTracks().forEach(t => { t.enabled = micOn })
    return micOn
  }

  return {
    stream: destination.stream,
    setMicEnabled,
    stop,
    isMicOn: () => micOn,
    isStopped: () => stopped
  }
}
