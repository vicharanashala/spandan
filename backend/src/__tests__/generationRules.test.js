// The teacher's question-generation rules: what the prompt asks for (rules 1–10), and what is
// enforced in code — answer-position balance (rule 5), no repeats of earlier questions (rule 7),
// and one regeneration when an agent's output fails the checks (rule 9). No network.
import { buildQuestionPrompt, balanceAnswerPositions } from '../services/questionService.js'
import { buildCandidates, checkStructure, scoreCandidate, buildEvaluationPrompt } from '../services/questionEvaluator.js'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'
import { TEACHER_QUESTION_RULES } from '../agents/questionRules.js'

const transcript = 'Photosynthesis converts light energy into chemical energy. Chlorophyll absorbs red and blue light. The Calvin cycle fixes carbon dioxide into sugar.'

const mcq = (question, correctIdx = 0, texts = ['Red and blue light', 'Only green light', 'Infrared heat only', 'Ultraviolet rays only']) => ({
  type: 'MCQ', question, explanation: 'x',
  options: texts.map((text, i) => ({ text, isCorrect: i === correctIdx }))
})

describe('prompt: original agent format + the teacher\'s rules', () => {
  const p = buildQuestionPrompt(transcript, ['MCQ', 'TF'], 'medium', 'advanced', { previousQuestions: ['What does chlorophyll absorb?'] })

  it('keeps each agent\'s original level instructions unchanged', () => {
    expect(buildQuestionPrompt(transcript, ['MCQ'], 'medium', 'basic')).toContain('DIFFICULTY TIER: LEVEL 1 of 3 (EASIEST).')
    expect(buildQuestionPrompt(transcript, ['MCQ'], 'medium', 'intermediate')).toContain('DIFFICULTY TIER: LEVEL 2 of 3 (MODERATE).')
    expect(p).toContain('DIFFICULTY TIER: LEVEL 3 of 3 (HARDEST).')
    expect(p).toContain('1. MCQ: A challenging question with 4 options testing precise analysis or subtle distinctions.')
    expect(buildQuestionPrompt(transcript, ['MCQ'], 'medium', 'basic')).toContain('- MUST be very short and concise (under 15 words if possible).')
  })

  it('adds all ten rules after the level instructions, taking priority where they differ', () => {
    expect(p).toContain(TEACHER_QUESTION_RULES)
    expect(p.indexOf('DIFFICULTY TIER')).toBeLessThan(p.indexOf("TEACHER'S QUESTION RULES"))
    expect(p).toMatch(/where they differ, these rules take priority/)
    for (let n = 1; n <= 10; n++) expect(TEACHER_QUESTION_RULES).toMatch(new RegExp(`\\n${n}\\. `))
    expect(TEACHER_QUESTION_RULES).toMatch(/Application-based questions may introduce a new scenario, but must use only concepts explained in the transcript/)
    expect(TEACHER_QUESTION_RULES).toMatch(/Avoid overly obvious True\/False statements/)
    expect(TEACHER_QUESTION_RULES).toMatch(/correct option must not be noticeably longer/)
  })

  it('rule 10: every agent gets the True/False rule, and the original T/F level lines stay', () => {
    expect(TEACHER_QUESTION_RULES).toMatch(/10\. True\/False statements — Each statement tests exactly ONE idea/)
    expect(TEACHER_QUESTION_RULES).toMatch(/Do not add, subtract or otherwise combine figures into a number or total the transcript does not state/)
    expect(TEACHER_QUESTION_RULES).toMatch(/Do not join two facts/)
    expect(TEACHER_QUESTION_RULES).toMatch(/never from arithmetic, trick wording or a figure taken out of context/)
    const tfLines = {
      basic: '1. T/F: A short, direct factual statement explicitly stated in the transcript.',
      intermediate: '1. T/F: A clear statement testing the core purpose or relationship of a concept from the transcript.',
      advanced: '1. T/F: A challenging statement testing a subtle distinction (such as necessary condition vs outcome) using the transcript\'s concepts.'
    }
    for (const [profile, line] of Object.entries(tfLines)) {
      const prompt = buildQuestionPrompt(transcript, ['TF'], 'medium', profile)
      expect(prompt).toContain(line)
      expect(prompt).toContain('10. True/False statements')
    }
  })

  it('rule 10: Agent 4 treats an invented total or a two-part statement as unsupported', () => {
    expect(agentEvaluator.systemInstruction).toMatch(/breaks the teacher's rule 10/)
    expect(agentEvaluator.systemInstruction).toMatch(/set grounded: false/)
  })

  it('lists earlier room questions not to repeat (rule 7)', () => {
    expect(p).toContain('ALREADY ASKED IN THIS ROOM')
    expect(p).toContain('- What does chlorophyll absorb?')
    expect(buildQuestionPrompt(transcript, ['MCQ'], 'medium', 'basic')).not.toContain('ALREADY ASKED')
  })

  it('gives Agent 4 the same rules to select by', () => {
    const cands = buildCandidates({ agent_1: { questions: [mcq('What does chlorophyll absorb?')] } }, ['MCQ'])
    expect(buildEvaluationPrompt(cands, transcript).prompt).toContain(TEACHER_QUESTION_RULES)
    expect(agentEvaluator.systemInstruction).toMatch(/TEACHER'S QUESTION RULES/)
  })
})

describe('balanceAnswerPositions (rule 5)', () => {
  it('spreads correct answers evenly across A–D and keeps the right answer marked', () => {
    const qs = Array.from({ length: 8 }, (_, i) => mcq(`Q${i}?`, 0)) // model put every answer in A
    const out = balanceAnswerPositions(qs)
    const positions = out.map(q => q.options.findIndex(o => o.isCorrect))
    for (const pos of [0, 1, 2, 3]) expect(positions.filter(x => x === pos)).toHaveLength(2)
    out.forEach(q => {
      expect(q.options.filter(o => o.isCorrect)).toHaveLength(1)
      expect(q.options.find(o => o.isCorrect).text).toBe('Red and blue light')
      expect(q.options).toHaveLength(4)
    })
  })

  it('leaves True/False order alone and keeps multi-select answers intact', () => {
    const tf = { type: 'TF', question: 'T?', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }] }
    const msq = { type: 'MSQ', question: 'M?', options: ['a', 'b', 'c', 'd'].map((t, i) => ({ text: t, isCorrect: i < 2 })) }
    const [tfOut, msqOut] = balanceAnswerPositions([tf, msq])
    expect(tfOut.options.map(o => o.text)).toEqual(['True', 'False'])
    expect(msqOut.options.filter(o => o.isCorrect).map(o => o.text).sort()).toEqual(['a', 'b'])
  })
})

describe('Agent 4 checks for the rules', () => {
  it('flags a correct option that is much longer than the rest, without blocking it (rule 4)', () => {
    const giveaway = mcq('Which light does chlorophyll absorb?', 0, ['Mostly red and blue wavelengths of visible light', 'Green', 'Heat', 'Sound'])
    expect(checkStructure(giveaway, 'MCQ')).toContain('correct_option_longest')
    const [c] = buildCandidates({ agent_1: { questions: [giveaway] } }, ['MCQ'])
    const good = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs red and blue light', note: '' }
    expect(scoreCandidate(c, good, transcript).verdict).toBe('acceptable')
  })

  it('does not mistake sequence options for duplicates, but still catches real duplicates', () => {
    const seq = mcq('What is the order of the TCP handshake?', 0, ['SYN, SYN-ACK, ACK', 'SYN-ACK, SYN, ACK', 'SYN, ACK, SYN-ACK', 'ACK, SYN-ACK, SYN'])
    expect(checkStructure(seq, 'MCQ')).not.toContain('duplicate_options')
    const dup = mcq('Q?', 0, ['Carbon dioxide', 'carbon  dioxide.', 'Oxygen', 'Water'])
    expect(checkStructure(dup, 'MCQ')).toContain('duplicate_options')
  })

  it('makes Agent 4 prefer a candidate whose correct option does not give itself away (rule 4)', async () => {
    const giveaway = mcq('How does TCP react to loss?', 0, ['It treats loss as congestion and cuts its congestion window, then grows it again slowly', 'It stops sending', 'It doubles its rate', 'It resets the connection'])
    const fair = mcq('How does TCP react to packet loss?', 0, ['It cuts its congestion window', 'It doubles its sending rate', 'It resets the connection', 'It ignores the loss entirely'])
    const results = { agent_3: { label: 'Advanced', questions: [giveaway] }, agent_1: { label: 'Basic', questions: [fair] } }
    const perfect = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs red and blue light', duplicateOf: null, note: '' }
    const callModel = async (prompt) => JSON.stringify({ evaluations: [...prompt.matchAll(/\[(C\d+)\]/g)].map(m => ({ id: m[1], ...perfect })) })
    const { evaluateCandidates } = await import('../services/questionEvaluator.js')
    const { results: recs } = await evaluateCandidates({ agentResults: results, questionTypes: ['MCQ'], transcript, callModel })
    expect(recs[0].recommendedAgentId).toBe('agent_1')
    expect(recs[0].candidates.find(c => c.agentId === 'agent_3').flags).toContain('correct_option_longest')
  })

  it('rejects a repeat of an earlier question (approval rule 4)', () => {
    const repeat = mcq('What light does chlorophyll absorb?')
    const [c] = buildCandidates({ agent_1: { questions: [repeat] } }, ['MCQ'], ['What light does chlorophyll absorb in plants?'])
    expect(c.structuralFlags).toContain('repeats_earlier_question')
    const good = { relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs red and blue light', note: '' }
    expect(scoreCandidate(c, good, transcript).verdict).toBe('rejected')
  })
})

describe('agents regenerate once when their output fails the checks (rule 9)', () => {
  const good = { type: 'MCQ', question: 'What does the Calvin cycle fix?', explanation: 'x', options: ['Carbon dioxide', 'Oxygen', 'Nitrogen', 'Water vapour'].map((t, i) => ({ text: t, isCorrect: i === 0 })) }
  const broken = { ...good, options: good.options.map(o => ({ ...o, isCorrect: true })) } // every option marked correct

  const stub = (firstAnswer) => {
    const state = { agentCalls: {}, prompts: [] }
    const callModel = async ({ userPrompt, systemInstruction }) => {
      if (systemInstruction === agentEvaluator.systemInstruction) {
        const ids = [...userPrompt.matchAll(/\[(C\d+)\]/g)].map(m => m[1])
        return JSON.stringify({ evaluations: ids.map(id => ({ id, relevance: 4, correctness: 4, answerValidity: 4, clarity: 4, educationalValue: 4, difficultyFit: 4, answerValid: true, grounded: true, evidence: 'The Calvin cycle fixes carbon dioxide into sugar', duplicateOf: null, note: 'ok' })) })
      }
      const tag = /Agent (\d)/.exec(systemInstruction)?.[1]
      state.agentCalls[tag] = (state.agentCalls[tag] || 0) + 1
      state.prompts.push(userPrompt)
      const first = state.agentCalls[tag] === 1
      return JSON.stringify({ questions: [first && tag === '3' ? firstAnswer : good] })
    }
    return { callModel, state }
  }

  it('retries the agent whose question had every option marked correct, and keeps the fixed one', async () => {
    const { callModel, state } = stub(broken)
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: 1, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, { callModel })
    expect(state.agentCalls['3']).toBe(2)
    expect(state.agentCalls['1']).toBe(1)
    expect(state.prompts.some(p => p.includes('YOUR PREVIOUS ANSWER FAILED THESE CHECKS'))).toBe(true)
    expect(res.agentResults.agent_3.questions[0].options.filter(o => o.isCorrect)).toHaveLength(1)
  })

  it('plans one answer position per slot, shared by all agents, covering A–D evenly (rule 5)', async () => {
    const callModel = async ({ userPrompt, systemInstruction }) => {
      if (systemInstruction === agentEvaluator.systemInstruction) return '{"evaluations":[]}'
      const n = [...userPrompt.matchAll(/^\d+\. MCQ:/gm)].length
      return JSON.stringify({ questions: Array.from({ length: n }, (_, i) => ({ ...good, question: `Q${i} ${systemInstruction.slice(0, 20)}?` })) })
    }
    const res = await generateMultiAgentQuestions(transcript, { numQuestions: 4, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, { callModel })
    const posOf = (agentId) => res.agentResults[agentId].questions.map(q => q.options.findIndex(o => o.isCorrect))
    expect(posOf('agent_2')).toEqual(posOf('agent_1'))
    expect(posOf('agent_3')).toEqual(posOf('agent_1'))
    expect([...posOf('agent_1')].sort()).toEqual([0, 1, 2, 3])
  })

  it('passes earlier room questions to every agent', async () => {
    const { callModel, state } = stub(good)
    await generateMultiAgentQuestions(transcript, { numQuestions: 1, previousQuestions: ['What is photosynthesis?'] }, { callModel })
    expect(state.prompts.every(p => p.includes('- What is photosynthesis?'))).toBe(true)
  })
})
