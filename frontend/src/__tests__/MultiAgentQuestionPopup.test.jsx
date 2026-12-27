import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import MultiAgentQuestionPopup, { AUTO_LAUNCH_DELAY_S } from '../components/MultiAgentQuestionPopup'

const q = (text) => ({
  id: text,
  type: 'MCQ',
  question: text,
  options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }, { text: 'C', isCorrect: false }, { text: 'D', isCorrect: false }],
  explanation: ''
})

const agentResults = {
  agent_1: { agentId: 'agent_1', label: 'Basic', color: '#f59e0b', icon: '⚡', efficiencyLevel: 60, questions: [q('Basic question?')], error: null },
  agent_3: { agentId: 'agent_3', label: 'Advanced', color: '#10b981', icon: '🧠', efficiencyLevel: 90, questions: [q('Advanced question?')], error: null }
}

const renderPopup = (evaluatorResults, extra = {}) => render(
  <MultiAgentQuestionPopup agentResults={agentResults} evaluatorResults={evaluatorResults} onApprove={jest.fn()} onClose={jest.fn()} onRegenerate={jest.fn()} {...extra} />
)

describe('MultiAgentQuestionPopup evaluator states', () => {
  it('shows a Basic recommendation and selects it via "Use This"', () => {
    renderPopup([{
      questionIndex: 0, status: 'recommended', recommendedAgentId: 'agent_1', score: 88, reasoning: 'Clearest and correct.',
      agentLabel: 'Basic', agentColor: '#f59e0b', agentIcon: '⚡',
      candidates: [
        { agentId: 'agent_1', verdict: 'recommended', score: 88, flags: [] },
        { agentId: 'agent_3', verdict: 'rejected', score: 30, flags: ['invalid_answer'] }
      ]
    }])
    expect(screen.getByText('AI Evaluator Recommends')).toBeTruthy()
    expect(screen.getByText('Score 88/100')).toBeTruthy()
    expect(screen.getByText(/Answer key looks wrong/)).toBeTruthy()
    fireEvent.click(screen.getByText('Use This'))
    expect(screen.getByText(/question selected/)).toBeTruthy()
  })

  it('shows which AI wrote each question and which one evaluated them', () => {
    const source = (name, model, smaller = false) => ({ name, icon: '', model, smaller })
    const results = {
      agent_1: { ...agentResults.agent_1, questions: [{ ...q('Basic question?'), generatedBy: source('Gemini', 'gemini-3.5-flash-lite', true) }] },
      agent_3: { ...agentResults.agent_3, questions: [{ ...q('Advanced question?'), generatedBy: source('Groq', 'openai/gpt-oss-120b') }] }
    }
    const { container } = renderPopup([{
      questionIndex: 0, status: 'recommended', recommendedAgentId: 'agent_3', score: 90, reasoning: 'Deeper.', agentLabel: 'Advanced',
      evaluatedBy: source('Groq', 'openai/gpt-oss-120b'), candidates: []
    }], { agentResults: results })
    expect(container.textContent).toMatch(/By\s+Gemini · gemini-3.5-flash-lite \(smaller model\)/)
    expect(container.textContent).toMatch(/By\s+Groq · gpt-oss-120b/)
    expect(container.textContent).toMatch(/Evaluated by\s+Groq · gpt-oss-120b/)
  })

  it('says when a question was left out because it did not pass the check', () => {
    const results = { ...agentResults, agent_3: { ...agentResults.agent_3, questions: [null], withheld: { 0: 'it repeats an idea that was already asked' } } }
    const { container } = renderPopup([], { agentResults: results })
    expect(container.textContent).toContain('did not pass the AI check, so it was left out: it repeats an idea')
    expect(container.textContent).not.toContain('Not recommended')
  })

  it('says why an AI did not do its share', () => {
    const { container } = renderPopup([], { providerNotes: [{ provider: 'openrouter', name: 'OpenRouter', job: 'Evaluation', reason: 'no answer after 5s' }] })
    expect(container.textContent).toContain('OpenRouter (Evaluation): no answer after 5s')
  })

  it('shows no recommendation (and no star) when no candidate is good enough', () => {
    renderPopup([{
      questionIndex: 0, status: 'no_good_candidate', recommendedAgentId: null, score: null,
      reasoning: 'No candidate met the quality bar.', candidates: []
    }])
    expect(screen.getByText('No Strong Candidate')).toBeTruthy()
    expect(screen.queryByText('Use This')).toBeNull()
    expect(screen.queryByText('⭐ RECOMMENDED')).toBeNull()
  })

  it('shows an unavailable notice when the evaluator failed', () => {
    renderPopup([{ questionIndex: 0, status: 'unavailable', recommendedAgentId: null, reasoning: 'Could not assess.', candidates: [] }])
    expect(screen.getByText('AI Evaluator Unavailable')).toBeTruthy()
    expect(screen.queryByText('Use This')).toBeNull()
  })

  it('still supports the older result format without a status', () => {
    renderPopup([{ questionIndex: 0, recommendedAgentId: 'agent_3', reasoning: 'Best.', agentLabel: 'Advanced', agentColor: '#10b981', agentIcon: '🧠' }])
    expect(screen.getByText('AI Evaluator Recommends')).toBeTruthy()
  })

  it('shows a notice when long input was truncated', () => {
    renderPopup([], { transcriptInfo: { wordCount: 9000, truncated: true, usedWords: 7500 } })
    expect(screen.getByText(/most recent 7,500 words/)).toBeTruthy()
  })
})

describe('MultiAgentQuestionPopup auto-launch', () => {
  const twoSlotResults = {
    agent_1: { agentId: 'agent_1', label: 'Basic', color: '#f59e0b', icon: '⚡', efficiencyLevel: 60, questions: [q('Basic Q1?'), q('Basic Q2?')], error: null },
    agent_3: { agentId: 'agent_3', label: 'Advanced', color: '#10b981', icon: '🧠', efficiencyLevel: 90, questions: [q('Advanced Q1?'), q('Advanced Q2?')], error: null }
  }
  const rec = (questionIndex, agentId, status = 'recommended') => ({
    questionIndex, status, recommendedAgentId: status === 'unavailable' ? null : agentId, score: 80, reasoning: 'Best.',
    agentLabel: agentId, agentColor: '#000', agentIcon: '*', candidates: []
  })
  const tick = (seconds) => { for (let i = 0; i < seconds; i++) act(() => { jest.advanceTimersByTime(1000) }) }
  const renderAuto = (evaluatorResults, extra = {}) => {
    const onApprove = jest.fn()
    render(
      <MultiAgentQuestionPopup agentResults={twoSlotResults} evaluatorResults={evaluatorResults} launchMode="auto"
        roomSettings={{ timeToAnswer: 5, points: 100 }} onApprove={onApprove} onClose={jest.fn()} onRegenerate={jest.fn()} {...extra} />
    )
    return onApprove
  }

  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('launches Agent 4\'s recommended question after the countdown', () => {
    const onApprove = renderAuto([rec(0, 'agent_3'), rec(1, 'agent_1')])
    expect(screen.getByText(/Launching/)).toBeTruthy()
    tick(AUTO_LAUNCH_DELAY_S - 1)
    expect(onApprove).not.toHaveBeenCalled()
    tick(1)
    expect(onApprove).toHaveBeenCalledTimes(1)
    expect(onApprove.mock.calls[0][0].question).toBe('Advanced Q1?')
    expect(onApprove.mock.calls[0][1].agentId).toBe('agent_3')
  })

  it('moves to the next question when the answer time ends and launches its recommendation', () => {
    const onApprove = renderAuto([rec(0, 'agent_3'), rec(1, 'agent_1')])
    tick(AUTO_LAUNCH_DELAY_S)        // slot 1 launches
    tick(5)                          // its 5s answer time ends → advance
    tick(AUTO_LAUNCH_DELAY_S)        // slot 2 launches
    expect(onApprove).toHaveBeenCalledTimes(2)
    expect(onApprove.mock.calls[1][0].question).toBe('Basic Q2?')
  })

  it.each(['needs_review', 'no_good_candidate', 'unavailable'])('waits for the teacher when Agent 4 says %s', (status) => {
    const onApprove = renderAuto([rec(0, 'agent_3', status)])
    tick(AUTO_LAUNCH_DELAY_S + 2)
    expect(onApprove).not.toHaveBeenCalled()
    expect(screen.getByText(/Auto-launch is waiting/)).toBeTruthy()
  })

  it('Cancel stops the auto-launch for that question', () => {
    const onApprove = renderAuto([rec(0, 'agent_3')])
    fireEvent.click(screen.getByText('Cancel'))
    tick(AUTO_LAUNCH_DELAY_S + 2)
    expect(onApprove).not.toHaveBeenCalled()
    expect(screen.getByText(/you took over this question/)).toBeTruthy()
  })

  it('selecting a different card takes over the slot', () => {
    const onApprove = renderAuto([rec(0, 'agent_3')])
    fireEvent.click(screen.getAllByText('Select')[0]) // Basic's card
    tick(AUTO_LAUNCH_DELAY_S + 2)
    expect(onApprove).not.toHaveBeenCalled()
  })

  it('closes by itself when every question is launched and the last answer time ends', () => {
    const onClose = jest.fn()
    renderAuto([rec(0, 'agent_3'), rec(1, 'agent_1')], { onClose })
    tick(AUTO_LAUNCH_DELAY_S + 5)    // slot 1 launches and ends
    expect(onClose).not.toHaveBeenCalled()
    tick(AUTO_LAUNCH_DELAY_S + 4)    // slot 2 launches, 1s of answer time left
    expect(onClose).not.toHaveBeenCalled()
    tick(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes by itself in manual mode after the last launched question ends', () => {
    const onClose = jest.fn()
    render(
      <MultiAgentQuestionPopup agentResults={agentResults} evaluatorResults={[]} roomSettings={{ timeToAnswer: 5, points: 100 }}
        onApprove={jest.fn()} onClose={onClose} onRegenerate={jest.fn()} />
    )
    fireEvent.click(screen.getAllByText('Select')[0])
    fireEvent.click(screen.getByText(/Launch to Students/))
    tick(4)
    expect(onClose).not.toHaveBeenCalled()
    tick(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('stays open while some questions are not launched', () => {
    const onClose = jest.fn()
    renderAuto([rec(0, 'agent_3'), rec(1, 'agent_1', 'needs_review')], { onClose })
    tick(AUTO_LAUNCH_DELAY_S + 5 + 10) // slot 1 done; slot 2 waits for the teacher
    expect(onClose).not.toHaveBeenCalled()
  })

  describe('launch queue', () => {
    const threeSlots = {
      agent_1: { agentId: 'agent_1', label: 'Basic', color: '#f59e0b', icon: '⚡', efficiencyLevel: 60, questions: [q('Basic Q1?'), q('Basic Q2?'), q('Basic Q3?')], error: null },
      agent_3: { agentId: 'agent_3', label: 'Advanced', color: '#10b981', icon: '🧠', efficiencyLevel: 90, questions: [q('Advanced Q1?'), q('Advanced Q2?'), q('Advanced Q3?')], error: null }
    }
    const renderThree = (evaluatorResults, extra = {}) => {
      const onApprove = jest.fn()
      render(
        <MultiAgentQuestionPopup agentResults={threeSlots} evaluatorResults={evaluatorResults} launchMode="auto"
          roomSettings={{ timeToAnswer: 5, points: 100 }} onApprove={onApprove} onClose={jest.fn()} onRegenerate={jest.fn()} {...extra} />
      )
      return onApprove
    }
    const launched = (onApprove) => onApprove.mock.calls.map(c => c[0].question)
    const goTo = (n) => fireEvent.click(screen.getByRole('button', { name: String(n) }))

    it('viewing another question never cuts off the live one', () => {
      const onApprove = renderThree([rec(0, 'agent_3'), rec(1, 'agent_1'), rec(2, 'agent_3')])
      tick(AUTO_LAUNCH_DELAY_S)                 // Q1 live for 5s
      tick(2)
      goTo(3)                                   // look at Q3 while Q1 is live
      tick(2)
      expect(launched(onApprove)).toEqual(['Advanced Q1?'])
      tick(1 + AUTO_LAUNCH_DELAY_S - 1)         // Q1 ends, countdown for Q2 almost done
      expect(launched(onApprove)).toEqual(['Advanced Q1?'])
      tick(1)
      expect(launched(onApprove)).toEqual(['Advanced Q1?', 'Basic Q2?']) // Q2 next, not the viewed Q3
    })

    it('launches every recommended question while one waits for the teacher, then the teacher\'s pick', () => {
      const onApprove = renderThree([rec(0, 'agent_3'), rec(1, 'agent_1', 'needs_review'), rec(2, 'agent_1')])
      goTo(2)                                   // the question that needs the teacher
      expect(screen.getByText(/Auto-launch is waiting/)).toBeTruthy()
      fireEvent.click(screen.getAllByText('Select')[1]) // Advanced's card
      fireEvent.click(screen.getByText(/Queue — launch after the others/))
      expect(screen.getAllByText(/queued/i).length).toBeGreaterThan(0)
      tick(AUTO_LAUNCH_DELAY_S + 5)             // Q1
      tick(AUTO_LAUNCH_DELAY_S + 5)             // Q3 (recommended) goes before the teacher's pick
      tick(AUTO_LAUNCH_DELAY_S)                 // then the teacher's Q2, 5s after Q3 ends
      expect(launched(onApprove)).toEqual(['Advanced Q1?', 'Basic Q3?', 'Advanced Q2?'])
    })

    it('auto-launches a decent best-usable pick Agent 4 marks autoLaunchable', () => {
      const onApprove = renderThree([{ ...rec(0, 'agent_1', 'needs_review'), fallback: true, autoLaunchable: true }])
      tick(AUTO_LAUNCH_DELAY_S)
      expect(launched(onApprove)).toEqual(['Basic Q1?'])
    })

    it('a pick that is not autoLaunchable still waits for the teacher', () => {
      const onApprove = renderThree([{ ...rec(0, 'agent_3'), autoLaunchable: false }])
      tick(AUTO_LAUNCH_DELAY_S + 2)
      expect(onApprove).not.toHaveBeenCalled()
    })

    it('a queued pick can be removed from the queue', () => {
      const onApprove = renderThree([rec(0, 'agent_3'), rec(1, 'agent_1', 'needs_review')])
      goTo(2)
      fireEvent.click(screen.getAllByText('Select')[0])
      fireEvent.click(screen.getByText(/Queue — launch after the others/))
      fireEvent.click(screen.getByText('Remove from queue'))
      tick(AUTO_LAUNCH_DELAY_S + 5 + AUTO_LAUNCH_DELAY_S + 2)
      expect(launched(onApprove)).toEqual(['Advanced Q1?'])
    })

    it('manual mode: launching while a question is live queues it instead of cutting it off', () => {
      const onApprove = renderThree([], { launchMode: 'manual' })
      fireEvent.click(screen.getAllByText('Select')[0])
      fireEvent.click(screen.getByText(/Launch to Students/)) // nothing live: goes now
      expect(launched(onApprove)).toEqual(['Basic Q1?'])
      goTo(2)
      fireEvent.click(screen.getAllByText('Select')[1])
      fireEvent.click(screen.getByText(/Queue — launch after the others/))
      tick(4)
      expect(launched(onApprove)).toEqual(['Basic Q1?'])
      tick(1 + AUTO_LAUNCH_DELAY_S)              // Q1 ends, 5s gap, Q2 goes
      expect(launched(onApprove)).toEqual(['Basic Q1?', 'Advanced Q2?'])
    })
  })

  it('never auto-launches in manual mode', () => {
    const onApprove = renderAuto([rec(0, 'agent_3')], { launchMode: 'manual' })
    tick(AUTO_LAUNCH_DELAY_S + 2)
    expect(onApprove).not.toHaveBeenCalled()
    expect(screen.queryByTestId('auto-launch-bar')).toBeNull()
  })
})
