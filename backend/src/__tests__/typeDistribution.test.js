// Question-type distribution: 100% of any one type (MCQ, MSQ or True/False) and mixed settings must
// produce approved questions of exactly the requested types — True/False must not be held under
// the approval bar for being a single statement. No network; the models are stubs.
import { generateMultiAgentQuestions, resolveQuestionTypes } from '../services/multiAgentService.js'
import { evaluateCandidates, buildCandidates, scoreCandidate } from '../services/questionEvaluator.js'
import agentEvaluator from '../agents/agent_evaluator.js'
import agentAdvanced from '../agents/agent90.js'
import { buildQuestionPrompt, parseQuestions, normalizeType, fitToTypes } from '../services/questionService.js'

const transcript = 'TCP uses a three-way handshake before sending data. UDP has no handshake and no retransmission. ' +
  'Congestion control cuts the window after packet loss. Flow control protects the receiver buffer. ' +
  'Routers forward packets using the destination address. DNS turns names into addresses.'

const TOPICS = ['handshake setup', 'datagram delivery', 'congestion window', 'receiver buffer', 'packet forwarding', 'name lookup']
const perfect = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Congestion control cuts the window after packet loss', duplicateOf: null, actualLevel: 'intermediate', recallOnly: false, closeDistractor: true, obviousClue: false, repeatsEarlier: false, note: 'ok' }
// How a real evaluator tended to judge a fine True/False statement: "only recall", middling value.
// Before the fix this scored 58 (63 − 5 recall penalty), under the 60 approval bar.
const typicalTF = { ...perfect, relevance: 4, correctness: 4, answerValidity: 4, clarity: 4, educationalValue: 2, difficultyFit: 2, recallOnly: true, closeDistractor: false }

const makeQuestion = (type, tag, slot) => {
  const question = `Slot ${slot} ${tag}: what is true about ${TOPICS[slot % TOPICS.length]} in run ${tag}?`
  if (type === 'TF') return { type: 'TF', question, explanation: 'x', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
  if (type === 'MSQ') return { type: 'MSQ', question, explanation: 'x', options: ['Alpha', 'Beta', 'Gamma', 'Delta'].map((t, k) => ({ text: `${t} ${tag} ${slot}`, isCorrect: k < 2 })) }
  return { type: 'MCQ', question, explanation: 'x', options: ['Alpha', 'Beta', 'Gamma', 'Delta'].map((t, k) => ({ text: `${t} ${tag} ${slot}`, isCorrect: k === 0 })) }
}

// Generators answer each numbered slot with the type the prompt asks for; Agent 4 scores TF the
// "typical" way and other types perfectly.
const stubModel = () => {
  const state = { evalCalls: 0, agentCalls: 0 }
  const callModel = async ({ userPrompt, systemInstruction }) => {
    if (systemInstruction === agentEvaluator.systemInstruction) {
      state.evalCalls++
      const ids = [...userPrompt.matchAll(/\[(C\d+)\] type=(\w+)/g)]
      return JSON.stringify({ evaluations: ids.map(m => ({ id: m[1], ...(m[2] === 'TF' ? typicalTF : perfect) })) })
    }
    state.agentCalls++
    const tag = `a${/Agent (\d)/.exec(systemInstruction)?.[1] || state.agentCalls}r${state.agentCalls}`
    const slots = [...userPrompt.matchAll(/^(\d+)\. (MCQ|T\/F|MSQ):/gm)]
    return JSON.stringify({ questions: slots.map(m => makeQuestion(m[2] === 'T/F' ? 'TF' : m[2], tag, Number(m[1]) - 1)) })
  }
  return { callModel, state }
}

describe('only the requested question types are ever returned', () => {
  // The Advanced agent answers True/False requests with an MCQ (always, or only the first time).
  const run = async ({ always, n = 1, mix = { MCQ: 0, TF: 100, MSQ: 0 } }) => {
    const { callModel } = stubModel()
    let advancedCalls = 0
    const prompts = []
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: n, questionTypeMix: mix, provider: 'google' }, {
      callModel: async (opts) => {
        const text = await callModel(opts)
        if (opts.systemInstruction !== agentAdvanced.systemInstruction) return text
        prompts.push(opts.userPrompt)
        if (!always && advancedCalls++ > 0) return text
        return JSON.stringify({ questions: Array.from({ length: n }, (_, i) => makeQuestion('MCQ', 'wrong' + prompts.length, i)) })
      }
    })
    return { res, prompts }
  }
  const shownTypes = (res) => Object.values(res.agentResults).flatMap(r => r.questions.filter(Boolean).map(q => q.type))

  it('asks the agent again and shows the True/False question', async () => {
    const { res, prompts } = await run({ always: false })
    expect(shownTypes(res)).toEqual(['TF', 'TF', 'TF'])
    expect(prompts[1]).toContain('type should be TF')
  })

  it.each([1, 3])('never shows the MCQ when the agent keeps writing one (%i question(s))', async (n) => {
    const { res } = await run({ always: true, n })
    expect(shownTypes(res)).toEqual(Array(2 * n).fill('TF'))
    expect(res.agentResults.agent_3.questions).toEqual([])
    expect(res.agentResults.agent_3.error).toMatch(/MCQ .* instead of TF/)
    expect(res.evaluatorResults).toHaveLength(n)
    expect(res.evaluatorResults.every(r => ['agent_1', 'agent_2'].includes(r.recommendedAgentId))).toBe(true)
  })

  it('keeps the right questions of a mixed set and leaves the wrong slot empty', async () => {
    const { res } = await run({ always: true, n: 2, mix: { MCQ: 50, TF: 50, MSQ: 0 } })
    const adv = res.agentResults.agent_3.questions
    expect(adv.filter(Boolean).map(q => q.type)).toEqual(['MCQ'])
    const slot = adv.findIndex(Boolean)
    expect(res.agentResults.agent_1.questions[slot].type).toBe('MCQ') // same slot as the other agents
    expect(res.evaluatorResults.map(r => r.questionIndex)).toEqual([0, 1])
  })

  it('shows the model only the formats that were requested', () => {
    const prompt = buildQuestionPrompt(transcript, ['TF'], 'medium', 'advanced')
    expect(prompt).toContain('"type": "TF"')
    expect(prompt).not.toContain('"type": "MCQ"')
    expect(prompt).not.toContain('"type": "MSQ"')
  })

  it('goes by the options when the label is wrong, and understands other spellings', () => {
    const four = ['a', 'b', 'c', 'd'].map((text, i) => ({ text, isCorrect: i === 2 }))
    const [q] = parseQuestions(JSON.stringify({ questions: [{ type: 'TF', question: 'Q?', options: four }] }), ['TF'])
    expect(q.type).toBe('MCQ')
    expect(q.options[2].isCorrect).toBe(true) // the answer key is kept, not replaced by "True"
    const tf = [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }]
    for (const type of ['T/F', 'True/False', 'MCQ', undefined]) {
      expect(parseQuestions(JSON.stringify({ questions: [{ type, question: 'Q.', options: tf }] }), ['TF'])[0]).toMatchObject({ type: 'TF', options: tf })
    }
    expect(normalizeType({ type: 'multiple choice', options: four }, 'MCQ')).toBe('MCQ')
  })

  it('puts questions returned in another order into the matching slots', () => {
    expect(fitToTypes([{ type: 'MCQ' }, { type: 'TF' }], ['TF', 'MCQ'])).toEqual([{ type: 'TF' }, { type: 'MCQ' }])
    expect(fitToTypes([{ type: 'MCQ' }], ['TF', 'MCQ'])).toEqual([null, { type: 'MCQ' }])
  })
})

describe('resolveQuestionTypes', () => {
  it.each([
    [{ MCQ: 100, TF: 0, MSQ: 0 }, 'MCQ'],
    [{ MCQ: 0, TF: 100, MSQ: 0 }, 'TF'],
    [{ MCQ: 0, TF: 0, MSQ: 100 }, 'MSQ']
  ])('100%% of one type fills every slot with it (%o)', (mix, type) => {
    for (const n of [1, 2, 3, 5, 10]) expect(resolveQuestionTypes(n, mix)).toEqual(Array(n).fill(type))
  })

  it('never uses a type set to 0%', () => {
    for (let i = 0; i < 50; i++) expect(resolveQuestionTypes(5, { MCQ: 50, TF: 50, MSQ: 0 })).not.toContain('MSQ')
  })

  it('an even three-way split gives one of each for three questions', () => {
    for (let i = 0; i < 20; i++) expect([...resolveQuestionTypes(3, { MCQ: 33, TF: 33, MSQ: 34 })].sort()).toEqual(['MCQ', 'MSQ', 'TF'])
  })

  it('breaks ties at random instead of always favouring MCQ', () => {
    const seen = new Set()
    for (let i = 0; i < 200; i++) {
      const t = resolveQuestionTypes(3, { MCQ: 50, TF: 50, MSQ: 0 })
      seen.add(t.filter(x => x === 'TF').length)
    }
    expect(seen).toEqual(new Set([1, 2]))
  })

  it('handles string percentages and odd totals', () => {
    expect(resolveQuestionTypes(4, { MCQ: '25', TF: '25', MSQ: '50' }).filter(t => t === 'MSQ')).toHaveLength(2)
    expect(resolveQuestionTypes(4, { MCQ: 0, TF: 0, MSQ: 0 })).toEqual(['MCQ', 'MCQ', 'MCQ', 'MCQ'])
  })
})

describe('True/False is judged as a True/False question', () => {
  it('a typical TF statement is not marked down as "recall only"', () => {
    const tf = makeQuestion('TF', 'x', 0)
    const cand = buildCandidates({ agent_1: { questions: [tf] } }, ['TF'])[0]
    const r = scoreCandidate(cand, typicalTF, transcript)
    expect(r.flags).not.toContain('recall_only')
    expect(r.flags).not.toContain('weak_distractors')
    expect(r.score).toBe(63)
    expect(r.verdict).toBe('acceptable')
  })

  it('recall-only still costs points for MCQ', () => {
    const cand = buildCandidates({ agent_1: { questions: [makeQuestion('MCQ', 'x', 0)] } }, ['MCQ'])[0]
    expect(scoreCandidate(cand, { ...perfect, recallOnly: true }, transcript).flags).toContain('recall_only')
  })

  it('Agent 4 is told how to judge each type', () => {
    expect(agentEvaluator.systemInstruction).toMatch(/JUDGE EACH QUESTION BY WHAT ITS TYPE CAN DO/)
    expect(agentEvaluator.systemInstruction).toMatch(/Do not mark it down for having only two options/)
  })
})

describe('rule 10: a True/False statement with an invented total loses its slot', () => {
  it('rejects the made-up "combined total" statement and picks the clear one', async () => {
    const tf = (question, correct) => ({ type: 'TF', question, explanation: 'x', options: [{ text: 'True', isCorrect: correct }, { text: 'False', isCorrect: !correct }] })
    const results = {
      agent_1: { label: 'Basic', questions: [tf('Congestion control cuts the window after packet loss.', true)] },
      agent_3: { label: 'Advanced', questions: [tf('TCP and UDP together make up 8,000 protocols that cut the window after loss.', false)] }
    }
    // Agent 4 follows rule 10: the invented total is not supported (grounded: false).
    const callModel = async (prompt) => JSON.stringify({
      evaluations: [...prompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)].map(m => ({ id: m[1], ...perfect, ...(/8,000/.test(m[2]) ? { grounded: false } : {}) }))
    })
    const { results: recs } = await evaluateCandidates({ agentResults: results, questionTypes: ['TF'], transcript, callModel })
    expect(recs[0].status).toBe('recommended')
    expect(recs[0].recommendedAgentId).toBe('agent_1')
    const advanced = recs[0].candidates.find(c => c.agentId === 'agent_3')
    expect(advanced.verdict).toBe('rejected')
    expect(advanced.flags).toContain('not_grounded')
  })
})

describe('best usable candidate instead of "No strong candidate"', () => {
  const judgeAll = (scores) => async (prompt) =>
    JSON.stringify({ evaluations: [...prompt.matchAll(/\[(C\d+)\]/g)].map(m => ({ id: m[1], ...perfect, ...scores })) })
  const results = {
    agent_1: { label: 'Basic', questions: [makeQuestion('MCQ', 'b', 0)] },
    agent_3: { label: 'Advanced', questions: [makeQuestion('MCQ', 'a', 1)] }
  }

  it('offers the best below-the-bar candidate for review', async () => {
    const middling = { relevance: 3, correctness: 4, answerValidity: 4, clarity: 3, educationalValue: 2, difficultyFit: 2 } // 55
    const { results: recs } = await evaluateCandidates({ agentResults: results, questionTypes: ['MCQ'], transcript, callModel: judgeAll(middling) })
    expect(recs[0].status).toBe('needs_review')
    expect(recs[0].fallback).toBe(true)
    expect(recs[0].recommendedAgentId).toBeTruthy()
    expect(recs[0].reasoning).toMatch(/best usable one/)
  })

  it('still rejects the slot when every candidate has a wrong answer', async () => {
    const { results: recs } = await evaluateCandidates({ agentResults: results, questionTypes: ['MCQ'], transcript, callModel: judgeAll({ answerValid: false }) })
    expect(recs[0].status).toBe('no_good_candidate')
    expect(recs[0].recommendedAgentId).toBeNull()
  })
})

describe('a slot without a good question borrows a spare one (manual choice is rarely needed)', () => {
  const byText = (scores) => async (prompt) => JSON.stringify({
    evaluations: [...prompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)].map(m => ({ id: m[1], ...perfect, ...(scores(m[2]) || {}) }))
  })

  it('moves an unused approved question of the same type into the empty slot', async () => {
    const agentResults = {
      agent_1: { label: 'Basic', questions: [makeQuestion('MCQ', 'b', 0), makeQuestion('MCQ', 'b', 1)] },
      agent_2: { label: 'Intermediate', questions: [makeQuestion('MCQ', 'i', 0), makeQuestion('MCQ', 'i', 4)] }
    }
    const spareText = agentResults.agent_2.questions[1].question
    // Every slot-1 candidate has a wrong answer; slot 2 has two good ones.
    const callModel = byText(t => /^Slot 0 /.test(t) ? { answerValid: false } : /run i/.test(t) ? { clarity: 4 } : null)
    const { results } = await evaluateCandidates({ agentResults, questionTypes: ['MCQ', 'MCQ'], transcript, callModel })
    expect(results.map(r => r.status)).toEqual(['recommended', 'recommended'])
    expect(results[0].borrowed).toBe(true)
    expect(results[0].autoLaunchable).toBe(true)
    expect(results[0].recommendedAgentId).toBe('agent_2')
    expect(agentResults.agent_2.questions[0].question).toBe(spareText) // moved into slot 1
    expect(results[1].recommendedAgentId).toBe('agent_1')
  })

  it('does not borrow a question of another type', async () => {
    const agentResults = {
      agent_1: { label: 'Basic', questions: [makeQuestion('TF', 'b', 0), makeQuestion('MCQ', 'b', 1)] },
      agent_2: { label: 'Intermediate', questions: [makeQuestion('TF', 'i', 0), makeQuestion('MCQ', 'i', 4)] }
    }
    const callModel = byText(t => /^Slot 0 /.test(t) ? { answerValid: false } : null)
    const { results } = await evaluateCandidates({ agentResults, questionTypes: ['TF', 'MCQ'], transcript, callModel })
    expect(results[0].status).toBe('no_good_candidate')
    expect(results[0].autoLaunchable).toBe(false)
  })
})

describe('autoLaunchable: which picks auto-launch may send', () => {
  const results1 = () => ({ agent_1: { label: 'Basic', questions: [makeQuestion('MCQ', 'b', 0)] } })
  const run = (scores) => evaluateCandidates({
    agentResults: results1(), questionTypes: ['MCQ'], transcript,
    callModel: async (prompt) => JSON.stringify({ evaluations: [...prompt.matchAll(/\[(C\d+)\]/g)].map(m => ({ id: m[1], ...perfect, ...scores })) })
  }).then(r => r.results[0])

  it('an approved pick: yes', async () => {
    expect((await run({})).autoLaunchable).toBe(true)
  })
  it('a clean best-usable pick scoring 50–59: yes', async () => {
    const r = await run({ relevance: 3, correctness: 4, answerValidity: 4, clarity: 3, educationalValue: 2, difficultyFit: 2 }) // 55
    expect(r.status).toBe('needs_review')
    expect(r.autoLaunchable).toBe(true)
  })
  it('a best-usable pick under 50: no, the teacher decides', async () => {
    const r = await run({ relevance: 2, correctness: 4, answerValidity: 4, clarity: 2, educationalValue: 2, difficultyFit: 2 }) // 49
    expect(r.status).toBe('needs_review')
    expect(r.autoLaunchable).toBe(false)
  })
  it('a wrong answer: no', async () => {
    expect((await run({ answerValid: false })).autoLaunchable).toBe(false)
  })
})

describe('regenerating a slot that only had a below-the-bar pick', () => {
  const middling = { relevance: 3, correctness: 4, answerValidity: 4, clarity: 3, educationalValue: 2, difficultyFit: 2 }
  const run = (secondRound) => {
    let evalCalls = 0
    const { callModel: base } = stubModel()
    const callModel = async (args) => {
      if (args.systemInstruction !== agentEvaluator.systemInstruction) return base(args)
      evalCalls++
      const ids = [...args.userPrompt.matchAll(/\[(C\d+)\]/g)].map(m => m[1])
      return JSON.stringify({ evaluations: ids.map(id => ({ id, ...perfect, ...(evalCalls === 1 ? middling : secondRound) })) })
    }
    return generateMultiAgentQuestions(transcript, { numQuestions: 1, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, { callModel })
      .then(res => ({ res, evalCalls }))
  }

  it('uses the regenerated question when it is approved', async () => {
    const { res, evalCalls } = await run({})
    expect(evalCalls).toBe(2)
    expect(res.evaluatorResults[0].status).toBe('recommended')
    expect(res.evaluatorResults[0].regenerated).toBe(true)
  })

  it('keeps the original best-usable pick when the regenerated ones are worse', async () => {
    const { res, evalCalls } = await run({ answerValid: false })
    expect(evalCalls).toBe(2)
    expect(res.evaluatorResults[0].status).toBe('needs_review')
    expect(res.evaluatorResults[0].recommendedAgentId).toBeTruthy()
  })
})

describe('end to end: every type distribution gives approved questions of the right type', () => {
  it.each([
    ['100% MCQ', { MCQ: 100, TF: 0, MSQ: 0 }],
    ['100% True/False', { MCQ: 0, TF: 100, MSQ: 0 }],
    ['100% MSQ', { MCQ: 0, TF: 0, MSQ: 100 }],
    ['mixed 40/30/30', { MCQ: 40, TF: 30, MSQ: 30 }],
    ['mixed 0/50/50', { MCQ: 0, TF: 50, MSQ: 50 }]
  ])('%s', async (_, mix) => {
    const { callModel, state } = stubModel()
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: 3, questionTypeMix: mix }, { callModel })
    expect(res.evaluatorError).toBeFalsy()
    expect(res.evaluatorResults).toHaveLength(3)
    for (const slot of res.evaluatorResults) {
      expect(slot.status).toBe('recommended')
      const q = res.agentResults[slot.recommendedAgentId].questions[slot.questionIndex]
      expect(mix[q.type]).toBeGreaterThan(0) // only the requested types
    }
    const approvedTypes = res.evaluatorResults.map(s => res.agentResults[s.recommendedAgentId].questions[s.questionIndex].type)
    if (mix.TF === 100) expect(approvedTypes).toEqual(['TF', 'TF', 'TF'])
    if (mix.MCQ === 100) expect(approvedTypes).toEqual(['MCQ', 'MCQ', 'MCQ'])
    if (mix.MSQ === 100) expect(approvedTypes).toEqual(['MSQ', 'MSQ', 'MSQ'])
    expect(state.evalCalls).toBe(1) // nothing needed regenerating
  })
})
