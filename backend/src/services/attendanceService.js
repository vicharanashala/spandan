import RoomMember from '../models/RoomMember.js'
import User from '../models/User.js'

const VALID_FOCUS_STATUSES = new Set(['attentive', 'warning', 'paused'])

/**
 * Clamp and compute bounded student attendance metrics so a stale or modified client
 * cannot submit negative numbers or exceed the room's actual elapsed wall-clock time.
 */
export function computeAttendanceMetrics({
  totalSeconds,
  attentiveSeconds,
  focusStatus = 'attentive',
  qualifyPercent = 75,
  maxElapsedSeconds = Infinity
}) {
  const safeMax = Number.isFinite(maxElapsedSeconds) && maxElapsedSeconds > 0
    ? Math.floor(maxElapsedSeconds)
    : Number.MAX_SAFE_INTEGER

  const totalAttendedSeconds = Math.min(
    safeMax,
    Math.max(0, Math.floor(Number(totalSeconds) || 0))
  )
  const activeAttentiveSeconds = Math.min(
    totalAttendedSeconds,
    Math.max(0, Math.floor(Number(attentiveSeconds) || 0))
  )
  const attendanceScore = totalAttendedSeconds > 0
    ? Math.min(100, Math.round((activeAttentiveSeconds / totalAttendedSeconds) * 100))
    : 100

  const clampedQualify = Math.min(100, Math.max(10, Number(qualifyPercent) || 75))
  const safeStatus = VALID_FOCUS_STATUSES.has(focusStatus) ? focusStatus : 'attentive'

  return {
    totalAttendedSeconds,
    activeAttentiveSeconds,
    attendanceScore,
    focusStatus: safeStatus,
    isQualified: attendanceScore >= clampedQualify
  }
}

/**
 * Persist an attendance heartbeat for an already-enrolled student in an active Focus HUD room.
 * Bounds reported seconds to elapsed room duration (+60s skew tolerance).
 */
export async function recordAttendanceTick({
  room,
  studentId,
  totalSeconds,
  attentiveSeconds,
  focusStatus
}) {
  if (!room || room.endedAt || !room.settings?.focusHudEnabled) return null

  const roomCreatedMs = room.createdAt ? new Date(room.createdAt).getTime() : Date.now()
  const maxElapsedSeconds = Math.max(60, Math.floor((Date.now() - roomCreatedMs) / 1000) + 60)
  const qualifyPercent = room.settings?.attendanceQualifyPercent ?? 75

  const metrics = computeAttendanceMetrics({
    totalSeconds,
    attentiveSeconds,
    focusStatus,
    qualifyPercent,
    maxElapsedSeconds
  })

  const update = {
    totalAttendedSeconds: metrics.totalAttendedSeconds,
    activeAttentiveSeconds: metrics.activeAttentiveSeconds,
    attendanceScore: metrics.attendanceScore,
    focusStatus: metrics.focusStatus,
    isQualified: metrics.isQualified
  }
  if (metrics.focusStatus === 'attentive') {
    update.lastAttentiveAt = new Date()
  }

  await RoomMember.updateOne(
    { roomId: room._id, studentId },
    { $set: update }
  )

  return metrics
}

/**
 * Build a teacher-only live attendance & focus summary for a room.
 * Returns aggregate counters plus per-student breakdown (names only, no emails).
 */
export async function getRoomAttendanceSummary(roomId) {
  const members = await RoomMember.find({ roomId })
    .select('studentId joinedAt totalAttendedSeconds activeAttentiveSeconds attendanceScore focusStatus isQualified lastAttentiveAt')
    .lean()

  if (!members.length) {
    return {
      summary: {
        totalTracked: 0,
        attentiveCount: 0,
        warningCount: 0,
        pausedCount: 0,
        qualifiedCount: 0,
        averageScore: 100
      },
      students: []
    }
  }

  const studentIds = members.map(m => m.studentId)
  const users = await User.find({ _id: { $in: studentIds } }).select('name').lean()
  const nameById = new Map(users.map(u => [u._id.toString(), u.name || 'Student']))

  let attentiveCount = 0
  let warningCount = 0
  let pausedCount = 0
  let qualifiedCount = 0
  let scoreSum = 0

  const students = members.map((m) => {
    const status = m.focusStatus || 'attentive'
    if (status === 'paused') pausedCount++
    else if (status === 'warning') warningCount++
    else attentiveCount++

    const score = m.attendanceScore != null ? m.attendanceScore : 100
    if (m.isQualified) qualifiedCount++
    scoreSum += score

    return {
      studentId: m.studentId.toString(),
      name: nameById.get(m.studentId.toString()) || 'Student',
      totalAttendedSeconds: m.totalAttendedSeconds || 0,
      activeAttentiveSeconds: m.activeAttentiveSeconds || 0,
      attendanceScore: score,
      focusStatus: status,
      isQualified: !!m.isQualified,
      lastAttentiveAt: m.lastAttentiveAt || m.joinedAt || null
    }
  })

  // Sort lowest attendance score first so struggling/away students surface at the top for the teacher
  students.sort((a, b) => a.attendanceScore - b.attendanceScore || a.name.localeCompare(b.name))

  return {
    summary: {
      totalTracked: members.length,
      attentiveCount,
      warningCount,
      pausedCount,
      qualifiedCount,
      averageScore: Math.round(scoreSum / members.length)
    },
    students
  }
}
