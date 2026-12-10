import React, { useState, useEffect, useCallback } from 'react'
import { ChevronDown, ChevronUp, Eye, ShieldAlert, Users } from 'lucide-react'
import { API_URL } from '../config.js'

const formatMins = (secs) => {
  const m = Math.floor((secs || 0) / 60)
  const s = (secs || 0) % 60
  return `${m}m ${String(s).padStart(2, '0')}s`
}

/**
 * Teacher-only live Focus & Attendance panel shown in RoomDetailPage when focusHudEnabled is true.
 * Seeded from GET /api/rooms/:id/attendance and updated via throttled 'attendance:summary' events.
 */
export default function LiveAttendancePanel({ roomId, token, socket, enabled, qualifyPercent = 75 }) {
  const [summary, setSummary] = useState({
    totalTracked: 0,
    attentiveCount: 0,
    warningCount: 0,
    pausedCount: 0,
    qualifiedCount: 0,
    averageScore: 100
  })
  const [students, setStudents] = useState([])
  const [expanded, setExpanded] = useState(false)

  const fetchAttendance = useCallback(async () => {
    if (!roomId || !token || !enabled) return
    try {
      const res = await fetch(`${API_URL}/rooms/${roomId}/attendance`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) return
      const data = await res.json()
      if (data?.summary) setSummary(data.summary)
      if (Array.isArray(data?.students)) setStudents(data.students)
    } catch (e) {
      // Non-fatal; socket updates will populate as ticks arrive
    }
  }, [roomId, token, enabled])

  useEffect(() => {
    fetchAttendance()
  }, [fetchAttendance])

  useEffect(() => {
    if (!socket || !enabled) return
    const handleSummary = (payload) => {
      if (!payload || String(payload.roomId) !== String(roomId)) return
      if (payload.summary) setSummary(payload.summary)
      if (Array.isArray(payload.students)) setStudents(payload.students)
    }
    socket.on('attendance:summary', handleSummary)
    return () => socket.off('attendance:summary', handleSummary)
  }, [socket, roomId, enabled])

  if (!enabled) return null

  return (
    <div style={{
      background: 'var(--bg-card)',
      borderRadius: 'var(--radius-lg)',
      border: '1px solid var(--border-color)',
      boxShadow: 'var(--shadow-md)',
      padding: '18px 20px',
      marginTop: '16px'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', marginBottom: '12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Eye size={18} style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <span style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-primary)' }}>
            Focus &amp; Attendance
          </span>
        </div>
        <span style={{
          fontSize: '12px',
          fontWeight: 700,
          padding: '3px 9px',
          borderRadius: '999px',
          background: summary.averageScore >= qualifyPercent ? 'var(--tint-success-bg)' : 'var(--tint-warn-bg)',
          color: summary.averageScore >= qualifyPercent ? 'var(--tint-success-fg)' : 'var(--tint-warn-fg)'
        }}>
          Avg {summary.averageScore}%
        </span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '8px', marginBottom: '12px' }}>
        <div style={{ padding: '8px 10px', borderRadius: '10px', background: 'var(--tint-success-bg)', color: 'var(--tint-success-fg)', textAlign: 'center' }}>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{summary.attentiveCount}</div>
          <div style={{ fontSize: '11px', fontWeight: 600 }}>Attentive</div>
        </div>
        <div style={{ padding: '8px 10px', borderRadius: '10px', background: 'var(--tint-warn-bg)', color: 'var(--tint-warn-fg)', textAlign: 'center' }}>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{summary.warningCount}</div>
          <div style={{ fontSize: '11px', fontWeight: 600 }}>Drift</div>
        </div>
        <div style={{ padding: '8px 10px', borderRadius: '10px', background: 'var(--tint-danger-bg)', color: 'var(--tint-danger-fg)', textAlign: 'center' }}>
          <div style={{ fontSize: '18px', fontWeight: 700 }}>{summary.pausedCount}</div>
          <div style={{ fontSize: '11px', fontWeight: 600 }}>Paused</div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 10px',
          borderRadius: '8px',
          border: '1px solid var(--border-color)',
          background: 'var(--bg-secondary)',
          color: 'var(--text-primary)',
          fontSize: '12.5px',
          fontWeight: 600,
          cursor: 'pointer'
        }}
      >
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
          <Users size={14} aria-hidden="true" />
          {students.length} tracked student{students.length === 1 ? '' : 's'}
        </span>
        {expanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
      </button>

      {expanded && (
        <div style={{ marginTop: '10px', maxHeight: '220px', overflowY: 'auto', display: 'grid', gap: '6px' }}>
          {students.length === 0 ? (
            <p style={{ margin: '8px 0', fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
              Waiting for student attendance heartbeats…
            </p>
          ) : (
            students.map((st) => {
              const isPaused = st.focusStatus === 'paused'
              const isWarn = st.focusStatus === 'warning'
              return (
                <div
                  key={st.studentId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '7px 10px',
                    borderRadius: '8px',
                    background: 'var(--bg-secondary)',
                    border: '1px solid var(--border-color)',
                    fontSize: '12px'
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {st.name}
                    </div>
                    <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                      Attentive {formatMins(st.activeAttentiveSeconds)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                    <span style={{
                      fontWeight: 700,
                      color: st.attendanceScore >= qualifyPercent ? '#10b981' : '#ef4444'
                    }}>
                      {st.attendanceScore}%
                    </span>
                    <span style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '3px',
                      padding: '2px 7px',
                      borderRadius: '999px',
                      fontSize: '10.5px',
                      fontWeight: 600,
                      background: isPaused ? 'var(--tint-danger-bg)' : isWarn ? 'var(--tint-warn-bg)' : 'var(--tint-success-bg)',
                      color: isPaused ? 'var(--tint-danger-fg)' : isWarn ? 'var(--tint-warn-fg)' : 'var(--tint-success-fg)'
                    }}>
                      {isPaused && <ShieldAlert size={11} aria-hidden="true" />}
                      {isPaused ? 'Paused' : isWarn ? 'Drift' : 'Active'}
                    </span>
                  </div>
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}
