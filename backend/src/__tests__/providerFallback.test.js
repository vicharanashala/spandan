// Single-agent generation (POST /api/questions/generate) when the room's provider is broken:
// the Samagama MiniMax gateway now answers 404, and generation must fall back to Gemini instead of
// showing the teacher an API error. Stubbed fetch — no network.

let generateQuestions, resetState
const realFetch = global.fetch

const geminiOk = {
  ok: true,
  status: 200,
  json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ questions: [
    { type: 'MCQ', question: 'What does chlorophyll absorb?', options: [
      { text: 'Red and blue light', isCorrect: true }, { text: 'Only green light', isCorrect: false },
      { text: 'Heat', isCorrect: false }, { text: 'Sound', isCorrect: false }], explanation: 'x' }
  ] }) }] } }] }),
  text: async () => ''
}
const notFound = { ok: false, status: 404, text: async () => '{"detail":"Not Found"}', json: async () => ({ detail: 'Not Found' }) }

beforeAll(async () => {
  // Set before config.js loads (dotenv never overrides existing values).
  process.env.GOOGLE_API_KEY = 'AIzaSyTESTKEY'
  process.env.MINIMAX_API_KEY = 'sk_live_TESTKEY'
  process.env.OPENAI_API_KEY = ''
  process.env.ANTHROPIC_API_KEY = ''
  process.env.GROQ_API_KEY = ''
  process.env.OPENROUTER_API_KEY = ''
  process.env.NVIDIA_API_KEY = ''
  ;({ generateQuestions } = await import('../services/questionService.js'))
  ;({ _resetGeminiClientState: resetState } = await import('../agents/geminiClient.js'))
})
afterAll(() => { global.fetch = realFetch })
beforeEach(() => resetState())

describe('single-agent provider fallback', () => {
  it('falls back to Gemini when the MiniMax gateway returns 404', async () => {
    const hosts = []
    global.fetch = async (url) => {
      hosts.push(new URL(url).host)
      return url.includes('samagama') ? notFound : geminiOk
    }
    const qs = await generateQuestions('Chlorophyll absorbs mostly red and blue light in photosynthesis.', { numQuestions: 1, provider: 'minimax' })
    expect(qs).toHaveLength(1)
    expect(hosts[0]).toBe('samagama.in')
    expect(hosts).toContain('generativelanguage.googleapis.com')
  })

  it('reports both failures clearly when the fallback also fails', async () => {
    global.fetch = async () => notFound
    await expect(generateQuestions('Chlorophyll absorbs mostly red and blue light.', { numQuestions: 1, provider: 'minimax' }))
      .rejects.toThrow(/minimax failed: MiniMax API error \(404\): the Samagama gateway.*Fallback also failed/s)
  })

  it('uses the shared Gemini client for google and auto (no retired gemini-2.0-flash call)', async () => {
    const models = []
    global.fetch = async (url) => {
      const m = /models\/([^:]+):/.exec(url)
      if (m) models.push(m[1])
      return geminiOk
    }
    await generateQuestions('Chlorophyll absorbs mostly red and blue light.', { numQuestions: 1, provider: 'google' })
    await generateQuestions('Chlorophyll absorbs mostly red and blue light.', { numQuestions: 1, provider: 'auto' })
    expect(models).not.toContain('gemini-2.0-flash')
    expect(models.length).toBe(2)
  })
})
