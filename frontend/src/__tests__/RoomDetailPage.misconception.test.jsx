import React from 'react'
import { render, screen, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

const mockListeners = {}
const mockSocket = {
  on: jest.fn((ev, fn) => { (mockListeners[ev] ||= []).push(fn) }),
  off: jest.fn((ev, fn) => { mockListeners[ev] = (mockListeners[ev] || []).filter(f => f !== fn) }),
  emit: jest.fn(),
  connected: true
}
const fireSocket = (ev, data) => (mockListeners[ev] || []).forEach(fn => fn(data))

jest.mock('../stores/authStore', () => () => ({
  user: { _id: 'teacher1', name: 'Prof. Sharma', role: 'teacher' },
  token: 'teacher-jwt'
}))
jest.mock('../stores/socketStore', () => () => ({
  socket: mockSocket,
  isConnected: true,
  joinRoom: jest.fn(),
  leaveRoom: jest.fn()
}))
jest.mock('../stores/roomStore', () => () => ({
  getRoom: jest.fn().mockResolvedValue({
    _id: 'room1',
    code: 'PHY101',
    name: 'Physics Live',
    participants: 15,
    settings: { mode: 'normal', segmentTime: 2, questionsPerSegment: 2, timeToAnswer: 30, points: 100 }
  }),
  updateRoom: jest.fn(),
  setAuthToken: jest.fn()
}))
jest.mock('../stores/themeStore', () => () => ({ isDark: false }))
jest.mock('../config.js', () => ({ BASE_PATH: '/spandan', API_URL: '/spandan/api', SOCKET_URL: 'http://localhost' }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../components/AppUI', () => ({ PageHeader: ({ title }) => <h1>{title}</h1> }))
jest.mock('../components/Leaderboard', () => () => <div data-testid="leaderboard" />)
jest.mock('../components/SoundToggle', () => () => null)
jest.mock('../components/YouTubeVideo', () => ({ __esModule: true, default: () => null, extractYouTubeId: () => null }))
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
jest.mock('../hooks/useGeneratedBatchCues', () => () => {})
jest.mock('../services/transcriptService', () => ({ getTranscripts: jest.fn().mockResolvedValue({ transcripts: [] }), saveTranscript: jest.fn() }))
jest.mock('../services/serverTranscriptionService', () => ({ getTranscriptionStatus: jest.fn().mockResolvedValue({ status: 'ready' }), transcribeAudio: jest.fn(), convertWebMToWav: jest.fn() }))
jest.mock('../services/questionService', () => ({ fetchAllRoomQuestions: jest.fn().mockResolvedValue([]), requestQuestionGeneration: jest.fn(), logQuestionReviews: jest.fn() }))
jest.mock('../lib/sounds', () => ({ installUnlockOnInteraction: jest.fn() }))

import RoomDetailPage from '../pages/RoomDetailPage'

const mountRoom = () => render(
  <MemoryRouter initialEntries={['/teacher/room/room1']}>
    <Routes>
      <Route path="/teacher/room/:roomId" element={<RoomDetailPage />} />
    </Routes>
  </MemoryRouter>
)

const makeInsight = (overrides = {}) => ({
  roomId: 'room1',
  questionId: 'q1',
  questionText: 'What happens to current when resistance doubles at constant voltage?',
  questionType: 'MCQ',
  active: true,
  supported: true,
  totalResponses: 10,
  correctCount: 3,
  incorrectCount: 7,
  correctPercentage: 30,
  incorrectPercentage: 70,
  optionCounts: [
    { index: 0, label: 'A', text: 'Halves', isCorrect: true, count: 3, percentageOfTotal: 30 },
    { index: 1, label: 'B', text: 'Doubles', isCorrect: false, count: 5, percentageOfTotal: 50 },
    { index: 2, label: 'C', text: 'Stays the same', isCorrect: false, count: 2, percentageOfTotal: 20 }
  ],
  topIncorrectOption: {
    index: 1,
    label: 'B',
    text: 'Doubles',
    count: 5,
    percentageOfTotal: 50,
    percentageOfIncorrect: 71.4
  },
  hasMisconceptionSignal: true,
  signalReason: 'signal_active',
  suggestion: '71.4% of incorrect answers (5 of 7) chose Option B ("Doubles"). Compare Option B directly against the correct answer to clear up this common misunderstanding.',
  ...overrides
})

beforeEach(() => {
  jest.clearAllMocks()
  for (const k of Object.keys(mockListeners)) delete mockListeners[k]
  window.matchMedia = window.matchMedia || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  global.fetch = jest.fn(async (url) => {
    if (String(url).includes('/responses/live-insights/room1')) {
      return { ok: true, json: async () => ({ success: true, insight: { roomId: 'room1', active: false, hasMisconceptionSignal: false } }) }
    }
    if (String(url).includes('/responses/counts/room1')) {
      return { ok: true, json: async () => ({ success: true, counts: {} }) }
    }
    return { ok: true, json: async () => ({}) }
  })
})

describe('RoomDetailPage — Live Poll Misconception Signal', () => {
  it('stays hidden initially when evidence is insufficient and updates in real time on live_poll:misconception', async () => {
    mountRoom()
    await screen.findByRole('heading', { name: 'Physics Live' })

    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()

    // Insufficient evidence update (< 5 responses) keeps it hidden
    await act(async () => {
      fireSocket('live_poll:misconception', makeInsight({ totalResponses: 4, hasMisconceptionSignal: false }))
    })
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()

    // Event for a different room owned by this teacher is ignored
    await act(async () => {
      fireSocket('live_poll:misconception', makeInsight({ roomId: 'other-room', questionText: 'Wrong room question' }))
    })
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()

    // Real-time update meeting thresholds displays the card
    await act(async () => {
      fireSocket('live_poll:misconception', makeInsight())
    })
    const card = screen.getByTestId('live-misconception-alert')
    expect(card).toHaveTextContent('What happens to current when resistance doubles at constant voltage?')
    expect(card).toHaveTextContent('30%')
    expect(card).toHaveTextContent('70%')
    expect(card).toHaveTextContent('Option B')
    expect(card).toHaveTextContent('71.4%')

    // Real-time update with newer answers updates the percentages and counts
    await act(async () => {
      fireSocket('live_poll:misconception', makeInsight({
        totalResponses: 20,
        correctCount: 8,
        incorrectCount: 12,
        correctPercentage: 40,
        incorrectPercentage: 60,
        topIncorrectOption: {
          index: 1,
          label: 'B',
          text: 'Doubles',
          count: 8,
          percentageOfTotal: 40,
          percentageOfIncorrect: 66.7
        }
      }))
    })
    expect(screen.getByTestId('live-misconception-alert')).toHaveTextContent('20 submitted')
    expect(screen.getByTestId('live-misconception-alert')).toHaveTextContent('66.7%')

    // Unsupported question type (MSQ) hides the card
    await act(async () => {
      fireSocket('live_poll:misconception', {
        roomId: 'room1',
        questionType: 'MSQ',
        active: true,
        supported: false,
        hasMisconceptionSignal: false
      })
    })
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()
  })

  it('recovers an active misconception signal on initial page load / reload', async () => {
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/responses/live-insights/room1')) {
        return { ok: true, json: async () => ({ success: true, insight: makeInsight() }) }
      }
      if (String(url).includes('/responses/counts/room1')) {
        return { ok: true, json: async () => ({ success: true, counts: { q1: 10 } }) }
      }
      return { ok: true, json: async () => ({}) }
    })

    mountRoom()
    await waitFor(() => {
      expect(screen.getByTestId('live-misconception-alert')).toBeInTheDocument()
    })
    expect(screen.getByTestId('live-misconception-alert')).toHaveTextContent('Option B')
  })
})
