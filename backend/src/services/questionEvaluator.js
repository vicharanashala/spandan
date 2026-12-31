/**
 * Agent 4 — Question Evaluator core.
 *
 * Evaluates every candidate question from the generator agents in ONE structured model call and
 * then picks, per question slot, the best candidate deterministically in code. The originating
 * agent's level is metadata only: it is shown to the model solely to judge "difficulty fit", is
 * hidden behind anonymous ids (C1, C2, ...) in shuffled order, and never enters the score.
 *
 * Pipeline:
 *   buildCandidates()        — flatten agentResults into slot-tagged candidates + structural checks
 *   buildEvaluationPrompt()  — anonymize + shuffle the structurally valid candidates
 *   callModel(prompt)        — injected (so tests need no network)
 *   parseEvaluation()        — tolerant JSON extraction
 *   scoreCandidate()         — weighted score + verdict (rejected / needs_review / acceptable)
 *   selectRecommendations()  — one pick per slot, avoiding cross-slot duplicates
 *
 * Nothing here rewrites a question. The teacher can still select any card manually.
 */

import { TEACHER_QUESTION_RULES } from '../agents/questionRules.js'

export const TARGET_LEVEL = {
  agent_1: 'basic',
  agent_2: 'intermediate',
  agent_3: 'advanced'
}

// Weighted rubric (sums to 1). Answer validity and correctness dominate: a wrong answer key is the
// most harmful failure in a live quiz.
export const WEIGHTS = {
  answerValidity: 0.25,
  correctness: 0.2,
  relevance: 0.15,
  clarity: 0.15,
  educationalValue: 0.2, // conceptual depth comes first in approval rule 5
  difficultyFit: 0.05    // depends on the agent's own label, so it must not decide the pick
}

export const REJECT_BELOW = 40     // score (0–100) under which a candidate is rejected
export const LONGEST_OPTION_PENALTY = 10 // rule 4: correct option noticeably longer than the rest

// Approval rule 2 (quality) penalties, in points out of 100. They steer the choice toward the
// stronger candidate without rejecting a question outright.
export const CLUE_PENALTY = LONGEST_OPTION_PENALTY // an obvious clue gives the answer away
export const WEAK_DISTRACTOR_PENALTY = 10          // no conceptually close incorrect option
export const RECALL_ONLY_PENALTY = 5               // simple sentence recall, no understanding
export const LONG_QUESTION_PENALTY = 5             // longer than about two lines
export const LONG_QUESTION_WORDS = 35
// Approval rule 5: candidates within this many points are "similar in quality"; among them the
// one that improves topic coverage and variety wins, then the one closest to the teacher's
// difficulty setting.
export const SIMILAR_QUALITY_BAND = 5
const LEVELS = ['basic', 'intermediate', 'advanced']
const TEACHER_LEVEL = { easy: 'basic', medium: 'intermediate', hard: 'advanced' }
export const RECOMMEND_FROM = 60   // score at/above which a clean candidate is "acceptable"
// A below-the-bar "best usable" pick at/above this score (and otherwise clean) may still be
// auto-launched, so the teacher rarely has to choose by hand.
export const AUTO_LAUNCH_MIN_SCORE = 50
export const DUPLICATE_SIMILARITY = 0.6

// Structural problems that make a question unusable as-is.
const HARD_FLAGS = new Set([
  'empty_question',
  'placeholder_options',
  'wrong_option_count',
  'no_correct_option',
  'multiple_correct_options',
  'too_few_correct_options',
  'duplicate_options'
])

const PLACEHOLDER_OPTION = /^(option\s+[a-e]|unknown)$/i
const STOPWORDS = new Set(('the a an and or of to in on for with by is are was were be been being it its this that these ' +
  'those as at from which what who whom whose why how when where does do did can could would should will ' +
  'not no yes true false than then there their they them most best following statement').split(' '))

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()

export function tokenize(text) {
  return norm(text).split(' ').filter(w => w.length > 2 && !STOPWORDS.has(w))
}

// Jaccard similarity on content words of question + correct options.
export function similarity(a, b) {
  const sa = new Set(tokenize(a))
  const sb = new Set(tokenize(b))
  if (sa.size === 0 || sb.size === 0) return 0
  let inter = 0
  for (const w of sa) if (sb.has(w)) inter++
  return inter / (sa.size + sb.size - inter)
}

const fingerprint = (q) =>
  `${q.question || ''} ${(q.options || []).filter(o => o.isCorrect).map(o => o.text).join(' ')}`

/**
 * Code-level checks that need no model call.
 * @param {Object} q            — parsed question { type, question, options }
 * @param {string} expectedType — the type requested for this slot (MCQ / TF / MSQ)
 * @returns {string[]} flags
 */
export function checkStructure(q, expectedType) {
  const flags = []
  const text = String(q?.question || '').trim()
  if (!text || text === 'Question text missing') flags.push('empty_question')
  // Approval rule 2: question statements should fit in about two lines.
  if (text.split(/\s+/).length > LONG_QUESTION_WORDS) flags.push('long_question')

  const options = Array.isArray(q?.options) ? q.options : []
  const texts = options.map(o => String(o?.text || '').trim())
  const correct = options.filter(o => o?.isCorrect).length
  const type = q?.type || 'MCQ'

  if (texts.length > 0 && texts.every(t => PLACEHOLDER_OPTION.test(t))) flags.push('placeholder_options')
  // Duplicates are compared case- and space-insensitively but WITH punctuation and order kept, so
  // sequence options such as "SYN, SYN-ACK, ACK" and "SYN, ACK, SYN-ACK" stay distinct.
  const sameText = (t) => t.toLowerCase().replace(/\s+/g, ' ').replace(/[\s.]+$/, '')
  if (new Set(texts.map(sameText)).size !== texts.length) flags.push('duplicate_options')

  if (type === 'TF') {
    if (texts.length !== 2) flags.push('wrong_option_count')
    if (correct === 0) flags.push('no_correct_option')
    if (correct > 1) flags.push('multiple_correct_options')
  } else if (type === 'MSQ') {
    if (texts.length < 4 || texts.length > 5) flags.push('wrong_option_count')
    if (correct < 2) flags.push(correct === 0 ? 'no_correct_option' : 'too_few_correct_options')
  } else {
    if (texts.length !== 4) flags.push('wrong_option_count')
    if (correct === 0) flags.push('no_correct_option')
    if (correct > 1) flags.push('multiple_correct_options')
    // Rule 4: the correct option should not stand out by being the longest by a clear margin
    // (longer than every distractor and at least 30% longer than their average).
    if (texts.length === 4 && correct === 1) {
      const correctLen = texts[options.findIndex(o => o?.isCorrect)].length
      const wrongLens = texts.filter((_, i) => !options[i]?.isCorrect).map(t => t.length)
      const avgWrong = wrongLens.reduce((a, b) => a + b, 0) / wrongLens.length
      if (correctLen > Math.max(...wrongLens) && correctLen >= 1.3 * avgWrong && correctLen - avgWrong >= 12) flags.push('correct_option_longest')
    }
  }

  if (expectedType && type !== expectedType) flags.push('type_mismatch')
  return flags
}

// The hard structural problems of a question (empty, wrong option count, wrong number of correct
// answers, duplicate or placeholder options). Used by the agents to decide whether to regenerate.
export function structuralProblems(q, expectedType) {
  return checkStructure(q, expectedType).filter(f => HARD_FLAGS.has(f))
}

/**
 * Flatten agentResults into candidates, one per (agent, slot).
 * @param {Object}   agentResults      — { agent_1: { questions: [...] }, ... }
 * @param {string[]} questionTypes     — requested type per slot; its length is the slot count
 * @param {string[]} [previousQuestions] — question texts already asked in this room
 * @param {string[]} [sameSetQuestions]  — questions chosen for other slots of this same run (not asked yet)
 */
export function buildCandidates(agentResults, questionTypes, previousQuestions = [], sameSetQuestions = []) {
  const earlier = (previousQuestions || []).map(String).filter(Boolean)
  const sameSet = (sameSetQuestions || []).map(String).filter(Boolean)
  const candidates = []
  for (const [agentId, r] of Object.entries(agentResults || {})) {
    const qs = r?.questions || []
    qs.slice(0, questionTypes.length).forEach((q, slot) => {
      if (!q) return // left empty: the agent wrote another type than requested
      const structuralFlags = checkStructure(q, questionTypes[slot])
      // Rule 7: a question that repeats one already asked in this room needs the teacher's review.
      if (earlier.some(p => similarity(q?.question || '', p) >= DUPLICATE_SIMILARITY)) structuralFlags.push('repeats_earlier_question')
      if (sameSet.some(p => similarity(q?.question || '', p) >= DUPLICATE_SIMILARITY)) structuralFlags.push('overlaps_this_set')
      candidates.push({
        key: `${agentId}#${slot}`,
        agentId,
        slot,
        expectedType: questionTypes[slot],
        targetLevel: TARGET_LEVEL[agentId] || 'unspecified',
        question: q,
        structuralFlags
      })
    })
  }
  return candidates
}

const hasHardFlag = (flags) => flags.some(f => HARD_FLAGS.has(f))
// Shown to the teacher but not enough on their own to stop a candidate being recommended.
// The quality flags cost points (see scoreCandidate) instead of blocking.
const INFO_FLAGS = new Set(['evidence_not_found', 'correct_option_longest', 'long_question', 'recall_only', 'weak_distractors', 'answer_clue'])

function shuffle(arr, rng = Math.random) {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

// Above this size the evaluator gets only the passages relevant to the candidates instead of the
// whole transcript — re-reading ~7,500 words made the evaluation step take ~50s on long inputs.
export const EVAL_CONTEXT_MAX_WORDS = 1800
const PASSAGES_PER_CANDIDATE = 6

function splitPassages(transcript) {
  const sentences = String(transcript).split(/(?<=[.!?])\s+/).filter(s => s.trim())
  const out = []
  for (const s of sentences) {
    const words = s.split(/\s+/)
    if (words.length <= 80) { out.push(s); continue }
    // Unpunctuated speech: fall back to ~40-word windows.
    for (let i = 0; i < words.length; i += 40) out.push(words.slice(i, i + 40).join(' '))
  }
  return out
}

/**
 * The text the evaluator judges against. Short transcripts are sent whole. Long ones are reduced
 * to, for each candidate, the passages sharing the most words with it (plus one neighbour on each
 * side for context), kept in original order and capped at EVAL_CONTEXT_MAX_WORDS. Evidence
 * quotes are still verified against the FULL transcript.
 */
export function buildEvaluationContext(transcript, candidates, maxWords = EVAL_CONTEXT_MAX_WORDS) {
  const text = String(transcript || '')
  if (text.split(/\s+/).length <= maxWords) return { context: text, excerpted: false }

  const passages = splitPassages(text)
  const passageTokens = passages.map(p => new Set(tokenize(p)))
  const priority = new Map() // passage index -> best rank (lower = more important)

  for (const c of candidates) {
    const q = c.question || {}
    const terms = new Set(tokenize(`${q.question || ''} ${(q.options || []).map(o => o.text).join(' ')} ${q.explanation || ''}`))
    if (terms.size === 0) continue
    const ranked = passageTokens
      .map((set, i) => { let hit = 0; for (const w of terms) if (set.has(w)) hit++; return { i, hit } })
      .filter(x => x.hit > 0)
      .sort((a, b) => b.hit - a.hit || a.i - b.i)
      .slice(0, PASSAGES_PER_CANDIDATE)
    ranked.forEach(({ i }, rank) => {
      for (const j of [i, i - 1, i + 1]) {
        if (j < 0 || j >= passages.length) continue
        const r = j === i ? rank : rank + 0.5 // neighbours rank just below their anchor
        if (!priority.has(j) || priority.get(j) > r) priority.set(j, r)
      }
    })
  }

  // Keep the most important passages within the word budget, then restore original order.
  const chosen = []
  let words = 0
  for (const [i] of [...priority.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0])) {
    const n = passages[i].split(/\s+/).length
    if (words + n > maxWords) continue
    chosen.push(i)
    words += n
  }
  if (chosen.length === 0) return { context: text.split(/\s+/).slice(-maxWords).join(' '), excerpted: true }
  chosen.sort((a, b) => a - b)
  const context = chosen.map((i, k) => (k > 0 && i !== chosen[k - 1] + 1 ? '… ' : '') + passages[i]).join(' ')
  return { context, excerpted: true }
}

/**
 * Build the single evaluation prompt. Only structurally valid candidates are sent.
 * @param {boolean} [excerpted] — true when `transcript` holds relevant excerpts, not the full text
 * @param {Object}  [ctx] — { previousQuestions: approved question texts, teacherDifficulty: easy|medium|hard }
 * @returns {{ prompt: string|null, idToKey: Object, order: Object }}
 */
export function buildEvaluationPrompt(candidates, transcript, rng = Math.random, excerpted = false, ctx = {}) {
  const previous = (ctx.previousQuestions || []).map(String).filter(Boolean).slice(-30)
  const teacherLevel = TEACHER_LEVEL[String(ctx.teacherDifficulty || '').toLowerCase()] || null
  const sendable = shuffle(candidates.filter(c => !hasHardFlag(c.structuralFlags)), rng)
  const idToKey = {}
  const order = {}
  if (sendable.length === 0) return { prompt: null, idToKey, order }

  const blocks = sendable.map((c, i) => {
    const id = `C${i + 1}`
    idToKey[id] = c.key
    order[c.key] = i
    const q = c.question
    const opts = (q.options || []).map((o, oi) =>
      `${String.fromCharCode(65 + oi)}. ${o.text}${o.isCorrect ? ' [CORRECT]' : ''}`
    ).join('\n')
    return `[${id}] type=${q.type || c.expectedType} targetLevel=${c.targetLevel}
Q: ${q.question}
${opts}
Explanation: ${q.explanation || 'N/A'}`
  }).join('\n\n')

  const prompt = `SESSION CONTENT${excerpted ? ' (the passages of a longer session most relevant to these candidates; "…" marks skipped parts)' : ''}:
${transcript}

The candidates were written under these rules; judge them by these rules:
${TEACHER_QUESTION_RULES}
PREVIOUSLY APPROVED QUESTIONS IN THIS ROOM (approval rule 4 — mark repeatsEarlier: true for a candidate repeating one's concept, reasoning pattern or question structure):
${previous.length ? previous.map(q => `- ${q}`).join('\n') : '(none yet — nothing has been asked in this room, so repeatsEarlier is false for every candidate)'}
${teacherLevel ? `\nTEACHER'S DIFFICULTY SETTING: ${String(ctx.teacherDifficulty).toLowerCase()} (closest level: ${teacherLevel}). Judge each candidate's actualLevel honestly; do not change its scores because of this setting.\n` : ''}
CANDIDATES (${sendable.length}):
${blocks}

Evaluate EVERY candidate exactly once. Return JSON in exactly this shape:
{"evaluations":[{"id":"C1","relevance":1,"correctness":1,"answerValidity":1,"clarity":1,"educationalValue":1,"difficultyFit":1,"answerValid":true,"grounded":true,"evidence":"","duplicateOf":null,"actualLevel":"basic","recallOnly":false,"closeDistractor":true,"obviousClue":false,"repeatsEarlier":false,"note":""}]}`

  return { prompt, idToKey, order }
}

/**
 * Tolerant JSON extraction: strips fences, finds the outer object/array, removes trailing commas.
 * @returns {Array|null} evaluations, or null when nothing parseable was found
 */
export function parseEvaluation(text) {
  if (!text) return null
  let s = String(text)
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/)
  if (fence) s = fence[1]
  const match = s.match(/(\{[\s\S]*\}|\[[\s\S]*\])/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0].replace(/,\s*([}\]])/g, '$1'))
    const list = Array.isArray(parsed) ? parsed : parsed?.evaluations
    return Array.isArray(list) ? list : null
  } catch {
    return null
  }
}

const clampScore = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return 1
  return Math.min(5, Math.max(1, n))
}

// Does the evaluator's quoted evidence actually appear in the transcript? Exact substring after
// normalization, or ≥80% of its content words present (tolerates small paraphrase/punctuation).
export function evidenceInTranscript(evidence, transcript) {
  const e = norm(evidence)
  if (!e) return false
  const t = norm(transcript)
  if (t.includes(e)) return true
  const words = tokenize(evidence)
  if (words.length === 0) return false
  const tSet = new Set(tokenize(transcript))
  return words.filter(w => tSet.has(w)).length / words.length >= 0.8
}

/**
 * Turn one raw model evaluation into a scored, verdicted record.
 */
export function scoreCandidate(candidate, rawEval, transcript) {
  const flags = [...candidate.structuralFlags]

  if (hasHardFlag(flags)) {
    return { score: 0, verdict: 'rejected', flags, answerValid: false, grounded: false, evidenceFound: false, note: 'Failed structural validation.', criteria: null }
  }
  if (!rawEval) {
    return { score: null, verdict: 'needs_review', flags: [...flags, 'not_evaluated'], answerValid: null, grounded: null, evidenceFound: false, note: 'Evaluator did not return a result for this question.', criteria: null }
  }

  const criteria = {}
  let weighted = 0
  for (const [k, w] of Object.entries(WEIGHTS)) {
    criteria[k] = clampScore(rawEval[k])
    weighted += criteria[k] * w
  }
  // Approval rule 2 (quality) checks — each failed one costs points so the stronger candidate
  // wins; none rejects a question on its own.
  const type = candidate.question?.type || candidate.expectedType
  if (rawEval.obviousClue === true) flags.push('answer_clue')
  // A True/False question is a single statement, so checking one fact is what it does: it is not
  // marked down as "recall only" (that held every TF candidate under the approval bar).
  if (rawEval.recallOnly === true && type !== 'TF') flags.push('recall_only')
  if (rawEval.closeDistractor === false && type !== 'TF') flags.push('weak_distractors')
  const penalty =
    (flags.includes('correct_option_longest') || flags.includes('answer_clue') ? CLUE_PENALTY : 0) +
    (flags.includes('weak_distractors') ? WEAK_DISTRACTOR_PENALTY : 0) +
    (flags.includes('recall_only') ? RECALL_ONLY_PENALTY : 0) +
    (flags.includes('long_question') ? LONG_QUESTION_PENALTY : 0)
  const score = Math.max(0, Math.round(((weighted - 1) / 4) * 100) - penalty)

  const answerValid = rawEval.answerValid !== false
  const grounded = rawEval.grounded !== false
  const evidenceFound = evidenceInTranscript(rawEval.evidence, transcript)
  if (!answerValid) flags.push('invalid_answer')
  if (!grounded) flags.push('not_grounded')
  if (!evidenceFound) flags.push('evidence_not_found')
  // Approval rule 4: repeating an already approved concept, reasoning pattern or structure (as
  // judged by Agent 4, or caught by wording overlap in code) rejects the candidate.
  if (rawEval.repeatsEarlier === true && !flags.includes('repeats_earlier_question')) flags.push('repeats_earlier_question')
  const repeats = flags.includes('repeats_earlier_question') || flags.includes('overlaps_this_set')
  const actualLevel = LEVELS.includes(String(rawEval.actualLevel).toLowerCase()) ? String(rawEval.actualLevel).toLowerCase() : null

  const blocking = flags.filter(f => !INFO_FLAGS.has(f))
  let verdict
  if (!answerValid || !grounded || repeats || score < REJECT_BELOW) verdict = 'rejected'
  else if (score < RECOMMEND_FROM || blocking.length > 0) verdict = 'needs_review'
  else verdict = 'acceptable'

  return { score, verdict, flags, answerValid, grounded, evidenceFound, actualLevel, note: String(rawEval.note || '').slice(0, 300), criteria }
}

// Higher is better. Ties: score → answerValidity → correctness → conceptual depth (rule 5) → clarity →
// (shuffled) prompt position. Agent level and agent order are never consulted.
function compareCandidates(a, b, order) {
  const s = (x) => x.evaluation.score ?? -1
  if (s(b) !== s(a)) return s(b) - s(a)
  for (const k of ['answerValidity', 'correctness', 'educationalValue', 'clarity']) {
    const d = (b.evaluation.criteria?.[k] || 0) - (a.evaluation.criteria?.[k] || 0)
    if (d !== 0) return d
  }
  return (order[a.key] ?? 1e9) - (order[b.key] ?? 1e9)
}

// The opening words of a question ("which of", "what would"), used to vary question structure.
const stemOf = (q) => norm(q?.question || '').split(' ').slice(0, 2).join(' ')

/**
 * Approve one candidate per slot (approval rules 5 and 6). Only an 'acceptable' candidate can be
 * approved; if none is, every candidate in the slot is rejected ('no_good_candidate') and the slot
 * is regenerated by the caller. Among candidates within SIMILAR_QUALITY_BAND points of the best,
 * the one that improves topic coverage wins (clearly less overlap with previously approved and
 * already-picked questions), then the one whose actual difficulty is closest to the teacher's setting,
 * then the conceptually deeper one, then a question opening not used yet, then the usual tie-breaks. Slots are
 * filled most-confident first so a strong question is not displaced by a weaker duplicate.
 * @param {Object} [ctx] — { previousQuestions: approved texts, teacherDifficulty: easy|medium|hard }
 * @returns {Object} slot -> { pick, status, overlaps }
 */
export function selectRecommendations(evaluated, numSlots, order = {}, ctx = {}) {
  const previous = (ctx.previousQuestions || []).map(String).filter(Boolean)
  const teacherLevel = TEACHER_LEVEL[String(ctx.teacherDifficulty || '').toLowerCase()] || null
  const bySlot = Array.from({ length: numSlots }, () => [])
  for (const c of evaluated) if (c.slot < numSlots) bySlot[c.slot].push(c)
  bySlot.forEach(list => list.sort((a, b) => compareCandidates(a, b, order)))

  const slotOrder = [...bySlot.keys()].sort((x, y) => {
    const top = (i) => bySlot[i].find(c => c.evaluation.verdict === 'acceptable')?.evaluation.score ?? -1
    return top(y) - top(x)
  })

  const chosen = []
  const picks = {}
  for (const slot of slotOrder) {
    const pool = bySlot[slot].filter(c => c.evaluation.verdict === 'acceptable')
    if (pool.length === 0) {
      // No candidate cleared the bar. If one is usable (valid answer, grounded, not a repeat — only
      // short of the score), offer the best of those for the teacher to review rather than leaving
      // the slot empty. The caller still tries regenerating the slot first ('fallback').
      const usable = bySlot[slot].filter(c => c.evaluation.verdict === 'needs_review' && c.evaluation.score !== null)
      const isDupOfChosen = (c) => chosen.some(o => similarity(fingerprint(c.question), fingerprint(o.question)) >= DUPLICATE_SIMILARITY)
      const fallback = usable.find(c => !isDupOfChosen(c)) || usable[0]
      if (fallback) {
        const overlaps = isDupOfChosen(fallback) // checked before adding it, or it matches itself
        chosen.push(fallback)
        picks[slot] = { pick: fallback, status: 'needs_review', overlaps, fallback: true }
      } else {
        picks[slot] = { pick: null, status: 'no_good_candidate', overlaps: false }
      }
      continue
    }
    const isDup = (c) => chosen.some(o =>
      similarity(fingerprint(c.question), fingerprint(o.question)) >= DUPLICATE_SIMILARITY ||
      c.evaluation.duplicateOfKey === o.key || o.evaluation.duplicateOfKey === c.key)
    const fresh = pool.filter(c => !isDup(c))
    const candidatesForPick = fresh.length > 0 ? fresh : pool

    // Rule 5 tie-break among similar-quality candidates.
    const best = candidatesForPick[0].evaluation.score
    const band = candidatesForPick.filter(c => c.evaluation.score >= best - SIMILAR_QUALITY_BAND)
    // Overlap in steps (0 little, 1 some, 2 a lot): a tiny wording difference must not decide.
    const overlapStep = (c) => {
      const others = [...previous, ...chosen.map(o => o.question?.question || '')]
      const maxSim = others.length ? Math.max(...others.map(t => similarity(c.question?.question || '', t))) : 0
      return maxSim < 0.25 ? 0 : maxSim < 0.45 ? 1 : 2
    }
    const usedStem = (c) => Number(chosen.some(o => stemOf(o.question) === stemOf(c.question)))
    const depth = (c) => (c.evaluation.criteria?.educationalValue || 0) - (c.evaluation.flags.includes('recall_only') ? 1 : 0)
    // An unknown level counts as one step away, so it never beats a known match.
    const levelDistance = (c) => !teacherLevel ? 0
      : c.evaluation.actualLevel ? Math.abs(LEVELS.indexOf(c.evaluation.actualLevel) - LEVELS.indexOf(teacherLevel)) : 1
    const pick = [...band].sort((a, b) =>
      (overlapStep(a) - overlapStep(b)) || (levelDistance(a) - levelDistance(b)) || (depth(b) - depth(a)) ||
      (usedStem(a) - usedStem(b)) || compareCandidates(a, b, order)
    )[0]
    chosen.push(pick)
    picks[slot] = { pick, status: 'recommended', overlaps: fresh.length === 0 }
  }

  // Second pass: a slot still without a clean approval (no acceptable candidate, or only one that
  // overlaps another pick) borrows a SPARE question — an acceptable candidate of the same type,
  // written for another slot, that was not picked there and repeats nothing already chosen. Each
  // agent writes one question per slot, so there are usually spares; this keeps the teacher from
  // having to choose by hand. The caller moves the borrowed question into the slot (swaps).
  const swaps = []
  const used = new Set(chosen.map(c => c.key))
  const touched = new Set() // `${agentId}#${slot}` already moved by a swap
  const dupOfAny = (c, list) => list.some(o =>
    similarity(fingerprint(c.question), fingerprint(o.question)) >= DUPLICATE_SIMILARITY ||
    c.evaluation.duplicateOfKey === o.key || o.evaluation.duplicateOfKey === c.key)
  for (let slot = 0; slot < numSlots; slot++) {
    const cur = picks[slot]
    if (!cur || (cur.status === 'recommended' && !cur.overlaps)) continue
    const type = bySlot[slot][0]?.expectedType
    if (!type) continue
    const others = chosen.filter(o => o !== cur.pick)
    const spare = evaluated
      .filter(c => c.slot !== slot && c.expectedType === type && c.evaluation.verdict === 'acceptable' &&
        !used.has(c.key) && picks[c.slot]?.status === 'recommended' &&
        !touched.has(`${c.agentId}#${c.slot}`) && !touched.has(`${c.agentId}#${slot}`) &&
        !dupOfAny(c, others) &&
        !previous.some(p => similarity(c.question?.question || '', p) >= DUPLICATE_SIMILARITY))
      .sort((a, b) => compareCandidates(a, b, order))[0]
    if (!spare) continue
    if (cur.pick) { used.delete(cur.pick.key); chosen.splice(chosen.indexOf(cur.pick), 1) }
    used.add(spare.key)
    chosen.push(spare)
    touched.add(`${spare.agentId}#${spare.slot}`)
    touched.add(`${spare.agentId}#${slot}`)
    swaps.push({ agentId: spare.agentId, from: spare.slot, to: slot })
    picks[slot] = { pick: spare, status: 'recommended', overlaps: false, borrowed: true }
  }
  Object.defineProperty(picks, 'swaps', { value: swaps, enumerable: false })
  return picks
}

function slotReasoning(status, pick, list, overlaps, { fallback = false, borrowed = false, autoLaunchable = false } = {}) {
  if (status === 'unavailable') return 'The AI evaluator could not assess this question. Please review the candidates manually.'
  if (status === 'no_good_candidate') {
    const notes = list.map(c => c.evaluation.note).filter(Boolean).slice(0, 2).join(' ')
    return `All candidates were rejected (weak, inaccurate, repetitive or ambiguous).${notes ? ' ' + notes : ''}`
  }
  const base = pick.evaluation.note || 'Strongest candidate on correctness, clarity and relevance.'
  const caution = status !== 'needs_review' ? ''
    : !fallback ? ' Best available, but review it before launching.'
      : autoLaunchable ? ' No candidate fully met the quality bar; this is the best usable one.'
        : ' No candidate fully met the quality bar; this is the best usable one — review it before launching.'
  const moved = borrowed ? ' (A spare approved question, written for another slot, was moved here.)' : ''
  const overlap = overlaps ? ' Note: it overlaps with another recommended question.' : ''
  return `${base}${caution}${moved}${overlap}`
}

/**
 * Main entry: evaluate all candidates and build per-slot recommendations.
 *
 * @param {Object}   p
 * @param {Object}   p.agentResults
 * @param {string[]} p.questionTypes — requested type per slot (length = configured count)
 * @param {string}   p.transcript    — the same (trimmed) text the generators saw
 * @param {Function} p.callModel     — async (prompt) => responseText
 * @param {Function} [p.rng]         — random source (tests)
 * @returns {Promise<{ results: Array, meta: { elapsed, error, evaluatedCount } }>}
 */
export async function evaluateCandidates({ agentResults, questionTypes, transcript, callModel, previousQuestions = [], sameSetQuestions = [], difficulty = null, rng = Math.random }) {
  const start = Date.now()
  const numSlots = questionTypes.length
  const ctx = { previousQuestions, teacherDifficulty: difficulty }
  const candidates = buildCandidates(agentResults, questionTypes, previousQuestions, sameSetQuestions)
  const nothingAskedYet = !(previousQuestions || []).some(Boolean)
  const { context, excerpted } = buildEvaluationContext(transcript, candidates)
  const { prompt, idToKey, order } = buildEvaluationPrompt(candidates, context, rng, excerpted, ctx)

  let rawByKey = {}
  let error = null
  if (prompt) {
    try {
      const text = await callModel(prompt)
      const list = parseEvaluation(text)
      if (!list) throw new Error('Evaluator response was not valid JSON')
      for (const e of list) {
        const key = idToKey[String(e?.id || '').trim()]
        // The model sometimes reports a repeat although nothing has been asked yet; that is impossible.
        if (key && !rawByKey[key]) rawByKey[key] = nothingAskedYet ? { ...e, repeatsEarlier: false } : e
      }
      if (Object.keys(rawByKey).length === 0) throw new Error('Evaluator returned no usable evaluations')
    } catch (err) {
      error = err.message || 'Evaluator failed'
      rawByKey = null
    }
  }

  const evaluated = candidates.map(c => {
    const raw = rawByKey ? rawByKey[c.key] : undefined
    const evaluation = rawByKey === null && !hasHardFlag(c.structuralFlags)
      ? { score: null, verdict: 'needs_review', flags: [...c.structuralFlags, 'not_evaluated'], answerValid: null, grounded: null, evidenceFound: false, note: '', criteria: null }
      : scoreCandidate(c, raw, transcript)
    evaluation.duplicateOfKey = raw?.duplicateOf ? idToKey[String(raw.duplicateOf).trim()] || null : null
    return { ...c, evaluation }
  })

  const picks = rawByKey === null ? {} : selectRecommendations(evaluated, numSlots, order, ctx)

  // Move borrowed spare questions into the slot that needed them: the agent's question at the two
  // slots trade places, both in the candidates and in agentResults (which the caller returns).
  for (const { agentId, from, to } of picks.swaps || []) {
    for (const c of evaluated) {
      if (c.agentId !== agentId) continue
      if (c.slot === from) c.slot = to
      else if (c.slot === to) c.slot = from
    }
    const qs = agentResults[agentId]?.questions
    if (qs) [qs[to], qs[from]] = [qs[from], qs[to]]
  }

  const results = []
  for (let slot = 0; slot < numSlots; slot++) {
    const list = evaluated.filter(c => c.slot === slot)
    if (list.length === 0) continue
    const { pick = null, status = 'unavailable', overlaps = false, fallback = false, borrowed = false } = picks[slot] || {}
    // Auto-launch may send this slot's pick without the teacher: an approved pick, or a below-the-bar
    // pick that is still decent (valid answer, grounded, no repeat, no blocking flag, score ≥
    // AUTO_LAUNCH_MIN_SCORE) and does not overlap another pick.
    const autoLaunchable = !!pick && !overlaps && (status === 'recommended' ||
      (status === 'needs_review' && fallback && (pick.evaluation.score ?? 0) >= AUTO_LAUNCH_MIN_SCORE &&
        pick.evaluation.flags.every(f => INFO_FLAGS.has(f))))
    const info = pick ? agentResults[pick.agentId] : null
    const recommendedKey = status === 'recommended' || status === 'needs_review' ? pick?.key : null
    results.push({
      questionIndex: slot,
      status,
      fallback, // true: no candidate cleared the bar; this is the best usable one, for review
      borrowed, // true: a spare approved question written for another slot was moved here
      autoLaunchable,
      recommendedAgentId: pick?.agentId || null,
      recommendedQuestionId: pick?.question?.id || null,
      score: pick?.evaluation.score ?? null,
      reasoning: slotReasoning(status, pick, list, overlaps, { fallback, borrowed, autoLaunchable }),
      agentLabel: info?.label || null,
      agentColor: info?.color || null,
      agentIcon: info?.icon || null,
      candidates: list.map(c => ({
        agentId: c.agentId,
        questionId: c.question?.id || null,
        verdict: c.key === recommendedKey ? 'recommended' : c.evaluation.verdict,
        score: c.evaluation.score,
        answerValid: c.evaluation.answerValid,
        grounded: c.evaluation.grounded,
        evidenceFound: c.evaluation.evidenceFound,
        actualLevel: c.evaluation.actualLevel || null,
        flags: c.evaluation.flags,
        note: c.evaluation.note
      }))
    })
  }

  return {
    results,
    meta: {
      elapsed: ((Date.now() - start) / 1000).toFixed(1),
      error,
      evaluatedCount: rawByKey ? Object.keys(rawByKey).length : 0,
      contextWords: context.split(/\s+/).length,
      excerpted
    }
  }
}
