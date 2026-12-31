// With MiniMax, spare questions are written and judged next to the normal run, and take the place of
// rejected or missing ones. No network.
import { jest } from '@jest/globals'
import { config } from '../config.js'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'

const minimaxApiKey = config.minimaxApiKey
beforeEach(() => {
  config.minimaxApiKey = 'sk_live_TESTKEY'
  for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {})
})
afterEach(() => { config.minimaxApiKey = minimaxApiKey; jest.restoreAllMocks() })

const FIRST = { 1: 'What does the handshake cost in latency?', 2: 'Why are receiver buffers limited?', 3: 'When are datagrams retransmitted?' }
const SPARE = { 1: 'Which ports identify an application?', 2: 'How do checksums reveal corruption?', 3: 'What makes congestion windows shrink?' }

// reject(questionText) → true when Agent 4 turns it down; fails(level, isSpare) → true when the agent breaks.
const run = async (reject, { fails = () => false, budgets } = {}) => {
  const written = {}
  const callModel = async ({ userPrompt, systemInstruction }) => {
    if (systemInstruction === agentEvaluator.systemInstruction) {
      const found = [...userPrompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)]
      return JSON.stringify({ evaluations: found.map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: !reject(m[2]), grounded: true, evidence: '', duplicateOf: null, note: 'ok' })) })
    }
    const n = /DIFFICULTY TIER: LEVEL (\d)/.exec(userPrompt)[1]
    const isSpare = !!written[n]
    written[n] = true
    if (fails(n, isSpare)) throw new Error('broken')
    return JSON.stringify({ questions: [{ type: 'MCQ', question: (isSpare ? SPARE : FIRST)[n], explanation: 'x', options: ['Cuts the window', 'Doubles the rate', 'Resets the link', 'Ignores loss'].map((text, k) => ({ text, isCorrect: k === 0 })) }] })
  }
  return generateMultiAgentQuestions('TCP uses a handshake and flow control.', { numQuestions: 1, questionTypeMix: { MCQ: 100 }, provider: 'minimax' }, { callModel, budgets })
}
const shown = (res) => Object.values(res.agentResults).map(a => a.questions[0]?.question)

it('uses a spare for a rejected question and keeps the good ones', async () => {
  const res = await run(q => q === FIRST[3])
  expect(shown(res)).toEqual([FIRST[1], FIRST[2], SPARE[3]])
  expect(res.sparesUsed).toBe(1)
  expect(res.evaluatorResults[0].candidates.filter(c => c.verdict === 'recommended')).toHaveLength(1)
  expect(res.evaluatorResults[0].candidates.some(c => c.verdict === 'rejected')).toBe(false)
})

it('fills the card of an agent that failed', async () => {
  const res = await run(() => false, { fails: (n, isSpare) => n === '2' && !isSpare })
  expect(shown(res)).toEqual([FIRST[1], SPARE[2], FIRST[3]])
  expect(res.agentResults.agent_2.error).toBeNull()
  expect(res.errors).toEqual([])
})

it('recommends a spare when every first question was rejected', async () => {
  const res = await run(q => Object.values(FIRST).includes(q))
  const slot = res.evaluatorResults[0]
  expect(slot.status).toBe('recommended')
  expect(slot.candidates.map(c => c.verdict).sort()).toEqual(['acceptable', 'acceptable', 'recommended'])
  expect(slot.recommendedQuestionId).toBe(res.agentResults[slot.recommendedAgentId].questions[0].id)
})

it('never uses a spare that Agent 4 rejects', async () => {
  const res = await run(q => [FIRST[3], SPARE[3]].includes(q), { budgets: { generation: 2000, total: 2500, evaluatorMin: 500 } })
  expect(res.sparesUsed).toBe(0)
  expect(shown(res)).toEqual([FIRST[1], FIRST[2], undefined])
})
