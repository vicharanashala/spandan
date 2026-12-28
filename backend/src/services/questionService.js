import dotenv from 'dotenv'
dotenv.config()
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import Room from '../models/Room.js'
import { config, AI_PROVIDERS } from '../config.js'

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
export function buildQuestionPrompt(transcript, questionTypes, difficulty) {
  const typeInstructions = questionTypes.map((type, index) => {
    switch (type) {
      case 'MCQ':
        return `${index + 1}. MCQ: One-sentence question with 4 options (A–D), exactly ONE correct; the 3 distractors must be plausible misconceptions. Mark the correct answer.`
      case 'TF':
        return `${index + 1}. T/F: A single-sentence statement that is a plausible-sounding but subtly right OR subtly wrong generalization/inference. Mark the correct answer.`
      case 'MSQ':
        return `${index + 1}. MSQ: One-sentence question with 2–4 correct options (out of 4–5); every unmarked option must be a plausible misconception. Mark ALL correct options.`
      default:
        return ''
    }
  }).join('\n')

  // Bloom emphasis follows the teacher-set difficulty (guides the model only; never saved/shown).
  const diff = String(difficulty || 'medium').toLowerCase()
  const bloomEmphasis = diff === 'easy'
    ? 'Since difficulty is EASY, lean toward the Understand and Apply levels — but still test genuine comprehension and simple inference, never rote recall.'
    : diff === 'hard'
      ? 'Since difficulty is HARD, skew toward the Analyze and Evaluate levels — most questions should require multi-step reasoning or spotting a subtly flawed inference.'
      : 'For MEDIUM difficulty, balance across Understand, Apply, Analyze and Evaluate, with a slight lean toward Analyze.'

  return `You are an expert educational assessment designer. Using ONLY the session content below, write ${questionTypes.length} high-quality quiz questions that test understanding and inference — NOT recall.

SESSION CONTENT:
${transcript}

DIFFICULTY: ${difficulty.toUpperCase()}

QUESTION TYPES (produce exactly these, in this order):
${typeInstructions}

HOW TO WRITE GOOD QUESTIONS:
- One sentence each. Answerable in ~15 seconds, but genuinely tough — it must make the student reason, never a simple fact lookup or a restatement of a line.
- Test comprehension, inference and reasoning: rephrase a concept to check real understanding; introduce a NEW example/scenario and test whether the logic still holds; ask WHY something is true or false; or present a plausible generalization that is subtly wrong.
- ${bloomEmphasis} (Bloom levels only guide YOU while writing — do not label or mention them anywhere in the output.)
- Inference beyond what is explicitly stated is encouraged, as long as it is clearly supported by the content's own logic.
- Distractors and false statements must target REAL misconceptions: intuitive and plausible, wrong only on careful thought — never obviously wrong.
- The "explanation" is a brief "why" that TEACHES: state what makes the answer correct and why the tempting alternative is wrong, in one or two sentences.

WORDING:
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
      "explanation": "Brief explanation of the answer"
    },
    {
      "type": "TF",
      "question": "The statement here?",
      "options": [
        { "text": "True", "isCorrect": true },
        { "text": "False", "isCorrect": false }
      ],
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
      "explanation": "Brief explanation of which options are correct"
    }
  ]
}

IMPORTANT:
- Respond ONLY with valid JSON, no markdown or additional text
- Make questions clear and unambiguous
- Base every question ONLY on the session content; use no outside knowledge
- Honor the specified DIFFICULTY level, but never drop to pure recall
- For MCQ, the 3 wrong options must be plausible misconceptions (wrong only on careful thought), not obviously wrong
- For MSQ, ensure at least 2 options are correct
- Ensure all options are distinct and that ONLY the marked option(s) are correct; every unmarked option must be a plausible but genuinely incorrect distractor, with no option that could be argued as an alternative correct answer
- For True/False questions, balance the correct answers across the set — roughly half should be correct "True" and half correct "False"; do not make most statements True (or most False)`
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
    if (!objMatch) {
      throw new Error('No JSON found in response')
    }
    
    const parsed = JSON.parse(objMatch[0])
    const questions = parsed.questions || []
    
    return questions.map((q, index) => ({
      id: `q_${Date.now()}_${index}`,
      type: q.type || expectedTypes[index] || 'MCQ',
      question: q.question || 'Question text missing',
      options: parseOptions(q.options || [], q.type),
      explanation: q.explanation || '',
      segmentIndex: 0,
      createdAt: new Date().toISOString()
    }))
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
    // Default TF - mark first as correct if AI didn't specify
    return [
      { text: 'True', isCorrect: true },
      { text: 'False', isCorrect: false }
    ]
  }

  if (!Array.isArray(options) || options.length < 2) {
    return [
      { text: 'Option A', isCorrect: true },
      { text: 'Option B', isCorrect: false },
      { text: 'Option C', isCorrect: false },
      { text: 'Option D', isCorrect: false }
    ]
  }

  return options.map(opt => ({
    text: opt.text || opt.option || 'Unknown',
    isCorrect: opt.isCorrect || opt.correct || false
  }))
}

// MiniMax API call
async function generateWithMiniMax(prompt, options = {}) {
  const { signal, temperature = 0.7, maxTokens = 8000 } = options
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
      temperature,
      max_tokens: maxTokens
    }),
    signal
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
  const text = content || reasoning
  if (!text) {
    console.error('[gen:minimax] EMPTY response (no content, no reasoning). finish=' + finish +
      ' raw choice: ' + JSON.stringify(choice).slice(0, 1500))
  } else if (!content && reasoning) {
    console.warn(`[gen:minimax] content empty — falling back to reasoning_content (${reasoning.length} chars)`)
  }
  return text
}

// OpenAI API call
async function generateWithOpenAI(prompt, model = 'gpt-4o-mini', options = {}) {
  const { signal, temperature = 0.7, maxTokens = 8000 } = options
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
      temperature,
      max_tokens: maxTokens
    }),
    signal
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`OpenAI API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.choices?.[0]?.message?.content || ''
}

// Anthropic (Claude) API call
async function generateWithAnthropic(prompt, model = 'claude-sonnet-4-20250514', options = {}) {
  const { signal, temperature = 0.7, maxTokens = 8000 } = options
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
      max_tokens: maxTokens,
      temperature
    }),
    signal
  })

  if (!response.ok) {
    const errorData = await response.text()
    throw new Error(`Anthropic API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.content?.[0]?.text || ''
}

// Models that rejected thinkingConfig with HTTP 400 during this process lifetime.
// Prevents repeating a guaranteed-400 round trip on subsequent calls.
const modelsWithoutThinkingConfig = new Set()

export function resetGoogleThinkingCacheForTests() {
  modelsWithoutThinkingConfig.clear()
}

/**
 * Resolve Google Gemini thinkingConfig for a model.
 * Configurable via GOOGLE_THINKING_MODE env var (do NOT commit secrets in .env):
 *   - 'off' | 'none'          -> omit thinkingConfig
 *   - 'minimal' | 'low' | 'medium' | 'high' | 'level:<lvl>' -> { thinkingLevel: '<UPPER>' }
 *   - '<int>' | 'budget:<int>' -> { thinkingBudget: <int> }
 *   - unset | 'auto'          -> for low-latency calls (e.g. captions):
 *                                Gemini 3+ uses { thinkingLevel: 'MINIMAL' },
 *                                Gemini 2.5 uses { thinkingBudget: 0 },
 *                                other models omit thinkingConfig.
 */
export function buildGoogleThinkingConfig(model, options = {}, envMode = process.env.GOOGLE_THINKING_MODE) {
  const rawMode = typeof envMode === 'string' ? envMode.trim().toLowerCase() : ''
  const isLowLatency = options.lowLatency === true || Number.isInteger(options.thinkingBudget)

  if (!isLowLatency && (!rawMode || rawMode === 'auto')) return null
  if (rawMode === 'off' || rawMode === 'none') return null

  if (rawMode && rawMode !== 'auto') {
    if (rawMode.startsWith('budget:')) {
      const n = Number(rawMode.slice('budget:'.length))
      return Number.isInteger(n) && n >= -1 ? { thinkingBudget: n } : null
    }
    if (/^-?\d+$/.test(rawMode)) {
      const n = Number(rawMode)
      return Number.isInteger(n) && n >= -1 ? { thinkingBudget: n } : null
    }
    if (rawMode.startsWith('level:')) {
      const lvl = rawMode.slice('level:'.length).trim().toUpperCase()
      return lvl ? { thinkingLevel: lvl } : null
    }
    if (['minimal', 'low', 'medium', 'high'].includes(rawMode)) {
      return { thinkingLevel: rawMode.toUpperCase() }
    }
    return null
  }

  // 'auto' default for low-latency calls (never force thinkingBudget: 0 on Gemini 3+ or unknown models)
  const m = String(model || '')
  if (/^gemini-([3-9]|\d{2,})/i.test(m)) {
    return { thinkingLevel: 'MINIMAL' }
  }
  if (/^gemini-2\.5/i.test(m)) {
    return { thinkingBudget: 0 }
  }
  return null
}

// Google Gemini API call
async function generateWithGoogle(prompt, model = config.googleModel, options = {}) {
  const { signal, temperature = 0.7, maxTokens = 8000 } = options
  const activeModel = model || config.googleModel || 'gemini-3.5-flash-lite'
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${activeModel}:generateContent?key=${config.googleApiKey}`

  const makeRequest = async (includeThinking) => {
    const generationConfig = {
      temperature,
      maxOutputTokens: maxTokens
    }
    const thinkingConfig = includeThinking ? buildGoogleThinkingConfig(activeModel, options) : null
    if (thinkingConfig) {
      generationConfig.thinkingConfig = thinkingConfig
    }
    const body = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig
    }
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
    return { response, body, usedThinking: Boolean(thinkingConfig) }
  }

  const allowThinking = !modelsWithoutThinkingConfig.has(activeModel)
  let { response, body, usedThinking } = await makeRequest(allowThinking)

  if (!response.ok && response.status === 400) {
    const errorData = await response.text()
    // Log request body keys only (never the API key or prompt text).
    console.error(
      `[google] 400 error model="${activeModel}" bodyKeys=${JSON.stringify(Object.keys(body))} genConfigKeys=${JSON.stringify(Object.keys(body.generationConfig))}`
    )
    if (usedThinking) {
      modelsWithoutThinkingConfig.add(activeModel)
      console.warn(
        `[google] model "${activeModel}" rejected thinkingConfig with 400; retrying without thinkingConfig and disabling it for this process`
      )
      ;({ response, body, usedThinking } = await makeRequest(false))
      if (!response.ok) {
        const retryError = await response.text()
        throw new Error(`Google API error: ${response.status} - ${retryError}`)
      }
      const retryData = await response.json()
      return retryData.candidates?.[0]?.content?.parts?.[0]?.text || ''
    }
    throw new Error(`Google API error: 400 - ${errorData}`)
  }

  if (!response.ok) {
    const errorData = await response.text()
    if (response.status === 404) {
      console.error(`[google] model "${activeModel}" returned 404 (not found or retired). Set GOOGLE_MODEL in .env to a current model.`)
    }
    throw new Error(`Google API error: ${response.status} - ${errorData}`)
  }

  const data = await response.json()
  return data.candidates?.[0]?.content?.parts?.[0]?.text || ''
}

/**
 * Pick an enabled LLM provider, preferring `preferred` when configured.
 */
export function pickAvailableProvider(preferred = 'minimax') {
  if (preferred && AI_PROVIDERS[preferred]?.enabled) return preferred
  for (const key of Object.keys(AI_PROVIDERS)) {
    if (AI_PROVIDERS[key]?.enabled) return key
  }
  return preferred || 'minimax'
}

/**
 * Call the configured pluggable LLM provider using the shared model settings.
 */
export async function callLLM(prompt, provider = 'minimax', options = {}) {
  switch (provider) {
    case 'minimax':
      if (!config.minimaxApiKey) throw new Error('MiniMax API key not configured')
      return generateWithMiniMax(prompt, options)
    case 'openai':
      if (!config.openaiApiKey) throw new Error('OpenAI API key not configured')
      return generateWithOpenAI(prompt, undefined, options)
    case 'anthropic':
      if (!config.anthropicApiKey) throw new Error('Anthropic API key not configured')
      return generateWithAnthropic(prompt, undefined, options)
    case 'google':
      if (!config.googleApiKey) throw new Error('Google API key not configured')
      return generateWithGoogle(prompt, undefined, options)
    default:
      throw new Error(`Unknown provider: ${provider}`)
  }
}

// Main question generation function
export async function generateQuestions(transcript, cfg) {
  const { numQuestions = 2, difficulty = 'medium', provider = 'minimax', questionTypeMix = null } = cfg || {}

  if (!transcript || transcript.trim().length === 0) {
    throw new Error('Transcript is required')
  }

  // Use provided questionTypeMix or generate default based on numQuestions
  const questionTypes = questionTypeMix 
    ? generateFromMix(questionTypeMix, numQuestions)
    : getQuestionTypeMix(numQuestions)
  const prompt = buildQuestionPrompt(transcript, questionTypes, difficulty)

  console.log(`Generating ${numQuestions} questions with ${provider} from a ${transcript.length}-char transcript...`)

  const responseText = await callLLM(prompt, provider)

  console.log(`[gen] ${provider} returned ${responseText?.length || 0} chars; preview: ${JSON.stringify((responseText || '').slice(0, 140))}`)
  const questions = parseQuestions(responseText, questionTypes)
  if (questions.length === 0) {
    console.error(`[gen] parsed 0 questions from a ${responseText?.length || 0}-char ${provider} response (numQuestions=${numQuestions}, transcript=${transcript.length} chars) — see [gen:parse-fail] above for the raw text`)
  } else {
    console.log(`Generated ${questions.length} questions successfully`)
  }

  return questions
}