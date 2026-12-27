// A question must not give away its own answer or another question's (cases from a real class).
import { jest } from '@jest/globals'
import { showsItsOwnAnswer, revealsAnswerOf, avoidRevealedAnswers } from '../services/giveaways.js'
import { buildQuestionPrompt } from '../services/questionService.js'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'

const tf = (question, answer = true) => ({ type: 'TF', question, explanation: 'x', options: [{ text: 'True', isCorrect: answer }, { text: 'False', isCorrect: !answer }] })
const WORKFORCE = 'The workforce size mentioned (about 21 crores) is larger than the total education population (more than 26 crores).'

it.each([
  [WORKFORCE, true],
  ['With 30 hours per credit, a full year of 40 credits is 1,200 hours.', true],
  ['The workforce is larger than the total education population.', false],
  ['The total education and schooling ecosystem exceeds 26 crores.', false],
  ['Higher education students are present in more than 1,200 universities.', false],
  ['The policy began in July 2020 and reaches more than 26 crore students.', false],
  ['The station was designed for 15 years and will be retired around 2030.', false]
])('own answer shown? %s', (question, expected) => expect(showsItsOwnAnswer(tf(question))).toBe(expected))

it('sees when one question reveals the answer to another', () => {
  const total = tf('The total education and schooling ecosystem exceeds 26 crores.')
  expect(revealsAnswerOf(tf(WORKFORCE, false), total)).toBe(true)
  expect(revealsAnswerOf(tf('Higher education students are present in more than 1,200 universities.'), total)).toBe(false)
  expect(revealsAnswerOf(tf('The trainees number 26 this term.'), total)).toBe(false) // same number, other subject
})

const setOf = (spare) => {
  const agentResults = {
    agent_1: { label: 'Basic', questions: [tf('Total education covers more than 26 crores of students.'), tf('The total education ecosystem exceeds 26 crores.')] },
    agent_2: { label: 'Intermediate', questions: [null, tf(spare)] }
  }
  const slot = (questionIndex, candidates) => ({ questionIndex, status: 'recommended', recommendedAgentId: 'agent_1', score: 80, candidates })
  const c = (agentId, verdict, score) => ({ agentId, verdict, score, questionId: `${agentId}-id`, note: 'Fine.' })
  return { agentResults, results: [slot(0, [c('agent_1', 'recommended', 80)]), slot(1, [c('agent_1', 'recommended', 80), c('agent_2', 'acceptable', 75)])] }
}

it('recommends another approved question instead of the revealed one', () => {
  const { agentResults, results } = setOf('Skill courses can give credits to students.')
  expect(avoidRevealedAnswers(results, agentResults)).toBe(1)
  expect(results[1]).toMatchObject({ recommendedAgentId: 'agent_2', recommendedQuestionId: 'agent_2-id', score: 75, agentLabel: 'Intermediate' })
  expect(results[1].candidates.map(c => c.verdict)).toEqual(['acceptable', 'recommended'])
  expect(results[0].recommendedAgentId).toBe('agent_1')
})

it('changes nothing when the only other question is revealed as well', () => {
  const { agentResults, results } = setOf('Total education is above 26 crores.')
  expect(avoidRevealedAnswers(results, agentResults)).toBe(0)
  expect(results[1].recommendedAgentId).toBe('agent_1')
})

it('puts the rule in every agent\'s prompt', () => {
  for (const level of [null, 'basic', 'intermediate', 'advanced']) expect(buildQuestionPrompt('text', ['TF'], 'medium', level)).toMatch(/NO GIVEAWAYS/)
})

it('asks for a rewrite, and leaves the question out if it still gives the answer away', async () => {
  for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {})
  const rewrites = []
  const judged = []
  const callModel = async ({ userPrompt, systemInstruction }) => {
    if (systemInstruction === agentEvaluator.systemInstruction) {
      judged.push(userPrompt)
      return JSON.stringify({ evaluations: [...userPrompt.matchAll(/^\[(C\d+)\]/gm)].map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: '', duplicateOf: null, note: 'ok' })) })
    }
    const n = /DIFFICULTY TIER: LEVEL (\d)/.exec(userPrompt)[1]
    if (/FAILED THESE CHECKS/.test(userPrompt)) rewrites.push(userPrompt)
    return JSON.stringify({ questions: [n === '2' ? tf(WORKFORCE, false) : tf(n === '1' ? 'Skill courses can give credits.' : 'The policy began in July 2020.')] })
  }
  const res = await generateMultiAgentQuestions('The policy began in July 2020.', { numQuestions: 1, questionTypeMix: { TF: 100 } }, { callModel })
  jest.restoreAllMocks()
  expect(rewrites).toHaveLength(1)
  expect(rewrites[0]).toMatch(/give away its answer/)
  expect(judged[0]).not.toContain('21 crores')
  expect(res.agentResults.agent_2).toMatchObject({ questions: [null], withheld: { 0: 'the numbers in it give away the answer' } })
})
