import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn().mockResolvedValue({ success: true, providers: [] })
}))
import RoomSettingsModal, { typeMixTotal } from '../components/RoomSettingsModal'

const settings = {
  segmentTime: 10, questionsPerSegment: 5, difficulty: 'medium', questionProvider: 'minimax',
  questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 }, timeToAnswer: 30, points: 100
}

const renderModal = async (onSave = jest.fn(), onClose = jest.fn()) => {
  render(<RoomSettingsModal isOpen onClose={onClose} settings={settings} onSave={onSave} />)
  await act(async () => {}) // let the provider list load
  return { onSave, onClose, save: screen.getByRole('button', { name: /save settings/i }) }
}

describe('RoomSettingsModal question type distribution', () => {
  it('typeMixTotal sums the three percentages (missing mix = default 0/100/0)', () => {
    expect(typeMixTotal({ MCQ: 20, TF: 50, MSQ: 30 })).toBe(100)
    expect(typeMixTotal({ MCQ: 0, TF: 98, MSQ: 0 })).toBe(98)
    expect(typeMixTotal(undefined)).toBe(100)
  })

  it('saves when the distribution adds up to 100', async () => {
    const { onSave, save } = await renderModal()
    expect(save).not.toBeDisabled()
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } }))
  })

  it('blocks Save and shows the total when it does not add up to 100, then allows it once fixed', async () => {
    const { onSave, onClose, save } = await renderModal()
    fireEvent.change(screen.getByLabelText('TF percentage'), { target: { value: '90' } })
    expect(screen.getByRole('alert')).toHaveTextContent('now 90%')
    expect(save).toBeDisabled()
    fireEvent.click(save)
    expect(onSave).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('MCQ percentage'), { target: { value: '10' } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(save).not.toBeDisabled()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ questionTypeMix: { MCQ: 10, TF: 90, MSQ: 0 } }))
  })
})
