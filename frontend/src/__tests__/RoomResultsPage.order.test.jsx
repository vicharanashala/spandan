// Results page fallback list (shown when the insights call fails): a student sees the options in the order
// they saw live (saved per tab by lib/optionOrder.js); a teacher always sees the original order.
import React from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'

let mockUser = { _id: 'stu1', name: 'S', role: 'student' }
jest.mock('../stores/authStore', () => () => ({ user: mockUser, token: 'tok' }))
jest.mock('../stores/roomStore', () => () => ({ setAuthToken: jest.fn() }))
jest.mock('../config.js', () => ({ BASE_PATH: '/spandan', API_URL: '/spandan/api', SOCKET_URL: '' }))
jest.mock('../components/Sidebar', () => () => null)
jest.mock('../hooks/useIsMobile', () => ({ __esModule: true, default: () => false }))
jest.mock('../services/questionService', () => ({ fetchAllRoomQuestions: jest.fn() }))
import { fetchAllRoomQuestions } from '../services/questionService'
import RoomResultsPage from '../pages/RoomResultsPage'

const Q = { _id: 'q1', type: 'MCQ', question: 'Largest planet?', options: [{ text: 'Mercury' }, { text: 'Venus' }, { text: 'Jupiter', isCorrect: true }, { text: 'Mars' }] }

function hashOf(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

function mockFetch() {
  global.fetch = jest.fn(async (url) => {
    const u = String(url)
    if (u.includes('/insights/')) return { ok: false, json: async () => ({}) }          // -> fallback list
    if (u.includes('/rooms/')) return { ok: true, json: async () => ({ room: { _id: 'r1', code: 'QWCTRC', name: 'Room' } }) }
    if (u.includes('/student/')) return { ok: true, json: async () => ({ questions: [{ ...Q, answered: true, isCorrect: true, selectedOption: 2, selectedOptions: [2], pointsEarned: 90 }] }) }
    return { ok: true, json: async () => ({ leaderboard: [], responses: [] }) }
  })
}

const mount = (role) => render(
  <MemoryRouter initialEntries={[`/${role}/room/r1/results`]}>
    <Routes><Route path={`/${role}/room/:roomId/results`} element={<RoomResultsPage />} /></Routes>
  </MemoryRouter>
)
// Option rows in display order: [letter, text]
const rows = () => ['Mercury', 'Venus', 'Jupiter', 'Mars']
  .map((t) => screen.getByText(t).parentElement)
  .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  .map((row) => [row.firstChild.textContent, row.children[1].textContent])

beforeEach(() => { sessionStorage.clear(); mockFetch() })

it('student: options in the saved live order, lettered by position, "Your answer" on Jupiter', async () => {
  mockUser = { _id: 'stu1', name: 'S', role: 'student' }
  sessionStorage.setItem('spandan:optorder:QWCTRC', JSON.stringify([{ q: hashOf('q1'), o: [1, 2, 3, 0] }]))
  mount('student')
  await waitFor(() => expect(screen.getByText('Largest planet?')).toBeInTheDocument())
  expect(rows()).toEqual([['A', 'Venus'], ['B', 'Jupiter'], ['C', 'Mars'], ['D', 'Mercury']])
  expect(screen.getByText('Jupiter').parentElement).toHaveTextContent('Your answer')
})

it('student without a saved order: original order', async () => {
  mockUser = { _id: 'stu1', name: 'S', role: 'student' }
  mount('student')
  await waitFor(() => expect(screen.getByText('Largest planet?')).toBeInTheDocument())
  expect(rows()).toEqual([['A', 'Mercury'], ['B', 'Venus'], ['C', 'Jupiter'], ['D', 'Mars']])
})

it('teacher: always the original order, even if this tab has a saved order', async () => {
  mockUser = { _id: 't1', name: 'T', role: 'teacher' }
  fetchAllRoomQuestions.mockResolvedValue([Q])
  sessionStorage.setItem('spandan:optorder:QWCTRC', JSON.stringify([{ q: hashOf('q1'), o: [1, 2, 3, 0] }]))
  mount('teacher')
  await waitFor(() => expect(screen.getByText('Largest planet?')).toBeInTheDocument())
  expect(rows()).toEqual([['A', 'Mercury'], ['B', 'Venus'], ['C', 'Jupiter'], ['D', 'Mars']])
})

