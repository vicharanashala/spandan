import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn().mockResolvedValue({ success: true, providers: [] })
}))
import RoomSettingsModal, { scoringCorrectness } from '../components/RoomSettingsModal'

const base = {
  segmentTime: 10, questionsPerSegment: 5, difficulty: 'medium', questionProvider: 'minimax',
  questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 }, timeToAnswer: 30, points: 100
}

const renderModal = async (settings = base, onSave = jest.fn()) => {
  render(<RoomSettingsModal isOpen onClose={jest.fn()} settings={settings} onSave={onSave} />)
  await act(async () => {}) // let the provider list load
  return { onSave, save: screen.getByRole('button', { name: /save settings/i }) }
}
const openAdvanced = () => {
  const toggle = screen.getByRole('button', { name: /advanced settings/i })
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
}
const correctness = () => screen.getByLabelText('Correctness')
const speed = () => screen.getByLabelText('Speed')
const type = (el, value) => fireEvent.change(el, { target: { value } })

describe('RoomSettingsModal scoring split', () => {
  it('scoringCorrectness keeps whole numbers 50-100 and falls back to 80', () => {
    expect(scoringCorrectness(50)).toBe(50)
    expect(scoringCorrectness(62)).toBe(62)
    expect(scoringCorrectness(100)).toBe(100)
    expect(scoringCorrectness(undefined)).toBe(80)
    for (const bad of [45, 101, 62.5, null, '', 'x']) expect(scoringCorrectness(bad)).toBe(80)
  })

  it('an old room with no split shows 80 / 20, stays collapsed and saves 80', async () => {
    const { onSave, save } = await renderModal()
    expect(screen.getByRole('button', { name: /advanced settings/i })).toHaveAttribute('aria-expanded', 'false')
    openAdvanced()
    expect(correctness()).toHaveValue(80)
    expect(speed()).toHaveValue(20)
    expect(screen.getByText(/correct answer earns 80 to 100 points/i)).toBeInTheDocument()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scoringCorrectnessPercent: 80 }))
  })

  it('number fields: Correctness 50-100, Speed 0-50, arrows step by 5', async () => {
    await renderModal()
    openAdvanced()
    expect(correctness()).toHaveAttribute('type', 'number')
    expect(correctness()).toHaveAttribute('min', '50')
    expect(correctness()).toHaveAttribute('max', '100')
    expect(correctness()).toHaveAttribute('step', '5')
    expect(speed()).toHaveAttribute('min', '0')
    expect(speed()).toHaveAttribute('max', '50')
    expect(speed()).toHaveAttribute('step', '5')
  })

  it('typing 62 in Correctness sets Speed to 38 at once, and saves 62', async () => {
    const { onSave, save } = await renderModal()
    openAdvanced()
    type(correctness(), '62')
    expect(speed()).toHaveValue(38)
    expect(screen.getByText(/correct answer earns 62 to 100 points/i)).toBeInTheDocument()
    fireEvent.blur(correctness())
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scoringCorrectnessPercent: 62 }))
  })

  it('typing in Speed sets Correctness (33 -> 67)', async () => {
    const { onSave, save } = await renderModal()
    openAdvanced()
    type(speed(), '33')
    expect(correctness()).toHaveValue(67)
    fireEvent.blur(speed())
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scoringCorrectnessPercent: 67 }))
  })

  it('a half-typed value does not move the other field', async () => {
    await renderModal()
    openAdvanced()
    type(correctness(), '6') // on the way to 6x: shown as typed, speed unchanged
    expect(correctness()).toHaveValue(6)
    expect(speed()).toHaveValue(20)
    type(correctness(), '64')
    expect(speed()).toHaveValue(36)
  })

  it('an out-of-range value stays on screen with a message and blocks Save (never silently changed)', async () => {
    const { onSave, save } = await renderModal()
    openAdvanced()
    type(correctness(), '4')
    fireEvent.blur(correctness())
    expect(correctness()).toHaveValue(4) // not pulled to 50
    expect(correctness()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Correctness must be a whole number from 50 to 100.')
    expect(speed()).toHaveValue(20) // the saved split is untouched
    expect(save).toBeDisabled()
    fireEvent.click(save)
    expect(onSave).not.toHaveBeenCalled()
    type(correctness(), '55') // fixed -> message gone, Save allowed
    fireEvent.blur(correctness())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(speed()).toHaveValue(45)
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scoringCorrectnessPercent: 55 }))
  })

  it('Speed above 50 is flagged the same way', async () => {
    const { save } = await renderModal()
    openAdvanced()
    type(speed(), '70')
    fireEvent.blur(speed())
    expect(screen.getByRole('alert')).toHaveTextContent('Speed must be a whole number from 0 to 50.')
    expect(correctness()).toHaveValue(80)
    expect(save).toBeDisabled()
  })

  it('a decimal is flagged, not rounded', async () => {
    const { save } = await renderModal()
    openAdvanced()
    type(correctness(), '55.5')
    fireEvent.blur(correctness())
    expect(screen.getByRole('alert')).toHaveTextContent('whole number')
    expect(save).toBeDisabled()
  })

  it('a field left empty goes back to the last good value', async () => {
    const { onSave, save } = await renderModal()
    openAdvanced()
    type(correctness(), '')
    fireEvent.blur(correctness())
    expect(correctness()).toHaveValue(80)
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(save)
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ scoringCorrectnessPercent: 80 }))
  })

  it('Advanced settings cannot be collapsed over an invalid value', async () => {
    await renderModal()
    openAdvanced()
    type(correctness(), '4')
    fireEvent.click(screen.getByRole('button', { name: /advanced settings/i }))
    expect(screen.getByRole('button', { name: /advanced settings/i })).toHaveAttribute('aria-expanded', 'true')
    expect(correctness()).toBeInTheDocument()
  })

  it('the two fields can wrap onto separate lines on narrow screens', async () => {
    await renderModal()
    openAdvanced()
    const row = correctness().closest('div').parentElement.parentElement
    expect(row.style.flexWrap).toBe('wrap')
  })

  it('100 / 0 explains that speed does not count; example follows the points per question', async () => {
    await renderModal({ ...base, points: 200, scoringCorrectnessPercent: 100 })
    openAdvanced()
    expect(screen.getByText(/full 200 points, however fast/i)).toBeInTheDocument()
    type(correctness(), '75')
    expect(screen.getByText(/correct answer earns 150 to 200 points/i)).toBeInTheDocument()
  })

  it('a non-default split opens Advanced settings on its own', async () => {
    await renderModal({ ...base, scoringCorrectnessPercent: 62 })
    expect(screen.getByRole('button', { name: /advanced settings/i })).toHaveAttribute('aria-expanded', 'true')
    expect(correctness()).toHaveValue(62)
    expect(speed()).toHaveValue(38)
  })
})
