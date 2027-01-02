// Option shuffle: the real StudentRoomPage with fake stores and socket. Each student sees the options of
// MCQ, MSQ and True/False in their own random order (lib/optionOrder.js), labelled A, B, C... in that
// order, while the answer sent to the server uses the ORIGINAL option indices.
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
import StudentRoomPage from '../pages/StudentRoomPage'

const mount = () => render(
  <MemoryRouter initialEntries={['/student/room/ABC123']}>
    <Routes><Route path="/student/room/:roomCode" element={<StudentRoomPage />} /></Routes>
  </MemoryRouter>
)

const OPTS = ['Alpha', 'Bravo', 'Charlie', 'Delta']
const mcq = (id, type = 'MCQ', texts = OPTS) => ({ _id: id, type, question: `${type} question?`, options: texts.map(text => ({ text })), timeToAnswer: 30 })
const storedOrder = () => JSON.parse(sessionStorage.getItem('spandan:optorder:ABC123')).slice(-1)[0].o
// Option buttons in the order shown (they carry the option text; Submit is excluded).
const shownTexts = (texts) => Array.from(document.querySelectorAll('button'))
  .map(b => texts.find(t => b.textContent.endsWith(t)))
  .filter(Boolean)
const postedAnswer = () => {
  const call = global.fetch.mock.calls.find(([url, init]) => String(url).endsWith('/responses') && init?.method === 'POST')
  return call && JSON.parse(call[1].body).selectedOptions
}

beforeEach(() => {
  jest.clearAllMocks()
  sessionStorage.clear()
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ responses: [], questions: [] }) })
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
})

async function launch(question) {
  mount()
  await screen.findByRole('heading', { name: 'Smoke room' })
  await act(async () => { fire('new_question', question) })
}

describe('StudentRoomPage — per-student option shuffle', () => {
  it('shows the MCQ options in the stored random order, labelled A-D in display order', async () => {
    await launch(mcq('6b34bbbb0000000000000001'))
    const order = storedOrder()
    expect([...order].sort()).toEqual([0, 1, 2, 3])
    expect(shownTexts(OPTS)).toEqual(order.map(i => OPTS[i]))
    const first = screen.getByText(OPTS[order[0]]).closest('button')
    expect(first).toHaveTextContent(/^A/)
  })

  it('sends the ORIGINAL index of the option the student tapped', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0) // no send jitter
    await launch(mcq('6b34bbbb0000000000000002'))
    const order = storedOrder()
    fireEvent.click(screen.getByText(OPTS[order[0]]).closest('button')) // the option shown first ("A")
    fireEvent.click(screen.getByText('Submit Answer'))
    await waitFor(() => expect(postedAnswer()).toEqual([order[0]]))
    Math.random.mockRestore()
  })

  it('MSQ: the selected options are sent as original indices', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0)
    await launch(mcq('6b34bbbb0000000000000003', 'MSQ'))
    const order = storedOrder()
    fireEvent.click(screen.getByText(OPTS[order[1]]).closest('button'))
    fireEvent.click(screen.getByText(OPTS[order[3]]).closest('button'))
    fireEvent.click(screen.getByText('Submit Answer'))
    await waitFor(() => expect(postedAnswer()).toEqual([order[1], order[3]]))
    Math.random.mockRestore()
  })

  it('True/False is shuffled too', async () => {
    await launch(mcq('6b34bbbb0000000000000004', 'TF', ['True', 'False']))
    const order = storedOrder()
    expect(shownTexts(['True', 'False'])).toEqual(order.map(i => ['True', 'False'][i]))
  })

  it('keeps the same order when the same question arrives again (reload / re-render)', async () => {
    await launch(mcq('6b34bbbb0000000000000005'))
    const before = shownTexts(OPTS)
    await act(async () => { fire('new_question', mcq('6b34bbbb0000000000000005')) })
    expect(shownTexts(OPTS)).toEqual(before)
  })
})
