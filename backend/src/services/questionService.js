import dotenv from 'dotenv'
dotenv.config()
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import Room from '../models/Room.js'
import { config, AI_PROVIDERS } from '../config.js'
import { answerKeyProblem } from './answerKey.js'

// Re-export for convenience
export { AI_PROVIDERS }

export const createQuestion = async (data, createdBy) => {
  const question = new Question({
    roomId: data.roomId,  // Use roomId to match Question model
    question: data.question,
    options: data.options,
    explanation: data.explanation || '',
    type: data.type || 'MCQ',
    status: data.status || 'pending',  // pending for manual, approved for AI
    segmentIndex: data.segmentIndex || 0,
    timeToAnswer: data.timer || data.timeToAnswer || 30,
    points: data.points || 100,
    createdBy
  })

  await question.save()
  return question
}

export const getQuestionById = async (id) => {
  const question = await Question.findById(id).populate('createdBy', 'name email')
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  return question
}

export const getQuestionsByRoom = async (roomId) => {
  return Question.find({ roomId: roomId }).sort({ createdAt: 1 })
}

export const updateQuestion = async (questionId, updates, userId) => {
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  // Check ownership
  if (question.createdBy.toString() !== userId.toString()) {
    throw new Error('Not authorized to update this question')
  }
  
  Object.assign(question, updates)
  await question.save()
  
  return question
}

export const deleteQuestion = async (questionId, userId) => {
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  if (question.createdBy.toString() !== userId.toString()) {
    throw new Error('Not authorized to delete this question')
  }
  
  await Question.findByIdAndDelete(questionId)
  
  // Also delete related responses
  await Response.deleteMany({ question: questionId })
  
  return true
}

export const setActiveQuestion = async (roomId, questionId) => {
  // Deactivate all questions in the room
  await Question.updateMany(
    { roomId: roomId },
    { $set: { isActive: false } }
  )
  
  // Activate the specified question
  const question = await Question.findByIdAndUpdate(
    questionId,
    { $set: { isActive: true } },
    { new: true }
  )
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  // Update room's currentQuestion
  await Room.findByIdAndUpdate(roomId, { currentQuestion: questionId })
  
  return question
}

export const submitResponse = async (data, studentId) => {
  const { questionId, selectedOption, responseTime } = data
  
  // Get the question to check correct answer
  const question = await Question.findById(questionId)
  
  if (!question) {
    throw new Error('Question not found')
  }
  
  const isCorrect = selectedOption === question.correctOptionIndex
  
  const response = new Response({
    question: questionId,
    roomId: question.roomId,
    studentId: studentId,
    selectedOption,
    isCorrect,
    responseTime
  })

  await response.save()
  
  return response
}

export const getResponsesByQuestion = async (questionId) => {
  return Response.find({ question: questionId })
    .populate('student', 'name email')
    .sort({ createdAt: -1 })
}

export const getResponsesByRoom = async (roomId) => {
  return Response.find({ roomId: roomId })
    .populate('studentId', 'name email')
    .sort({ createdAt: -1 })
}

export const getQuestionResults = async (questionId) => {
  const responses = await Response.find({ question: questionId })
  
  const totalResponses = responses.length
  
  if (totalResponses === 0) {
    return {
      totalResponses: 0,
      results: {},
      correctPercentage: 0
    }
  }
  
  const results = {}
  let correctCount = 0
  
  responses.forEach(response => {
    const option = response.selectedOption
    results[option] = (results[option] || 0) + 1
    
    if (response.isCorrect) {
      correctCount++
    }
  })
  
  return {
    totalResponses,
    results,
    correctPercentage: Math.round((correctCount / totalResponses) * 100)
  }
}

// Question Type Mix helper
function getQuestionTypeMix(numQuestions) {
  const types = []
  
  if (numQuestions === 1) {
    types.push('MCQ')
  } else if (numQuestions === 2) {
    types.push('MCQ', 'TF')
  } else if (numQuestions === 3) {
    types.push('MCQ', 'TF', 'MSQ')
  } else {
    const mcqCount = Math.round(numQuestions * 0.5)
    const tfCount = Math.round(numQuestions * 0.3)
    const msqCount = numQuestions - mcqCount - tfCount
    
    for (let i = 0; i < mcqCount; i++) types.push('MCQ')
    for (let i = 0; i < tfCount; i++) types.push('TF')
    for (let i = 0; i < msqCount; i++) types.push('MSQ')
  }
  
  return types.slice(0, numQuestions)
}

// Generate question types from provided mix percentages
function generateFromMix(questionTypeMix, numQuestions) {
  const { MCQ = 0, TF = 100, MSQ = 0 } = questionTypeMix
  const total = MCQ + TF + MSQ

  // Guard against an all-zero mix (avoids divide-by-zero → NaN counts)
  if (total <= 0) {
    return getQuestionTypeMix(numQuestions)
  }

  const mcqCount = Math.round((MCQ / total) * numQuestions)
  const tfCount = Math.round((TF / total) * numQuestions)
  const msqCount = numQuestions - mcqCount - tfCount
  
  const types = []
  for (let i = 0; i < mcqCount; i++) types.push('MCQ')
  for (let i = 0; i < tfCount; i++) types.push('TF')
  for (let i = 0; i < msqCount; i++) types.push('MSQ')
  
  // Shuffle to mix them up nicely
  for (let i = types.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [types[i], types[j]] = [types[j], types[i]]
  }
  
  return types.slice(0, numQuestions)
}

// Build prompt for question generation
// How hard the questions are follows the teacher-set difficulty: Easy = easy (main points, no tricks),
// Medium = a little difficult (one step of thinking), Hard = inference-based. The language stays simple
// at every level (WORDING below). Bloom levels guide the model only; never saved/shown.
const LEVELS = {
  easy: {
    goal: 'EASY questions: they check that the student followed the main points of the session. A student who listened should get them right quickly.',
    mcq: 'the 3 wrong options are believable but clearly wrong to a student who followed the session',
    tf: 'A clear statement about one main point of the session, plainly true or plainly false (no trick wording).',
    msq: 'each wrong option is clearly wrong to a student who followed the session',
    how: [
      'Ask about the main ideas the session stated clearly: what an idea means, why it was said, or a simple example of it. One idea per question.',
      'Lean toward the Remember and Understand levels. Do not ask about small details, numbers or exact wording.',
      'No tricks: no double negatives, no "subtly wrong" statements, no option that is almost right.'
    ]
  },
  medium: {
    goal: 'MEDIUM questions: a little difficult. Each needs one step of thinking beyond what was said, never a simple fact lookup or a restatement of a line.',
    mcq: 'the 3 distractors must be plausible misconceptions, wrong on a moment\'s thought',
    tf: 'A plausible statement that is right or wrong for a reason the student must think about (one step of thinking).',
    msq: 'every unmarked option must be a plausible misconception',
    how: [
      'Test understanding and simple application: rephrase an idea, apply it to a small everyday example, or ask why it is true.',
      'Lean toward the Understand and Apply levels, with some Analyze.',
      'Wrong options are plausible: wrong on a moment\'s thought, not obviously wrong.'
    ]
  },
  hard: {
    goal: 'HARD questions: inference-based. The answer is not stated in the session; the student must reason it out from the session\'s ideas.',
    mcq: 'the 3 distractors must be plausible misconceptions, wrong only on careful thought',
    tf: 'A plausible-sounding but subtly right OR subtly wrong generalization/inference.',
    msq: 'every unmarked option must be a plausible misconception, wrong only on careful thought',
    how: [
      'Every question needs inference: apply the session\'s logic to a NEW everyday example/scenario, ask WHY something holds, or present a plausible generalization that is subtly wrong. Inference beyond what is stated is expected, as long as the session\'s own logic clearly supports it.',
      'Skew toward the Analyze and Evaluate levels: most questions should need multi-step reasoning or spotting a subtly flawed inference.',
      'Distractors and false statements target REAL misconceptions: intuitive and plausible, wrong only on careful thought, never obviously wrong.'
    ]
  }
}

export function buildQuestionPrompt(transcript, questionTypes, difficulty) {
  const diff = String(difficulty || 'medium').toLowerCase()
  const level = LEVELS[diff] || LEVELS.medium
  const typeInstructions = questionTypes.map((type, index) => {
    switch (type) {
      case 'MCQ':
        return `${index + 1}. MCQ: One-sentence question with 4 options (A–D), exactly ONE correct; ${level.mcq}. Mark the correct answer.`
      case 'TF':
        return `${index + 1}. T/F: ${level.tf} Mark the correct answer.`
      case 'MSQ':
        return `${index + 1}. MSQ: One-sentence question with 2–4 correct options (out of 4–5); ${level.msq}. Mark ALL correct options.`
      default:
        return ''
    }
  }).join('\n')

  return `You are an expert educational assessment designer. Using ONLY the session content below, write ${questionTypes.length} high-quality quiz questions.

SESSION CONTENT:
${transcript}

DIFFICULTY: ${diff.toUpperCase()}
${level.goal}

QUESTION TYPES (produce exactly these, in this order):
${typeInstructions}

HOW TO WRITE GOOD QUESTIONS:
- One sentence each, answerable in ~15 seconds.
${level.how.map((h) => `- ${h}`).join('\n')}
- Bloom levels only guide YOU while writing: do not label or mention them anywhere in the output.
- The "explanation" is a brief "why" that TEACHES: state what makes the answer correct and why the tempting alternative is wrong, in one or two sentences.

WORDING:
- SIMPLE LANGUAGE (every difficulty): write the question, options and explanation in the same plain voice as the session. Use the session's own words, terms and examples; short, plain sentences. Do not bring in technical terms, names or jargon the session did not use, and do not swap a simple word for a fancier one. A harder question asks for more thinking, not harder vocabulary.
- Write each question so it stands on its own as a direct subject-knowledge question.
- Do NOT point at the material with lazy stems. Never use the words "source material", "source", "transcript", "transcription", "passage", "text", "excerpt", "recording", "audio", "context", "speaker", "narrator", "presenter", or "author", and never refer to whoever produced the content as "the speaker" in ANY form (e.g. "the speaker said/mentioned/states/explains/argues/concludes", "as per the speaker", "the speaker's point"), nor open with "According to the source/passage/text".
- ONLY when a question is genuinely about HOW an idea was framed or illustrated may you refer to "the session", "the discussion", or "the instructor" — never "the speaker" or "the source material".
  BAD:  "According to the source material, what caused the failure?"
  GOOD: "A single low-cost component caused a total system failure — what does this best demonstrate about complex engineered systems?"

OUTPUT FORMAT (respond ONLY with valid JSON):
{
  "questions": [
    {
      "type": "MCQ",
      "question": "The question text here?",
      "options": [
        { "text": "Option A", "isCorrect": true },
        { "text": "Option B", "isCorrect": false },
        { "text": "Option C", "isCorrect": false },
        { "text": "Option D", "isCorrect": false }
      ],
      "answer": "A",
      "explanation": "Brief explanation of the answer"
    },
    {
      "type": "TF",
      "question": "The statement here?",
      "options": [
        { "text": "True", "isCorrect": true },
        { "text": "False", "isCorrect": false }
      ],
      "answer": "True",
      "explanation": "Brief explanation"
    },
    {
      "type": "MSQ",
      "question": "The question here?",
      "options": [
        { "text": "Option A", "isCorrect": true },
        { "text": "Option B", "isCorrect": false },
        { "text": "Option C", "isCorrect": true },
        { "text": "Option D", "isCorrect": false }
      ],
      "answer": ["A", "C"],
      "explanation": "Brief explanation of which options are correct"
    }
  ]
}

IMPORTANT:
- Respond ONLY with valid JSON, no markdown or additional text
- EVERY question MUST have an "answer" field that names its correct option(s), matching the options marked "isCorrect": true: for MCQ one letter ("B"), for True/False "True" or "False", for MSQ a list of letters (["A", "C"]); letters follow the order of the options (A = first)
- Before you write each "answer", check every option against the session: mark an option correct only if the session clearly says or supports it; an option the session rejected or argued against is wrong
- Make questions clear and unambiguous, in plain language a student who attended the session would use
- Base every question ONLY on the session content; use no outside knowledge
- Honor the DIFFICULTY level described above (EASY = easy, MEDIUM = a little difficult, HARD = inference-based); the language stays simple at every level
- For MSQ, ensure at least 2 options are correct
- Ensure all options are distinct and that ONLY the marked option(s) are correct; every unmarked option must be genuinely incorrect, with no option that could be argued as an alternative correct answer
- For True/False questions, balance the correct answers across the set — roughly half should be correct "True" and half correct "False"; do not make most statements True (or most False)`
}

// Thrown when a generation completes but yields zero usable questions. Returning a bare []
// makes BullMQ treat the job as *successful*, so its retry never fires; throwing this lets the
// queue's `attempts` retry recover server-side and fast (P0-C).
export class GenerationEmptyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GenerationEmptyError'
  }
}

// Thrown when the reasoning model runs away — it either hit the token ceiling with no answer, or
// returned a very large blob of reasoning prose with no questions JSON. Distinct from
// GenerationEmptyError so runaways are countable and can be handled differently (P1). Both feed
// the same BullMQ retry via a thrown error.
export class GenerationRunawayError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GenerationRunawayError'
  }
}

// A response this large that carries no questions JSON is a reasoning runaway, not a real answer
// (valid batches are ~1-3k chars). Safely above any legitimate multi-question payload.
const RUNAWAY_CHARS = 15000

// Best-effort repair for near-valid model JSON (P0-B): strip trailing commas and balance any
// unclosed braces/brackets (the segment-2 failure was one missing brace). Runs ONLY on the
// already-failing parse path, so it can only turn a guaranteed failure into a possible success —
// it never touches a payload that already parsed.
export function repairJson(str) {
  let s = String(str).trim()
  s = s.replace(/,\s*([}\]])/g, '$1') // trailing commas before } or ]
  const stack = []
  let inStr = false, esc = false
  for (const ch of s) {
    if (esc) { esc = false; continue }
    if (ch === '\\') { esc = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === '{' || ch === '[') stack.push(ch)
    else if (ch === '}') { if (stack[stack.length - 1] === '{') stack.pop() }
    else if (ch === ']') { if (stack[stack.length - 1] === '[') stack.pop() }
  }
  if (inStr) s += '"' // close an unterminated string
  while (stack.length) s += (stack.pop() === '{' ? '}' : ']')
  return s.replace(/,\s*([}\]])/g, '$1')
}

// Reads the question objects of a "questions" array one at a time (each top-level {...} inside it), so a
// syntax error in one question only loses that question. Used only when the whole reply cannot be parsed.
export function salvageQuestions(str) {
  const s = String(str)
  const key = s.search(/"questions"\s*:\s*\[/)
  if (key === -1) return []
  const out = []
  let depth = 0, start = -1, inStr = false, esc = false
  for (let i = s.indexOf('[', key) + 1; i < s.length; i++) {
    const ch = s[i]
    if (esc) { esc = false; continue }
    if (ch === '\\') { esc = true; continue }
    if (ch === '"') { inStr = !inStr; continue }
    if (inStr) continue
    if (ch === '{') { if (depth === 0) start = i; depth++ }
    else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start !== -1) {
        const chunk = s.slice(start, i + 1)
        try { out.push(JSON.parse(chunk)) } catch {
          try { out.push(JSON.parse(repairJson(chunk))) } catch { /* this question is lost, keep the rest */ }
        }
        start = -1
      }
    } else if (ch === ']' && depth === 0) break
  }
  return out.filter((q) => q && typeof q === 'object' && !Array.isArray(q))
}

// Parse questions from AI response
export function parseQuestions(responseText, expectedTypes) {
  try {
    let jsonStr = responseText
    
    const jsonMatch = responseText.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
    if (jsonMatch) {
      jsonStr = jsonMatch[1]
    }
    
    const objMatch = jsonStr.match(/\{[\s\S]*\}/)
    let candidate
    if (objMatch) {
      candidate = objMatch[0]
    } else {
      // No closing brace (truncated output): take from the first `{` to the end and let the
      // repair pass close it, instead of failing outright.
      const start = jsonStr.indexOf('{')
      if (start === -1) {
        throw new Error('No JSON found in response')
      }
      candidate = jsonStr.slice(start)
    }

    let parsed
    try {
      parsed = JSON.parse(candidate)
    } catch (err) {
      // P0-B: a single missing brace or trailing comma shouldn't cost a full regeneration —
      // repair once and re-parse.
      try {
        parsed = JSON.parse(repairJson(candidate))
        console.warn(`[gen:parse] recovered malformed JSON via repair pass (${err?.message || err})`)
      } catch {
        // Still broken (e.g. a missing comma in the middle): read the questions one by one, so one bad
        // question does not lose the whole batch. If none can be read, the outer catch handles it.
        const salvaged = salvageQuestions(candidate)
        if (!salvaged.length) throw err
        parsed = { questions: salvaged }
        console.warn(`[gen:parse] salvaged ${salvaged.length} question(s) from malformed JSON (${err?.message || err})`)
      }
    }
    const questions = parsed.questions || []
    
    const mapped = questions.map((q, index) => ({
      id: `q_${Date.now()}_${index}`,
      type: q.type || expectedTypes[index] || 'MCQ',
      question: q.question || 'Question text missing',
      options: applyAnswerField(parseOptions(q.options || [], q.type), q.answer, q.type || expectedTypes[index] || 'MCQ'),
      explanation: q.explanation || '',
      segmentIndex: 0,
      createdAt: new Date().toISOString()
    }))
    // A question without a valid answer key never reaches the teacher: drop it (logged) rather than
    // guess which option is correct.
    return mapped.filter((q, index) => {
      const problem = answerKeyProblem(q)
      if (problem) console.warn(`[gen:answer-key] dropped question ${index + 1} (${q.type}): ${problem}`)
      return !problem
    })
  } catch (error) {
    // Log the RAW model text so a failure is diagnosable instead of a silent []. Truncate huge
    // responses (keep head + tail) so logs stay readable.
    const raw = typeof responseText === 'string' ? responseText : String(responseText ?? '')
    const shown = raw.length > 2000
      ? raw.slice(0, 1000) + `\n…[${raw.length - 2000} chars truncated]…\n` + raw.slice(-1000)
      : raw
    console.error('Failed to parse questions:', error?.message || error)
    console.error(`[gen:parse-fail] raw model response (${raw.length} chars): ${shown}`)
    return []
  }
}

// The model also names the answer in a separate "answer" field (a letter, a list of letters, "True"/"False", or the
// option text). When that field can be read it decides which options are correct (it is harder for the model to skip
// than a tick); when it is missing or unreadable the ticks stay as they are. The answer-key rule still runs after.
export function applyAnswerField(options, answer, type) {
  if (!Array.isArray(options) || options.length < 2 || answer === undefined || answer === null || answer === '') return options
  const items = Array.isArray(answer) ? answer : [answer]
  const idx = new Set()
  for (const raw of items) {
    let i = -1
    if (typeof raw === 'boolean') {
      if (type === 'TF') i = options.findIndex((o) => o.text.toLowerCase() === String(raw))
    } else {
      const a = String(raw ?? '').trim()
      const letter = a.replace(/^option\s+/i, '').replace(/[).:]$/, '')
      if (/^[A-Za-z]$/.test(letter) && type !== 'TF') i = letter.toUpperCase().charCodeAt(0) - 65
      if (i < 0 || i >= options.length) i = options.findIndex((o) => o.text.trim().toLowerCase() === a.toLowerCase())
    }
    if (i < 0 || i >= options.length) return options // unreadable: keep the ticks
    idx.add(i)
  }
  if (!idx.size) return options
  return options.map((o, i) => ({ ...o, isCorrect: idx.has(i) }))
}

// Parse options ensuring correct structure
export function parseOptions(options, type) {
  if (type === 'TF') {
    // For True/False, use AI-provided options if valid
    if (Array.isArray(options) && options.length === 2) {
      const trueIdx = options.findIndex(o => (o.text || '').toLowerCase().startsWith('true'))
      const falseIdx = options.findIndex(o => (o.text || '').toLowerCase().startsWith('false'))
      
      if (trueIdx !== -1 && falseIdx !== -1) {
        // Return with correct marking preserved
        return [
          { text: 'True', isCorrect: !!options[trueIdx].isCorrect },
          { text: 'False', isCorrect: !!options[falseIdx].isCorrect }
        ]
      }
    }
    // Not a usable True/False pair: return it unmarked so the answer-key check drops the question
    // (never guess that "True" is correct)
    return [
      { text: 'True', isCorrect: false },
      { text: 'False', isCorrect: false }
    ]
  }

  // Fewer than two options: return none so the answer-key check drops the question (no placeholders)
  if (!Array.isArray(options) || options.length < 2) return []

  return options.map(opt => ({
    text: String(opt?.text || opt?.option || ''),
    isCorrect: opt?.isCorrect === true || opt?.correct === true
  }))
}

// MiniMax API call
async function generateWithMiniMax(prompt) {
  const response = await fetch('https://api.minimax.io/v1/text/chatcompletion_v2', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.minimaxApiKey}`
    },
    body: JSON.stringify({
      model: 'MiniMax-M2.7',
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 8000,
      // P0-A: constrain decoding to a JSON object so the model cannot emit the slightly
      // malformed JSON that caused the segment-2 parse failure and full regeneration.
      response_format: { type: 'json_object' }
    })
  })


  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`MiniMax API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  const choice = data.choices?.[0]
  const content = choice?.message?.content || ''
  const reasoning = choice?.message?.reasoning_content || ''
  const finish = choice?.finish_reason
  const usage = data.usage || {}
  console.log(`[gen:minimax] finish=${finish} contentLen=${content.length} reasoningLen=${reasoning.length} completion_tokens=${usage.completion_tokens ?? '?'} reasoning_tokens=${usage.completion_tokens_details?.reasoning_tokens ?? '?'} prompt_tokens=${usage.prompt_tokens ?? '?'}`)
  // The model normally returns the JSON answer in `content`. If `content` is empty (the reasoning
  // model occasionally puts everything in `reasoning_content`), fall back to reasoning so a
  // recoverable answer isn't lost. If BOTH are empty, log the full choice so it's diagnosable.
  // P1: reasoning-model runaway — it hit the token ceiling (finish=length) with no JSON in
  // `content`. Fail fast so the queue retries, rather than handing tens of thousands of chars of
  // reasoning prose to the parser (the slowest possible failure, and it never yields questions).
  if (!content && finish === 'length') {
    throw new GenerationRunawayError(`MiniMax runaway: finish=length with empty content (${reasoning.length} reasoning chars, no JSON produced)`)
  }
  const text = content || reasoning
  // P1 (broadened): a very large response carrying no questions JSON is a reasoning runaway even
  // when `content` is non-empty (the ~50k-char all-reasoning case). Fail fast instead of feeding
  // it to the parser only to get zero questions after the maximum token spend.
  if (text.length > RUNAWAY_CHARS && !/"questions"\s*:/.test(text)) {
    throw new GenerationRunawayError(`MiniMax runaway: ${text.length}-char response with no questions JSON (finish=${finish})`)
  }
  if (!text) {
    console.error('[gen:minimax] EMPTY response (no content, no reasoning). finish=' + finish +
      ' raw choice: ' + JSON.stringify(choice).slice(0, 1500))
  } else if (!content && reasoning) {
    console.warn(`[gen:minimax] content empty — falling back to reasoning_content (${reasoning.length} chars)`)
  }
  return text
}

// OpenAI API call
async function generateWithOpenAI(prompt, model = 'gpt-4o-mini') {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${config.openaiApiKey}`
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      temperature: 0.7,
      max_tokens: 8000
    })
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`OpenAI API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.choices?.[0]?.message?.content || ''
}

// Anthropic (Claude) API call
async function generateWithAnthropic(prompt, model = 'claude-sonnet-4-20250514') {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.anthropicApiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: 'user',
          content: prompt
        }
      ],
      max_tokens: 8000,
      temperature: 0.7
    })
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`Anthropic API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.content?.[0]?.text || ''
}

// Google Gemini API call
async function generateWithGoogle(prompt, model = 'gemini-2.0-flash') {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.googleApiKey}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            {
              text: prompt
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0.7,
        maxOutputTokens: 8000
      }
    })
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`Google API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.candidates?.[0]?.content?.parts?.[0]?.text || ''
}

// Main question generation function
function callProvider(provider, prompt) {
  switch (provider) {
    case 'minimax':
      if (!config.minimaxApiKey) throw new Error('MiniMax API key not configured')
      return generateWithMiniMax(prompt)
    case 'openai':
      if (!config.openaiApiKey) throw new Error('OpenAI API key not configured')
      return generateWithOpenAI(prompt)
    case 'anthropic':
      if (!config.anthropicApiKey) throw new Error('Anthropic API key not configured')
      return generateWithAnthropic(prompt)
    case 'google':
      if (!config.googleApiKey) throw new Error('Google API key not configured')
      return generateWithGoogle(prompt)
    default:
      throw new Error(`Unknown provider: ${provider}`)
  }
}

// One model call for the given list of types; returns only the questions that passed parsing and the
// answer-key rule (may be fewer than asked, or none).
async function generateOnce(transcript, types, difficulty, provider) {
  const prompt = buildQuestionPrompt(transcript, types, difficulty)
  console.log(`Generating ${types.length} questions with ${provider} from a ${transcript.length}-char transcript...`)
  const responseText = await callProvider(provider, prompt)
  console.log(`[gen] ${provider} returned ${responseText?.length || 0} chars; preview: ${JSON.stringify((responseText || '').slice(0, 140))}`)
  const questions = parseQuestions(responseText, types)
  if (questions.length < types.length) {
    console.warn(`[gen] ${questions.length} of ${types.length} questions usable from a ${responseText?.length || 0}-char ${provider} response (transcript=${transcript.length} chars)`)
  }
  return questions
}

const typesFor = (questionTypeMix, n) => (questionTypeMix ? generateFromMix(questionTypeMix, n) : getQuestionTypeMix(n))

// Keep at most targetTypes.length questions, filling each wanted type first (in the order the model gave
// them), then any leftover questions for the remaining places.
export function pickToTarget(questions, targetTypes) {
  const left = [...questions]
  const picked = []
  for (const t of targetTypes) {
    const i = left.findIndex((q) => q.type === t)
    if (i !== -1) picked.push(left.splice(i, 1)[0])
  }
  while (picked.length < targetTypes.length && left.length) picked.push(left.shift())
  return picked
}

// The wanted types not yet covered by `have` (one entry per missing question).
export function missingTypes(targetTypes, have) {
  const counts = {}
  for (const q of have) counts[q.type] = (counts[q.type] || 0) + 1
  const missing = []
  for (const t of targetTypes) {
    if (counts[t] > 0) counts[t]--
    else missing.push(t)
  }
  return missing.slice(0, Math.max(targetTypes.length - have.length, 0))
}

// Top-up: one more call for only the questions still missing (count and types), from the same transcript.
// Best effort: never throws, returns [] if the call fails. At most one top-up per batch (the callers).
export async function topUpQuestions(transcript, cfg, have) {
  const { numQuestions = 2, difficulty = 'medium', provider = 'minimax', questionTypeMix = null } = cfg || {}
  const missing = missingTypes(typesFor(questionTypeMix, numQuestions), have || [])
  if (!missing.length) return []
  try {
    const more = await generateOnce(transcript, missing, difficulty, provider)
    const kept = pickToTarget(more, missing)
    console.log(`[gen] top-up: asked ${missing.length}, got ${kept.length}`)
    return kept
  } catch (err) {
    console.warn(`[gen] top-up failed (keeping the ${have.length} questions we have): ${err?.message || err}`)
    return []
  }
}

// cfg.extra: ask the model for this many extra questions and keep the first numQuestions good ones
// (review mode, where the teacher is waiting). cfg.topUp: if still short, make one top-up call before
// returning. Throws GenerationEmptyError when nothing usable came back, so the queue retries.
export async function generateQuestions(transcript, cfg) {
  const { numQuestions = 2, difficulty = 'medium', provider = 'minimax', questionTypeMix = null } = cfg || {}
  const extra = Math.max(0, Math.min(Number(cfg?.extra) || 0, 5))

  if (!transcript || transcript.trim().length === 0) {
    throw new Error('Transcript is required')
  }

  const target = typesFor(questionTypeMix, numQuestions)
  const ask = extra ? typesFor(questionTypeMix, numQuestions + extra) : target
  let questions = pickToTarget(await generateOnce(transcript, ask, difficulty, provider), target)

  if (questions.length === 0) {
    console.error(`[gen] 0 usable questions (numQuestions=${numQuestions}, transcript=${transcript.length} chars) — see [gen:parse-fail] / [gen:answer-key] above`)
    // P0-C: throw instead of returning [] so BullMQ's `attempts` retry fires automatically
    // (server-side and fast) rather than depending on a fresh client-driven regeneration.
    throw new GenerationEmptyError(`Generation produced 0 usable questions with ${provider}`)
  }
  if (cfg?.topUp && questions.length < numQuestions) {
    questions = questions.concat(await topUpQuestions(transcript, cfg, questions)).slice(0, numQuestions)
  }
  console.log(`Generated ${questions.length} questions successfully`)

  return questions
}