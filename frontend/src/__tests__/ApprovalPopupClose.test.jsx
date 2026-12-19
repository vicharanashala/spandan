import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'

// Both review pop-ups can be closed with the X button or Escape. Undecided questions are reported as
// skipped on close. While a question is being edited, Escape only leaves edit mode.

const questions = [
  { type: 'MCQ', question: 'First question?', timeToAnswer: 30, options: [{ text: 'x', isCorrect: true }, { text: 'y', isCorrect: false }] },
  { type: 'TF', question: 'Second question?', timeToAnswer: 20, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
]

const popups = [
  {
    name: 'automatic mode (QuestionApprovalPopup)',
    popup: (cbs) => <QuestionApprovalPopup questions={questions} onApprove={jest.fn()} onReject={jest.fn()}
      onSkip={cbs.onSkip} onClose={cbs.onClose} onComplete={jest.fn()} />
  },
  {
    name: 'Paste & Generate (TextQuestionApprovalPopup)',
    popup: (cbs) => <TextQuestionApprovalPopup questions={questions} onApprove={jest.fn()} onReject={jest.fn()}
      onSkip={cbs.onSkip} onClose={cbs.onClose} onNext={jest.fn()} isLast />
  }
]

describe.each(popups)('$name', ({ popup }) => {
  let cbs
  beforeEach(() => { cbs = { onSkip: jest.fn(), onClose: jest.fn() } })

  test('the X button closes and reports undecided questions as skipped', () => {
    render(popup(cbs))
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip.mock.calls[0][0]).toHaveLength(2)
  })

  test('Escape closes', () => {
    render(popup(cbs))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
  })

  test('Escape while editing leaves edit mode and keeps the pop-up open', () => {
    render(popup(cbs))
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    expect(screen.getByDisplayValue('First question?')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(cbs.onClose).not.toHaveBeenCalled()
    expect(screen.queryByDisplayValue('First question?')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
  })
})
