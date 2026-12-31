// Smoke: the real StudentRoomPage, mounted with fake stores and a fake socket. A 'questions:ready'
// event must play the student chime; when the browser blocks it, the "Enable sound" button appears
// and one tap enables it. The 🔔 toggle sits in the Connected/Leave row.
import React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockListeners = {}
const mockSocket = {
  on: jest.fn((ev, fn) => { (mockListeners[ev] ||= []).push(fn) }),
  off: jest.fn((ev, fn) => { mockListeners[ev] = (mockListeners[ev] || []).filter(f => f !== fn) }),
  emit: jest.fn(),
  connected: true
}
const fire = (ev, data) => (mockListeners[ev] || []).forEach(fn => fn(data))

jest.mock('../stores/authStore', () => () => ({ user: { _id: 'stu1', name: 'Smoke Student', role: 'student' }, token: 'tok', logout: jest.fn() }))
jest.mock('../stores/socketStore', () => () => ({ socket: mockSocket, isConnected: true, joinRoom: jest.fn(), leaveRoom: jest.fn() }))
jest.mock('../stores/roomStore', () => () => ({
  joinRoomByCode: jest.fn().mockResolvedValue({ _id: 'room1', code: 'ABC123', name: 'Smoke room', settings: { mode: 'normal' } }),
  setAuthToken: jest.fn()
}))
jest.mock('../config.js', () => ({ BASE_PATH: '/spandan', API_URL: '/spandan/api', SOCKET_URL: 'http://localhost' }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../components/ThemeToggle', () => () => null)
jest.mock('../components/ProfileDropdown', () => () => null)
jest.mock('../components/Leaderboard', () => () => null)
jest.mock('../components/YouTubeVideo', () => ({ __esModule: true, default: () => null, extractYouTubeId: () => null }))
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
jest.mock('../lib/sounds', () => {
  let enabled = true
  return {
    SOUND_CHANGE_EVENT: 'spandan:sound',
    isSoundEnabled: () => enabled,
    setSoundEnabled: jest.fn((on) => { enabled = on }),
    unlockAudio: jest.fn().mockResolvedValue(true),
    playPreview: jest.fn().mockResolvedValue('played'),
    installUnlockOnInteraction: jest.fn(),
    playStudentQuestion: jest.fn().mockResolvedValue('played')
  }
})
import { playStudentQuestion, installUnlockOnInteraction, unlockAudio } from '../lib/sounds'
import StudentRoomPage from '../pages/StudentRoomPage'

const mount = () => render(
  <MemoryRouter initialEntries={['/student/room/ABC123']}>
    <Routes><Route path="/student/room/:roomCode" element={<StudentRoomPage />} /></Routes>
  </MemoryRouter>
)

beforeEach(() => {
  jest.clearAllMocks()
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ responses: [] }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

describe('StudentRoomPage — question-time cue', () => {
  it('plays the chime on questions:ready, once per event, and installs the autoplay unlock', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Smoke room' })
    await act(async () => { fire('room:joined', { roomCode: 'ABC123' }) })
    expect(installUnlockOnInteraction).toHaveBeenCalled()
    expect(mockSocket.on).toHaveBeenCalledWith('questions:ready', expect.any(Function))

    await act(async () => { fire('questions:ready') })
    expect(playStudentQuestion).toHaveBeenCalledTimes(1)
    await act(async () => { fire('questions:ready') })
    expect(playStudentQuestion).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/Enable sound/)).toBeNull()
  })

  it('teacher turns chimes off: bell locked, no chime; back on: bell unlocks and chimes again', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Smoke room' })
    const bell = () => screen.getByRole('button', { name: /chime|Sound/i })
    expect(bell()).not.toHaveAttribute('aria-disabled')

    await act(async () => { fire('room:chime', { enabled: false }) })
    expect(bell()).toHaveAttribute('aria-disabled', 'true')
    expect(bell()).toHaveAccessibleName('Your teacher has turned chimes off for this class')
    expect(bell()).toHaveAccessibleName('Your teacher has turned chimes off for this class')
    await act(async () => { fire('questions:ready') })
    expect(playStudentQuestion).not.toHaveBeenCalled()

    await act(async () => { fire('room:chime', { enabled: true }) })
    expect(bell()).not.toHaveAttribute('aria-disabled')
    await act(async () => { fire('questions:ready') })
    expect(playStudentQuestion).toHaveBeenCalledTimes(1)
  })

  it('shows "Enable sound" when the browser blocked the chime; one tap enables it', async () => {
    playStudentQuestion.mockResolvedValueOnce('blocked')
    mount()
    await screen.findByRole('heading', { name: 'Smoke room' })
    await act(async () => { fire('room:joined', { roomCode: 'ABC123' }) })

    await act(async () => { fire('questions:ready') })
    const btn = await screen.findByText(/Enable sound/)
    fireEvent.click(btn)
    await waitFor(() => expect(unlockAudio).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText(/Enable sound/)).toBeNull())
    expect(playStudentQuestion).toHaveBeenCalledTimes(2) // the blocked one + the enabling tap
  })

  it('renders the 🔔 toggle in the Connected/Leave row, left of Leave', async () => {
    mount()
    await screen.findByRole('heading', { name: 'Smoke room' })
    const leave = screen.getByText('Leave')
    const bell = screen.getByRole('button', { name: /Sound on/ })
    expect(bell.querySelector('svg')).not.toBeNull()                    // the bell icon
    const wrap = bell.parentElement                                      // bell + its tooltip holder
    expect(leave.parentElement).toBe(wrap.parentElement)                 // same flex row
    const siblings = Array.from(leave.parentElement.children)
    expect(siblings.indexOf(wrap)).toBeLessThan(siblings.indexOf(leave)) // bell before Leave
    const row = leave.parentElement.parentElement
    expect(row).toHaveTextContent('Connected')
  })

  it('unsubscribes the cue listener on unmount', async () => {
    const { unmount } = mount()
    await screen.findByRole('heading', { name: 'Smoke room' })
    unmount()
    expect(mockSocket.off).toHaveBeenCalledWith('questions:ready', expect.any(Function))
  })
})

describe('StudentRoomPage — live question card colour', () => {
  const q = (id, text) => ({ _id: id, type: 'MCQ', question: text, options: [{ text: 'One' }, { text: 'Two' }], timeToAnswer: 30 })
  const card = () => document.querySelector('[data-card-colour]')

  it('shows each question on a light palette colour, dark text, accent selection; next question looks different', async () => {
    sessionStorage.clear()
    const { PALETTE } = require('../lib/questionColour')
    mount()
    await screen.findByRole('heading', { name: 'Smoke room' })

    await act(async () => { fire('new_question', q('6b34aaaa0000000000000001', 'First question?')) })
    const first = PALETTE.find(c => c.name === card().getAttribute('data-card-colour'))
    expect(first).toBeDefined()
    expect(card().style.color).toBe('rgb(31, 41, 55)')
    fireEvent.click(screen.getByText('One').closest('button'))
    expect(screen.getByText('One').closest('button').getAttribute('style')).not.toMatch(/ffd700|255, 215, 0/)

    await act(async () => { fire('question:ended', {}) })
    await act(async () => { fire('new_question', q('6b34aaaa0000000000000002', 'Second question?')) })
    const second = PALETTE.find(c => c.name === card().getAttribute('data-card-colour'))
    expect(second.family).not.toBe(first.family)
  })
})
