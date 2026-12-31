import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'

// Answer-key safeguard, step 1: no launch path sends a question without a valid answer key.
const mockShowAlert = jest.fn()
jest.mock('../lib/appDialog', () => ({ showAlert: (...a) => mockShowAlert(...a), showConfirm: jest.fn() }))

import { answerKeyProblem, hasValidAnswerKey } from '../lib/answerKey'
import QuestionApprovalPopup from '../components/QuestionApprovalPopup'
import TextQuestionApprovalPopup from '../components/TextQuestionApprovalPopup'
import QuestionBankPopup from '../components/QuestionBankPopup'
import CreateQuestionOverlay from '../components/CreateQuestionOverlay'

const opt = (text, isCorrect = false) => ({ text, isCorrect })
const tf = (t, f) => ({ type: 'TF', options: [opt('True', t), opt('False', f)] })

describe('answerKeyProblem (the one rule)', () => {
  it.each([
    ['MCQ with exactly one correct', { type: 'MCQ', options: [opt('a', true), opt('b'), opt('c')] }],
    ['TF with True correct', tf(true, false)],
    ['TF with False correct', tf(false, true)],
    ['MSQ with two correct and one wrong', { type: 'MSQ', options: [opt('a', true), opt('b', true), opt('c')] }],
    ['type missing = MCQ', { options: [opt('a'), opt('b', true)] }]
  ])('accepts %s', (_, q) => {
    expect(answerKeyProblem(q)).toBeNull()
    expect(hasValidAnswerKey(q)).toBe(true)
  })

  it.each([
    ['TF with nothing marked (the E4 case)', tf(false, false), /no correct answer marked/],
    ['MCQ with nothing marked', { type: 'MCQ', options: [opt('a'), opt('b')] }, /no correct answer marked/],
    ['MCQ with two marked', { type: 'MCQ', options: [opt('a', true), opt('b', true)] }, /more than one correct answer/],
    ['TF with both marked', tf(true, true), /more than one correct answer/],
    ['MSQ with one marked', { type: 'MSQ', options: [opt('a', true), opt('b'), opt('c')] }, /at least two correct answers and at least one wrong/],
    ['MSQ with all marked', { type: 'MSQ', options: [opt('a', true), opt('b', true)] }, /at least two correct answers and at least one wrong/],
    ['one option only', { type: 'MCQ', options: [opt('a', true)] }, /at least two answer options/],
    ['no options', { type: 'MCQ', options: [] }, /at least two answer options/],
    ['an empty option', { type: 'MCQ', options: [opt('a', true), opt('  ')] }, /is empty/],
    ['two options the same', { type: 'MCQ', options: [opt('Paris', true), opt(' paris ')] }, /are the same/]
  ])('refuses %s', (_, q, msg) => {
    expect(answerKeyProblem(q)).toMatch(msg)
    expect(hasValidAnswerKey(q)).toBe(false)
  })

  it('tells reviewers to click Edit, but not the teacher already editing in Create Q', () => {
    expect(answerKeyProblem(tf(false, false))).toBe('This question has no correct answer marked. Please click Edit and pick the correct answer before launching.')
    expect(answerKeyProblem(tf(false, false), { inEditor: true })).toBe('This question has no correct answer marked. Please pick the correct answer before launching.')
  })
})

const unmarkedTF = { type: 'TF', question: 'Is the sky green?', timeToAnswer: 20, options: [opt('True'), opt('False')] }
const goodMCQ = { type: 'MCQ', question: 'Second?', timeToAnswer: 20, options: [opt('x', true), opt('y')] }

describe.each([
  ['segment review (QuestionApprovalPopup)', /Approve & Launch/, (qs, onApprove) => <QuestionApprovalPopup questions={qs} onApprove={onApprove} onReject={jest.fn()} onSkip={jest.fn()} onClose={jest.fn()} onComplete={jest.fn()} />],
  ['Paste & Generate (TextQuestionApprovalPopup)', /Launch to students/, (qs, onApprove) => <TextQuestionApprovalPopup questions={qs} onApprove={onApprove} onReject={jest.fn()} onSkip={jest.fn()} onClose={jest.fn()} onNext={jest.fn()} isLast />]
])('%s', (_, launchLabel, popup) => {
  it('refuses to launch a question with no answer marked, keeps it in review and says how to fix it', () => {
    const onApprove = jest.fn()
    render(popup([unmarkedTF, goodMCQ], onApprove))
    expect(screen.queryByTestId('answer-key-problem')).toBeNull() // no message before a launch attempt
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    expect(onApprove).not.toHaveBeenCalled()
    expect(screen.getByTestId('answer-key-problem')).toHaveTextContent('This question has no correct answer marked. Please click Edit and pick the correct answer before launching.')
    expect(screen.getByText('Is the sky green?')).toBeInTheDocument() // still on the same question, not marked launched
    expect(screen.getByRole('button', { name: launchLabel })).toBeInTheDocument()
  })

  it('the message clears once the answer is marked, and the question then launches once', () => {
    const onApprove = jest.fn()
    render(popup([unmarkedTF, goodMCQ], onApprove))
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }))
    fireEvent.click(screen.getAllByTitle('Mark as correct')[0]) // True
    expect(screen.queryByTestId('answer-key-problem')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Done/ }))
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove.mock.calls[0][0].options).toEqual([opt('True', true), opt('False', false)])
  })

  it('launches a valid question straight away', () => {
    const onApprove = jest.fn()
    render(popup([goodMCQ], onApprove))
    fireEvent.click(screen.getByRole('button', { name: launchLabel }))
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('answer-key-problem')).toBeNull()
  })
})

describe('Question Bank (QuestionBankPopup)', () => {
  const draft = (id, extra = {}) => ({ _id: id, batchId: 'b1', position: 0, segmentIndex: 1, type: 'TF', status: 'new', question: `Question ${id}`, options: [opt('True', true), opt('False')], ...extra })
  const setup = (questions) => {
    const onLaunch = jest.fn().mockResolvedValue({ ok: true })
    render(<QuestionBankPopup segments={[{ segmentIndex: 1, batchId: 'b1', generation: 'done', createdAt: '2026-12-24T05:00:00Z', transcript: 't', questions }]}
      defaults={{ timeToAnswer: 20, points: 100 }} onClose={jest.fn()} onLaunch={onLaunch} onReject={jest.fn().mockResolvedValue({ ok: true })} onRetry={jest.fn()} onRing={jest.fn()} />)
    return onLaunch
  }
  const card = (text) => screen.getByText(text).closest('[data-testid="bank-question"]')

  it('refuses to launch an unmarked question, keeps it waiting and shows the message on its card', async () => {
    const onLaunch = setup([draft('bad', { options: [opt('True'), opt('False')] }), draft('good')])
    fireEvent.click(within(card('Question bad')).getByRole('button', { name: /Launch/ }))
    expect(onLaunch).not.toHaveBeenCalled()
    expect(within(card('Question bad')).getByTestId('answer-key-problem')).toHaveTextContent(/no correct answer marked/)
    expect(within(card('Question good')).queryByTestId('answer-key-problem')).toBeNull()
    expect(within(card('Question bad')).getByRole('button', { name: /Launch/ })).toBeInTheDocument() // still waiting
  })

  it('launches after the answer is fixed with Edit', async () => {
    const onLaunch = setup([draft('bad', { options: [opt('True'), opt('False')] })])
    fireEvent.click(within(card('Question bad')).getByRole('button', { name: /Launch/ }))
    fireEvent.click(within(card('Question bad')).getByRole('button', { name: /Edit/ }))
    fireEvent.click(screen.getAllByTitle('Mark as correct')[1]) // False
    expect(screen.queryByTestId('answer-key-problem')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Launch/ }))
    await screen.findByRole('button', { name: /Launch/ })
    expect(onLaunch).toHaveBeenCalledTimes(1)
    expect(onLaunch.mock.calls[0][0].options).toEqual([opt('True', false), opt('False', true)])
  })
})

describe('Create Q (CreateQuestionOverlay)', () => {
  beforeEach(() => mockShowAlert.mockClear())
  const renderOverlay = (defaultType) => {
    const onLaunch = jest.fn()
    render(<CreateQuestionOverlay isOpen onClose={jest.fn()} onLaunch={onLaunch} defaultType={defaultType} />)
    return onLaunch
  }
  const type = (placeholder, text) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: text } })

  it('refuses an MSQ with only one correct answer ticked', () => {
    const onLaunch = renderOverlay('MSQ')
    type('Enter your question here...', 'Which are prime?')
    ;['2', '4', '9', '7'].forEach((t, i) => type(`Option ${'ABCD'[i]}`, t))
    // Opened straight as MSQ, Create Q starts with only A ticked: before the safeguard this launched
    // as an MSQ with a single correct answer.
    fireEvent.click(screen.getByRole('button', { name: /Launch Question/ }))
    expect(onLaunch).not.toHaveBeenCalled()
    expect(mockShowAlert).toHaveBeenCalledWith(expect.stringMatching(/at least two correct answers/), expect.objectContaining({ title: 'Check the answer' }))
    // tick B as well -> two correct, two wrong -> launches
    fireEvent.click(screen.getByRole('button', { name: 'B' }))
    fireEvent.click(screen.getByRole('button', { name: /Launch Question/ }))
    expect(onLaunch).toHaveBeenCalledTimes(1)
    expect(onLaunch.mock.calls[0][0].options.filter((o) => o.isCorrect)).toHaveLength(2)
  })

  it('refuses an MCQ whose only correct option was left empty (it would be dropped)', () => {
    const onLaunch = renderOverlay('MCQ')
    type('Enter your question here...', 'Capital of France?')
    type('Option B', 'Paris') // A (the ticked one) stays empty
    type('Option C', 'Lyon')
    fireEvent.click(screen.getByRole('button', { name: /Launch Question/ }))
    expect(onLaunch).not.toHaveBeenCalled()
    expect(mockShowAlert).toHaveBeenCalledWith('This question has no correct answer marked. Please pick the correct answer before launching.', expect.objectContaining({ tone: 'warning' }))
  })

  it('launches a correctly marked MCQ', () => {
    const onLaunch = renderOverlay('MCQ')
    type('Enter your question here...', 'Capital of France?')
    type('Option A', 'Paris')
    type('Option B', 'Lyon')
    fireEvent.click(screen.getByRole('button', { name: /Launch Question/ }))
    expect(mockShowAlert).not.toHaveBeenCalled()
    expect(onLaunch).toHaveBeenCalledTimes(1)
  })
})
