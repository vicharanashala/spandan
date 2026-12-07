import React from 'react'
import { render, screen, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockListeners = {}
const mockSocket = {
  on: jest.fn((ev, fn) => { (mockListeners[ev] ||= []).push(fn) }),
  off: jest.fn((ev, fn) => { mockListeners[ev] = (mockListeners[ev] || []).filter(f => f !== fn) }),
  emit: jest.fn(),
  connected: true
}
const fire = (ev, data) => act(() => { (mockListeners[ev] || []).forEach(fn => fn(data)) })

jest.mock('../stores/authStore', () => () => ({ user: { _id: 'stu1', name: 'Ada', role: 'student' }, token: 'tok', logout: jest.fn() }))
jest.mock('../stores/socketStore', () => () => ({ socket: mockSocket, isConnected: true, joinRoom: jest.fn(), leaveRoom: jest.fn() }))
jest.mock('../stores/roomStore', () => () => ({
  joinRoomByCode: jest.fn().mockResolvedValue({ _id: 'room1', code: 'ABC123', name: 'Privacy room', settings: { mode: 'normal' } }),
  setAuthToken: jest.fn()
}))
jest.mock('../config.js', () => ({ BASE_PATH: '/spandan', API_URL: '/spandan/api', SOCKET_URL: 'http://localhost' }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../components/ThemeToggle', () => () => null)
jest.mock('../components/ProfileDropdown', () => () => null)
jest.mock('../components/Leaderboard', () => () => null)
jest.mock('../components/YouTubeVideo', () => ({ __esModule: true, default: () => null, extractYouTubeId: () => null }))
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
jest.mock('../lib/sounds', () => ({
  SOUND_CHANGE_EVENT: 'spandan:sound',
  isSoundEnabled: () => true,
  setSoundEnabled: jest.fn(),
  unlockAudio: jest.fn().mockResolvedValue(true),
  playPreview: jest.fn(),
  installUnlockOnInteraction: jest.fn(),
  playStudentQuestion: jest.fn().mockResolvedValue('played')
}))

import StudentRoomPage from '../pages/StudentRoomPage'

beforeEach(() => {
  jest.clearAllMocks()
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ success: true, response: {} }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

describe('student poll privacy', () => {
  it('shows the countdown and ignores a teacher distribution event', async () => {
    render(
      <MemoryRouter initialEntries={['/student/room/ABC123']}>
        <Routes><Route path="/student/room/:roomCode" element={<StudentRoomPage />} /></Routes>
      </MemoryRouter>
    )
    await screen.findByRole('heading', { name: 'Privacy room' })
    const endsAt = new Date(Date.now() + 20_000).toISOString()
    await fire('new_question', {
      _id: 'q1',
      question: 'Which option?',
      type: 'MCQ',
      timeToAnswer: 30,
      endsAt,
      serverNow: new Date().toISOString(),
      options: [{ text: 'Alpha' }, { text: 'Beta' }]
    })
    expect(screen.getByText('Which option?')).toBeTruthy()
    expect(screen.getByText('seconds remaining')).toBeTruthy()
    expect(mockSocket.on).not.toHaveBeenCalledWith('poll:distribution', expect.any(Function))

    await fire('poll:distribution', {
      questionId: 'q1', answered: 10, unanswered: 2, open: true,
      options: [{ index: 0, count: 8, percentage: 80 }, { index: 1, count: 2, percentage: 20 }]
    })
    expect(screen.queryByText(/Live responses/)).toBeNull()
    expect(screen.queryByText(/80%/)).toBeNull()
    expect(screen.queryByText(/8 · 80%/)).toBeNull()
  })
})
