// A failed transcription request is tried once more (server/network errors only), so one bad
// request no longer silently drops 10 s of the transcript.
jest.mock('../config.js', () => ({ API_URL: '/spandan/api', BASE_PATH: '/spandan', SOCKET_URL: '' }))
import useAuthStore from '../stores/authStore.js'
import { transcribeAudioWithRetry } from '../services/serverTranscriptionService.js'

const blob = () => new Blob([new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4])], { type: 'audio/wav' })
const ok = (text) => ({ ok: true, status: 200, json: async () => ({ text }) })
const fail = (status, statusText) => ({ ok: false, status, statusText, json: async () => ({}) })

describe('transcribeAudioWithRetry', () => {
  let warn
  beforeEach(() => {
    useAuthStore.setState({ token: 't', user: { _id: 'u1', role: 'teacher' }, isAuthenticated: true })
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  it('sends once when the first request works', async () => {
    global.fetch = jest.fn(async () => ok('hello class'))
    expect((await transcribeAudioWithRetry(blob(), { delayMs: 0 })).text).toBe('hello class')
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('retries a server error (502 timeout) and returns the second answer', async () => {
    global.fetch = jest.fn()
      .mockResolvedValueOnce(fail(502, 'Bad Gateway'))
      .mockResolvedValueOnce(ok('second try'))
    expect((await transcribeAudioWithRetry(blob(), { delayMs: 0 })).text).toBe('second try')
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('retries a network failure', async () => {
    global.fetch = jest.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(ok('back again'))
    expect((await transcribeAudioWithRetry(blob(), { delayMs: 0 })).text).toBe('back again')
  })

  it('gives up after one retry', async () => {
    global.fetch = jest.fn(async () => fail(500, 'Internal Server Error'))
    await expect(transcribeAudioWithRetry(blob(), { delayMs: 0 })).rejects.toMatchObject({ status: 500 })
    expect(global.fetch).toHaveBeenCalledTimes(2)
  })

  it('does not retry a client error such as an expired login', async () => {
    global.fetch = jest.fn(async () => fail(401, 'Unauthorized'))
    await expect(transcribeAudioWithRetry(blob(), { delayMs: 0 })).rejects.toMatchObject({ status: 401 })
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })
})
