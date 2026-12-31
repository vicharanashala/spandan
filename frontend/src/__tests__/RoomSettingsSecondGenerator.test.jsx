import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

jest.mock('../services/questionService', () => ({ getAIProviders: jest.fn() }))

import { getAIProviders } from '../services/questionService'
import RoomSettingsModal from '../components/RoomSettingsModal'

const open = async (enabled, settings = {}) => {
  getAIProviders.mockResolvedValue({
    success: true,
    providers: ['auto', 'google', 'groq', 'openai', 'openrouter', 'nvidia'].map(id => ({ id, name: id, icon: '', enabled: enabled.includes(id) }))
  })
  const onSave = jest.fn()
  render(<RoomSettingsModal isOpen settings={{ questionProvider: 'google', difficulty: 'medium', ...settings }} onSave={onSave} onClose={jest.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Question Generator/ }))
  await waitFor(() => expect(box('google')).toBeTruthy())
  return () => {
    fireEvent.click(screen.getByText('Save Settings'))
    const { questionProvider, secondQuestionProvider } = onSave.mock.calls[0][0]
    return [questionProvider, secondQuestionProvider || '']
  }
}
const box = (id) => screen.getByRole('checkbox', { name: new RegExp(id) })

describe('question generator selection (up to two, in one dropdown)', () => {
  it('lets the teacher tick two generators and saves both', async () => {
    const save = await open(['auto', 'google', 'groq'])
    fireEvent.click(box('groq'))
    expect(screen.getByRole('button', { name: /Question Generator/ }).textContent).toMatch(/google\s+\+\s+groq/)
    expect(save()).toEqual(['google', 'groq'])
  })
  it('offers OpenRouter and says who does what', async () => {
    const save = await open(['auto', 'google', 'openrouter'])
    fireEvent.click(box('openrouter'))
    expect(screen.getByText('google writes the Basic and Advanced questions. openrouter writes the Intermediate ones and evaluates all of them.')).toBeTruthy()
    expect(save()).toEqual(['google', 'openrouter'])
  })
  it('offers NVIDIA', async () => {
    const save = await open(['auto', 'groq', 'nvidia'], { questionProvider: 'nvidia' })
    fireEvent.click(box('groq'))
    expect(save()).toEqual(['nvidia', 'groq'])
  })
  it('does not allow a third', async () => {
    await open(['auto', 'google', 'groq', 'openai'], { secondQuestionProvider: 'groq' })
    expect(box('openai').disabled).toBe(true)
    fireEvent.click(box('google'))
    expect(box('openai').disabled).toBe(false)
  })
  it('keeps the remaining one when the first is unticked', async () => {
    const save = await open(['auto', 'google', 'groq'], { secondQuestionProvider: 'groq' })
    fireEvent.click(box('google'))
    expect(save()).toEqual(['groq', ''])
  })
  it('works with one when only one generator has a key', async () => {
    const save = await open(['auto', 'google'])
    expect(box('groq').disabled).toBe(true)
    expect(screen.getByText(/Only one generator has an API key/)).toBeTruthy()
    expect(save()).toEqual(['google', ''])
  })
  it('Auto replaces the chosen ones, choosing one replaces Auto, and unticking all returns to Auto', async () => {
    const save = await open(['auto', 'google', 'groq'], { secondQuestionProvider: 'groq' })
    fireEvent.click(box('auto'))
    expect([box('auto').checked, box('google').checked, box('groq').checked]).toEqual([true, false, false])
    fireEvent.click(box('groq'))
    expect(box('auto').checked).toBe(false)
    fireEvent.click(box('groq'))
    expect(save()).toEqual(['auto', ''])
  })
})
