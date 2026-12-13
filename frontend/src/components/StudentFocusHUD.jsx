import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  Camera,
  CameraOff,
  Move,
  Minimize2,
  Maximize2,
  AlertTriangle,
  CheckCircle,
  FlipHorizontal2,
  Clock,
  ShieldAlert
} from 'lucide-react'
import { playAttentionAlert } from '../lib/sounds'

const SAMPLE_INTERVAL_MS = 1200
const WARNING_FRAME_THRESHOLD = 4
const AWAY_ALERT_FRAME_THRESHOLD = 8
const HEARTBEAT_INTERVAL_MS = 20000

const formatTime = (secs) => {
  const safe = Math.max(0, Math.floor(secs))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Floating, draggable, privacy-first self-view HUD for students.
 * Runs all presence/face checks locally inside the browser; no camera frames ever leave the client.
 */
export default function StudentFocusHUD({ roomCode, room, socket }) {
  const targetMinutes = Math.min(180, Math.max(5, Number(room?.settings?.classDurationMinutes) || 60))
  const targetDurationSec = targetMinutes * 60
  const qualifyPercent = Math.min(100, Math.max(10, Number(room?.settings?.attendanceQualifyPercent) || 75))

  const [position, setPosition] = useState(() => {
    if (typeof window === 'undefined') return { x: 24, y: 96 }
    return {
      x: Math.max(16, window.innerWidth - 336),
      y: Math.max(76, window.innerHeight - 360)
    }
  })
  const [isDragging, setIsDragging] = useState(false)
  const dragOffsetRef = useRef({ x: 0, y: 0 })
  const hudRef = useRef(null)

  const videoRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const faceDetectorRef = useRef(null)
  const prevImageDataRef = useRef(null)

  const [cameraActive, setCameraActive] = useState(false)
  const [cameraPermission, setCameraPermission] = useState('prompt') // 'prompt' | 'granted' | 'denied' | 'unsupported'
  const [isMinimized, setIsMinimized] = useState(false)
  const [isMirrored, setIsMirrored] = useState(true)

  const [totalSeconds, setTotalSeconds] = useState(0)
  const [attentiveSeconds, setAttentiveSeconds] = useState(0)
  const [isPaused, setIsPaused] = useState(false)
  const [attentionStatus, setAttentionStatus] = useState('attentive') // 'attentive' | 'warning' | 'paused'
  const [isTabFocused, setIsTabFocused] = useState(() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'))
  const [showAlertModal, setShowAlertModal] = useState(false)
  const [alertCountdown, setAlertCountdown] = useState(30)

  const awayFramesRef = useRef(0)
  const latestMetricsRef = useRef({ totalSeconds: 0, attentiveSeconds: 0, focusStatus: 'attentive' })

  useEffect(() => {
    latestMetricsRef.current = {
      totalSeconds,
      attentiveSeconds,
      focusStatus: isPaused || showAlertModal ? 'paused' : attentionStatus === 'warning' ? 'warning' : 'attentive'
    }
  }, [totalSeconds, attentiveSeconds, isPaused, showAlertModal, attentionStatus])

  const emitAttendance = useCallback((overrideStatus) => {
    if (!socket || !roomCode) return
    const cur = latestMetricsRef.current
    socket.emit('student:attendance_tick', {
      roomCode,
      totalSeconds: cur.totalSeconds,
      attentiveSeconds: cur.attentiveSeconds,
      focusStatus: overrideStatus || cur.focusStatus
    })
  }, [socket, roomCode])

  useEffect(() => {
    if (typeof window !== 'undefined' && 'FaceDetector' in window) {
      try {
        faceDetectorRef.current = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 2 })
      } catch (e) {
        faceDetectorRef.current = null
      }
    }
  }, [])

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
    }
    setCameraActive(false)
  }, [])

  const startCamera = useCallback(async () => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraPermission('unsupported')
      setCameraActive(false)
      return
    }
    try {
      stopCamera()
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 360 } },
        audio: false
      })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
      }
      setCameraActive(true)
      setCameraPermission('granted')
    } catch (err) {
      setCameraPermission('denied')
      setCameraActive(false)
    }
  }, [stopCamera])

  useEffect(() => {
    startCamera()
    return () => stopCamera()
  }, [startCamera, stopCamera])

  // Re-attach active MediaStream when expanding from minimized pill
  useEffect(() => {
    if (!isMinimized && cameraActive && videoRef.current && streamRef.current && videoRef.current.srcObject !== streamRef.current) {
      videoRef.current.srcObject = streamRef.current
    }
  }, [isMinimized, cameraActive])

  // Track browser tab visibility & window focus
  useEffect(() => {
    const syncVisibility = () => {
      const visible = document.visibilityState === 'visible'
      setIsTabFocused(visible)
      if (!visible) {
        awayFramesRef.current = Math.max(awayFramesRef.current, WARNING_FRAME_THRESHOLD)
      }
    }
    const onBlur = () => setIsTabFocused(false)
    const onFocus = () => setIsTabFocused(true)

    document.addEventListener('visibilitychange', syncVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  // Draggable pointer handling clamped to viewport
  const handlePointerDown = (e) => {
    if (e.target.closest('button')) return
    setIsDragging(true)
    dragOffsetRef.current = { x: e.clientX - position.x, y: e.clientY - position.y }
  }

  useEffect(() => {
    if (!isDragging) return
    const onMove = (e) => {
      const width = hudRef.current ? hudRef.current.offsetWidth : 300
      const height = hudRef.current ? hudRef.current.offsetHeight : 240
      const maxX = Math.max(8, window.innerWidth - width - 8)
      const maxY = Math.max(56, window.innerHeight - height - 8)
      setPosition({
        x: Math.min(maxX, Math.max(8, e.clientX - dragOffsetRef.current.x)),
        y: Math.min(maxY, Math.max(56, e.clientY - dragOffsetRef.current.y))
      })
    }
    const onUp = () => setIsDragging(false)
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [isDragging])

  const triggerAttentionPause = useCallback(() => {
    setAttentionStatus('paused')
    setIsPaused(true)
    setShowAlertModal(true)
    setAlertCountdown(30)
    emitAttendance('paused')
    if (typeof playAttentionAlert === 'function') {
      playAttentionAlert().catch(() => {})
    }
  }, [emitAttendance])

  // Local presence sampler (camera when available + tab-focus fallback)
  useEffect(() => {
    if (showAlertModal) return

    const sampleInterval = setInterval(async () => {
      let present = isTabFocused

      if (present && cameraActive && videoRef.current && videoRef.current.readyState >= 2) {
        let faceDetected = false
        if (faceDetectorRef.current) {
          try {
            const faces = await faceDetectorRef.current.detect(videoRef.current)
            if (faces && faces.length > 0) faceDetected = true
          } catch (e) {
            faceDetected = false
          }
        }

        if (!faceDetected && canvasRef.current) {
          try {
            const ctx = canvasRef.current.getContext('2d', { willReadFrequently: true })
            const w = 48
            const h = 36
            ctx.drawImage(videoRef.current, 0, 0, w, h)
            const data = ctx.getImageData(0, 0, w, h).data
            let skinPixels = 0
            let diffSum = 0
            const prev = prevImageDataRef.current
            for (let i = 0; i < data.length; i += 4) {
              const r = data[i]
              const g = data[i + 1]
              const b = data[i + 2]
              if (r > 60 && g > 40 && b > 20 && r > g && r > b && (r - g) > 15) skinPixels++
              if (prev) diffSum += Math.abs(r - prev[i])
            }
            prevImageDataRef.current = data
            const totalPixels = w * h
            const skinRatio = skinPixels / totalPixels
            const avgDiff = prev ? diffSum / totalPixels : 10
            if (skinRatio > 0.08 || (skinRatio > 0.04 && avgDiff > 2)) {
              faceDetected = true
            }
          } catch (e) {
            faceDetected = true
          }
        }
        present = faceDetected
      }

      if (present) {
        awayFramesRef.current = 0
        setAttentionStatus('attentive')
      } else {
        awayFramesRef.current += 1
        if (awayFramesRef.current >= AWAY_ALERT_FRAME_THRESHOLD) {
          triggerAttentionPause()
        } else if (awayFramesRef.current >= WARNING_FRAME_THRESHOLD) {
          setAttentionStatus('warning')
        }
      }
    }, SAMPLE_INTERVAL_MS)

    return () => clearInterval(sampleInterval)
  }, [cameraActive, isTabFocused, showAlertModal, triggerAttentionPause])

  // 1-second class duration & attentive accrual clock
  useEffect(() => {
    const clock = setInterval(() => {
      setTotalSeconds((prev) => prev + 1)
      if (!isPaused && !showAlertModal && attentionStatus !== 'paused') {
        setAttentiveSeconds((prev) => prev + 1)
      }
    }, 1000)
    return () => clearInterval(clock)
  }, [isPaused, showAlertModal, attentionStatus])

  // Throttled attendance heartbeat to backend
  useEffect(() => {
    const hb = setInterval(() => emitAttendance(), HEARTBEAT_INTERVAL_MS)
    return () => clearInterval(hb)
  }, [emitAttendance])

  // Modal countdown
  useEffect(() => {
    if (!showAlertModal) return
    const cd = setInterval(() => {
      setAlertCountdown((prev) => (prev <= 1 ? 0 : prev - 1))
    }, 1000)
    return () => clearInterval(cd)
  }, [showAlertModal])

  const handleAcknowledgeReturn = () => {
    awayFramesRef.current = 0
    setShowAlertModal(false)
    setIsPaused(false)
    setAttentionStatus('attentive')
    emitAttendance('attentive')
  }

  const attendanceRate = totalSeconds > 0
    ? Math.min(100, Math.round((attentiveSeconds / totalSeconds) * 100))
    : 100
  const progressPct = Math.min(100, Math.round((totalSeconds / targetDurationSec) * 100))
  const isQualifying = attendanceRate >= qualifyPercent

  const statusMeta = (isPaused || showAlertModal)
    ? { label: 'Attendance Paused', accent: '#ef4444', bg: 'var(--tint-danger-bg)', fg: 'var(--tint-danger-fg)', border: 'var(--tint-danger-border)' }
    : attentionStatus === 'warning'
      ? { label: 'Attention Drift', accent: '#f59e0b', bg: 'var(--tint-warn-bg)', fg: 'var(--tint-warn-fg)', border: 'var(--tint-warn-border)' }
      : { label: 'Attentive', accent: '#10b981', bg: 'var(--tint-success-bg)', fg: 'var(--tint-success-fg)', border: 'var(--tint-success-border)' }

  return (
    <>
      <canvas ref={canvasRef} width={48} height={36} style={{ display: 'none' }} />

      <div
        ref={hudRef}
        data-testid="focus-hud"
        style={{
          position: 'fixed',
          left: `${position.x}px`,
          top: `${position.y}px`,
          zIndex: 900,
          touchAction: 'none',
          userSelect: 'none'
        }}
      >
        {isMinimized ? (
          <div
            onPointerDown={handlePointerDown}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '10px',
              padding: '8px 14px',
              borderRadius: '999px',
              background: 'var(--bg-card)',
              color: 'var(--text-primary)',
              border: `2px solid ${statusMeta.accent}`,
              boxShadow: 'var(--shadow-lg)',
              cursor: isDragging ? 'grabbing' : 'grab'
            }}
          >
            <span style={{ width: '10px', height: '10px', borderRadius: '50%', background: statusMeta.accent }} />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', fontWeight: 600, fontFamily: 'monospace' }}>
              <Clock size={13} aria-hidden="true" />
              {formatTime(totalSeconds)} / {formatTime(targetDurationSec)}
            </span>
            <span style={{ fontSize: '12px', fontWeight: 700, color: isQualifying ? '#10b981' : '#f59e0b' }}>
              {attendanceRate}%
            </span>
            <button
              type="button"
              onClick={() => setIsMinimized(false)}
              aria-label="Expand Focus HUD"
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
                display: 'inline-flex',
                padding: '2px'
              }}
            >
              <Maximize2 size={14} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div
            style={{
              width: '304px',
              borderRadius: '16px',
              overflow: 'hidden',
              background: 'var(--bg-card)',
              border: `1.5px solid ${statusMeta.accent}`,
              boxShadow: 'var(--shadow-lg)'
            }}
          >
            {/* Header / drag handle */}
            <div
              onPointerDown={handlePointerDown}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '9px 12px',
                background: 'var(--bg-secondary)',
                borderBottom: '1px solid var(--border-color)',
                cursor: isDragging ? 'grabbing' : 'grab'
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700, color: 'var(--text-primary)' }}>
                <Move size={13} style={{ color: 'var(--text-secondary)' }} aria-hidden="true" />
                Focus &amp; Timer
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                <button
                  type="button"
                  onClick={cameraActive ? stopCamera : startCamera}
                  aria-label={cameraActive ? 'Turn off camera' : 'Turn on camera'}
                  title={cameraActive ? 'Turn off camera' : 'Turn on camera'}
                  style={{ background: 'transparent', border: 'none', color: cameraActive ? 'var(--text-secondary)' : '#ef4444', cursor: 'pointer', padding: '4px', display: 'inline-flex' }}
                >
                  {cameraActive ? <Camera size={14} aria-hidden="true" /> : <CameraOff size={14} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  onClick={() => setIsMirrored((m) => !m)}
                  aria-label="Toggle mirror view"
                  title="Flip camera mirror"
                  style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '4px', display: 'inline-flex' }}
                >
                  <FlipHorizontal2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsMinimized(true)}
                  aria-label="Minimize Focus HUD"
                  title="Minimize"
                  style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: '4px', display: 'inline-flex' }}
                >
                  <Minimize2 size={14} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Camera viewport */}
            <div style={{ position: 'relative', aspectRatio: '16 / 9', background: '#0f172a', overflow: 'hidden' }}>
              {cameraActive ? (
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'cover',
                    transform: isMirrored ? 'scaleX(-1)' : 'none'
                  }}
                />
              ) : (
                <div style={{ width: '100%', height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '12px', textAlign: 'center', color: '#cbd5e1' }}>
                  <CameraOff size={24} style={{ marginBottom: '6px', opacity: 0.75 }} aria-hidden="true" />
                  <span style={{ fontSize: '11.5px', lineHeight: 1.35 }}>
                    {cameraPermission === 'denied'
                      ? 'Camera blocked — tracking active tab focus'
                      : cameraPermission === 'unsupported'
                        ? 'No camera detected — tracking active tab focus'
                        : 'Camera paused — tracking active tab focus'}
                  </span>
                  {cameraPermission !== 'unsupported' && (
                    <button
                      type="button"
                      onClick={startCamera}
                      style={{ marginTop: '8px', padding: '4px 10px', borderRadius: '6px', border: 'none', background: 'var(--accent-solid)', color: '#fff', fontSize: '11px', fontWeight: 600, cursor: 'pointer' }}
                    >
                      Enable Camera
                    </button>
                  )}
                </div>
              )}

              {/* Live status chip */}
              <div style={{ position: 'absolute', top: '8px', left: '8px', display: 'inline-flex', alignItems: 'center', gap: '5px', padding: '3px 8px', borderRadius: '999px', background: 'rgba(15, 23, 42, 0.78)', color: '#fff', fontSize: '10.5px', fontWeight: 600 }}>
                <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: statusMeta.accent }} />
                {statusMeta.label}
              </div>

              {(isPaused || showAlertModal) && (
                <div style={{ position: 'absolute', inset: 0, background: 'rgba(127, 29, 29, 0.8)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', color: '#fff', textAlign: 'center', padding: '10px' }}>
                  <ShieldAlert size={24} style={{ marginBottom: '4px' }} aria-hidden="true" />
                  <span style={{ fontSize: '12px', fontWeight: 700, letterSpacing: '0.03em' }}>ATTENDANCE PAUSED</span>
                </div>
              )}
            </div>

            {/* Timer + score metrics */}
            <div style={{ padding: '10px 12px', display: 'grid', gap: '8px' }}>
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', marginBottom: '5px' }}>
                  <span style={{ color: 'var(--text-secondary)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <Clock size={12} aria-hidden="true" /> Class Time
                  </span>
                  <span style={{ color: 'var(--text-primary)', fontWeight: 700, fontFamily: 'monospace' }}>
                    {formatTime(totalSeconds)} <span style={{ color: 'var(--text-secondary)', fontWeight: 500 }}>/ {formatTime(targetDurationSec)}</span>
                  </span>
                </div>
                <div style={{ width: '100%', height: '6px', borderRadius: '999px', background: 'var(--border-color)', overflow: 'hidden' }}>
                  <div style={{ width: `${progressPct}%`, height: '100%', borderRadius: '999px', background: 'var(--accent-gradient)', transition: 'width 0.3s ease' }} />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '6px', borderTop: '1px solid var(--border-color)' }}>
                <div>
                  <span style={{ display: 'block', fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Attentive</span>
                  <span style={{ fontSize: '12.5px', fontWeight: 700, fontFamily: 'monospace', color: '#10b981' }}>{formatTime(attentiveSeconds)}</span>
                </div>
                <span style={{
                  fontSize: '11.5px',
                  fontWeight: 700,
                  padding: '3px 8px',
                  borderRadius: '6px',
                  background: statusMeta.bg,
                  color: statusMeta.fg,
                  border: `1px solid ${statusMeta.border}`
                }}>
                  {attendanceRate}% {isQualifying ? 'Qualified' : `(<${qualifyPercent}%)`}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Attention Check Modal */}
      {showAlertModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="focus-alert-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1100,
            background: 'rgba(15, 23, 42, 0.72)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div style={{
            width: '100%',
            maxWidth: '420px',
            background: 'var(--bg-card)',
            border: '2px solid #ef4444',
            borderRadius: '16px',
            padding: '24px',
            textAlign: 'center',
            boxShadow: '0 24px 48px rgba(0, 0, 0, 0.35)'
          }}>
            <div style={{ width: '56px', height: '56px', margin: '0 auto 14px', borderRadius: '50%', background: 'var(--tint-danger-bg)', color: '#ef4444', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <AlertTriangle size={28} aria-hidden="true" />
            </div>
            <h3 id="focus-alert-title" style={{ margin: '0 0 8px', fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>
              Attention Required in Class
            </h3>
            <p style={{ margin: '0 0 14px', fontSize: '13.5px', lineHeight: 1.5, color: 'var(--text-secondary)' }}>
              You appear away from the camera or switched away from the class tab.
              <strong style={{ display: 'block', marginTop: '6px', color: 'var(--tint-danger-fg)' }}>
                Your attendance timer is paused until you confirm you are back.
              </strong>
            </p>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '5px 12px', borderRadius: '999px', background: 'var(--tint-danger-bg)', color: 'var(--tint-danger-fg)', fontSize: '12px', fontWeight: 600, fontFamily: 'monospace', marginBottom: '18px' }}>
              <Clock size={13} aria-hidden="true" />
              Confirm window: {alertCountdown}s
            </div>
            <button
              type="button"
              onClick={handleAcknowledgeReturn}
              style={{
                width: '100%',
                padding: '12px 16px',
                borderRadius: '10px',
                border: 'none',
                background: '#059669',
                color: '#fff',
                fontSize: '14px',
                fontWeight: 700,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px'
              }}
            >
              <CheckCircle size={16} aria-hidden="true" />
              I am Back in Class (Resume Attendance)
            </button>
          </div>
        </div>
      )}
    </>
  )
}
