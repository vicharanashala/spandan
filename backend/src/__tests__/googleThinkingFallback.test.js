jest.mock('../config.js', () => ({
  config: {
    googleApiKey: 'super-secret-test-key-should-never-log',
    googleModel: 'gemini-3.5-flash-lite',
    minimaxApiKey: '',
    openaiApiKey: '',
    anthropicApiKey: ''
  }
}))

const {
  buildGoogleThinkingConfig,
  callLLM,
  resetGoogleThinkingCacheForTests
} = require('../services/questionService.js')

describe('Google Gemini thinkingConfig & 400 fallback', () => {
  const originalFetch = global.fetch
  const originalEnvMode = process.env.GOOGLE_THINKING_MODE

  beforeEach(() => {
    resetGoogleThinkingCacheForTests()
    delete process.env.GOOGLE_THINKING_MODE
  })

  afterEach(() => {
    global.fetch = originalFetch
    if (originalEnvMode === undefined) delete process.env.GOOGLE_THINKING_MODE
    else process.env.GOOGLE_THINKING_MODE = originalEnvMode
  })

  describe('buildGoogleThinkingConfig', () => {
    it('uses thinkingLevel=MINIMAL for Gemini 3+ and thinkingBudget=0 for Gemini 2.5 in auto low-latency mode', () => {
      expect(buildGoogleThinkingConfig('gemini-3.5-flash-lite', { lowLatency: true }, 'auto')).toEqual({ thinkingLevel: 'MINIMAL' })
      expect(buildGoogleThinkingConfig('gemini-2.5-flash', { lowLatency: true }, 'auto')).toEqual({ thinkingBudget: 0 })
      expect(buildGoogleThinkingConfig('gemini-2.0-flash', { lowLatency: true }, 'auto')).toBeNull()
      expect(buildGoogleThinkingConfig('gemini-3.5-flash-lite', {}, 'auto')).toBeNull()
    })

    it('honors GOOGLE_THINKING_MODE overrides', () => {
      expect(buildGoogleThinkingConfig('gemini-3.5-flash-lite', { lowLatency: true }, 'off')).toBeNull()
      expect(buildGoogleThinkingConfig('gemini-3.5-flash-lite', { lowLatency: true }, 'low')).toEqual({ thinkingLevel: 'LOW' })
      expect(buildGoogleThinkingConfig('gemini-3.5-flash-lite', { lowLatency: true }, 'level:medium')).toEqual({ thinkingLevel: 'MEDIUM' })
      expect(buildGoogleThinkingConfig('gemini-2.5-flash', { lowLatency: true }, 'budget:128')).toEqual({ thinkingBudget: 128 })
      expect(buildGoogleThinkingConfig('gemini-2.5-flash', { lowLatency: true }, '0')).toEqual({ thinkingBudget: 0 })
    })
  })

  describe('400 INVALID_ARGUMENT automatic fallback', () => {
    it('retries once without thinkingConfig, logs keys without API key, and remembers the model', async () => {
      const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
      const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {})
      const sentBodies = []

      global.fetch = jest.fn(async (_url, opts) => {
        const parsed = JSON.parse(opts.body)
        sentBodies.push(parsed)
        if (parsed.generationConfig.thinkingConfig) {
          return {
            ok: false,
            status: 400,
            text: async () => 'INVALID_ARGUMENT: thinkingConfig not supported'
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: '["నమస్కారం"]' }] } }]
          })
        }
      })

      try {
        // First call: sends thinkingConfig -> 400 -> retries without thinkingConfig -> succeeds
        const first = await callLLM('Translate to Telugu', 'google', { lowLatency: true, maxTokens: 1024, temperature: 0.2 })
        expect(first).toBe('["నమస్కారం"]')
        expect(sentBodies).toHaveLength(2)
        expect(sentBodies[0].generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'MINIMAL' })
        expect(sentBodies[1].generationConfig.thinkingConfig).toBeUndefined()

        // Error log includes body/config keys and NEVER leaks the API key
        const errLogs = errSpy.mock.calls.map(c => c.join(' '))
        expect(errLogs.some(l => l.includes('bodyKeys=') && l.includes('genConfigKeys=') && l.includes('thinkingConfig'))).toBe(true)
        expect(errLogs.some(l => l.includes('super-secret-test-key-should-never-log'))).toBe(false)
        expect(warnSpy.mock.calls.some(c => c.join(' ').includes('rejected thinkingConfig with 400'))).toBe(true)

        // Second call: remembers the model and skips thinkingConfig on the first attempt
        sentBodies.length = 0
        const second = await callLLM('Translate again', 'google', { lowLatency: true, maxTokens: 1024, temperature: 0.2 })
        expect(second).toBe('["నమస్కారం"]')
        expect(sentBodies).toHaveLength(1)
        expect(sentBodies[0].generationConfig.thinkingConfig).toBeUndefined()
      } finally {
        errSpy.mockRestore()
        warnSpy.mockRestore()
      }
    })
  })
})
