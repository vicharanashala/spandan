// Server copy of the one rule for a launchable answer key (same rule as frontend/src/lib/answerKey.js).
// Used when questions are generated (an invalid one is dropped, never guessed) and when a question is
// saved for launch (POST /questions refuses it), so no question reaches students without a marked answer.
//   MCQ / TF: exactly one option correct. MSQ: at least two correct and at least one wrong.
//   Always: at least two options, none empty, no two the same.
// Returns null when the question is fine, else a short reason.
export function answerKeyProblem(question) {
  const type = question?.type || 'MCQ'
  const options = Array.isArray(question?.options) ? question.options : []

  if (options.length < 2) return 'needs at least two answer options'
  const texts = options.map((o) => String(o?.text ?? '').trim())
  if (texts.some((t) => !t)) return 'has an empty answer option'
  if (new Set(texts.map((t) => t.toLowerCase())).size !== texts.length) return 'has two answer options that are the same'

  const correct = options.filter((o) => o?.isCorrect === true).length
  if (type === 'MSQ') {
    if (correct < 2 || correct === options.length) return 'needs at least two correct answers and at least one wrong answer'
    return null
  }
  if (correct === 0) return 'has no correct answer marked'
  if (correct > 1) return 'has more than one correct answer marked'
  return null
}
