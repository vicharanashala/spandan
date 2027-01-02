// Timer: the real StudentRoomPage with fake stores and socket. The countdown lives in its own component,
// so the page itself does not redraw every second; the response time sent for scoring is still the whole
// seconds the student saw; the card closes when the countdown reaches 0.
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
let mockPageRenders = 0
jest.mock('../components/Leaderboard', () => () => { mockPageRenders++; return null }) // renders once per page render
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
import StudentRoomPage from '../pages/StudentRoomPage'

const mount = () => render(
  <MemoryRouter initialEntries={['/student/room/ABC123']}>
    <Routes><Route path="/student/room/:roomCode" element={<StudentRoomPage />} /></Routes>
  </MemoryRouter>
)
const Q = { _id: '6b34cccc0000000000000001', type: 'MCQ', question: 'Timer question?', options: [{ text: 'Alpha' }, { text: 'Bravo' }], timeToAnswer: 30 }
const posted = () => {
  const call = global.fetch.mock.calls.find(([url, init]) => String(url).endsWith('/responses') && init?.method === 'POST')
  return call && JSON.parse(call[1].body)
}

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  sessionStorage.clear()
  mockPageRenders = 0
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ responses: [], questions: [] }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => { jest.useRealTimers() })

async function launch() {
  mount()
  await act(async () => { await jest.advanceTimersByTimeAsync(50) })
  await screen.findByRole('heading', { name: 'Smoke room' })
  await act(async () => { fire('new_question', Q) })
}

describe('StudentRoomPage — timer', () => {
  it('only the countdown redraws each second; the page does not', async () => {
    await launch()
    expect(screen.getByTestId('question-countdown')).toHaveTextContent('30')
    const before = mockPageRenders
    await act(async () => { jest.advanceTimersByTime(10_000) })
    expect(screen.getByTestId('question-countdown')).toHaveTextContent('20')
    expect(mockPageRenders).toBe(before) // 10 ticks, 0 page redraws
  })

  it('response time = whole seconds elapsed, as before (speed points unchanged)', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0) // no send jitter
    await launch()
    await act(async () => { jest.advanceTimersByTime(7000) })
    expect(screen.getByTestId('question-countdown')).toHaveTextContent('23')
    fireEvent.click(screen.getByText('Bravo').closest('button'))
    await act(async () => { fireEvent.click(screen.getByText('Submit Answer')) })
    await act(async () => { await jest.advanceTimersByTimeAsync(10) })
    expect(posted()).toMatchObject({ responseTime: 7, selectedOptions: [1] })
    Math.random.mockRestore()
  })

  it('at 0 the card closes and Past Questions refresh', async () => {
    await launch()
    const fetchesBefore = global.fetch.mock.calls.filter(([u]) => String(u).includes('/student/')).length
    await act(async () => { jest.advanceTimersByTime(30_000) })
    expect(screen.queryByText('Timer question?')).toBeNull()
    expect(screen.queryByTestId('question-countdown')).toBeNull()
    const fetchesAfter = global.fetch.mock.calls.filter(([u]) => String(u).includes('/student/')).length
    expect(fetchesAfter).toBeGreaterThan(fetchesBefore)
  })

  it('question:ended stops the countdown and closes the card', async () => {
    await launch()
    await act(async () => { fire('question:ended', {}) })
    expect(screen.queryByTestId('question-countdown')).toBeNull()
    expect(screen.queryByText('Timer question?')).toBeNull()
  })
})
