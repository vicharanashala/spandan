// NVIDIA client and choosing NVIDIA as a generator. No network.
let callGemini, resetState, resolveProviders, generateMultiAgentQuestions, schema, config
const realFetch = global.fetch

beforeAll(async () => {
  Object.assign(process.env, {
    NVIDIA_API_KEY: 'nvapi-TESTKEY', GROQ_API_KEY: 'gsk_TESTKEY', GOOGLE_API_KEY: '', OPENROUTER_API_KEY: '',
    MINIMAX_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', GROQ_MODELS: 'big,small', NVIDIA_MODELS: 'n/one,n/two,n/lightning'
  })
  ;({ callGemini, _resetGeminiClientState: resetState } = await import('../agents/geminiClient.js'))
  ;({ resolveProviders } = await import('../agents/providerRace.js'))
  ;({ generateMultiAgentQuestions } = await import('../services/multiAgentService.js'))
  ;({ roomSettingsSchema: schema } = await import('../middleware/validation.js'))
  ;({ config } = await import('../config.js'))
})
afterAll(() => { global.fetch = realFetch })
beforeEach(() => { resetState(); config.groqApiKey = 'gsk_TESTKEY' })

const reply = (status, data) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => JSON.stringify(data), json: async () => data })
const chat = (text) => reply(200, { choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 2 } })
const hang = (signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))
const stub = (respond) => {
  const log = []
  global.fetch = async (url, { body, headers, signal }) => {
    const b = JSON.parse(body)
    log.push({ url, headers, ...b })
    return respond(b, signal)
  }
  return log
}
const ask = (extra = {}) => callGemini({ userPrompt: 'q', provider: 'nvidia', ...extra })

it('sends a non-streaming chat request and counts usage', async () => {
  const log = stub(() => chat('<think>hm</think>hi')); const used = {}; const stats = {}
  await expect(ask({ systemInstruction: 's', jsonMode: true, used, stats })).resolves.toBe('hi')
  expect(log).toHaveLength(1)
  expect(log[0].url).toBe('https://integrate.api.nvidia.com/v1/chat/completions')
  expect(log[0].headers.Authorization).toBe('Bearer nvapi-TESTKEY')
  expect(log[0]).toMatchObject({ model: 'n/one', stream: false, reasoning_effort: 'low' })
  expect(log[0].response_format).toBeUndefined()
  expect(used.model).toBe('n/one')
  expect(stats).toEqual({ requests: 1, inputTokens: 5, outputTokens: 2 })
})
it('finds the way a model takes the thinking level, and remembers it', async () => {
  const log = stub(b => (b.reasoning_effort ? reply(422, { detail: 'extra field' }) : chat('ok')))
  await ask(); await ask()
  expect(log.map(l => [!!l.reasoning_effort, l.chat_template_kwargs?.reasoning_effort])).toEqual([[true, undefined], [false, 'low'], [false, 'low']])
})
it('goes to the next model when one is limited or gone, and skips it next time', async () => {
  const log = stub(b => (b.model === 'n/one' ? reply(429, {}) : chat(b.model)))
  await expect(ask()).resolves.toBe('n/two')
  await ask()
  expect(log.map(l => l.model)).toEqual(['n/one', 'n/two', 'n/two'])
})
it('starts a second model when the first one hangs', async () => {
  stub((b, signal) => (b.model === 'n/one' ? hang(signal) : chat(b.model)))
  const t0 = Date.now()
  await expect(ask()).resolves.toBe('n/two')
  expect(Date.now() - t0).toBeLessThan(7000)
}, 10000)
it('with mainOnly, gives way instead of using its smaller model', async () => {
  const log = stub(() => reply(503, {}))
  await expect(ask({ mainOnly: true })).rejects.toMatchObject({ kind: 'onlySmaller' })
  expect(log.map(l => l.model)).toEqual(['n/one', 'n/two'])
})
it('stops at once for a bad key, without showing it, and NVIDIA is then skipped', async () => {
  const log = stub(() => reply(403, { detail: 'bad nvapi-TESTKEY' }))
  await expect(ask()).rejects.toThrow(/^(?!.*nvapi).*403/)
  expect(log).toHaveLength(1)
})
it('stops when cancelled', async () => {
  stub((b, signal) => hang(signal))
  const c = new AbortController()
  setTimeout(() => c.abort(), 20)
  await expect(ask({ signal: c.signal })).rejects.toThrow('cancelled')
})
it('can be chosen in the settings and used by Auto', () => {
  expect(schema.safeParse({ questionProvider: 'nvidia', secondQuestionProvider: 'groq' }).success).toBe(true)
  expect(resolveProviders('nvidia', 'groq')).toEqual(['nvidia', 'groq'])
  expect(resolveProviders('auto')).toEqual(['groq', 'nvidia'])
})
it.each([['nvidia', 'groq'], ['groq', 'nvidia']])('%s + %s: two jobs each', async (a, b) => {
  global.fetch = async (url, { body }) => chat(body.includes('You are the Question Evaluator')
    ? JSON.stringify({ evaluations: [...body.matchAll(/\[(C\d+)\] type/g)].map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs light' })) })
    : JSON.stringify({ questions: [{ type: 'MCQ', question: `Question ${Math.random()}?`, options: ['a1', 'b2', 'c3', 'd4'].map((t, i) => ({ text: t, isCorrect: i === 0 })), explanation: 'x' }] }))
  const res = await generateMultiAgentQuestions('Chlorophyll absorbs light in leaves.', { numQuestions: 1, questionTypeMix: { MCQ: 100 }, provider: a, secondProvider: b })
  expect(['agent_1', 'agent_2', 'agent_3'].map(x => res.agentResults[x].questions[0].generatedBy.provider)).toEqual([a, b, a])
  expect(res.evaluatorResults[0].evaluatedBy.provider).toBe(b)
  expect(res.providerNotes).toEqual([])
})
