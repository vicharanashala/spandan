// OpenRouter client, and dividing the four jobs between two chosen providers. No network.
let callGemini, resetState, callProviders, resolveProviders, resetRace, generateMultiAgentQuestions, schema, config
const realFetch = global.fetch

beforeAll(async () => {
  Object.assign(process.env, {
    GOOGLE_API_KEY: 'AIzaSyTESTKEY', GROQ_API_KEY: 'gsk_TESTKEY', OPENROUTER_API_KEY: 'sk-or-TESTKEY',
    NVIDIA_API_KEY: '', MINIMAX_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '',
    GROQ_MODELS: 'big,mid,small', OPENROUTER_MODELS: 'x/one:free,x/two:free,x/gemma:free'
  })
  ;({ callGemini, _resetGeminiClientState: resetState } = await import('../agents/geminiClient.js'))
  ;({ callProviders, resolveProviders, _resetProviderRaceState: resetRace } = await import('../agents/providerRace.js'))
  ;({ generateMultiAgentQuestions } = await import('../services/multiAgentService.js'))
  ;({ roomSettingsSchema: schema } = await import('../middleware/validation.js'))
  ;({ config } = await import('../config.js'))
})
afterAll(() => { global.fetch = realFetch })
beforeEach(() => { resetState(); resetRace(); config.groqApiKey = 'gsk_TESTKEY' })

const reply = (status, data, headers = {}) => ({
  ok: status < 400, status, headers: { get: (h) => headers[h] ?? null },
  text: async () => JSON.stringify(data), json: async () => data
})
const chat = (text, model = 'x/one:free') => reply(200, { model, choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 2 } })
const gemini = (text) => reply(200, { candidates: [{ content: { parts: [{ text }] } }] })
const error = (status, message, headers) => reply(status, { error: { code: status, message } }, headers)
const ask = (extra = {}) => callGemini({ userPrompt: 'q', provider: 'openrouter', ...extra })

describe('OpenRouter client', () => {
  it('sends one request listing every model, and reports the one that answered', async () => {
    const log = []; const stats = {}; const used = {}
    global.fetch = async (url, { body, headers }) => { log.push({ url, headers, ...JSON.parse(body) }); return chat('<think>hm</think>hi', 'x/two:free') }
    await expect(ask({ systemInstruction: 's', jsonMode: true, stats, used })).resolves.toBe('hi')
    expect(log).toHaveLength(1)
    expect(log[0].url).toBe('https://openrouter.ai/api/v1/chat/completions')
    expect(log[0].headers.Authorization).toBe('Bearer sk-or-TESTKEY')
    expect(log[0]).toMatchObject({ models: ['x/one:free', 'x/two:free', 'x/gemma:free'], response_format: { type: 'json_object' }, reasoning: { effort: 'low' } })
    expect(used.model).toBe('x/two:free')
    expect(stats).toEqual({ requests: 1, inputTokens: 5, outputTokens: 2 })
  })
  it('treats an error sent with HTTP 200 as a failure', async () => {
    global.fetch = async () => reply(200, { error: { code: 502, message: 'provider down' } })
    await expect(ask()).rejects.toThrow(/\(502\): provider down/)
  })
  it('with mainOnly, does not offer its smaller model and gives way when the full-size ones are busy', async () => {
    const log = []
    global.fetch = async (u, { body }) => { log.push(JSON.parse(body).models); return error(503, 'busy') }
    await expect(ask({ mainOnly: true })).rejects.toMatchObject({ kind: 'onlySmaller' })
    expect(log).toEqual([['x/one:free', 'x/two:free']])
  })
  it('leaves out a model that no longer exists', async () => {
    const log = []
    global.fetch = async (u, { body }) => {
      const b = JSON.parse(body); log.push(b.models || [b.model])
      return log.length === 1 ? error(400, 'x/one:free is not a valid model ID') : chat('ok', 'x/two:free')
    }
    await expect(ask()).resolves.toBe('ok')
    expect(log).toEqual([['x/one:free', 'x/two:free', 'x/gemma:free'], ['x/two:free', 'x/gemma:free']])
  })
  it('drops the reasoning option if it is refused', async () => {
    const log = []
    global.fetch = async (u, { body }) => { log.push(JSON.parse(body)); return log.length === 1 ? error(400, 'reasoning not supported') : chat('ok') }
    await expect(ask()).resolves.toBe('ok')
    expect(log[1].reasoning).toBeUndefined()
  })
  it('a per-minute limit is retryable with its wait; a used-up day is not, and OpenRouter is then skipped', async () => {
    global.fetch = async () => error(429, 'Rate limit exceeded: free-models-per-min', { 'x-ratelimit-reset': String(Date.now() + 7500) })
    await expect(ask()).rejects.toThrow(/\(429\).*retry in ~8s/)
    global.fetch = async () => error(429, 'Rate limit exceeded: free-models-per-day')
    await expect(ask()).rejects.toThrow(/^(?!.*429).*limit is used up/)
    expect(resolveProviders('google', 'openrouter')).toEqual(['google'])
  })
  it('explains the privacy setting, and never shows the key', async () => {
    global.fetch = async () => error(404, 'No endpoints found matching your data policy (Free model publication)')
    await expect(ask()).rejects.toThrow(/privacy settings/)
    global.fetch = async () => error(401, 'bad key sk-or-TESTKEY')
    await expect(ask()).rejects.toThrow(/^(?!.*sk-or).*401/)
  })
  it('stops when cancelled', async () => {
    global.fetch = (u, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))
    const c = new AbortController()
    setTimeout(() => c.abort(), 20)
    await expect(ask({ signal: c.signal })).rejects.toThrow('cancelled')
  })
})

describe('choosing OpenRouter', () => {
  it('can be the first, second or only generator, and Auto uses it when Groq has no key', () => {
    expect(resolveProviders('openrouter', 'google')).toEqual(['openrouter', 'google'])
    expect(resolveProviders('openrouter')).toEqual(['openrouter'])
    expect(resolveProviders('auto')).toEqual(['google', 'groq'])
    config.groqApiKey = ''
    expect(resolveProviders('auto')).toEqual(['google', 'openrouter'])
  })
  it('is accepted in the room settings', () => {
    expect(schema.safeParse({ questionProvider: 'google', secondQuestionProvider: 'openrouter' }).success).toBe(true)
  })
})

describe('dividing the work', () => {
  const nameOf = (url) => (url.includes('openrouter') ? 'openrouter' : url.includes('groq') ? 'groq' : 'google')
  const answer = (body, tag) => body.includes('You are the Question Evaluator')
    ? JSON.stringify({ evaluations: [...body.matchAll(/\[(C\d+)\] type/g)].map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs light' })) })
    : JSON.stringify({ questions: [{ type: 'MCQ', question: `Question from ${tag}?`, options: ['a1', 'b2', 'c3', 'd4'].map((t, i) => ({ text: t, isCorrect: i === 0 })), explanation: 'x' }] })
  const run = async (provider, secondProvider, override = () => null) => {
    const calls = {}
    global.fetch = async (url, { body, signal }) => {
      const who = nameOf(url)
      calls[who] = (calls[who] || 0) + 1
      const special = await override(who, url, signal)
      if (special) return special
      const text = answer(body, who)
      return who === 'google' ? gemini(text) : chat(text, who === 'groq' ? JSON.parse(body).model : 'x/one:free')
    }
    const res = await generateMultiAgentQuestions('Chlorophyll absorbs light in leaves.', { numQuestions: 1, questionTypeMix: { MCQ: 100 }, provider, secondProvider })
    const by = ['agent_1', 'agent_2', 'agent_3'].map(a => res.agentResults[a].questions[0]?.generatedBy.provider)
    return { calls, res, jobs: [...by, res.evaluatorResults[0]?.evaluatedBy?.provider] }
  }
  it.each([['google', 'openrouter'], ['openrouter', 'google'], ['groq', 'openrouter'], ['google', 'groq'], ['groq', 'google']])(
    '%s + %s: two jobs each', async (a, b) => {
      const { calls, jobs } = await run(a, b)
      expect(jobs).toEqual([a, b, a, b])
      expect(calls).toEqual({ [a]: 2, [b]: 2 })
    })
  it('one generator does all four jobs', async () => {
    expect((await run('openrouter', '')).jobs).toEqual(Array(4).fill('openrouter'))
  })
  it('keeps the division when one AI takes longer than the old 5 s limit', async () => {
    const { jobs } = await run('openrouter', 'google', async (who) => { if (who === 'openrouter') await new Promise(r => setTimeout(r, 6000)) })
    expect(jobs).toEqual(['openrouter', 'google', 'openrouter', 'google'])
  }, 20000)
  it('never uses a smaller model while the other AI has a full-size one', async () => {
    const quota = () => error(429, 'quota "quotaId": "PerDay"')
    const { jobs } = await run('google', 'groq', (who, url) => (who === 'google' && !url.includes('lite') ? quota() : null))
    expect(jobs).toEqual(Array(4).fill('groq'))
  })
  it('the other AI takes over when one fails completely', async () => {
    const { jobs, res } = await run('google', 'openrouter', (who) => (who === 'openrouter' ? error(402, 'no credits') : null))
    expect(jobs).toEqual(Array(4).fill('google'))
    expect(res.providerNotes.map(n => [n.name, n.job])).toEqual([['OpenRouter', 'Intermediate'], ['OpenRouter', 'Evaluation']])
    expect(res.providerNotes[0].reason).toMatch(/no credits/)
  })
  it('still evaluates when Groq is asked first, OpenRouter hangs and Groq has only its smaller model left', async () => {
    let groqCalls = 0
    const { jobs, res } = await run('groq', 'openrouter', (who, url, signal) => {
      if (who === 'openrouter') return new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))
      if (++groqCalls > 3) return groqCalls <= 5 ? error(429, 'Please try again in 40s.') : null // big and mid limited
      return null
    })
    expect(jobs).toEqual(['groq', 'groq', 'groq', 'google']) // Gemini's full-size model before Groq's small one
    expect(res.evaluatorResults[0].status).toBe('recommended')
    expect(res.providerNotes).toContainEqual(expect.objectContaining({ name: 'OpenRouter', job: 'Intermediate', reason: 'no answer after 8s' }))
    expect(res.providerNotes.some(n => n.name === 'OpenRouter' && n.job === 'Evaluation')).toBe(true)
  }, 30000)
  describe('OpenRouter first and hanging, Groq at its limit when Agent 4 starts', () => {
    const hang = (signal) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))
    const stuck = (withGemini) => {
      let groqCalls = 0
      return (who, url, signal) => {
        if (who === 'openrouter') return hang(signal)
        if (who === 'google') return withGemini ? null : error(429, 'quota "quotaId": "PerDay"')
        return ++groqCalls > 3 && groqCalls <= 5 ? error(429, 'Please try again in 40s.') : null
      }
    }
    it('a third AI with a full-size model evaluates', async () => {
      const { res } = await run('openrouter', 'groq', stuck(true))
      expect(res.evaluatorResults[0]).toMatchObject({ status: 'recommended', evaluatedBy: { provider: 'google', smaller: false } })
      expect(Number(res.totalElapsed)).toBeLessThan(25)
    }, 30000)
    it("Groq's smaller model evaluates when there is no third AI", async () => {
      const { res } = await run('openrouter', 'groq', stuck(false))
      expect(res.evaluatorResults[0]).toMatchObject({ status: 'recommended', evaluatedBy: { provider: 'groq', model: 'small' } })
    }, 30000)
  })
  it('the other AI helps when one hangs', async () => {
    const call = ({ provider, signal }) => new Promise((resolve, reject) => {
      if (provider === 'groq') return resolve('from groq')
      signal.addEventListener('abort', () => reject(new Error('cancelled')))
    })
    await expect(callProviders({ providers: ['openrouter', 'groq'], split: true, hedgeAfterMs: 30 }, call)).resolves.toBe('from groq')
  })
})
