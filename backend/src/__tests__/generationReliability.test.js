// Generation reliability: a broken or short model reply should still give the teacher a full set of questions.
// salvage (one bad question does not lose the batch), "ask for extra" + one top-up (review mode), 0 usable
// questions = an error so the queue retries, and the runaway / empty-reply guards. The model is faked via fetch.
process.env.MINIMAX_API_KEY = process.env.MINIMAX_API_KEY || 'test-key'

const {
  generateQuestions, topUpQuestions, salvageQuestions, parseQuestions, pickToTarget, missingTypes,
  GenerationEmptyError, GenerationRunawayError, repairJson
} = require('../services/questionService.js')

const tf = (q, answer = 'True') => ({ type: 'TF', question: q, options: [{ text: 'True', isCorrect: answer === 'True' }, { text: 'False', isCorrect: answer === 'False' }], answer })
const mcq = (q) => ({ type: 'MCQ', question: q, options: [{ text: 'A1', isCorrect: true }, { text: 'B1', isCorrect: false }], answer: 'A' })
const unmarked = (q) => ({ type: 'TF', question: q, options: [{ text: 'True' }, { text: 'False' }] })
const reply = (content, finish = 'stop') => ({ ok: true, json: async () => ({ choices: [{ message: { content }, finish_reason: finish }], usage: {} }) })
const asJson = (questions) => JSON.stringify({ questions })
const promptOf = (call) => JSON.parse(call[1].body).messages[0].content
const TEXT = 'Normalisation: first normal form keeps one value per cell; second normal form needs the whole key.'
const TF_ONLY = { MCQ: 0, TF: 100, MSQ: 0 }

let fetchMock
beforeEach(() => {
  fetchMock = jest.fn()
  global.fetch = fetchMock
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('salvage: one broken question does not lose the batch', () => {
  it('reads the good questions around a syntax error (the segment-2 kind of failure)', () => {
    const good1 = JSON.stringify(tf('One'))
    const broken = '{"type":"TF","question":"Two" "options":[]}' // missing comma
    const good3 = JSON.stringify(tf('Three', 'False'))
    const raw = `{"questions":[${good1},${broken},${good3}]}`
    expect(() => JSON.parse(raw)).toThrow()
    expect(() => JSON.parse(repairJson(raw))).toThrow() // the repair pass alone cannot fix it
    expect(salvageQuestions(raw).map((q) => q.question)).toEqual(['One', 'Three'])
    expect(parseQuestions(raw, ['TF', 'TF', 'TF']).map((q) => q.question)).toEqual(['One', 'Three'])
  })

  it('handles braces and brackets inside strings, and returns [] when there is no questions array', () => {
    const odd = tf('Is {a} [b] "quoted" fine?')
    expect(salvageQuestions(`{"questions":[${JSON.stringify(odd)}, {bad}]}`)).toEqual([odd])
    expect(salvageQuestions('no json here')).toEqual([])
    expect(salvageQuestions('{"items":[{"a":1}]}')).toEqual([])
  })
})

describe('pickToTarget / missingTypes', () => {
  it('fills each wanted type first, then any leftovers, never more than wanted', () => {
    const qs = [tf('t1'), tf('t2'), mcq('m1'), tf('t3')]
    expect(pickToTarget(qs, ['MCQ', 'TF']).map((q) => q.question)).toEqual(['m1', 't1'])
    expect(pickToTarget(qs, ['MSQ', 'MSQ']).map((q) => q.question)).toEqual(['t1', 't2'])
    expect(pickToTarget([], ['TF'])).toEqual([])
  })

  it('lists only the missing places, by type', () => {
    expect(missingTypes(['TF', 'MCQ', 'TF'], [tf('a')])).toEqual(['MCQ', 'TF'])
    expect(missingTypes(['TF', 'TF'], [tf('a'), tf('b')])).toEqual([])
    expect(missingTypes(['MCQ', 'MCQ'], [tf('a')])).toEqual(['MCQ']) // a stand-in still fills one place
  })
})

describe('generateQuestions', () => {
  it('review mode asks for 1 extra in the same call and keeps the first N good ones (no second call)', async () => {
    fetchMock.mockResolvedValueOnce(reply(asJson([tf('1'), unmarked('bad'), tf('2', 'False'), tf('3'), tf('4'), tf('5')])))
    const out = await generateQuestions(TEXT, { numQuestions: 5, questionTypeMix: TF_ONLY, extra: 1, topUp: true })
    expect(out.map((q) => q.question)).toEqual(['1', '2', '3', '4', '5'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(promptOf(fetchMock.mock.calls[0])).toMatch(/write 6 high-quality quiz questions/)
  })

  it('still short after the extras: one top-up for only the missing count, then stops', async () => {
    fetchMock
      .mockResolvedValueOnce(reply(asJson([tf('1'), unmarked('x'), unmarked('y'), unmarked('z'), tf('2', 'False')])))
      .mockResolvedValueOnce(reply(asJson([tf('3'), tf('4'), tf('5')])))
    const out = await generateQuestions(TEXT, { numQuestions: 5, questionTypeMix: TF_ONLY, extra: 0, topUp: true })
    expect(out.map((q) => q.question)).toEqual(['1', '2', '3', '4', '5'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(promptOf(fetchMock.mock.calls[1])).toMatch(/write 3 high-quality quiz questions/)
  })

  it('a failed top-up keeps what we have (never throws, never a third call)', async () => {
    fetchMock
      .mockResolvedValueOnce(reply(asJson([tf('1'), tf('2')])))
      .mockResolvedValueOnce({ ok: false, status: 529, text: async () => 'overloaded' })
    const out = await generateQuestions(TEXT, { numQuestions: 5, questionTypeMix: TF_ONLY, topUp: true })
    expect(out.map((q) => q.question)).toEqual(['1', '2'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('without topUp (the Question Bank first pass) a short batch is returned as it is', async () => {
    fetchMock.mockResolvedValueOnce(reply(asJson([tf('1')])))
    const out = await generateQuestions(TEXT, { numQuestions: 3, questionTypeMix: TF_ONLY })
    expect(out).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('0 usable questions throws GenerationEmptyError so the queue retries (and no top-up is tried)', async () => {
    fetchMock.mockResolvedValueOnce(reply(asJson([unmarked('a'), unmarked('b')])))
    await expect(generateQuestions(TEXT, { numQuestions: 2, questionTypeMix: TF_ONLY, topUp: true })).rejects.toBeInstanceOf(GenerationEmptyError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    fetchMock.mockResolvedValueOnce(reply('sorry, no JSON'))
    await expect(generateQuestions(TEXT, { numQuestions: 2 })).rejects.toBeInstanceOf(GenerationEmptyError)
  })

  it('a reasoning runaway fails fast (retried by the queue)', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: '', reasoning_content: 'thinking '.repeat(100) }, finish_reason: 'length' }], usage: {} }) })
    await expect(generateQuestions(TEXT, { numQuestions: 2 })).rejects.toBeInstanceOf(GenerationRunawayError)
  })
})

describe('topUpQuestions (Question Bank, after the first save)', () => {
  it('asks only for the missing types and keeps at most that many', async () => {
    fetchMock.mockResolvedValueOnce(reply(asJson([mcq('m1'), mcq('m2'), tf('t9')])))
    const more = await topUpQuestions(TEXT, { numQuestions: 3, questionTypeMix: { MCQ: 100, TF: 0, MSQ: 0 } }, [mcq('have')])
    expect(more.map((q) => q.question)).toEqual(['m1', 'm2'])
    expect(promptOf(fetchMock.mock.calls[0])).toMatch(/write 2 high-quality quiz questions/)
  })

  it('does nothing when the batch is already full', async () => {
    expect(await topUpQuestions(TEXT, { numQuestions: 1, questionTypeMix: TF_ONLY }, [tf('a')])).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
