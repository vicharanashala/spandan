import React from 'react'
import { render, screen } from '@testing-library/react'
import PollDistribution from '../components/PollDistribution'

const distribution = {
  questionId: 'q1',
  answered: 30,
  joined: 40,
  unanswered: 10,
  open: true,
  options: [
    { index: 0, count: 12, percentage: 40 },
    { index: 1, count: 9, percentage: 30 },
    { index: 2, count: 6, percentage: 20 },
    { index: 3, count: 3, percentage: 10 }
  ]
}

describe('PollDistribution', () => {
  it('shows counts and percentages of submitted answers, without correctness', () => {
    render(
      <PollDistribution
        questionText="Which option best describes the concept?"
        optionTexts={['Alpha', 'Beta', 'Gamma', 'Delta']}
        distribution={distribution}
      />
    )
    expect(screen.getByText('Which option best describes the concept?')).toBeTruthy()
    expect(screen.getByText(/30 submitted/)).toBeTruthy()
    expect(screen.getByText(/10 not yet/)).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
    expect(screen.getByText(/12 · 40%/)).toBeTruthy()
    expect(screen.getByText(/3 · 10%/)).toBeTruthy()
    expect(screen.getByText(/Alpha/)).toBeTruthy()
    expect(screen.queryByText(/correct/i)).toBeNull()
    expect(screen.queryByText(/student/i)).toBeNull()
  })

  it('renders an empty tally without dividing by zero', () => {
    render(
      <PollDistribution
        questionText="Quiet"
        optionTexts={['A', 'B']}
        distribution={{
          questionId: 'q2', answered: 0, unanswered: 4, open: false,
          options: [{ index: 0, count: 0, percentage: 0 }, { index: 1, count: 0, percentage: 0 }]
        }}
      />
    )
    expect(screen.getByText('Closed')).toBeTruthy()
    expect(screen.getByText('0 submitted · 4 not yet')).toBeTruthy()
    expect(screen.getAllByText(/0 · 0%/)).toHaveLength(2)
  })
})
