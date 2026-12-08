import React from 'react'
import { render, screen } from '@testing-library/react'
import LiveMisconceptionAlert from '../components/LiveMisconceptionAlert'

const activeSignalInsight = {
  roomId: 'room1',
  questionId: 'q1',
  questionText: 'Which HTTP status code means authentication is missing?',
  questionType: 'MCQ',
  active: true,
  supported: true,
  totalResponses: 20,
  correctCount: 8,
  incorrectCount: 12,
  correctPercentage: 40,
  incorrectPercentage: 60,
  optionCounts: [
    { index: 0, label: 'A', text: '401 Unauthorized', isCorrect: true, count: 8, percentageOfTotal: 40 },
    { index: 1, label: 'B', text: '403 Forbidden', isCorrect: false, count: 8, percentageOfTotal: 40 },
    { index: 2, label: 'C', text: '404 Not Found', isCorrect: false, count: 3, percentageOfTotal: 15 },
    { index: 3, label: 'D', text: '500 Server Error', isCorrect: false, count: 1, percentageOfTotal: 5 }
  ],
  topIncorrectOption: {
    index: 1,
    label: 'B',
    text: '403 Forbidden',
    count: 8,
    percentageOfTotal: 40,
    percentageOfIncorrect: 66.7
  },
  hasMisconceptionSignal: true,
  signalReason: 'signal_active',
  suggestion: '66.7% of incorrect answers (8 of 12) chose Option B ("403 Forbidden"). Compare Option B directly against the correct answer to clear up this common misunderstanding.'
}

describe('LiveMisconceptionAlert', () => {
  it('displays the misconception signal with question, percentages, dominant distractor, and teaching suggestion', () => {
    render(<LiveMisconceptionAlert insight={activeSignalInsight} />)

    const alert = screen.getByTestId('live-misconception-alert')
    expect(alert).toBeInTheDocument()
    expect(alert).toHaveTextContent('Live Poll Misconception Signal')
    expect(alert).toHaveTextContent('Which HTTP status code means authentication is missing?')
    expect(alert).toHaveTextContent('20 submitted')
    expect(alert).toHaveTextContent('40%')
    expect(alert).toHaveTextContent('60%')
    expect(alert).toHaveTextContent('Option B')
    expect(alert).toHaveTextContent('403 Forbidden')
    expect(alert).toHaveTextContent('66.7%')
    expect(alert).toHaveTextContent('8 students')
    expect(alert).toHaveTextContent(/Teaching suggestion:/)
    expect(alert).toHaveTextContent(/Compare Option B directly against the correct answer/)
  })

  it('hides the card when evidence is insufficient or insight is missing/inactive', () => {
    const { rerender } = render(<LiveMisconceptionAlert insight={null} />)
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()

    rerender(
      <LiveMisconceptionAlert
        insight={{
          ...activeSignalInsight,
          totalResponses: 4,
          incorrectCount: 4,
          hasMisconceptionSignal: false,
          signalReason: 'insufficient_total_responses',
          suggestion: null
        }}
      />
    )
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()

    rerender(
      <LiveMisconceptionAlert
        insight={{
          ...activeSignalInsight,
          active: false,
          hasMisconceptionSignal: false
        }}
      />
    )
    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()
  })

  it('does not render any signal for unsupported question types such as MSQ', () => {
    render(
      <LiveMisconceptionAlert
        insight={{
          roomId: 'room1',
          questionId: 'q2',
          questionText: 'Select all prime numbers.',
          questionType: 'MSQ',
          active: true,
          supported: false,
          totalResponses: 25,
          correctCount: 5,
          incorrectCount: 20,
          correctPercentage: 20,
          incorrectPercentage: 80,
          optionCounts: [],
          topIncorrectOption: null,
          hasMisconceptionSignal: false,
          signalReason: 'unsupported_question_type',
          suggestion: null
        }}
      />
    )

    expect(screen.queryByTestId('live-misconception-alert')).toBeNull()
  })
})
