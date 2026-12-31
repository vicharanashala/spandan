// On load / refresh the student page restores a question that is still running with the seconds the
// server says are left (not a fresh full timer), and shows none when the server returns none.
import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockSocket = { on: jest.fn(), off: jest.fn(), emit: jest.fn(), connected: true }
const mockJoinRoomByCode = jest.fn()
jest.mock('../stores/authStore', () => () => ({ user: { _id: 'stu1', name: 'Student', role: 'student' }, token: 'tok', logout: jest.fn() }))
jest.mock('../stores/socketStore', () => () => ({
  socket: mockSocket, isConnected: true, leaveRoom: jest.fn(),
  // Confirm the join straight away, as the server does.
  joinRoom: () => mockSocket.on.mock.calls.filter(([ev]) => ev === 'room:joined').forEach(([, fn]) => fn({ roomCode: 'ABC123' }))
}))
jest.mock('../stores/roomStore', () => () => ({ joinRoomByCode: mockJoinRoomByCode, setAuthToken: jest.fn() }))
jest.mock('../config.js', () => ({ BASE_PATH: '/spandan', API_URL: '/spandan/api', SOCKET_URL: 'http://localhost' }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../components/ThemeToggle', () => () => null)
jest.mock('../components/ProfileDropdown', () => () => null)
jest.mock('../components/Leaderboard', () => () => null)
jest.mock('../components/YouTubeVideo', () => ({ __esModule: true, default: () => null, extractYouTubeId: () => null }))
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
import StudentRoomPage from '../pages/StudentRoomPage'

const mount = (currentQuestion) => {
  mockJoinRoomByCode.mockResolvedValue({ _id: 'room1', code: 'ABC123', name: 'Room', settings: { mode: 'normal' }, currentQuestion })
  return render(
    <MemoryRouter initialEntries={['/student/session/ABC123']}>
      <Routes><Route path="/student/session/:roomCode" element={<StudentRoomPage />} /></Routes>
    </MemoryRouter>
  )
}

beforeEach(() => {
  jest.clearAllMocks()
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, questions: [] }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

it('restores a running question with the remaining seconds', async () => {
  mount({ _id: 'q1', type: 'MCQ', question: 'Still running?', options: [{ text: 'A' }, { text: 'B' }], timeToAnswer: 30, secondsLeft: 12 })
  await waitFor(() => expect(screen.getByText('Still running?')).toBeInTheDocument())
  const shown = Number(screen.getByText('seconds remaining').parentElement.textContent.match(/\d+/)[0])
  expect(shown).toBeLessThanOrEqual(12)
  expect(shown).toBeGreaterThan(8)
})

it('shows no question when the server returns none', async () => {
  mount(null)
  await waitFor(() => expect(screen.getByText('Connected')).toBeInTheDocument())
  expect(screen.queryByText('seconds remaining')).toBeNull()
})
