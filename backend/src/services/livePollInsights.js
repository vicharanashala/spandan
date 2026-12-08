// Real-time Live Poll Misconception Signal service.
//
// Computes option-level response patterns and misconception signals ONLY for the
// server-tracked active question (`Room.currentQuestion`) when it is an MCQ or TF poll.
// MSQ is intentionally excluded from mutually-exclusive distractor alerts so
// multi-select choices are never misinterpreted as single-choice misconceptions.
//
// This module contains pure calculation logic (independently unit-testable without a DB)
// plus a thin MongoDB helper that queries ONLY the single active question using the
// existing `{ roomId: 1, questionId: 1, studentId: 1 }` index prefix.

import mongoose from 'mongoose'

export const SUPPORTED_LIVE_POLL_TYPES = new Set(['MCQ', 'TF'])

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

// Safely parse a positive integer.
// Invalid, negative, zero, decimal and empty values use the fallback.
function readPositiveInteger(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback
  }

  const parsed = Number(value)

  return Number.isSafeInteger(parsed) && parsed > 0
    ? parsed
    : fallback
}

// Safely parse a percentage between 0 (exclusive) and 100 (inclusive).
function readPercentage(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return fallback
  }

  const parsed = Number(value)

  return Number.isFinite(parsed) && parsed > 0 && parsed <= 100
    ? parsed
    : fallback
}

// Default misconception detection thresholds.
// These values can be overridden through environment variables.
export const DEFAULT_MISCONCEPTION_THRESHOLDS = Object.freeze({
  minTotalResponses: readPositiveInteger(
    process.env.MISCONCEPTION_MIN_RESPONSES,
    5
  ),

  minIncorrectResponses: readPositiveInteger(
    process.env.MISCONCEPTION_MIN_INCORRECT,
    3
  ),

  minDominantDistractorPct: readPercentage(
    process.env.MISCONCEPTION_MIN_DISTRACTOR_PCT,
    50
  )
})

const round1 = (value) => Math.round(value * 10) / 10

// Resolve optional threshold overrides.
// Invalid overrides fall back to the configured defaults.
export function resolveMisconceptionThresholds(overrides = {}) {
  return {
    minTotalResponses: readPositiveInteger(
      overrides.minTotalResponses,
      DEFAULT_MISCONCEPTION_THRESHOLDS.minTotalResponses
    ),

    minIncorrectResponses: readPositiveInteger(
      overrides.minIncorrectResponses,
      DEFAULT_MISCONCEPTION_THRESHOLDS.minIncorrectResponses
    ),

    minDominantDistractorPct: readPercentage(
      overrides.minDominantDistractorPct,
      DEFAULT_MISCONCEPTION_THRESHOLDS.minDominantDistractorPct
    )
  }
}

function optionLabel(index) {
  return LETTERS[index] || `Option ${index + 1}`
}

function buildTeachingSuggestion({
  topIncorrectOption,
  correctPercentage,
  incorrectCount
}) {
  if (!topIncorrectOption) return null

  const {
    label,
    text,
    count,
    percentageOfIncorrect
  } = topIncorrectOption

  const preview = text && text.length > 70
    ? `${text.slice(0, 67)}...`
    : text

  if (correctPercentage < 40 && percentageOfIncorrect >= 65) {
    return `Most incorrect responses converged on Option ${label} (${percentageOfIncorrect}% of wrong answers). Pause to address why "${preview}" is tempting and clarify the underlying concept before moving on.`
  }

  if (percentageOfIncorrect >= 65) {
    return `${percentageOfIncorrect}% of incorrect answers (${count} of ${incorrectCount}) chose Option ${label} ("${preview}"). Compare Option ${label} directly against the correct answer to clear up this common misunderstanding.`
  }

  return `${count} of ${incorrectCount} incorrect responses (${percentageOfIncorrect}%) selected Option ${label} ("${preview}"). Consider briefly clarifying why Option ${label} does not hold.`
}

function emptyInsightBase({
  roomId = null,
  question = null,
  active = false,
  supported = false,
  reason = null,
  thresholds
}) {
  return {
    roomId: roomId ? String(roomId) : null,
    questionId: question?._id ? String(question._id) : null,
    questionText: question?.question || '',
    questionType: question?.type || null,
    active,
    supported,
    totalResponses: 0,
    correctCount: 0,
    incorrectCount: 0,
    correctPercentage: 0,
    incorrectPercentage: 0,
    optionCounts: [],
    topIncorrectOption: null,
    hasMisconceptionSignal: false,
    signalReason: reason,
    suggestion: null,
    thresholds
  }
}

/**
 * Pure calculation for live poll misconception detection.
 *
 * @param {object} params
 * @param {object|null} params.question
 *        Question metadata (`_id`, `question`, `type`, `options`)
 * @param {Array} [params.aggregatedRows]
 *        Rows from Response.aggregate (`{ _id: { optionIndex, isCorrect }, count }`)
 * @param {object} [params.thresholds]
 *        Optional threshold overrides
 * @param {string|null} [params.roomId]
 *        Optional room id for payload correlation
 * @returns {object}
 *        Teacher-only live misconception insight object
 */
export function computeLivePollInsights({
  room = null,
  question,
  aggregatedRows = [],
  thresholds: thresholdOverrides = {},
  roomId = null
} = {}) {
  const thresholds = resolveMisconceptionThresholds(thresholdOverrides)
  const resolvedRoomId = roomId || room?._id || null

  if (room && (room.endedAt || room.isActive === false)) {
    return emptyInsightBase({
      roomId: resolvedRoomId,
      question,
      active: false,
      supported: false,
      reason: 'room_ended',
      thresholds
    })
  }

  if (!question || !Array.isArray(question.options) || question.options.length === 0) {
    return emptyInsightBase({
      roomId: resolvedRoomId,
      question,
      active: false,
      supported: false,
      reason: 'no_active_question',
      thresholds
    })
  }

  if (!SUPPORTED_LIVE_POLL_TYPES.has(question.type)) {
    return emptyInsightBase({
      roomId: resolvedRoomId,
      question,
      active: true,
      supported: false,
      reason: 'unsupported_question_type',
      thresholds
    })
  }

  const options = question.options
  const optionCountLen = options.length

  const counts = new Array(optionCountLen).fill(0)
  const incorrectByOption = new Array(optionCountLen).fill(0)

  let totalResponses = 0
  let correctCount = 0
  let incorrectCount = 0

  for (const row of aggregatedRows || []) {
    const count = Number(row?.count)

    if (!Number.isFinite(count) || count <= 0) continue

    const rawIndex = row?._id && typeof row._id === 'object'
      ? row._id.optionIndex
      : row?.optionIndex

    const optionIndex = typeof rawIndex === 'number'
      ? rawIndex
      : Number.NaN

    const hasValidOption =
      Number.isInteger(optionIndex) &&
      optionIndex >= 0 &&
      optionIndex < optionCountLen

    const rawIsCorrect = row?._id && typeof row._id === 'object'
      ? row._id.isCorrect
      : row?.isCorrect

    const isCorrect = typeof rawIsCorrect === 'boolean'
      ? rawIsCorrect
      : (hasValidOption ? Boolean(options[optionIndex]?.isCorrect) : false)

    totalResponses += count

    if (isCorrect) {
      correctCount += count
    } else {
      incorrectCount += count
    }

    if (hasValidOption) {
      counts[optionIndex] += count

      if (!options[optionIndex]?.isCorrect) {
        incorrectByOption[optionIndex] += count
      }
    }
  }

  const correctPercentage = totalResponses > 0
    ? round1((correctCount / totalResponses) * 100)
    : 0

  const incorrectPercentage = totalResponses > 0
    ? round1((incorrectCount / totalResponses) * 100)
    : 0

  const optionCounts = options.map((opt, index) => ({
    index,
    label: optionLabel(index),
    text: opt?.text || '',
    isCorrect: Boolean(opt?.isCorrect),
    count: counts[index],
    percentageOfTotal: totalResponses > 0
      ? round1((counts[index] / totalResponses) * 100)
      : 0
  }))

  // Identify the most frequently selected incorrect option.
  let bestIndex = -1
  let bestCount = 0

  for (let i = 0; i < optionCountLen; i++) {
    if (options[i]?.isCorrect) continue

    if (incorrectByOption[i] > bestCount) {
      bestCount = incorrectByOption[i]
      bestIndex = i
    }
  }

  const topIncorrectOption =
    bestIndex !== -1 && incorrectCount > 0
      ? {
          index: bestIndex,
          label: optionLabel(bestIndex),
          text: options[bestIndex]?.text || '',
          count: bestCount,
          percentageOfTotal: totalResponses > 0
            ? round1((bestCount / totalResponses) * 100)
            : 0,
          percentageOfIncorrect: round1(
            (bestCount / incorrectCount) * 100
          )
        }
      : null

  // Determine whether the misconception detection thresholds are satisfied.
  let signalReason = 'signal_active'
  let hasMisconceptionSignal = false

  if (totalResponses < thresholds.minTotalResponses) {
    signalReason = 'insufficient_total_responses'
  } else if (incorrectCount < thresholds.minIncorrectResponses) {
    signalReason = 'insufficient_incorrect_responses'
  } else if (
    !topIncorrectOption ||
    topIncorrectOption.percentageOfIncorrect <
      thresholds.minDominantDistractorPct
  ) {
    signalReason = 'no_dominant_distractor'
  } else {
    hasMisconceptionSignal = true
  }

  return {
    roomId: resolvedRoomId ? String(resolvedRoomId) : null,
    questionId: question._id ? String(question._id) : null,
    questionText: question.question || '',
    questionType: question.type,
    active: true,
    supported: true,
    totalResponses,
    correctCount,
    incorrectCount,
    correctPercentage,
    incorrectPercentage,
    optionCounts,
    topIncorrectOption,
    hasMisconceptionSignal,
    signalReason,
    suggestion: hasMisconceptionSignal
      ? buildTeachingSuggestion({
          topIncorrectOption,
          correctPercentage,
          incorrectCount
        })
      : null,
    thresholds
  }
}

/**
 * Fetches live misconception insights for a room's currently active question.
 *
 * Uses only Room.currentQuestion (server-authoritative) and queries responses
 * scoped to `{ roomId, questionId }`.
 */
export async function getLivePollInsightsForRoom({
  Room,
  Question,
  Response,
  roomId,
  thresholds = {}
}) {
  const resolvedThresholds = resolveMisconceptionThresholds(thresholds)

  const room = await Room.findById(roomId)
    .select('teacher currentQuestion isActive endedAt code')
    .lean()

  if (!room) {
    return {
      found: false,
      teacherId: null,
      roomCode: null,
      insight: null
    }
  }

  const teacherId = String(room.teacher?._id ?? room.teacher)
  const roomCode = room.code || null

  if (room.endedAt || room.isActive === false) {
    return {
      found: true,
      teacherId,
      roomCode,
      insight: emptyInsightBase({
        roomId: room._id,
        active: false,
        supported: false,
        reason: 'room_ended',
        thresholds: resolvedThresholds
      })
    }
  }

  if (!room.currentQuestion) {
    return {
      found: true,
      teacherId,
      roomCode,
      insight: emptyInsightBase({
        roomId: room._id,
        active: false,
        supported: false,
        reason: 'no_active_question',
        thresholds: resolvedThresholds
      })
    }
  }

  const question = await Question.findById(room.currentQuestion)
    .select('question type options')
    .lean()

  if (!question) {
    return {
      found: true,
      teacherId,
      roomCode,
      insight: emptyInsightBase({
        roomId: room._id,
        active: false,
        supported: false,
        reason: 'no_active_question',
        thresholds: resolvedThresholds
      })
    }
  }

  if (!SUPPORTED_LIVE_POLL_TYPES.has(question.type)) {
    return {
      found: true,
      teacherId,
      roomCode,
      insight: computeLivePollInsights({
        question,
        aggregatedRows: [],
        thresholds: resolvedThresholds,
        roomId: room._id
      })
    }
  }

  const toObjId = (id) => (
    id instanceof mongoose.Types.ObjectId
      ? id
      : new mongoose.Types.ObjectId(String(id))
  )

  const aggregatedRows = await Response.aggregate([
    {
      $match: {
        roomId: toObjId(room._id),
        questionId: toObjId(question._id)
      }
    },
    {
      $group: {
        _id: {
          optionIndex: {
            $ifNull: [
              '$selectedOption',
              { $arrayElemAt: ['$selectedOptions', 0] }
            ]
          },
          isCorrect: '$isCorrect'
        },
        count: {
          $sum: 1
        }
      }
    }
  ])

  return {
    found: true,
    teacherId,
    roomCode,
    insight: computeLivePollInsights({
      question,
      aggregatedRows,
      thresholds: resolvedThresholds,
      roomId: room._id
    })
  }
}

/**
 * Emits live poll misconception insights ONLY to the room-owning teacher's
 * private user channel (`user:<teacherId>`), never to the public room channel.
 */
export async function emitTeacherLivePollInsights({
  io,
  Room,
  Question,
  Response,
  roomId,
  thresholds = {}
}) {
  if (!io || !roomId) return null

  const result = await getLivePollInsightsForRoom({
    Room,
    Question,
    Response,
    roomId,
    thresholds
  })

  if (result?.found && result.teacherId && result.insight) {
    io.to(`user:${result.teacherId}`).emit(
      'live_poll:misconception',
      result.insight
    )
  }

  return result
}