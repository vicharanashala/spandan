import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'

jest.mock('../lib/questionsExport', () => ({
  ...jest.requireActual('../lib/questionsExport'),
  downloadText: jest.fn(),
  openPrintWindow: jest.fn(() => true)
}))
import { downloadText, openPrintWindow } from '../lib/questionsExport'
import RoomInsights from '../components/RoomInsights'

const q = (n, over = {}) => ({
  id: 'q' + n, n, segmentIndex: 0, type: 'TF', text: 'Question ' + n, options: [{ text: 'True', isCorrect: true, count: 7, share: 70, distractorShare: null }, { text: 'False', isCorrect: false, count: 3, share: 30, distractorShare: 100 }],
  explanation: 'Because ' + n, points: 100, timeToAnswer: 20, minute: n * 5, responses: 10, correct: 7, correctRate: 70, medianResponseTime: 6, rtBuckets: [4, 3, 2, 1, 0, 0], difficulty: 0.7, discrimination: 0.41, flags: [],
  wrongStudents: [{ id: 's9', name: 'Student 9' }], noAnswer: 1, ...over
})
const teacher = {
  role: 'teacher',
  room: { id: 'r', name: 'Smoke', code: 'ABC123', createdAt: '2026-10-14T14:30:00Z' },
  totals: { questions: 2, responses: 20, joined: 11, responders: 10, answeredHalf: 10, answeredAll: 9, participationRate: 91, medianResponseTime: 6.5, meanScore: 150, medianScore: 160, maxScore: 190, maxPossible: 200, overallCorrectRate: 70, durationMin: 40 },
  timeline: [{ id: 'q1', n: 1, segmentIndex: 0, minute: 5, responders: 10, correctRate: 70 }, { id: 'q2', n: 2, segmentIndex: 1, minute: 20, responders: 10, correctRate: 30 }],
  joinCurve: [{ minute: 0, cumulative: 8 }, { minute: 12, cumulative: 11 }],
  questions: [q(1), q(2, { type: 'MCQ', correctRate: 30, difficulty: 0.3, discrimination: 0.1, flags: ['low-discrimination', 'dead-distractor'], options: [{ text: 'A', isCorrect: false, count: 4, share: 40, distractorShare: 57 }, { text: 'B', isCorrect: true, count: 3, share: 30, distractorShare: null }, { text: 'C', isCorrect: false, count: 3, share: 30, distractorShare: 43 }, { text: 'D', isCorrect: false, count: 0, share: 0, distractorShare: 0 }] })],
  scores: { buckets: [{ from: 0, to: 50, count: 1 }, { from: 50, to: 100, count: 2 }, { from: 100, to: 150, count: 3 }, { from: 150, to: 200, count: 4 }], mean: 150, median: 160, max: 190, maxPossible: 200 },
  segments: [{ segmentIndex: 0, questions: 1, responses: 10, correct: 7, words: 300, durationSec: 120, correctRate: 70 }, { segmentIndex: 1, questions: 1, responses: 10, correct: 3, words: 500, durationSec: 120, correctRate: 30 }],
  heatmap: { questionIds: ['q1', 'q2'], rows: [{ studentId: 's1', name: 'Student 1', points: 190, correct: 2, answered: 2, cells: ['c', 'c'] }, { studentId: 's9', name: 'Student 9', points: 60, correct: 1, answered: 2, cells: ['c', 'w'] }] }
}
const student = { ...teacher, role: 'student', heatmap: undefined, questions: teacher.questions.map(({ wrongStudents, noAnswer, ...rest }) => rest) }

beforeEach(() => jest.clearAllMocks())

describe('RoomInsights (teacher)', () => {
  it('renders every section, tiles and the download buttons', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} onExportResponses={() => {}} />)
    for (const t of ['Room timeline', 'Participation funnel', 'Score distribution', 'Correct rate per question', 'Speed vs accuracy', 'By lecture segment', 'Question-wise analysis', 'Students × questions']) {
      expect(screen.getByRole('heading', { name: t })).toBeInTheDocument()
    }
    expect(screen.getByText('91%')).toBeInTheDocument()            // participation tile
    const row = document.querySelector('[data-tour="results-stats"]') // the page's one tile row
    expect(row.children).toHaveLength(8)
    expect(within(row).getByText('Students')).toBeInTheDocument()
    expect(within(row).getByText('11')).toBeInTheDocument()        // joined
    expect(within(row).getByText('10 answered at least one')).toBeInTheDocument()
    expect(within(row).getByText('14 of 20 answers correct')).toBeInTheDocument()
    expect(within(row).queryByText('Average Score')).toBeNull()
    expect(within(row).getByText('Room length')).toBeInTheDocument()
    expect(within(row).getByText('40 min')).toBeInTheDocument()
    expect(screen.getByText('6.5s')).toBeInTheDocument()           // median response time tile
    expect(screen.getByText('Download questions')).toBeInTheDocument()
    expect(screen.getByText('Responses CSV')).toBeInTheDocument()
    expect(screen.getByText('Low discrimination')).toBeInTheDocument()
    expect(screen.getByText('Dead distractor')).toBeInTheDocument()
  })

  it('item rows are collapsible: expanding shows the distribution, explanation and who got it wrong', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    const card = document.querySelector('[data-tour="item-analysis"]')
    expect(within(card).queryByText('Question 2')).toBeNull()       // the text is not a column any more
    const row = within(card).getByText('Q2').closest('tr')
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/Because 2/)).toBeNull()
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByText('Question 2')).toBeInTheDocument() // shown inside the expanded row
    expect(screen.getByText(/Because 2/)).toBeInTheDocument()
    expect(screen.getByText(/Got it wrong \(1\):/)).toBeInTheDocument()
    expect(screen.getByText(/57% of wrong picks/)).toBeInTheDocument()
    fireEvent.click(row)
    expect(screen.queryByText(/Because 2/)).toBeNull()
  })

  it('download dialog: CSV answer key, then PDF student copy', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    fireEvent.click(screen.getByText('Download questions'))
    const dlg = screen.getByRole('dialog', { name: 'Download questions' })
    fireEvent.click(within(dlg).getByLabelText(/^CSV/))
    fireEvent.click(within(dlg).getByText('Download'))
    expect(downloadText).toHaveBeenCalledTimes(1)
    const [name, csv, mime] = downloadText.mock.calls[0]
    expect(name).toBe('Smoke_ABC123_questions.csv'); expect(mime).toBe('text/csv')
    expect(csv).toMatch(/^no,segment,type,question/); expect(csv).toMatch(/Because 1/)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByText('Download questions'))
    const dlg2 = screen.getByRole('dialog', { name: 'Download questions' })
    fireEvent.click(within(dlg2).getByLabelText(/^PDF/))
    fireEvent.click(within(dlg2).getByLabelText(/Student copy/))
    fireEvent.click(within(dlg2).getByText('Download'))
    expect(openPrintWindow).toHaveBeenCalledTimes(1)
    expect(openPrintWindow.mock.calls[0][0]).toMatch(/student copy/)
    expect(openPrintWindow.mock.calls[0][0]).not.toMatch(/Because 1/)
  })
})

describe('RoomInsights, anonymous session', () => {
  it('explains why heatmap names are hidden', () => {
    render(<RoomInsights insights={{ ...teacher, anonymity: { percent: 20 } }} isTeacher isMobile={false} />)
    expect(screen.getByText(/names are hidden here too, except the lowest-scoring 20%/)).toBeInTheDocument()
  })
  it('shows no note for a named session', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    expect(screen.queryByText(/names are hidden/)).toBeNull()
  })
})

describe('RoomInsights on a phone', () => {
  it('rows are Qn + 4 numbers; the question, difficulty and flags appear when expanded', () => {
    const { container } = render(<RoomInsights insights={teacher} isTeacher isMobile />)
    const card = container.querySelector('[data-tour="item-analysis"]')
    expect([...card.querySelectorAll('thead th')].map((t) => t.textContent)).toEqual(['#', 'Answered', 'Correct', 'Time', 'Discrim.'])
    expect(within(card).queryByText('Question 1')).toBeNull()
    fireEvent.click(within(card).getByText('Q1').closest('tr'))
    expect(within(card).getByText('Question 1')).toBeInTheDocument()
    expect(within(card).getByText(/difficulty 0.7/)).toBeInTheDocument()
    expect(container.querySelector('[data-tour="results-heatmap"]')).not.toBeNull()
  })
})

describe('RoomInsights segments', () => {
  it('shows live segments as stored (1 = Segment 1) and groups 0 as "Manual / pasted"', () => {
    const segs = [{ segmentIndex: 1, questions: 2, responses: 10, correct: 7, words: 300, durationSec: 600, correctRate: 70 }, { segmentIndex: 0, questions: 1, responses: 5, correct: 1, words: 0, durationSec: 0, correctRate: 20 }]
    render(<RoomInsights insights={{ ...teacher, segments: segs }} isTeacher isMobile={false} />)
    expect(screen.getByText('Segment 1')).toBeInTheDocument()
    expect(screen.queryByText('Segment 2')).toBeNull()
    expect(screen.getByText('Manual / pasted')).toBeInTheDocument()
  })
})

// Summary highlights: the hardest question opens its details; "Students to check on" (teacher only)
// lists the five lowest scorers in the Students × questions order.
describe('RoomInsights summary highlights', () => {
  const row = (i, points, answered = 2, over = {}) => ({ studentId: 's' + i, name: 'Student ' + i, points, correct: Math.min(answered, Math.round(points / 100)), answered, cells: ['c', 'w'], ...over })
  const bigClass = {
    ...teacher,
    heatmap: { questionIds: ['q1', 'q2'], rows: [row(1, 200), row(2, 180), row(3, 150), row(4, 120), row(5, 100), row(6, 90), row(7, 60, 1), row(8, 30), row(9, 0, 0), row(10, 0, 0)] }
  }
  const hero = () => screen.getByRole('region', { name: 'Room summary' })

  it('the hardest question opens a card with the question, the picks and the explanation', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    const trigger = within(hero()).getByRole('button', { name: /Hardest question/ })
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.mouseEnter(trigger.parentElement)
    const card = screen.getByRole('dialog', { name: 'Hardest question' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByText('Question 2')).toBeInTheDocument()
    expect(within(card).getByText('most picked wrong').closest('li')).toHaveTextContent('A.')
    expect(within(card).getByLabelText('correct').closest('li')).toHaveTextContent('B.')
    expect(within(card).getByText(/Because 2/)).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Hardest question' })).toBeNull()
  })

  it('keyboard focus opens the card, and "See in Questions" opens that question\'s row', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    const trigger = within(hero()).getByRole('button', { name: /Hardest question/ })
    fireEvent.focus(trigger)
    fireEvent.click(screen.getByText('See in Questions ↓'))
    expect(document.getElementById('res-q-q2')).toHaveAttribute('aria-expanded', 'true')
  })

  it('a click outside closes the card', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    fireEvent.click(within(hero()).getByRole('button', { name: /Hardest question/ }))
    expect(screen.getByRole('dialog', { name: 'Hardest question' })).toBeInTheDocument()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog', { name: 'Hardest question' })).toBeNull()
  })

  it('on a phone a tap toggles the card open below the box', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile />)
    const trigger = within(hero()).getByRole('button', { name: /Hardest question/ })
    fireEvent.touchStart(trigger)
    fireEvent.click(trigger)
    expect(within(hero()).getByRole('dialog', { name: 'Hardest question' })).toBeInTheDocument() // inline, not floating
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog', { name: 'Hardest question' })).toBeNull()
  })

  it('"Students to check on" replaces "Strongest segment" and lists the five lowest scorers, lowest first', () => {
    render(<RoomInsights insights={bigClass} isTeacher isMobile={false} />)
    expect(screen.queryByText('Strongest segment')).toBeNull()
    const trigger = within(hero()).getByRole('button', { name: /Students to check on/ })
    expect(trigger).toHaveTextContent('5 lowest scores')
    fireEvent.click(trigger)
    const card = screen.getByRole('dialog', { name: 'Students to check on' })
    const names = within(card).getAllByRole('listitem').map(li => li.textContent.split(' · ')[0])
    expect(names).toEqual(['Student 8', 'Student 7', 'Student 6', 'Student 5', 'Student 4'])
    expect(within(card).getByText('Student 7').closest('li')).toHaveTextContent('1 of 1 correct · missed 1 · 60 pts')
    expect(within(card).getByText('+ 2 students joined but answered no polls')).toBeInTheDocument()
  })

  it('is hidden with five or fewer answering students, and for anyone but the teacher', () => {
    const { unmount } = render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    expect(screen.queryByText('Students to check on')).toBeNull()
    unmount()
    render(<RoomInsights insights={bigClass} isTeacher={false} isMobile={false} />)
    expect(screen.queryByText('Students to check on')).toBeNull()
  })

  it('anonymous room: shows the labels the server sends', () => {
    const anon = { ...bigClass, anonymity: { percent: 20 }, heatmap: { ...bigClass.heatmap, rows: bigClass.heatmap.rows.map((r, i) => (i < 6 ? { ...r, studentId: 'anon-' + (i + 1), name: 'Anonymous #' + (i + 1) } : r)) } }
    render(<RoomInsights insights={anon} isTeacher isMobile={false} />)
    fireEvent.click(within(hero()).getByRole('button', { name: /Students to check on/ }))
    const card = screen.getByRole('dialog', { name: 'Students to check on' })
    expect(within(card).getByText('Anonymous #4')).toBeInTheDocument()
    expect(within(card).getByText('Student 8')).toBeInTheDocument()
  })
})

describe('RoomInsights hardest-question card', () => {
  it('"See in Questions" closes the card', () => {
    render(<RoomInsights insights={teacher} isTeacher isMobile={false} />)
    fireEvent.click(within(screen.getByRole('region', { name: 'Room summary' })).getByRole('button', { name: /Hardest question/ }))
    fireEvent.click(screen.getByText('See in Questions ↓'))
    expect(screen.queryByRole('dialog', { name: 'Hardest question' })).toBeNull()
  })
})
