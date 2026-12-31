// Tests for StudentRoomPage mid-poll recovery (poll:active), server deadline timer, and deduplication.
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockListeners = {}
const mockSocket = {
  on: jest.fn((ev, fn) => { (mockListeners[ev] ||= []).push(fn) }),
  off: jest.fn((ev, fn) => { mockListeners[ev] = (mockListeners[ev] || []).filter(f => f !== fn) }),
  emit: jest.fn(),
  connected: true
}
const fire = (ev, data) => (mockListeners[ev] || []).forEach(fn => fn(data))

jest.mock('../stores/authStore', () => () => ({ user: { _id: 'stu1', name: 'Student One', role: 'student' }, token: 'tok', logout: jest.fn() }))
jest.mock('../stores/socketStore', () => () => ({ socket: mockSocket, isConnected: true, joinRoom: jest.fn(), leaveRoom: jest.fn() }))
jest.mock('../stores/roomStore', () => () => ({
  joinRoomByCode: jest.fn().mockResolvedValue({ _id: 'room1', code: 'ABC123', name: 'Recovery room', settings: { mode: 'normal' } }),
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
  playPreview: jest.fn().mockResolvedValue('played'),
  installUnlockOnInteraction: jest.fn(),
  playStudentQuestion: jest.fn().mockResolvedValue('played')
}))

import StudentRoomPage from '../pages/StudentRoomPage'

const mount = () => render(
  <MemoryRouter initialEntries={['/student/room/ABC123']}>
    <Routes><Route path="/student/room/:roomCode" element={<StudentRoomPage />} /></Routes>
  </MemoryRouter>
)

beforeEach(() => {
  jest.clearAllMocks()
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, questions: [] }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

describe('StudentRoomPage — mid-poll recovery & deadline timer', () => {
  it('resumes an active unanswered poll on poll:active with server-remaining time', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Recovery room' })

    const endsAt = Date.now() + 18_200
    await act(async () => {
      fire('poll:active', {
        question: { _id: 'q1', type: 'MCQ', question: 'Resumed question?', options: [{ text: 'Alpha' }, { text: 'Beta' }], timeToAnswer: 60 },
        endsAt,
        remainingSec: 19,
        alreadySubmitted: false
      })
    })

    expect(screen.getByText('Resumed question?')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit Answer' })).toBeInTheDocument()
    const shown = Number(screen.getByText(/seconds remaining/).previousSibling.textContent)
    expect(shown).toBeGreaterThanOrEqual(17)
    expect(shown).toBeLessThanOrEqual(19)
  })

  it('shows the locked Answer Submitted view when poll:active says alreadySubmitted', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Recovery room' })

    await act(async () => {
      fire('poll:active', {
        question: { _id: 'q2', type: 'TF', question: 'Already answered?', options: [{ text: 'True' }, { text: 'False' }], timeToAnswer: 30 },
        endsAt: Date.now() + 12_000,
        remainingSec: 12,
        alreadySubmitted: true
      })
    })

    expect(screen.getByText('Already answered?')).toBeInTheDocument()
    expect(screen.getByText(/Answer Submitted/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Submit Answer' })).toBeNull()
  })

  it('ignores an already-expired poll:active payload', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Recovery room' })

    await act(async () => {
      fire('poll:active', {
        question: { _id: 'q3', type: 'TF', question: 'Expired?', options: [{ text: 'True' }, { text: 'False' }], timeToAnswer: 30 },
        endsAt: Date.now() - 500,
        remainingSec: 0,
        alreadySubmitted: false
      })
    })

    expect(screen.queryByText('Expired?')).toBeNull()
    expect(screen.getByText('Waiting for Next Question')).toBeInTheDocument()
  })

  it('deduplicates repeated new_question events with the same id and endsAt without wiping selection', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Recovery room' })

    const endsAt = Date.now() + 25_000
    const q = { _id: 'q4', type: 'MCQ', question: 'Pick one?', options: [{ text: 'OptA' }, { text: 'OptB' }], timeToAnswer: 30, endsAt }

    await act(async () => { fire('new_question', q) })
    fireEvent.click(screen.getByText('OptA').closest('button'))
    expect(screen.getByRole('button', { name: 'Submit Answer' })).not.toBeDisabled()

    await act(async () => { fire('new_question', q) })
    expect(screen.getByRole('button', { name: 'Submit Answer' })).not.toBeDisabled()
  })
})
