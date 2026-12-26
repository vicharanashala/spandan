import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import StudentFocusHUD from '../components/StudentFocusHUD'
import RoomSettingsModal from '../components/RoomSettingsModal'

jest.mock('../lib/sounds', () => ({
  playAttentionAlert: jest.fn().mockResolvedValue('played')
}))

jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn().mockResolvedValue({ success: true, providers: [] })
}))

import { playAttentionAlert } from '../lib/sounds'

describe('StudentFocusHUD', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.clearAllMocks()
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: jest.fn().mockRejectedValue(new Error('Permission denied'))
      }
    })
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('renders the timer for configured duration and gracefully handles blocked camera', async () => {
    const room = { code: 'ABC123', settings: { focusHudEnabled: true, classDurationMinutes: 60, attendanceQualifyPercent: 75 } }
    const socket = { emit: jest.fn() }

    await act(async () => {
      render(<StudentFocusHUD roomCode="ABC123" room={room} socket={socket} />)
    })

    expect(screen.getByTestId('focus-hud')).toBeInTheDocument()
    expect(screen.getAllByText('00:00').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('/ 60:00')).toBeInTheDocument()
    expect(screen.getByText(/Camera blocked/i)).toBeInTheDocument()

    // Advance 5 seconds while tab is visible → both total and attentive tick up
    await act(async () => {
      jest.advanceTimersByTime(5000)
    })
    expect(screen.getAllByText('00:05').length).toBeGreaterThanOrEqual(1)
  })

  it('minimizes to a pill and expands back cleanly', async () => {
    const room = { code: 'ABC123', settings: { focusHudEnabled: true, classDurationMinutes: 45 } }
    await act(async () => {
      render(<StudentFocusHUD roomCode="ABC123" room={room} socket={{ emit: jest.fn() }} />)
    })

    fireEvent.click(screen.getByRole('button', { name: 'Minimize Focus HUD' }))
    expect(screen.queryByRole('button', { name: 'Minimize Focus HUD' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Expand Focus HUD' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Expand Focus HUD' }))
    expect(screen.getByRole('button', { name: 'Minimize Focus HUD' })).toBeInTheDocument()
  })

  it('pauses attendance on sustained tab absence and resumes when student acknowledges', async () => {
    const room = { code: 'ABC123', settings: { focusHudEnabled: true, classDurationMinutes: 60 } }
    const socket = { emit: jest.fn() }

    await act(async () => {
      render(<StudentFocusHUD roomCode="ABC123" room={room} socket={socket} />)
    })

    // Simulate student switching away from the class tab (flush effect before advancing timers)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden'
    })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await act(async () => {
      jest.advanceTimersByTime(6000)
    })

    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('Attention Required in Class')
    expect(playAttentionAlert).toHaveBeenCalled()
    expect(socket.emit).toHaveBeenCalledWith('student:attendance_tick', expect.objectContaining({
      roomCode: 'ABC123',
      focusStatus: 'paused'
    }))

    // Return to tab and click resume
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible'
    })
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
    })

    fireEvent.click(screen.getByRole('button', { name: /I am Back in Class/i }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(socket.emit).toHaveBeenCalledWith('student:attendance_tick', expect.objectContaining({
      roomCode: 'ABC123',
      focusStatus: 'attentive'
    }))
  })
})

describe('RoomSettingsModal Focus HUD toggle', () => {
  it('allows teacher to enable Focus & Attendance HUD and configure class duration', async () => {
    const onSave = jest.fn()
    const onClose = jest.fn()
    const settings = { segmentTime: 2, questionsPerSegment: 2, difficulty: 'medium', focusHudEnabled: false }

    await act(async () => {
      render(<RoomSettingsModal isOpen={true} onClose={onClose} settings={settings} onSave={onSave} />)
    })

    // Click the "On" button inside the Focus HUD section (last "On" button in modal)
    const onButtons = screen.getAllByRole('button', { name: 'On' })
    fireEvent.click(onButtons[onButtons.length - 1])

    expect(screen.getByText('Class Duration (min)')).toBeInTheDocument()
    expect(screen.getByText('Qualify Threshold (%)')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Save Settings' }))
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      focusHudEnabled: true,
      classDurationMinutes: 60,
      attendanceQualifyPercent: 75
    }))
  })
})
