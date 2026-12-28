import React, { useState, useEffect, useRef, useMemo } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import useSocketStore from '../stores/socketStore'
import useRoomStore from '../stores/roomStore'
import Sidebar from '../components/Sidebar'
import { PageHeader } from '../components/AppUI'
import Leaderboard from '../components/Leaderboard'
import ErrorBoundary from '../components/ErrorBoundary'
import SoundToggle from '../components/SoundToggle'
import YouTubeVideo, { extractYouTubeId } from '../components/YouTubeVideo'
import LiveCaptionsBar, { SUBTITLE_LANGUAGE_OPTIONS } from '../components/LiveCaptionsBar'
import KeyTopicsPanel, { filterTopicsByPlaybackTime } from '../components/KeyTopicsPanel'
import { setSubtitleLanguage, getVideoCaptions, getRoomTopics } from '../services/transcriptService'
import useIsMobile from '../hooks/useIsMobile'
import { API_URL } from '../config.js'
import { installUnlockOnInteraction, playStudentQuestion, unlockAudio } from '../lib/sounds'
import { Bell, Check, CircleCheck, Clapperboard, ClipboardList, Hourglass, Lightbulb, Mic, MonitorSpeaker, TriangleAlert, Trophy, X } from 'lucide-react'
import { Ico } from '../components/icons'

// Spread the ~N students' navigation to the results page over this window (ms). When a big room
// ends, all students receive room:ended at once; without a spread they'd all hit the results
// endpoints in the same instant (the end-session "results stampede"). Each student waits a random
// delay in [0, this) before navigating. Scoring is unaffected — the session is already over.
const RESULTS_NAV_JITTER_MS = 4000

function StudentRoomPage() {
  const { roomCode } = useParams()
  const navigate = useNavigate()
  const { user, token, logout } = useAuthStore()
  const { socket, isConnected, joinRoom, leaveRoom } = useSocketStore()
  const { joinRoomByCode, setAuthToken } = useRoomStore()
  const isMobile = useIsMobile()

  const [room, setRoom] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [currentQuestion, setCurrentQuestion] = useState(null)
  const [selectedOptions, setSelectedOptions] = useState([]) // Array for MSQ support
  const [submitted, setSubmitted] = useState(false)
  const [hasAnsweredPoll, setHasAnsweredPoll] = useState(false) // Track if student has answered at least one poll
  const [timeLeft, setTimeLeft] = useState(0)
  const [results, setResults] = useState(null)
  // Past responses loaded from MongoDB - no sessionStorage needed
  const [pastResponses, setPastResponses] = useState([])
  const [sessionEnded, setSessionEnded] = useState(false) // room ended → show interstitial while we stagger navigation
  const timerIntervalRef = useRef(null)
  const resultsNavTimerRef = useRef(null)

  // Video mode: students watch independently (pause + rewind allowed, no forward-seek), and the
  // player pauses locally while a question is live.
  const isVideoMode = room?.settings?.mode === 'video'
  const videoId = isVideoMode ? extractYouTubeId(room?.settings?.videoUrl) : null
  const studentPlayerRef = useRef(null)
  const teacherVideoTimeRef = useRef(null) // { time, playing, at } — teacher position for the forward-seek ceiling
  const capSuppressUntilRef = useRef(0) // performance.now() until which the forward cap is suspended (post-poll live-edge resume)
  const [isLiveStream, setIsLiveStream] = useState(false)
  // True while the teacher's question-approval popup is open. The student video stays paused for the
  // WHOLE popup window (across every question the teacher launches from it), not just per-question.
  const [teacherVideoPaused, setTeacherVideoPaused] = useState(false)
  // True when a "question time" chime could not play because the browser has not seen a user gesture on
  // this page yet (e.g. after a reload). Shows a one-tap "Enable sound" button; cleared once sound works.
  const [soundBlocked, setSoundBlocked] = useState(false)
  // Teacher's class-wide chime switch. Off = this student's bell is locked off (their own choice is kept).
  const [classChimeOn, setClassChimeOn] = useState(true)
  const classChimeRef = useRef(true)
  const applyClassChime = (on) => { classChimeRef.current = on; setClassChimeOn(on) }
  // One-time hint for new students (per device). Dismissed with ✕; never shown again on this browser.
  const [showHint, setShowHint] = useState(() => { try { return localStorage.getItem('spandan.studentHintSeen') !== '1' } catch (e) { return true } })
  const dismissHint = () => { setShowHint(false); try { localStorage.setItem('spandan.studentHintSeen', '1') } catch (e) { /* ignore */ } }

  // Live translated subtitles (per device in localStorage, off by default, display-only)
  const [subtitleLang, setSubtitleLangState] = useState(() => {
    try {
      const saved = localStorage.getItem('spandan.subtitleLang')
      return SUBTITLE_LANGUAGE_OPTIONS.some(o => o.code === saved) ? saved : 'off'
    } catch { return 'off' }
  })
  const subtitleLangRef = useRef(subtitleLang)
  subtitleLangRef.current = subtitleLang
  const [subtitleSize, setSubtitleSizeState] = useState(() => {
    try {
      const saved = localStorage.getItem('spandan.subtitleSize')
      return ['small', 'medium', 'large'].includes(saved) ? saved : 'medium'
    } catch { return 'medium' }
  })
  const [showOriginalCaption, setShowOriginalCaptionState] = useState(() => {
    try { return localStorage.getItem('spandan.subtitleOriginal') === '1' } catch { return false }
  })
  const [captions, setCaptions] = useState([])
  const [videoCues, setVideoCues] = useState([])
  const [captionStatus, setCaptionStatus] = useState('waiting') // 'waiting' | 'on' | 'unavailable'
  const [roomSocketJoined, setRoomSocketJoined] = useState(false)

  const handleSubtitleLangChange = (nextLang) => {
    setSubtitleLangState(nextLang)
    subtitleLangRef.current = nextLang
    setCaptions([])
    setVideoCues([])
    setCaptionStatus('waiting')
    try { localStorage.setItem('spandan.subtitleLang', nextLang) } catch { /* ignore */ }
    if (room?._id && roomSocketJoined) {
      setSubtitleLanguage(room._id, nextLang).catch(() => {})
    }
  }
  const handleSubtitleSizeChange = (nextSize) => {
    setSubtitleSizeState(nextSize)
    try { localStorage.setItem('spandan.subtitleSize', nextSize) } catch { /* ignore */ }
  }
  const handleToggleOriginalCaption = (checked) => {
    setShowOriginalCaptionState(checked)
    try { localStorage.setItem('spandan.subtitleOriginal', checked ? '1' : '0') } catch { /* ignore */ }
  }

  // Sync language room membership ONLY after socket has joined the room (avoids racing socket.join('user:' + userId))
  useEffect(() => {
    if (!room?._id || !isConnected || !roomSocketJoined || subtitleLang === 'off') return
    setSubtitleLanguage(room._id, subtitleLang).catch(() => {})
  }, [room?._id, isConnected, roomSocketJoined, subtitleLang])

  // Video Mode caption fallback chain:
  // 1) Try YouTube's own caption track (server-side, cached, translated once per cue per language)
  // 2) Fall back to live audio transcription chunks over Socket.IO (or live stream)
  // 3) Show 'unavailable' if neither produces captions
  useEffect(() => {
    if (!room?._id || !roomSocketJoined || subtitleLang === 'off') return
    if (!isVideoMode) {
      setVideoCues([])
      setCaptionStatus('waiting')
      return
    }

    let cancelled = false
    let fallbackTimer = null
    let pollTimer = null
    setCaptionStatus('waiting')
    setVideoCues([])

    const getPlayerTimeMs = () => {
      const p = studentPlayerRef.current
      if (!p || typeof p.getCurrentTime !== 'function') return 0
      const sec = p.getCurrentTime()
      return Number.isFinite(sec) && sec > 0 ? Math.floor(sec * 1000) : 0
    }

    const loadVideoCaptions = () => {
      getVideoCaptions(room._id, subtitleLang, getPlayerTimeMs())
        .then((data) => {
          if (cancelled) return
          if (data?.source === 'youtube-track' && Array.isArray(data.cues) && data.cues.length > 0 && !isLiveStream) {
            setVideoCues(data.cues)
            if (data.status === 'translating') {
              setCaptionStatus('translating')
              pollTimer = setTimeout(loadVideoCaptions, 3000)
            } else {
              setCaptionStatus('on')
            }
            return
          }
          if (data?.source === 'unavailable') {
            setCaptionStatus('unavailable')
            return
          }
          // audio-fallback or live stream: wait for live Socket.IO caption:chunk events
          fallbackTimer = setTimeout(() => {
            if (cancelled) return
            setCaptionStatus(prev => (prev === 'on' ? 'on' : 'unavailable'))
          }, 20000)
        })
        .catch(() => {
          if (!cancelled) setCaptionStatus('unavailable')
        })
    }

    loadVideoCaptions()

    return () => {
      cancelled = true
      if (fallbackTimer) clearTimeout(fallbackTimer)
      if (pollTimer) clearTimeout(pollTimer)
    }
  }, [room?._id, room?.settings?.videoUrl, isVideoMode, isLiveStream, roomSocketJoined, subtitleLang])

  // Sync recorded-video captions to YouTube playback time (handles play, pause, and rewind)
  useEffect(() => {
    if (!isVideoMode || isLiveStream || subtitleLang === 'off' || videoCues.length === 0) return

    const syncToPlayer = () => {
      const p = studentPlayerRef.current
      if (!p || typeof p.getCurrentTime !== 'function') return
      const sec = p.getCurrentTime()
      if (!Number.isFinite(sec)) return
      const timeMs = sec * 1000
      const active = []
      for (let i = 0; i < videoCues.length; i++) {
        if (videoCues[i].startMs <= timeMs) active.push(videoCues[i])
        else break
      }
      setCaptions(active.slice(-2))
    }

    syncToPlayer()
    const timer = setInterval(syncToPlayer, 400)
    return () => clearInterval(timer)
  }, [isVideoMode, isLiveStream, subtitleLang, videoCues])

  // Live Key Topics tab state (updated over Socket.IO without a page refresh)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const [roomTopics, setRoomTopics] = useState([])
  const [topicsLoading, setTopicsLoading] = useState(false)
  const [topicsError, setTopicsError] = useState('')
  const [videoTimeMs, setVideoTimeMs] = useState(0)

  // Track current playback position for recorded Video Mode rooms so Key Topics only reveals
  // segments whose start time is at or before the student's playhead (rewinding hides later ones).
  useEffect(() => {
    if (!isVideoMode || isLiveStream || room?.endedAt) return
    const syncTime = () => {
      const p = studentPlayerRef.current
      if (!p || typeof p.getCurrentTime !== 'function') return
      const sec = p.getCurrentTime()
      if (!Number.isFinite(sec)) return
      const ms = Math.max(0, Math.floor(sec * 1000))
      setVideoTimeMs(prev => (Math.abs(prev - ms) >= 250 ? ms : prev))
    }
    syncTime()
    const timer = setInterval(syncTime, 500)
    return () => clearInterval(timer)
  }, [isVideoMode, isLiveStream, room?.endedAt])

  const visibleRoomTopics = useMemo(
    () => filterTopicsByPlaybackTime(roomTopics, videoTimeMs, {
      isVideoMode,
      isLiveStream,
      isEnded: Boolean(room?.endedAt)
    }),
    [roomTopics, videoTimeMs, isVideoMode, isLiveStream, room?.endedAt]
  )

  useEffect(() => {
    if (!room?._id || !token) return
    let cancelled = false
    setTopicsLoading(true)
    setTopicsError('')
    getRoomTopics(room._id)
      .then((d) => { if (!cancelled) setRoomTopics(Array.isArray(d?.topics) ? d.topics : []) })
      .catch(() => { if (!cancelled) setTopicsError('Could not load key topics. Please try again.') })
      .finally(() => { if (!cancelled) setTopicsLoading(false) })
    return () => { cancelled = true }
  }, [room?._id, token])
  useEffect(() => { installUnlockOnInteraction() }, [])
  const enableSound = async () => {
    await unlockAudio()
    const r = await playStudentQuestion()
    if (r !== 'blocked') setSoundBlocked(false)
  }

  useEffect(() => {
    if (!isVideoMode) return
    const p = studentPlayerRef.current
    if (!p) return
    if (teacherVideoPaused || currentQuestion) {
      p.pauseVideo?.()
    } else {
      // For a live stream, jump back to the live edge on resume so students rejoin the broadcast.
      // Query the player directly so it fires even if the isLiveStream state hasn't settled.
      let live = isLiveStream
      try { const ps = p.getProgressState?.(); if (ps && typeof ps.isLive === 'boolean') live = ps.isLive } catch (e) { /* ignore */ }
      if (live && typeof p.seekTo === 'function') {
        const dur = typeof p.getDuration === 'function' ? p.getDuration() : 0
        p.seekTo(dur > 0 ? dur : 1e7, true)
        // Suspend the teacher-cap briefly so the student isn't snapped off the live edge before the
        // teacher's post-jump position broadcast (every 2s) lands and refreshes the ceiling.
        capSuppressUntilRef.current = performance.now() + 4000
      }
      p.playVideo?.()
    }
  }, [teacherVideoPaused, currentQuestion, isVideoMode, isLiveStream])

  useEffect(() => {
    if (!token || !socket) return
    setAuthToken(token)
    joinSession()
    return () => {
      if (room?.code) {
        leaveRoom(room.code, user._id)
      }
    }
  }, [token, socket])



  useEffect(() => {
    if (!socket) return

    const handleQuestionStarted = (data) => {
      setCurrentQuestion(data)
      setSelectedOptions([])
      setSubmitted(false)
      setTimeLeft(data.timer || 30)
      
      if (data.question && data.question.timeToAnswer) {
        setTimeLeft(data.question.timeToAnswer)
      }
      
      // Clear any existing timer
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current)
        timerIntervalRef.current = null
      }
      
      timerIntervalRef.current = setInterval(() => {
        setTimeLeft(prev => {
          if (prev <= 1) {
            clearInterval(timerIntervalRef.current)
            timerIntervalRef.current = null
            // Time expired - refresh from MongoDB only if room/user available
            if (room?._id && user?._id) {
              fetchPastResponses(room._id, user._id)
            }
            setCurrentQuestion(null)
            return 0
          }
          return prev - 1
        })
      }, 1000)
    }

    const handleQuestionEnded = (data) => {
      // Clear timer if running
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current)
        timerIntervalRef.current = null
      }
      
      // Only fetch if room and user are available
      if (room?._id && user?._id) {
        fetchPastResponses(room._id, user._id)
      }
      setResults(data?.results || null)
      setCurrentQuestion(null)
    }

    const handleNewQuestion = (question) => {
      // Handle manually created questions from teacher
      // Clear any existing timer
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current)
        timerIntervalRef.current = null
      }
      
      setCurrentQuestion(question)
      setSelectedOptions([])
      setSubmitted(false)
      setTimeLeft(question.timeToAnswer || 30)
      
      timerIntervalRef.current = setInterval(() => {
        setTimeLeft(prev => {
          if (prev <= 1) {
            clearInterval(timerIntervalRef.current)
            timerIntervalRef.current = null
            // Time expired - refresh from MongoDB only if room/user available
            if (room?._id && user?._id) {
              fetchPastResponses(room._id, user._id)
            }
            setCurrentQuestion(null)
            return 0
          }
          return prev - 1
        })
      }, 1000)
    }

    // Self-heal after a socket reconnect: the store re-joins the room automatically, but a
    // question pushed WHILE we were briefly disconnected would have been missed. Re-pull the
    // room's questions so any missed one surfaces without the student manually refreshing.
    const handleReconnect = () => {
      if (room?._id && user?._id) {
        fetchPastResponses(room._id, user._id)
      }
    }

    const handleVideoProgress = (data) => {
      const t = Number(data?.time)
      if (!Number.isFinite(t)) return
      teacherVideoTimeRef.current = { time: t, playing: !!data?.playing, at: performance.now() }
    }

    const handleVideoPause = () => setTeacherVideoPaused(true)
    const handleVideoResume = () => setTeacherVideoPaused(false)
    // Teacher's GENERATED batch arrived (once per segment / Paste & Generate; never for Create Q).
    const handleRoomChime = (data) => applyClassChime(data?.enabled !== false)
    const handleQuestionsReady = async () => {
      if (!classChimeRef.current) return // the server already drops it; guard a race with the switch
      const r = await playStudentQuestion()
      if (r === 'blocked') setSoundBlocked(true)
    }

    const handleCaptionChunk = (data) => {
      if (!data || !data.text) return
      if (subtitleLangRef.current === 'off' || data.lang !== subtitleLangRef.current) return
      const id = `${data.at || Date.now()}-${data.sequence ?? Math.random()}`
      setCaptionStatus('on')
      setCaptions(prev => [...prev, { id, text: data.text, originalText: data.originalText }].slice(-2))
    }

    const handleTopicsUpdated = (data) => {
      const next = data?.topic
      if (!next) return
      setRoomTopics((prev) => {
        const filtered = prev.filter(t => t.segmentNumber !== next.segmentNumber)
        return [next, ...filtered].sort((a, b) => b.segmentNumber - a.segmentNumber)
      })
    }

    socket.on('question:started', handleQuestionStarted)
    socket.on('question:ended', handleQuestionEnded)
    socket.on('new_question', handleNewQuestion)
    socket.on('video:progress', handleVideoProgress)
    socket.on('video:pause', handleVideoPause)
    socket.on('video:resume', handleVideoResume)
    socket.on('questions:ready', handleQuestionsReady)
    socket.on('room:chime', handleRoomChime)
    socket.on('caption:chunk', handleCaptionChunk)
    socket.on('topics:updated', handleTopicsUpdated)
    socket.on('connect', handleReconnect)
    socket.on('room:ended', () => {
      // Show the interstitial immediately, but stagger the actual navigation across a jitter window
      // so all students don't hit the results endpoints in the same instant.
      setSessionEnded(true)
      const delay = Math.random() * RESULTS_NAV_JITTER_MS
      resultsNavTimerRef.current = setTimeout(() => {
        navigate(`/student/room/${room?._id}/results`)
      }, delay)
    })

    return () => {
      socket.off('question:started', handleQuestionStarted)
      socket.off('question:ended', handleQuestionEnded)
      socket.off('new_question', handleNewQuestion)
      socket.off('video:progress', handleVideoProgress)
      socket.off('video:pause', handleVideoPause)
      socket.off('video:resume', handleVideoResume)
      socket.off('questions:ready', handleQuestionsReady)
      socket.off('room:chime', handleRoomChime)
      socket.off('caption:chunk', handleCaptionChunk)
      socket.off('topics:updated', handleTopicsUpdated)
      socket.off('connect', handleReconnect)
      socket.off('room:ended')
      if (resultsNavTimerRef.current) clearTimeout(resultsNavTimerRef.current)
    }
  }, [socket, navigate, room?._id])

  const joinSession = async () => {
    setIsLoading(true)
    try {
      const roomData = await joinRoomByCode(roomCode)
      setRoom(roomData)
      applyClassChime(roomData?.settings?.classChime !== false)
      if (user?._id && socket) {
        // Join via socket - room:joined confirms the student was added to RoomMember
        return new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            socket.off('room:joined', handleRoomJoined)
            // Still fetch even if timeout - RoomMember should already exist from HTTP join
            setRoomSocketJoined(true)
            fetchPastResponses(roomData._id, user._id)
            resolve()
          }, 3000)

          const handleRoomJoined = (data) => {
            if (data.roomCode === roomData.code) {
              clearTimeout(timeout)
              socket.off('room:joined', handleRoomJoined)
              setRoomSocketJoined(true)
              fetchPastResponses(roomData._id, user._id)
              resolve()
            }
          }
          socket.on('room:joined', handleRoomJoined)
          joinRoom(roomData.code, user._id)
        })
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setIsLoading(false)
    }
  }
  
  const fetchPastResponses = async (roomId, studentId) => {
    // Defensive: don't call if room or user not ready
    if (!roomId || !studentId) {
      console.warn('fetchPastResponses skipped: missing roomId or studentId', { roomId, studentId })
      return
    }
    try {
      console.log('[StudentRoom] Fetching past responses for room:', roomId, 'student:', studentId)
      const response = await fetch(`${API_URL}/responses/room/${roomId}/student/${studentId}`, {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      })
      if (!response.ok) {
        console.error('Failed to fetch responses:', response.status)
        return
      }
      const data = await response.json()
      if (data.success && data.questions) {
        setPastResponses(data.questions)
        // If student has already answered polls, disable leave button
        if (data.questions.some(q => q.answered)) {
          setHasAnsweredPoll(true)
        }
      }
    } catch (err) {
      console.error('Failed to fetch past responses:', err)
    }
  }

  const handleSubmitAnswer = async () => {
    if (selectedOptions.length === 0 || submitted || !currentQuestion) return

    const questionId = currentQuestion._id || currentQuestion.question?._id
    const tta = currentQuestion.timeToAnswer || 30
    // Freeze responseTime at CLICK time. Scoring is based on this value, NOT on when the request
    // is actually sent, so the send-jitter below can never change a student's points.
    const responseTime = tta - timeLeft
    const roomId = room?._id
    const studentId = user?._id

    // Lock the UI immediately so the student sees their answer registered and cannot double-submit,
    // even though the network POST itself is deferred by a small random delay.
    setSubmitted(true)
    setHasAnsweredPoll(true) // Prevent accidental leave after answering

    // Client-side jitter: spread submissions across 0–2s so a synchronized classroom of 500+ does
    // not all hit POST /responses in the same instant. A simultaneous burst saturates the 2-core
    // event loop and starves the next question's broadcast (the missed-poll root cause); smearing
    // the sends flattens that peak. responseTime is already frozen above, so points are unaffected.
    const jitterMs = Math.floor(Math.random() * 2000)

    console.log('[StudentRoom] Submitting answer:', {
      questionId, roomId, studentId, selectedOptions, timeToAnswer: tta, timeLeft, responseTime, jitterMs
    })

    if (jitterMs > 0) await new Promise(resolve => setTimeout(resolve, jitterMs))

    // Save to MongoDB
    try {
      const saveResponse = await fetch(`${API_URL}/responses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          roomId,
          questionId,
          studentId,
          selectedOptions,
          responseTime
        })
      })
      const saveData = await saveResponse.json()
      console.log('[StudentRoom] Response saved:', saveData)

      // Phase 1: the server emits the throttled leaderboard/answer-count updates itself from this
      // authenticated POST — the client no longer emits points:update / response:submit. The
      // leaderboard (incl. this student's own row) refreshes once per segment, not per submit.
    } catch (err) {
      console.error('Failed to save response:', err)
    }

    if (roomId && studentId) {
      fetchPastResponses(roomId, studentId)
    }
  }

  const leaveSession = () => {
    if (room?.code) {
      leaveRoom(room.code, user._id)
    }
    navigate('/student')
  }

  if (isLoading) {
    return (
      <div style={{
        display: 'flex',
        minHeight: '100vh',
        background: 'var(--bg-primary)',
        fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif'
      }}>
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
            <p style={{ color: 'var(--text-secondary)' }}>Joining room...</p>
          </div>
        </div>
      </div>
    )
  }

  if (!room) {
    return (
      <div style={{
        display: 'flex',
        minHeight: '100vh',
        background: 'var(--bg-primary)',
        fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif'
      }}>
        <Sidebar user={user} />
        <div style={{ flex: 1, marginLeft: 'var(--sidebar-width, 240px)', padding: '32px' }}>
          <div style={{
            background: 'var(--bg-card)',
            borderRadius: '16px',
            padding: '32px',
            border: '1px solid var(--border-color)',
            textAlign: 'center'
          }}>
            <h2 style={{ color: 'var(--text-primary)' }}>{error || 'Failed to join room'}</h2>
            <button
              onClick={() => navigate('/student')}
              style={{
                marginTop: '16px',
                padding: '12px 24px',
                background: 'var(--accent-solid)',
                color: 'white',
                border: 'none',
                borderRadius: '10px',
                cursor: 'pointer'
              }}
            >
              Back to Dashboard
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (sessionEnded) {
    return (
      <div style={{
        display: 'flex',
        minHeight: '100vh',
        background: 'var(--bg-primary)',
        fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif'
      }}>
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
            <p style={{ color: 'var(--text-secondary)' }}>Room ended — loading your results...</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div style={{
      display: 'flex',
      minHeight: '100vh',
      background: 'var(--bg-primary)',
      fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif',
      width: '100vw',
      maxWidth: '100vw',
      overflowX: 'hidden'
    }}>
      <Sidebar user={user} onToggleTopics={() => setTopicsOpen(v => !v)} topicsOpen={topicsOpen} />
      
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', marginLeft: 'var(--sidebar-width, 240px)', minWidth: 0, maxWidth: 'calc(100vw - var(--sidebar-width, 240px))', overflowX: 'hidden' }}>
        <PageHeader isMobile={isMobile} icon={room.settings?.mode === 'video' ? Clapperboard : (room.settings?.mode === 'meeting' ? MonitorSpeaker : Mic)} eyebrow="Live room" title={room.name} subtitle={<>Code <strong style={{ letterSpacing: '0.1em' }}>{room.code}</strong></>} />

        {/* Content */}
        <div style={{ flex: 1, padding: isMobile ? '16px' : '32px', width: '100%', boxSizing: 'border-box', overflowX: 'hidden' }}>
          {topicsOpen && (
            <KeyTopicsPanel
              topics={visibleRoomTopics}
              loading={topicsLoading}
              error={topicsError}
              isMobile={isMobile}
              onClose={() => setTopicsOpen(false)}
            />
          )}
          {showHint && (
            <div role="note" style={{
              background: 'var(--bg-card)', border: '1px solid color-mix(in srgb, var(--accent) 45%, transparent)', borderLeft: '4px solid var(--accent)',
              borderRadius: '12px', padding: '12px 16px', marginBottom: '16px',
              display: 'flex', alignItems: 'center', gap: '12px', color: 'var(--text-primary)', fontSize: '14px'
            }}>
              <span aria-hidden="true" style={{ fontSize: '18px', display: 'inline-flex', color: '#f59e0b' }}><Lightbulb size={18} /></span>
              <span style={{ flex: 1 }}>
                When your teacher's questions are ready you will hear a chime, and each question takes over this screen until its timer ends.
                Answer quickly — points reward speed. Tap the ⓘ button in the header for the full guide.
              </span>
              <button onClick={dismissHint} aria-label="Dismiss hint" style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', fontSize: '16px', cursor: 'pointer', padding: '4px', display: 'inline-flex' }}><X size={16} aria-hidden="true" /></button>
            </div>
          )}

          {/* Connection Status */}
          <div data-tour="status-row" style={{
            background: 'var(--bg-card)',
            borderRadius: '16px',
            padding: '16px 24px',
            boxShadow: 'var(--card-shadow)',
            border: '1px solid var(--border-color)',
            marginBottom: '24px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '12px',
            alignItems: 'center',
            justifyContent: 'space-between'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <div style={{
                width: '12px',
                height: '12px',
                borderRadius: '50%',
                background: isConnected ? '#10b981' : '#ef4444'
              }} />
              <span style={{ color: 'var(--text-primary)', fontSize: '14px', fontWeight: '500' }}>
                {isConnected ? 'Connected' : 'Reconnecting...'}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: 'var(--text-secondary)' }}>
              <span>Subtitles</span>
              <select
                aria-label="Subtitle language"
                value={subtitleLang}
                onChange={(e) => handleSubtitleLangChange(e.target.value)}
                style={{
                  padding: '6px 10px',
                  borderRadius: '8px',
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-card)',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  fontWeight: 500,
                  cursor: 'pointer'
                }}
              >
                {SUBTITLE_LANGUAGE_OPTIONS.map(opt => (
                  <option key={opt.code} value={opt.code}>{opt.label}</option>
                ))}
              </select>
            </label>
            {/* Sound on/off for the question-time chime (per device; locked off when the teacher turns chimes off) */}
            <SoundToggle locked={!classChimeOn} lockedLabel="Your teacher has turned chimes off for this class" />
            {soundBlocked && classChimeOn && (
              <button
                onClick={enableSound}
                title="Your browser blocked the chime until you interact with the page — tap once to enable it"
                style={{
                  padding: '8px 14px',
                  background: '#f59e0b',
                  color: '#111827',
                  border: '1px solid var(--border-color)',
                  borderRadius: '8px',
                  fontSize: '13px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                <Ico as={Bell} /> Enable sound
              </button>
            )}
            <button
              onClick={leaveSession}
              disabled={hasAnsweredPoll}
              title={hasAnsweredPoll ? 'You cannot leave after answering a question' : 'Leave the room'}
              style={{
                padding: '8px 16px',
                background: hasAnsweredPoll ? 'var(--border-color)' : '#ef4444',
                color: hasAnsweredPoll ? 'var(--text-secondary)' : 'white',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                fontSize: '13px',
                fontWeight: '600',
                cursor: hasAnsweredPoll ? 'not-allowed' : 'pointer',
                opacity: hasAnsweredPoll ? 0.6 : 1
              }}
            >
              Leave
            </button>
            </div>
          </div>

          {/* Video (video mode) — persistent so it doesn't remount when questions come/go.
              Hidden (not unmounted) while a question is live so the poll takes over like normal mode. */}
          {isVideoMode && videoId && (
            <div style={{
              display: currentQuestion ? 'none' : 'block',
              background: 'var(--bg-card)',
              borderRadius: 'var(--radius-lg)',
              padding: isMobile ? '12px' : '16px',
              boxShadow: 'var(--shadow-md)',
              border: '1px solid var(--border-color)',
              marginBottom: '24px'
            }}>
              {isLiveStream && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#ef4444', animation: 'blink 1s infinite' }} />
                  <span style={{ fontSize: '12px', color: '#ef4444', fontWeight: 700, letterSpacing: '0.03em' }}>LIVE</span>
                </div>
              )}
              <YouTubeVideo
                videoId={videoId}
                controls={true}
                noForwardSeek={true}
                seekCeilingRef={teacherVideoTimeRef}
                capSuppressUntilRef={capSuppressUntilRef}
                playerRef={studentPlayerRef}
                onLiveStatus={setIsLiveStream}
              />
              <p style={{ margin: '10px 0 0', fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
                {isLiveStream
                  ? 'Live stream. You can rewind, and the video pauses automatically during a poll.'
                  : 'You can pause and rewind, but not skip ahead. The video pauses automatically during a poll.'}
              </p>
            </div>
          )}

          {/* Live translated captions below the lecture video in Video Mode */}
          {isVideoMode && !currentQuestion && (
            <LiveCaptionsBar
              captions={captions}
              language={subtitleLang}
              status={captionStatus}
              fontSize={subtitleSize}
              onFontSizeChange={handleSubtitleSizeChange}
              showOriginal={showOriginalCaption}
              onToggleOriginal={handleToggleOriginalCaption}
              isMobile={isMobile}
            />
          )}

          {/* Live Question — only mounted while a poll is live */}
          {currentQuestion && (
            <div style={{
              background: 'linear-gradient(135deg, #7c3aed, #a855f7)',
              borderRadius: 'var(--radius-lg)',
              padding: isMobile ? '20px 16px' : '32px',
              color: 'white',
              boxShadow: '0 10px 40px rgba(124, 58, 237, 0.3)',
              maxWidth: '100%',
              boxSizing: 'border-box'
            }}>
              {/* Timer */}
              <div style={{ textAlign: 'center', marginBottom: '24px' }}>
                <div style={{
                  width: '100px',
                  height: '100px',
                  borderRadius: '50%',
                  border: '4px solid rgba(255,255,255,0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 16px'
                }}>
                  <span style={{ fontSize: '36px', fontWeight: '700' }}>{timeLeft}</span>
                </div>
                <p style={{ fontSize: '14px', opacity: 0.9 }}>seconds remaining</p>
              </div>

              {/* Question */}
              <h2 style={{ fontSize: isMobile ? '20px' : '24px', fontWeight: '700', textAlign: 'center', marginBottom: isMobile ? '24px' : '32px', wordBreak: 'break-word' }}>
                {currentQuestion.question}
              </h2>

              {/* Options */}
              <div style={{ display: 'grid', gap: '12px', marginBottom: '24px' }}>
                {currentQuestion.options && currentQuestion.options.map((option, index) => {
                  const isMSQ = currentQuestion.type === 'MSQ'
                  const isSelected = isMSQ 
                    ? selectedOptions.includes(index)
                    : selectedOptions.length === 1 && selectedOptions[0] === index
                  const optionText = typeof option === 'string' ? option : option.text
                  const optionLabel = String.fromCharCode(65 + index)
                  
                  const handleOptionClick = () => {
                    if (submitted) return
                    if (isMSQ) {
                      // MSQ: Toggle selection
                      setSelectedOptions(prev => 
                        prev.includes(index) 
                          ? prev.filter(i => i !== index)
                          : [...prev, index]
                      )
                    } else {
                      // MCQ/TF: Single selection
                      setSelectedOptions([index])
                    }
                  }
                  
                  return (
                    <button
                      key={index}
                      onClick={handleOptionClick}
                      disabled={submitted}
                      style={{
                        width: '100%',
                        minHeight: '48px',
                        boxSizing: 'border-box',
                        padding: isMobile ? '14px 16px' : '20px 24px',
                        background: submitted
                          ? 'rgba(255,255,255,0.1)'
                          : (isSelected ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.1)'),
                        border: `2px solid ${isSelected ? '#ffd700' : 'rgba(255,255,255,0.2)'}`,
                        borderRadius: '12px',
                        color: 'white',
                        fontSize: isMobile ? '16px' : '18px',
                        textAlign: 'left',
                        cursor: submitted ? 'default' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: isMobile ? '12px' : '16px'
                      }}
                    >
                      {isMSQ && (
                        <span style={{
                          width: '24px',
                          height: '24px',
                          borderRadius: '6px',
                          background: isSelected ? '#ffd700' : 'transparent',
                          border: `2px solid ${isSelected ? '#ffd700' : 'rgba(255,255,255,0.4)'}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: isSelected ? '#1f2937' : 'white',
                          fontSize: '14px',
                          flexShrink: 0
                        }}>
                          {isSelected ? <Check size={14} strokeWidth={3} aria-hidden="true" /> : ''}
                        </span>
                      )}
                      <span style={{
                        width: '36px',
                        height: '36px',
                        borderRadius: '50%',
                        background: isSelected ? '#ffd700' : 'rgba(255,255,255,0.2)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: '700',
                        color: isSelected ? '#1f2937' : 'white',
                        fontSize: '16px',
                        flexShrink: 0
                      }}>
                        {optionLabel}
                      </span>
                      <span style={{ minWidth: 0, wordBreak: 'break-word' }}>{optionText}</span>
                    </button>
                  )
                })}
              </div>

              {/* Submit Button */}
              {submitted ? (
                <div style={{
                  textAlign: 'center',
                  padding: '20px',
                  background: 'rgba(255,255,255,0.1)',
                  borderRadius: '12px'
                }}>
                  <p style={{ fontSize: '18px', fontWeight: '600' }}><Ico as={CircleCheck} /> Answer Submitted</p>
                  <p style={{ fontSize: '14px', opacity: 0.9, marginTop: '8px' }}>
                    Waiting for next question...
                  </p>
                </div>
              ) : (
                <button
                  onClick={handleSubmitAnswer}
                  disabled={selectedOptions.length === 0}
                  style={{
                    width: '100%',
                    padding: '16px',
                    background: selectedOptions.length > 0 ? '#ffd700' : 'rgba(255,255,255,0.2)',
                    color: selectedOptions.length > 0 ? '#1f2937' : 'rgba(255,255,255,0.5)',
                    border: 'none',
                    borderRadius: '12px',
                    fontSize: '16px',
                    fontWeight: '600',
                    cursor: selectedOptions.length > 0 ? 'pointer' : 'not-allowed'
                  }}
                >
                  Submit Answer
                </button>
              )}
            </div>
          )}

          {/* Waiting State (Show Passed Questions) — persistent: display-toggled, NOT unmounted, so the
              Leaderboard keeps its socket subscription and updates ONLY on the once-per-segment
              leaderboard:updated push, instead of re-fetching on every poll's remount. */}
          <div style={{ display: currentQuestion ? 'none' : 'flex', flexDirection: 'column', gap: '24px' }}>
              {/* Active question area placeholder — hidden in video mode (the player fills this space) */}
              {!isVideoMode && (
              <div data-tour="question-area" style={{
                background: 'var(--bg-card)',
                borderRadius: 'var(--radius-lg)',
                padding: isMobile ? '32px 20px' : '48px',
                boxShadow: 'var(--shadow-md)',
                border: '1px solid var(--border-color)',
                textAlign: 'center'
              }}>
                <div style={{
                  width: '80px',
                  height: '80px',
                  background: 'var(--tint-info-bg)',
                  borderRadius: '50%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  margin: '0 auto 24px',
                  fontSize: '40px',
                  color: 'var(--accent)'
                }}>
                  <Hourglass size={38} aria-hidden="true" />
                </div>
                <h2 style={{ fontSize: '24px', fontWeight: '700', color: 'var(--text-primary)', marginBottom: '12px' }}>
                  Waiting for Next Question
                </h2>
                <p style={{ color: 'var(--text-secondary)', marginBottom: '0' }}>
                  The teacher will start a poll soon. Stay tuned!
                </p>
              </div>
              )}

              {/* Live translated captions below the question area when not in Video Mode */}
              {!isVideoMode && (
                <LiveCaptionsBar
                  captions={captions}
                  language={subtitleLang}
                  status={captionStatus}
                  fontSize={subtitleSize}
                  onFontSizeChange={handleSubtitleSizeChange}
                  showOriginal={showOriginalCaption}
                  onToggleOriginal={handleToggleOriginalCaption}
                  isMobile={isMobile}
                />
              )}

              {/* Past Questions (flex) + Leaderboard (flex) */}
              <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', width: '100%', boxSizing: 'border-box' }}>
                {/* Past Questions - flexible width */}
                <div data-tour="past-questions" style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(70% - 8px)', minWidth: 0, maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', padding: isMobile ? '16px' : '24px', boxShadow: 'var(--shadow-md)', border: '1px solid var(--border-color)', boxSizing: 'border-box' }}>
                  <h3 style={{ fontSize: '18px', fontWeight: '600', color: 'var(--text-primary)', marginBottom: '16px' }}>
                    <Ico as={ClipboardList} style={{ color: 'var(--accent)' }} /> Past Questions {pastResponses.length > 0 && `(${pastResponses.length})`}
                  </h3>
                {pastResponses.length === 0 ? (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '14px', textAlign: 'center', padding: '20px 0' }}>
                    No questions answered yet. Questions you answer will appear here.
                  </p>
                ) : (
                  <div style={{ position: 'relative' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxHeight: '60vh', overflowY: 'auto', paddingRight: '4px' }}>
                    {pastResponses.map((q, index) => (
                      <div key={`past-${index}`} style={{
                        padding: '20px',
                        background: 'var(--bg-primary)',
                        borderRadius: '12px',
                        border: '1px solid var(--border-color)',
                        opacity: q.answered ? 1 : 0.8
                      }}>
                        {/* Header with status badges */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{
                              padding: '2px 10px',
                              background: q.answered ? 'var(--tint-success-bg)' : (q.resultPending ? 'var(--tint-info-bg)' : 'var(--tint-danger-bg)'),
                              color: q.answered ? 'var(--tint-success-fg)' : (q.resultPending ? 'var(--tint-info-fg)' : 'var(--tint-danger-fg)'),
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              {q.answered ? 'Answered' : (q.resultPending ? 'Live' : 'Missed')}
                            </span>
                            <span style={{
                              padding: '2px 10px',
                              background: 'var(--tint-info-bg)',
                              color: 'var(--tint-info-fg)',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              {q.type}
                            </span>
                            <span style={{
                              padding: '2px 10px',
                              background: 'var(--tint-warn-bg)',
                              color: 'var(--tint-warn-fg)',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              {q.resultPending ? '—' : (q.answered ? (q.pointsEarned || 0) : 0)}/{q.maxPoints || 100} pts
                            </span>
                          </div>
                          {/* Live poll: result withheld until the poll closes — show a neutral badge, never correct/incorrect. */}
                          {q.resultPending && q.answered && (
                            <span style={{
                              padding: '4px 12px',
                              background: 'var(--accent-solid)',
                              color: 'white',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              <Ico as={Hourglass} /> Answer submitted
                            </span>
                          )}
                          {!q.resultPending && q.answered && q.isCorrect && (
                            <span style={{
                              padding: '4px 12px',
                              background: 'var(--success-solid)',
                              color: 'white',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              <Ico as={Check} /> Correct (+{q.pointsEarned || 0})
                            </span>
                          )}
                          {!q.resultPending && q.answered && !q.isCorrect && (
                            <span style={{
                              padding: '4px 12px',
                              background: '#ef4444',
                              color: 'white',
                              borderRadius: '6px',
                              fontSize: '12px',
                              fontWeight: '600'
                            }}>
                              <Ico as={X} /> Incorrect (+{q.pointsEarned || 0})
                            </span>
                          )}
                        </div>
                        
                        {/* Question text */}
                        <p style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)', margin: '0 0 16px 0', lineHeight: '1.5' }}>
                          {q.question || 'Question'}
                        </p>
                        
                        {/* All options - always shown */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                          {(q.options || []).map((option, optIdx) => {
                            const pending = !!q.resultPending
                            const isSelected = q.selectedOptions?.includes(optIdx)
                            const isCorrect = option.isCorrect
                            const letter = String.fromCharCode(65 + optIdx)

                            let bgColor = 'var(--bg-secondary)'
                            let borderColor = 'var(--border-color)'
                            let textColor = 'var(--text-primary)'
                            let letterBg = 'var(--border-color)'
                            let label = ''

                            if (pending) {
                              // Live poll: NEVER reveal the correct option. Only mark what the student
                              // picked, in blue — the correct/incorrect result comes after it closes.
                              if (q.answered && isSelected) {
                                bgColor = 'var(--tint-info-bg)'
                                borderColor = 'var(--tint-info-border)'
                                letterBg = 'var(--accent)'
                                // Theme-aware tint + matching text (pale + dark text in light mode,
                                // translucent + light text in dark mode).
                                textColor = 'var(--tint-info-fg)'
                                label = ' (Your answer)'
                              }
                            } else if (q.answered && isSelected && isCorrect) {
                              bgColor = 'var(--tint-success-bg)'
                              borderColor = 'var(--tint-success-border)'
                              letterBg = '#059669'
                              textColor = 'var(--tint-success-fg)'
                              label = ' (Your correct answer)'
                            } else if (q.answered && isSelected && !isCorrect) {
                              bgColor = 'var(--tint-danger-bg)'
                              borderColor = 'var(--tint-danger-border)'
                              textColor = 'var(--tint-danger-fg)'
                              label = ' (Your wrong answer)'
                            } else if (!q.answered && isCorrect) {
                              bgColor = 'var(--tint-success-bg)'
                              borderColor = 'var(--tint-success-border)'
                              letterBg = '#059669'
                              textColor = 'var(--tint-success-fg)'
                              label = ' (Correct answer)'
                            } else if (isCorrect) {
                              letterBg = '#059669'
                            }
                            
                            return (
                              <div key={optIdx} style={{
                                padding: '12px 16px',
                                background: bgColor,
                                border: `2px solid ${borderColor}`,
                                borderRadius: '8px',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '12px'
                              }}>
                                <span style={{
                                  width: '28px',
                                  height: '28px',
                                  borderRadius: '50%',
                                  background: letterBg,
                                  color: 'white',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontWeight: '700',
                                  fontSize: '14px',
                                  flexShrink: 0
                                }}>
                                  {letter}
                                </span>
                                <span style={{ fontSize: '14px', color: textColor, fontWeight: isCorrect ? '600' : '400' }}>
                                  {option.text || option}
                                </span>
                                {label && (
                                  <span style={{ fontSize: '12px', color: textColor, fontWeight: '600', marginLeft: 'auto' }}>
                                    {label}
                                  </span>
                                )}
                              </div>
                            )
                          })}
                        </div>
                        
                        {/* Live poll: result withheld until it closes. Otherwise, missed-question notice. */}
                        {q.resultPending && (
                          <p style={{ fontSize: '13px', color: 'var(--accent)', margin: 0, fontStyle: 'italic' }}>
                            <Ico as={Hourglass} /> Result will be shown once this poll closes
                          </p>
                        )}
                        {!q.resultPending && !q.answered && (
                          <p style={{ fontSize: '13px', color: 'var(--tint-danger-fg)', margin: 0, fontStyle: 'italic' }}>
                            <Ico as={TriangleAlert} /> You did not answer this question
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                  {pastResponses.length > 3 && (
                    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: '36px', background: 'linear-gradient(to bottom, rgba(var(--bg-card-rgb), 0), rgba(var(--bg-card-rgb), 1))', pointerEvents: 'none', borderRadius: '0 0 12px 12px' }} />
                  )}
                  </div>
                )}
                </div>
                {/* Leaderboard - flexible width */}
                <div data-tour="leaderboard" style={{ flex: isMobile ? '1 1 100%' : '1 1 calc(30% - 10px)', minWidth: 0, maxWidth: '100%', background: 'var(--bg-card)', borderRadius: 'var(--radius-lg)', padding: isMobile ? '16px' : '24px', boxShadow: 'var(--shadow-md)', border: '1px solid var(--border-color)', boxSizing: 'border-box', overflow: 'hidden' }}>
                  <h3 style={{ fontSize: '18px', fontWeight: '600', color: 'var(--text-primary)', marginBottom: '16px' }}>
                    <Ico as={Trophy} style={{ color: '#f59e0b' }} /> Leaderboard
                  </h3>
                  <ErrorBoundary message="Leaderboard unavailable">
                    <Leaderboard roomId={room?._id} token={token} socket={socket} userId={user?._id} />
                  </ErrorBoundary>
                </div>
              </div>
            </div>
        </div>
      </div>
    </div>
  )
}

export default StudentRoomPage