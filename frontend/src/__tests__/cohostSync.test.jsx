import React from 'react'
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import useHostSync from '../hooks/useHostSync'

// Co-hosts: hosts share one review batch (first launch wins on the server) and see each other's decisions;
// useHostSync wraps the capture lock and the host events.

const qs = () => [
  { type: 'TF', question: 'First question?', timeToAnswer: 30, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] },
  { type: 'TF', question: 'Second question?', timeToAnswer: 30, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
]

const popups = [
  {
    name: 'QuestionApprovalPopup', launchLabel: /Approve & Launch/,
    popup: (p) => <QuestionApprovalPopup onApprove={p.onApprove} onReject={jest.fn()} onSkip={p.onSkip} onClose={p.onClose} onComplete={p.onFinish} {...p.extra} questions={p.questions} />
  },
  {
    name: 'TextQuestionApprovalPopup', launchLabel: /Launch to students/,
    popup: (p) => <TextQuestionApprovalPopup onApprove={p.onApprove} onReject={jest.fn()} onSkip={p.onSkip} onClose={p.onClose} onNext={p.onFinish} isLast {...p.extra} questions={p.questions} />
  }
]

describe.each(popups)('$name with co-hosts', ({ popup, launchLabel }) => {
  let p
  beforeEach(() => {
    jest.useFakeTimers()
    p = { questions: qs(), onApprove: jest.fn(), onSkip: jest.fn(), onClose: jest.fn(), onFinish: jest.fn(), extra: {} }
  })
  afterEach(() => jest.useRealTimers())

  it('launches under the shared batch id from the generating host', () => {
    p.extra = { batchId: 'shared-1' }
    render(popup(p))
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    expect(p.onApprove).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ batchId: 'shared-1', position: 0 }))
  })

  it("another host's launch shows their name and moves on to the next question", () => {
    p.extra = { batchId: 'b' }
    const { rerender } = render(popup(p))
    p.extra = { batchId: 'b', remoteStatus: { 0: { status: 'launched', by: 'Asha' } } }
    rerender(popup(p))
    expect(screen.getByText(/Second question\?/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Q1 \(/ }))
    expect(screen.getByText(/Launched by Asha/)).toBeTruthy()
    expect(p.onApprove).not.toHaveBeenCalled()
  })

  it('when other hosts rejected everything the popup closes', () => {
    p.extra = { batchId: 'b' }
    const { rerender } = render(popup(p))
    p.extra = { batchId: 'b', remoteStatus: { 0: { status: 'rejected', by: 'Asha' }, 1: { status: 'rejected', by: 'Bala' } } }
    rerender(popup(p))
    expect(p.onFinish).toHaveBeenCalled()
  })

  it('a popup opened from another host does not log skips (the generating host does)', () => {
    p.onSkip = undefined
    p.extra = { batchId: 'b' }
    render(popup(p))
    fireEvent.click(screen.getByRole('button', { name: /close/i }))
    expect(p.onClose).toHaveBeenCalled()
  })
})

// ---- useHostSync with a fake socket
const fakeSocket = () => {
  const handlers = {}
  const emits = []
  let ackFor = {}
  const s = {
    on: (ev, fn) => { handlers[ev] = fn },
    off: (ev) => { delete handlers[ev] },
    emit: (ev, payload) => emits.push({ ev, payload }),
    timeout: () => ({ emit: (ev, payload, cb) => { emits.push({ ev, payload }); cb(null, ackFor[ev]) } }),
    fire: (ev, d) => act(() => { handlers[ev]?.(d) }),
    setAck: (ev, v) => { ackFor[ev] = v },
    emits
  }
  return s
}

describe('useHostSync', () => {
  const setup = (callbacks = {}) => {
    const socket = fakeSocket()
    const hook = renderHook(() => useHostSync({ socket, isConnected: true, roomCode: 'ROOM01', userId: 'me', live: true, callbacks }))
    return { socket, hook }
  }

  it('claiming makes this console the driver; another host capturing shows who', async () => {
    const { socket, hook } = setup()
    socket.setAck('capture:claim', { ok: true, holder: { userId: 'me', name: 'Me' } })
    let res
    await act(async () => { res = await hook.result.current.claim() })
    expect(res.ok).toBe(true)
    expect(hook.result.current.isDriver).toBe(true)
    socket.fire('capture:state', { roomCode: 'ROOM01', holder: { userId: 'other', name: 'Asha' } })
    expect(hook.result.current.othersDriving).toBe(true)
    expect(hook.result.current.holder.name).toBe('Asha')
  })

  it('a refused claim returns the holder; takeover sends takeover: true', async () => {
    const { socket, hook } = setup()
    socket.setAck('capture:claim', { ok: false, holder: { userId: 'other', name: 'Asha' } })
    let res
    await act(async () => { res = await hook.result.current.claim() })
    expect(res).toEqual({ ok: false, holder: { userId: 'other', name: 'Asha' } })
    socket.setAck('capture:claim', { ok: true, holder: { userId: 'me', name: 'Me' } })
    await act(async () => { await hook.result.current.claim(true) })
    expect(socket.emits.at(-1)).toEqual({ ev: 'capture:claim', payload: { roomCode: 'ROOM01', takeover: true } })
  })

  it('without a live socket capture is not blocked (single teacher keeps working)', async () => {
    const hook = renderHook(() => useHostSync({ socket: null, isConnected: false, roomCode: 'ROOM01', userId: 'me', live: true, callbacks: {} }))
    let res
    await act(async () => { res = await hook.result.current.claim() })
    expect(res.ok).toBe(true)
  })

  it('host events reach the callbacks; own settings echo and other rooms are ignored', () => {
    const cb = { onTaken: jest.fn(), onDrafts: jest.fn(), onLaunched: jest.fn(), onDecision: jest.fn(), onSettings: jest.fn(), onRemoved: jest.fn() }
    const { socket } = setup(cb)
    socket.fire('capture:taken', { roomCode: 'ROOM01', by: 'Asha' })
    socket.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'b', questions: [{}] })
    socket.fire('drafts:ready', { roomCode: 'OTHER', batchId: 'x', questions: [{}] })
    socket.fire('batch:launched', { roomCode: 'ROOM01', batchId: 'b', position: 0, by: 'Asha' })
    socket.fire('batch:decision', { roomCode: 'ROOM01', batchId: 'b', position: 1, by: 'Asha' })
    socket.fire('room:settings', { roomCode: 'ROOM01', settings: { timeToAnswer: 40 }, by: 'me' })
    socket.fire('room:settings', { roomCode: 'ROOM01', settings: { timeToAnswer: 45 }, by: 'other' })
    socket.fire('room:settings', { roomCode: 'OTHER', settings: { timeToAnswer: 99 }, by: 'other' }) // another room: ignored
    socket.fire('cohost:removed', { roomCode: 'ROOM01' })
    expect(cb.onTaken).toHaveBeenCalledWith('Asha')
    expect(cb.onDrafts).toHaveBeenCalledTimes(1)
    expect(cb.onLaunched).toHaveBeenCalledTimes(1)
    expect(cb.onDecision).toHaveBeenCalledTimes(1)
    expect(cb.onSettings).toHaveBeenCalledTimes(1)
    expect(cb.onSettings).toHaveBeenCalledWith({ timeToAnswer: 45 }, 'other')
    expect(cb.onRemoved).toHaveBeenCalled()
  })

  it('settings echo: only the saving TAB skips it; the same teacher\'s other tabs/devices take it', () => {
    const { TAB_ID } = require('../lib/tabId.js')
    const onSettings = jest.fn()
    const { socket } = setup({ onSettings })
    socket.fire('room:settings', { roomCode: 'ROOM01', settings: { scoringCorrectnessPercent: 60 }, by: 'me', byTab: TAB_ID }) // this tab saved
    socket.fire('room:settings', { roomCode: 'ROOM01', settings: { scoringCorrectnessPercent: 65 }, by: 'me', byTab: 'another-tab-of-mine' })
    socket.fire('room:settings', { roomCode: 'ROOM01', settings: { scoringCorrectnessPercent: 70 }, by: 'other', byTab: 'cohost-tab' })
    expect(onSettings).toHaveBeenCalledTimes(2)
    expect(onSettings).toHaveBeenNthCalledWith(1, { scoringCorrectnessPercent: 65 }, 'me')
    expect(onSettings).toHaveBeenNthCalledWith(2, { scoringCorrectnessPercent: 70 }, 'other')
  })

  it('the mirrored transcript shows on the other consoles', () => {
    const { socket, hook } = setup()
    socket.fire('transcript:mirror', { roomCode: 'ROOM01', text: 'hello class', segment: 2, timeLeft: 120, paused: false })
    expect(hook.result.current.mirror).toEqual({ text: 'hello class', segment: 2, timeLeft: 120, paused: false })
  })

  it('take-over handoff: the replaced console sends its segment; only the driver receives it', async () => {
    const onHandoff = jest.fn()
    const { socket, hook } = setup({ onHandoff })
    socket.setAck('capture:handoff', { ok: true })
    let delivered
    await act(async () => { delivered = await hook.result.current.handoff({ text: 'owner said this', segment: 1, timeLeft: 540 }) })
    expect(delivered).toBe(true)
    expect(socket.emits).toContainEqual({ ev: 'capture:handoff', payload: { roomCode: 'ROOM01', text: 'owner said this', segment: 1, timeLeft: 540 } })
    socket.setAck('capture:handoff', { ok: false })
    await act(async () => { delivered = await hook.result.current.handoff({ text: 'x' }) })
    expect(delivered).toBe(false) // not delivered: a Question Bank console sends its partial segment instead
    socket.fire('capture:handoff', { roomCode: 'ROOM01', text: 'x', segment: 1, timeLeft: 500, by: 'Asha' })
    expect(onHandoff).not.toHaveBeenCalled() // not driving: ignored
    socket.setAck('capture:claim', { ok: true, holder: { userId: 'me', name: 'Me' } })
    await act(async () => { await hook.result.current.claim(true) })
    socket.fire('capture:handoff', { roomCode: 'OTHER', text: 'y' })
    socket.fire('capture:handoff', { roomCode: 'ROOM01', text: 'owner said this', segment: 1, timeLeft: 540, by: 'Asha' })
    expect(onHandoff).toHaveBeenCalledTimes(1)
    expect(onHandoff.mock.calls[0][0].text).toBe('owner said this')
  })

  it('only the driver mirrors; shareDrafts and shareRejection emit for live rooms', async () => {
    const { socket, hook } = setup()
    act(() => hook.result.current.sendMirror({ text: 'x' }))
    expect(socket.emits.some((e) => e.ev === 'transcript:mirror')).toBe(false)
    socket.setAck('capture:claim', { ok: true, holder: { userId: 'me', name: 'Me' } })
    await act(async () => { await hook.result.current.claim() })
    act(() => hook.result.current.sendMirror({ text: 'now' }))
    expect(socket.emits).toContainEqual({ ev: 'transcript:mirror', payload: { roomCode: 'ROOM01', text: 'now' } })
    act(() => hook.result.current.shareDrafts('segment', 'b1', [{ q: 1 }]))
    act(() => hook.result.current.shareRejection('b1', 0))
    expect(socket.emits).toContainEqual({ ev: 'drafts:ready', payload: { roomCode: 'ROOM01', kind: 'segment', batchId: 'b1', questions: [{ q: 1 }] } })
    expect(socket.emits).toContainEqual({ ev: 'batch:decision', payload: { roomCode: 'ROOM01', batchId: 'b1', position: 0, decision: 'rejected' } })
    act(() => hook.result.current.release())
    expect(socket.emits.at(-1)).toEqual({ ev: 'capture:release', payload: { roomCode: 'ROOM01' } })
  })
})
