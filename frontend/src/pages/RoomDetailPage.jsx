import React, { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import useSocketStore from '../stores/socketStore'
import useRoomStore from '../stores/roomStore'
import Sidebar from '../components/Sidebar'
import { PageHeader } from '../components/AppUI'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import CreateQuestionOverlay from '../components/CreateQuestionOverlay'
import TextToQuestionsPopup from '../components/TextToQuestionsPopup'
import MultiAgentQuestionPopup from '../components/MultiAgentQuestionPopup'
import RoomSettingsModal from '../components/RoomSettingsModal'
import { TAB_ID, changedSettings } from '../lib/tabId.js'
import { submitBankBatch, getQuestionBank, rejectBankQuestion, retryBankBatch } from '../services/questionBankService'
import QuestionBankPopup from '../components/QuestionBankPopup'
import { settingsSummary, settingsDetails } from '../lib/settingsSummary'
import EndRoomDialog from '../components/EndRoomDialog'
import CohostDialog from '../components/CohostDialog'
import { getCohostInvite } from '../services/cohostService'
import SoundToggle from '../components/SoundToggle'
import Leaderboard from '../components/Leaderboard'
import ErrorBoundary from '../components/ErrorBoundary'
import YouTubeVideo, { extractYouTubeId } from '../components/YouTubeVideo'
import useIsMobile from '../hooks/useIsMobile'
import { saveTranscript, getTranscripts } from '../services/transcriptService'
import { lastSegmentInData, segmentToStart } from '../lib/segments'
import { installUnlockOnInteraction, setSoundEnabled } from '../lib/sounds'
import useGeneratedBatchCues from '../hooks/useGeneratedBatchCues'
import { transcribeAudioWithRetry, getTranscriptionStatus, decodeToPcm16k, pcmToWavBlob } from '../services/serverTranscriptionService'
import { startBrowserTranscriber, stopBrowserTranscriber, transcribeWindow } from '../services/browserTranscriber'
import TranscriptionEngineNote from '../components/TranscriptionEngineNote'
import { requestQuestionGeneration, fetchAllRoomQuestions, logQuestionReviews } from '../services/questionService'
import { requestMultiAgentGeneration } from '../services/multiAgentService'
import { startMeetingCapture } from '../lib/meetingAudio'
import { showAlert, showConfirm } from '../lib/appDialog'
import useHostSync from '../hooks/useHostSync'
import { newReviewBatchId } from '../lib/reviewBatchId'
import { API_URL } from '../config.js'
import { ArrowLeft, Check, Clapperboard, Library, Copy, FileText, Headphones, Hourglass, LoaderCircle, Mic as MicIcon, MicOff, MonitorSpeaker, Pause, PenLine, Play, Power, RefreshCw, Settings, Square, Timer, Trophy, UserPlus, Users, X } from 'lucide-react'
import { Ico } from '../components/icons'

// Console action-row styles. Every item keeps its size (flexShrink 0): when space runs out the labels step down
// instead (see fitConsoleBar), so nothing is squeezed and the row never wraps on a laptop.
const consoleBtn = ({ bg, color = 'white', border = 'none', square = false, weight = 500 }) => ({
  height: 38, minWidth: 38, padding: square ? 0 : '0 14px', flexShrink: 0, boxSizing: 'border-box',
  background: bg, color, border, borderRadius: 10, fontSize: 14, fontWeight: weight, cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap'
})
const CHIP_TONES = {
  red: { background: 'rgba(239, 68, 68, 0.1)', border: '1px solid rgba(239, 68, 68, 0.35)', color: '#dc2626' },
  green: { background: 'rgba(16, 185, 129, 0.12)', border: '1px solid rgba(16, 185, 129, 0.45)', color: '#059669' }
}
const consoleChip = (tone) => ({
  ...CHIP_TONES[tone], height: 38, padding: '0 12px', flexShrink: 0, boxSizing: 'border-box', borderRadius: 10,
  display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 600, whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums'
})
const consoleDivider = { width: 1, height: 26, background: 'var(--border-color)', flexShrink: 0 }
const consoleBadge = { background: 'rgba(255,255,255,0.22)', borderRadius: 20, fontSize: 12, fontWeight: 700, padding: '1px 8px' }
// Room code / joined chips under the room name in the blue header.
const headerChip = {
  display: 'inline-flex', alignItems: 'center', gap: 10, padding: '4px 6px 4px 12px', borderRadius: 10,
  background: 'rgba(255,255,255,0.14)', border: '1px solid rgba(255,255,255,0.24)', color: 'white'
}

function RoomDetailPage() {
  const { roomId } = useParams()
  const navigate = useNavigate()
  const { user, token } = useAuthStore()
  const { socket, isConnected, joinRoom, leaveRoom } = useSocketStore()
  const { getRoom, updateRoom, setAuthToken } = useRoomStore()
  const isMobile = useIsMobile()
  const isCompact = useIsMobile(1024) // phones and tablets: the console action row shows icons only
  // Console action row: pick the longest labels that fit on one row (full -> short -> icons), so timers appearing
  // never push End Room onto a second line. Re-fits on resize and whenever the row's contents change.
  const consoleBarRef = useRef(null)
  const fitConsoleBar = useCallback(() => {
    const el = consoleBarRef.current
    if (!el) return
    if (el.dataset.compact === 'true') { el.dataset.tier = 'icon'; return } // phones / tablets: always icons only
    for (const tier of ['full', 'short', 'icon']) {
      el.dataset.tier = tier
      if (el.scrollWidth <= el.clientWidth + 1) break
    }
  }, [])
  useEffect(() => {
    const el = consoleBarRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => fitConsoleBar())
    ro.observe(el)
    return () => ro.disconnect()
  })

  const [room, setRoom] = useState(null)
  const roomCodeRef = useRef(null) // the cleanup below runs with the first render's state; read the code from here
  roomCodeRef.current = room?.code || null
  const [isLoading, setIsLoading] = useState(true)
  const [isRoomJoined, setIsRoomJoined] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const settingsRef = useRef(null)
  const transcriptRef = useRef(null)

  // Real-time transcription state
  const [isRecording, setIsRecording] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [modelStatus, setModelStatus] = useState('Ready')

  // MediaRecorder refs for server-side Whisper transcription
  const mediaRecorderRef = useRef(null)
  const audioChunksRef = useRef([])
  const streamRef = useRef(null)
  // Meeting mode: the tab-audio (+ optional mic) capture from lib/meetingAudio, kept for the session
  const meetingCaptureRef = useRef(null)
  const transcriptionIntervalRef = useRef(null)
  const finalTranscriptRef = useRef('')
  const accumulatedTranscriptRef = useRef('')
  // Aborts any in-flight generation poll (Phase 2D) when the page unmounts.
  const genAbortRef = useRef(null)
  const segmentTranscriptRef = useRef('')
  const recordingActiveRef = useRef(false)
  const selectedMimeTypeRef = useRef('audio/webm')
  // One promise per recorder window, settled once its chunk's transcription returns. Several can be
  // pending at once, since a chunk is sent while the next window is already recording.
  const pendingWindowsRef = useRef(new Set())

  // Transcription queue for ordered processing
  const transcriptionQueueRef = useRef([])
  const nextSequenceRef = useRef(0)
  const pendingSequenceRef = useRef(0)
  const isProcessingQueueRef = useRef(false)

  // Segment tracking
  const [currentSegment, setCurrentSegment] = useState(0)
  // Highest segment this room already has data for (seeded from the server on load, raised on every
  // segment save), so a reload continues the numbering instead of starting again at 1.
  const lastSegmentRef = useRef(0)
  const markSegmentUsed = (n) => { if (n > lastSegmentRef.current) lastSegmentRef.current = n }
  const [segmentTranscript, setSegmentTranscript] = useState('')
  const [segmentTimeLeft, setSegmentTimeLeft] = useState(0)
  const segmentTimerRef = useRef(null)

  // Question timer for teacher visibility
  const [activeQuestion, setActiveQuestion] = useState(null)
  const [questionTimeLeft, setQuestionTimeLeft] = useState(0)
  const questionTimerRef = useRef(null)


  // Question generation
  const [isGeneratingQuestions, setIsGeneratingQuestions] = useState(false)
  const [pendingQuestions, setPendingQuestions] = useState([])
  const [showQuestionPopup, setShowQuestionPopup] = useState(false)
  const [isPopupOpen, setIsPopupOpen] = useState(false)
  const [showCreateQuestion, setShowCreateQuestion] = useState(false)
  const [showTextToQuestions, setShowTextToQuestions] = useState(false)
  const [pastedText, setPastedText] = useState('') // preserved so a failed generation can reopen the popup with the text intact
  const [isGeneratingFromText, setIsGeneratingFromText] = useState(false)
  const [showTextQuestionPopup, setShowTextQuestionPopup] = useState(false)
  const [showGeneratingPopup, setShowGeneratingPopup] = useState(false)
  const [pendingTextQuestions, setPendingTextQuestions] = useState([])
  const [generatedQuestions, setGeneratedQuestions] = useState([])
  // Texts of the room's most recent questions, sent with each generation request so the AI does not
  // repeat a question or concept already asked in this room (generation rule 7).
  const previousQuestionTexts = () =>
    generatedQuestions.slice(0, 30).map(q => q?.question).filter(t => typeof t === 'string' && t.trim())
  // Multi-Agent state
  const [showMultiAgentPopup, setShowMultiAgentPopup] = useState(false)
  const [multiAgentResults, setMultiAgentResults] = useState(null)
  const [evaluatorResults, setEvaluatorResults] = useState([])
  const [providerNotes, setProviderNotes] = useState([]) // why an AI did not do its share
  const [multiAgentTranscriptInfo, setMultiAgentTranscriptInfo] = useState(null)
  const [isMultiAgentGenerating, setIsMultiAgentGenerating] = useState(false)
  // Last multi-agent request ({ text, typeMixOverride }) so Regenerate re-runs the SAME source and
  // type rules — a Paste regenerate must keep its MCQ/TF override, not fall back to the room mix.
  const lastMultiAgentRequestRef = useRef(null)
  // Segment pause/resume state
  const [isSegmentPaused, setIsSegmentPaused] = useState(false)
  // Normal mode, Review flow: the teacher pressed Stop mid-segment. The transcript and the timer are
  // kept and the microphone continues the same segment (Stop = pause, user decision 2026-12-24).
  const [micPaused, setMicPaused] = useState(false)
  const resumeSecondsRef = useRef(null)
  const handoffSeedRef = useRef(null) // co-hosts: after a take-over, the seed text still waiting for the handoff, or null
  const [segmentTimerValue, setSegmentTimerValue] = useState(0) // frozen value when paused
  // Pending review state - when timer hits zero and questions auto-generated
  const [isPendingReview, setIsPendingReview] = useState(false)
  const [generateQEnabled, setGenerateQEnabled] = useState(true) // fail-safe button
  const [roomSettings, setRoomSettings] = useState({
    segmentTime: 10,
    questionsPerSegment: 5,
    difficulty: 'medium',
    questionProvider: 'auto',
    secondQuestionProvider: '',
    questionTypeMix: { MCQ: 50, TF: 30, MSQ: 20 },
    timeToAnswer: 30,
    points: 100,
    multiAgentEnabled: true,
    activeAgents: ['agent_1', 'agent_2', 'agent_3'],
    launchMode: 'manual', // 'auto' = launch Agent 4's recommended question automatically
    classChime: true,
    questionFlow: 'segment'
  })
  // Session Mode "Question Bank": at the end of each segment its text goes to the bank in the background and
  // capture keeps running (no review popup). The timer interval calls the latest tick handler through a ref.
  const isBankFlow = roomSettings.questionFlow === 'bank'
  const bankFlowRef = useRef(false)
  bankFlowRef.current = isBankFlow
  const bankTickRef = useRef(null)
  const [bankTickCount, setBankTickCount] = useState(0) // bumps after each bank segment to re-arm the timer
  const [showBank, setShowBank] = useState(false)
  const [bankSegments, setBankSegments] = useState([])
  const [bankLoading, setBankLoading] = useState(false)
  const bankWaiting = bankSegments.reduce((n, seg) => n + seg.questions.filter(q => q.status === 'new').length, 0)

  // ---- Co-hosts (hooks/useHostSync.js): one host captures at a time; the others follow the driver's
  // transcript and get the same review popups. role comes from GET /rooms/:id ('owner' | 'cohost').
  const isOwner = (room?.role || 'owner') === 'owner'
  const [showCohosts, setShowCohosts] = useState(false)
  const closeCohosts = useCallback(() => setShowCohosts(false), [])
  // Header chip: how many co-hosts, and how many teachers are asking to join (owner only). Refreshed on load,
  // when a request / join notification for this room arrives, and whenever the dialog reloads its list.
  const [cohostCounts, setCohostCounts] = useState({ coHosts: 0, requests: 0 })
  const refreshCohostCounts = useCallback(() => {
    if (!room?._id || (room?.role || 'owner') !== 'owner') return
    getCohostInvite(room._id).then((d) => setCohostCounts({ coHosts: (d.coHosts || []).length, requests: (d.requests || []).length })).catch(() => {})
  }, [room?._id, room?.role])
  useEffect(() => { refreshCohostCounts() }, [refreshCohostCounts])
  useEffect(() => {
    if (!socket || typeof socket.on !== 'function' || !room?._id) return
    const onNew = (n) => { if (String(n?.data?.roomId) === String(room._id) && /^cohost:/.test(n?.type || '')) refreshCohostCounts() }
    socket.on('notification:new', onNew)
    return () => socket.off('notification:new', onNew)
  }, [socket, room?._id, refreshCohostCounts])
  const [reviewBatchId, setReviewBatchId] = useState(null)   // shared id of the open segment review popup
  const [textBatchId, setTextBatchId] = useState(null)       // ... of the open Paste & Generate review popup
  const [popupFromHost, setPopupFromHost] = useState(false)  // that popup was opened by another host's batch
  const [textPopupFromHost, setTextPopupFromHost] = useState(false)
  const [remoteDecisions, setRemoteDecisions] = useState({}) // batchId -> { position: { status, by } }
  const addRemoteDecision = (batchId, position, status, by) =>
    setRemoteDecisions(prev => ({ ...prev, [batchId]: { ...(prev[batchId] || {}), [position]: { status, by } } }))
  const hostSync = useHostSync({
    socket, isConnected, roomCode: room?.code, userId: user?._id, live: !!room && !room.endedAt,
    callbacks: {
      onTaken: (by) => handleCaptureTaken(by),
      onDrafts: (d) => openHostReview(d),
      onLaunched: (d) => { if (String(d.byId) !== String(user?._id)) addRemoteDecision(d.batchId, d.position, 'launched', d.by) },
      onDecision: (d) => addRemoteDecision(d.batchId, d.position, 'rejected', d.by),
      onSettings: (settings) => {
        setRoomSettings(prev => ({ ...prev, ...settings }))
        setRoom(prev => (prev ? { ...prev, settings: { ...prev.settings, ...settings } } : prev))
      },
      onRemoved: () => handleRemovedAsCohost(),
      onHandoff: (d) => applyHandoff(d)
    }
  })
  const othersDriving = hostSync.othersDriving
  // The "<name> is capturing now" line follows the real driver (removed, released or another host took over)
  useEffect(() => {
    setModelStatus((s) => {
      if (!/ is capturing now$|^Capture moved to another console$/.test(s)) return s
      return othersDriving ? `${hostSync.holder?.name || 'Another host'} is capturing now` : 'Ready'
    })
  }, [othersDriving, hostSync.holder?.name]) // eslint-disable-line react-hooks/exhaustive-deps
  const [totalParticipants, setTotalParticipants] = useState(0)
  const [answerCounts, setAnswerCounts] = useState({}) // questionId -> count

  useEffect(() => {
    if (token) {
      setAuthToken(token)
      loadRoom()
      checkServerTranscription()
    }

    return () => {
      if (roomCodeRef.current) {
        leaveRoom(roomCodeRef.current, user?._id) // also leaves the hosts channel, so another room's events stop
      }
      stopRecording()
      meetingCaptureRef.current?.stop() // release the shared meeting tab + mic
      meetingCaptureRef.current = null
      if (segmentTimerRef.current) {
        clearInterval(segmentTimerRef.current)
      }
      genAbortRef.current?.abort() // stop any in-flight generation poll
    }
  }, [roomId])

  useEffect(() => {
    if (room?.code && user?._id) {
      joinRoom(room.code, user._id)
    }
  }, [room?.code, user?._id])

  // Listen for room:joined event
  useEffect(() => {
    if (!socket) return

    const handleRoomJoined = (data) => {
      console.log('Teacher joined room successfully')
      setIsRoomJoined(true)
      if (data?.participants !== undefined) setTotalParticipants(data.participants)
    }

    const handleRoomLeft = (data) => {
      if (data?.participants !== undefined) setTotalParticipants(data.participants)
    }

    socket.on('room:joined', handleRoomJoined)
    socket.on('room:left', handleRoomLeft)

    return () => {
      socket.off('room:joined', handleRoomJoined)
      socket.off('room:left', handleRoomLeft)
    }
  }, [socket])

  // Answer counts arrive live (absolute, server-computed) on the throttled 'counts:updated'
  // event. This is now separate from the ranked leaderboard, which is deferred to a quiet-
  // debounce so its heavy recompute stays out of the answer burst.
  useEffect(() => {
    if (!socket) return
    const handleCounts = (payload) => {
      if (payload?.counts) setAnswerCounts(payload.counts)
    }
    socket.on('counts:updated', handleCounts)
    return () => socket.off('counts:updated', handleCounts)
  }, [socket])

  // Question Bank: load the room's bank, and reload whenever a segment's questions are ready (or failed)
  // and after a socket reconnect (an event may have been missed while disconnected).
  const loadBank = useCallback(async () => {
    if (!room?._id) return
    setBankLoading(true)
    try {
      const data = await getQuestionBank(room._id)
      setBankSegments(data.segments || [])
    } catch (err) {
      console.error('[BANK] Failed to load the question bank:', err)
    } finally {
      setBankLoading(false)
    }
  }, [room?._id])
  useEffect(() => {
    if (!isBankFlow || !room?._id) return
    loadBank()
    if (!socket) return
    socket.on('bank:updated', loadBank)
    socket.on('connect', loadBank)
    return () => { socket.off('bank:updated', loadBank); socket.off('connect', loadBank) }
  }, [socket, isBankFlow, room?._id, loadBank])

  // Listen for question launch events to show timer to teacher
  useEffect(() => {
    if (!socket) return

  const startQuestionTimer = (question) => {
    const timeToAnswer = question.timeToAnswer || roomSettings.timeToAnswer || 30

    // Clear any existing timer
    if (questionTimerRef.current) {
      clearInterval(questionTimerRef.current)
      questionTimerRef.current = null
    }

    setActiveQuestion(question)
    setQuestionTimeLeft(timeToAnswer)

    questionTimerRef.current = setInterval(() => {
      setQuestionTimeLeft(prev => {
        if (prev <= 1) {
          clearInterval(questionTimerRef.current)
          questionTimerRef.current = null
          setActiveQuestion(null)
          return 0
        }
        return prev - 1
      })
    }, 1000)
  }

  const handleQuestionLaunched = (data) => {
    console.log('[QUESTION LAUNCHED]', data)
  }

    socket.on('new_question', handleQuestionLaunched)
    socket.on('question:started', handleQuestionLaunched)

    return () => {
      socket.off('new_question', handleQuestionLaunched)
      socket.off('question:started', handleQuestionLaunched)
    }
  }, [socket, roomSettings.timeToAnswer])

  // Co-hosts: while this console captures, the other hosts see its transcript and segment timer.
  useEffect(() => {
    if (!hostSync.isDriver) return
    hostSync.sendMirror({ text: transcript, segment: currentSegment, timeLeft: segmentTimeLeft, paused: micPaused || isSegmentPaused })
  }, [hostSync.isDriver, transcript, currentSegment, segmentTimeLeft, micPaused, isSegmentPaused]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-scroll transcription
  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight
    }
  }, [transcript, hostSync.mirror?.text])

  // Start segment timer when recording
  useEffect(() => {
    console.log('[EFFECT] Timer effect running, isRecording:', isRecording, 'segmentTime:', roomSettings.segmentTime)
    // Only start timer if recording AND not pending review (popup shown)
    if (isRecording && roomSettings.segmentTime > 0 && !isPendingReview) {
      const resumeFrom = resumeSecondsRef.current
      resumeSecondsRef.current = null
      startSegmentTimer(resumeFrom)
    } else {
      if (segmentTimerRef.current) {
        clearInterval(segmentTimerRef.current)
      }
    }
  }, [isRecording, roomSettings.segmentTime, isPendingReview, bankTickCount])

  // Close settings dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (settingsRef.current && !settingsRef.current.contains(event.target)) {
        setShowSettings(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])



  // Check server transcription status on mount
  const checkServerTranscription = async () => {
    try {
      const status = await getTranscriptionStatus()
      // Plain "Ready": the line below it says where the speech is transcribed (this device or server)
      if (status.status === 'ready') {
        setModelStatus('Ready')
      } else {
        setModelStatus('Getting ready...')
      }
    } catch (error) {
      console.error('Failed to check transcription status:', error)
      setModelStatus('Server Error')
    }
  }

  // On-device transcription: load the model while a live room's console is open (server until it is ready)
  useEffect(() => {
    if (!room?._id || room.endedAt) return
    startBrowserTranscriber()
    return () => stopBrowserTranscriber()
  }, [room?._id, room?.endedAt])

  const startSegmentTimer = (startFromSeconds = null) => {
    console.log('[TIMER] startSegmentTimer called, segmentTime:', roomSettings.segmentTime, 'startFrom:', startFromSeconds)

    // Clear any existing timer
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }

    if (roomSettings.segmentTime <= 0) {
      console.log('[TIMER] segmentTime is 0, not starting timer')
      return
    }

    const totalSeconds = startFromSeconds !== null ? startFromSeconds : (roomSettings.segmentTime * 60)
    console.log('[TIMER] Starting timer for', totalSeconds, 'seconds')

    let secondsLeft = totalSeconds
    setSegmentTimeLeft(secondsLeft)
    setIsSegmentPaused(false)

    console.log('[TIMER] Creating interval for', totalSeconds, 'seconds')
    segmentTimerRef.current = setInterval(() => {
      secondsLeft -= 1
      setSegmentTimeLeft(secondsLeft)
      console.log('[TIMER] Tick:', secondsLeft, 'left')

      if (secondsLeft <= 0) {
        console.log('[TIMER] Timer reached 0!')
        console.log('[TIMER] Clearing interval')
        clearInterval(segmentTimerRef.current)
        segmentTimerRef.current = null

        console.log('[TIMER] Calling handleSegmentComplete')
        try {
          if (bankFlowRef.current) { bankTickRef.current?.(); return }
          handleSegmentComplete()
          console.log('[TIMER] handleSegmentComplete called successfully')
        } catch (e) {
          console.error('[TIMER] Error calling handleSegmentComplete:', e)
        }
      }
    }, 1000)
  }

  const pauseSegmentTimer = () => {
    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }
    setIsSegmentPaused(true)
    console.log('[TIMER] Timer paused at', segmentTimeLeft, 'seconds')
  }

  const resumeSegmentTimer = () => {
    if (isSegmentPaused && segmentTimeLeft > 0) {
      console.log('[TIMER] Resuming timer from', segmentTimeLeft, 'seconds')
      startSegmentTimer(segmentTimeLeft)
    }
  }

  // On segment timer hit zero - auto-save and auto-generate questions
  const handleSegmentComplete = async () => {
    console.log('[SEGMENT] Timer hit zero - handling segment completion')

    // PAUSE: stop capturing and flush the final complete audio window before using the transcript.
    // In video and meeting mode keep the shared tab-audio stream alive for the next segment (only stop the loop).
    if (isVideoMode || isMeetingMode) {
      await stopVideoTranscriptionLoop()
      if (isVideoMode) ytPlayerRef.current?.pauseVideo?.() // stop the video while questions generate and the poll runs
    } else {
      await stopRecording()
    }

    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
      segmentTimerRef.current = null
    }

    // Mark as pending review
    setIsPendingReview(true)
    setGenerateQEnabled(false) // Disable manual button during auto-process

    // Capture transcript
    const textToUse = segmentTranscriptRef.current.trim() || transcript.trim()

    if (!textToUse || textToUse.length < 50) {
      console.log('[SEGMENT] Transcript too short (<50 chars), showing warning')
      // In-app notice (does not block): recording resumes for the next segment straight away.
      showAlert('Not enough speech was heard in this segment to make questions. Listening continues for the next segment, or use Generate Q later.', { title: 'Transcript too short', tone: 'warning' })

      // Resume for next segment
      setIsPendingReview(false)
      setGenerateQEnabled(true)
      setTranscript('')
      setSegmentTranscript('')
      segmentTranscriptRef.current = ''
      finalTranscriptRef.current = ''
      accumulatedTranscriptRef.current = ''
      startRecording({ resetSegment: false })
      if (isVideoMode) resumeTeacherVideo()
      return
    }

    // Auto-generate questions FIRST. The transcript save is intentionally NOT done before this and
    // never gates generation — a failed/hung transcript POST used to abort the whole segment with no
    // questions. We save the transcript only after questions are produced (below), fire-and-forget.

    // --- Multi-Agent branch ---
    if (roomSettings.multiAgentEnabled) {
      try {
        console.log('[SEGMENT] Multi-agent generation...')
        await handleMultiAgentGenerate(textToUse, 'segment')
        markSegmentUsed(currentSegment)
        saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
          .catch((err) => console.error('[SEGMENT] Failed to save transcript:', err))
      } catch (error) {
        console.error('[SEGMENT] Multi-agent generation failed:', error)
        window.alert('Multi-agent generation failed. You can use the manual "Generate Q" button.')
        setGenerateQEnabled(true)
      }
      return
    }

    // --- Single-agent branch (existing) ---
    let generated = null
    try {
      console.log('[SEGMENT] Auto-generating questions...')
      generated = await generateQuestionsFromText(textToUse, currentSegment)
    } catch (error) {
      console.error('[SEGMENT] First generation attempt failed:', error)
      // Auto-retry once
      try {
        console.log('[SEGMENT] Retrying question generation...')
        generated = await generateQuestionsFromText(textToUse, currentSegment)
      } catch (retryError) {
        console.error('[SEGMENT] Retry also failed:', retryError)
        showAlert('Questions could not be generated for this segment, even after a retry. You can try again with the Generate Q button.', { title: "Couldn't generate questions" })
        setGenerateQEnabled(true) // Enable fail-safe manual button
        return
      }
    }

    if (generated && generated.length > 0) {
      openOwnReview(generated)
      // Questions are in hand and the review popup is up — NOW persist the transcript, fire-and-forget
      // so a slow/failed/hung save can never block the pipeline or lose the generated questions.
      // source defaults to 'audio' (real segment).
      markSegmentUsed(currentSegment)
      saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
        .catch((err) => console.error('[SEGMENT] Failed to save transcript (questions already generated):', err))
    }
  }

  // Question Bank: the segment ends WITHOUT stopping capture. Its text is cut off here (anything transcribed
  // from now on belongs to the next segment, including a chunk still at the server), sent to the bank, and
  // the next segment starts at once. No popup, no video pause, no chime: the teacher opens the bank to launch.
  // stop: capture was stopped partway through the segment (room still open). That partial segment is sent
  // too (same 50-character rule on the server); nothing is sent if nothing was heard since the last segment.
  const handleBatchTick = async ({ stop = false } = {}) => {
    const segmentIndex = currentSegment
    const text = segmentTranscriptRef.current.trim()
    if (stop && !text) return
    segmentTranscriptRef.current = ''
    setSegmentTranscript('')
    setTranscript('')
    finalTranscriptRef.current = ''
    accumulatedTranscriptRef.current = ''
    markSegmentUsed(segmentIndex)
    setCurrentSegment(prev => segmentToStart({ prev, lastUsed: lastSegmentRef.current, fresh: false }))
    if (!stop) setBankTickCount(c => c + 1)

    const duration = stop ? Math.max(0, roomSettings.segmentTime * 60 - segmentTimeLeft) : roomSettings.segmentTime * 60
    const batch = { segmentIndex, text, duration }
    try {
      await submitBankBatch(room._id, batch)
    } catch (err) {
      try {
        await submitBankBatch(room._id, batch) // one retry; the server keeps the first copy of a segment
      } catch (retryErr) {
        console.error('[BANK] Failed to send segment', segmentIndex, retryErr)
        showAlert(`Segment ${segmentIndex} could not be sent to the Question Bank (${retryErr.message}). Capture continues with the next segment.`, { title: 'Segment not saved', tone: 'warning' })
      }
    }
  }
  bankTickRef.current = handleBatchTick
  // Called right after a teacher STOP (mic Stop, meeting Stop sharing, video tab share ended), once the last
  // chunk is transcribed. Not on End Room / leaving the page (that partial segment is discarded), and not on
  // a video pause (that only freezes the segment timer).
  const sendPartialBankSegment = () => { if (bankFlowRef.current) return bankTickRef.current?.({ stop: true }) }

  const generateQuestionsFromText = async (text, segmentIndex) => {
    setIsGeneratingQuestions(true)
    // New controller per generation; aborted on unmount (see the [roomId] effect cleanup).
    genAbortRef.current = new AbortController()
    try {
      // Backend may answer synchronously (no Redis) or async with a jobId; the helper polls the
      // job internally and returns the same { success, questions } shape either way.
      const data = await requestQuestionGeneration(text, {
        numQuestions: roomSettings.questionsPerSegment,
        difficulty: roomSettings.difficulty,
        provider: roomSettings.questionProvider || 'auto',
        secondProvider: roomSettings.secondQuestionProvider || null,
        questionTypeMix: roomSettings.questionTypeMix || { MCQ: 0, TF: 100, MSQ: 0 },
        previousQuestions: previousQuestionTexts()
      }, { signal: genAbortRef.current.signal })

      setIsGeneratingQuestions(false)
      if (data.success && data.questions && data.questions.length > 0) {
        return data.questions.map(q => ({
          ...q,
          timeToAnswer: roomSettings.timeToAnswer,
          points: roomSettings.points,
          segmentIndex
        }))
      }
      throw new Error(data.error || 'No questions generated')
    } catch (error) {
      setIsGeneratingQuestions(false)
      throw error
    }
  }

  // Handle question generation from pasted text (TextToQuestionsPopup)
  const handleTextToQuestionsGenerate = async (text, mode) => {
    setShowTextToQuestions(false) // Close the text popup
    setShowGeneratingPopup(true)  // Show generating popup
    setIsGeneratingFromText(true)

    try {
      // Resolve the type mix from the mode selected in the paste popup
      const resolvedTypeMix = mode === 'TF'
        ? { MCQ: 0, TF: 100, MSQ: 0 }
        : mode === 'MCQ'
          ? { MCQ: 100, TF: 0, MSQ: 0 }
          : null // null = use room default mix

      // --- Multi-Agent branch for paste flow ---
      if (roomSettings.multiAgentEnabled) {
        setShowGeneratingPopup(false)
        try {
          await handleMultiAgentGenerate(text, 'paste', resolvedTypeMix)
          saveTranscript(room._id, -1, text, 0, 'paste')
            .catch((err) => console.error('[PASTE] Failed to save transcript:', err))
        } catch (error) {
          console.error('[PASTE] Multi-agent generation failed:', error)
          setPastedText(text)
          setShowTextToQuestions(true)
          window.alert('Multi-agent generation failed: ' + error.message)
        }
        setIsGeneratingFromText(false)
        return
      }

      // --- Single-agent branch (existing) ---
      const typeMix = resolvedTypeMix || (roomSettings.questionTypeMix || { MCQ: 0, TF: 100, MSQ: 0 })

      genAbortRef.current = new AbortController()
      // Helper handles both the sync response and the async (jobId → poll) path.
      const data = await requestQuestionGeneration(text, {
        numQuestions: roomSettings.questionsPerSegment,
        difficulty: roomSettings.difficulty,
        provider: roomSettings.questionProvider || 'auto',
        secondProvider: roomSettings.secondQuestionProvider || null,
        questionTypeMix: typeMix,
        previousQuestions: previousQuestionTexts()
      }, { signal: genAbortRef.current.signal })

      setIsGeneratingFromText(false)
      setShowGeneratingPopup(false) // Close generating popup

      if (data.success && data.questions && data.questions.length > 0) {
        const markedQuestions = data.questions.map(q => ({
          ...q,
          timeToAnswer: roomSettings.timeToAnswer,
          points: roomSettings.points,
          segmentIndex: currentSegment
        }))
        const tb = newReviewBatchId()
        setTextBatchId(tb)
        setTextPopupFromHost(false)
        setPendingTextQuestions(markedQuestions)
        setShowTextQuestionPopup(true)
        hostSync.shareDrafts('paste', tb, markedQuestions)
        // Questions generated and the review popup is up — NOW persist the pasted source text,
        // fire-and-forget so a slow/failed/hung save can never block or delay generation. A paste
        // has no segment → source='paste' + sentinel segmentIndex -1 (never collides with audio).
        saveTranscript(room._id, -1, text, 0, 'paste')
          .catch((err) => console.error('[PASTE] Failed to save transcript (questions already generated):', err))
      } else {
        // Generation failed — keep the pasted text and reopen the paste popup so the teacher can
        // retry without re-pasting (the popup unmounts on close, so its own text is otherwise lost).
        setPastedText(text)
        setShowTextToQuestions(true)
        showAlert(data.error || 'Failed to generate questions. Please try again.', { title: "Couldn't generate questions" })
      }
    } catch (error) {
      setIsGeneratingFromText(false)
      setShowGeneratingPopup(false) // Close generating popup
      console.error('Text to questions error:', error)
      if (error.name !== 'AbortError') {
        // Same as above — preserve the pasted text and reopen the popup for a retry.
        setPastedText(text)
        setShowTextToQuestions(true)
        showAlert('Failed to generate questions. Please try again.', { title: "Couldn't generate questions" })
      }
    }
  }

  const loadRoom = async () => {
    setIsLoading(true)
    try {
      const roomData = await getRoom(roomId)
      setRoom(roomData)
      // Seed the live participant count so a mid-session reload doesn't flash 0 until the next join.
      if (roomData?.participants !== undefined) setTotalParticipants(roomData.participants)
      // Apply room settings if they exist
      if (roomData.settings) {
        setRoomSettings(prev => ({
          ...prev,
          ...roomData.settings
        }))
      }
      // Load questions for this room from database
      loadQuestions(roomId)
    } catch (err) {
      setError(err.message)
    } finally {
      setIsLoading(false)
    }
  }

  const loadQuestions = async (rid) => {
    try {
      // Load ALL questions (pages past the API's 50/page cap) so large rooms show every question,
      // not just the first 50.
      const questions = await fetchAllRoomQuestions(rid)
      setGeneratedQuestions(questions)
      markSegmentUsed(lastSegmentInData(questions))
      // Transcripts also count: a segment whose questions were all rejected leaves only its transcript.
      getTranscripts(rid)
        .then((data) => markSegmentUsed(lastSegmentInData([], data?.transcripts)))
        .catch((err) => console.error('Failed to load transcripts for segment numbering:', err))
      // Also load answer counts
      const countsRes = await fetch(`${API_URL}/responses/counts/${rid}`, {
        headers: { 'Authorization': `Bearer ${token}` }
      })
      if (countsRes.ok) {
        const countsData = await countsRes.json()
        if (countsData.counts) {
          setAnswerCounts(countsData.counts)
        }
      }
    } catch (err) {
      console.error('Failed to load questions:', err)
    }
  }

  // End Room asks first (EndRoomDialog): ending can't be undone.
  const [showEndConfirm, setShowEndConfirm] = useState(false)
  const [isEndingRoom, setIsEndingRoom] = useState(false)
  const closeEndConfirm = useCallback(() => { if (!isEndingRoom) setShowEndConfirm(false) }, [isEndingRoom])

  const handleEndRoom = async () => {
    if (room.endedAt || isEndingRoom || !isOwner) return
    hostSync.release()

    setIsEndingRoom(true)
    try {
      const updated = await updateRoom(room._id, {
        isActive: false,
        endedAt: new Date()
      })
      setRoom(updated)
      navigate(`/teacher/room/${room._id}/results`)
    } catch (err) {
      setError(err.message)
      setShowEndConfirm(false)
    } finally {
      setIsEndingRoom(false)
    }
  }

  const copyRoomCode = () => {
    navigator.clipboard.writeText(room.code)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Process transcription queue in order
  const processTranscriptionQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) return
    isProcessingQueueRef.current = true

    while (transcriptionQueueRef.current.length > 0) {
      // Find the next expected sequence number
      const nextItem = transcriptionQueueRef.current.find(item => item.sequence === pendingSequenceRef.current)

      if (!nextItem) {
        // Do not block forever if a sequence was skipped or failed.
        break
      }

      // Remove from queue
      transcriptionQueueRef.current = transcriptionQueueRef.current.filter(item => item !== nextItem)

      // Process the transcription result
      if (nextItem.text && nextItem.text.trim()) {
        const text = nextItem.text.trim()
        console.log(`[TRANSCRIPTION] Processing sequence ${nextItem.sequence}: "${text.substring(0, 50)}..."`)
        finalTranscriptRef.current += text + ' '
        accumulatedTranscriptRef.current += text + ' '
        setTranscript(finalTranscriptRef.current)
        segmentTranscriptRef.current += ' ' + text
        setSegmentTranscript(segmentTranscriptRef.current)
      }

      pendingSequenceRef.current++
    }

    isProcessingQueueRef.current = false
  }, [])

  // Add transcription result to queue
  const addToTranscriptionQueue = useCallback((sequence, text) => {
    transcriptionQueueRef.current.push({ sequence, text })
    // Sort by sequence to maintain order
    transcriptionQueueRef.current.sort((a, b) => a.sequence - b.sequence)
    processTranscriptionQueue()
  }, [processTranscriptionQueue])

  const sendForTranscription = useCallback(async (audioBlob, sequence) => {
    if (!audioBlob || audioBlob.size < 5000) {
      console.log(`[TRANSCRIPTION] Skipping small audio: ${audioBlob?.size || 0} bytes`)
      addToTranscriptionQueue(sequence, '')
      return
    }

    try {
      const headerBytes = new Uint8Array(await audioBlob.slice(0, 4).arrayBuffer())
      console.log(`[TRANSCRIPTION] Complete blob, sequence ${sequence}, size: ${audioBlob.size}, type: ${audioBlob.type}, header: ${headerBytes[0]},${headerBytes[1]},${headerBytes[2]},${headerBytes[3]}`)
    } catch (error) {
      console.warn('[TRANSCRIPTION] Failed to inspect audio header:', error)
    }

    try {
      // 16 kHz mono for Whisper: on this device when it can keep up, else the server (browserTranscriber)
      const pcm = await decodeToPcm16k(audioBlob)
      const wavBlob = pcmToWavBlob(pcm)
      const result = await transcribeWindow(pcm, () => transcribeAudioWithRetry(wavBlob))
      addToTranscriptionQueue(sequence, result.text || '')
    } catch (error) {
      console.error(`[TRANSCRIPTION] Dropped sequence ${sequence} after retry:`, error.message)
      addToTranscriptionQueue(sequence, '')
    }
  }, [room?._id, addToTranscriptionQueue])

  const startTranscriptionWindow = useCallback(() => {
    if (!recordingActiveRef.current || !streamRef.current) return

    const sequence = nextSequenceRef.current++
    const chunks = []
    const mediaRecorder = new MediaRecorder(streamRef.current, { mimeType: selectedMimeTypeRef.current })
    mediaRecorderRef.current = mediaRecorder

    const windowDone = new Promise((resolve) => {
      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) {
          chunks.push(event.data)
        }
      }

      mediaRecorder.onerror = (error) => {
        console.error('MediaRecorder error:', error)
        setModelStatus('Recording error')
      }

      mediaRecorder.onstop = async () => {
        // This recorder may have been SUPERSEDED by a newer window (the 10 s rotation below, a fast
        // pause->play, or a pause->play during the transcription round-trip all start a fresh
        // recorder and repoint mediaRecorderRef). A superseded recorder must not touch the shared
        // stop-timer, or it would clear the new window's timer. It still ships its own captured audio.
        if (mediaRecorderRef.current === mediaRecorder && transcriptionIntervalRef.current) {
          clearTimeout(transcriptionIntervalRef.current)
          transcriptionIntervalRef.current = null
        }

        const audioBlob = new Blob(chunks, { type: mediaRecorder.mimeType || selectedMimeTypeRef.current })
        console.log(`[TRANSCRIPTION] Sending sequence ${sequence}, size: ${audioBlob.size} bytes`)
        await sendForTranscription(audioBlob, sequence)
        resolve()
      }
    })
    pendingWindowsRef.current.add(windowDone)
    windowDone.then(() => pendingWindowsRef.current.delete(windowDone))

    mediaRecorder.start()
    transcriptionIntervalRef.current = setTimeout(() => {
      if (mediaRecorder.state === 'inactive') return
      mediaRecorder.stop()
      // Start the next window NOW, not after this chunk's transcription round-trip: the loop used
      // to wait for convert + upload + Whisper before recording again, so speech in that wait was
      // never recorded (0.5-0.9 s per 10 s locally, more when rooms queue at the server).
      if (mediaRecorderRef.current === mediaRecorder && recordingActiveRef.current) {
        startTranscriptionWindow()
      }
    }, 10000)
  }, [sendForTranscription])

  // A stop waits for EVERY window still pending, not just the last one: an earlier chunk may still
  // be at the server when the final one is sent.
  const waitForPendingTranscriptions = () => Promise.all([...pendingWindowsRef.current])
  
  // resume: continue the paused segment (keep its transcript; the timer goes on from where it stopped)
  const startRecording = async ({ resetSegment = true, resume = false } = {}) => {
    if (recordingActiveRef.current) return
    setMicPaused(false)

    // Video / meeting mode: the tab-audio stream was acquired once by beginVideoSession /
    // beginMeetingSession and persists across segments (getDisplayMedia can't be re-prompted
    // silently). Just (re)start the transcription loop for the next segment; do NOT call
    // getUserMedia/getDisplayMedia here.
    if (isVideoMode || isMeetingMode) {
      if (!streamRef.current) return
      setTranscript(''); finalTranscriptRef.current = ''; accumulatedTranscriptRef.current = ''
      setCurrentSegment(prev => segmentToStart({ prev, lastUsed: lastSegmentRef.current, fresh: resetSegment }))
      setSegmentTranscript(''); segmentTranscriptRef.current = ''
      transcriptionQueueRef.current = []
      nextSequenceRef.current = 0
      pendingSequenceRef.current = 0
      isProcessingQueueRef.current = false
      recordingActiveRef.current = true
      setIsRecording(true)
      setIsTranscribing(true)
      setModelStatus('Listening...')
      startTranscriptionWindow()
      return
    }

    try {
      // Request microphone access
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream

      // Initialize MediaRecorder - try OGG first as it handles chunking better than WebM
      let selectedMimeType = 'audio/ogg'
      const possibleTypes = [
        'audio/ogg;codecs=opus',
        'audio/ogg',
        'audio/webm;codecs=opus',
        'audio/webm'
      ]
      for (const mimeType of possibleTypes) {
        if (MediaRecorder.isTypeSupported(mimeType)) {
          selectedMimeType = mimeType
          console.log(`[RECORDING] Using mimeType: ${selectedMimeType}`)
          break
        }
      }
      audioChunksRef.current = []
      selectedMimeTypeRef.current = selectedMimeType

      // Initialize segment (unless continuing a paused one)
      if (!resume) {
        setTranscript('')
        finalTranscriptRef.current = ''
        accumulatedTranscriptRef.current = ''
        setCurrentSegment(prev => segmentToStart({ prev, lastUsed: lastSegmentRef.current, fresh: resetSegment }))
        setSegmentTranscript('')
        segmentTranscriptRef.current = ''
      }

      // Reset transcription queue
      transcriptionQueueRef.current = []
      nextSequenceRef.current = 0
      pendingSequenceRef.current = 0
      isProcessingQueueRef.current = false

      recordingActiveRef.current = true
      setIsRecording(true)
      setIsTranscribing(true)
      setModelStatus('Listening...')

      startTranscriptionWindow()

    } catch (error) {
      console.error('Error starting recording:', error)
      setModelStatus('Microphone access denied')
    }
  }

  const stopRecording = async () => {
    recordingActiveRef.current = false

    // Stop the current 10-second recorder window.
    if (transcriptionIntervalRef.current) {
      clearTimeout(transcriptionIntervalRef.current)
      transcriptionIntervalRef.current = null
    }

    // Stop MediaRecorder
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop()
    }

    await waitForPendingTranscriptions()

    // Wait briefly for transcription queue updates from the final chunk.
    await new Promise(resolve => setTimeout(resolve, 500))
    await processTranscriptionQueue()

    // Stop all tracks
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(track => track.stop())
        streamRef.current = null
      }

    if (segmentTimerRef.current) {
      clearInterval(segmentTimerRef.current)
    }

    setIsRecording(false)
    setIsTranscribing(false)
    setModelStatus('Ready')
  }

  const toggleRecording = async () => {
    if (isRecording) {
      await stopRecording()
      if (bankFlowRef.current) {
        sendPartialBankSegment()
        hostSync.release() // Question Bank: Stop ends this capture, another host may start
      } else {
        // Review flow: Stop = pause. Nothing is lost; the segment still ends when its timer runs out.
        setMicPaused(true)
        setModelStatus('Paused. Press the microphone to continue this segment.')
      }
    } else if (micPaused) {
      if (!(await ensureDriver())) return
      resumeSecondsRef.current = segmentTimeLeft > 0 ? segmentTimeLeft : null
      startRecording({ resume: true })
    } else {
      const driver = await ensureDriver()
      if (!driver) return
      if (driver.seed) startTakenOverSegment(driver.seed)
      else startRecording()
    }
  }

  // Took over from another host: continue THEIR segment (same number, the time it had left, its transcript so far,
  // from the live mirror). The replaced console then hands over its final text, which replaces this seed.
  const seedTranscript = (text) => {
    const t = text ? text.trim() + ' ' : ''
    finalTranscriptRef.current = t
    accumulatedTranscriptRef.current = t
    segmentTranscriptRef.current = t.trim()
    setTranscript(t)
    setSegmentTranscript(t.trim())
  }
  const seedTakenOverSegment = (seed) => {
    seedTranscript(seed.text)
    handoffSeedRef.current = finalTranscriptRef.current
    setCurrentSegment(seed.segment)
    resumeSecondsRef.current = seed.timeLeft // the segment timer goes on from here when capture starts
  }
  const startTakenOverSegment = (seed) => {
    seedTakenOverSegment(seed)
    startRecording({ resume: true })
  }
  // The replaced console: hand this segment to the host who took over (they continue it), then drop the local
  // copy. Question Bank: if it could not be handed over, send it to the bank as a partial segment instead.
  const handOverSegment = async () => {
    const delivered = await hostSync.handoff({ text: finalTranscriptRef.current.trim(), segment: currentSegment, timeLeft: segmentTimeLeft })
    if (!delivered && bankFlowRef.current) await sendPartialBankSegment()
    seedTranscript('')
  }
  const applyHandoff = (d) => {
    const seed = handoffSeedRef.current
    if (seed === null || !d?.text || (d.segment && d.segment !== currentSegment)) return
    handoffSeedRef.current = null
    const now = finalTranscriptRef.current
    const own = now.startsWith(seed) ? now.slice(seed.length) : now // what this console heard since taking over
    const merged = d.text.trim() + ' ' + own.trim()
    seedTranscript(merged.trim())
  }

  // Co-hosts: become the driver before capturing. If another host is capturing, ask before taking over.
  const ensureDriver = async () => {
    const res = await hostSync.claim(false)
    if (res.ok) return true
    if (res.holder) {
      const yes = await showConfirm(`${res.holder.name || 'Another host'} is capturing this room right now. Take over? Their capture stops and yours starts.`, { title: 'Someone else is capturing', confirmLabel: 'Take over' })
      if (!yes) return false
      const m = hostSync.mirror // the replaced driver's segment as last mirrored
      const again = await hostSync.claim(true)
      if (again.ok) {
        const canContinue = m && Number.isInteger(m.segment) && m.segment > 0 && m.timeLeft > 0
        return canContinue ? { seed: { text: m.text || '', segment: m.segment, timeLeft: Math.round(m.timeLeft) } } : true
      }
    }
    showAlert(res.error || 'Capture could not start. Try again.', { title: "Couldn't start capture", tone: 'warning' })
    return false
  }

  // Another host took over (or this console lost the lock): stop capturing here, keep what was captured.
  const handleCaptureTaken = async (by) => {
    // by = the host who took over: they continue this segment. No host (the lock was lost): Question Bank keeps
    // the partial segment as before.
    if (videoSessionActive) {
      if (isMeetingMode) {
        await endMeetingSession({ partial: !by })
      } else {
        setVideoSessionActive(false)
        await stopRecording()
        if (!by) sendPartialBankSegment()
      }
      if (by) await handOverSegment()
    } else if (recordingActiveRef.current || micPaused) {
      await stopRecording()
      if (by) await handOverSegment()
      else if (bankFlowRef.current) sendPartialBankSegment()
      setMicPaused(false)
    }
    setModelStatus(by ? `${by} is capturing now` : 'Capture moved to another console')
    showAlert(by ? `${by} took over capture for this room. You can take it back from the capture button.` : 'Capture moved to another console of this room.', { title: 'Capture taken over', tone: 'info' })
  }

  // The owner removed this co-host: leave the console.
  const handleRemovedAsCohost = async () => {
    hostSync.release()
    if (recordingActiveRef.current) await stopRecording()
    meetingCaptureRef.current?.stop()
    await showAlert('The room owner removed you as a co-host of this room.', { title: 'Removed from the room', tone: 'info' })
    navigate('/teacher')
  }

  // --- Video Mode (Phase 2: teacher player + tab-audio capture into the existing pipeline) ---
  const isVideoMode = roomSettings.mode === 'video'
  const isMeetingMode = roomSettings.mode === 'meeting'
  const videoId = isVideoMode ? extractYouTubeId(roomSettings.videoUrl) : null
  const videoIsLiveHint = /\/live\//.test(roomSettings.videoUrl || '')
  const ytPlayerRef = useRef(null)
  const [videoSessionActive, setVideoSessionActive] = useState(false)
  const [isLiveStream, setIsLiveStream] = useState(false)
  // Teacher-side editing of the room's YouTube link (live or normal) after creation.
  const [editingLink, setEditingLink] = useState(false)
  const [linkDraft, setLinkDraft] = useState('')
  const [linkSaving, setLinkSaving] = useState(false)
  const [linkError, setLinkError] = useState('')
  const isValidYouTube = (url) =>
    /(?:youtube\.com\/(?:watch\?v=|live\/|embed\/)|youtu\.be\/)[\w-]+/.test((url || '').trim())
  const saveVideoLink = async () => {
    const url = linkDraft.trim()
    if (!isValidYouTube(url)) { setLinkError('Enter a valid YouTube link (watch, live, or youtu.be).'); return }
    setLinkSaving(true)
    setLinkError('')
    try {
      // Send only the changed keys; the server saves settings key by key, so the others are kept.
      await updateRoom(room._id, { settings: { mode: 'video', videoUrl: url } })
      // Update local settings so videoId recomputes and the player reloads with the new video.
      setRoomSettings(prev => ({ ...prev, mode: 'video', videoUrl: url }))
      setEditingLink(false)
    } catch (e) {
      setLinkError(e.message || 'Failed to update the link.')
    } finally {
      setLinkSaving(false)
    }
  }
  // Mirror live status into a ref so resumeTeacherVideo() (invoked from popup/timeout closures) reads
  // the CURRENT value, never a stale-closure snapshot from before detection settled.
  const isLiveStreamRef = useRef(false)
  const handleLiveStatus = (live) => { isLiveStreamRef.current = live; setIsLiveStream(live) }

  // Resume the teacher's video after a poll. For a LIVE stream, jump to the live edge so we rejoin
  // the current broadcast instead of falling behind by the poll + answer time. We query the player
  // DIRECTLY (not the React isLiveStream state) so this fires reliably even if live-detection state
  // hasn't settled or was captured stale by an older closure.
  // Tell the server a question pop-up just closed (a segment's questions are answered) so it folds
  // that segment into the ranked leaderboard (per-segment). A REST call (owner-authed), fired in ALL
  // modes — unlike video:resume, which is video-mode only — so the board updates for normal sessions.
  const emitSegmentDone = () => {
    if (!room?._id || !token) return
    fetch(`${API_URL}/responses/leaderboard/${room._id}/segment-done`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    }).catch(() => {})
  }

  // Single source of truth for the per-segment leaderboard fold: fire it whenever ANY question
  // pop-up (approval / Paste&Generate / Create-Q) goes from open -> closed, by ANY path — the last
  // question's timer auto-closing it, rejecting the last question, or the teacher closing it
  // manually. Guarantees the update fires exactly once per close and can't be bypassed by a
  // particular close path.
  const approvalPopupWasOpenRef = useRef(false)
  const textPopupWasOpenRef = useRef(false)
  const createPopupWasOpenRef = useRef(false)
  useEffect(() => {
    const open = showQuestionPopup && pendingQuestions.length > 0
    if (approvalPopupWasOpenRef.current && !open) emitSegmentDone()
    approvalPopupWasOpenRef.current = open
  }, [showQuestionPopup, pendingQuestions])
  useEffect(() => {
    const open = showTextQuestionPopup && pendingTextQuestions.length > 0
    if (textPopupWasOpenRef.current && !open) emitSegmentDone()
    textPopupWasOpenRef.current = open
  }, [showTextQuestionPopup, pendingTextQuestions])
  useEffect(() => {
    if (createPopupWasOpenRef.current && !showCreateQuestion) emitSegmentDone()
    createPopupWasOpenRef.current = showCreateQuestion
  }, [showCreateQuestion])

  // Attention cues when a GENERATED batch arrives — the auto-segment approval popup or the Paste &
  // Generate review popup opening (Create Q is the teacher's own typing: no cue). See the hook for the
  // chime / 'questions:ready' emit (once per batch) / tab-title flash.
  const generatedPopupOpen = (showQuestionPopup && pendingQuestions.length > 0)
    || (showTextQuestionPopup && pendingTextQuestions.length > 0)
  useEffect(() => { installUnlockOnInteraction() }, [])
  // Class-wide chime switch (the console bell): saved on the room, so it also mutes every student.
  const classChimeOn = roomSettings.classChime !== false
  const toggleClassChime = async (next) => {
    const newSettings = { ...roomSettings, classChime: next }
    setRoomSettings(newSettings)
    if (next) setSoundEnabled(true) // the teacher hears it again on this device too
    try {
      await updateRoom(room._id, { settings: { classChime: next } }) // only this key: other settings stay as saved
    } catch (err) {
      console.error('Failed to save the class chime setting:', err)
      setRoomSettings(prev => ({ ...prev, classChime: !next }))
    }
  }
  // Question Bank mode: no automatic chime at all (D5); Ring class is the only one.
  useGeneratedBatchCues(generatedPopupOpen, socket, room?.code, classChimeOn && !isBankFlow && !popupFromHost) // the generating host already rang

  const resumeTeacherVideo = () => {
    // Tell students the popup window is over so they resume + jump to the live edge (fire even if the
    // teacher's own player ref isn't ready).
    if (socket && room?.code && !othersDriving) socket.emit('video:resume', { roomCode: room.code })
    const p = ytPlayerRef.current
    if (!p) return
    let ps = null
    try { ps = p.getProgressState?.() } catch (e) { /* ignore */ }
    const live = (ps && ps.isLive === true) || videoIsLiveHint || isLiveStreamRef.current
    console.log('[VIDEO] resumeTeacherVideo', { live, isLiveState: isLiveStreamRef.current, urlHint: videoIsLiveHint, progressState: ps })
    p.playVideo?.()
    if (!(live && typeof p.seekTo === 'function')) return
    // Jump to the CURRENT live edge. seekTo issued immediately after playVideo() is often ignored
    // while the player is still transitioning out of the paused state, so it lands back at the paused
    // position. Re-seek a couple of times after the player settles, re-querying the fresh live edge
    // (seekableEnd advances in real time even while paused) each attempt.
    const seekToLiveEdge = () => {
      const pl = ytPlayerRef.current
      if (!pl || typeof pl.seekTo !== 'function') return
      let fresh = null
      try { fresh = pl.getProgressState?.() } catch (e) { /* ignore */ }
      let edge = fresh && Number.isFinite(fresh.seekableEnd) ? fresh.seekableEnd : 0
      if (!(edge > 0) && typeof pl.getDuration === 'function') edge = pl.getDuration()
      pl.seekTo(edge > 0 ? edge : 1e7, true)
      pl.playVideo?.()
    }
    seekToLiveEdge()                 // immediate attempt
    setTimeout(seekToLiveEdge, 400)  // after the player resumes out of the paused state
    setTimeout(seekToLiveEdge, 1200) // final catch for slow buffering/transition
  }

  // A new tab-audio capture session: empty transcript and the next segment, or after a take-over the previous
  // host's segment (its text so far, number and time left).
  const resetCaptureSession = (seed) => {
    transcriptionQueueRef.current = []; nextSequenceRef.current = 0
    pendingSequenceRef.current = 0; isProcessingQueueRef.current = false
    if (seed) { seedTakenOverSegment(seed); return }
    setTranscript(''); finalTranscriptRef.current = ''; accumulatedTranscriptRef.current = ''
    setSegmentTranscript(''); segmentTranscriptRef.current = ''
    setCurrentSegment(segmentToStart({ lastUsed: lastSegmentRef.current, fresh: true }))
  }

  // Co-hosts, video mode: where the capturing host's video is (from its video:progress broadcasts)
  const driverVideoRef = useRef(null) // { time, playing, at }
  useEffect(() => {
    if (!isVideoMode || !socket) return
    const onProgress = (d) => { if (Number.isFinite(d?.time)) driverVideoRef.current = { time: d.time, playing: !!d.playing, at: Date.now() } }
    socket.on('video:progress', onProgress)
    return () => socket.off('video:progress', onProgress)
  }, [isVideoMode, socket])
  // After a take-over: move this player to where the class is. A live stream goes to its live edge, a recorded
  // video to the previous host's position (plus the time since their last update while it played). Returns
  // whether the class video was playing (then this player plays too).
  const syncPlayerToClass = () => {
    const p = ytPlayerRef.current
    const d = driverVideoRef.current
    if (!p || typeof p.seekTo !== 'function') return false
    let ps = null
    try { ps = p.getProgressState?.() } catch { /* ignore */ }
    const live = (ps && ps.isLive === true) || videoIsLiveHint || isLiveStreamRef.current
    const playing = live ? true : !!d?.playing
    if (live) {
      let edge = ps && Number.isFinite(ps.seekableEnd) ? ps.seekableEnd : 0
      if (!(edge > 0) && typeof p.getDuration === 'function') edge = p.getDuration()
      p.seekTo(edge > 0 ? edge : 1e7, true)
    } else if (d) {
      p.seekTo(Math.max(0, d.time + (d.playing ? (Date.now() - d.at) / 1000 : 0)), true)
    }
    if (playing) p.playVideo?.()
    return playing
  }

  // Acquire the tab's audio ONCE. getDisplayMedia re-prompts on every call, so the stream must persist
  // across the whole segment loop — unlike the mic path, which can re-acquire silently each segment.
  const beginVideoSession = async () => {
    if (isEnded || videoSessionActive) return
    const driver = await ensureDriver()
    if (!driver) return
    try {
      // preferCurrentTab makes the browser's share picker default to THIS tab (and drop the
      // window/screen chooser), so the teacher just clicks "Share" once instead of hunting for the
      // right tab. Chromium-only hint; ignored elsewhere. The prompt itself can't be removed — the
      // browser always requires an explicit user confirm for screen/tab capture.
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true, preferCurrentTab: true })
      const audioTracks = display.getAudioTracks()
      if (!audioTracks.length) {
        display.getTracks().forEach(t => t.stop())
        setModelStatus('No tab audio — re-share and tick "Share tab audio"')
        return
      }
      display.getVideoTracks().forEach(t => t.stop()) // only the audio is needed
      const stream = new MediaStream(audioTracks)
      // If the teacher stops sharing via the browser UI, end the capture session.
      audioTracks[0].addEventListener('ended', async () => {
        setVideoSessionActive(false)
        await stopRecording()
        sendPartialBankSegment()
        hostSync.release()
      })
      streamRef.current = stream

      let selectedMimeType = 'audio/ogg'
      for (const t of ['audio/ogg;codecs=opus', 'audio/ogg', 'audio/webm;codecs=opus', 'audio/webm']) {
        if (MediaRecorder.isTypeSupported(t)) { selectedMimeType = t; break }
      }
      selectedMimeTypeRef.current = selectedMimeType

      // Fresh session state (or, after a take-over, the previous host's segment)
      resetCaptureSession(driver.seed)
      setVideoSessionActive(true)
      setModelStatus('Ready - press play to begin')

      // Took over: this player goes to where the class is (live edge, or the previous host's position) and
      // keeps playing if theirs was playing, so capture continues at once.
      const classPlaying = driver.seed ? syncPlayerToClass() : false
      // If the video is already playing, begin capturing immediately.
      if (classPlaying || ytPlayerRef.current?.getPlayerState?.() === 1) {
        recordingActiveRef.current = true
        setIsTranscribing(true); setModelStatus('Listening...')
        startTranscriptionWindow()
        setIsRecording(true)
      }
    } catch (e) {
      console.error('beginVideoSession failed:', e)
      setModelStatus('Tab share cancelled')
    }
  }

  // Stop the transcription windows but KEEP the shared tab-audio stream (used at segment completion).
  const stopVideoTranscriptionLoop = async () => {
    recordingActiveRef.current = false
    if (transcriptionIntervalRef.current) { clearTimeout(transcriptionIntervalRef.current); transcriptionIntervalRef.current = null }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') mediaRecorderRef.current.stop()
    await waitForPendingTranscriptions()
    await new Promise(resolve => setTimeout(resolve, 500))
    await processTranscriptionQueue()
    if (segmentTimerRef.current) { clearInterval(segmentTimerRef.current); segmentTimerRef.current = null }
    setIsRecording(false); setIsTranscribing(false); setModelStatus('Ready')
    // streamRef intentionally kept alive for the next segment.
  }

  // Play -> (re)start the 10s transcription windows + arm/resume the segment timer. Stream stays alive.
  const handleVideoPlay = () => {
    if (isEnded || !videoSessionActive) return
    if (recordingActiveRef.current) return
    recordingActiveRef.current = true
    setIsTranscribing(true); setModelStatus('Listening...')
    startTranscriptionWindow()
    if (isSegmentPaused) resumeSegmentTimer()
    else if (!isRecording) setIsRecording(true) // first play arms a fresh segment timer
  }

  // Pause -> stop the transcription windows (flush current) + freeze the timer. Keep the stream.
  const handleVideoPause = () => {
    if (!videoSessionActive || !recordingActiveRef.current) return
    recordingActiveRef.current = false
    if (transcriptionIntervalRef.current) { clearTimeout(transcriptionIntervalRef.current); transcriptionIntervalRef.current = null }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') mediaRecorderRef.current.stop()
    setIsTranscribing(false)
    if (segmentTimerRef.current) pauseSegmentTimer()
  }

  // --- Meeting mode: a moderator runs the room beside a meeting open in another browser tab ---
  // The capture session reuses the video-mode loop (videoSessionActive, handleVideoPlay/Pause,
  // stopVideoTranscriptionLoop); only the stream source differs: the meeting tab's audio, mixed with
  // the moderator's mic while "Include my mic" is on.
  const [meetingMicOn, setMeetingMicOn] = useState(false)
  const [meetingMicBusy, setMeetingMicBusy] = useState(false)

  // partial: false after a take-over (the segment is handed to the new host instead of the Question Bank)
  const endMeetingSession = async ({ partial = true } = {}) => {
    setVideoSessionActive(false)
    setMeetingMicOn(false)
    await stopRecording() // flushes the last window, stops the timer
    if (partial) sendPartialBankSegment()
    meetingCaptureRef.current?.stop()
    meetingCaptureRef.current = null
    setModelStatus('Sharing stopped')
    hostSync.release()
  }

  const beginMeetingSession = async () => {
    if (isEnded || videoSessionActive) return
    const driver = await ensureDriver()
    if (!driver) return
    try {
      const capture = await startMeetingCapture({ onEnded: () => { endMeetingSession() } })
      meetingCaptureRef.current = capture
      streamRef.current = capture.stream

      let selectedMimeType = 'audio/ogg'
      for (const t of ['audio/ogg;codecs=opus', 'audio/ogg', 'audio/webm;codecs=opus', 'audio/webm']) {
        if (MediaRecorder.isTypeSupported(t)) { selectedMimeType = t; break }
      }
      selectedMimeTypeRef.current = selectedMimeType

      // Fresh session state (or, after a take-over, the previous host's segment)
      resetCaptureSession(driver.seed)
      setMeetingMicOn(false)
      setVideoSessionActive(true)

      // A meeting has no play button: start listening straight away.
      recordingActiveRef.current = true
      setIsTranscribing(true); setModelStatus('Listening...')
      startTranscriptionWindow()
      setIsRecording(true)
    } catch (e) {
      console.error('beginMeetingSession failed:', e)
      setModelStatus(e?.message || 'Tab share cancelled')
    }
  }

  const toggleMeetingMic = async () => {
    const capture = meetingCaptureRef.current
    if (!capture || meetingMicBusy) return
    setMeetingMicBusy(true)
    try {
      setMeetingMicOn(await capture.setMicEnabled(!meetingMicOn))
    } catch (e) {
      console.error('Meeting mic toggle failed:', e)
      setMeetingMicOn(false)
      setModelStatus('Microphone access denied')
    } finally {
      setMeetingMicBusy(false)
    }
  }

  // Broadcast the teacher's video position so students can use it as their forward-seek ceiling
  // (lets a reloaded/late-joining student catch up to where the class is).
  useEffect(() => {
    if (!isVideoMode || !socket || !room?.code || othersDriving) return
    const id = setInterval(() => {
      const p = ytPlayerRef.current
      if (p && typeof p.getCurrentTime === 'function') {
        const playing = typeof p.getPlayerState === 'function' ? p.getPlayerState() === 1 : true
        socket.emit('video:progress', { roomCode: room.code, time: p.getCurrentTime(), playing })
      }
    }, 2000)
    return () => clearInterval(id)
  }, [isVideoMode, socket, room?.code, othersDriving])

  // Hold students' video paused for the whole approval-popup window: pause the moment the popup OPENS
  // (after generation), not when the teacher's own video paused at segment-complete. Resume is handled
  // by resumeTeacherVideo() when the popup closes.
  useEffect(() => {
    if (!isVideoMode || !showQuestionPopup || !socket || !room?.code || popupFromHost) return
    socket.emit('video:pause', { roomCode: room.code })
  }, [showQuestionPopup, isVideoMode, socket, room?.code, popupFromHost])

  const clearTranscript = () => {
    setTranscript('')
    finalTranscriptRef.current = ''
    setSegmentTranscript('')
    segmentTranscriptRef.current = ''
  }

  // --- Multi-Agent generation handler (shared by segment, paste, and manual flows) ---
  // questionTypeMixOverride: when the paste popup forces TF mode, pass { MCQ:0, TF:100, MSQ:0 }
  const handleMultiAgentGenerate = async (text, source = 'segment', questionTypeMixOverride = null) => {
    setIsMultiAgentGenerating(true)
    setShowGeneratingPopup(true)
    if (source !== 'regenerate') {
      lastMultiAgentRequestRef.current = { text, typeMixOverride: questionTypeMixOverride }
    }

    try {
      const result = await requestMultiAgentGeneration(text, {
        numQuestions: roomSettings.questionsPerSegment || 2, // use the room-configured questions per segment
        difficulty: roomSettings.difficulty,
        questionTypeMix: questionTypeMixOverride || roomSettings.questionTypeMix || { MCQ: 50, TF: 30, MSQ: 20 },
        agents: roomSettings.activeAgents || ['agent_1', 'agent_2', 'agent_3'],
        provider: roomSettings.questionProvider || 'auto',
        secondProvider: roomSettings.secondQuestionProvider || null,
        previousQuestions: previousQuestionTexts()
      })

      setShowGeneratingPopup(false)
      setIsMultiAgentGenerating(false)

      if (result.success && result.agentResults) {
        setMultiAgentResults(result.agentResults)
        setEvaluatorResults(result.evaluatorResults || [])
        setProviderNotes(result.providerNotes || [])
        setMultiAgentTranscriptInfo(result.transcriptInfo || null)
        setShowMultiAgentPopup(true)
        setIsPopupOpen(true)
      } else {
        throw new Error(result.error || 'No results returned')
      }
    } catch (error) {
      setShowGeneratingPopup(false)
      setIsMultiAgentGenerating(false)
      throw error // let the caller handle UI fallback
    }
  }

  // --- Multi-Agent approve: save selected question + launch to students ---
  const handleMultiAgentApprove = async (question, agentInfo) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex || currentSegment,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          agent: question.agent || agentInfo?.agentId || null,
          efficiencyLevel: question.efficiencyLevel || agentInfo?.efficiencyLevel || null,
          launchStatus: 'launched'
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        // Emit to students via socket (same as existing launch flow)
        if (socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
        }
      }
    } catch (error) {
      console.error('Failed to save multi-agent question:', error)
    }
  }

  const handleManualGenerateQuestions = async () => {
    const textToUse = segmentTranscript.trim() || transcript.trim() || finalTranscriptRef.current?.trim()
    if (!textToUse) {
      showAlert('There is no transcript yet to generate questions from. Start recording, or use Paste & Generate.', { title: 'No transcript yet', tone: 'warning' })
      return
    }

    setIsGeneratingQuestions(true)
    setGenerateQEnabled(false)

    try {
      // Manual "Generate Q" is the fail-safe RETRY of the CURRENT segment's automatic generation, so
      // it targets `currentSegment` (matching handleSegmentComplete) and does NOT advance the counter
      // — it re-does segment N, it does not move to N+1 (the next segment is bumped later by
      // startRecording when the teacher resumes).

      // Multi-agent rooms: the 3 agents + Agent 4, with the room's question type distribution
      // (the review popup opens when handleMultiAgentGenerate resolves).
      if (roomSettings.multiAgentEnabled) {
        await handleMultiAgentGenerate(textToUse, 'manual')
        markSegmentUsed(currentSegment)
        saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
          .catch((err) => console.error('[MANUAL] Failed to save transcript:', err))
        return
      }

      // Single-agent rooms
      const questions = await generateQuestionsFromText(textToUse, currentSegment)
      if (questions && questions.length > 0) {
        openOwnReview(questions)
        // Persist the transcript only once questions exist — fire-and-forget so it never blocks.
        // Live transcript → source 'audio'; segmentIndex matches the questions (currentSegment).
        markSegmentUsed(currentSegment)
        saveTranscript(room._id, currentSegment, textToUse, roomSettings.segmentTime * 60)
          .catch((err) => console.error('[MANUAL] Failed to save transcript (questions already generated):', err))
      }
    } catch (error) {
      console.error('Manual question generation failed:', error)
      showAlert('Failed to generate questions: ' + error.message, { title: "Couldn't generate questions" })
      setGenerateQEnabled(true)
    } finally {
      setIsGeneratingQuestions(false)
    }
  }

  // Co-hosts: this console's own review popup gets a batch id the other hosts share (first launch wins).
  const openOwnReview = (questions) => {
    const id = newReviewBatchId()
    setReviewBatchId(id)
    setPopupFromHost(false)
    setPendingQuestions(questions)
    setShowQuestionPopup(true)
    setIsPopupOpen(true)
    hostSync.shareDrafts('segment', id, questions)
  }
  // Another host's batch: open the same popup here (only if no popup is open on this console).
  const openHostReview = ({ kind, batchId, questions }) => {
    if (!questions?.length) return
    if (kind === 'paste') {
      if (showTextQuestionPopup) return
      setTextBatchId(batchId)
      setTextPopupFromHost(true)
      setPendingTextQuestions(questions)
      setShowTextQuestionPopup(true)
    } else {
      if (showQuestionPopup) return
      setReviewBatchId(batchId)
      setPopupFromHost(true)
      setPendingQuestions(questions)
      setShowQuestionPopup(true)
      setIsPopupOpen(true)
    }
  }
  const closeHostReview = () => {
    setShowQuestionPopup(false)
    setIsPopupOpen(false)
    setPendingQuestions([])
    setPopupFromHost(false)
  }

  // Review log for generated questions. `meta` comes from the approval pop-up: { generated, batchId,
  // position }; `source` is which pop-up it came from. Approvals ride on POST /questions (the server
  // logs them with the stored question); rejections and skips are sent here, fire-and-forget.
  const reviewEntry = (question, meta, source) =>
    meta ? { ...meta, source, segmentIndex: question?.segmentIndex ?? null } : undefined
  const logReviews = (decision, items, source) => {
    const entries = items.filter((m) => m?.generated).map((m) => ({ ...reviewEntry(m.generated, m, source), decision }))
    logQuestionReviews(room?._id, entries)
  }

  const handleApproveQuestion = async (question, meta) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          review: reviewEntry(question, meta, 'segment')
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        // Emit to students via socket
        if (socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
        }
      }
    } catch (error) {
      console.error('Failed to save question:', error)
    }
  }

  // Question Bank popup actions. A launch claims its draft on the server (draftId), so the same question is
  // never launched twice; the popup reloads the bank after every action so its flags stay true.
  const handleBankLaunch = async (question, meta) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          draftId: question.draftId,
          review: reviewEntry(question, meta, 'bank')
        })
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) { loadBank(); return { ok: false, error: data.error || 'The question could not be launched' } }
      setGeneratedQuestions(prev => [data.question, ...prev])
      if (socket && isConnected) socket.emit('new_question', { roomCode: room.code, question: data.question })
      loadBank()
      return { ok: true }
    } catch (error) {
      console.error('[BANK] Launch failed:', error)
      return { ok: false, error: 'The question could not be launched. Check the connection and try again.' }
    }
  }
  const handleBankReject = async (draft) => {
    try {
      await rejectBankQuestion(room._id, draft._id)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error.message }
    } finally {
      loadBank()
    }
  }
  const handleBankRetry = async (segmentIndex) => {
    try { await retryBankBatch(room._id, segmentIndex) } catch (error) { showAlert(error.message, { title: "Couldn't retry", tone: 'warning' }) }
    loadBank()
  }
  // Ring class: the chime on every student's device (server: owner only, class chime on, once per 10 s).
  const ringClass = () => new Promise((resolve) => {
    if (!socket || !isConnected) return resolve({ ok: false, error: 'Not connected to the class' })
    socket.timeout(5000).emit('class:ring', { roomCode: room.code }, (err, res) => resolve(err ? { ok: false, error: 'No answer from the server, try again' } : res))
  })
  // D6: while the bank popup is open the video stays paused for the teacher and every student; closing it
  // resumes (live streams jump to the live edge). Closing also asks for the leaderboard update; the server
  // waits until a poll that is still running has ended.
  const openBank = () => {
    setShowBank(true)
    loadBank()
    if (isVideoMode && !room.endedAt) {
      ytPlayerRef.current?.pauseVideo?.()
      if (socket && room?.code) socket.emit('video:pause', { roomCode: room.code })
    }
  }
  const closeBank = () => {
    setShowBank(false)
    if (room.endedAt) return
    emitSegmentDone()
    if (isVideoMode) resumeTeacherVideo()
  }

  const handleRejectQuestion = (question, meta) => {
    if (meta) logReviews('rejected', [meta], 'segment')
    if (meta) hostSync.shareRejection(meta.batchId, meta.position)
  }

  // Handle approve from TextQuestionApprovalPopup (text-based questions)
  const handleTextQuestionApprove = async (question, meta) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: question.type,
          question: question.question,
          options: question.options,
          explanation: question.explanation,
          segmentIndex: question.segmentIndex,
          timeToAnswer: question.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: question.points || roomSettings.points || 100,
          status: 'approved',
          review: reviewEntry(question, meta, 'paste')
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        if (socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
        }
      }
    } catch (error) {
      console.error('Failed to save text question:', error)
    }
  }

  const handleTextQuestionReject = (question, meta) => {
    if (meta) logReviews('rejected', [meta], 'paste')
    if (meta) hostSync.shareRejection(meta.batchId, meta.position)
  }

  const handleTextQuestionClose = () => {
    setShowTextQuestionPopup(false)
    setPendingTextQuestions([])
    setTextPopupFromHost(false)
    // leaderboard fold fires via the pop-up-close watcher (textPopupWasOpenRef) on close
  }

  const handleCreateQuestion = async (questionData) => {
    try {
      const response = await fetch(`${API_URL}/questions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId: room._id,
          type: questionData.type,
          question: questionData.question,
          options: questionData.options,
          timeToAnswer: questionData.timeToAnswer || roomSettings.timeToAnswer || 30,
          points: questionData.points || roomSettings.points || 100,
          status: 'approved'
        })
      })

      if (response.ok) {
        const data = await response.json()
        setGeneratedQuestions(prev => [data.question, ...prev])

        // Emit to socket for students to receive (include roomCode)
        console.log('Emitting new_question event:', { roomCode: room.code, question: data.question })
        console.log('Socket connected:', !!socket, 'isConnected:', isConnected, 'isRoomJoined:', isRoomJoined)
        if (socket && isConnected) {
          socket.emit('new_question', {
            roomCode: room.code,
            question: data.question
          })
          console.log('new_question event emitted successfully')
        } else {
          console.error('Socket not available or not connected:', { socket: !!socket, isConnected })
        }
      } else {
        const errorData = await response.json()
        console.error('Failed to save question:', errorData)
        showAlert('Failed to save question: ' + (errorData.error || 'Unknown error'), { title: "Couldn't save the question" })
      }
    } catch (error) {
      console.error('Failed to create question:', error)
      showAlert('Failed to create the question. Please try again.', { title: "Couldn't create the question" })
    }
  }

  const formatTime = (seconds) => {
    const mins = Math.floor(seconds / 60)
    const secs = seconds % 60
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  // Re-fit the console row whenever what it shows changes (a timer appears, the bank count changes, the room ends).
  const pollLive = !!activeQuestion
  useLayoutEffect(() => { fitConsoleBar() }, [fitConsoleBar, isLoading, room?._id, isMobile, isCompact, isRecording, pollLive, questionTimeLeft > 0, isBankFlow, bankWaiting > 0, room?.endedAt, currentSegment > 9])

  if (isLoading) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)' }}>
        <Sidebar user={user} />
        <div style={{ flex: 1, marginLeft: 'var(--sidebar-width, 240px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{
              width: '48px',
              height: '48px',
              border: '4px solid var(--border-color)',
              borderTopColor: 'var(--accent)',
              borderRadius: '50%',
              animation: 'spin 1s linear infinite',
              margin: '0 auto 16px'
            }} />
            <p style={{ color: 'var(--text-secondary)' }}>Loading room...</p>
          </div>
        </div>
      </div>
    )
  }

  if (!room) {
    return (
      <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)' }}>
        <Sidebar user={user} />
        <div style={{ flex: 1, marginLeft: 'var(--sidebar-width, 240px)', padding: '32px' }}>
          <div style={{ background: 'var(--bg-card)', borderRadius: '16px', padding: '32px', textAlign: 'center' }}>
            <h2 style={{ color: 'var(--text-primary)' }}>{error || 'Room not found'}</h2>
            <button onClick={() => navigate('/teacher')} style={{
              marginTop: '16px',
              padding: '12px 24px',
              background: 'var(--accent-solid)',
              color: 'white',
              border: 'none',
              borderRadius: '10px',
              cursor: 'pointer'
            }}>
              Back to Dashboard
            </button>
          </div>
        </div>
      </div>
    )
  }

  const isEnded = !!room.endedAt
  // Co-hosts: the driver's transcript while another host is capturing
  const shownTranscript = othersDriving && !isRecording ? (hostSync.mirror?.text || '') : transcript

  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)', width: '100vw', maxWidth: '100vw', overflowX: 'hidden' }}>
      <Sidebar user={user} />

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', marginLeft: 'var(--sidebar-width, 240px)', minWidth: 0, maxWidth: 'calc(100vw - var(--sidebar-width, 240px))', overflowX: 'hidden' }}>
        <PageHeader isMobile={isMobile} icon={room.settings?.mode === 'video' ? Clapperboard : (room.settings?.mode === 'meeting' ? MonitorSpeaker : MicIcon)} eyebrow={room.endedAt ? 'Teacher console · ended' : 'Teacher console · live'} title={room.name} meta={
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <div data-tour="room-code" style={headerChip}>
              <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.1em', opacity: 0.75 }}>CODE</span>
              <span style={{ fontSize: 20, fontWeight: 800, letterSpacing: '0.16em' }}>{room.code}</span>
              <button onClick={copyRoomCode} disabled={isEnded} style={{
                padding: '3px 9px', borderRadius: 7, border: 'none', fontSize: 12, fontWeight: 700, color: 'white',
                background: copied ? '#10b981' : 'rgba(255,255,255,0.2)', cursor: isEnded ? 'not-allowed' : 'pointer', opacity: isEnded ? 0.6 : 1
              }}>
                {copied ? <><Ico as={Check} /> Copied</> : <><Ico as={Copy} /> Copy</>}
              </button>
            </div>
            {/* Live participant count, seeded on load, kept current by room:joined / room:left */}
            <div style={{ ...headerChip, padding: '6px 12px' }} aria-label={`${totalParticipants} joined`}>
              <Ico as={Users} /> <span style={{ fontSize: 18, fontWeight: 800 }}>{totalParticipants}</span> <span style={{ fontSize: 13, opacity: 0.85 }}>joined</span>
            </div>
            {isOwner && (
              <button type="button" data-tour="cohosts" onClick={() => setShowCohosts(true)}
                aria-label={`Co-hosts: ${cohostCounts.coHosts}${cohostCounts.requests ? `, ${cohostCounts.requests} asking to join` : ''}. Open to invite or manage`}
                title={isEnded ? 'Co-hosts of this room' : 'Invite or manage co-hosts'}
                style={{ ...headerChip, padding: '6px 12px', fontSize: 13, fontWeight: 700, cursor: 'pointer', position: 'relative' }}>
                <Ico as={UserPlus} /> Co-hosts · {cohostCounts.coHosts}
                {cohostCounts.requests > 0 && (
                  <span aria-hidden="true" style={{ marginLeft: 6, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9, background: '#ef4444', color: 'white', fontSize: 11, lineHeight: '18px', textAlign: 'center' }}>
                    {cohostCounts.requests}
                  </span>
                )}
              </button>
            )}
            {!isOwner && (
              <div style={{ ...headerChip, padding: '6px 12px', fontSize: 13, fontWeight: 700 }} title={`You co-host this room${room.teacher?.name ? ` with ${room.teacher.name}` : ''}. Only the owner can end it.`}>
                Co-host{room.teacher?.name ? <span style={{ fontWeight: 500, opacity: 0.85 }}>&nbsp;· owner {room.teacher.name}</span> : null}
              </div>
            )}
          </div>
        } />

        {/* Content */}
        <div style={{ flex: 1, padding: isMobile ? '16px' : '24px 32px', width: '100%', boxSizing: 'border-box', overflowX: 'hidden' }}>
          {error && (
            <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '12px', marginBottom: '16px', color: '#dc2626' }}>
              {error}
            </div>
          )}

          {/* Console action row: back + question tools on the left, timers + room controls on the right. It never
              wraps on a laptop: when it would overflow, labels step down (consoleBarRef effect), timers and End Room never
              shrink. On phones it may wrap. */}
          <div ref={consoleBarRef} className="console-bar" data-tier="full" data-compact={isCompact ? 'true' : 'false'} style={{
            display: 'flex',
            alignItems: 'center',
            gap: isCompact ? '8px' : '10px',
            flexWrap: isMobile ? 'wrap' : 'nowrap',
            background: 'var(--bg-card)',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--border-color)',
            boxShadow: 'var(--shadow-md)',
            padding: '12px 16px',
            marginBottom: '20px',
            maxWidth: '100%',
            boxSizing: 'border-box'
          }}>
            <button onClick={() => navigate('/teacher')} title="Back to dashboard" aria-label="Back to dashboard" style={consoleBtn({ bg: 'var(--nav-hover)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', square: true })}>
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
            <span aria-hidden="true" style={consoleDivider} />

            {/* Question Bank (Session Mode "Question Bank") */}
            {isBankFlow && (
              <button data-tour="question-bank" onClick={openBank} title="Question Bank" aria-label={`Question Bank${bankWaiting ? `, ${bankWaiting} waiting` : ''}`} style={consoleBtn({ bg: 'var(--accent-gradient)' })}>
                <Ico as={Library} />
                <span className="lbl-full">Question Bank</span><span className="lbl-short">Bank</span>
                {bankWaiting > 0 && <span style={consoleBadge}>{bankWaiting}</span>}
              </button>
            )}

            {!isEnded && (
              <button data-tour="paste-generate" onClick={() => { setPastedText(''); setShowTextToQuestions(true) }} title="Paste & Generate" aria-label="Paste & Generate" style={consoleBtn({ bg: 'var(--success-solid)' })}>
                <Ico as={FileText} />
                <span className="lbl-full">Paste & Generate</span><span className="lbl-short">Paste</span>
              </button>
            )}

            {!isEnded && (
              <button onClick={() => setShowCreateQuestion(true)} title="Create Q" aria-label="Create Q" style={consoleBtn({ bg: 'var(--accent-solid)' })}>
                <Ico as={PenLine} />
                <span className="lbl-full">Create Q</span><span className="lbl-short">Create Q</span>
              </button>
            )}

            <div style={{ flex: 1, minWidth: isMobile ? 0 : 8 }} />

            {/* Live poll timer (while a launched question is open) */}
            {activeQuestion && questionTimeLeft > 0 && (
              <div role="timer" aria-label={`Answer time left: ${questionTimeLeft} seconds`} style={consoleChip(questionTimeLeft <= 5 ? 'red' : 'green')}>
                <Ico as={Timer} /> Poll · <b style={{ fontSize: 16, animation: questionTimeLeft <= 5 ? 'pulse 0.5s infinite' : 'none' }}>{formatTime(questionTimeLeft)}</b>
              </div>
            )}
            {activeQuestion && questionTimeLeft === 0 && (
              <div style={consoleChip('red')}><Ico as={Timer} /> Time's up</div>
            )}

            {/* Segment timer (while capturing, and frozen while the mic is paused) */}
            {(isRecording || micPaused) && (
              <div role="timer" aria-label={`Segment ${currentSegment}, ${formatTime(segmentTimeLeft)} left${micPaused ? ', paused' : ''}`} style={consoleChip('red')}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: micPaused ? 'var(--text-secondary)' : '#ef4444', boxShadow: micPaused ? 'none' : '0 0 0 4px rgba(239,68,68,0.18)' }} />
                <span className="seg-full">Segment</span><span className="seg-short">Seg</span> {currentSegment} · <b style={{ fontSize: 16 }}>{formatTime(segmentTimeLeft)}</b>{micPaused && <span> · paused</span>}
              </div>
            )}

            {/* Co-hosts: another host is capturing; show their segment timer */}
            {!isRecording && !micPaused && othersDriving && hostSync.mirror?.timeLeft != null && (
              <div role="timer" aria-label={`${hostSync.holder?.name || 'Another host'} capturing, segment ${hostSync.mirror.segment ?? ''}, ${formatTime(Math.max(0, Math.round(hostSync.mirror.timeLeft)))} left`} style={consoleChip('red')}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: hostSync.mirror.paused ? 'var(--text-secondary)' : '#ef4444' }} />
                <span className="seg-full">Segment</span><span className="seg-short">Seg</span> {hostSync.mirror.segment ?? ''} · <b style={{ fontSize: 16 }}>{formatTime(Math.max(0, Math.round(hostSync.mirror.timeLeft)))}</b>{hostSync.mirror.paused && <span> · paused</span>}
              </div>
            )}

            {(isRecording || micPaused || activeQuestion || (othersDriving && hostSync.mirror?.timeLeft != null)) && <span aria-hidden="true" style={consoleDivider} />}

            {/* Chimes on/off for the whole class (teacher and every student) */}
            <span style={{ flexShrink: 0, display: 'inline-flex' }}>
              <SoundToggle
                enabled={classChimeOn}
                onToggle={toggleClassChime}
                labels={{ on: 'Class chime on — click to turn chimes off for everyone', off: 'Class chime off — click to turn chimes on for everyone' }}
              />
            </span>

            <CohostDialog open={showCohosts && isOwner} roomId={room._id} ended={isEnded} onClose={closeCohosts} onChange={setCohostCounts} />

            {/* Settings Dropdown */}
            <div style={{ position: 'relative', flexShrink: 0 }} ref={settingsRef}>
              <button data-tour="settings" onClick={() => setShowSettings(true)} title="Settings" aria-label="Settings" style={consoleBtn({ bg: 'var(--nav-hover)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' })}>
                <Ico as={Settings} /><span className="lbl-full">Settings</span>
              </button>

              <RoomSettingsModal
                isOpen={showSettings}
                onClose={() => setShowSettings(false)}
                settings={roomSettings}
                sessionModeLocked={isRecording || isPendingReview}
                onSave={async (newSettings) => {
                  // Persist only what this dialog changed (the server saves settings key by key), so a copy of
                  // the settings that is out of date in this tab can't overwrite another host's newer values.
                  const changed = changedSettings(roomSettings, newSettings)
                  setRoomSettings(newSettings)
                  if (!Object.keys(changed).length) { setShowSettings(false); return }
                  try {
                    await fetch(`${API_URL}/rooms/${room._id}`, {
                      method: 'PUT',
                      headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${token}`,
                        'X-Spandan-Tab': TAB_ID
                      },
                      body: JSON.stringify({ settings: changed })
                    })
                  } catch (err) {
                    console.error('Failed to save room settings:', err)
                  }
                  setShowSettings(false)
                }}
              />
            </div>

            {/* End Room Button */}
            {!isEnded && (
              <button data-tour="end-room" onClick={() => { if (isOwner) setShowEndConfirm(true) }} disabled={!isOwner} aria-disabled={!isOwner}
                title={isOwner ? 'End Room' : 'Only the room owner can end the room'} aria-label={isOwner ? 'End Room' : 'End Room (only the room owner can end the room)'}
                style={{ ...consoleBtn({ bg: '#ef4444', weight: 600 }), ...(isOwner ? {} : { opacity: 0.5, cursor: 'not-allowed' }) }}>
                <span className="end-ico"><Ico as={Power} /></span><span className="lbl-end">End Room</span>
              </button>
            )}
            <EndRoomDialog
              open={showEndConfirm && !isEnded && isOwner}
              participants={totalParticipants}
              ending={isEndingRoom}
              onCancel={closeEndConfirm}
              onConfirm={handleEndRoom}
            />
          </div>

          {/* Microphone and Transcription Row - 30/70 Split */}
          {/* No fixed height: a fixed 470 px row with overflowX hidden became a hidden vertical scroll box
              whenever a card was taller (video card; both cards wrapped at ~1100 px), clipping the card
              and letting Chrome scroll it as text arrived, which moved the mic button (test 2026-12-24, #8).
              The transcript card has the fixed height instead. */}
          <div style={{ display: 'flex', gap: '20px', marginBottom: '20px', flexWrap: 'wrap', overflowX: 'hidden' }}>
            {/* Microphone / Video Card */}
            <div style={{
              flex: isMobile ? '1 1 100%' : (isVideoMode ? '1 1 calc(60% - 10px)' : '1 1 calc(30% - 10px)'),
              minWidth: isMobile ? 0 : '280px',
              maxWidth: '100%',
              background: 'var(--bg-card)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-md)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
              boxSizing: 'border-box',
              overflow: 'hidden'
            }}>
              {/* Video player (video mode) */}
              {isVideoMode && (
                <div style={{ width: '100%' }}>
                  {/* Editable YouTube link (live or normal) */}
                  <div style={{ marginBottom: '10px' }}>
                    {!editingLink ? (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ flex: 1, minWidth: 0, fontSize: '12px', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {roomSettings.videoUrl || 'No link set'}
                        </span>
                        <button
                          onClick={() => { setLinkDraft(roomSettings.videoUrl || ''); setLinkError(''); setEditingLink(true) }}
                          disabled={isEnded}
                          style={{
                            padding: '5px 12px', fontSize: '12px', fontWeight: 600,
                            background: 'transparent', color: 'var(--accent)',
                            border: '1px solid var(--accent)', borderRadius: 'var(--radius)',
                            cursor: isEnded ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap'
                          }}
                        >
                          Edit link
                        </button>
                      </div>
                    ) : (
                      <div>
                        <input
                          type="text"
                          value={linkDraft}
                          onChange={(e) => { setLinkDraft(e.target.value); if (linkError) setLinkError('') }}
                          placeholder="Paste YouTube live or video link"
                          autoFocus
                          style={{
                            width: '100%', padding: '9px 12px', fontSize: '13px',
                            border: '1px solid var(--border)', borderRadius: 'var(--radius)', boxSizing: 'border-box'
                          }}
                        />
                        {linkError && (
                          <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#dc2626' }}>{linkError}</p>
                        )}
                        {videoSessionActive && (
                          <p style={{ margin: '6px 0 0', fontSize: '12px', color: '#b45309' }}>
                            A capture session is active — changing the link reloads the player.
                          </p>
                        )}
                        <div style={{ display: 'flex', gap: '8px', marginTop: '8px' }}>
                          <button
                            onClick={saveVideoLink}
                            disabled={linkSaving || !isValidYouTube(linkDraft)}
                            style={{
                              padding: '7px 16px', fontSize: '12px', fontWeight: 600,
                              background: (linkSaving || !isValidYouTube(linkDraft)) ? '#9ca3af' : 'var(--accent-gradient)',
                              color: '#fff', border: 'none', borderRadius: 'var(--radius)',
                              cursor: (linkSaving || !isValidYouTube(linkDraft)) ? 'not-allowed' : 'pointer'
                            }}
                          >
                            {linkSaving ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            onClick={() => { setEditingLink(false); setLinkError('') }}
                            disabled={linkSaving}
                            style={{
                              padding: '7px 16px', fontSize: '12px', fontWeight: 600,
                              background: 'transparent', color: 'var(--text-secondary)',
                              border: '1px solid var(--border)', borderRadius: 'var(--radius)', cursor: 'pointer'
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {isLiveStream && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                      <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'blink 1s infinite' }} />
                      <span style={{ fontSize: '12px', color: '#ef4444', fontWeight: 700, letterSpacing: '0.03em' }}>LIVE</span>
                    </div>
                  )}
                  {videoId ? (
                    <YouTubeVideo
                      videoId={videoId}
                      controls={true}
                      playerRef={ytPlayerRef}
                      onPlay={handleVideoPlay}
                      onPause={handleVideoPause}
                      onEnd={handleVideoPause}
                      onLiveStatus={handleLiveStatus}
                    />
                  ) : (
                    <div style={{ padding: '20px', textAlign: 'center', color: '#dc2626', fontSize: '13px' }}>
                      Invalid YouTube link for this room.
                    </div>
                  )}
                  {videoId && !videoSessionActive && (
                    <button
                      data-tour="start-capture"
                      onClick={beginVideoSession}
                      disabled={isEnded}
                      style={{
                        width: '100%',
                        marginTop: '12px',
                        padding: '11px 16px',
                        background: isEnded ? '#9ca3af' : 'var(--accent-gradient)',
                        color: '#fff',
                        border: 'none',
                        borderRadius: 'var(--radius)',
                        fontSize: '13px',
                        fontWeight: 600,
                        cursor: isEnded ? 'not-allowed' : 'pointer'
                      }}
                    >
                      Share this tab's audio
                    </button>
                  )}
                  <p style={{ margin: '10px 0 0', fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
                    {videoSessionActive
                      ? (isTranscribing ? 'Listening to tab audio...' : 'Ready, press play to capture.')
                      : 'Share this tab’s audio, then play the video to capture the lecture.'}
                    {'  '}{modelStatus}
                    <TranscriptionEngineNote />
                  </p>
                </div>
              )}

              {/* Meeting capture (meeting mode): share the meeting's tab, optional moderator mic */}
              {isMeetingMode && (
                <div style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px' }}>
                  {!videoSessionActive ? (
                    <>
                      <span aria-hidden="true" style={{ width: '64px', height: '64px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--accent)', background: 'color-mix(in srgb, var(--accent) 12%, transparent)' }}>
                        <MonitorSpeaker size={30} />
                      </span>
                      <ol style={{ margin: 0, paddingLeft: '18px', fontSize: '12px', color: 'var(--text-secondary)', lineHeight: 1.6, alignSelf: 'stretch' }}>
                        <li>Open the meeting (Webex, Meet, Zoom) in another Chrome or Edge tab.</li>
                        <li>Click <strong>Share meeting tab</strong> and pick that tab.</li>
                        <li>Keep <strong>Also share tab audio</strong> on.</li>
                      </ol>
                      <button
                        data-tour="start-capture"
                        onClick={beginMeetingSession}
                        disabled={isEnded}
                        style={{
                          width: '100%', padding: '11px 16px',
                          background: isEnded ? '#9ca3af' : 'var(--accent-gradient)',
                          color: '#fff', border: 'none', borderRadius: 'var(--radius)',
                          fontSize: '13px', fontWeight: 600, cursor: isEnded ? 'not-allowed' : 'pointer'
                        }}
                      >
                        Share meeting tab
                      </button>
                    </>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 12px', background: isTranscribing ? 'rgba(239, 68, 68, 0.1)' : 'color-mix(in srgb, var(--text-secondary) 10%, transparent)', borderRadius: '20px' }}>
                        <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: isTranscribing ? '#ef4444' : 'var(--text-secondary)', animation: isTranscribing ? 'blink 1s infinite' : 'none' }} />
                        <span style={{ fontSize: '12px', color: isTranscribing ? '#ef4444' : 'var(--text-secondary)', fontWeight: '600' }}>
                          {isTranscribing ? 'LIVE · meeting audio' : (isPendingReview ? 'Paused for review' : 'Paused')}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
                        <button
                          onClick={isTranscribing ? handleVideoPause : handleVideoPlay}
                          disabled={isEnded || isPendingReview}
                          style={{
                            flex: 1, padding: '9px 10px', fontSize: '12px', fontWeight: 600,
                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                            background: 'transparent', color: 'var(--accent)', border: '1px solid var(--accent)', borderRadius: 'var(--radius)',
                            cursor: (isEnded || isPendingReview) ? 'not-allowed' : 'pointer', opacity: (isEnded || isPendingReview) ? 0.5 : 1
                          }}
                        >
                          {isTranscribing ? <><Pause size={14} /> Pause listening</> : <><Play size={14} /> Resume listening</>}
                        </button>
                        <button
                          onClick={() => endMeetingSession()}
                          style={{
                            flex: 1, padding: '9px 10px', fontSize: '12px', fontWeight: 600,
                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                            background: 'transparent', color: '#dc2626', border: '1px solid #dc2626', borderRadius: 'var(--radius)', cursor: 'pointer'
                          }}
                        >
                          <Square size={13} /> Stop sharing
                        </button>
                      </div>
                      <button
                        role="switch"
                        aria-checked={meetingMicOn}
                        onClick={toggleMeetingMic}
                        disabled={isEnded || meetingMicBusy}
                        style={{
                          width: '100%', padding: '9px 12px', fontSize: '12px', fontWeight: 600,
                          display: 'flex', alignItems: 'center', gap: '8px',
                          background: meetingMicOn ? 'color-mix(in srgb, #10b981 12%, transparent)' : 'var(--bg-primary)',
                          color: meetingMicOn ? '#059669' : 'var(--text-secondary)',
                          border: `1px solid ${meetingMicOn ? '#10b981' : 'var(--border-color)'}`, borderRadius: 'var(--radius)',
                          cursor: (isEnded || meetingMicBusy) ? 'not-allowed' : 'pointer'
                        }}
                      >
                        {meetingMicOn ? <MicIcon size={15} /> : <MicOff size={15} />}
                        <span style={{ flex: 1, textAlign: 'left' }}>Include my mic</span>
                        <span>{meetingMicBusy ? '…' : (meetingMicOn ? 'On' : 'Off')}</span>
                      </button>
                      {meetingMicOn && (
                        <p style={{ margin: 0, fontSize: '11.5px', color: '#b45309', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Headphones size={13} /> Use headphones to avoid echo. Muting in the meeting does not mute Spandan.
                        </p>
                      )}
                    </>
                  )}
                  <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
                    {modelStatus}
                    <TranscriptionEngineNote />
                  </p>
                </div>
              )}

              {/* Mic controls (normal mode) */}
              {!isVideoMode && !isMeetingMode && (
              <>
              {/* Mic Button */}
              <button data-tour="start-capture"
                onClick={toggleRecording}
                disabled={isEnded}
                aria-label={isRecording ? 'Stop recording' : (micPaused ? 'Resume recording' : 'Start recording')}
                style={{
                  width: '80px',
                  height: '80px',
                  borderRadius: '50%',
                  background: isEnded
                    ? 'linear-gradient(135deg, #6b7280, #9ca3af)'
                    : (isRecording
                        ? 'linear-gradient(135deg, #dc2626, #ef4444)'
                        : 'linear-gradient(135deg, #10b981, #059669)'),
                  color: 'white',
                  border: 'none',
                  cursor: isEnded ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '32px',
                  boxShadow: isRecording
                    ? '0 0 30px rgba(239, 68, 68, 0.5)'
                    : '0 8px 25px rgba(16, 185, 129, 0.4)',
                  transform: isRecording ? 'scale(1.05)' : 'scale(1)',
                  transition: 'all 0.3s ease'
                }}
              >
                {isRecording ? (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="white">
                    <rect x="6" y="6" width="12" height="12" rx="2"/>
                  </svg>
                ) : (
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/>
                    <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                    <line x1="12" x2="12" y1="19" y2="22"/>
                  </svg>
                )}
              </button>

              {/* Status Text */}
              <div style={{ textAlign: 'center' }}>
                <p style={{ margin: 0, fontSize: '16px', fontWeight: '600', color: isRecording ? '#ef4444' : 'var(--text-primary)' }}>
                  {isTranscribing ? 'Listening...' : (isRecording ? 'Recording...' : (micPaused ? 'Resume Recording' : 'Start Recording'))}
                </p>
                <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {modelStatus}
                  <TranscriptionEngineNote />
                </p>
              </div>

              {/* Live indicator */}
              {isRecording && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '6px 12px',
                  background: 'rgba(239, 68, 68, 0.1)',
                  borderRadius: '20px'
                }}>
                  <div style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'blink 1s infinite' }} />
                  <span style={{ fontSize: '12px', color: '#ef4444', fontWeight: '500' }}>LIVE</span>
                </div>
              )}
              </>
              )}

              {/* Settings summary below the mic: one plain line, Change opens Settings */}
              <div data-testid="settings-summary" style={{
                width: '100%',
                background: 'var(--bg-primary)',
                borderRadius: '10px',
                padding: '10px 12px',
                fontSize: '13px',
                lineHeight: 1.45,
                textAlign: 'center'
              }}>
                <div style={{ color: 'var(--text-primary)', fontWeight: '600' }}>
                  {settingsSummary(roomSettings)}{' · '}
                  <button type="button" onClick={() => setShowSettings(true)} style={{
                    background: 'none', border: 'none', padding: 0, font: 'inherit', fontWeight: '700',
                    color: 'var(--accent)', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: '2px'
                  }}>Change</button>
                </div>
                <div style={{ marginTop: '2px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {settingsDetails(roomSettings)}
                </div>
              </div>
            </div>

            {/* Transcription Card */}
            <div data-tour="transcript" style={{
              flex: isMobile ? '1 1 100%' : (isVideoMode ? '1 1 calc(40% - 10px)' : '1 1 calc(70% - 10px)'),
              minWidth: isMobile ? 0 : '300px',
              maxWidth: '100%',
              // Desktop: at least 470 px, and as tall as the card next to it (the video card is taller),
              // stretched by the row. Its text box does not grow it (contain: size below).
              minHeight: isMobile ? '260px' : '470px',
              background: 'var(--bg-card)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--border-color)',
              boxShadow: 'var(--shadow-md)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              boxSizing: 'border-box'
            }}>
              <div style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '8px',
                flexWrap: 'wrap',
                marginBottom: '12px',
                paddingBottom: '12px',
                borderBottom: '1px solid var(--border-color)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                  <span style={{ fontSize: '18px', display: 'inline-flex', color: 'var(--accent)' }}><MicIcon size={18} aria-hidden="true" /></span>
                  <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                    Current Segment Transcription
                  </span>
                  {isTranscribing && (
                    <div style={{ padding: '2px 8px', background: '#fef2f2', borderRadius: '10px', fontSize: '10px', color: '#ef4444', fontWeight: '600' }}>
                      LIVE
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {transcript && (
                    <button onClick={clearTranscript} style={{
                      padding: '4px 12px',
                      background: 'transparent',
                      border: '1px solid var(--border-color)',
                      borderRadius: '6px',
                      fontSize: '12px',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}>
                      <Ico as={X} /> Clear
                    </button>
                  )}
                  {/* Question Bank mode: off (every segment's questions already go to the bank, and its review popup
                      would reset the running segment's text). aria-disabled, not disabled, so the hover text shows. */}
                  <button
                    onClick={isBankFlow ? undefined : handleManualGenerateQuestions}
                    disabled={!isBankFlow && (isGeneratingQuestions || isMultiAgentGenerating || (!transcript && !segmentTranscript) || !generateQEnabled)}
                    aria-disabled={isBankFlow || undefined}
                    title={isBankFlow ? 'Not needed in Question Bank mode: every segment\'s questions go to the bank automatically' : undefined}
                    style={{
                      padding: '4px 12px',
                      background: 'var(--accent-solid)',
                      color: 'white',
                      border: 'none',
                      borderRadius: '6px',
                      fontSize: '12px',
                      fontWeight: '500',
                      cursor: isBankFlow || isGeneratingQuestions || isMultiAgentGenerating || (!transcript && !segmentTranscript) || !generateQEnabled ? 'not-allowed' : 'pointer',
                      opacity: isBankFlow || isGeneratingQuestions || isMultiAgentGenerating || (!transcript && !segmentTranscript) || !generateQEnabled ? 0.6 : 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}
                  >
                    {isGeneratingQuestions ? <><Ico as={Hourglass} /> Generating...</> : <><Ico as={RefreshCw} /> Generate Q</>}
                  </button>
                </div>
              </div>
              {isBankFlow && (
                <p data-testid="bank-genq-hint" style={{ margin: '-4px 0 10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  Question Bank mode: each segment's questions go to the Question Bank automatically, so Generate Q is off.
                </p>
              )}

              {othersDriving && !isEnded && (
                <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '8px 12px', marginBottom: 10, borderRadius: 8, background: 'var(--nav-hover)', border: '1px solid var(--border-color)', fontSize: 13, color: 'var(--text-primary)' }}>
                  <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: '#ef4444' }} />
                  <span><b>Capturing: {hostSync.holder?.name || 'another host'}</b>. You see their live transcript.</span>
                  <button type="button" onClick={() => (isMeetingMode ? beginMeetingSession() : isVideoMode ? beginVideoSession() : toggleRecording())}
                    style={{ marginLeft: 'auto', padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border-color)', background: 'var(--card-bg)', color: 'var(--text-primary)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                    Take over
                  </button>
                </div>
              )}
              <div ref={transcriptRef} style={{
                flex: 1,
                fontSize: '15px',
                lineHeight: '1.8',
                color: shownTranscript ? 'var(--text-primary)' : 'var(--text-secondary)',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                // A long transcript scrolls INSIDE this box. Desktop: the box takes what is left of the
                // card and its text never sizes the card (contain: size), so the row never grows with it.
                maxHeight: isMobile ? '220px' : undefined,
                minHeight: 0,
                contain: isMobile ? undefined : 'size',
                overflowY: 'auto'
              }}>
                {shownTranscript ? shownTranscript : (
                  <span style={{ fontStyle: 'italic' }}>
                    Click the microphone to start real-time transcription.
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Third Row - Session Questions (flex) + Leaderboard (flex) */}
          <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap', width: '100%', overflowX: 'hidden', boxSizing: 'border-box' }}>
            {/* Session Questions - flexible width */}
            <div style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(70% - 10px)', minWidth: isMobile ? 0 : '300px', maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', padding: '20px', boxSizing: 'border-box', overflow: 'hidden' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
              <span style={{ fontSize: '20px', display: 'inline-flex', color: 'var(--accent)' }}><FileText size={20} aria-hidden="true" /></span>
              <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                Questions in this room
              </span>
              {generatedQuestions.length > 0 && (
                <span style={{
                  padding: '2px 10px',
                  background: 'var(--tint-success-bg)',
                  color: 'var(--tint-success-fg)',
                  borderRadius: '12px',
                  fontSize: '12px',
                  fontWeight: '600'
                }}>
                  {generatedQuestions.length}
                </span>
              )}
            </div>

            {generatedQuestions.length > 0 ? (
              <div style={{ position: 'relative' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '60vh', overflowY: 'auto', paddingRight: '4px' }}>
                {generatedQuestions.map((q, index) => (
                  <div key={q._id || index} style={{
                    padding: '14px 16px',
                    background: 'var(--bg-primary)',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: '12px'
                  }}>
                    <span style={{
                      width: '28px',
                      height: '28px',
                      borderRadius: '50%',
                      background: 'var(--accent-solid)',
                      color: 'white',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '12px',
                      fontWeight: '600',
                      flexShrink: 0
                    }}>
                      {index + 1}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '6px' }}>
                        <span style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '10px',
                          fontWeight: '600',
                          background: q.type === 'MCQ' ? 'color-mix(in srgb, var(--accent) 13%, transparent)' : q.type === 'TF' ? '#10b98120' : '#8b5cf620',
                          color: q.type === 'MCQ' ? 'var(--accent)' : q.type === 'TF' ? '#10b982' : '#8b5cf6'
                        }}>
                          {q.type}
                        </span>
                        <span style={{
                          padding: '2px 8px',
                          borderRadius: '4px',
                          fontSize: '10px',
                          fontWeight: '600',
                          background: 'var(--tint-warn-bg)',
                          color: 'var(--tint-warn-fg)'
                        }}>
                          {q.points || 100} pts
                        </span>
                      </div>
                      <p style={{ margin: '0 0 12px 0', fontSize: '14px', color: 'var(--text-primary)', lineHeight: '1.5', fontWeight: '500' }}>
                        {q.question}
                      </p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                        {(q.options || []).map((opt, optIdx) => {
                          const letter = String.fromCharCode(65 + optIdx)
                          return (
                            <div key={optIdx} style={{
                              padding: '8px 12px',
                              background: opt.isCorrect ? 'var(--tint-success-bg)' : 'var(--bg-secondary)',
                              border: `2px solid ${opt.isCorrect ? 'var(--tint-success-border)' : 'var(--border-color)'}`,
                              borderRadius: '6px',
                              display: 'flex',
                              alignItems: 'center',
                              gap: '8px',
                              fontSize: '13px',
                              color: opt.isCorrect ? 'var(--tint-success-fg)' : 'var(--text-primary)'
                            }}>
                              <span style={{
                                width: '22px',
                                height: '22px',
                                borderRadius: '50%',
                                background: opt.isCorrect ? '#059669' : 'var(--border-color)',
                                color: 'white',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '11px',
                                fontWeight: '700',
                                flexShrink: 0
                              }}>
                                {letter}
                              </span>
                              <span style={{ fontWeight: opt.isCorrect ? '600' : '400' }}>
                                {opt.text}
                              </span>
                              {opt.isCorrect && (
                                <span style={{ marginLeft: 'auto', fontSize: '12px', display: 'inline-flex' }}><Check size={14} strokeWidth={2.75} aria-label="Correct" /></span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '4px', marginLeft: '8px' }}>
                      <span style={{
                        padding: '4px 10px',
                        borderRadius: '6px',
                        fontSize: '11px',
                        fontWeight: '600',
                        background: (answerCounts[q._id] || 0) > 0 ? 'var(--tint-success-bg)' : 'var(--tint-warn-bg)',
                        color: (answerCounts[q._id] || 0) > 0 ? 'var(--tint-success-fg)' : 'var(--tint-warn-fg)'
                      }}>
                        {answerCounts[q._id] || 0}/{totalParticipants}
                      </span>
                      <span style={{ fontSize: '10px', color: 'var(--text-secondary)' }}>answered</span>
                    </div>
                  </div>
                ))}
              </div>
              {generatedQuestions.length > 6 && (
                <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '36px', background: 'linear-gradient(to bottom, rgba(var(--bg-card-rgb), 0), rgba(var(--bg-card-rgb), 1))', pointerEvents: 'none', borderRadius: '0 0 10px 10px' }} />
              )}
              </div>
            ) : (
              <div style={{
                textAlign: 'center',
                padding: '32px',
                color: 'var(--text-secondary)',
                fontSize: '13px'
              }}>
                No questions generated yet. Start recording to auto-generate questions.
              </div>
            )}
            </div>
            {/* Leaderboard - flexible width */}
            <div style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(30% - 10px)', minWidth: isMobile ? 0 : '280px', maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-md)', padding: '20px', boxSizing: 'border-box', overflow: 'hidden' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                <span style={{ fontSize: '20px', display: 'inline-flex', color: '#f59e0b' }}><Trophy size={20} aria-hidden="true" /></span>
                <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
                  Leaderboard
                </span>
              </div>
              <ErrorBoundary message="Leaderboard unavailable">
                <Leaderboard roomId={room?._id} token={token} socket={socket} />
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </div>

      {/* Question Bank Popup (Session Mode "Question Bank") */}
      {showBank && (
        <QuestionBankPopup
          segments={bankSegments}
          loading={bankLoading}
          readOnly={isEnded}
          onClose={closeBank}
          onLaunch={handleBankLaunch}
          onReject={handleBankReject}
          onRetry={handleBankRetry}
          onRing={ringClass}
          classChimeOn={classChimeOn}
          defaults={{ timeToAnswer: roomSettings.timeToAnswer, points: roomSettings.points }}
        />
      )}

      {/* Question Approval Popup */}
      {showQuestionPopup && pendingQuestions.length > 0 && (
        <QuestionApprovalPopup
          questions={pendingQuestions}
          batchId={reviewBatchId}
          remoteStatus={reviewBatchId ? remoteDecisions[reviewBatchId] : null}
          onApprove={handleApproveQuestion}
          onReject={handleRejectQuestion}
          onSkip={popupFromHost ? undefined : (items) => logReviews('skipped', items, 'segment')} // the generating host logs skips
          onComplete={() => {
            if (popupFromHost) { closeHostReview(); return } // capture belongs to the host who generated it
            // All questions reviewed - close popup and resume for next segment
            setShowQuestionPopup(false)
            setIsPopupOpen(false)
            setPendingQuestions([])

            // Clear segment transcript for fresh start
            setSegmentTranscript('')
            segmentTranscriptRef.current = ''
            finalTranscriptRef.current = ''

            // Reset pending review flag
            setIsPendingReview(false)
            setGenerateQEnabled(true)

            // Reset segment timer
            setSegmentTimeLeft(roomSettings.segmentTime * 60)

            // Resume recording for next segment
            startRecording({ resetSegment: false })
            if (isVideoMode) resumeTeacherVideo() // resume the video (live: jump to live edge) after review
            // leaderboard fold fires via the pop-up-close watcher (approvalPopupWasOpenRef) on close

            // Timer will auto-start via the useEffect since isPendingReview is now false
          }}
          onClose={() => {
            if (popupFromHost) { closeHostReview(); return }
            // Teacher manually closed popup - same as complete for next segment
            setShowQuestionPopup(false)
            setIsPopupOpen(false)
            setPendingQuestions([])
            setSegmentTranscript('')
            segmentTranscriptRef.current = ''
            finalTranscriptRef.current = ''
            setIsPendingReview(false)
            setGenerateQEnabled(true)
            setSegmentTimeLeft(roomSettings.segmentTime * 60)
            startRecording({ resetSegment: false })
            if (isVideoMode) resumeTeacherVideo() // resume the video (live: jump to live edge) after review
            // leaderboard fold fires via the pop-up-close watcher (approvalPopupWasOpenRef) on close
          }}
        />
      )}

      {/* Create Question Overlay */}
      {showCreateQuestion && (
        <CreateQuestionOverlay
          isOpen={showCreateQuestion}
          onClose={() => setShowCreateQuestion(false)}
          onLaunch={handleCreateQuestion}
          onRing={isBankFlow ? ringClass : null}
          classChimeOn={classChimeOn}
        />
      )}

      {/* Text to Questions Popup */}
      {showTextToQuestions && (
        <TextToQuestionsPopup
          isOpen={showTextToQuestions}
          onClose={() => setShowTextToQuestions(false)}
          onGenerate={handleTextToQuestionsGenerate}
          roomSettings={roomSettings}
          isGenerating={isGeneratingFromText}
          initialText={pastedText}
        />
      )}

      {/* Generating Questions Popup */}
      {showGeneratingPopup && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 3000
        }}>
          <div style={{
            background: 'var(--bg-card)',
            borderRadius: '20px',
            padding: '32px',
            textAlign: 'center',
            minWidth: '280px',
            boxShadow: '0 25px 80px rgba(0,0,0,0.4)',
            border: '1px solid var(--border-color)'
          }}>
            <div style={{
              fontSize: '48px',
              marginBottom: '16px',
              animation: 'spin 1s linear infinite',
              display: 'inline-flex', color: 'var(--accent)'
            }}><LoaderCircle size={48} aria-hidden="true" /></div>
            <h3 style={{
              margin: '0 0 8px',
              color: 'var(--text-primary)',
              fontSize: '18px',
              fontWeight: '600'
            }}>Generating Questions...</h3>
            <p style={{
              margin: 0,
              color: 'var(--text-secondary)',
              fontSize: '14px'
            }}>Please wait while AI creates your questions</p>
          </div>
        </div>
      )}

      {/* Text Question Approval Popup (for pasted text questions) */}
      {showTextQuestionPopup && pendingTextQuestions.length > 0 && (
        <TextQuestionApprovalPopup
          questions={pendingTextQuestions}
          batchId={textBatchId}
          remoteStatus={textBatchId ? remoteDecisions[textBatchId] : null}
          onApprove={handleTextQuestionApprove}
          onReject={handleTextQuestionReject}
          onSkip={textPopupFromHost ? undefined : (items) => logReviews('skipped', items, 'paste')}
          onClose={handleTextQuestionClose}
          onNext={handleTextQuestionClose}
          isLast={true}
          onRing={isBankFlow ? ringClass : null}
          classChimeOn={classChimeOn}
        />
      )}

      {/* Multi-Agent Question Comparison Popup */}
      {showMultiAgentPopup && multiAgentResults && (
        <MultiAgentQuestionPopup
          agentResults={multiAgentResults}
          evaluatorResults={evaluatorResults}
          providerNotes={providerNotes}
          transcriptInfo={multiAgentTranscriptInfo}
          launchMode={roomSettings.launchMode || 'manual'}
          onApprove={handleMultiAgentApprove}
          onClose={() => {
            setShowMultiAgentPopup(false)
            setMultiAgentResults(null)
            setEvaluatorResults([])
            setMultiAgentTranscriptInfo(null)
            setIsPopupOpen(false)
            setIsPendingReview(false)
            setGenerateQEnabled(true)
          }}
          onRegenerate={async () => {
            // Replay the request that produced these results (same text + same type override),
            // so a Paste regenerate stays on the pasted text and its MCQ/TF mode.
            const last = lastMultiAgentRequestRef.current
            const textToUse = last?.text || pastedText || segmentTranscript.trim() || transcript.trim()
            if (!textToUse || textToUse.length < 20) {
              alert('Transcript is too short to regenerate questions.')
              return
            }
            try {
              // Don't null out results — the popup stays visible with isRegenerating=true
              // handleMultiAgentGenerate will replace results atomically when done
              await handleMultiAgentGenerate(textToUse, 'regenerate', last?.typeMixOverride || null)
            } catch (error) {
              alert('Regeneration failed: ' + error.message)
            }
          }}
          isRegenerating={isMultiAgentGenerating}
          roomSettings={roomSettings}
        />
      )}

      <style>{`
        @keyframes blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
        @keyframes pulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.1); }
        }
      `}</style>
    </div>
  )
}

export default RoomDetailPage
