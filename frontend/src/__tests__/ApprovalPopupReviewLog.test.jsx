import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'

// Both approval pop-ups report every decision for the review log: approve and reject pass the question
// as generated (before any edit) with its batch and position, and questions still undecided when the
// pop-up closes are reported once as skipped.

const makeQuestions = () => [
  { type: 'MCQ', question: 'First question?', timeToAnswer: 30, options: [{ text: 'x', isCorrect: true }, { text: 'y', isCorrect: false }] },
  { type: 'TF', question: 'Second question?', timeToAnswer: 20, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] },
  { type: 'MCQ', question: 'Third question?', timeToAnswer: 15, options: [{ text: 'p', isCorrect: true }, { text: 'q', isCorrect: false }] }
]

const popups = [
  {
    name: 'automatic mode (QuestionApprovalPopup)',
    launchLabel: /Approve & Launch/,
    popup: (questions, cbs) => (
      <QuestionApprovalPopup questions={questions} onApprove={cbs.onApprove} onReject={cbs.onReject}
        onSkip={cbs.onSkip} onClose={cbs.onClose} onComplete={cbs.onFinish} />
    )
  },
  {
    name: 'Paste & Generate (TextQuestionApprovalPopup)',
    launchLabel: /Launch to students/,
    popup: (questions, cbs) => (
      <TextQuestionApprovalPopup questions={questions} onApprove={cbs.onApprove} onReject={cbs.onReject}
        onSkip={cbs.onSkip} onClose={cbs.onClose} onNext={cbs.onFinish} isLast />
    )
  }
]

const tick = (ms) => act(() => { jest.advanceTimersByTime(ms) })
const pill = (n) => screen.getByRole('button', { name: new RegExp(`Q${n} \\(`) })

describe.each(popups)('$name', ({ launchLabel, popup }) => {
  const renderPopup = (questions, cbs) => render(popup(questions, cbs))
  let cbs
  beforeEach(() => {
    jest.useFakeTimers()
    cbs = { onApprove: jest.fn(), onReject: jest.fn(), onSkip: jest.fn(), onClose: jest.fn(), onFinish: jest.fn() }
  })
  afterEach(() => { jest.useRealTimers() })

  test('approve passes the edited question plus the generated original, batch and position', () => {
    const questions = makeQuestions()
    renderPopup(questions, cbs)
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    fireEvent.change(screen.getByDisplayValue('First question?'), { target: { value: 'First question, reworded?' } })
    fireEvent.click(screen.getByRole('button', { name: /Done/ }))
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))

    const [sent, meta] = cbs.onApprove.mock.calls[0]
    expect(sent.question).toBe('First question, reworded?')
    expect(meta.generated).toBe(questions[0])
    expect(meta.generated.question).toBe('First question?')
    expect(meta.position).toBe(0)
    expect(typeof meta.batchId).toBe('string')
    expect(meta.batchId.length).toBeGreaterThan(0)
  })

  test('reject passes the generated original with the same batch', () => {
    const questions = makeQuestions()
    renderPopup(questions, cbs)
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    fireEvent.click(pill(2))
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))

    const approveMeta = cbs.onApprove.mock.calls[0][1]
    const rejectMeta = cbs.onReject.mock.calls[0][1]
    expect(rejectMeta.generated).toBe(questions[1])
    expect(rejectMeta.position).toBe(1)
    expect(rejectMeta.batchId).toBe(approveMeta.batchId)
  })

  test('nothing is reported as skipped once every question is decided', () => {
    renderPopup(makeQuestions(), cbs)
    fireEvent.click(pill(2))
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    tick(300)
    fireEvent.click(pill(3))
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    tick(300)
    fireEvent.click(pill(1))
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    tick(300)
    expect(cbs.onFinish).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip).not.toHaveBeenCalled()
  })

  test('a new batch gets a new batch id', () => {
    const { rerender } = renderPopup(makeQuestions(), cbs)
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    const first = cbs.onReject.mock.calls[0][1].batchId
    rerender(popup(makeQuestions(), cbs))
    tick(300)
    fireEvent.click(screen.getByRole('button', { name: /Reject/ }))
    expect(cbs.onReject.mock.calls[1][1].batchId).not.toBe(first)
  })
})

describe('closing the automatic-mode pop-up early', () => {
  beforeEach(() => { jest.useFakeTimers() })
  afterEach(() => { jest.useRealTimers() })

  test('reports the undecided questions as skipped, once', () => {
    const questions = makeQuestions()
    const cbs = { onApprove: jest.fn(), onReject: jest.fn(), onSkip: jest.fn(), onClose: jest.fn() }
    render(<QuestionApprovalPopup questions={questions} onApprove={cbs.onApprove} onReject={cbs.onReject}
      onSkip={cbs.onSkip} onClose={cbs.onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /Approve & Launch/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))

    expect(cbs.onClose).toHaveBeenCalledTimes(2)
    expect(cbs.onSkip).toHaveBeenCalledTimes(1)
    const skipped = cbs.onSkip.mock.calls[0][0]
    expect(skipped.map((m) => m.position)).toEqual([1, 2])
    expect(skipped.map((m) => m.generated)).toEqual([questions[1], questions[2]])
  })
})
