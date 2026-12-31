import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

jest.mock('../lib/sounds', () => {
  let enabled = true
  return {
    SOUND_CHANGE_EVENT: 'spandan:sound',
    isSoundEnabled: () => enabled,
    setSoundEnabled: jest.fn((on) => { enabled = on }),
    unlockAudio: jest.fn().mockResolvedValue(true),
    playPreview: jest.fn().mockResolvedValue('played')
  }
})
import SoundToggle from '../components/SoundToggle'
import { setSoundEnabled, unlockAudio, playPreview } from '../lib/sounds'

describe('SoundToggle', () => {
  it('shows the bell when on, mutes on click, and previews when turned back on', async () => {
    render(<SoundToggle />)
    const btn = screen.getByRole('button')
    expect(btn).toHaveAttribute('aria-pressed', 'true')
    expect(btn).toHaveAccessibleName(/Sound on/)

    fireEvent.click(btn)
    expect(setSoundEnabled).toHaveBeenLastCalledWith(false)
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'false'))
    expect(playPreview).not.toHaveBeenCalled()

    fireEvent.click(btn)
    expect(setSoundEnabled).toHaveBeenLastCalledWith(true)
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'true'))
    await waitFor(() => expect(unlockAudio).toHaveBeenCalled())
    expect(playPreview).toHaveBeenCalledTimes(1)
  })

  it('controlled (class-wide switch): calls onToggle, does not touch the device setting itself', async () => {
    setSoundEnabled.mockClear(); playPreview.mockClear()
    const onToggle = jest.fn()
    const { rerender } = render(<SoundToggle enabled onToggle={onToggle} labels={{ on: 'Class chime on', off: 'Class chime off' }} />)
    const btn = screen.getByRole('button')
    expect(btn).toHaveAccessibleName('Class chime on')
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenLastCalledWith(false)
    expect(setSoundEnabled).not.toHaveBeenCalled()
    rerender(<SoundToggle enabled={false} onToggle={onToggle} labels={{ on: 'Class chime on', off: 'Class chime off' }} />)
    expect(btn).toHaveAccessibleName('Class chime off')
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenLastCalledWith(true)
    await waitFor(() => expect(playPreview).toHaveBeenCalledTimes(1))
  })

  it('locked: shows off, cannot be clicked, explains why', () => {
    setSoundEnabled.mockClear()
    render(<SoundToggle locked lockedLabel="Your teacher has turned chimes off for this class" />)
    const btn = screen.getByRole('button')
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).not.toBeDisabled() // a disabled button would show no hover tooltip
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expect(btn).toHaveAccessibleName('Your teacher has turned chimes off for this class')
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseEnter(btn.parentElement)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Your teacher has turned chimes off for this class')
    fireEvent.mouseLeave(btn.parentElement)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(btn) // a tap shows it too (touch screens have no hover)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    expect(setSoundEnabled).not.toHaveBeenCalled()
  })
})
