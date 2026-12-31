// MiniMax client. No network.
let callGemini, resetState, generateMultiAgentQuestions, config
const realFetch = global.fetch

beforeAll(async () => {
  Object.assign(process.env, {
    MINIMAX_API_KEY: 'mm-TESTKEY', GROQ_API_KEY: 'gsk_TESTKEY', GOOGLE_API_KEY: '', OPENROUTER_API_KEY: '', NVIDIA_API_KEY: '',
    OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GROQ_MODELS: 'big,small', MINIMAX_BASE_URL: '', MINIMAX_MODELS: ''
  })
  ;({ callGemini, _resetGeminiClientState: resetState } = await import('../agents/geminiClient.js'))
  ;({ generateMultiAgentQuestions } = await import('../services/multiAgentService.js'))
  ;({ config } = await import('../config.js'))
})
afterAll(() => { global.fetch = realFetch })
beforeEach(() => { resetState(); config.minimaxApiKey = 'mm-TESTKEY'; process.env.MINIMAX_BASE_URL = ''; process.env.MINIMAX_MODELS = '' })

const reply = (status, data) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(data), json: async () => data })
const chat = (text, extra = {}) => reply(200, { choices: [{ message: { content: text, ...extra } }], base_resp: { status_code: 0 } })
const stub = (respond) => {
  const log = []
  global.fetch = async (url, { body, headers, signal }) => { const b = JSON.parse(body); log.push({ url, headers, ...b }); return respond(b, signal) }
  return log
}
const ask = (extra = {}) => callGemini({ userPrompt: 'q', provider: 'minimax', ...extra })

it('uses the current model for a direct key, and reports it', async () => {
  const log = stub(() => chat('<think>x</think>hi')); const used = {}
  await expect(ask({ used })).resolves.toBe('hi')
  expect(log).toHaveLength(1)
  expect(log[0]).toMatchObject({ url: 'https://api.minimax.io/v1/chat/completions', model: 'MiniMax-M4-Highspeed', reasoning_effort: 'low' })
  expect(used.model).toBe('MiniMax-M4-Highspeed')
})
it('uses the Samagama gateway for sk_live_ keys', async () => {
  config.minimaxApiKey = 'sk_live_TESTKEY'
  const log = stub(() => chat('hi'))
  await ask()
  expect(log[0]).toMatchObject({ url: 'https://samagama.in/platform/proxy/v1/chat/completions', model: 'MiniMax-M3', thinking: { type: 'disabled' } })
  expect(log[0].reasoning_effort).toBeUndefined()
  expect(log[0].headers['Accept-Encoding']).toBe('identity') // compressed answers arrive cut off
})
it('M3 plans before writing questions, but not when it evaluates (JSON only)', async () => {
  config.minimaxApiKey = 'sk_live_TESTKEY'
  const log = stub(() => chat('hi'))
  await ask({ systemInstruction: 's' })
  await ask({ jsonMode: true })
  expect(log[0].messages[0].content).toBe('s')
  expect(log[0].messages[1].content).toMatch(/^q\n\nBefore the JSON, plan/)
  expect(log[0].messages[1].content).toMatch(/aim for a (True statement first, then a False|False statement first, then a True) one[^]*Decide the answer LAST/)
  expect(log[1].messages[0].content).toBe('q')
})
it.each([429, 401])('tries again when the gateway refuses a request for a moment (%s)', async (status) => {
  config.minimaxApiKey = 'sk_live_TESTKEY'
  let n = 0
  const log = stub(() => (n++ === 0 ? reply(status, { message: 'refused' }) : chat('ok')))
  await expect(ask()).resolves.toBe('ok')
  expect(log).toHaveLength(2)
})
it('gives up on a key the gateway keeps refusing', async () => {
  config.minimaxApiKey = 'sk_live_TESTKEY'
  const log = stub(() => reply(401, { message: 'revoked sk_live_TESTKEY' }))
  await expect(ask()).rejects.toThrow(/^(?!.*TESTKEY).*401.*slot is not active/)
  expect(log).toHaveLength(2)
})
it('can use another server and model', async () => {
  process.env.MINIMAX_BASE_URL = 'https://ai.example.test/v1/'; process.env.MINIMAX_MODELS = 'my-minimax'
  const log = stub(() => chat('hi'))
  await ask()
  expect(log[0]).toMatchObject({ url: 'https://ai.example.test/v1/chat/completions', model: 'my-minimax' })
})
it('goes to the next model when the plan does not include the first (error sent with HTTP 200)', async () => {
  const log = stub(b => (b.model.includes('Highspeed') ? reply(200, { base_resp: { status_code: 2061, status_msg: 'plan does not support model' } }) : chat('ok')))
  await expect(ask()).resolves.toBe('ok')
  expect(log.map(l => l.model)).toEqual(['MiniMax-M4-Highspeed', 'MiniMax-M3.1-Flash'])
})
it('drops the thinking option when it is refused', async () => {
  const log = stub(b => (b.reasoning_effort ? reply(400, { error: { message: 'unknown field' } }) : chat('ok')))
  await expect(ask()).resolves.toBe('ok')
  expect(log).toHaveLength(2)
})
it('reports an answer that was cut off', async () => {
  global.fetch = async () => ({ ...reply(200, {}), text: async () => '{"choices":[{"message":{"content":"half' })
  await expect(ask()).rejects.toThrow(/incomplete answer/)
})
it('stops at once for a bad key and never shows it', async () => {
  const log = stub(() => reply(401, { error: { message: 'bad mm-TESTKEY' } }))
  await expect(ask()).rejects.toThrow(/^(?!.*mm-TEST).*401/)
  expect(log).toHaveLength(1)
})
it('shares the four jobs with Groq', async () => {
  global.fetch = async (url, { body }) => chat(body.includes('You are the Question Evaluator')
    ? JSON.stringify({ evaluations: [...body.matchAll(/\[(C\d+)\] type/g)].map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs light' })) })
    : JSON.stringify({ questions: [{ type: 'TF', question: `Is ${Math.random()} right?`, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], explanation: 'x' }] }))
  const res = await generateMultiAgentQuestions('Chlorophyll absorbs light in leaves.', { numQuestions: 1, questionTypeMix: { TF: 100 }, provider: 'minimax', secondProvider: 'groq' })
  expect(['agent_1', 'agent_2', 'agent_3'].map(x => res.agentResults[x].questions[0].generatedBy)).toMatchObject([{ provider: 'minimax', model: 'MiniMax-M4-Highspeed' }, { provider: 'groq' }, { provider: 'minimax' }])
  expect(res.evaluatorResults[0].evaluatedBy.provider).toBe('groq')
})
