// Questions that can be answered without having followed the class, because the numbers that decide the
// answer are printed in the question itself or in another question of the same set.
import { tokenize } from './questionEvaluator.js'

const numbersIn = (text) => [...new Set((String(text || '').match(/\d[\d,]*(?:\.\d+)?/g) || [])
  .map(n => Number(n.replace(/,/g, ''))).filter(Number.isFinite))]

// "larger than the total" compares two things; "fewer than 26" only states an amount.
const COMPARES = /\b(?:larger|smaller|greater|higher|lower|bigger|longer|shorter|fewer|older|more|less)\b[^.]*?\bthan\s+(?!(?:about |around |nearly )?\d)|\b(?:exceeds?|outnumbers?|equals?|equal to|the same as)\b/i

/** A True/False statement that compares numbers it shows, or whose numbers can simply be multiplied. */
export function showsItsOwnAnswer(q) {
  if (q?.type !== 'TF') return false
  const n = numbersIn(q.question)
  if (n.length < 2) return false
  if (COMPARES.test(q.question)) return true
  return n.some((a, i) => n.some((b, j) => j > i && a > 1 && b > 1 && n.includes(a * b)))
}

/** Does reading question `a` tell the answer to question `b`? Same number about the same thing. */
export function revealsAnswerOf(a, b) {
  const correct = (b?.options || []).filter(o => o.isCorrect).map(o => o.text).join(' ')
  const shown = numbersIn(a?.question)
  if (!numbersIn(`${b?.question} ${correct}`).some(n => shown.includes(n))) return false
  const words = new Set(tokenize(a.question).filter(w => !/\d/.test(w)))
  return new Set(tokenize(`${b.question} ${correct}`).filter(w => !/\d/.test(w) && words.has(w))).size >= 2
}

/**
 * When an earlier recommended question reveals the answer to a later one, recommend another approved
 * question for one of the two slots. Scores and verdicts of the evaluator stay as they are; if there is no
 * suitable approved question, nothing changes.
 * @returns {number} how many recommendations were changed
 */
export function avoidRevealedAnswers(evaluatorResults, agentResults) {
  const questionOf = (slot, agentId) => agentResults[agentId]?.questions?.[slot]
  const picks = evaluatorResults.filter(r => r.status === 'recommended' && questionOf(r.questionIndex, r.recommendedAgentId))
    .sort((a, b) => a.questionIndex - b.questionIndex)
  const pickOf = (r) => questionOf(r.questionIndex, r.recommendedAgentId)
  const clash = (q, r) => picks.some(o => o !== r && (o.questionIndex < r.questionIndex ? revealsAnswerOf(pickOf(o), q) : revealsAnswerOf(q, pickOf(o))))

  const replacePick = (r, other) => {
    const next = r.candidates
      .filter(c => c.verdict === 'acceptable' && questionOf(r.questionIndex, c.agentId) && !clash(questionOf(r.questionIndex, c.agentId), r))
      .sort((a, b) => b.score - a.score)[0]
    if (!next) return false
    const { label, color, icon } = agentResults[next.agentId]
    r.candidates = r.candidates.map(c => (c === next ? { ...c, verdict: 'recommended' } : c.verdict === 'recommended' ? { ...c, verdict: 'acceptable' } : c))
    Object.assign(r, {
      recommendedAgentId: next.agentId,
      recommendedQuestionId: next.questionId,
      score: next.score,
      reasoning: `${next.note} (Chosen because the first choice and question ${other.questionIndex + 1} give away each other's answer.)`.trim(),
      agentLabel: label || null,
      agentColor: color || null,
      agentIcon: icon || null,
      autoLaunchable: true,
      borrowed: false
    })
    return true
  }

  let changed = 0
  picks.forEach((later, i) => {
    for (const earlier of picks.slice(0, i)) {
      if (!revealsAnswerOf(pickOf(earlier), pickOf(later))) continue
      if (replacePick(later, earlier) || replacePick(earlier, later)) changed++
    }
  })
  return changed
}
