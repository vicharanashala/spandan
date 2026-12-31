// Unit tests for the pure question-generation helpers: the prompt builder and the
// model-response parser. These guard the quality rules (no meta-reference leaks,
// difficulty-driven Bloom emphasis) and the JSON parsing/normalization.
import { buildQuestionPrompt, parseQuestions, parseOptions, applyAnswerField } from '../services/questionService.js'

describe('buildQuestionPrompt', () => {
  const transcript = 'The O-ring contracted in the cold and let gas leak, destroying the shuttle.'

  it('frames the input as SESSION CONTENT, not SOURCE MATERIAL', () => {
    const p = buildQuestionPrompt(transcript, ['MCQ'], 'medium')
    expect(p).toContain('SESSION CONTENT:')
    expect(p).not.toContain('SOURCE MATERIAL:')
    expect(p).toContain(transcript)
  })

  it('bans the leaky meta-reference wording (incl. speaker/narrator/presenter/author)', () => {
    const p = buildQuestionPrompt(transcript, ['TF'], 'hard')
    // The wording rules must forbid the terms we saw leaking, in the segment AND paste flows.
    expect(p).toContain('source material')
    for (const w of ['"speaker"', '"narrator"', '"presenter"', '"author"']) {
      expect(p).toContain(w)
    }
    expect(p).toContain('the speaker said')
  })

  it('drives how hard the questions are from the difficulty (honors the teacher setting)', () => {
    const easy = buildQuestionPrompt(transcript, ['MCQ', 'TF'], 'easy')
    const medium = buildQuestionPrompt(transcript, ['MCQ', 'TF'], 'medium')
    const hard = buildQuestionPrompt(transcript, ['MCQ', 'TF'], 'hard')
    expect(easy).toContain('EASY questions')
    expect(easy).toContain('Remember and Understand')
    expect(easy).toContain('plainly true or plainly false')
    expect(easy).not.toMatch(/subtly right|wrong only on careful thought|Analyze and Evaluate/)
    expect(medium).toContain('MEDIUM questions: a little difficult')
    expect(medium).toContain('Understand and Apply')
    expect(medium).not.toMatch(/subtly right/)
    expect(hard).toContain('HARD questions: inference-based')
    expect(hard).toContain('Analyze and Evaluate')
    expect(hard).toContain('subtly right OR subtly wrong')
    expect(buildQuestionPrompt(transcript, ['MCQ'], undefined)).toContain('MEDIUM questions')
  })

  it('asks for the session own simple language at every difficulty, never "tough" wording', () => {
    for (const level of ['easy', 'medium', 'hard']) {
      const p = buildQuestionPrompt(transcript, ['MCQ'], level)
      expect(p).toMatch(/SIMPLE LANGUAGE \(every difficulty\)/)
      expect(p).toMatch(/session's own words/)
      expect(p).toMatch(/more thinking, not harder vocabulary/)
      expect(p).not.toMatch(/genuinely tough/)
    }
  })

  it('asks the model to check each marked option against the session', () => {
    for (const level of ['easy', 'medium', 'hard']) {
      expect(buildQuestionPrompt(transcript, ['MSQ'], level)).toMatch(/check every option against the session/)
    }
  })

  it('never asks the model to output the Bloom label', () => {
    const p = buildQuestionPrompt(transcript, ['MCQ'], 'hard')
    expect(p).toMatch(/do not label or mention them/i)
  })

  it('includes an instruction line for each requested type', () => {
    const p = buildQuestionPrompt(transcript, ['MCQ', 'TF', 'MSQ'], 'medium')
    expect(p).toMatch(/1\. MCQ:/)
    expect(p).toMatch(/2\. T\/F:/)
    expect(p).toMatch(/3\. MSQ:/)
  })

  it('reflects the requested count in the header', () => {
    const p = buildQuestionPrompt(transcript, ['MCQ', 'TF'], 'medium')
    expect(p).toContain('write 2 high-quality quiz questions')
  })
})

describe('parseQuestions', () => {
  const expected = ['MCQ']

  it('parses a clean JSON response', () => {
    const raw = JSON.stringify({
      questions: [{
        type: 'MCQ',
        question: 'What sealed the booster?',
        options: [
          { text: 'An O-ring', isCorrect: true },
          { text: 'A bolt', isCorrect: false },
          { text: 'Weld', isCorrect: false },
          { text: 'Tape', isCorrect: false }
        ],
        explanation: 'The O-ring seals it.'
      }]
    })
    const out = parseQuestions(raw, expected)
    expect(out).toHaveLength(1)
    expect(out[0].type).toBe('MCQ')
    expect(out[0].question).toBe('What sealed the booster?')
    expect(out[0].options).toHaveLength(4)
    expect(out[0].options.filter(o => o.isCorrect)).toHaveLength(1)
    expect(out[0].explanation).toBe('The O-ring seals it.')
  })

  it('parses JSON wrapped in a ```json markdown fence', () => {
    const raw = '```json\n{"questions":[{"type":"TF","question":"Cold shrinks rubber?","options":[{"text":"True","isCorrect":true},{"text":"False","isCorrect":false}],"explanation":"yes"}]}\n```'
    const out = parseQuestions(raw, ['TF'])
    expect(out).toHaveLength(1)
    expect(out[0].type).toBe('TF')
  })

  it('returns [] on malformed / non-JSON responses instead of throwing', () => {
    expect(parseQuestions('sorry, I cannot do that', expected)).toEqual([])
    expect(parseQuestions('', expected)).toEqual([])
    expect(parseQuestions('{ not valid json', expected)).toEqual([])
  })

  it('falls back to the expected type when the model omits it', () => {
    const raw = JSON.stringify({ questions: [{ question: 'Q?', options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: true }, { text: 'C', isCorrect: false }], explanation: '' }] })
    const out = parseQuestions(raw, ['MSQ'])
    expect(out[0].type).toBe('MSQ')
  })

  it('drops questions without a valid answer key and keeps the rest', () => {
    const ok = { type: 'MCQ', question: 'Kept?', options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }] }
    const raw = JSON.stringify({ questions: [
      ok,
      { type: 'TF', question: 'Nothing marked', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: false }] },
      { type: 'MCQ', question: 'Two marked', options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: true }] },
      { type: 'MSQ', question: 'One ticked', options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }, { text: 'C', isCorrect: false }] },
      { type: 'MCQ', question: 'No options', options: [] },
      { type: 'TF', question: 'Odd pair', options: [{ text: 'Yes', isCorrect: true }, { text: 'No', isCorrect: false }] }
    ] })
    const out = parseQuestions(raw, ['MCQ'])
    expect(out.map(q => q.question)).toEqual(['Kept?'])
  })

  it('returns [] when every question lacks a valid answer key', () => {
    const raw = JSON.stringify({ questions: [{ type: 'TF', question: 'Nothing marked', options: [{ text: 'True' }, { text: 'False' }] }] })
    expect(parseQuestions(raw, ['TF'])).toEqual([])
  })
})

describe('parseOptions', () => {
  it('normalizes True/False options and preserves the correct mark', () => {
    const out = parseOptions([
      { text: 'False', isCorrect: true },
      { text: 'True', isCorrect: false }
    ], 'TF')
    expect(out).toEqual([
      { text: 'True', isCorrect: false },
      { text: 'False', isCorrect: true }
    ])
  })

  it('keeps multiple correct answers for MSQ', () => {
    const out = parseOptions([
      { text: 'A', isCorrect: true },
      { text: 'B', isCorrect: false },
      { text: 'C', isCorrect: true },
      { text: 'D', isCorrect: false }
    ], 'MSQ')
    expect(out.filter(o => o.isCorrect).map(o => o.text)).toEqual(['A', 'C'])
  })

  it('never invents options or a correct answer when MCQ options are missing/too few', () => {
    expect(parseOptions([], 'MCQ')).toEqual([])
    expect(parseOptions([{ text: 'Only one', isCorrect: true }], 'MCQ')).toEqual([])
  })

  it('never guesses that True is correct for a True/False the model left unmarked or odd', () => {
    expect(parseOptions([{ text: 'True' }, { text: 'False' }], 'TF').filter(o => o.isCorrect)).toHaveLength(0)
    expect(parseOptions([{ text: 'Yes', isCorrect: true }, { text: 'No' }], 'TF').filter(o => o.isCorrect)).toHaveLength(0)
  })

  it('counts only a real true as correct (not the string "false")', () => {
    const out = parseOptions([{ text: 'A', isCorrect: 'false' }, { text: 'B', correct: true }], 'MCQ')
    expect(out.map(o => o.isCorrect)).toEqual([false, true])
  })
})

describe('answer field (the model names the answer separately)', () => {
  const opts = (...marks) => marks.map((m, i) => ({ text: String.fromCharCode(65 + i) + 'x', isCorrect: m }))

  it('asks the model for an "answer" field for every type', () => {
    const p = buildQuestionPrompt('t', ['MCQ', 'TF', 'MSQ'], 'medium')
    expect(p).toMatch(/MUST have an "answer" field/)
    expect(p).toContain('"answer": "A"')
    expect(p).toContain('"answer": "True"')
    expect(p).toContain('"answer": ["A", "C"]')
  })

  it('rescues a True/False the model left unmarked', () => {
    const raw = JSON.stringify({ questions: [{ type: 'TF', question: 'Q', options: [{ text: 'True' }, { text: 'False' }], answer: 'False' }] })
    const out = parseQuestions(raw, ['TF'])
    expect(out).toHaveLength(1)
    expect(out[0].options).toEqual([{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: true }])
  })

  it('reads letters, lists, "Option B", "B)" and the option text', () => {
    expect(applyAnswerField(opts(false, false, false), 'B', 'MCQ').map(o => o.isCorrect)).toEqual([false, true, false])
    expect(applyAnswerField(opts(false, false, false), 'Option C', 'MCQ').map(o => o.isCorrect)).toEqual([false, false, true])
    expect(applyAnswerField(opts(false, false, false), 'b)', 'MCQ').map(o => o.isCorrect)).toEqual([false, true, false])
    expect(applyAnswerField(opts(false, false, false), 'Cx', 'MCQ').map(o => o.isCorrect)).toEqual([false, false, true])
    expect(applyAnswerField(opts(false, false, false, false), ['A', 'C'], 'MSQ').map(o => o.isCorrect)).toEqual([true, false, true, false])
    expect(applyAnswerField([{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: false }], true, 'TF').map(o => o.isCorrect)).toEqual([true, false])
  })

  it('the field decides when it disagrees with the ticks', () => {
    expect(applyAnswerField(opts(true, false, false), 'C', 'MCQ').map(o => o.isCorrect)).toEqual([false, false, true])
  })

  it('keeps the ticks when the field is missing or unreadable', () => {
    for (const a of [undefined, null, '', 'Z', 'not an option', ['A', 'Q']]) {
      expect(applyAnswerField(opts(false, true, false), a, 'MCQ').map(o => o.isCorrect)).toEqual([false, true, false])
    }
  })

  it('a field that breaks the rule still gets the question dropped', () => {
    const raw = JSON.stringify({ questions: [{ type: 'MSQ', question: 'Q', options: opts(true, true, false), answer: ['A'] }] })
    expect(parseQuestions(raw, ['MSQ'])).toEqual([])
  })
})
