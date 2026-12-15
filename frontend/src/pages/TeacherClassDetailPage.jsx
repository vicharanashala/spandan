import React, { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import useSocketStore from '../stores/socketStore'
import useIsMobile from '../hooks/useIsMobile'
import Sidebar from '../components/Sidebar'
import { API_URL } from '../config.js'
import { classApi } from '../lib/api'
import { downloadText, safeFilename } from '../lib/questionsExport'
import {
  PageHeader,
  pageWash,
  inputStyle,
  primaryButton,
  ghostButton,
  ChoiceCard,
  Pill,
  EmptyState,
  CodeChip
} from '../components/AppUI'
import { StatTile, TileGrid, SectionLabel, SectionHeader, cardStyle } from '../components/InsightUI'
import {
  School,
  ArrowLeft,
  Download,
  Plus,
  Play,
  Check,
  X,
  Users,
  Library,
  ChartColumn,
  MessageSquare,
  Clock,
  Eye,
  UserX,
  UserCheck,
  CircleAlert,
  Mic,
  Clapperboard,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  Award,
  CircleDot,
  Archive,
  ArchiveRestore,
  Send,
  Upload,
  UserPlus,
  AlertTriangle,
  Mail
} from 'lucide-react'
import { Ico, renderIcon } from '../components/icons'


export default function TeacherClassDetailPage() {
  const { id: classId } = useParams()
  const navigate = useNavigate()
  const { user, token } = useAuthStore()
  const { socket } = useSocketStore()
  const isMobile = useIsMobile()

  const [classData, setClassData] = useState(null)
  const [sessions, setSessions] = useState([])
  const [stats, setStats] = useState(null)
  const [membersData, setMembersData] = useState({ active: [], pending: [], removed: [], totalClassSessions: 0 })
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)
  const [activeTab, setActiveTab] = useState('sessions') // 'sessions' | 'performance'

  // Start Session Modal
  const [showSessionModal, setShowSessionModal] = useState(false)
  const [sessionName, setSessionName] = useState('')
  const [sessionMode, setSessionMode] = useState('normal')
  const [videoUrl, setVideoUrl] = useState('')
  const [isStartingSession, setIsStartingSession] = useState(false)

  // Compact student list pagination ("Show more")
  const [showAllStudents, setShowAllStudents] = useState(false)
  const INITIAL_STUDENT_COUNT = 7

  // Person-wise performance panel
  const [selectedStudent, setSelectedStudent] = useState(null)
  const [studentPerfLoading, setStudentPerfLoading] = useState(false)
  const [studentPerformance, setStudentPerformance] = useState(null)

  // Remove confirmation modal
  const [studentToRemove, setStudentToRemove] = useState(null)
  const [isRemoving, setIsRemoving] = useState(false)
  const [allClasses, setAllClasses] = useState([])

  // Archive class modal & loading
  const [showArchiveModal, setShowArchiveModal] = useState(false)
  const [isArchiving, setIsArchiving] = useState(false)

  // Delete session modal & loading
  const [sessionToDelete, setSessionToDelete] = useState(null)
  const [isDeletingSession, setIsDeletingSession] = useState(false)

  // People / Invite state
  const [manualName, setManualName] = useState('')
  const [manualEmail, setManualEmail] = useState('')
  const [isInviting, setIsInviting] = useState(false)
  const [csvFile, setCsvFile] = useState(null)
  const [csvParsedRows, setCsvParsedRows] = useState([])
  const [isImportingCsv, setIsImportingCsv] = useState(false)
  const [lastImportResult, setLastImportResult] = useState(null)
  const [peopleFilter, setPeopleFilter] = useState('all')
  const [successMsg, setSuccessMsg] = useState(null)
  const [reinvitingEmail, setReinvitingEmail] = useState(null)

  const handleDownloadTemplate = () => {
    const csvContent = 'name,email\nJane Doe,jane@school.edu\nJohn Smith,john@school.edu\n'
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = 'students_invite_template.csv'
    link.click()
    URL.revokeObjectURL(url)
  }

  const handleCsvFileChange = (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setCsvFile(file)
    const reader = new FileReader()
    reader.onload = (event) => {
      const text = event.target?.result || ''
      const lines = text.split(/\r?\n/).filter(line => line.trim())
      if (lines.length <= 1) {
        setCsvParsedRows([])
        return
      }
      const headerLine = lines[0]
      const headers = headerLine.split(',').map(h => h.trim().toLowerCase().replace(/^["']|["']$/g, ''))
      const emailIdx = headers.findIndex(h => h.includes('email'))
      const nameIdx = headers.findIndex(h => h.includes('name'))

      const rows = []
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i]
        const cells = []
        let current = ''
        let inQuote = false
        for (let c = 0; c < line.length; c++) {
          const char = line[c]
          if (char === '"') inQuote = !inQuote
          else if (char === ',' && !inQuote) {
            cells.push(current.trim().replace(/^["']|["']$/g, ''))
            current = ''
          } else {
            current += char
          }
        }
        cells.push(current.trim().replace(/^["']|["']$/g, ''))

        const email = emailIdx >= 0 ? cells[emailIdx] : (cells[1] || cells[0] || '')
        const name = nameIdx >= 0 ? cells[nameIdx] : (nameIdx === -1 && cells.length > 1 ? cells[0] : '')

        if (email && email.includes('@')) {
          rows.push({ name: name || '', email: email.trim() })
        }
      }
      setCsvParsedRows(rows)
    }
    reader.readAsText(file)
  }

  const handleManualInvite = async (e) => {
    e?.preventDefault()
    if (!manualEmail.trim()) return
    setIsInviting(true)
    setError(null)
    setSuccessMsg(null)
    try {
      const res = await classApi.invite(classId, { email: manualEmail.trim(), name: manualName.trim() })
      if (res.status === 'invalid') {
        setError(res.message || 'Invalid email format')
      } else if (res.status === 'not_found') {
        setError(`No Spandan account found for "${manualEmail}". Please ask the student to register on Spandan first.`)
      } else if (res.status === 'not_student') {
        setError(`"${manualEmail}" is registered as an instructor/admin, not a student.`)
      } else if (res.status === 'already_member') {
        setError(`"${manualEmail}" is already an active member of this class.`)
      } else {
        setSuccessMsg(res.reinvited ? `Re-invited ${manualEmail}` : `Invite sent to ${manualEmail}`)
        setManualEmail('')
        setManualName('')
        fetchClassDetails()
      }
    } catch (err) {
      setError(err.message || 'Failed to send invite')
    } finally {
      setIsInviting(false)
    }
  }

  const handleImportCsv = async () => {
    if (!csvParsedRows.length) return
    setIsImportingCsv(true)
    setError(null)
    setSuccessMsg(null)
    try {
      const res = await classApi.inviteCsv(classId, csvParsedRows)
      setLastImportResult(res)
      setCsvFile(null)
      setCsvParsedRows([])
      const totalInvited = (res.counts?.invited || 0) + (res.counts?.reinvited || 0)
      setSuccessMsg(`Import finished: ${totalInvited} invited, ${res.counts?.already_member || 0} already enrolled, ${res.counts?.not_found || 0} not found.`)
      fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to import CSV')
    } finally {
      setIsImportingCsv(false)
    }
  }

  const handleCancelInvite = async (memberId) => {
    try {
      await classApi.cancelInvite(classId, memberId)
      setSuccessMsg('Invitation cancelled')
      fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to cancel invite')
    }
  }

  const handleQuickReinvite = async (email, name) => {
    if (!email) return
    setReinvitingEmail(email)
    setError(null)
    setSuccessMsg(null)
    try {
      const res = await classApi.invite(classId, { email, name })
      if (res && res.status === 'already_member') {
        throw new Error(res.message || 'Student is already an active member of this class')
      }
      setSuccessMsg(`Re-invited ${email}`)
      await fetchClassDetails()
      setPeopleFilter('invited')
    } catch (err) {
      setError(err.message || 'Failed to re-invite student')
    } finally {
      setReinvitingEmail(null)
    }
  }

  const fetchClassDetails = async () => {
    try {
      const [clsRes, sessRes, statsRes, memRes, classesRes] = await Promise.all([
        classApi.getById(classId),
        classApi.getSessions(classId),
        classApi.getStats(classId),
        classApi.getMembers(classId),
        classApi.getAll().catch(() => ({ classes: [] }))
      ])

      setClassData(clsRes)
      setSessions(sessRes.sessions || [])
      setStats(statsRes.stats || null)
      setMembersData(memRes || { active: [], pending: [], removed: [], totalClassSessions: 0 })
      setAllClasses(classesRes?.classes || [])
    } catch (err) {
      console.error('Failed to load class details:', err)
      setError(err.message || 'Failed to load class details')
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    if (token && classId) {
      fetchClassDetails()
    }
  }, [token, classId])

  // Real-time socket updates for sessions, membership changes, etc.
  useEffect(() => {
    if (!socket || !classId) return

    socket.emit('class:join', { classId })

    const handleSessionStarted = (data) => {
      fetchClassDetails()
    }

    const handleClassUpdated = (data) => {
      fetchClassDetails()
    }

    const handleMemberUpdated = (data) => {
      if (String(data.classId) === String(classId)) {
        fetchClassDetails()
      }
    }

    socket.on('class:session-started', handleSessionStarted)
    socket.on('class:updated', handleClassUpdated)
    socket.on('class:member-updated', handleMemberUpdated)
    socket.on('notification:updated', handleClassUpdated)

    return () => {
      socket.emit('class:leave', { classId })
      socket.off('class:session-started', handleSessionStarted)
      socket.off('class:updated', handleClassUpdated)
      socket.off('class:member-updated', handleMemberUpdated)
      socket.off('notification:updated', handleClassUpdated)
    }
  }, [socket, classId])

  // Light auto-refresh on People tab so "Not signed up yet" -> "Waiting to accept" updates without manual reload
  useEffect(() => {
    if (!token || !classId || activeTab !== 'people') return

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        fetchClassDetails()
      }
    }

    window.addEventListener('focus', handleFocusOrVisible)
    document.addEventListener('visibilitychange', handleFocusOrVisible)
    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        fetchClassDetails()
      }
    }, 5000)

    return () => {
      window.removeEventListener('focus', handleFocusOrVisible)
      document.removeEventListener('visibilitychange', handleFocusOrVisible)
      clearInterval(interval)
    }
  }, [token, classId, activeTab])

  // Handle escape key and lock body scroll while student performance modal is open
  useEffect(() => {
    if (!selectedStudent) return

    const originalOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setSelectedStudent(null)
        setStudentPerformance(null)
      }
    }

    window.addEventListener('keydown', handleKeyDown)

    return () => {
      document.body.style.overflow = originalOverflow
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [selectedStudent])

  const handleStartSession = async (e) => {
    e?.preventDefault()
    if (!sessionName.trim() || isStartingSession) return
    if (cls.isActive === false) {
      setError('This class is archived. Restore it to start new sessions.')
      return
    }
    if (hasAnyLiveClassSession) {
      setError('End the current live session first.')
      return
    }

    setIsStartingSession(true)
    setError(null)
    try {
      const payload = {
        name: sessionName.trim(),
        settings: {
          mode: sessionMode,
          ...(sessionMode === 'video' ? { videoUrl: videoUrl.trim() } : {})
        }
      }
      const res = await classApi.createSession(classId, payload)
      setShowSessionModal(false)
      setSessionName('')
      setVideoUrl('')
      // Navigate directly into the newly started session
      if (res?.room?._id) {
        navigate(`/teacher/room/${res.room._id}`)
      } else {
        await fetchClassDetails()
      }
    } catch (err) {
      setError(err.message || 'Failed to start session')
    } finally {
      setIsStartingSession(false)
    }
  }

  const handleArchiveClass = async () => {
    setIsArchiving(true)
    setError(null)
    try {
      await classApi.archive(classId)
      setShowArchiveModal(false)
      await fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to archive class')
    } finally {
      setIsArchiving(false)
    }
  }

  const handleRestoreClass = async () => {
    setIsArchiving(true)
    setError(null)
    try {
      await classApi.restore(classId)
      await fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to restore class')
    } finally {
      setIsArchiving(false)
    }
  }

  const handleMemberAction = async (studentId, action) => {
    try {
      await classApi.updateMember(classId, studentId, action)
      await fetchClassDetails()
      if (selectedStudent?._id === studentId) {
        setSelectedStudent(null)
        setStudentPerformance(null)
      }
    } catch (err) {
      setError(err.message || `Failed to ${action} member`)
    }
  }

  const handleConfirmRemove = async () => {
    if (!studentToRemove) return
    setIsRemoving(true)
    try {
      await classApi.updateMember(classId, studentToRemove.studentId || studentToRemove._id, 'remove')
      setStudentToRemove(null)
      await fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to remove member')
    } finally {
      setIsRemoving(false)
    }
  }

  const handleViewPerformance = async (student) => {
    setSelectedStudent(student)
    setStudentPerfLoading(true)
    try {
      const perf = await classApi.getMemberPerformance(classId, student.studentId || student._id)
      setStudentPerformance(perf)
    } catch (err) {
      console.error('Failed to load student performance:', err)
      setError('Could not load student performance details')
    } finally {
      setStudentPerfLoading(false)
    }
  }

  const handleExportClassCsv = async () => {
    try {
      const res = await fetch(`${API_URL}/classes/${classId}/export`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Failed to export class data')
      const text = await res.text()
      const clsName = classData?.class?.name || 'class'
      const code = classData?.class?.code || ''
      downloadText(`Spandan_Class_${safeFilename(clsName)}_${code}_Roster.csv`, text, 'text/csv')
    } catch (err) {
      setError(err.message || 'Export failed')
    }
  }

  const handleConfirmDeleteSession = async () => {
    if (!sessionToDelete || isDeletingSession) return
    setIsDeletingSession(true)
    setError(null)
    try {
      await classApi.deleteSession(classId, sessionToDelete._id)
      setSessionToDelete(null)
      setSuccessMsg(`Deleted session "${sessionToDelete.name}"`)
      await fetchClassDetails()
    } catch (err) {
      setError(err.message || 'Failed to delete session')
    } finally {
      setIsDeletingSession(false)
    }
  }

  const handleExportSessionCsv = async (sessionId, sessionName, sessionCode) => {
    try {
      const res = await fetch(`${API_URL}/responses/room/${sessionId}/export`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Failed to export session data')
      const text = await res.text()
      const exportCode = sessionCode || classData?.class?.code || ''
      downloadText(`Spandan_Session_${safeFilename(sessionName || 'session')}${exportCode ? `_${exportCode}` : ''}.csv`, text, 'text/csv')
    } catch (err) {
      setError(err.message || 'Export failed')
    }
  }

  if (isLoading) {
    return (
      <div style={{
        display: 'flex',
        minHeight: '100vh',
        background: 'var(--bg-primary)',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif'
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            width: 44,
            height: 44,
            border: '4px solid var(--border-color)',
            borderTopColor: 'var(--accent)',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite',
            margin: '0 auto 14px'
          }} />
          <p style={{ color: 'var(--text-secondary)', fontSize: 14 }}>Loading class...</p>
        </div>
      </div>
    )
  }

  const cls = classData?.class || {}
  const isArchived = cls.isActive === false
  const activeSession = classData?.activeSession || null
  const hasActiveSession = !!activeSession
  const teacherActiveSession = classData?.teacherActiveSession || null
  const hasAnyLiveClassSession = Boolean(
    classData?.hasAnyLiveClassSession ||
    hasActiveSession ||
    (allClasses && allClasses.some(c => c.activeSession))
  )
  const otherClassActiveSession = !hasActiveSession && hasAnyLiveClassSession
  const activeElsewhereRoomId = teacherActiveSession?._id || allClasses.find(c => c.activeSession)?.activeSession?._id

  const activeMembers = membersData.active || []
  const invitedMembers = membersData.invited || []
  const pendingMembers = membersData.pending || []
  const declinedMembers = membersData.declined || []
  const removedMembers = membersData.removed || []
  const waitingToAcceptInvites = invitedMembers.filter(m => m.isSignedUp || m.studentId)
  const notSignedUpInvites = invitedMembers.filter(m => !m.isSignedUp && !m.studentId)
  const removedOrDeclined = [...removedMembers, ...declinedMembers]
  const allRosterCount = activeMembers.length + pendingMembers.length + waitingToAcceptInvites.length + notSignedUpInvites.length + removedOrDeclined.length

  const formatRosterDate = (date) => {
    if (!date) return '—'
    try {
      return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
    } catch {
      return '—'
    }
  }

  const normalizedActive = activeMembers.map(m => ({
    ...m,
    rosterType: 'active',
    statusLabel: 'Active',
    statusTone: '#10b981'
  }))

  const normalizedPending = pendingMembers.map(m => ({
    ...m,
    rosterType: 'pending',
    statusLabel: 'Pending',
    statusTone: '#f59e0b'
  }))

  const normalizedWaiting = waitingToAcceptInvites.map(m => ({
    ...m,
    rosterType: 'waiting',
    statusLabel: 'Waiting to accept',
    statusTone: 'var(--accent)'
  }))

  const normalizedNotSignedUp = notSignedUpInvites.map(m => ({
    ...m,
    rosterType: 'not_signed_up',
    statusLabel: 'Not signed up yet',
    statusTone: '#64748b'
  }))

  const normalizedRemoved = removedOrDeclined.map(m => ({
    ...m,
    rosterType: 'removed',
    statusLabel: 'Removed',
    statusTone: '#64748b'
  }))

  const combinedRoster = [
    ...normalizedActive,
    ...normalizedPending,
    ...normalizedWaiting,
    ...normalizedNotSignedUp,
    ...normalizedRemoved
  ]

  const displayedRoster = (
    peopleFilter === 'active' ? normalizedActive
    : peopleFilter === 'invited' ? [...normalizedWaiting, ...normalizedNotSignedUp]
    : peopleFilter === 'pending' ? normalizedPending
    : peopleFilter === 'removed' ? normalizedRemoved
    : combinedRoster
  ).slice().sort((a, b) => (a.name || a.email || '').localeCompare(b.name || b.email || '', undefined, { sensitivity: 'base' }))

  const filterChips = [
    { id: 'all', label: `All (${allRosterCount})` },
    { id: 'active', label: `Active (${activeMembers.length})` },
    { id: 'invited', label: `Invited (${invitedMembers.length})` },
    { id: 'pending', label: `Pending (${pendingMembers.length})` },
    { id: 'removed', label: `Removed (${removedOrDeclined.length})` }
  ]
  const allRoster = combinedRoster
  const visibleStudents = showAllStudents ? activeMembers : activeMembers.slice(0, INITIAL_STUDENT_COUNT)

  return (
    <div style={{
      display: 'flex',
      minHeight: '100vh',
      maxWidth: '100%',
      background: 'var(--bg-primary)',
      fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif',
      boxSizing: 'border-box'
    }}>
      <Sidebar user={user} />

      <div style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        marginLeft: 'var(--sidebar-width, 240px)',
        transition: 'margin-left 0.2s ease',
        maxWidth: '100%',
        boxSizing: 'border-box'
      }}>
        {/* PageHeader with Class Name + Code (Copy) */}
        <PageHeader
          isMobile={isMobile}
          icon={School}
          eyebrow={
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontWeight: 700, letterSpacing: '0.04em' }}>CLASS SERIES</span>
              <span style={{ opacity: 0.6 }}>•</span>
              <span data-tour="class-code"><CodeChip code={cls.code || ''} variant="header" /></span>
              {isArchived ? (
                <Pill variant="header">Archived</Pill>
              ) : (
                hasActiveSession && <Pill tone="#10b981" dot>Session Live</Pill>
              )}
            </div>
          }
          title={cls.name || 'Class'}
          subtitle={`${sessions.length} total sessions · ${activeMembers.length} enrolled students`}
        />

        <div style={{
          flex: 1,
          padding: isMobile ? '16px' : '28px 32px 32px',
          maxWidth: '100%',
          boxSizing: 'border-box',
          background: pageWash
        }}>
          <div style={{ display: 'flex', alignItems: 'center', marginBottom: 16 }}>
            <button
              type="button"
              onClick={() => navigate('/teacher/classes')}
              style={ghostButton({ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '6px 12px' })}
            >
              <ArrowLeft size={14} /> Back to classes
            </button>
          </div>
          {successMsg && (
            <div style={{
              padding: '12px 16px',
              borderRadius: 14,
              background: 'color-mix(in srgb, #10b981 12%, var(--bg-card))',
              border: '1px solid color-mix(in srgb, #10b981 35%, transparent)',
              color: '#10b981',
              marginBottom: 20,
              fontSize: 14,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Check size={16} />
                <span>{successMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setSuccessMsg(null)}
                style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
          )}

          {error && (
            <div style={{
              padding: '12px 16px',
              borderRadius: 14,
              background: 'color-mix(in srgb, #ef4444 12%, var(--bg-card))',
              border: '1px solid color-mix(in srgb, #ef4444 35%, transparent)',
              color: '#ef4444',
              marginBottom: 20,
              fontSize: 14,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
          )}

          {/* 1. Stat Tiles: sessions, enrolled, questions, responses */}
          <SectionLabel>Class Overview</SectionLabel>
          <TileGrid isMobile={isMobile} cols={4} tour="class-detail-stats">
            <StatTile
              icon={Library}
              label="Sessions Hosted"
              value={stats?.totalSessions ?? sessions.length}
              sub={hasActiveSession ? '1 live right now' : 'All completed'}
              tint="var(--accent)"
              isMobile={isMobile}
            />
            <StatTile
              icon={Users}
              label="Enrolled Students"
              value={stats?.totalMembers ?? activeMembers.length}
              sub={pendingMembers.length > 0 ? `${pendingMembers.length} pending approval` : 'Active roster'}
              tint="#10b981"
              isMobile={isMobile}
            />
            <StatTile
              icon={ChartColumn}
              label="Questions Asked"
              value={stats?.totalQuestions ?? 0}
              sub={sessions.length ? `${Math.round(((stats?.totalQuestions ?? 0) / Math.max(sessions.length, 1)) * 10) / 10} avg per session` : 'Across sessions'}
              tint="#8b5cf6"
              isMobile={isMobile}
            />
            <StatTile
              icon={MessageSquare}
              label="Total Responses"
              value={(stats?.totalResponses ?? 0).toLocaleString()}
              sub={`Accuracy: ${stats?.averageAccuracy ?? 0}%`}
              tint="#0ea5e9"
              isMobile={isMobile}
            />
          </TileGrid>

          {/* Tab Navigation: Sessions & Roster | People | Performance */}
          <div data-tour="class-tabs" style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            marginBottom: 24,
            borderBottom: '1px solid var(--border-color)',
            overflowX: 'auto',
            paddingBottom: 2
          }}>
            <button
              type="button"
              onClick={() => setActiveTab('sessions')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 18px',
                borderRadius: '12px 12px 0 0',
                border: 'none',
                borderBottom: activeTab === 'sessions' ? '3px solid var(--accent)' : '3px solid transparent',
                background: activeTab === 'sessions' ? 'color-mix(in srgb, var(--accent) 9%, transparent)' : 'transparent',
                color: activeTab === 'sessions' ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: activeTab === 'sessions' ? 750 : 600,
                fontSize: 14,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                whiteSpace: 'nowrap'
              }}
            >
              <Library size={16} /> Sessions & Roster
            </button>

            <button
              type="button"
              data-tour="people-panel"
              onClick={() => setActiveTab('people')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 18px',
                borderRadius: '12px 12px 0 0',
                border: 'none',
                borderBottom: activeTab === 'people' ? '3px solid var(--accent)' : '3px solid transparent',
                background: activeTab === 'people' ? 'color-mix(in srgb, var(--accent) 9%, transparent)' : 'transparent',
                color: activeTab === 'people' ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: activeTab === 'people' ? 750 : 600,
                fontSize: 14,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                whiteSpace: 'nowrap'
              }}
            >
              <Users size={16} /> People
              {pendingMembers.length > 0 && (
                <span style={{
                  padding: '1px 6px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 750,
                  background: '#f59e0b',
                  color: '#fff'
                }}>
                  {pendingMembers.length}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('performance')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 8,
                padding: '10px 18px',
                borderRadius: '12px 12px 0 0',
                border: 'none',
                borderBottom: activeTab === 'performance' ? '3px solid var(--accent)' : '3px solid transparent',
                background: activeTab === 'performance' ? 'color-mix(in srgb, var(--accent) 9%, transparent)' : 'transparent',
                color: activeTab === 'performance' ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: activeTab === 'performance' ? 750 : 600,
                fontSize: 14,
                cursor: 'pointer',
                transition: 'all 0.15s ease',
                whiteSpace: 'nowrap'
              }}
            >
              <ChartColumn size={16} /> Performance
            </button>
          </div>

          {activeTab === 'sessions' && (
            <>
              {/* 1. Start New Session Guard & Actions */}
              <SectionLabel>Live Session Control</SectionLabel>

          <div data-tour="start-session" style={{ ...cardStyle(isMobile), marginBottom: 28 }}>
            <SectionHeader
              icon={Play}
              title="Session Manager"
              hint={
                isArchived
                  ? 'This class series is archived. Past sessions, attendance, and performance records are preserved. Restore this class to start new sessions.'
                  : hasActiveSession
                    ? 'A live session is currently active for this class. Only one active session is permitted at a time.'
                    : hasAnyLiveClassSession
                      ? 'A live class session is currently in progress. End the current live session first.'
                      : 'Start a new session under this class. Enrolled students will be notified live and can join with one click.'
              }
            />

            {isArchived ? (
              <div style={{
                padding: '16px 20px',
                borderRadius: 16,
                background: 'var(--banner-archived-bg, #f8fafc)',
                border: '1px solid var(--banner-archived-border, #cbd5e1)',
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                alignItems: isMobile ? 'flex-start' : 'center',
                justifyContent: 'space-between',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--banner-archived-icon-bg, #e2e8f0)',
                    color: 'var(--banner-archived-icon-color, #475569)',
                    flexShrink: 0
                  }}>
                    <Archive size={20} />
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 750, color: 'var(--text-primary)' }}>
                        Class Series Archived
                      </span>
                      <Pill tone="archived">Archived</Pill>
                    </div>
                    <p style={{ margin: '3px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                      All history, attendance, and analytics are preserved. Restore this class to launch new live sessions.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleRestoreClass}
                  disabled={isArchiving}
                  style={primaryButton(isArchiving, {
                    flex: isMobile ? 1 : 'initial',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    fontSize: 13.5
                  })}
                >
                  <ArchiveRestore size={16} /> {isArchiving ? 'Restoring...' : 'Restore class'}
                </button>
              </div>
            ) : hasActiveSession ? (
              <div style={{
                padding: '16px 20px',
                borderRadius: 16,
                background: 'color-mix(in srgb, #10b981 9%, var(--bg-card))',
                border: '1px solid color-mix(in srgb, #10b981 30%, transparent)',
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                alignItems: isMobile ? 'flex-start' : 'center',
                justifyContent: 'space-between',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: '#10b981',
                    color: '#fff',
                    flexShrink: 0
                  }}>
                    <CircleDot size={20} className="app-pulse" />
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 750, color: 'var(--text-primary)' }}>
                        {activeSession.name}
                      </span>
                      <Pill tone="#10b981" dot>Live Now</Pill>
                    </div>
                    <p style={{ margin: '3px 0 0', fontSize: 13, color: '#059669', fontWeight: 600 }}>
                      End the current live session first.
                    </p>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: isMobile ? '100%' : 'auto' }}>
                  <button
                    type="button"
                    onClick={() => navigate(`/teacher/room/${activeSession._id}`)}
                    style={primaryButton(false, {
                      flex: isMobile ? 1 : 'initial',
                      background: 'linear-gradient(135deg, #10b981, #059669)',
                      boxShadow: '0 4px 14px rgba(16,185,129,0.35)',
                      padding: '10px 18px',
                      fontSize: 13.5
                    })}
                  >
                    Open Live Room
                  </button>
                  <button
                    type="button"
                    disabled
                    title="End the current live session first"
                    style={primaryButton(true, {
                      flex: isMobile ? 1 : 'initial',
                      padding: '10px 16px',
                      fontSize: 13.5
                    })}
                  >
                    Start New Session
                  </button>
                </div>
              </div>
            ) : otherClassActiveSession ? (
              <div style={{
                padding: '16px 20px',
                borderRadius: 16,
                background: 'color-mix(in srgb, #f59e0b 9%, var(--bg-card))',
                border: '1px solid color-mix(in srgb, #f59e0b 30%, transparent)',
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                alignItems: isMobile ? 'flex-start' : 'center',
                justifyContent: 'space-between',
                gap: 14
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: '#f59e0b',
                    color: '#fff',
                    flexShrink: 0
                  }}>
                    <CircleDot size={20} className="app-pulse" />
                  </span>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{ fontSize: 15, fontWeight: 750, color: 'var(--text-primary)' }}>
                        Live Session In Another Class
                      </span>
                      <Pill tone="#f59e0b" dot>Active elsewhere</Pill>
                    </div>
                    <p style={{ margin: '3px 0 0', fontSize: 13, color: '#d97706', fontWeight: 600 }}>
                      End the current live session first.
                    </p>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: isMobile ? '100%' : 'auto' }}>
                  {activeElsewhereRoomId && (
                    <button
                      type="button"
                      onClick={() => navigate(`/teacher/room/${activeElsewhereRoomId}`)}
                      style={primaryButton(false, {
                        flex: isMobile ? 1 : 'initial',
                        background: 'linear-gradient(135deg, #f59e0b, #d97706)',
                        boxShadow: '0 4px 14px rgba(245,158,11,0.35)',
                        padding: '10px 18px',
                        fontSize: 13.5
                      })}
                    >
                      Open Live Room
                    </button>
                  )}
                  <button
                    type="button"
                    disabled
                    title="End the current live session first"
                    style={primaryButton(true, {
                      flex: isMobile ? 1 : 'initial',
                      padding: '10px 16px',
                      fontSize: 13.5
                    })}
                  >
                    Start New Session
                  </button>
                </div>
              </div>
            ) : (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: 12,
                padding: '14px 18px',
                borderRadius: 16,
                background: 'var(--input-bg)',
                border: '1px solid var(--border-color)'
              }}>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 650, color: 'var(--text-primary)' }}>
                    Ready to teach?
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                    Click below to launch today's interactive session.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSessionName(`${cls.name} - Lecture ${sessions.length + 1}`)
                    setShowSessionModal(true)
                  }}
                  style={primaryButton(false, { display: 'inline-flex', alignItems: 'center', gap: 8 })}
                >
                  <Plus size={16} /> Start New Session
                </button>
              </div>
            )}
          </div>

          {/* 3. Sessions List (Live + Past) with per-session Download CSV */}
          <SectionLabel actions={<span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{sessions.length} sessions</span>}>
            Class Sessions
          </SectionLabel>

          <div style={{ ...cardStyle(isMobile), padding: 0, overflow: 'hidden', marginBottom: 28 }}>
            {sessions.length === 0 ? (
              <div style={{ padding: 32 }}>
                <EmptyState
                  icon={Library}
                  title="No sessions hosted yet"
                  description="When you start a session, it will be catalogued here along with its questions, attendance, and downloadable results."
                />
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13.5 }}>
                  <thead>
                    <tr style={{ background: 'color-mix(in srgb, var(--text-secondary) 5%, var(--bg-card))', borderBottom: '1px solid var(--border-color)' }}>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Session</th>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Status</th>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Date</th>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Questions</th>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Responses</th>
                      <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map((sess) => {
                      const isLive = sess.isActive && !sess.endedAt
                      return (
                        <tr
                          key={sess._id}
                          style={{
                            borderBottom: '1px solid var(--border-color)',
                            background: isLive ? 'color-mix(in srgb, #10b981 4%, var(--bg-card))' : 'transparent',
                            transition: 'background 0.15s ease'
                          }}
                        >
                          <td style={{ padding: '14px 18px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <span style={{ fontWeight: 650, color: 'var(--text-primary)' }}>{sess.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: '14px 18px' }}>
                            {isLive ? (
                              <Pill tone="#10b981" dot>Live</Pill>
                            ) : (
                              <Pill tone="var(--text-secondary)">Completed</Pill>
                            )}
                          </td>
                          <td style={{ padding: '14px 18px', color: 'var(--text-secondary)' }}>
                            {sess.createdAt ? new Date(sess.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}
                          </td>
                          <td style={{ padding: '14px 18px', color: 'var(--text-primary)', fontWeight: 600 }}>
                            {sess.questionCount || 0}
                          </td>
                          <td style={{ padding: '14px 18px', color: 'var(--text-primary)', fontWeight: 600 }}>
                            {sess.responseCount || 0}
                          </td>
                          <td style={{ padding: '14px 18px', textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                              {isLive ? (
                                <button
                                  type="button"
                                  onClick={() => navigate(`/teacher/room/${sess._id}`)}
                                  style={primaryButton(false, {
                                    padding: '6px 12px',
                                    fontSize: 12.5,
                                    background: 'linear-gradient(135deg, #10b981, #059669)'
                                  })}
                                >
                                  Resume
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/teacher/room/${sess._id}/results`)}
                                    style={ghostButton({ padding: '6px 12px', fontSize: 12.5 })}
                                  >
                                    Results
                                  </button>
                                  <button
                                    type="button"
                                    title="Download Session CSV"
                                    onClick={() => handleExportSessionCsv(sess._id, sess.name, cls.code)}
                                    style={ghostButton({
                                      padding: '6px 10px',
                                      fontSize: 12.5,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4
                                    })}
                                  >
                                    <Download size={13} /> CSV
                                  </button>
                                  <button
                                    type="button"
                                    title="Delete completed session"
                                    onClick={() => setSessionToDelete(sess)}
                                    style={ghostButton({
                                      padding: '6px 10px',
                                      fontSize: 12.5,
                                      color: '#e11d48',
                                      borderColor: 'color-mix(in srgb, #e11d48 30%, var(--border-color))'
                                    })}
                                  >
                                    Delete
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 3. Class Lifecycle Strip (Bottom of Sessions tab) */}
          <div
            data-tour="archive-class"
            style={{
              ...cardStyle(isMobile),
              padding: '14px 20px',
              marginTop: 8,
              marginBottom: 20,
              display: 'flex',
              flexDirection: isMobile ? 'column' : 'row',
              alignItems: isMobile ? 'flex-start' : 'center',
              justifyContent: 'space-between',
              gap: 12,
              background: 'var(--bg-card)',
              borderColor: 'var(--border-color)'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 32,
                  height: 32,
                  borderRadius: 8,
                  background: isArchived
                    ? 'color-mix(in srgb, var(--badge-archived-color, #475569) 14%, transparent)'
                    : 'color-mix(in srgb, #10b981 12%, transparent)',
                  color: isArchived ? 'var(--badge-archived-color, #475569)' : '#10b981'
                }}
              >
                {isArchived ? <Archive size={16} /> : <CircleDot size={16} />}
              </span>
              <div>
                <div style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--text-primary)' }}>
                  {isArchived ? 'Archived' : 'This class is active.'}
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  {isArchived
                    ? 'Past sessions and history are preserved. Restore to start new sessions.'
                    : 'Archiving stops new sessions. History stays.'}
                </div>
              </div>
            </div>

            <div>
              {isArchived ? (
                <button
                  type="button"
                  data-tour="restore-class"
                  onClick={handleRestoreClass}
                  disabled={isArchiving}
                  style={primaryButton(isArchiving, {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 13,
                    padding: '7px 14px'
                  })}
                >
                  <ArchiveRestore size={14} /> {isArchiving ? 'Restoring...' : 'Restore class'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowArchiveModal(true)}
                  disabled={hasActiveSession || isArchiving}
                  title={hasActiveSession ? 'End active session before archiving' : 'Archive this class series'}
                  onMouseEnter={(e) => {
                    if (!hasActiveSession && !isArchiving) {
                      e.currentTarget.style.background = '#be123c'
                    }
                  }}
                  onMouseLeave={(e) => {
                    e.currentTarget.style.background = '#e11d48'
                  }}
                  style={{
                    ...ghostButton({
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 13,
                      padding: '7px 14px'
                    }),
                    background: '#e11d48',
                    color: '#ffffff',
                    border: 'none',
                    opacity: (hasActiveSession || isArchiving) ? 0.6 : 1,
                    cursor: (hasActiveSession || isArchiving) ? 'not-allowed' : 'pointer'
                  }}
                >
                  <Archive size={14} color="#ffffff" /> Archive class
                </button>
              )}
            </div>
          </div>

          </>
          )}

          {activeTab === 'people' && (
            <>
              {/* 1. Summary Tiles */}
              <SectionLabel>Roster & Invites Overview</SectionLabel>
              <TileGrid isMobile={isMobile} cols={isMobile ? 2 : 4} tour="class-people-stats">
                <StatTile
                  icon={Users}
                  label="Active Members"
                  value={activeMembers.length}
                  sub="Enrolled in class"
                  tint="#10b981"
                  isMobile={isMobile}
                />
                <StatTile
                  icon={Send}
                  label="Waiting to Accept"
                  value={invitedMembers.filter(m => m.isSignedUp || m.studentId).length}
                  sub="Student registered"
                  tint="var(--accent)"
                  isMobile={isMobile}
                />
                <StatTile
                  icon={Mail}
                  label="Not Signed Up"
                  value={invitedMembers.filter(m => !m.isSignedUp && !m.studentId).length}
                  sub="No account yet"
                  tint="#64748b"
                  isMobile={isMobile}
                />
                <StatTile
                  icon={CircleAlert}
                  label="Pending Re-Join"
                  value={pendingMembers.length}
                  sub="Requires approval"
                  tint="#f59e0b"
                  isMobile={isMobile}
                />
              </TileGrid>

              {/* 2. Add Students Section (Manual + CSV) */}
              <SectionLabel>Add Students</SectionLabel>
              {isArchived ? (
                <div style={{
                  ...cardStyle(isMobile),
                  padding: '16px 20px',
                  borderRadius: 16,
                  background: 'var(--banner-archived-bg, #f8fafc)',
                  border: '1px solid var(--banner-archived-border, #cbd5e1)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  marginBottom: 28
                }}>
                  <span style={{
                    width: 40,
                    height: 40,
                    borderRadius: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: 'var(--banner-archived-icon-bg, #e2e8f0)',
                    color: 'var(--banner-archived-icon-color, #475569)',
                    flexShrink: 0
                  }}>
                    <Archive size={20} />
                  </span>
                  <div>
                    <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--text-primary)' }}>
                      Class Series Archived
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                      Invitations and CSV bulk imports are disabled while archived. Restore this class to invite new students.
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr',
                  gap: 20,
                  marginBottom: 28
                }}>
                  {/* a) Manual Add */}
                  <div style={{ ...cardStyle(isMobile), display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{
                        width: 36, height: 36, borderRadius: 10,
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        background: 'color-mix(in srgb, var(--accent) 12%, transparent)', color: 'var(--accent)'
                      }}>
                        <UserPlus size={18} />
                      </span>
                      <div>
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Manual Invite</div>
                        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Quickly invite 1–2 students by email</div>
                      </div>
                    </div>

                    <form onSubmit={handleManualInvite} style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                      <input
                        type="text"
                        value={manualName}
                        onChange={(e) => setManualName(e.target.value)}
                        placeholder="Student name (optional)"
                        style={inputStyle()}
                      />
                      <input
                        type="email"
                        required
                        value={manualEmail}
                        onChange={(e) => setManualEmail(e.target.value)}
                        placeholder="Student email (required)"
                        style={inputStyle()}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                        <button
                          type="submit"
                          disabled={isInviting || !manualEmail.trim()}
                          style={primaryButton(isInviting || !manualEmail.trim(), {
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 13
                          })}
                        >
                          <Send size={14} /> {isInviting ? 'Sending...' : 'Send invite'}
                        </button>
                      </div>
                    </form>
                  </div>

                  {/* b) CSV Bulk Upload */}
                  <div style={{ ...cardStyle(isMobile), display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span style={{
                          width: 36, height: 36, borderRadius: 10,
                          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                          background: 'color-mix(in srgb, #10b981 12%, transparent)', color: '#10b981'
                        }}>
                          <FileSpreadsheet size={18} />
                        </span>
                        <div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>CSV Bulk Import</div>
                          <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>Upload a roster of up to 200 students</div>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleDownloadTemplate}
                        style={ghostButton({
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          fontSize: 12,
                          padding: '4px 8px'
                        })}
                      >
                        <Download size={13} /> Download template
                      </button>
                    </div>

                    <div style={{
                      padding: '16px',
                      borderRadius: 12,
                      border: '1.5px dashed var(--border-color)',
                      background: 'var(--input-bg)',
                      textAlign: 'center',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 8
                    }}>
                      <input
                        type="file"
                        id="csv-file-input"
                        accept=".csv"
                        onChange={handleCsvFileChange}
                        style={{ display: 'none' }}
                      />
                      <label
                        htmlFor="csv-file-input"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          cursor: 'pointer',
                          padding: '8px 16px',
                          borderRadius: 10,
                          background: 'var(--bg-card)',
                          border: '1px solid var(--border-color)',
                          fontSize: 13,
                          fontWeight: 650,
                          color: 'var(--text-primary)'
                        }}
                      >
                        <Upload size={14} /> Choose CSV File
                      </label>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                        {csvFile ? `${csvFile.name} (${csvParsedRows.length} valid students found)` : 'Expected columns: name, email'}
                      </span>
                    </div>

                    {csvParsedRows.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 }}>
                        <span style={{ fontSize: 12.5, color: '#10b981', fontWeight: 600 }}>
                          Ready to import {csvParsedRows.length} {csvParsedRows.length === 1 ? 'student' : 'students'}
                        </span>
                        <button
                          type="button"
                          onClick={handleImportCsv}
                          disabled={isImportingCsv}
                          style={primaryButton(isImportingCsv, {
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6,
                            fontSize: 13,
                            background: 'linear-gradient(135deg, #10b981, #059669)'
                          })}
                        >
                          <Check size={14} /> {isImportingCsv ? 'Importing...' : 'Confirm & Import'}
                        </button>
                      </div>
                    )}

                    {/* Result panel with counts */}
                    {lastImportResult && (
                      <div style={{
                        padding: '12px 14px',
                        borderRadius: 12,
                        background: 'color-mix(in srgb, var(--accent) 7%, var(--bg-card))',
                        border: '1px solid color-mix(in srgb, var(--accent) 25%, transparent)',
                        fontSize: 13,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6
                      }}>
                        <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>Import Results</div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <Pill tone="#10b981">{lastImportResult.counts.invited} invited</Pill>
                          {lastImportResult.counts.reinvited > 0 && <Pill tone="#10b981">{lastImportResult.counts.reinvited} reinvited</Pill>}
                          {lastImportResult.counts.already_member > 0 && <Pill tone="var(--accent)">{lastImportResult.counts.already_member} already enrolled</Pill>}
                          {lastImportResult.counts.not_found > 0 && <Pill tone="#ef4444">{lastImportResult.counts.not_found} not registered</Pill>}
                          {lastImportResult.counts.not_student > 0 && <Pill tone="#f59e0b">{lastImportResult.counts.not_student} not a student</Pill>}
                          {lastImportResult.counts.invalid > 0 && <Pill tone="#64748b">{lastImportResult.counts.invalid} invalid rows</Pill>}
                        </div>
                        {lastImportResult.notFoundEmails?.length > 0 && (
                          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                            <strong style={{ color: '#ef4444' }}>Notice:</strong> The following emails do not have a Spandan account yet: {lastImportResult.notFoundEmails.join(', ')}. Please ask them to register on Spandan first, then invite them.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Class Roster Header + Filter Pills */}
              <div style={{
                display: 'flex',
                alignItems: isMobile ? 'flex-start' : 'center',
                justifyContent: 'space-between',
                flexDirection: isMobile ? 'column' : 'row',
                gap: 12,
                marginBottom: 12
              }}>
                <SectionLabel style={{ margin: 0 }}>Class Roster</SectionLabel>

                {/* Filter Pills */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {filterChips.map((f) => {
                    const isSelected = peopleFilter === f.id
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setPeopleFilter(f.id)}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 999,
                          fontSize: 12,
                          fontWeight: isSelected ? 700 : 550,
                          border: '1px solid',
                          borderColor: isSelected ? 'var(--accent)' : 'var(--border-color)',
                          background: isSelected ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                          color: isSelected ? 'var(--accent)' : 'var(--text-secondary)',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        {f.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div style={{ ...cardStyle(isMobile), padding: 0, overflow: 'hidden', marginBottom: 28 }}>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13.5 }}>
                    <thead>
                      <tr style={{ background: 'var(--bg-secondary, #f8fafc)', borderBottom: '1px solid var(--border-color)' }}>
                        <th style={{ padding: '12px 18px', fontWeight: 600, color: '#64748b', fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Student / Email</th>
                        <th style={{ padding: '12px 18px', fontWeight: 600, color: '#64748b', fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Status</th>
                        <th style={{ padding: '12px 18px', fontWeight: 600, color: '#64748b', fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Invited Date</th>
                        <th style={{ padding: '12px 18px', fontWeight: 600, color: '#64748b', fontSize: 11.5, textTransform: 'uppercase', letterSpacing: '0.04em', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedRoster.length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ padding: '28px 18px', textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13.5 }}>
                            No students in this filter.
                          </td>
                        </tr>
                      ) : (
                        displayedRoster.map((person) => {
                          const isFromRemoval = person.previousStatus === 'removed' || (!person.previousStatus && person.removedAt)
                          const isFromDecline = person.previousStatus === 'declined' || person.previousStatus === 'invited'
                          const pendingReason = isFromRemoval
                            ? 'Previously removed'
                            : isFromDecline
                              ? 'Previously declined'
                              : 'Requested to join with class code'

                          return (
                            <tr
                              key={person._id}
                              style={{
                                borderBottom: '1px solid var(--border-color)',
                                background: person.rosterType === 'pending'
                                  ? 'color-mix(in srgb, #f59e0b 4%, var(--bg-card))'
                                  : 'transparent',
                                transition: 'background 0.15s ease'
                              }}
                            >
                              <td style={{ padding: '12px 18px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                  <div style={{
                                    width: 32,
                                    height: 32,
                                    borderRadius: '50%',
                                    background: '#e0e7ff',
                                    color: '#3730a3',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    fontWeight: 600,
                                    fontSize: 13,
                                    flexShrink: 0
                                  }}>
                                    {(person.name || person.email)?.charAt(0)?.toUpperCase() || 'S'}
                                  </div>
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontWeight: 650, color: 'var(--text-primary)' }}>
                                      {person.name || person.email}
                                    </div>
                                    <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                                      {person.rosterType === 'pending' ? (
                                        <>{person.email} · <span style={{ fontStyle: 'italic' }}>{pendingReason}</span></>
                                      ) : (
                                        person.name && person.email && person.name !== person.email ? person.email : ''
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>

                              <td style={{ padding: '12px 18px' }}>
                                {(() => {
                                  const pillStyles = {
                                    active: { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' },
                                    waiting: { bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' },
                                    not_signed_up: { bg: '#f8fafc', color: '#64748b', border: '#e2e8f0' },
                                    pending: { bg: '#fffbeb', color: '#b45309', border: '#fde68a' },
                                    removed: { bg: '#fff1f2', color: '#be123c', border: '#fecdd3' }
                                  }[person.rosterType] || { bg: '#f8fafc', color: '#64748b', border: '#e2e8f0' }
                                  return (
                                    <span style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 6,
                                      padding: '4px 10px',
                                      borderRadius: 999,
                                      fontSize: 12,
                                      fontWeight: 600,
                                      background: pillStyles.bg,
                                      color: pillStyles.color,
                                      border: `1px solid ${pillStyles.border}`,
                                      whiteSpace: 'nowrap'
                                    }}>
                                      {person.statusLabel}
                                    </span>
                                  )
                                })()}
                              </td>

                              <td style={{ padding: '12px 18px', color: 'var(--text-secondary)', fontSize: 13 }}>
                                {formatRosterDate(person.invitedAt)}
                              </td>

                              <td style={{ padding: '12px 18px', textAlign: 'right' }}>
                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                  {person.rosterType === 'active' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleViewPerformance(person)}
                                        title="View detailed performance"
                                        style={ghostButton({
                                          padding: '5px 10px',
                                          fontSize: 12.5,
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4
                                        })}
                                      >
                                        <Eye size={13} /> View
                                      </button>
                                      {!isArchived && (
                                        <button
                                          type="button"
                                          onClick={() => setStudentToRemove(person)}
                                          title="Remove student from class (retaining historical data)"
                                          style={ghostButton({
                                            padding: '5px 10px',
                                            fontSize: 12.5,
                                            color: '#ef4444',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 4
                                          })}
                                        >
                                          <UserX size={13} /> Remove
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {person.rosterType === 'pending' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleMemberAction(person.studentId || person._id, 'approve')}
                                        style={{
                                          padding: '5px 10px',
                                          borderRadius: 10,
                                          fontSize: 12.5,
                                          fontWeight: 650,
                                          cursor: 'pointer',
                                          border: 'none',
                                          background: '#10b981',
                                          color: '#fff',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4
                                        }}
                                      >
                                        <UserCheck size={13} /> Approve
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleMemberAction(person.studentId || person._id, 'reject')}
                                        style={ghostButton({
                                          padding: '5px 10px',
                                          fontSize: 12.5,
                                          color: '#ef4444',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: 4
                                        })}
                                      >
                                        <X size={13} /> Reject
                                      </button>
                                    </>
                                  )}

                                  {(person.rosterType === 'waiting' || person.rosterType === 'not_signed_up') && (
                                    <>
                                      {!isArchived && (
                                        <button
                                          type="button"
                                          onClick={() => handleCancelInvite(person._id)}
                                          title="Cancel invite"
                                          style={ghostButton({
                                            padding: '5px 10px',
                                            fontSize: 12.5,
                                            color: '#ef4444',
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 4
                                          })}
                                        >
                                          <X size={13} /> Cancel invite
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {person.rosterType === 'removed' && (
                                    <>
                                      {!isArchived && (
                                        <button
                                          type="button"
                                          onClick={() => handleQuickReinvite(person.email, person.name)}
                                          disabled={reinvitingEmail === person.email}
                                          title="Re-invite student to this class"
                                          style={ghostButton({
                                            padding: '5px 10px',
                                            fontSize: 12.5,
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            gap: 4,
                                            opacity: reinvitingEmail === person.email ? 0.6 : 1,
                                            cursor: reinvitingEmail === person.email ? 'not-allowed' : 'pointer'
                                          })}
                                        >
                                          <UserPlus size={13} /> {reinvitingEmail === person.email ? 'Re-inviting...' : 'Re-invite'}
                                        </button>
                                      )}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {activeTab === 'performance' && (
            <>
              {/* Performance Tab Header + Export CSV Action */}
              <div style={{
                display: 'flex',
                alignItems: isMobile ? 'flex-start' : 'center',
                justifyContent: 'space-between',
                flexDirection: isMobile ? 'column' : 'row',
                gap: 16,
                marginBottom: 20
              }}>
                <div>
                  <SectionLabel style={{ margin: 0 }}>Class Performance & Analytics</SectionLabel>
                  <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                    Track student engagement, attendance rate, and response accuracy across all completed sessions.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportClassCsv}
                  title="Download whole class roster and performance as CSV"
                  style={primaryButton(false, {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 18px',
                    fontSize: 13.5
                  })}
                >
                  <Download size={15} /> Export CSV
                </button>
              </div>

              {/* Summary Tiles from existing stats */}
              <TileGrid isMobile={isMobile} cols={3} style={{ marginBottom: 24 }}>
                <StatTile
                  icon={Users}
                  label="Enrolled Students"
                  value={activeMembers.length}
                  sub="Active class members"
                  tint="var(--accent)"
                  isMobile={isMobile}
                />
                <StatTile
                  icon={Library}
                  label="Average Attendance"
                  value={`${membersData.avgAttendance ?? stats?.avgAttendance ?? (activeMembers.length > 0 ? Math.round(activeMembers.reduce((sum, m) => sum + (m.attendanceRate ?? (m.sessionsPossible > 0 ? Math.round((m.sessionsAttended / m.sessionsPossible) * 100) : 0)), 0) / activeMembers.length) : 0)}%`}
                  sub={`${sessions.length} total sessions hosted`}
                  tint="#10b981"
                  isMobile={isMobile}
                />
                <StatTile
                  icon={Award}
                  label="Class Accuracy"
                  value={`${stats?.averageAccuracy ?? (activeMembers.reduce((acc, m) => acc + (m.pollsAttempted || 0), 0) > 0 ? Math.round((activeMembers.reduce((acc, m) => acc + (m.correctCount || 0), 0) / activeMembers.reduce((acc, m) => acc + (m.pollsAttempted || 0), 0)) * 100) : 0)}%`}
                  sub={`${activeMembers.reduce((acc, m) => acc + (m.pollsAttempted || 0), 0)} total polls attempted`}
                  tint="#8b5cf6"
                  isMobile={isMobile}
                />
              </TileGrid>

              {/* Whole-Class Performance List */}
              <SectionLabel actions={<span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{activeMembers.length} students</span>}>
                Student Performance Breakdown
              </SectionLabel>

              <div style={{ ...cardStyle(isMobile), padding: 0, overflow: 'hidden' }}>
                {activeMembers.length === 0 ? (
                  <div style={{ padding: 32 }}>
                    <EmptyState
                      icon={Award}
                      title="No student performance data"
                      description="Once students join and participate in class sessions, their performance metrics will appear here."
                    />
                  </div>
                ) : (
                  <div>
                    <div style={{ overflowX: 'auto' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13.5 }}>
                        <thead>
                          <tr style={{ background: 'color-mix(in srgb, var(--text-secondary) 5%, var(--bg-card))', borderBottom: '1px solid var(--border-color)' }}>
                            <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Student</th>
                            {!isMobile && <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Email</th>}
                            <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Sessions Attended</th>
                            <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Polls Attempted</th>
                            <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Correct (Count + %)</th>
                            <th style={{ padding: '14px 18px', fontWeight: 700, color: 'var(--text-secondary)', fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.05em', textAlign: 'right' }}>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleStudents.map((student) => {
                            const totalSess = membersData.totalClassSessions || sessions.length || 0
                            return (
                              <tr
                                key={student._id}
                                style={{
                                  borderBottom: '1px solid var(--border-color)',
                                  transition: 'background 0.15s ease'
                                }}
                              >
                                <td style={{ padding: '12px 18px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                    <div style={{
                                      width: 32,
                                      height: 32,
                                      borderRadius: '50%',
                                      background: 'var(--accent-gradient)',
                                      color: '#fff',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      fontWeight: 700,
                                      fontSize: 13,
                                      flexShrink: 0
                                    }}>
                                      {student.name?.charAt(0)?.toUpperCase() || 'S'}
                                    </div>
                                    <div style={{ minWidth: 0 }}>
                                      <div style={{ fontWeight: 650, color: 'var(--text-primary)' }}>{student.name}</div>
                                      {isMobile && <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>{student.email}</div>}
                                    </div>
                                  </div>
                                </td>

                                {!isMobile && (
                                  <td style={{ padding: '12px 18px', color: 'var(--text-secondary)', fontSize: 13 }}>
                                    {student.email}
                                  </td>
                                )}

                                <td style={{ padding: '12px 18px', color: 'var(--text-primary)' }}>
                                  <div style={{ fontWeight: 650 }}>
                                    {student.sessionsAttended} / {student.sessionsPossible ?? totalSess}
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                                    {student.attendanceRate ?? (student.sessionsPossible > 0 ? Math.round((student.sessionsAttended / student.sessionsPossible) * 100) : 0)}% rate
                                    {student.sessionsPossible != null && student.sessionsPossible < totalSess && (
                                      <span> · {student.sessionsAttended}/{totalSess} total</span>
                                    )}
                                  </div>
                                </td>

                                <td style={{ padding: '12px 18px', color: 'var(--text-primary)' }}>
                                  <div style={{ fontWeight: 650 }}>
                                    {student.pollsAttempted}
                                    {student.pollsLaunched != null && student.pollsLaunched > 0 && (
                                      <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>
                                        {' '}/ {student.pollsLaunched}
                                      </span>
                                    )}
                                  </div>
                                  {student.pollsMissed != null && student.pollsMissed > 0 ? (
                                    <div style={{ fontSize: 11.5, color: '#f59e0b', marginTop: 2 }}>
                                      {student.pollsMissed} missed
                                    </div>
                                  ) : (
                                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                                      attempted
                                    </div>
                                  )}
                                </td>

                                <td style={{ padding: '12px 18px' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <span style={{ fontWeight: 650, color: 'var(--text-primary)' }}>
                                      {student.correctCount}
                                    </span>
                                    <Pill tone={student.accuracy >= 70 ? '#10b981' : student.accuracy >= 40 ? '#f59e0b' : 'var(--text-secondary)'}>
                                      {student.accuracy}%
                                    </Pill>
                                  </div>
                                </td>

                                <td style={{ padding: '12px 18px', textAlign: 'right' }}>
                                  <button
                                    type="button"
                                    onClick={() => handleViewPerformance(student)}
                                    title="View detailed performance"
                                    style={ghostButton({
                                      padding: '5px 10px',
                                      fontSize: 12.5,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 4
                                    })}
                                  >
                                    <Eye size={13} /> View
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Show more / Show less toggle */}
                    {activeMembers.length > INITIAL_STUDENT_COUNT && (
                      <div style={{
                        padding: '12px 18px',
                        borderTop: '1px solid var(--border-color)',
                        background: 'var(--input-bg)',
                        textAlign: 'center'
                      }}>
                        <button
                          type="button"
                          onClick={() => setShowAllStudents(!showAllStudents)}
                          style={{
                            background: 'transparent',
                            border: 'none',
                            color: 'var(--accent)',
                            fontWeight: 650,
                            fontSize: 13.5,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 6
                          }}
                        >
                          {showAllStudents ? (
                            <>Show less <ChevronUp size={16} /></>
                          ) : (
                            <>Show more ({activeMembers.length - INITIAL_STUDENT_COUNT} more) <ChevronDown size={16} /></>
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>


      {/* Centered Modal Overlay: Person-Wise Performance Panel */}
      {selectedStudent && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="student-performance-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setSelectedStudent(null)
              setStudentPerformance(null)
            }
          }}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15,23,42,0.65)',
            backdropFilter: 'blur(4px)',
            zIndex: 95,
            display: 'flex',
            alignItems: isMobile ? 'stretch' : 'center',
            justifyContent: 'center',
            padding: isMobile ? 0 : 20,
            boxSizing: 'border-box'
          }}
        >
          <div style={{
            width: isMobile ? '100%' : 'min(920px, 92vw)',
            maxWidth: '100%',
            height: isMobile ? '100%' : 'auto',
            maxHeight: isMobile ? '100vh' : '86vh',
            background: 'var(--bg-card)', // Solid opaque background
            border: isMobile ? 'none' : '1px solid var(--border-color)',
            borderRadius: isMobile ? 0 : 16,
            display: 'flex',
            flexDirection: 'column',
            boxShadow: isMobile ? 'none' : '0 20px 45px rgba(0,0,0,0.30)',
            overflow: 'hidden',
            boxSizing: 'border-box'
          }}>
            {/* Header: sticky inside the dialog */}
            <div style={{
              position: 'sticky',
              top: 0,
              zIndex: 2,
              background: 'var(--bg-card)',
              padding: isMobile ? '16px 18px' : '20px 24px',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexShrink: 0
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <div style={{
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  background: 'var(--accent-gradient)',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 700,
                  fontSize: 16,
                  flexShrink: 0
                }}>
                  {selectedStudent.name?.charAt(0)?.toUpperCase() || 'S'}
                </div>
                <div>
                  <h3 id="student-performance-modal-title" style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                    {selectedStudent.name}
                  </h3>
                  <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {selectedStudent.email}
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close"
                onClick={() => { setSelectedStudent(null); setStudentPerformance(null) }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  padding: 6,
                  borderRadius: 8,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center'
                }}
              >
                <X size={20} />
              </button>
            </div>

            {/* Content: body scrolls inside the dialog */}
            <div style={{ flex: 1, padding: isMobile ? '18px 16px' : '24px 28px', overflowY: 'auto' }}>
              {studentPerfLoading ? (
                <div style={{ textAlign: 'center', padding: '60px 0', color: 'var(--text-secondary)' }}>
                  <div style={{
                    width: 36,
                    height: 36,
                    border: '3px solid var(--border-color)',
                    borderTopColor: 'var(--accent)',
                    borderRadius: '50%',
                    animation: 'spin 1s linear infinite',
                    margin: '0 auto 12px'
                  }} />
                  <p style={{ margin: 0, fontSize: 13.5 }}>Loading performance details...</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
                  <SectionLabel>Class Performance Summary</SectionLabel>

                  <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                    <StatTile
                      icon={Library}
                      label="Attendance"
                      value={`${selectedStudent.sessionsAttended} / ${selectedStudent.sessionsPossible ?? (membersData.totalClassSessions || sessions.length)}`}
                      sub={
                        selectedStudent.sessionsPossible != null
                          ? `${selectedStudent.attendanceRate ?? (selectedStudent.sessionsPossible > 0 ? Math.round((selectedStudent.sessionsAttended / selectedStudent.sessionsPossible) * 100) : 0)}% rate${selectedStudent.sessionsPossible < (membersData.totalClassSessions || sessions.length) ? ` (${selectedStudent.sessionsAttended}/${membersData.totalClassSessions || sessions.length} total)` : ' since joined'}`
                          : membersData.totalClassSessions > 0
                            ? `${Math.round((selectedStudent.sessionsAttended / membersData.totalClassSessions) * 100)}% attendance rate`
                            : 'No sessions hosted'
                      }
                      tint="var(--accent)"
                      isMobile
                    />
                    <StatTile
                      icon={MessageSquare}
                      label="Polls Answered"
                      value={`${selectedStudent.pollsAttempted}${selectedStudent.pollsLaunched != null && selectedStudent.pollsLaunched > 0 ? ` / ${selectedStudent.pollsLaunched}` : ''}`}
                      sub={selectedStudent.pollsMissed != null && selectedStudent.pollsMissed > 0 ? `${selectedStudent.pollsMissed} missed while present` : 'In attended sessions'}
                      tint="#0ea5e9"
                      isMobile
                    />
                    <StatTile
                      icon={CircleAlert}
                      label="Polls Missed"
                      value={`${selectedStudent.pollsMissed ?? (studentPerformance?.pollsMissed ?? 0)}`}
                      sub="Missed while present"
                      tint="#f59e0b"
                      isMobile
                    />
                    <StatTile
                      icon={Award}
                      label="Accuracy"
                      value={`${selectedStudent.accuracy}%`}
                      sub={`${selectedStudent.correctCount} of ${selectedStudent.pollsAttempted} correct`}
                      tint="#10b981"
                      tone={selectedStudent.accuracy >= 70 ? '#10b981' : undefined}
                      isMobile
                    />
                  </div>

                  <div style={{
                    padding: '12px 14px',
                    borderRadius: 14,
                    background: 'var(--input-bg)',
                    border: '1px solid var(--border-color)',
                    fontSize: 13,
                    color: 'var(--text-secondary)'
                  }}>
                    <span>Last active in class: </span>
                    <strong style={{ color: 'var(--text-primary)' }}>
                      {selectedStudent.lastActive ? new Date(selectedStudent.lastActive).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Never'}
                    </strong>
                  </div>

                  {/* Per-Session Breakdown */}
                  <SectionLabel>Per-Session Breakdown</SectionLabel>

                  {studentPerformance?.sessions && studentPerformance.sessions.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {studentPerformance.sessions.map((sess) => {
                        const isPreJoin = sess.status === 'before_join' || sess.isBeforeJoin
                        const isRemoved = sess.status === 'during_removal' || sess.isDuringRemoval || sess.coverage === 'during_removal'
                        const isDeclined = sess.status === 'during_declined' || sess.isDuringDeclined || sess.coverage === 'during_declined'
                        return (
                          <div
                            key={sess.roomId}
                            style={{
                              padding: '12px 14px',
                              borderRadius: 12,
                              background: sess.attended
                                ? 'var(--bg-card)'
                                : 'color-mix(in srgb, var(--text-secondary) 4%, var(--bg-card))',
                              border: '1px solid var(--border-color)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 12
                            }}
                          >
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <span style={{ fontSize: 13.5, fontWeight: 650, color: 'var(--text-primary)' }}>
                                  {sess.roomName}
                                </span>
                                {isPreJoin ? (
                                  <Pill tone="var(--text-secondary)">Before joined</Pill>
                                ) : isRemoved ? (
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <Pill tone="var(--text-secondary)">Missed</Pill>
                                    <Pill tone="#f59e0b">Removed</Pill>
                                  </div>
                                ) : isDeclined ? (
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <Pill tone="var(--text-secondary)">Missed</Pill>
                                    <Pill tone="#64748b">Declined</Pill>
                                  </div>
                                ) : sess.attended ? (
                                  <Pill tone="#10b981">Attended</Pill>
                                ) : (
                                  <Pill tone="var(--text-secondary)">Missed</Pill>
                                )}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 3 }}>
                                {new Date(sess.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                              </div>
                            </div>

                            <div style={{ textAlign: 'right' }}>
                              {isPreJoin ? (
                                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                  Not enrolled yet
                                </span>
                              ) : isRemoved ? (
                                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                  <span>Removed from class</span> · <span>Not in class</span>
                                </span>
                              ) : isDeclined ? (
                                <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                  Declined invite
                                </span>
                              ) : sess.attended ? (
                                sess.totalQuestions === 0 ? (
                                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                    No polls in this session
                                  </span>
                                ) : (
                                  <div>
                                    <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                                      {sess.pollsAttempted} / {sess.totalQuestions} answered
                                    </div>
                                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                                      {sess.pollsAttempted > 0 ? (
                                        <span>{sess.correctCount} / {sess.pollsAttempted} correct ({sess.accuracy}%)</span>
                                      ) : (
                                        <span>0 answered</span>
                                      )}
                                      {sess.pollsMissed > 0 && (
                                        <span style={{ color: '#f59e0b' }}> · {sess.pollsMissed} missed</span>
                                      )}
                                    </div>
                                  </div>
                                )
                              ) : (
                                <div>
                                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                                    Did not attend
                                  </span>
                                  {sess.totalQuestions > 0 && (
                                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                                      {sess.totalQuestions} {sess.totalQuestions === 1 ? 'poll' : 'polls'} held
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p style={{ fontSize: 13, color: 'var(--text-secondary)', margin: 0 }}>
                      No session history recorded yet.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Start New Session Modal */}
      {showSessionModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15,23,42,0.65)',
          backdropFilter: 'blur(4px)',
          zIndex: 80,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          boxSizing: 'border-box'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 480,
            background: 'var(--bg-card)', // Solid opaque background
            borderRadius: 20,
            border: '1px solid var(--border-color)',
            boxShadow: '0 20px 45px rgba(0,0,0,0.22)',
            overflow: 'hidden',
            boxSizing: 'border-box'
          }}>
            <div style={{
              padding: '20px 24px',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{
                  width: 36,
                  height: 36,
                  borderRadius: 10,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                  color: 'var(--accent)'
                }}>
                  <Play size={18} />
                </span>
                <div>
                  <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>
                    Start New Session
                  </h2>
                  <p style={{ margin: '2px 0 0', fontSize: 12.5, color: 'var(--text-secondary)' }}>
                    {cls.name}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSessionModal(false)}
                style={{ background: 'transparent', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4 }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleStartSession} style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 650, color: 'var(--text-primary)', marginBottom: 6 }}>
                  Session Name <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder={`e.g. ${cls.name} - Lecture ${sessions.length + 1}`}
                  value={sessionName}
                  onChange={(e) => setSessionName(e.target.value)}
                  style={inputStyle()}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 650, color: 'var(--text-primary)', marginBottom: 6 }}>
                  Teaching Mode
                </label>
                <div style={{ display: 'flex', gap: 10, flexDirection: isMobile ? 'column' : 'row' }}>
                  <ChoiceCard
                    icon={Mic}
                    title="Live Audio"
                    description="Real-time mic transcription"
                    active={sessionMode === 'normal'}
                    onClick={() => setSessionMode('normal')}
                  />
                  <ChoiceCard
                    icon={Clapperboard}
                    title="Video Mode"
                    description="YouTube lecture link"
                    active={sessionMode === 'video'}
                    onClick={() => setSessionMode('video')}
                  />
                </div>
              </div>

              {sessionMode === 'video' && (
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 650, color: 'var(--text-primary)', marginBottom: 6 }}>
                    YouTube Video URL <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <input
                    type="url"
                    required
                    placeholder="https://www.youtube.com/watch?v=..."
                    value={videoUrl}
                    onChange={(e) => setVideoUrl(e.target.value)}
                    style={inputStyle()}
                  />
                </div>
              )}

              {hasAnyLiveClassSession && (
                <div style={{
                  padding: '10px 14px',
                  borderRadius: 12,
                  background: 'color-mix(in srgb, #ef4444 12%, var(--bg-card))',
                  border: '1px solid color-mix(in srgb, #ef4444 35%, transparent)',
                  color: '#ef4444',
                  fontSize: 13,
                  fontWeight: 600
                }}>
                  End the current live session first.
                </div>
              )}

              <div style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'flex-end',
                gap: 10,
                marginTop: 8,
                paddingTop: 16,
                borderTop: '1px solid var(--border-color)'
              }}>
                <button
                  type="button"
                  onClick={() => setShowSessionModal(false)}
                  style={ghostButton()}
                  disabled={isStartingSession}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={primaryButton(hasAnyLiveClassSession || !sessionName.trim() || isStartingSession)}
                  disabled={hasAnyLiveClassSession || !sessionName.trim() || isStartingSession}
                >
                  {isStartingSession ? 'Launching...' : 'Launch Session'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Soft Remove Student */}
      {studentToRemove && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15,23,42,0.65)',
          backdropFilter: 'blur(4px)',
          zIndex: 90,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          boxSizing: 'border-box'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 440,
            background: 'var(--bg-card)', // Solid opaque background
            borderRadius: 20,
            border: '1px solid var(--border-color)',
            boxShadow: '0 20px 45px rgba(0,0,0,0.22)',
            padding: 24,
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <span style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'color-mix(in srgb, #ef4444 12%, transparent)',
                color: '#ef4444'
              }}>
                <UserX size={20} />
              </span>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                  Remove Student from Class?
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  {studentToRemove.name} ({studentToRemove.email})
                </p>
              </div>
            </div>

            <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 20px' }}>
              All responses, attendance, and scores for this student are permanently preserved. If this student attempts to re-join using the class code, their request will be placed on hold until you approve it.
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                onClick={() => setStudentToRemove(null)}
                style={ghostButton()}
                disabled={isRemoving}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRemove}
                disabled={isRemoving}
                style={{
                  padding: '10px 18px',
                  borderRadius: 12,
                  fontSize: 13.5,
                  fontWeight: 650,
                  cursor: isRemoving ? 'not-allowed' : 'pointer',
                  border: 'none',
                  background: '#ef4444',
                  color: '#fff',
                  boxShadow: '0 4px 14px rgba(239,68,68,0.30)'
                }}
              >
                {isRemoving ? 'Removing...' : 'Remove Student'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal: Archive Class */}
      {showArchiveModal && (
        <div style={{
          position: 'fixed',
          inset: 0,
          background: 'rgba(15,23,42,0.65)',
          backdropFilter: 'blur(4px)',
          zIndex: 90,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 16,
          boxSizing: 'border-box'
        }}>
          <div style={{
            width: '100%',
            maxWidth: 440,
            background: 'var(--bg-card)', // Solid opaque background
            borderRadius: 20,
            border: '1px solid var(--border-color)',
            boxShadow: '0 20px 45px rgba(0,0,0,0.22)',
            padding: 24,
            boxSizing: 'border-box'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              <span style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--badge-archived-bg, #f1f5f9)',
                color: 'var(--badge-archived-color, #475569)',
                border: '1px solid var(--badge-archived-border, #cbd5e1)'
              }}>
                <Archive size={20} />
              </span>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: 'var(--text-primary)' }}>
                  Archive Class Series?
                </h3>
                <p style={{ margin: '2px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  {cls.name} ({cls.code})
                </p>
              </div>
            </div>

            <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 20px' }}>
              Archiving ends this class series without deleting any data. All past sessions, enrolled students, attendance records, responses, and CSV exports remain completely accessible. New sessions cannot be started and new students cannot join while archived. You can restore this class at any time.
            </p>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                onClick={() => setShowArchiveModal(false)}
                style={ghostButton()}
                disabled={isArchiving}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleArchiveClass}
                disabled={isArchiving}
                onMouseEnter={(e) => {
                  if (!isArchiving) e.currentTarget.style.background = '#be123c'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = '#e11d48'
                }}
                style={{
                  padding: '10px 18px',
                  borderRadius: 12,
                  fontSize: 13.5,
                  fontWeight: 650,
                  cursor: isArchiving ? 'not-allowed' : 'pointer',
                  border: 'none',
                  background: '#e11d48',
                  color: '#ffffff',
                  opacity: isArchiving ? 0.6 : 1,
                  boxShadow: '0 4px 14px rgba(225,29,72,0.28)'
                }}
              >
                {isArchiving ? 'Archiving...' : 'Archive class'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Session Confirmation Modal */}
      {sessionToDelete && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(2, 6, 23, 0.65)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16
          }}
        >
          <div
            style={{
              ...cardStyle(isMobile),
              width: '100%',
              maxWidth: 440,
              padding: '24px',
              boxShadow: '0 24px 60px rgba(0,0,0,0.35)'
            }}
          >
            <h3 style={{ margin: '0 0 10px', fontSize: 16.5, fontWeight: 700, color: 'var(--text-primary)' }}>
              Delete session?
            </h3>
            <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', lineHeight: 1.5, margin: '0 0 20px' }}>
              This permanently removes “{sessionToDelete.name}” and its questions, responses, and attendance for this session. The class series and other sessions stay. This cannot be undone.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button
                type="button"
                onClick={() => setSessionToDelete(null)}
                style={ghostButton()}
                disabled={isDeletingSession}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteSession}
                disabled={isDeletingSession}
                onMouseEnter={(e) => {
                  if (!isDeletingSession) e.currentTarget.style.background = '#be123c'
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = '#e11d48'
                }}
                style={{
                  padding: '10px 18px',
                  borderRadius: 12,
                  fontSize: 13.5,
                  fontWeight: 650,
                  cursor: isDeletingSession ? 'not-allowed' : 'pointer',
                  border: 'none',
                  background: '#e11d48',
                  color: '#ffffff',
                  opacity: isDeletingSession ? 0.6 : 1,
                  boxShadow: '0 4px 14px rgba(225,29,72,0.28)'
                }}
              >
                {isDeletingSession ? 'Deleting...' : 'Delete session'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
