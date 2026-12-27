// Groq client, using two providers at once, and the live-class time budget. No network.
let callGemini, resetState, callProviders, resolveProviders, resetRace, generateMultiAgentQuestions, generateQuestions, agentEvaluator, schema
const realFetch = global.fetch

beforeAll(async () => {
  Object.assign(process.env, {
    GOOGLE_API_KEY: 'AIzaSyTESTKEY', GROQ_API_KEY: 'gsk_TESTKEY',
    NVIDIA_API_KEY: '', MINIMAX_API_KEY: '', OPENAI_API_KEY: '', ANTHROPIC_API_KEY: '', OPENROUTER_API_KEY: '', GROQ_MODELS: 'big,mid,small'
  })
  ;({ callGemini, _resetGeminiClientState: resetState } = await import('../agents/geminiClient.js'))
  ;({ callProviders, resolveProviders, _resetProviderRaceState: resetRace } = await import('../agents/providerRace.js'))
  ;({ generateMultiAgentQuestions } = await import('../services/multiAgentService.js'))
  ;({ generateQuestions } = await import('../services/questionService.js'))
  ;({ default: agentEvaluator } = await import('../agents/agent_evaluator.js'))
  ;({ roomSettingsSchema: schema } = await import('../middleware/validation.js'))
})
afterAll(() => { global.fetch = realFetch })
beforeEach(() => { resetState(); resetRace() })

const groqOk = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 5, completion_tokens: 2 } }) })
const fail = (status, body) => ({ ok: false, status, text: async () => body })
const groqStub = (respond, log) => async (url, { body, signal }) => {
  const b = JSON.parse(body)
  log.push({ url, ...b })
  const r = respond(b)
  if (r === 'hang') return new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))))
  return r
}

describe('Groq client', () => {
  it('sends an OpenAI-style request and counts usage', async () => {
    const log = []; const stats = { requests: 0, inputTokens: 0, outputTokens: 0 }
    global.fetch = groqStub(() => groqOk('hi'), log)
    await expect(callGemini({ userPrompt: 'q', systemInstruction: 's', provider: 'groq', jsonMode: true, maxTokens: 1234, stats })).resolves.toBe('hi')
    expect(log[0].url).toContain('api.groq.com')
    expect(log[0]).toMatchObject({ model: 'big', max_completion_tokens: 1234, response_format: { type: 'json_object' } })
    expect(stats).toEqual({ requests: 1, inputTokens: 5, outputTokens: 2 })
  })

  it('spreads simultaneous calls over the main models, keeping the small one as last resort', async () => {
    const log = []
    global.fetch = groqStub(async () => { await new Promise(r => setTimeout(r, 20)); return groqOk('ok') }, log)
    await Promise.all([1, 2, 3].map(() => callGemini({ userPrompt: 'q', provider: 'groq' })))
    expect(log.map(l => l.model).sort()).toEqual(['big', 'big', 'mid'])
  })

  it('uses full reasoning for questions and low only when asked', async () => {
    const log = []
    global.fetch = groqStub(() => groqOk('ok'), log)
    await callGemini({ userPrompt: 'q', provider: 'groq' })
    await callGemini({ userPrompt: 'q', provider: 'groq', thinking: 'low' })
    expect(log.map(l => l.reasoning_effort)).toEqual(['medium', 'low'])
  })

  it('moves to the next model on a 429, and skips the limited one next time', async () => {
    const log = []
    global.fetch = groqStub(b => b.model === 'big' ? fail(429, 'Please try again in 7.5s.') : groqOk(b.model), log)
    await expect(callGemini({ userPrompt: 'q', provider: 'groq' })).resolves.toBe('mid')
    await callGemini({ userPrompt: 'q', provider: 'groq' })
    expect(log.map(l => l.model)).toEqual(['big', 'mid', 'mid'])
  })

  it('reports a retryable 429 with the wait when every model is limited', async () => {
    global.fetch = groqStub(() => fail(429, 'Please try again in 7.5s.'), [])
    await expect(callGemini({ userPrompt: 'q', provider: 'groq' })).rejects.toThrow(/\(429\).*retry in ~8s/)
  })

  it('never puts the API key in an error', async () => {
    global.fetch = groqStub(() => fail(401, 'bad key gsk_TESTKEY'), [])
    await expect(callGemini({ userPrompt: 'q', provider: 'groq' })).rejects.toThrow(/^(?!.*gsk_).*401/)
  })
})

describe('choosing providers', () => {
  it('Auto uses Gemini and Groq; an explicit pair or single choice is respected', () => {
    expect(resolveProviders('auto')).toEqual(['google', 'groq'])
    expect(resolveProviders('groq', 'google')).toEqual(['groq', 'google'])
    expect(resolveProviders('groq', '')).toEqual(['groq'])
  })
  it('ignores a provider without a key and continues with the other one', () => {
    expect(resolveProviders('google', 'openai')).toEqual(['google'])
    expect(resolveProviders('openai', 'groq')).toEqual(['groq'])
  })
  it('room settings accept auto, groq and a second generator, and still reject unknown ones', () => {
    expect(schema.safeParse({ questionProvider: 'auto', secondQuestionProvider: '' }).success).toBe(true)
    expect(schema.safeParse({ questionProvider: 'google', secondQuestionProvider: 'groq' }).success).toBe(true)
    expect(schema.safeParse({ secondQuestionProvider: 'llama' }).success).toBe(false)
  })
})

describe('callProviders', () => {
  const stub = (plan, log) => ({ provider, signal }) => new Promise((resolve, reject) => {
    log.push(provider)
    const { ms, error } = plan[provider]
    const t = setTimeout(() => error ? reject(new Error(error)) : resolve(provider), ms)
    signal.addEventListener('abort', () => { clearTimeout(t); log.push(`${provider} cancelled`); reject(new Error('cancelled')) })
  })
  it('uses only the first provider when it answers in time', async () => {
    const log = []
    await expect(callProviders({ providers: ['google', 'groq'], hedgeAfterMs: 100 }, stub({ google: { ms: 10 } }, log))).resolves.toBe('google')
    expect(log).toEqual(['google'])
  })
  it('asks the second one when the first is slow, and cancels the loser', async () => {
    const log = []
    await expect(callProviders({ providers: ['google', 'groq'], hedgeAfterMs: 30 }, stub({ google: { ms: 5000 }, groq: { ms: 10 } }, log))).resolves.toBe('groq')
    expect(log).toEqual(['google', 'groq', 'google cancelled'])
  })
  it('asks a backup when a single chosen provider is unreachable, but not once it has proven to work', async () => {
    const log = []
    await expect(callProviders({ providers: ['groq'], hedgeAfterMs: 30 }, stub({ groq: { ms: 5000 }, google: { ms: 10 } }, log))).resolves.toBe('google')
    await callProviders({ providers: ['groq'], hedgeAfterMs: 30 }, stub({ groq: { ms: 5 } }, log))
    log.length = 0
    await expect(callProviders({ providers: ['groq'], hedgeAfterMs: 30 }, stub({ groq: { ms: 100 } }, log))).resolves.toBe('groq')
    expect(log).toEqual(['groq'])
  })
  it("uses the other provider's full-size model before any smaller model", async () => {
    const used = []
    global.fetch = async (url, { body }) => {
      const model = url.includes('groq') ? JSON.parse(body).model : /models\/([^:]+):/.exec(url)[1]
      used.push(model)
      if (model === 'big') return groqOk('from big')
      return fail(429, JSON.stringify({ error: { message: 'quota', details: [{ violations: [{ quotaId: 'PerDay' }] }] } }))
    }
    await expect(callProviders({ providers: ['google', 'groq'], userPrompt: 'q' })).resolves.toBe('from big')
    expect(used.some(m => m.includes('lite') || m === 'small')).toBe(false)
  })
  it('waits a few seconds for the rate-limited full-size Groq model instead of using a small one', async () => {
    const used = []
    global.fetch = async (url, { body }) => {
      const { model } = JSON.parse(body)
      used.push(model)
      return used.length <= 2 ? fail(429, 'Please try again in 0.3s.') : groqOk(`from ${model}`)
    }
    await expect(callGemini({ userPrompt: 'q', provider: 'groq', mainOnly: true })).resolves.toBe('from big')
    expect(used).toEqual(['big', 'mid', 'big'])
  })
  it('asks Lite models to think more, and leaves full-size ones as they are', async () => {
    const levels = {}
    global.fetch = async (url, { body }) => {
      const model = /models\/([^:]+):/.exec(url)[1]
      levels[model] = JSON.parse(body).generationConfig.thinkingConfig?.thinkingLevel
      return model.includes('lite')
        ? { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) }
        : fail(503, 'high demand')
    }
    await callGemini({ userPrompt: 'q', provider: 'google', liteBackupAfterMs: 14000 })
    for (const [m, level] of Object.entries(levels)) expect(level).toBe(m.includes('lite') ? 'medium' : undefined)
    expect(Object.keys(levels).some(m => m.includes('lite'))).toBe(true)
  })
  it('still falls back to a smaller model when no full-size one is available', async () => {
    global.fetch = async (url, { body }) => {
      if (url.includes('groq')) return JSON.parse(body).model === 'small' ? groqOk('from small') : fail(429, 'Please try again in 20s.')
      return fail(429, JSON.stringify({ error: { message: 'quota', details: [{ violations: [{ quotaId: 'PerDay' }] }] } }))
    }
    await expect(callProviders({ providers: ['google', 'groq'], userPrompt: 'q' })).resolves.toBe('from small')
  })
  it('switches at once when the first one fails', async () => {
    const t0 = Date.now()
    await expect(callProviders({ providers: ['google', 'groq'], hedgeAfterMs: 5000 }, stub({ google: { ms: 5, error: '(503) busy' }, groq: { ms: 5 } }, []))).resolves.toBe('groq')
    expect(Date.now() - t0).toBeLessThan(1000)
  })
})

it('single-agent generation uses both chosen providers', async () => {
  const hosts = []
  const questions = JSON.stringify({ questions: [{ type: 'TF', question: 'Is light absorbed?', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }] })
  global.fetch = async (url) => {
    hosts.push(new URL(url).host)
    return url.includes('groq') ? groqOk(questions) : fail(503, 'high demand')
  }
  const qs = await generateQuestions('Chlorophyll absorbs light.', { numQuestions: 1, provider: 'google', secondProvider: 'groq', questionTypeMix: { TF: 100 } })
  expect(qs).toHaveLength(1)
  expect(hosts).toContain('api.groq.com')
})

it('asks the other provider when an answer cannot be read', async () => {
  const seen = []
  const call = async ({ provider }) => (provider === 'groq' ? 'Sorry, no JSON' : '{"ok":true}')
  const text = await callProviders({ providers: ['groq', 'google'], isReadable: (t) => t.startsWith('{'), onAnswer: (s) => seen.push(s.provider) }, call)
  expect(text).toBe('{"ok":true}')
  expect(seen).toEqual(['google'])
})

it('reports which AI wrote each question and which one evaluated them', async () => {
  global.fetch = async (url, { body }) => {
    const isGroq = url.includes('groq')
    const text = body.includes('You are the Question Evaluator')
      ? JSON.stringify({ evaluations: [...body.matchAll(/\[(C\d+)\] type/g)].map(m => ({ id: m[1], relevance: 5, correctness: 5, answerValidity: 5, clarity: 5, educationalValue: 5, difficultyFit: 5, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs light' })) })
      : JSON.stringify({ questions: [{ type: 'MCQ', question: `Question from ${isGroq ? 'groq' : 'gemini'}?`, options: ['a1', 'b2', 'c3', 'd4'].map((t, i) => ({ text: t, isCorrect: i === 0 })), explanation: 'x' }] })
    return isGroq ? groqOk(text) : { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) }
  }
  const res = await generateMultiAgentQuestions('Chlorophyll absorbs light in leaves.', { numQuestions: 1, questionTypeMix: { MCQ: 100 }, provider: 'google', secondProvider: 'groq' })
  expect(res.evaluatorResults[0].evaluatedBy.name).toBe('Groq')
  const by = (a) => res.agentResults[a].questions[0].generatedBy
  expect([by('agent_1').name, by('agent_2').name, by('agent_3').name]).toEqual(['Gemini', 'Groq', 'Gemini'])
  expect(by('agent_2').model).toBe('big')
  expect(res.agentResults.agent_2.questions[0].question).toMatch(/groq/)
})

describe('time budget', () => {
  const questionFor = (tag) => ({ type: 'MCQ', question: `${tag} question about chlorophyll?`, options: ['red', 'green', 'heat', 'sound'].map((t, i) => ({ text: `${tag} ${t}`, isCorrect: i === 0 })), explanation: 'x' })
  const stub = (delays, log = []) => async ({ systemInstruction, userPrompt, first }) => {
    const isEval = systemInstruction === agentEvaluator.systemInstruction
    const tag = isEval ? 'eval' : /Agent (\d)/.exec(systemInstruction)[1]
    log.push([tag, first])
    await new Promise(r => setTimeout(r, delays[tag] || 10).unref())
    if (!isEval) return JSON.stringify({ questions: [questionFor(tag)] })
    return JSON.stringify({ evaluations: [...userPrompt.matchAll(/\[(C\d+)\]/g)].map(m => ({ id: m[1], relevance: 4, correctness: 4, answerValidity: 4, clarity: 4, educationalValue: 4, difficultyFit: 4, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs red light', duplicateOf: null })) })
  }
  const run = (callModel, budgets) => generateMultiAgentQuestions('Chlorophyll absorbs red light and blue light in leaves.', { numQuestions: 1, questionTypeMix: { MCQ: 100 } }, { callModel, budgets })

  it('does not limit the agents\' thinking, only Agent 4\'s', async () => {
    const seen = []
    const inner = stub({})
    await run(async (o) => { seen.push([o.systemInstruction === agentEvaluator.systemInstruction, o.thinking]); return inner(o) }, {})
    expect(seen.filter(([isEval]) => !isEval).every(([, t]) => t === undefined)).toBe(true)
    expect(seen.find(([isEval]) => isEval)[1]).toBe('low')
  })
  it('splits the agents between the two providers', async () => {
    const log = []
    await run(stub({}, log), {})
    expect(Object.fromEntries(log)).toMatchObject({ 1: 'google', 2: 'groq', 3: 'google', eval: 'groq' })
  })
  describe('quick run: second set of questions', () => {
    // Round 1 questions say "first", round 2 "second"; scores decides how Agent 4 rates each.
    const twoRounds = (scores) => {
      const state = { agents: 0, evals: 0 }
      const callModel = async ({ systemInstruction, userPrompt }) => {
        if (systemInstruction === agentEvaluator.systemInstruction) {
          const s = scores[state.evals++]
          return JSON.stringify({ evaluations: [...userPrompt.matchAll(/\[(C\d+)\]/g)].map(m => ({ id: m[1], relevance: s, correctness: 4, answerValidity: 4, clarity: s, educationalValue: s, difficultyFit: s, answerValid: true, grounded: true, evidence: 'Chlorophyll absorbs red light', duplicateOf: null })) })
        }
        const round = state.agents++ < 3 ? 'first' : 'second'
        return JSON.stringify({ questions: [questionFor(round)] })
      }
      return { state, callModel }
    }
    const pick = (res) => res.agentResults[res.evaluatorResults[0].recommendedAgentId].questions[0].question
    it('uses the second set when it scores higher', async () => {
      const { state, callModel } = twoRounds([3, 4])
      const res = await run(callModel, { quality: 10000 })
      expect(state).toEqual({ agents: 6, evals: 2 })
      expect(pick(res)).toMatch(/^second/)
      expect(res.evaluatorResults[0].reasoning).toMatch(/scored higher/)
    })
    it('keeps the first set when the second is not better', async () => {
      const { callModel } = twoRounds([4, 3])
      expect(pick(await run(callModel, { quality: 10000 }))).toMatch(/^first/)
    })
    it('makes no extra requests when the run already took long enough', async () => {
      const { state, callModel } = twoRounds([4, 4])
      await run(callModel, { quality: 100 })
      expect(state).toEqual({ agents: 3, evals: 1 })
    })
  })
  it('stops waiting for a slow agent once others have questions, and still recommends', async () => {
    const t0 = Date.now()
    const res = await run(stub({ 3: 20000 }), { generation: 900, total: 2000 })
    expect(Date.now() - t0).toBeLessThan(2000)
    expect(res.agentResults.agent_3.error).toMatch(/too slow/)
    expect(res.agentResults.agent_1.questions).toHaveLength(1)
    expect(res.evaluatorResults[0].status).toBe('recommended')
  })
  it('waits past the limit when no agent has questions yet, rather than returning nothing', async () => {
    const res = await run(stub({ 1: 1200, 2: 20000, 3: 20000 }), { generation: 300, total: 600 })
    expect(res.agentResults.agent_1.questions).toHaveLength(1)
  })
  it('returns the questions without a recommendation if Agent 4 runs out of time', async () => {
    const res = await run(stub({ eval: 20000 }), { generation: 900, total: 1000, evaluatorMin: 200 })
    expect(res.evaluatorError).toMatch(/ran out of time/)
    expect(res.agentResults.agent_2.questions).toHaveLength(1)
  })
})
