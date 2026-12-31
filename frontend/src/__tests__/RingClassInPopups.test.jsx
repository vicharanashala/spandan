import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import CreateQuestionOverlay from '../components/CreateQuestionOverlay'
import RingClassButton from '../components/RingClassButton'

const qs = [{ type: 'TF', question: 'Pasted Q', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], explanation: '' }]
const textPopup = (extra = {}) => render(<TextQuestionApprovalPopup questions={qs} onApprove={jest.fn()} onReject={jest.fn()} onSkip={jest.fn()} onClose={jest.fn()} onNext={jest.fn()} isLast {...extra} />)

describe('Ring class in the launch popups (Question Bank mode only)', () => {
  it('Paste & Generate review popup: no Ring class in Review mode (no onRing)', () => {
    textPopup()
    expect(screen.queryByRole('button', { name: /ring class/i })).toBeNull()
  })

  it('Paste & Generate review popup: Ring class rings in Question Bank mode', async () => {
    const onRing = jest.fn().mockResolvedValue({ ok: true, cooldownMs: 10000 })
    textPopup({ onRing })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /ring class/i })) })
    expect(onRing).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /ring again in/i })).toHaveAttribute('aria-disabled', 'true')
  })

  it('Create Q: no Ring class in Review mode, Ring class in Question Bank mode', () => {
    const { unmount } = render(<CreateQuestionOverlay isOpen onClose={jest.fn()} onLaunch={jest.fn()} />)
    expect(screen.queryByRole('button', { name: /ring class/i })).toBeNull()
    unmount()
    render(<CreateQuestionOverlay isOpen onClose={jest.fn()} onLaunch={jest.fn()} onRing={jest.fn().mockResolvedValue({ ok: true })} />)
    expect(screen.getByRole('button', { name: /ring class/i })).toBeInTheDocument()
  })

  it('does nothing while the class chime is off', async () => {
    const onRing = jest.fn()
    render(<RingClassButton onRing={onRing} classChimeOn={false} />)
    const btn = screen.getByRole('button', { name: /class chime is off/i })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    await act(async () => { fireEvent.click(btn) })
    expect(onRing).not.toHaveBeenCalled()
  })

  it('reports a server refusal and still shows the cooldown when the server says it rang moments ago', async () => {
    const onError = jest.fn()
    render(<RingClassButton onRing={jest.fn().mockResolvedValue({ ok: false, error: 'Rang a moment ago', cooldown: true })} onError={onError} />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /ring class/i })) })
    expect(onError).toHaveBeenCalledWith('Rang a moment ago')
    expect(screen.getByRole('button', { name: /ring again in/i })).toBeInTheDocument()
  })
})
