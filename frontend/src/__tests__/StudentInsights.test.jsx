import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
import StudentInsights from '../components/StudentInsights'

const insights = {
  role: 'student',
  questions: [
    { id: 'q1', n: 1, text: 'Question 1', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], explanation: '', correctRate: 70 },
    { id: 'q2', n: 2, text: 'Question 2', options: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: true }, { text: 'C', isCorrect: false }], explanation: 'B because', correctRate: 30 },
    { id: 'q3', n: 3, text: 'Question 3', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], explanation: '', correctRate: 55 },
  ],
  scores: { buckets: [{ from: 0, to: 100, count: 3 }, { from: 100, to: 200, count: 5 }, { from: 200, to: 300, count: 2 }], mean: 150, median: 140, max: 280, maxPossible: 300 },
  me: {
    rank: 4, of: 10, points: 170, maxPossible: 300, answered: 2, correct: 1, missed: 1, correctRate: 50, medianResponseTime: 7,
    fasterThanClass: 1, bestStreak: 1, classMedianScore: 140, classCorrectRate: 52, classMedianResponseTime: 9,
    perQuestion: [
      { id: 'q1', n: 1, answered: true, isCorrect: true, points: 90, cumulativePoints: 90, responseTime: 4, selected: [0], classCorrectRate: 70, classMedianResponseTime: 8, maxPoints: 100 },
      { id: 'q2', n: 2, answered: true, isCorrect: false, points: 0, cumulativePoints: 90, responseTime: 10, selected: [2], classCorrectRate: 30, classMedianResponseTime: 9, maxPoints: 100 },
      { id: 'q3', n: 3, answered: false, isCorrect: null, points: 0, cumulativePoints: 90, responseTime: null, selected: [], classCorrectRate: 55, classMedianResponseTime: 7, maxPoints: 100 },
    ]
  }
}

describe('StudentInsights', () => {
  it("shows the student's own tiles against the class", () => {
    render(<StudentInsights insights={insights} isMobile={false} />)
    expect(screen.getByText('#4')).toBeInTheDocument()
    expect(screen.getByText('of 10 who answered')).toBeInTheDocument()
    expect(screen.getByText('class median 140 · better than the class')).toBeInTheDocument()
    expect(screen.getByText('1 of 2 correct · class 52% · below the class')).toBeInTheDocument()
    expect(screen.getByText('class 9s · faster on 1 of 2')).toBeInTheDocument()
    expect(screen.getByText('2 / 3')).toBeInTheDocument()
  })

  it('hides the rank when the leaderboard is anonymous', () => {
    render(<StudentInsights insights={{ ...insights, me: { ...insights.me, rank: null, rankHidden: true } }} isMobile={false} />)
    expect(screen.getByText('Hidden')).toBeInTheDocument()
    expect(screen.getByText('the leaderboard is anonymous')).toBeInTheDocument()
    expect(screen.queryByText('#4')).toBeNull()
  })

  it('has one tile row (the tour target) with six tiles', () => {
    const { container } = render(<StudentInsights insights={insights} isMobile={false} />)
    const rows = container.querySelectorAll('[data-tour="results-stats"]')
    expect(rows).toHaveLength(1)
    expect(rows[0].children).toHaveLength(6)
  })

  it('renders the merged collapsible question-wise analysis with filters', () => {
    render(<StudentInsights insights={insights} isMobile={false} />)
    for (const t of ['Your points through the room', 'You vs the class, per question', 'Question-wise analysis', 'Where you sit in the class']) {
      expect(screen.getByRole('heading', { name: t })).toBeInTheDocument()
    }
    expect(screen.queryByRole('heading', { name: 'Your speed, per question' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Worth a second look' })).toBeNull()
    expect(screen.getByText('correct', { selector: 'td span' })).toBeInTheDocument()
    expect(screen.getByText('wrong', { selector: 'td span' })).toBeInTheDocument()
    expect(screen.getByText('· faster')).toBeInTheDocument()            // Q1: 4s vs class 8s
    const card = document.querySelector('[data-tour="question-analysis"]')
    expect(within(card).queryByText('Question 2')).toBeNull()       // the text is not a column any more
    const row = within(card).getByText('Q2').closest('tr')
    expect(row).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(row)
    expect(row).toHaveAttribute('aria-expanded', 'true')
    expect(within(card).getByText('Question 2')).toBeInTheDocument()
    expect(screen.getByText(/C\. C \(Your answer · wrong\)/)).toBeInTheDocument()
    expect(screen.getByText(/B\. B/).querySelector('svg[aria-label="correct"]')).not.toBeNull()
    expect(screen.getByText(/B because/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Wrong \(1\)/ }))
    expect(within(card).queryByText('Q1')).toBeNull()
    expect(within(card).getByText('Q2')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Not answered \(1\)/ }))
    expect(within(card).getByText('Q3')).toBeInTheDocument()
    expect(within(card).queryByText('Q2')).toBeNull()
  })

  it('renders nothing without `me` (defensive)', () => {
    const { container } = render(<StudentInsights insights={{ ...insights, me: undefined }} isMobile={false} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('StudentInsights on a phone', () => {
  it('rows are Qn + 4 numbers; the question and class median time appear when expanded', () => {
    render(<StudentInsights insights={insights} isMobile />)
    const card = document.querySelector('[data-tour="question-analysis"]')
    expect([...card.querySelectorAll('thead th')].map((t) => t.textContent)).toEqual(['#', 'Result', 'Time', 'Class', 'Points'])
    expect(within(card).queryByText('Question 1')).toBeNull()
    fireEvent.click(within(card).getByText('Q1').closest('tr'))
    expect(within(card).getByText('Question 1')).toBeInTheDocument()
    expect(screen.getByText('Class median time 8s · you were faster')).toBeInTheDocument()
  })
})

describe('StudentInsights follows the option order the student saw live', () => {
  beforeEach(() => sessionStorage.clear())

  it('lists Q2 options in the stored order, lettered by position; pick + correct still right', () => {
    // The live card showed Q2 as C, A, B (original indices 2, 0, 1) in room ABC123.
    sessionStorage.setItem('spandan:optorder:ABC123', JSON.stringify([{ q: hashOf('q2'), o: [2, 0, 1] }]))

    render(<StudentInsights insights={insights} isMobile={false} roomCode="abc123" />)
    const card = document.querySelector('[data-tour="question-analysis"]')
    fireEvent.click(within(card).getByText('Q2').closest('tr'))
    const items = [...card.querySelectorAll('ol li')].map((li) => li.textContent)
    expect(items[0]).toMatch(/^A\. C \(Your answer · wrong\)/)        // the student's pick (original 2), shown first
    expect(items[1]).toMatch(/^B\. A/)
    expect(items[2]).toMatch(/^C\. B.*\(Correct answer\)/)                      // the correct one (original 1)
    expect(card.querySelectorAll('ol li')[2].querySelector('svg[aria-label="correct"]')).not.toBeNull()
  })

  it('falls back to the original order when this tab has no saved order', () => {
    render(<StudentInsights insights={insights} isMobile={false} roomCode="ZZZ999" />)
    const card = document.querySelector('[data-tour="question-analysis"]')
    fireEvent.click(within(card).getByText('Q2').closest('tr'))
    expect([...card.querySelectorAll('ol li')].map((li) => li.textContent[0])).toEqual(['A', 'B', 'C'])
    expect(screen.getByText(/C\. C \(Your answer · wrong\)/)).toBeInTheDocument()
  })
})

// FNV-1a, same as lib/optionOrder.js (the store keeps only this hash of the question id).
function hashOf(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return h >>> 0
}

describe('StudentInsights MSQ labels and explanation', () => {
  beforeEach(() => sessionStorage.clear())
  const withMsq = (selected, isCorrect) => ({
    ...insights,
    questions: [{ id: 'm1', n: 1, type: 'MSQ', text: 'Pick the primes', explanation: '', correctRate: 40,
      options: [{ text: 'Four' }, { text: 'Five', isCorrect: true }, { text: 'Nine' }, { text: 'Seven', isCorrect: true }] }],
    me: { ...insights.me, perQuestion: [{ id: 'm1', n: 1, answered: true, isCorrect, points: isCorrect ? 96 : 0, cumulativePoints: 0, responseTime: 5, selected, classCorrectRate: 40, classMedianResponseTime: 8, maxPoints: 100 }] }
  })
  const open = () => {
    const card = document.querySelector('[data-tour="question-analysis"]')
    fireEvent.click(within(card).getByText('Q1').closest('tr'))
    return [...card.querySelectorAll('ol li')].map((li) => li.textContent)
  }

  it('one right + one wrong pick: correct / wrong labels, missed one marked, explanation line', () => {
    render(<StudentInsights insights={withMsq([1, 2], false)} isMobile={false} />)
    const items = open()
    expect(items[1]).toMatch(/^B\. Five.*\(Your answer · correct\)/)
    expect(items[2]).toMatch(/^C\. Nine \(Your answer · wrong\)/)
    expect(items[3]).toMatch(/^D\. Seven.*\(Correct answer\)/)
    expect(items[0]).not.toMatch(/\(/)
    expect(screen.getByTestId('msq-explanation')).toHaveTextContent(
      'You picked 1 of 2 correct options and 1 wrong option. A multiple-select question counts as correct only when you pick all the correct options and no wrong ones.')
  })

  it('missed a correct option, no wrong pick: explanation without the wrong part', () => {
    render(<StudentInsights insights={withMsq([3], false)} isMobile={false} />)
    open()
    expect(screen.getByTestId('msq-explanation')).toHaveTextContent(/^You picked 1 of 2 correct options\. A multiple-select/)
  })

  it('MSQ class answers: one row per option (shares can sum over 100%)', () => {
    const data = withMsq([1, 2], false)
    data.questions[0].responses = 10
    data.questions[0].options = data.questions[0].options.map((o, i) => ({ ...o, count: [1, 8, 5, 7][i], share: [10, 80, 50, 70][i] }))
    render(<StudentInsights insights={data} isMobile={false} />)
    open()
    expect(screen.getAllByTestId('option-row').map((r) => r.textContent)).toEqual(['A10%', 'B80%', 'C50%', 'D70%'])
  })

  it('fully correct MSQ: both picks say correct, no explanation', () => {
    render(<StudentInsights insights={withMsq([1, 3], true)} isMobile={false} />)
    const items = open()
    expect(items[1]).toMatch(/\(Your answer · correct\)/)
    expect(items[3]).toMatch(/\(Your answer · correct\)/)
    expect(screen.queryByTestId('msq-explanation')).toBeNull()
  })

  it('MCQ wrong answer gets the labels but no MSQ explanation', () => {
    render(<StudentInsights insights={insights} isMobile={false} />)
    const card = document.querySelector('[data-tour="question-analysis"]')
    fireEvent.click(within(card).getByText('Q2').closest('tr'))
    expect(screen.getByText(/C\. C \(Your answer · wrong\)/)).toBeInTheDocument()
    expect(screen.queryByTestId('msq-explanation')).toBeNull()
  })
})
