// Agent 4's Question Approval and Selection Rules (no network; the model is a stub):
// 1 accuracy, 2 quality checks, 3 difficulty vs the teacher's setting, 4 repetition,
// 5 comparison and tie-breaks, 6 approve one or reject all (then regenerate once).
import { evaluateCandidates, buildCandidates, buildEvaluationPrompt, scoreCandidate } from '../services/questionEvaluator.js'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'

const transcript = 'TCP uses a three-way handshake. UDP has no handshake and no retransmission. Congestion control cuts the window after loss. Flow control protects the receiver buffer.'

const mcq = (question, texts = ['It cuts its congestion window', 'It doubles its rate', 'It resets the connection', 'It ignores the loss']) => ({
  type: 'MCQ', question, explanation: 'x', options: texts.map((text, i) => ({ text, isCorrect: i === 0 }))
})
const perfect = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Congestion control cuts the window after loss', duplicateOf: null, actualLevel: 'intermediate', recallOnly: false, closeDistractor: true, obviousClue: false, repeatsEarlier: false, note: 'ok' }
const agent = (label, questions) => ({ label, color: '#000', icon: '*', questions })

// Stub Agent 4: scores each candidate by the question text it sees.
const judge = (byQuestion) => async (prompt) => {
  const evaluations = []
  for (const m of prompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)) evaluations.push({ id: m[1], ...perfect, ...(byQuestion[m[2]] || {}) })
  return JSON.stringify({ evaluations })
}

describe('Agent 4 instructions carry the approval rules', () => {
  it('states the six approval rules and the new per-candidate checks', () => {
    const s = agentEvaluator.systemInstruction
    expect(s).toMatch(/APPROVAL RULES/)
    expect(s).toMatch(/Never prefer a question because it is labelled Advanced/)
    for (const f of ['actualLevel', 'recallOnly', 'closeDistractor', 'obviousClue', 'repeatsEarlier']) expect(s).toContain(f)
  })

  it('shows Agent 4 the previously approved questions and the teacher\'s difficulty', () => {
    const cands = buildCandidates({ agent_1: agent('Basic', [mcq('How does TCP react to loss?')]) }, ['MCQ'])
    const { prompt } = buildEvaluationPrompt(cands, transcript, Math.random, false, { previousQuestions: ['What is UDP?'], teacherDifficulty: 'hard' })
    expect(prompt).toContain('PREVIOUSLY APPROVED QUESTIONS')
    expect(prompt).toContain('- What is UDP?')
    expect(prompt).toMatch(/TEACHER'S DIFFICULTY SETTING: hard/)
  })
})

describe('approval rules 1–4: scoring and rejection', () => {
  const cand = (q) => buildCandidates({ agent_1: agent('Basic', [q]) }, ['MCQ'])[0]

  it('rejects unsupported questions (rule 1)', () => {
    expect(scoreCandidate(cand(mcq('How does TCP react to loss?')), { ...perfect, grounded: false }, transcript).verdict).toBe('rejected')
  })

  it('costs points for recall-only, weak distractors and an obvious clue (rule 2)', () => {
    const base = scoreCandidate(cand(mcq('How does TCP react to loss?')), perfect, transcript)
    const weak = scoreCandidate(cand(mcq('How does TCP react to loss?')), { ...perfect, recallOnly: true, closeDistractor: false, obviousClue: true }, transcript)
    expect(base.score).toBe(100)
    expect(weak.score).toBe(100 - 5 - 10 - 10)
    expect(weak.flags).toEqual(expect.arrayContaining(['recall_only', 'weak_distractors', 'answer_clue']))
  })

  it('costs points for a question longer than about two lines (rule 2)', () => {
    const long = mcq(Array(40).fill('word').join(' ') + '?')
    expect(scoreCandidate(cand(long), perfect, transcript).score).toBe(95)
  })

  it('rejects a candidate Agent 4 says repeats an approved concept (rule 4)', () => {
    const r = scoreCandidate(cand(mcq('How does TCP react to loss?')), { ...perfect, repeatsEarlier: true }, transcript)
    expect(r.verdict).toBe('rejected')
    expect(r.flags).toContain('repeats_earlier_question')
  })
})

describe('approval rules 3, 5 and 6: selection', () => {
  const run = (results, scores, extra = {}) =>
    evaluateCandidates({ agentResults: results, questionTypes: ['MCQ'], transcript, callModel: judge(scores), ...extra })

  it('approves exactly one question, or rejects all when none is good enough (rule 6)', async () => {
    const results = { agent_1: agent('Basic', [mcq('B?')]), agent_2: agent('Intermediate', [mcq('I?')]), agent_3: agent('Advanced', [mcq('A?')]) }
    const weak = { relevance: 2, correctness: 3, answerValidity: 3, clarity: 2, educationalValue: 2, difficultyFit: 2 } // score ~40–59
    const { results: recs } = await run(results, { 'B?': weak, 'I?': weak, 'A?': weak })
    expect(recs[0].status).toBe('no_good_candidate')
    expect(recs[0].recommendedAgentId).toBeNull()
  })

  it('among similar-quality candidates, picks the one closest to the teacher\'s difficulty — not by label (rule 3)', async () => {
    const results = { agent_1: agent('Basic', [mcq('How does TCP react to packet loss?')]), agent_3: agent('Advanced', [mcq('Why does TCP cut its window after loss?')]) }
    const scores = {
      'How does TCP react to packet loss?': { actualLevel: 'basic' },
      'Why does TCP cut its window after loss?': { actualLevel: 'advanced', clarity: 4 } // 3 points lower: same band
    }
    expect((await run(results, scores, { difficulty: 'hard' })).results[0].recommendedAgentId).toBe('agent_3')
    expect((await run(results, scores, { difficulty: 'easy' })).results[0].recommendedAgentId).toBe('agent_1')
  })

  it('among similar-quality candidates, prefers better topic coverage over a near-repeat (rule 5)', async () => {
    const results = {
      agent_1: agent('Basic', [mcq('What does TCP congestion control do after packet loss?')]),
      agent_2: agent('Intermediate', [mcq('Why does UDP skip the handshake?')])
    }
    const scores = { 'Why does UDP skip the handshake?': { clarity: 4 } } // slightly lower, same band
    const { results: recs } = await run(results, scores, { previousQuestions: ['What does TCP congestion control do after loss?'] })
    expect(recs[0].recommendedAgentId).toBe('agent_2')
  })

  it('picks the conceptually deeper question among equally good ones, not the simplest (rule 5)', async () => {
    const results = { agent_1: agent('Basic', [mcq('What does TCP do first?')]), agent_3: agent('Advanced', [mcq('Why would removing congestion control hurt all senders?')]) }
    const scores = {
      'What does TCP do first?': { educationalValue: 4, actualLevel: 'basic' },
      'Why would removing congestion control hurt all senders?': { clarity: 4, actualLevel: 'advanced' }
    }
    expect((await run(results, scores, { difficulty: 'medium' })).results[0].recommendedAgentId).toBe('agent_3')
  })

  it('never calls a question "already asked" when nothing was asked in the room yet (rule 4)', async () => {
    const results = { agent_2: agent('Intermediate', [mcq('Why does UDP skip the handshake?')]) }
    const { results: recs } = await run(results, { 'Why does UDP skip the handshake?': { repeatsEarlier: true } })
    expect(recs[0].status).toBe('recommended')
    expect(recs[0].candidates[0].flags).not.toContain('repeats_earlier_question')
    // With real earlier questions the rule still applies.
    const later = await run(results, { 'Why does UDP skip the handshake?': { repeatsEarlier: true } }, { previousQuestions: ['What is a handshake?'] })
    expect(later.results[0].candidates[0].flags).toContain('repeats_earlier_question')
  })

  it('labels a clash with another question of the same run as that, not as "already asked"', async () => {
    const text = 'Why does UDP skip the handshake?'
    const { results: recs } = await run({ agent_2: agent('Intermediate', [mcq(text)]) }, {}, { sameSetQuestions: [text] })
    expect(recs[0].candidates[0].flags).toContain('overlaps_this_set')
    expect(recs[0].candidates[0].flags).not.toContain('repeats_earlier_question')
  })

  it('still picks the clearly better question when scores are not close (rule 5)', async () => {
    const results = { agent_1: agent('Basic', [mcq('Why does UDP skip the handshake?')]), agent_3: agent('Advanced', [mcq('How does TCP react to loss?')]) }
    const { results: recs } = await run(results, { 'How does TCP react to loss?': { clarity: 2, educationalValue: 3 } })
    expect(recs[0].recommendedAgentId).toBe('agent_1')
  })
})

describe('approval rule 6: regenerate a slot once when every candidate is rejected', () => {
  // Distinct topics per round and slot, so a regenerated question is not a repeat of an approved one.
  const TOPICS = { Q0: 'handshake latency', Q1: 'receiver buffer limits', R0: 'datagram retransmission' }
  const goodQ = (tag, i) => ({ type: 'MCQ', question: `Fresh ${tag} question on ${TOPICS[tag.slice(0, 2)]}?`, explanation: 'x', options: ['Cuts the window', 'Doubles the rate', 'Resets the link', 'Ignores loss'].map((t, k) => ({ text: `${t} ${i}`, isCorrect: k === 0 })) })

  const stub = ({ rejectSecondRoundToo = false } = {}) => {
    const state = { agentCalls: 0, evalCalls: 0, prompts: [] }
    const callModel = async ({ userPrompt, systemInstruction }) => {
      if (systemInstruction === agentEvaluator.systemInstruction) {
        state.evalCalls++
        const reject = state.evalCalls === 1 || rejectSecondRoundToo
        const ids = [...userPrompt.matchAll(/\[(C\d+)\][^\n]*\nQ: ([^\n]*)/g)]
        return JSON.stringify({ evaluations: ids.map(m => ({ id: m[1], ...perfect, ...(reject && /Q0/.test(m[2]) ? { answerValid: false } : {}) })) })
      }
      state.agentCalls++
      state.prompts.push(userPrompt)
      const n = [...userPrompt.matchAll(/^\d+\. MCQ:/gm)].length
      const round = state.agentCalls > 3 ? 'R' : 'Q'
      const tag = /Agent (\d)/.exec(systemInstruction)?.[1]
      return JSON.stringify({ questions: Array.from({ length: n }, (_, i) => goodQ(`${round}${i}-a${tag}`, i)) })
    }
    return { callModel, state }
  }

  it('regenerates only the rejected slot and approves the new question', async () => {
    const { callModel, state } = stub()
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: 2, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, { callModel })
    // slot 1's candidates all contain "Q0" → rejected in round 1; slot 2 approved
    expect(res.regeneration).toEqual(expect.objectContaining({ slots: [1], recovered: 1 }))
    expect(state.agentCalls).toBe(6) // 3 agents × (first run + one regeneration)
    expect(state.prompts.slice(3).every(p => /1\. MCQ:/.test(p) && !/2\. MCQ:/.test(p))).toBe(true) // only the one slot
    const slot1 = res.evaluatorResults.find(r => r.questionIndex === 0)
    expect(slot1.status).toBe('recommended')
    expect(slot1.regenerated).toBe(true)
    expect(res.agentResults.agent_1.questions[0].question).toMatch(/^Fresh R0/)
    expect(res.agentResults.agent_1.questions[1].question).toMatch(/^Fresh Q1/) // untouched
  })

  it('rejects all again (once only) if the regenerated candidates also fail', async () => {
    const { callModel, state } = stub({ rejectSecondRoundToo: true })
    // Second-round questions are named "R0…", so make the stub reject them too by matching "R0".
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: 1, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, {
      callModel: async (args) => {
        if (args.systemInstruction === agentEvaluator.systemInstruction) {
          const ids = [...args.userPrompt.matchAll(/\[(C\d+)\]/g)].map(m => m[1])
          state.evalCalls++
          return JSON.stringify({ evaluations: ids.map(id => ({ id, ...perfect, answerValid: false })) })
        }
        return callModel(args)
      }
    })
    expect(state.evalCalls).toBe(2) // first judgement + one after regenerating, never more
    const slot = res.evaluatorResults[0]
    expect(slot.status).toBe('no_good_candidate')
    expect(slot.reasoning).toMatch(/rejected again after regenerating once/)
  })
})
