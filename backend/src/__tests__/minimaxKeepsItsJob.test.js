// MiniMax first, Groq second: a stuck MiniMax request is sent to MiniMax again, Groq takes over only if
// MiniMax fails, and MiniMax evaluates in parts. No network.
import { jest } from '@jest/globals'
import { config } from '../config.js'
import { callProviders, _resetProviderRaceState } from '../agents/providerRace.js'
import { callGemini } from '../agents/geminiClient.js'
import { generateMultiAgentQuestions } from '../services/multiAgentService.js'
import agentEvaluator from '../agents/agent_evaluator.js'

const realFetch = global.fetch
const keys = { ...config }
beforeEach(() => {
  _resetProviderRaceState()
  for (const m of ['log', 'warn', 'error']) jest.spyOn(console, m).mockImplementation(() => {})
  for (const k of ['geminiApiKey', 'googleApiKey', 'openrouterApiKey', 'nvidiaApiKey', 'openaiApiKey', 'anthropicApiKey']) if (k in config) config[k] = ''
  config.minimaxApiKey = 'sk_live_TESTKEY'
  config.groqApiKey = 'gsk_test'
})
afterEach(() => { global.fetch = realFetch; Object.assign(config, keys); jest.restoreAllMocks() })

const after = (ms, value, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(() => (value instanceof Error ? reject(value) : resolve(value)), ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('cancelled')) })
})
const race = (times, asked, problems = []) => callProviders(
  { providers: ['minimax', 'groq'], first: 'minimax', split: true, hedgeAfterMs: 40, userPrompt: 'q', onProblem: p => problems.push(p) },
  ({ provider, signal }) => { asked.push(provider); return after(...times[provider], signal) })

it('Groq does not take over a slow MiniMax that has worked before', async () => {
  await race({ minimax: [1, 'ok'] }, [])
  const asked = []
  await expect(race({ minimax: [200, 'MiniMax'], groq: [1, 'Groq'] }, asked)).resolves.toBe('MiniMax')
  expect(asked).toEqual(['minimax'])
})

it('Groq takes over at once when MiniMax fails, or when MiniMax has never answered', async () => {
  await race({ minimax: [1, 'ok'] }, [])
  await expect(race({ minimax: [1, new Error('MiniMax API error (500)')], groq: [1, 'Groq'] }, [])).resolves.toBe('Groq')
  _resetProviderRaceState()
  await expect(race({ minimax: [500, 'MiniMax'], groq: [1, 'Groq'] }, [])).resolves.toBe('Groq')
})

const answer = (content) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) })

it('sends a stuck request to MiniMax again and uses the first answer', async () => {
  let n = 0
  global.fetch = (url, { signal }) => (n++ === 0
    ? new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
    : Promise.resolve(answer('second')))
  const started = Date.now()
  await expect(callGemini({ provider: 'minimax', userPrompt: 'q' })).resolves.toBe('second')
  expect(n).toBe(2)
  expect(Date.now() - started).toBeLessThan(4500)
}, 10000)

it('asks MiniMax again when it sends only its plan', async () => {
  let n = 0
  global.fetch = async () => answer(n++ === 0 ? 'Plan: three questions.' : '{"questions":[]}')
  await expect(callGemini({ provider: 'minimax', userPrompt: 'q', isReadable: t => t.startsWith('{') })).resolves.toBe('{"questions":[]}')
  expect(n).toBe(2)
})

it('MiniMax evaluates in parts, and every candidate gets its evaluation', async () => {
  const parts = []
  const TOPICS = ['handshake latency', 'receiver buffer limits', 'datagram retransmission']
  const callModel = async ({ userPrompt, systemInstruction }) => {
    if (systemInstruction === agentEvaluator.systemInstruction) {
      const only = /return the evaluations of ([C\d, ]+) only/.exec(userPrompt)[1].split(', ')
      parts.push(only)
      expect(userPrompt.match(/^\[C\d+\]/gm)).toHaveLength(9) // each part sees all of them
      return JSON.stringify({ evaluations: only.map(id => ({ id, relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: '', duplicateOf: null, note: 'ok' })) })
    }
    const n = /DIFFICULTY TIER: LEVEL (\d)/.exec(userPrompt)[1]
    return JSON.stringify({ questions: TOPICS.map(t => ({ type: 'MCQ', question: `Level${n} asks about ${t}?`, explanation: 'x', options: ['Cuts the window', 'Doubles the rate', 'Resets the link', 'Ignores loss'].map((text, k) => ({ text, isCorrect: k === 0 })) })) })
  }
  const res = await generateMultiAgentQuestions('TCP uses a handshake and flow control.', { numQuestions: 3, questionTypeMix: { MCQ: 100 }, provider: 'minimax' }, { callModel })
  expect(parts).toHaveLength(3)
  expect(new Set(parts.flat()).size).toBe(9)
  expect(res.evaluatorResults.flatMap(r => r.candidates).every(c => c.score === 100)).toBe(true)
})
