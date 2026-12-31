import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'

jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn().mockResolvedValue({ success: true, providers: [] })
}))
import RoomSettingsModal from '../components/RoomSettingsModal'

const settings = {
  segmentTime: 10, questionsPerSegment: 5, difficulty: 'medium', questionProvider: 'minimax',
  questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 }, timeToAnswer: 30, points: 100
}
const renderModal = async (props = {}) => {
  const onSave = jest.fn()
  render(<RoomSettingsModal isOpen onClose={jest.fn()} settings={{ ...settings, ...props.settings }} onSave={onSave} sessionModeLocked={props.locked} />)
  await act(async () => {})
  const group = screen.getByRole('radiogroup', { name: 'Session Mode' })
  return { onSave, group, save: screen.getByRole('button', { name: /save settings/i }) }
}

describe('RoomSettingsModal Session Mode', () => {
  it('is the first setting, with Review mode selected for a room that has no mode yet', async () => {
    const { group } = await renderModal()
    const labels = [...document.querySelectorAll('label')].map(l => l.textContent.trim())
    expect(labels[0]).toBe('Session Mode')
    expect(within(group).getByRole('radio', { name: 'Review mode' })).toHaveAttribute('aria-checked', 'true')
    expect(within(group).getByRole('radio', { name: 'Question Bank' })).toHaveAttribute('aria-checked', 'false')
  })

  it('switches to Question Bank and saves questionFlow "bank"', async () => {
    const { group, save, onSave } = await renderModal()
    fireEvent.click(within(group).getByRole('radio', { name: 'Question Bank' }))
    expect(within(group).getByRole('radio', { name: 'Question Bank' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText(/questions are saved to the Question Bank/)).toBeInTheDocument()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ questionFlow: 'bank' }))
  })

  it('shows a Question Bank room as such and can switch back to Review mode', async () => {
    const { group, save, onSave } = await renderModal({ settings: { questionFlow: 'bank' } })
    expect(within(group).getByRole('radio', { name: 'Question Bank' })).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(within(group).getByRole('radio', { name: 'Review mode' }))
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ questionFlow: 'segment' }))
  })

  it('cannot be changed while capture is running', async () => {
    const { group, save, onSave } = await renderModal({ locked: true })
    const bank = within(group).getByRole('radio', { name: 'Question Bank' })
    expect(bank).toBeDisabled()
    fireEvent.click(bank)
    expect(screen.getByText('Stop capture to change the Session Mode.')).toBeInTheDocument()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.not.objectContaining({ questionFlow: 'bank' }))
  })
})
