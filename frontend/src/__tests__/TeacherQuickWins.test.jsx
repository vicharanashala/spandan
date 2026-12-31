import React from 'react'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'

// Teacher-side quick wins from the 19 Dec UX review: End Room asks first, the review pop-ups and the
// settings dialog can always be closed (X / Escape) with their buttons in view, unusable question
// generators are hidden, and the Create Room / Results tours no longer start on their own.

jest.mock('../config.js', () => ({ API_URL: '/spandan/api', BASE_PATH: '/spandan', SOCKET_URL: '' }))
jest.mock('../services/questionService', () => ({
  getAIProviders: jest.fn(async () => ({
    success: true,
    providers: [
      { id: 'minimax', name: 'MiniMax', icon: '', enabled: true },
      { id: 'openai', name: 'OpenAI', icon: '', enabled: false },
      { id: 'anthropic', name: 'Claude', icon: '', enabled: false }
    ]
  }))
}))
const mockUpdateUser = jest.fn()
let mockAuth = { token: 'tok', user: { _id: 't1', role: 'teacher', tourSeen: { 'research-notice': 'x' } }, updateUser: mockUpdateUser }
jest.mock('../stores/authStore', () => {
  const hook = () => ({ user: mockAuth.user, isAuthenticated: !!mockAuth.token })
  hook.getState = () => mockAuth
  return { __esModule: true, default: hook }
})

import { MemoryRouter } from 'react-router-dom'
import EndRoomDialog from '../components/EndRoomDialog'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import RoomSettingsModal from '../components/RoomSettingsModal'
import Tour from '../components/Tour'
import useTourStore from '../stores/tourStore'
import useResearchOptOutStore from '../stores/researchOptOutStore'
import { TOURS } from '../content/tours'

const esc = () => fireEvent.keyDown(window, { key: 'Escape' })

describe('End Room asks first', () => {
  const setup = (props = {}) => {
    const cbs = { onCancel: jest.fn(), onConfirm: jest.fn() }
    render(<EndRoomDialog open participants={45} {...cbs} {...props} />)
    return cbs
  }

  it('names how many students are affected and that it cannot be undone', () => {
    setup()
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.getByText('End this room for all 45 students?')).toBeInTheDocument()
    expect(screen.getByText(/can't reopen the room/)).toBeInTheDocument()
  })

  it('"Keep teaching" is the focused default; it, Escape and a click outside all cancel', () => {
    const cbs = setup()
    expect(screen.getByText('Keep teaching')).toHaveFocus()
    fireEvent.click(screen.getByText('Keep teaching'))
    esc()
    fireEvent.click(screen.getByRole('alertdialog'))
    expect(cbs.onCancel).toHaveBeenCalledTimes(3)
    expect(cbs.onConfirm).not.toHaveBeenCalled()
  })

  it('only "End room" ends it', () => {
    const cbs = setup()
    fireEvent.click(screen.getByText('End room'))
    expect(cbs.onConfirm).toHaveBeenCalledTimes(1)
  })

  it('shows "Ending…" and disables both buttons while ending; renders nothing when closed', () => {
    const { rerender } = render(<EndRoomDialog open ending participants={1} onCancel={() => {}} onConfirm={() => {}} />)
    expect(screen.getByText('End this room for the 1 student?')).toBeInTheDocument()
    expect(screen.getByText('Ending…')).toBeDisabled()
    expect(screen.getByText('Keep teaching')).toBeDisabled()
    rerender(<EndRoomDialog open={false} onCancel={() => {}} onConfirm={() => {}} />)
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })
})

const makeQuestions = () => [
  { type: 'MCQ', question: 'First question?', timeToAnswer: 30, options: [{ text: 'x', isCorrect: true }, { text: 'y', isCorrect: false }] },
  { type: 'TF', question: 'Second question?', timeToAnswer: 20, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
]

describe.each([
  ['Paste & Generate pop-up', (q, cbs) => <TextQuestionApprovalPopup questions={q} onApprove={cbs.onApprove} onReject={cbs.onReject} onSkip={cbs.onSkip} onClose={cbs.onClose} onNext={cbs.onClose} isLast />],
  ['segment pop-up', (q, cbs) => <QuestionApprovalPopup questions={q} onApprove={cbs.onApprove} onReject={cbs.onReject} onSkip={cbs.onSkip} onClose={cbs.onClose} onComplete={cbs.onClose} />]
])('%s can always be closed', (_, popup) => {
  let cbs
  beforeEach(() => { cbs = { onApprove: jest.fn(), onReject: jest.fn(), onSkip: jest.fn(), onClose: jest.fn() } })

  it('has a Close (X) button that keeps undecided questions as skipped', () => {
    render(popup(makeQuestions(), cbs))
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip.mock.calls[0][0]).toHaveLength(2)
  })

  it('Escape closes it the same way', () => {
    render(popup(makeQuestions(), cbs))
    esc()
    expect(cbs.onClose).toHaveBeenCalledTimes(1)
    expect(cbs.onSkip).toHaveBeenCalledTimes(1)
  })

  it('Escape while editing only leaves edit mode (the edit is not lost)', () => {
    render(popup(makeQuestions(), cbs))
    fireEvent.click(screen.getByText(/Edit/))
    expect(screen.getByText(/Done/)).toBeInTheDocument()
    esc()
    expect(cbs.onClose).not.toHaveBeenCalled()
    expect(screen.getByText(/Edit/)).toBeInTheDocument()
  })
})

describe('Room Settings', () => {
  const openGenerators = async (current) => {
    const button = await screen.findByRole('button', { name: current })
    fireEvent.click(button)
  }
  const settings = { segmentTime: 2, questionsPerSegment: 2, difficulty: 'medium', questionProvider: 'minimax', questionTypeMix: { MCQ: 50, TF: 30, MSQ: 20 }, timeToAnswer: 30, points: 100 }

  it('Escape closes it without saving', async () => {
    const onClose = jest.fn(); const onSave = jest.fn()
    render(<RoomSettingsModal isOpen onClose={onClose} settings={settings} onSave={onSave} />)
    await openGenerators(/MiniMax/)
    esc()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSave).not.toHaveBeenCalled()
  })

  // The generator list has checkboxes (up to two can be chosen).
  it('a generator that cannot run is shown but cannot be chosen', async () => {
    render(<RoomSettingsModal isOpen onClose={() => {}} settings={settings} onSave={() => {}} />)
    await openGenerators(/MiniMax/)
    expect(screen.getByRole('checkbox', { name: /MiniMax/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /OpenAI.*No API Key/ })).toBeDisabled()
  })

  it("keeps a room's current generator visible even if it is no longer available", async () => {
    render(<RoomSettingsModal isOpen onClose={() => {}} settings={{ ...settings, questionProvider: 'openai' }} onSave={() => {}} />)
    await openGenerators(/OpenAI/)
    expect(screen.getByRole('checkbox', { name: /OpenAI/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /OpenAI/ })).toBeEnabled() // it can still be unticked
  })

  it('a mouse-wheel scroll over a number box does not change it (the box loses focus)', () => {
    render(<RoomSettingsModal isOpen onClose={() => {}} settings={settings} onSave={() => {}} />)
    const box = screen.getAllByRole('spinbutton')[0]
    box.focus()
    expect(box).toHaveFocus()
    fireEvent.wheel(box)
    expect(box).not.toHaveFocus()
  })
})

describe('Tours', () => {
  beforeEach(() => {
    window.localStorage.clear()
    jest.useFakeTimers()
    useResearchOptOutStore.setState({ isOpen: false })
    useTourStore.setState({ active: null, step: 0, direction: 1 })
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ user: mockAuth.user }) })
    Element.prototype.getBoundingClientRect = () => ({ top: 100, left: 50, width: 200, height: 40, bottom: 140, right: 250 })
  })
  afterEach(() => { jest.useRealTimers() })

  it('Create Room and Results tours are marked help-only; the console tour still auto-starts', () => {
    expect(TOURS['create-room'].autoStart).toBe(false)
    expect(TOURS.results.autoStart).toBe(false)
    expect(TOURS.console.autoStart).not.toBe(false)
  })

  it.each([['/teacher/create-room'], ['/teacher/room/abc/results']])('does not start on its own at %s', (path) => {
    render(<MemoryRouter initialEntries={[path]}><div data-tour="room-name" /><Tour /></MemoryRouter>)
    act(() => { jest.advanceTimersByTime(2000) })
    expect(useTourStore.getState().active).toBeNull()
  })

  it('the first-visit console tour still starts on its own', () => {
    render(<MemoryRouter initialEntries={['/teacher/room/abc']}><div data-tour="room-code" /><Tour /></MemoryRouter>)
    act(() => { jest.advanceTimersByTime(1000) })
    expect(useTourStore.getState().active).toBe('console')
  })

  it('the spotlight follows its target when the page shifts after the first measurement', () => {
    let top = 100
    Element.prototype.getBoundingClientRect = () => ({ top, left: 50, width: 200, height: 40, bottom: top + 40, right: 250 })
    render(<MemoryRouter initialEntries={['/nowhere']}><div data-tour="room-code" /><Tour /></MemoryRouter>)
    act(() => useTourStore.getState().start('console'))
    const spot = () => document.querySelector('div[aria-hidden="true"][style*="9999px"]')
    expect(spot().style.top).toBe('92px')
    top = 400 // layout shift, no scroll or resize event
    act(() => { jest.advanceTimersByTime(250) })
    expect(spot().style.top).toBe('392px')
  })

  it('after Next, the old step is not left on screen while the next target is looked for', () => {
    render(<MemoryRouter initialEntries={['/nowhere']}><div data-tour="room-code" /><Tour /></MemoryRouter>)
    act(() => useTourStore.getState().start('console'))
    expect(screen.getByText('Share the code')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Next')) // step 2 (settings) is not on this page
    expect(screen.queryByText('Share the code')).toBeNull()
    act(() => { jest.advanceTimersByTime(250 * 6) }) // a missing later target is skipped within ~1 s
    expect(useTourStore.getState().step).toBeGreaterThan(1)
  })
})
