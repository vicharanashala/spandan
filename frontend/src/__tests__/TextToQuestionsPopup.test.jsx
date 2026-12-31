import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import TextToQuestionsPopup from '../components/TextToQuestionsPopup'

const roomSettings = { timeToAnswer: 30, points: 100, difficulty: 'medium', questionsPerSegment: 3, questionTypeMix: { MCQ: 50, TF: 30, MSQ: 20 } }

describe('TextToQuestionsPopup', () => {
  // Regression: after a merge the MCQ label read an undefined `mix`, so opening the popup crashed
  // the page to a blank screen.
  it('opens in MCQ mode and shows the 100% MCQ mix it will send', () => {
    render(<TextToQuestionsPopup isOpen roomSettings={roomSettings} onClose={jest.fn()} onGenerate={jest.fn()} />)
    expect(screen.getByText('MCQ: 100%')).toBeTruthy()
  })

  it('switches to True/False only', () => {
    render(<TextToQuestionsPopup isOpen roomSettings={roomSettings} onClose={jest.fn()} onGenerate={jest.fn()} />)
    fireEvent.click(screen.getByText(/True\/False Only/))
    expect(screen.getByText('TF: 100%')).toBeTruthy()
  })
})
