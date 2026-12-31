import dotenv from 'dotenv'
dotenv.config()
import Question from '../models/Question.js'
import Response from '../models/Response.js'
import Room from '../models/Room.js'
import { config, AI_PROVIDERS } from '../config.js'
import { callGemini } from '../agents/geminiClient.js'
import { callProviders, resolveProviders } from '../agents/providerRace.js'
import { TEACHER_QUESTION_RULES } from '../agents/questionRules.js'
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
  return Array(numQuestions).fill('MCQ')
}

// Generate question types from provided mix percentages
function generateFromMix(questionTypeMix, numQuestions) {
  if (!questionTypeMix) {
    return getQuestionTypeMix(numQuestions)
  }

  const { MCQ = 0, TF = 0, MSQ = 0 } = questionTypeMix
  const mcqVal = Number(MCQ) || 0
  const tfVal = Number(TF) || 0
  const msqVal = Number(MSQ) || 0
  const total = mcqVal + tfVal + msqVal

  if (total <= 0) {
    return getQuestionTypeMix(numQuestions)
  }

  if (numQuestions === 1) {
    const r = Math.random() * total
    if (r < mcqVal) return ['MCQ']
    if (r < mcqVal + tfVal) return ['TF']
    return ['MSQ']
  }

  let mcqCount = Math.round((mcqVal / total) * numQuestions)
  let tfCount = Math.round((tfVal / total) * numQuestions)
  let msqCount = Math.round((msqVal / total) * numQuestions)

  let currentTotal = mcqCount + tfCount + msqCount
  while (currentTotal < numQuestions) {
    if (mcqVal >= tfVal && mcqVal >= msqVal) mcqCount++
    else if (tfVal >= msqVal) tfCount++
    else msqCount++
    currentTotal++
  }
  while (currentTotal > numQuestions) {
    if (msqCount > 0) msqCount--
    else if (tfCount > 0) tfCount--
    else if (mcqCount > 0) mcqCount--
    currentTotal--
  }

  const types = []
  for (let i = 0; i < mcqCount; i++) types.push('MCQ')
  for (let i = 0; i < tfCount; i++) types.push('TF')
  for (let i = 0; i < msqCount; i++) types.push('MSQ')

  for (let i = types.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [types[i], types[j]] = [types[j], types[i]]
  }

  return types.slice(0, numQuestions)
}

// How many earlier questions from the room are shown to the model so it does not repeat them.
export const MAX_PREVIOUS_QUESTIONS = 30

export const TYPE_NAMES = { MCQ: 'MCQ (multiple choice)', TF: 'TF (True/False)', MSQ: 'MSQ (multiple select)' }

// The JSON shape of each question type, shown to the model.
const FORMAT_EXAMPLES = {
  MCQ: `    {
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
    }`,
  TF: `    {
      "type": "TF",
      "question": "The statement here?",
      "options": [
        { "text": "True", "isCorrect": true },
        { "text": "False", "isCorrect": false }
      ],
      "answer": "True",
      "explanation": "Brief explanation"
    }`,
  MSQ: `    {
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
    }`
}

// Build prompt for question generation.
// options.previousQuestions — question texts already asked in this room (rule 7: no repetition).
// options.turnedDown — [{ question, reason }] this agent's own questions that Agent 4 rejected.
export function buildQuestionPrompt(transcript, questionTypes, difficulty, agentProfile = null, options = {}) {
  const diff = String(difficulty || 'medium').toLowerCase()
  const previousQuestions = (Array.isArray(options.previousQuestions) ? options.previousQuestions : [])
    .map(q => String(q || '').replace(/\s+/g, ' ').trim().slice(0, 200))
    .filter(Boolean)
    .slice(-MAX_PREVIOUS_QUESTIONS)

  let relativeHierarchy = '';
  let bloomEmphasis = '';
  let toughness = '';
  let comprehension = '';
  let sentenceLengthRule = '- One sentence each. Answerable in ~15 seconds.';

  if (agentProfile === 'basic') {
    relativeHierarchy = `DIFFICULTY TIER: LEVEL 1 of 3 (EASIEST).
- This is the BASIC level: questions must be straightforward, direct, and foundational.
- Direct definition or explicit fact check directly from the transcript text.
- Must be the easiest of all three agents. No deceptive wording, no subtle traps.`;
    bloomEmphasis = 'Focus purely on Remember and direct Understand levels. Straightforward definitions, key concepts, and clearly stated facts.';
    toughness = 'Easiest tier: direct, clear comprehension. Anyone who paid basic attention should answer with ease.';
    comprehension = '- Test direct comprehension using definitions, examples, and key points explicitly stated in the transcript.';
    sentenceLengthRule = '- MUST be very short and concise (under 15 words if possible).';
  } else if (agentProfile === 'intermediate') {
    relativeHierarchy = `DIFFICULTY TIER: LEVEL 2 of 3 (MODERATE).
- CRITICAL RULE: Intermediate MUST NOT be harder than Advanced!
- It should test standard understanding: why a concept is used, what purpose it serves, or how two mentioned ideas relate.
- Moderate difficulty: more thoughtful than Basic, but straightforward and fair.
- DO NOT use tricky wording, deceptive technicalities, or subtle edge-case traps (those belong strictly to Advanced).`;
    bloomEmphasis = 'Focus on Understand and Apply levels. Tests core purpose, main functionality, and clear relationships between ideas mentioned in the transcript.';
    toughness = 'Moderate tier: tests solid understanding of what was taught without trick questions. Clearly easier and more direct than Advanced, but deeper than Basic.';
    comprehension = '- Test understanding of the purpose or relationship of concepts directly stated in the transcript.';
    sentenceLengthRule = '- One clear, balanced sentence.';
  } else if (agentProfile === 'advanced') {
    relativeHierarchy = `DIFFICULTY TIER: LEVEL 3 of 3 (HARDEST).
- CRITICAL RULE: Advanced MUST unambiguously be the most challenging and thought-provoking question of the three agents!
- It tests deep analytical precision: subtle distinctions (e.g. necessary vs sufficient conditions, defining criteria vs benefits), evaluating whether a nuanced statement strictly holds, or catching subtle misconceptions.
- Must still use only the transcript vocabulary and context, but requires the highest cognitive precision.`;
    bloomEmphasis = 'Focus on Analyze and Evaluate levels. Tests subtle boundaries, precise necessary conditions, or evaluating subtle misconceptions.';
    toughness = 'Hardest tier: Requires careful analytical discernment. Must be clearly more challenging than both Basic and Intermediate.';
    comprehension = '- Test analytical precision and subtle distinction strictly within the transcript concepts.';
    sentenceLengthRule = '- One precise, carefully crafted sentence.';
  } else {
    // Normal single-agent mode behavior
    bloomEmphasis = diff === 'easy'
      ? 'Since difficulty is EASY, lean toward the Understand and Apply levels — but still test genuine comprehension and simple inference, never rote recall.'
      : diff === 'hard'
        ? 'Since difficulty is HARD, skew toward the Analyze and Evaluate levels — most questions should require multi-step reasoning or spotting a subtly flawed inference.'
        : 'For MEDIUM difficulty, balance across Understand, Apply, Analyze and Evaluate, with a slight lean toward Analyze.'
        
    toughness = 'Genuinely thoughtful — it must make the student reason, never go out of context.';
    comprehension = '- Test comprehension, inference and reasoning strictly based on the session content.';
    sentenceLengthRule = '- One sentence each. Answerable in ~15 seconds.';
  }

  const typeInstructions = questionTypes.map((type, index) => {
    switch (type) {
      case 'MCQ':
        if (agentProfile === 'basic') return `${index + 1}. MCQ: A direct question with 4 options testing a core definition or fact from the transcript. Exactly ONE correct.`;
        if (agentProfile === 'intermediate') return `${index + 1}. MCQ: A question with 4 options testing how or why a concept is used in the transcript. Clear and direct, not tricky. Exactly ONE correct.`;
        if (agentProfile === 'advanced') return `${index + 1}. MCQ: A challenging question with 4 options testing precise analysis or subtle distinctions. Exactly ONE correct; distractors should be plausible misconceptions.`;
        return `${index + 1}. MCQ: A question with 4 options (A–D), exactly ONE correct; the 3 distractors must be plausible misconceptions drawn strictly from the transcript context. Mark the correct answer.`
      case 'TF':
        if (agentProfile === 'basic') return `${index + 1}. T/F: A short, direct factual statement explicitly stated in the transcript. Mark whether it is True or False.`;
        if (agentProfile === 'intermediate') return `${index + 1}. T/F: A clear statement testing the core purpose or relationship of a concept from the transcript. Mark whether it is True or False. (Do not make it a tricky edge case; keep it clearly simpler than Advanced).`;
        if (agentProfile === 'advanced') return `${index + 1}. T/F: A challenging statement testing a subtle distinction (such as necessary condition vs outcome) using the transcript's concepts. Mark whether it is True or False.`;
        return `${index + 1}. T/F: A statement that is plausible-sounding but subtly right OR subtly wrong based strictly on the transcript. Mark the correct answer.`
      case 'MSQ':
        return `${index + 1}. MSQ: A question with 2–4 correct options (out of 4–5); all options must be strictly within the transcript context. Mark ALL correct options.`
      default:
        return ''
    }
  }).join('\n')

  // Show only the requested formats: an MCQ example in a True/False-only request invites an MCQ answer.
  const usedTypes = Object.keys(FORMAT_EXAMPLES).filter(t => questionTypes.includes(t))
  const formatExamples = usedTypes.map(t => FORMAT_EXAMPLES[t]).join(',\n')
  const onlyTypes = `The teacher fixed these types. Use ONLY ${usedTypes.map(t => TYPE_NAMES[t]).join(' and ')} questions, whatever the difficulty level; a question of any other type is discarded.`

  const previousBlock = previousQuestions.length > 0
    ? `\nALREADY ASKED IN THIS ROOM (do NOT repeat these questions, and do not re-test the same concept with different wording):\n${previousQuestions.map(q => `- ${q}`).join('\n')}\n`
    : ''
  const turnedDown = options.turnedDown || []
  const turnedDownBlock = turnedDown.length > 0
    ? `\nYOUR EARLIER QUESTIONS THAT THE REVIEWER TURNED DOWN (write about a different idea from the session, and do not make the same mistake):\n${turnedDown.map(t => `- "${t.question}" — ${t.reason}`).join('\n')}\n`
    : ''

  return `You are an expert educational assessment designer. Using ONLY the session content below, write ${questionTypes.length} high-quality quiz questions.

SESSION CONTENT:
${transcript}

${agentProfile ? `${relativeHierarchy}` : `DIFFICULTY: ${difficulty.toUpperCase()}`}

QUESTION TYPES (produce exactly these, in this order):
${typeInstructions}
${onlyTypes}

HOW TO WRITE GOOD QUESTIONS:
${sentenceLengthRule}
- ${toughness}
${comprehension}
- ${bloomEmphasis} (Bloom levels only guide YOU while writing — do not label or mention them anywhere in the output.)
- STRICT CONTEXT AND VOCABULARY RULE: Every question, statement, and option MUST stay strictly within the context of the transcript. The words, terminology, and concepts in the question and options MUST be taken directly from the transcript. Do NOT introduce outside topics, external domains, or hypothetical scenarios not mentioned in the transcript.
- Distractors and false statements must be plausible within the transcript's subject matter — never obviously wrong or completely out of context.
- The "explanation" is a brief "why" that TEACHES: state what makes the answer correct and why the tempting alternative is wrong, in one or two sentences.

${TEACHER_QUESTION_RULES}

NO GIVEAWAYS: a question must not give away its own answer, or the answer to another question in the set. Leave out the numbers or facts that would let someone answer without having followed the session.
  BAD:  "The number of schools (about 500) is larger than the number of colleges (about 800)."
  GOOD: "The number of schools is larger than the number of colleges."
${previousBlock}${turnedDownBlock}

WORDING:
- Write each question so it stands on its own as a direct subject-knowledge question.
- Do NOT point at the material with lazy stems. Never use the words "source material", "source", "transcript", "transcription", "passage", "text", "excerpt", "recording", "audio", "context", "speaker", "narrator", "presenter", or "author", and never refer to whoever produced the content as "the speaker" in ANY form (e.g. "the speaker said/mentioned/states/explains/argues/concludes", "as per the speaker", "the speaker's point"), nor open with "According to the source/passage/text".
- ONLY when a question is genuinely about HOW an idea was framed or illustrated may you refer to "the session", "the discussion", or "the instructor" — never "the speaker" or "the source material".
  BAD:  "According to the source material, what caused the failure?"
  GOOD: "A single low-cost component caused a total system failure — what does this best demonstrate about complex engineered systems?"

OUTPUT FORMAT (respond ONLY with valid JSON):
{
  "questions": [
${formatExamples}
  ]
}

IMPORTANT:
- Respond ONLY with valid JSON, no markdown or additional text
- EVERY question MUST have an "answer" field that names its correct option(s), matching the options marked "isCorrect": true: for MCQ one letter ("B"), for True/False "True" or "False", for MSQ a list of letters (["A", "C"]); letters follow the order of the options (A = first)
- Make questions clear and unambiguous
- Base every question ONLY on the session content; use NO outside knowledge or external domains.
- All vocabulary, terms, and subject matter in the questions must come directly from the transcript only. Do not go out of context.
- For MSQ, ensure at least 2 options are correct
- Ensure all options are distinct and that ONLY the marked option(s) are correct; every unmarked option must be a plausible but genuinely incorrect distractor, with no option that could be argued as an alternative correct answer
- For True/False questions, balance the correct answers across the set — roughly half should be correct "True" and half correct "False"; do not make most statements True (or most False)`
}

// The type a question really is. Models write "T/F", "True/False" or "multiple choice", and sometimes
// label a four-option question as True/False, so the options decide when they contradict the label.
export function normalizeType(q, expectedType) {
  const options = Array.isArray(q?.options) ? q.options : []
  const texts = options.map(o => String(o?.text ?? o?.option ?? o ?? '').trim().toLowerCase().replace(/[.]$/, ''))
  if (texts.length === 2 && texts.includes('true') && texts.includes('false')) return 'TF'
  const label = String(q?.type || '').toUpperCase().replace(/[^A-Z]/g, '')
  const type = /^(TF|TRUEFALSE|TRUEORFALSE|BOOLEAN)$/.test(label) ? 'TF'
    : /^(MSQ|MULTISELECT|MULTIPLESELECT)/.test(label) ? 'MSQ'
      : /^(MCQ|MULTIPLECHOICE|SINGLECHOICE)/.test(label) ? 'MCQ'
        : expectedType || 'MCQ'
  if (type === 'TF' && options.length > 2) return options.filter(o => o?.isCorrect || o?.correct).length > 1 ? 'MSQ' : 'MCQ'
  return type
}

// Put each question in a slot of its own type (models sometimes change the order). Questions that fit
// no slot fill the gaps, so the caller can see they have the wrong type; a missing one is null.
export function fitToTypes(questions, questionTypes) {
  const left = [...questions]
  const slots = questionTypes.map(type => {
    const at = left.findIndex(q => q.type === type)
    return at >= 0 ? left.splice(at, 1)[0] : null
  })
  const filled = slots.map(q => q || left.shift() || null)
  while (filled.length > 0 && !filled[filled.length - 1]) filled.pop()
  return filled
}

// Parse questions from AI response
export function parseQuestions(responseText, expectedTypes) {
  try {
    let jsonStr = typeof responseText === 'string' ? responseText : String(responseText ?? '')
    
    const jsonMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
    if (jsonMatch) {
      jsonStr = jsonMatch[1]
    }
    
    // Find JSON array or object
    const match = jsonStr.match(/(\{[\s\S]*\}|\[[\s\S]*\])/)
    if (!match) {
      throw new Error('No JSON object or array found in response')
    }

    let rawJson = match[0]
    // Clean trailing commas before closing braces/brackets (common LLM JSON error)
    rawJson = rawJson.replace(/,\s*([\}\]])/g, '$1')

    const parsed = JSON.parse(rawJson)
    const questions = Array.isArray(parsed) ? parsed : (parsed.questions || [])
    
    const mapped = questions.map((q, index) => ({ ...q, type: normalizeType(q, expectedTypes?.[index]) })).map((q, index) => ({
      id: `q_${Date.now()}_${index}`,
      type: q.type,
      question: q.question || 'Question text missing',
      options: applyAnswerField(parseOptions(q.options || [], q.type), q.answer, q.type || expectedTypes?.[index] || 'MCQ'),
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

// Rule 5 (answer distribution), enforced in code because models tend to put the answer in A or B:
// each single-answer MCQ's correct option is moved to a position drawn from shuffled rounds of
// [A, B, C, D], so a set uses every position about equally with no fixed pattern; the distractors
// are shuffled too. Multi-select options are shuffled; True/False keeps True, False. The answer key
// is the isCorrect flag on each option, so it moves with the option.
// plannedPositions (optional): a position (0–3) per question index. Multi-agent generation plans
// one per SLOT and gives the same plan to all agents, so whichever agent's question is launched
// for a slot, the launched set stays balanced.
// types: the type of each slot. Returns a position per slot for MCQ slots (null for others), drawn
// from shuffled rounds of [A, B, C, D] so the MCQs in a set use every position about equally.
export function planAnswerPositions(types, rng = Math.random) {
  let round = []
  return (types || []).map(t => {
    if (t !== 'MCQ') return null
    if (round.length === 0) round = shuffleWith([0, 1, 2, 3], rng)
    return round.pop()
  })
}

function shuffleWith(arr, rng) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

export function balanceAnswerPositions(questions, rng = Math.random, plannedPositions = null) {
  const shuffle = (arr) => shuffleWith(arr, rng)
  const planned = Array.isArray(plannedPositions)
    ? plannedPositions
    : planAnswerPositions((questions || []).map(q => (q?.type === 'MSQ' || q?.type === 'TF' ? q.type : 'MCQ')), rng)
  return (questions || []).map((q, i) => {
    const options = Array.isArray(q?.options) ? q.options : []
    if (q?.type === 'TF' || options.length < 2) return q
    const correct = options.filter(o => o.isCorrect)
    if (q.type !== 'MSQ' && options.length === 4 && correct.length === 1) {
      const distractors = shuffle(options.filter(o => !o.isCorrect))
      const target = Number.isInteger(planned[i]) && planned[i] >= 0 && planned[i] <= 3 ? planned[i] : Math.floor(rng() * 4)
      distractors.splice(target, 0, correct[0])
      return { ...q, options: distractors }
    }
    return { ...q, options: shuffle(options) }
  })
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

// Google Gemini (and 'auto') go through the shared multi-agent client, which tries the current
// Gemini models in order and skips retired or out-of-quota ones. The old direct call here was
// pinned to gemini-2.0-flash, which Google retired (every request returned 404).
async function generateWithSharedClient(prompt, provider) {
  return callGemini({ userPrompt: prompt, provider })
}

// Two providers at once (or Auto): the first answer wins, so one slow provider doesn't hold us up.
async function generateWithProviders(prompt, providers, numQuestions) {
  return callProviders({ userPrompt: prompt, providers, liteBackupAfterMs: 10000, maxTokens: 2000 + 200 * numQuestions })
}

// Main question generation function
export async function generateQuestions(transcript, cfg) {
  const { numQuestions = 2, difficulty = 'medium', provider = 'minimax', secondProvider = null, questionTypeMix = null, previousQuestions = [] } = cfg || {}

  if (!transcript || transcript.trim().length === 0) {
    throw new Error('Transcript is required')
  }

  // Use provided questionTypeMix or generate default based on numQuestions
  const questionTypes = questionTypeMix 
    ? generateFromMix(questionTypeMix, numQuestions)
    : getQuestionTypeMix(numQuestions)

  console.log(`Generating ${numQuestions} questions with ${provider} from a ${transcript.length}-char transcript...`)

  const providers = resolveProviders(provider, secondProvider)
  const together = provider === 'auto' || (secondProvider && providers.length > 1)

  const ask = async (types) => {
    const prompt = buildQuestionPrompt(transcript, types, difficulty, null, { previousQuestions })
    let responseText
    try {
      switch (together ? 'auto' : provider) {
        case 'minimax':
          if (!config.minimaxApiKey) throw new Error('MiniMax API key not configured')
          responseText = await generateWithSharedClient(prompt, 'minimax')
          break
        case 'openai':
          if (!config.openaiApiKey) throw new Error('OpenAI API key not configured')
          responseText = await generateWithOpenAI(prompt)
          break
        case 'anthropic':
          if (!config.anthropicApiKey) throw new Error('Anthropic API key not configured')
          responseText = await generateWithAnthropic(prompt)
          break
        case 'google':
          if (!config.googleApiKey) throw new Error('Google API key not configured')
          responseText = await generateWithSharedClient(prompt, 'google')
          break
        case 'groq':
          if (!config.groqApiKey) throw new Error('Groq API key not configured')
          responseText = await generateWithSharedClient(prompt, 'groq')
          break
        case 'openrouter':
          if (!config.openrouterApiKey) throw new Error('OpenRouter API key not configured')
          responseText = await generateWithSharedClient(prompt, 'openrouter')
          break
        case 'nvidia':
          if (!config.nvidiaApiKey) throw new Error('NVIDIA API key not configured')
          responseText = await generateWithSharedClient(prompt, 'nvidia')
          break
        case 'auto':
          responseText = await generateWithProviders(prompt, providers, numQuestions)
          break
        default:
          throw new Error(`Unknown provider: ${provider}`)
      }
    } catch (err) {
      // The room's chosen provider failed (e.g. the Samagama MiniMax gateway now answers 404, or
      // OpenAI has no credits). Rather than fail the teacher's request, fall back to the shared client
      // (Gemini first, then any other working provider). 'google'/'auto' already used that client.
      if (provider === 'google' || together) throw err
      console.warn(`[gen] ${provider} failed (${err.message.split('\n')[0].slice(0, 160)}); falling back to Gemini/auto`)
      try {
        responseText = await generateWithSharedClient(prompt, 'auto')
      } catch (fallbackErr) {
        throw new Error(`${provider} failed: ${err.message.split('\n')[0].slice(0, 200)}. Fallback also failed: ${fallbackErr.message}`)
      }
    }

    console.log(`[gen] ${provider} returned ${responseText?.length || 0} chars; preview: ${JSON.stringify((responseText || '').slice(0, 140))}`)
    return fitToTypes(parseQuestions(responseText, types), types)
  }

  // Only the teacher's question types are returned: a slot answered with another type is asked for
  // once more, then left out.
  let slots = await ask(questionTypes)
  const wrong = slots.map((q, i) => (q?.type === questionTypes[i] ? -1 : i)).filter(i => i >= 0)
  if (wrong.length > 0) {
    console.warn(`[gen] ${wrong.length} question(s) missing or of a type that was not requested; asking again for those`)
    const again = await ask(wrong.map(i => questionTypes[i])).catch(() => [])
    const wanted = (q, i) => (q?.type === questionTypes[i] ? q : null)
    slots = slots.map((q, i) => wanted(q, i) || wanted(again[wrong.indexOf(i)], i)).filter(Boolean)
  }
  const questions = balanceAnswerPositions(slots)
  if (questions.length === 0) {
    console.error(`[gen] no usable questions from ${provider} (numQuestions=${numQuestions}, transcript=${transcript.length} chars) — see any [gen:parse-fail] above for the raw text`)
  } else {
    console.log(`Generated ${questions.length} questions successfully`)
  }

  return questions
}