import React, { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import useRoomStore from '../stores/roomStore'
import Sidebar from '../components/Sidebar'
import useIsMobile from '../hooks/useIsMobile'
import { PageHeader, pageWash, inputStyle, RoomCard, Pill, EmptyState, iconButton } from '../components/AppUI'
import { SectionLabel } from '../components/InsightUI'
import { API_URL } from '../config.js'
import { Clapperboard, Download, History as HistoryIcon, Mic, MonitorSpeaker, Search as SearchIcon } from 'lucide-react'
import { Ico } from '../components/icons'
import { showAlert } from '../lib/appDialog'

function RoomHistoryPage() {
  const navigate = useNavigate()
  const isMobile = useIsMobile()
  const { user, token } = useAuthStore()
  const { rooms, isLoading, fetchRooms, setAuthToken } = useRoomStore()
  const [downloadingId, setDownloadingId] = React.useState(null)
  const [query, setQuery] = React.useState('')

  // Download a room's complete results as a CSV (teacher-only endpoint; needs the auth
  // header, so we fetch as a Blob and trigger the download rather than using a plain link).
  const downloadCsv = async (room) => {
    setDownloadingId(room._id)
    try {
      const res = await fetch(`${API_URL}/responses/room/${room._id}/export`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      if (!res.ok) throw new Error('Export failed')
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const date = room.endedAt ? new Date(room.endedAt).toISOString().slice(0, 10) : 'session'
      const safe = (room.name || 'room').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60)
      a.href = url
      a.download = `Spandan_${safe}_${date}.csv`
      document.body.appendChild(a); a.click(); a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      showAlert('Could not download the results CSV. Please try again.', { title: 'Download failed' })
    } finally {
      setDownloadingId(null)
    }
  }

  useEffect(() => {
    if (token) {
      setAuthToken(token)
      // Students use dedicated endpoint for their room history
      if (user?.role === 'student') {
        useRoomStore.getState().fetchStudentRoomHistory()
      } else {
        fetchRooms()
      }
    }
  }, [token, user?.role])

  // Filter ended rooms for teacher view (newest first), then by the search box (name or code)
  const endedRooms = (rooms?.filter(r => r.endedAt) || []).slice().sort((a, b) => new Date(b.endedAt) - new Date(a.endedAt))
  const q = query.trim().toLowerCase()
  const shown = q ? endedRooms.filter(r => (r.name || '').toLowerCase().includes(q) || (r.code || '').toLowerCase().includes(q)) : endedRooms
  const isTeacher = user?.role === 'teacher'

  return (
    <div style={{ display: 'flex', minHeight: '100vh', maxWidth: '100%', boxSizing: 'border-box', background: 'var(--bg-primary)', fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif' }}>
      <Sidebar user={user} />

      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', marginLeft: 'var(--sidebar-width, 240px)', maxWidth: '100%', boxSizing: 'border-box' }}>
        <PageHeader isMobile={isMobile} icon={HistoryIcon} title="Room History" subtitle="View your past rooms" />

        {/* Content */}
        <div style={{ flex: 1, padding: isMobile ? '16px' : '28px 32px 32px', maxWidth: '100%', boxSizing: 'border-box', background: pageWash }}>
          <SectionLabel actions={endedRooms.length > 3 && (
            <input type="search" className="app-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name or code" aria-label="Search rooms"
              style={inputStyle({ width: isMobile ? '100%' : 260, padding: '9px 12px', fontSize: 13 })} />
          )}>
            {`Ended rooms${endedRooms.length ? ` · ${q ? `${shown.length} of ${endedRooms.length}` : endedRooms.length}` : ''}`}
          </SectionLabel>

          {isLoading ? (
            <div style={{ textAlign: 'center', padding: '48px 24px', color: 'var(--text-secondary)' }}>Loading rooms…</div>
          ) : shown.length > 0 ? (
            <div data-tour="history-list" style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(280px, 1fr))', gap: '16px' }}>
              {shown.map((room, i) => (
                <RoomCard
                  key={room._id}
                  icon={room.settings?.mode === 'video' ? Clapperboard : (room.settings?.mode === 'meeting' ? MonitorSpeaker : Mic)}
                  tint={room.settings?.mode === 'video' ? '#ec4899' : (room.settings?.mode === 'meeting' ? '#0ea5e9' : '#64748b')}
                  title={room.name}
                  code={room.code}
                  status={<span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}><Pill tone="#64748b">{`Ended ${room.endedAt ? new Date(room.endedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}`}</Pill>{room.role === 'cohost' && <Pill tone="#8b5cf6">Co-host</Pill>}</span>}
                  actionLabel="View Results →"
                  tourAction={i === 0 ? 'view-results' : undefined}
                  onAction={() => navigate(`/${isTeacher ? 'teacher' : 'student'}/room/${room._id}/results`)}
                  extraActions={isTeacher && (
                    <button
                      type="button"
                      data-tour={i === 0 ? 'csv-button' : undefined}
                      onClick={(e) => { e.stopPropagation(); downloadCsv(room) }}
                      disabled={downloadingId === room._id}
                      title="Download complete results as CSV"
                      aria-label={`Download results CSV for ${room.name}`}
                      style={{ ...iconButton('var(--accent)'), width: 'auto', padding: '0 12px', fontSize: 12.5, cursor: downloadingId === room._id ? 'wait' : 'pointer' }}
                    >
                      {downloadingId === room._id ? '…' : <><Ico as={Download} /> CSV</>}
                    </button>
                  )}
                />
              ))}
            </div>
          ) : q ? (
            <EmptyState icon={SearchIcon} title="No rooms match your search" description={`Nothing named or coded "${query}". Try a shorter search.`} />
          ) : (
            <EmptyState icon={HistoryIcon} title="No ended rooms yet" description="Rooms you end will appear here for review." />
          )}
        </div>
      </div>
    </div>
  )
}

export default RoomHistoryPage
