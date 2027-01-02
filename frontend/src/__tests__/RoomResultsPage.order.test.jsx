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

let extraStudentQuestions = []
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
    if (u.includes('/student/')) return { ok: true, json: async () => ({ questions: [{ ...Q, answered: true, isCorrect: true, selectedOption: 2, selectedOptions: [2], pointsEarned: 90 }, ...extraStudentQuestions] }) }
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

beforeEach(() => { sessionStorage.clear(); extraStudentQuestions = []; mockFetch() })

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

it('student MSQ: every pick is marked "Your answer", not only the first one', async () => {
  mockUser = { _id: 'stu1', name: 'S', role: 'student' }
  extraStudentQuestions = [{ _id: 'q2', type: 'MSQ', question: 'Which are prime?', answered: true, isCorrect: true, pointsEarned: 96,
    options: [{ text: 'Four' }, { text: 'Five', isCorrect: true }, { text: 'Nine' }, { text: 'Seven', isCorrect: true }],
    selectedOption: 3, selectedOptions: [3, 1] }]
  mount('student')
  await waitFor(() => expect(screen.getByText('Which are prime?')).toBeInTheDocument())
  expect(screen.getByText('Seven').parentElement).toHaveTextContent('Your answer')
  expect(screen.getByText('Five').parentElement).toHaveTextContent('Your answer')
  expect(screen.getByText('Five').parentElement).not.toHaveTextContent('Correct answer')
  expect(screen.getByText('Four').parentElement).not.toHaveTextContent('Your answer')
})

it('older rows with only selectedOption still mark that pick', async () => {
  mockUser = { _id: 'stu1', name: 'S', role: 'student' }
  global.fetch = jest.fn(async (url) => {
    const u = String(url)
    if (u.includes('/insights/')) return { ok: false, json: async () => ({}) }
    if (u.includes('/rooms/')) return { ok: true, json: async () => ({ room: { _id: 'r1', code: 'QWCTRC', name: 'Room' } }) }
    if (u.includes('/student/')) return { ok: true, json: async () => ({ questions: [{ ...Q, answered: true, isCorrect: true, selectedOption: 2, pointsEarned: 90 }] }) }
    return { ok: true, json: async () => ({ leaderboard: [], responses: [] }) }
  })
  mount('student')
  await waitFor(() => expect(screen.getByText('Largest planet?')).toBeInTheDocument())
  expect(screen.getByText('Jupiter').parentElement).toHaveTextContent('Your answer')
})

describe('student MSQ labels and explanation', () => {
  const msq = (extra) => ({ _id: 'q3', type: 'MSQ', question: 'Pick the primes', answered: true,
    options: [{ text: 'Four' }, { text: 'Five', isCorrect: true }, { text: 'Nine' }, { text: 'Seven', isCorrect: true }], ...extra })

  it('one right + one wrong pick: labels say correct / wrong, the missed one says Correct answer, and the line explains the 0', async () => {
    mockUser = { _id: 'stu1', name: 'S', role: 'student' }
    extraStudentQuestions = [msq({ isCorrect: false, pointsEarned: 0, selectedOption: 1, selectedOptions: [1, 2] })]
    mount('student')
    await waitFor(() => expect(screen.getByText('Pick the primes')).toBeInTheDocument())
    expect(screen.getByText('Five').parentElement).toHaveTextContent('Your answer · correct')
    expect(screen.getByText('Nine').parentElement).toHaveTextContent('Your answer · wrong')
    expect(screen.getByText('Seven').parentElement).toHaveTextContent('Correct answer')
    expect(screen.getByTestId('msq-explanation')).toHaveTextContent(
      'You picked 1 of 2 correct options and 1 wrong option. A multiple-select question counts as correct only when you pick all the correct options and no wrong ones.')
  })

  it('missed one correct option, no wrong pick: explanation without the wrong part', async () => {
    mockUser = { _id: 'stu1', name: 'S', role: 'student' }
    extraStudentQuestions = [msq({ isCorrect: false, pointsEarned: 0, selectedOption: 3, selectedOptions: [3] })]
    mount('student')
    await waitFor(() => expect(screen.getByText('Pick the primes')).toBeInTheDocument())
    expect(screen.getByTestId('msq-explanation')).toHaveTextContent(/^You picked 1 of 2 correct options\. A multiple-select/)
  })

  it('fully correct MSQ: both labels say correct, no explanation line', async () => {
    mockUser = { _id: 'stu1', name: 'S', role: 'student' }
    extraStudentQuestions = [msq({ isCorrect: true, pointsEarned: 96, selectedOption: 1, selectedOptions: [1, 3] })]
    mount('student')
    await waitFor(() => expect(screen.getByText('Pick the primes')).toBeInTheDocument())
    expect(screen.getByText('Five').parentElement).toHaveTextContent('Your answer · correct')
    expect(screen.getByText('Seven').parentElement).toHaveTextContent('Your answer · correct')
    expect(screen.queryByTestId('msq-explanation')).toBeNull()
  })

  it('still-live poll (no answer key yet): plain "Your answer", no correct/wrong, no explanation', async () => {
    mockUser = { _id: 'stu1', name: 'S', role: 'student' }
    extraStudentQuestions = [{ ...msq({ resultPending: true, selectedOption: 1, selectedOptions: [1, 2] }),
      options: [{ text: 'Four' }, { text: 'Five' }, { text: 'Nine' }, { text: 'Seven' }] }]
    mount('student')
    await waitFor(() => expect(screen.getByText('Pick the primes')).toBeInTheDocument())
    expect(screen.getByText('Nine').parentElement).toHaveTextContent('Your answer')
    expect(screen.getByText('Nine').parentElement).not.toHaveTextContent('wrong')
    expect(screen.queryByTestId('msq-explanation')).toBeNull()
  })
})
