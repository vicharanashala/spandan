import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import QuestionBankPopup from '../components/QuestionBankPopup'

const q = (id, seg, pos, status = 'new', extra = {}) => ({
  _id: id, batchId: `b${seg}`, position: pos, segmentIndex: seg, type: 'TF', status,
  question: `Question ${id}`, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], explanation: 'e', ...extra
})
const segments = [
  { segmentIndex: 2, batchId: 'b2', generation: 'done', createdAt: '2026-12-23T05:00:00Z', transcript: 'Segment two text', questions: [q('a', 2, 0), q('b', 2, 1), q('c', 2, 2, 'launched')] },
  { segmentIndex: 1, batchId: 'b1', generation: 'done', createdAt: '2026-12-23T04:58:00Z', transcript: 'Segment one text', questions: [q('d', 1, 0, 'rejected'), q('e', 1, 1, 'unused')] }
]
const setup = (props = {}) => {
  const handlers = {
    onClose: jest.fn(),
    onLaunch: jest.fn().mockResolvedValue({ ok: true }),
    onReject: jest.fn().mockResolvedValue({ ok: true }),
    onRetry: jest.fn(),
    onRing: jest.fn().mockResolvedValue({ ok: true, cooldownMs: 10000 })
  }
  render(<QuestionBankPopup segments={segments} defaults={{ timeToAnswer: 20, points: 100 }} {...handlers} {...props} />)
  return handlers
}
const card = (text) => screen.getByText(text).closest('[data-testid="bank-question"]')

describe('QuestionBankPopup', () => {
  it('lists every question, latest segment first, and counts the waiting ones', () => {
    setup()
    const sections = screen.getAllByRole('region')
    expect(sections.map(s => s.getAttribute('aria-label'))).toEqual(['Segment 2', 'Segment 1'])
    expect(screen.getAllByTestId('bank-question')).toHaveLength(5)
    expect(screen.getByText(/2 waiting · 2 segments/)).toBeInTheDocument()
  })

  it('launched, rejected and unused questions are flagged and have no actions', () => {
    setup()
    for (const [id, flag] of [['c', 'Launched'], ['d', 'Rejected'], ['e', 'Not used']]) {
      const c = card(`Question ${id}`)
      expect(within(c).getByText(flag)).toBeInTheDocument()
      expect(within(c).queryByRole('button', { name: /launch/i })).toBeNull()
      expect(within(c).queryByRole('checkbox')).toBeNull()
    }
  })

  it('Launch sends the question with its draftId, the room timer and the original for the review log', async () => {
    const { onLaunch } = setup()
    await act(async () => { fireEvent.click(within(card('Question a')).getByRole('button', { name: /^launch$/i })) })
    expect(onLaunch).toHaveBeenCalledTimes(1)
    const [question, meta] = onLaunch.mock.calls[0]
    expect(question).toEqual(expect.objectContaining({ draftId: 'a', segmentIndex: 2, timeToAnswer: 20, points: 100, question: 'Question a' }))
    expect(meta).toEqual({ generated: expect.objectContaining({ question: 'Question a', type: 'TF' }), batchId: 'b2', position: 0 })
    expect(screen.getByText(/Live poll · 20s/)).toBeInTheDocument()
  })

  it('an edited question is launched as edited, with the generated original in the log', async () => {
    const { onLaunch } = setup()
    fireEvent.click(within(card('Question b')).getByRole('button', { name: /edit/i }))
    const box = within(card('Question b')).getAllByRole('textbox')[0]
    fireEvent.change(box, { target: { value: 'Question b, reworded' } })
    await act(async () => { fireEvent.click(within(box.closest('[data-testid="bank-question"]')).getByRole('button', { name: /^launch$/i })) })
    const [question, meta] = onLaunch.mock.calls[0]
    expect(question.question).toBe('Question b, reworded')
    expect(meta.generated.question).toBe('Question b')
  })

  it('has no multi-select: every waiting question launches on its own (no checkboxes, no Launch selected)', () => {
    setup()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /launch selected/i })).toBeNull()
    expect(screen.getAllByRole('button', { name: /^launch$/i })).toHaveLength(2)
  })

  it('shows the server refusal when a launch fails (e.g. already launched in another tab)', async () => {
    setup({ onLaunch: jest.fn().mockResolvedValue({ ok: false, error: 'This question was already launched or rejected' }) })
    await act(async () => { fireEvent.click(within(card('Question a')).getByRole('button', { name: /^launch$/i })) })
    expect(screen.getByRole('alert')).toHaveTextContent('already launched')
  })

  it('Reject calls onReject for that question', async () => {
    const { onReject } = setup()
    await act(async () => { fireEvent.click(within(card('Question a')).getByRole('button', { name: /reject/i })) })
    expect(onReject).toHaveBeenCalledWith(expect.objectContaining({ _id: 'a' }))
  })

  it('shows Generating…, Not enough speech, and Retry for a failed segment', () => {
    const { onRetry } = setup({
      segments: [
        { segmentIndex: 5, generation: 'pending', transcript: 't', questions: [] },
        { segmentIndex: 4, generation: 'failed', transcript: 't', questions: [] },
        { segmentIndex: 3, generation: 'skipped', transcript: 'hi', questions: [] }
      ]
    })
    expect(screen.getByText(/Generating…/)).toBeInTheDocument()
    expect(screen.getByText(/Not enough speech/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledWith(4)
  })

  it('transcript per segment opens on demand', () => {
    setup()
    expect(screen.queryByText('Segment two text')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: /show transcript/i })[0])
    expect(screen.getByText('Segment two text')).toBeInTheDocument()
  })

  it('Ring class rings once, then shows a cooldown', async () => {
    jest.useFakeTimers()
    const { onRing } = setup()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /ring class/i })) })
    expect(onRing).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /ring again in 10s/i })).toHaveAttribute('aria-disabled', 'true')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /ring again/i })) })
    expect(onRing).toHaveBeenCalledTimes(1)
    await act(async () => { jest.advanceTimersByTime(10500) })
    expect(screen.getByRole('button', { name: /ring class/i })).toHaveAttribute('aria-disabled', 'false')
    jest.useRealTimers()
  })

  it('Ring class does nothing while the class chime is off', async () => {
    const { onRing } = setup({ classChimeOn: false })
    const btn = screen.getByRole('button', { name: /class chime is off/i })
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    await act(async () => { fireEvent.click(btn) })
    expect(onRing).not.toHaveBeenCalled()
  })

  it('read-only after the room ended: no launch, reject, select or ring', () => {
    setup({ readOnly: true })
    expect(screen.queryByRole('button', { name: /^launch$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /reject/i })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /ring/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /launch selected/i })).toBeNull()
    expect(screen.getAllByTestId('bank-question')).toHaveLength(5)
  })

  it('X and Escape close it', () => {
    const { onClose } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
