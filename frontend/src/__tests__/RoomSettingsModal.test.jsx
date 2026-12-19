import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'

jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn(() => Promise.resolve({ success: true, providers: [] }))
}))
import RoomSettingsModal from '../components/RoomSettingsModal'

const settings = { segmentTime: 2, questionsPerSegment: 2, difficulty: 'medium', timeToAnswer: 30, points: 100 }

const mount = async (over = {}) => {
  const props = { isOpen: true, settings, onClose: jest.fn(), onSave: jest.fn(), ...over }
  await act(async () => { render(<RoomSettingsModal {...props} />) })
  return props
}

describe('RoomSettingsModal', () => {
  it('Escape closes without saving', async () => {
    const p = await mount()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(p.onClose).toHaveBeenCalledTimes(1)
    expect(p.onSave).not.toHaveBeenCalled()
  })

  it('Escape does nothing while closed', async () => {
    const p = await mount({ isOpen: false })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(p.onClose).not.toHaveBeenCalled()
  })

  it('Save Settings saves and closes', async () => {
    const p = await mount()
    fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }))
    expect(p.onSave).toHaveBeenCalledTimes(1)
    expect(p.onClose).toHaveBeenCalledTimes(1)
  })
})
