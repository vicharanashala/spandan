import React, { useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import useThemeStore from './stores/themeStore'
import useAuthStore from './stores/authStore'
import useSocketStore from './stores/socketStore'
import ProtectedRoute from './components/ProtectedRoute'
import AuthPage from './pages/AuthPage'
import AuthCallback from './pages/AuthCallback'
import ResetPasswordPage from './pages/ResetPasswordPage'
import DashboardPage from './pages/DashboardPage'
import StudentDashboard from './pages/StudentDashboard'
import RoomDetailPage from './pages/RoomDetailPage'
import StudentRoomPage from './pages/StudentRoomPage'
import CreateRoomPage from './pages/CreateRoomPage'
import ManageRoomPage from './pages/ManageRoomPage'
import JoinRoomPage from './pages/JoinRoomPage'
import RoomHistoryPage from './pages/RoomHistoryPage'
import CohostJoinPage from './pages/CohostJoinPage'
import RoomResultsPage from './pages/RoomResultsPage'
import ProfilePage from './pages/ProfilePage'
import HelpModal from './components/HelpModal'
import Tour from './components/Tour'
import AdminPage from './pages/AdminPage'
import TermsPage from './pages/TermsPage'
import TermsGate from './components/TermsGate'
import ResearchNoticeGate from './components/ResearchNoticeGate'
import ResearchOptOutDialog from './components/ResearchOptOutDialog'
import AppDialog from './components/AppDialog'
import { isTokenExpired } from './lib/jwt.js'
import { useOfflineSync } from './hooks/useOfflineSync.js'

function App() {
  const { isDark } = useThemeStore()
  const { token, isAuthenticated } = useAuthStore()
  const { connect, disconnect } = useSocketStore()
  const { isOnline, pendingCount, isSyncing, syncNotice, flushQueue } = useOfflineSync()

  // On load, if the persisted token is already expired (e.g. the app was opened from a bookmark with a
  // cached session), drop it immediately so the user lands on the login screen with a clear message
  // instead of a logged-in-looking UI that only fails when they try to answer. This backs up the
  // onRehydrateStorage check in authStore for any timing edge.
  useEffect(() => {
    const { token: t } = useAuthStore.getState()
    if (t && isTokenExpired(t)) {
      useAuthStore.getState().handleSessionExpired()
    }
  }, [])

  // Connect socket when user is authenticated with valid token
  useEffect(() => {
    if (token && isAuthenticated) {
      console.log('App: connecting socket with token')
      connect(token)
    } else {
      console.log('App: disconnecting socket')
      disconnect()
    }
  }, [token, isAuthenticated, connect, disconnect])

  // Cleanup socket on unmount
  useEffect(() => {
    return () => {
      disconnect()
    }
  }, [disconnect])

  useEffect(() => {
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark')
    } else {
      document.documentElement.removeAttribute('data-theme')
    }
  }, [isDark])

  const showSyncPill = !isOnline || pendingCount > 0 || isSyncing || syncNotice

  return (
    <BrowserRouter basename="/spandan">
      {/* Mounted once for every page: the ⓘ help popup and the guided tour overlay (auto-starts per page). */}
      <HelpModal />
      <Tour />
      {/* Blocking accept-terms screen for signed-in accounts that have not accepted the current terms. */}
      <TermsGate />
      {/* One-time research notice, shown after the terms are accepted. */}
      <ResearchNoticeGate />
      {/* Research opt-out dialog, opened from the sidebar button above the profile card. */}
      <ResearchOptOutDialog />
      <AppDialog />
      {showSyncPill && (
        <div
          role="status"
          aria-live="polite"
          style={{
            position: 'fixed',
            bottom: '16px',
            right: '16px',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            padding: '10px 14px',
            borderRadius: '10px',
            fontSize: '13px',
            fontWeight: 600,
            color: '#fff',
            boxShadow: '0 8px 24px rgba(0,0,0,0.22)',
            background: !isOnline
              ? '#b45309'
              : isSyncing
                ? '#2563eb'
                : pendingCount > 0
                  ? '#d97706'
                  : syncNotice?.kind === 'dropped'
                    ? '#dc2626'
                    : '#059669'
          }}
        >
          <span>
            {!isOnline
              ? pendingCount > 0
                ? `Offline — ${pendingCount} ${pendingCount === 1 ? 'answer' : 'answers'} saved locally`
                : 'You are offline — answers will save locally'
              : isSyncing
                ? `Syncing ${pendingCount} saved ${pendingCount === 1 ? 'answer' : 'answers'}…`
                : pendingCount > 0
                  ? `${pendingCount} ${pendingCount === 1 ? 'answer' : 'answers'} waiting to sync`
                  : syncNotice?.message}
          </span>
          {isOnline && pendingCount > 0 && !isSyncing && (
            <button
              type="button"
              onClick={flushQueue}
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid rgba(255,255,255,0.45)',
                background: 'rgba(255,255,255,0.18)',
                color: '#fff',
                fontSize: '12px',
                fontWeight: 700,
                cursor: 'pointer'
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <Routes>
        <Route path="/" element={<AuthPage />} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/teacher" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <DashboardPage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/create-room" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <CreateRoomPage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/manage-room" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <ManageRoomPage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/profile" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <ProfilePage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/room-history" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <RoomHistoryPage />
          </ProtectedRoute>
        } />
        {/* Join as co-host: a typed code, a co-host link or a personal invite (key after '#', never in the path) */}
        <Route path="/teacher/cohost" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <CohostJoinPage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/room/:roomId" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <RoomDetailPage />
          </ProtectedRoute>
        } />
        <Route path="/teacher/room/:roomId/results" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <RoomResultsPage />
          </ProtectedRoute>
        } />
        {/* The old sidebar "Manual" pages are gone (help now lives in the ⓘ popup); keep bookmarks working. */}
        <Route path="/teacher/help" element={<Navigate to="/teacher" replace />} />
        <Route path="/student/help" element={<Navigate to="/student" replace />} />
        {/* Admin-only: teacher approval page. Guarded to teachers here and to isAdmin inside the page + API. */}
        <Route path="/admin" element={
          <ProtectedRoute allowedRoles={['teacher']}>
            <AdminPage />
          </ProtectedRoute>
        } />
        <Route path="/student" element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentDashboard />
          </ProtectedRoute>
        } />
        <Route path="/student/join-room" element={
          <ProtectedRoute allowedRoles={['student']}>
            <JoinRoomPage />
          </ProtectedRoute>
        } />
        <Route path="/student/room-history" element={
          <ProtectedRoute allowedRoles={['student']}>
            <RoomHistoryPage />
          </ProtectedRoute>
        } />
        <Route path="/student/profile" element={
          <ProtectedRoute allowedRoles={['student']}>
            <ProfilePage />
          </ProtectedRoute>
        } />
        <Route path="/student/room/:roomId/results" element={
          <ProtectedRoute allowedRoles={['student']}>
            <RoomResultsPage />
          </ProtectedRoute>
        } />
        <Route path="/student/session/:roomCode" element={
          <ProtectedRoute allowedRoles={['student']}>
            <StudentRoomPage />
          </ProtectedRoute>
        } />
      </Routes>
    </BrowserRouter>
  )
}

export default App