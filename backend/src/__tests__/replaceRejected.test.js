// A single rejected question is written again by its own agent and used only if Agent 4 approves it.
import { jest } from '@jest/globals'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'

const transcript = 'TCP uses a three-way handshake. UDP has no handshake and no retransmission. Congestion control cuts the window after loss. Flow control protects the receiver buffer.'
const perfect = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Congestion control cuts the window after loss', duplicateOf: null, actualLevel: 'intermediate', recallOnly: false, closeDistractor: true, obviousClue: false, repeatsEarlier: false, note: 'ok' }
const TOPIC = { 1: 'handshake latency', 2: 'receiver buffer limits', 3: 'datagram retransmission' }

// verdictFor(questionText) → changes to a perfect evaluation. Agent 3 is the one that gets rejected.
function setup(verdictFor, { delay = 0 } = {}) {
  const calls = { agent: [], judge: 0 }
  const callModel = async ({ userPrompt, systemInstruction }) => {
    if (delay) await new Promise(r => setTimeout(r, delay))
    if (systemInstruction === agentEvaluator.systemInstruction) {
      calls.judge++
      const found = [...userPrompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)]
      return JSON.stringify({ evaluations: found.map(m => ({ id: m[1], ...perfect, ...verdictFor(m[2]) })) })
    }
    const n = /DIFFICULTY TIER: LEVEL (\d)/.exec(userPrompt)[1]
    const round = calls.agent.filter(c => c.n === n).length + 1
    calls.agent.push({ n, userPrompt })
    return JSON.stringify({ questions: [{ type: 'MCQ', question: `Try${round} agent${n}: what follows from ${round > 1 ? 'window cuts' : TOPIC[n]}?`, explanation: 'x', options: ['Cuts the window', 'Doubles the rate', 'Resets the link', 'Ignores loss'].map((text, k) => ({ text, isCorrect: k === 0 })) }] })
  }
  const run = (cfg = {}, budgets, custom = callModel) => generateMultiAgentQuestions(transcript, { numQuestions: 1, questionTypeMix: { MCQ: 100 }, ...cfg }, { callModel: custom, budgets })
  return { calls, run, model: callModel }
}
const of = (res, id) => res.evaluatorResults[0].candidates.find(c => c.agentId === id)
beforeEach(() => { for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {}) })
afterEach(() => jest.restoreAllMocks())

it('replaces only the rejected question, telling its agent why', async () => {
  const { calls, run } = setup(q => (/Try1 agent3/.test(q) ? { repeatsEarlier: true } : {}))
  const res = await run({ previousQuestions: ['What does UDP leave out?'] })
  expect(calls.agent).toHaveLength(4)
  expect(calls.agent[3].n).toBe('3')
  expect(calls.agent[3].userPrompt).toMatch(/TURNED DOWN[^]*Try1 agent3[^]*repeats an idea/)
  expect(calls.agent[0].userPrompt).not.toMatch(/TURNED DOWN/)
  expect(calls.judge).toBe(2)
  expect(res.replaced).toBe(1)
  expect(res.agentResults.agent_3.questions[0].question).toMatch(/^Try2 agent3/)
  expect(of(res, 'agent_3')).toMatchObject({ verdict: 'acceptable', questionId: res.agentResults.agent_3.questions[0].id })
  expect(res.agentResults.agent_1.questions[0].question).toMatch(/^Try1/)
  expect(res.evaluatorResults[0].candidates.filter(c => c.verdict === 'recommended')).toHaveLength(1)
})

it('tries twice at most, and leaves the question out if the new ones fail too', async () => {
  const { calls, run } = setup(q => (/agent3/.test(q) ? { answerValid: false } : {}))
  const res = await run()
  expect(calls.agent.filter(c => c.n === '3')).toHaveLength(3)
  expect(calls.agent[4].userPrompt).toMatch(/TURNED DOWN[^]*Try1 agent3[^]*Try2 agent3/) // knows both failures
  expect(res.agentResults.agent_3).toMatchObject({ questions: [null], withheld: { 0: 'ok' } })
  expect(of(res, 'agent_3')).toBeUndefined()
  expect(res.replaced).toBe(0)
})

it('recommends the replacement when it is clearly better than the current pick', async () => {
  const { run } = setup(q => (/Try1 agent3/.test(q) ? { answerValid: false } : /Try1/.test(q) ? { educationalValue: 3, clarity: 3, relevance: 4 } : {}))
  const res = await run()
  const slot = res.evaluatorResults[0]
  expect(slot).toMatchObject({ recommendedAgentId: 'agent_3', status: 'recommended', score: 100, recommendedQuestionId: res.agentResults.agent_3.questions[0].id })
  expect(slot.candidates.filter(c => c.verdict === 'recommended').map(c => c.agentId)).toEqual(['agent_3'])
})

it('makes no extra request when nothing is rejected, or when there is no time left', async () => {
  const fine = setup(() => ({}))
  await fine.run()
  expect(fine.calls.agent).toHaveLength(3)
  const slow = setup(q => (/agent3/.test(q) ? { answerValid: false } : {}), { delay: 200 })
  const res = await slow.run({}, { generation: 800, total: 1000, evaluatorMin: 500 })
  expect(slow.calls.agent).toHaveLength(3)
  expect(res.agentResults.agent_3.questions).toEqual([null])
})

it('asks Agent 4 once more when its answer cannot be read', async () => {
  const { run, calls, model } = setup(() => ({}))
  let broken = 0
  const res = await run({}, undefined, async (args) => (args.systemInstruction === agentEvaluator.systemInstruction && broken++ === 0 ? '{"evaluations": [{' : model(args)))
  expect(broken).toBe(2)
  expect(calls.judge).toBe(1)
  expect(res.evaluatorError).toBeNull()
  expect(res.evaluatorResults[0].status).toBe('recommended')
})

it('keeps every question, with its real verdict, when none in the slot passes', async () => {
  const { run } = setup(() => ({ answerValid: false }))
  const res = await run()
  expect(res.evaluatorResults[0].status).toBe('no_good_candidate')
  expect(res.evaluatorResults[0].candidates.map(c => c.verdict)).toEqual(['rejected', 'rejected', 'rejected'])
  expect(Object.values(res.agentResults).every(r => r.questions[0])).toBe(true)
})

describe('an agent that writes the same question for two slots', () => {
  const OTHER = { 1: ['handshake latency', 'three connection steps'], 2: ['receiver buffer limits', 'overflow protection'] }
  const COPY = 'When did congestion control start cutting the window?'
  const start = (rewrite) => {
    const prompts = []
    const callModel = async ({ userPrompt, systemInstruction }) => {
      if (systemInstruction === agentEvaluator.systemInstruction) {
        const found = [...userPrompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)]
        return JSON.stringify({ evaluations: found.map(m => ({ id: m[1], ...perfect, ...(m[2] === COPY ? { educationalValue: 3, clarity: 4 } : {}) })) })
      }
      const n = /DIFFICULTY TIER: LEVEL (\d)/.exec(userPrompt)[1]
      const again = /TURNED DOWN/.test(userPrompt)
      if (again) prompts.push(userPrompt)
      const texts = again ? [rewrite] : n === '3' ? [COPY, COPY] : OTHER[n].map(x => `What does the session say about ${x}?`)
      return JSON.stringify({ questions: texts.map(question => ({ type: 'MCQ', question, explanation: 'x', options: ['Cuts the window', 'Doubles the rate', 'Resets the link', 'Ignores loss'].map((text, k) => ({ text, isCorrect: k === 0 })) })) })
    }
    return { prompts, run: () => generateMultiAgentQuestions(transcript, { numQuestions: 2, questionTypeMix: { MCQ: 100 } }, { callModel }) }
  }

  it('gets the copy replaced', async () => {
    const { run, prompts } = start('Which protocol skips retransmission entirely?')
    const res = await run()
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatch(/ALREADY ASKED[^]*When did congestion[^]*TURNED DOWN[^]*same as another question in this set/)
    expect(res.agentResults.agent_3.questions.map(q => q.question)).toEqual([COPY, 'Which protocol skips retransmission entirely?'])
  })

  it('leaves the copy out if the rewrite is the same again', async () => {
    const { run } = start(COPY)
    const res = await run()
    expect(res.agentResults.agent_3.questions.map(q => q?.question)).toEqual([COPY, undefined])
    expect(res.agentResults.agent_3.withheld[1]).toMatch(/same as another question/)
  })
})
