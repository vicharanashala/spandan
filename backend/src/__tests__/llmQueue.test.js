const {
  enqueueSharedLLM,
  PRIORITY_CAPTION,
  PRIORITY_TOPIC,
  MAX_SHARED_LLM_RPM,
  resetSharedLLMQueueForTests
} = require('../services/llmQueue.js')

describe('Shared LLM priority queue', () => {
  beforeEach(() => {
    resetSharedLLMQueueForTests()
  })

  it('keeps shared quota strictly under Gemini free tier 15 req/min', () => {
    expect(MAX_SHARED_LLM_RPM).toBeLessThan(15)
  })

  it('runs caption translation ahead of queued topic extraction and logs queueLen & wait time', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const order = []
      const sleep = jest.fn(async () => {})
      let fakeNow = 100000
      const now = () => fakeNow

      // Fill the window with 1 request (maxRpm=1 so the next items queue while sleeping)
      const first = enqueueSharedLLM(async () => {
        order.push('first')
        return 'first'
      }, { priority: PRIORITY_TOPIC, label: 'topic:0', sleep, now, maxRpm: 1 })

      const topicJob = enqueueSharedLLM(async () => {
        order.push('topic')
        return 'topic'
      }, { priority: PRIORITY_TOPIC, label: 'topic:1', sleep, now, maxRpm: 1 })

      const captionJob = enqueueSharedLLM(async () => {
        order.push('caption')
        return 'caption'
      }, { priority: PRIORITY_CAPTION, label: 'caption:te', sleep, now, maxRpm: 1 })

      await Promise.all([first, topicJob, captionJob])

      // Caption jumped ahead of queued topic job!
      expect(order).toEqual(['first', 'caption', 'topic'])
      expect(sleep).toHaveBeenCalled()

      const logs = logSpy.mock.calls.map(c => c.join(' '))
      expect(logs.some(l => l.includes('queueLen='))).toBe(true)
      expect(logs.some(l => l.includes('waitedMs='))).toBe(true)
      expect(logs.some(l => l.includes('[llm-queue] waiting'))).toBe(true)
    } finally {
      logSpy.mockRestore()
    }
  })

  it('dedupes identical queued tasks sharing the same dedupeKey', async () => {
    const sleep = jest.fn(async () => {})
    let fakeNow = 200000
    const now = () => fakeNow
    const fn = jest.fn(async () => 'translated-ok')

    // Occupy the single RPM slot so the next two identical tasks sit in the queue together
    const blocker = enqueueSharedLLM(async () => 'blocker', { priority: PRIORITY_CAPTION, label: 'blocker', sleep, now, maxRpm: 1 })
    const p1 = enqueueSharedLLM(fn, { priority: PRIORITY_CAPTION, label: 'caption:ml', dedupeKey: 'ytcap:v1:ml:0-6', sleep, now, maxRpm: 1 })
    const p2 = enqueueSharedLLM(fn, { priority: PRIORITY_CAPTION, label: 'caption:ml', dedupeKey: 'ytcap:v1:ml:0-6', sleep, now, maxRpm: 1 })

    const [, r1, r2] = await Promise.all([blocker, p1, p2])
    expect(r1).toBe('translated-ok')
    expect(r2).toBe('translated-ok')
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('drops queued tasks when shouldCancel() returns true', async () => {
    const sleep = jest.fn(async () => {})
    let fakeNow = 300000
    const now = () => fakeNow
    const fn = jest.fn(async () => 'should-not-run')

    const blocker = enqueueSharedLLM(async () => 'blocker', { priority: PRIORITY_CAPTION, label: 'blocker', sleep, now, maxRpm: 1 })
    const cancelled = enqueueSharedLLM(fn, {
      priority: PRIORITY_CAPTION,
      label: 'caption:ml',
      shouldCancel: () => true,
      sleep,
      now,
      maxRpm: 1
    })

    const [, res] = await Promise.all([blocker, cancelled])
    expect(res).toBeUndefined()
    expect(fn).not.toHaveBeenCalled()
  })
})
