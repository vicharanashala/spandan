import React, { useState, useEffect } from 'react'
import QuestionEditor from './QuestionEditor'

/**
 * MultiAgentQuestionPopup
 *
 * Full-screen overlay showing questions from all agents side-by-side.
 * Supports multi-question navigation: if each agent generates N questions,
 * the teacher sees question[0] from all agents first, selects & launches one,
 * then clicks "Next" to see question[1], etc.
 *
 * Props:
 *   agentResults      — { agent_1: { questions, label, color, icon, error, elapsed }, ... }
 *   evaluatorResults  — [{ questionIndex, status, recommendedAgentId, score, reasoning, agentLabel, agentColor,
 *                          agentIcon, candidates: [{ agentId, verdict, score, flags, note, ... }] }]
 *                       status: 'recommended' | 'needs_review' | 'no_good_candidate' | 'unavailable'
 *   transcriptInfo    — { wordCount, truncated, usedWords } (optional)
 *   onApprove         — (question, agentInfo) => void — called when teacher selects & launches
 *   onClose           — () => void
 *   onRegenerate      — () => void — re-run all agents
 *   isRegenerating    — boolean
 *   roomSettings      — { timeToAnswer, points, ... }
 */

// Short teacher-facing labels for the evaluator's flags.
const FLAG_LABELS = {
  empty_question: 'Missing question text',
  placeholder_options: 'Placeholder options',
  wrong_option_count: 'Wrong number of options',
  no_correct_option: 'No correct answer marked',
  multiple_correct_options: 'More than one correct answer',
  too_few_correct_options: 'MSQ needs 2+ correct answers',
  duplicate_options: 'Duplicate options',
  type_mismatch: 'Different type than requested',
  invalid_answer: 'Answer key looks wrong',
  not_grounded: 'Not supported by the content',
  evidence_not_found: 'No supporting quote found',
  correct_option_longest: 'Correct option stands out (much longer)',
  repeats_earlier_question: 'Repeats a question already asked',
  overlaps_this_set: 'Too similar to another question in this set',
  recall_only: 'Only tests sentence recall',
  weak_distractors: 'No conceptually close wrong option',
  answer_clue: 'Wording gives the answer away',
  long_question: 'Longer than two lines',
  not_evaluated: 'Not evaluated'
}

const VERDICT_STYLE = {
  recommended: { label: 'Recommended', color: '#f59e0b' },
  acceptable: { label: 'Good', color: '#10b981' },
  needs_review: { label: 'Review', color: '#f97316' },
  rejected: { label: 'Not recommended', color: '#ef4444' }
}

// Which AI wrote or judged a question, e.g. "By 🔴 Gemini · gemini-3.8-flash".
function SourceBadge({ label, source }) {
  if (!source?.name) return null
  return (
    <div style={{ fontSize: '11px', color: 'var(--text-secondary, #999)', overflowWrap: 'anywhere' }}>
      {label} <strong style={{ color: 'var(--text-primary, #fff)' }}>{source.icon} {source.name}</strong>
      {source.model ? ` · ${source.model.split('/').pop()}` : ''}{source.smaller ? ' (smaller model)' : ''}
    </div>
  )
}

// Auto-launch: seconds the teacher has to cancel before Agent 4's pick is launched.
export const AUTO_LAUNCH_DELAY_S = 5

function MultiAgentQuestionPopup({
  agentResults = {},
  evaluatorResults = [],
  providerNotes = [], // [{ name, job, reason }] when an AI did not do its share
  transcriptInfo = null,
  launchMode = 'manual', // 'auto' = launch Agent 4's recommended question automatically
  onApprove,
  onClose,
  onRegenerate,
  isRegenerating = false,
  roomSettings = {}
}) {
  // Current question index (for multi-question navigation)
  const [currentIndex, setCurrentIndex] = useState(0)
  const [selectedAgent, setSelectedAgent] = useState(null)
  const [editingAgent, setEditingAgent] = useState(null)
  const [editedQuestions, setEditedQuestions] = useState({}) // `${agentId}_${index}` -> edited question
  const [launchedIndices, setLaunchedIndices] = useState(new Set()) // which question indices have been launched
  // The launcher runs independently of which question the teacher is viewing, so looking at
  // another question never cuts off the live one:
  //   live    — the question students are answering now: { slot, remaining } (seconds)
  //   pending — the next launch, counting down AUTO_LAUNCH_DELAY_S: { slot, agentId, remaining }
  //   queue   — slots the teacher chose a question for, launched in that order AFTER every
  //             automatic (Agent 4) launch
  //   slotChoice — slot -> agentId launched or queued for it
  const [live, setLive] = useState(null)
  const [pending, setPending] = useState(null)
  const [queue, setQueue] = useState([])
  const [slotChoice, setSlotChoice] = useState({})
  // Auto-launch: on/off for this popup (the teacher can switch it off here), and the slots the
  // teacher took out of auto-launch (Cancel, or selecting/editing a card).
  const [autoMode, setAutoMode] = useState(launchMode === 'auto')
  const [manualSlots, setManualSlots] = useState(new Set())

  // One 1-second ticker drives both the live question's answer time and the launch countdown.
  const timerRunning = !!live || !!pending
  useEffect(() => {
    if (!timerRunning) return
    const id = setInterval(() => {
      setLive(l => (l && l.remaining > 0 ? { ...l, remaining: l.remaining - 1 } : l))
      setPending(p => (p && p.remaining > 0 ? { ...p, remaining: p.remaining - 1 } : p))
    }, 1000)
    return () => clearInterval(id)
  }, [timerRunning])

  // Reset the (unlaunched) selection when navigating to another question
  useEffect(() => {
    setSelectedAgent(null)
    setEditingAgent(null)
  }, [currentIndex])

  // Sort agents by efficiency level
  const sortedAgents = Object.entries(agentResults)
    .sort(([, a], [, b]) => (a.efficiencyLevel || 0) - (b.efficiencyLevel || 0))

  // Total number of questions (max across agents)
  const totalQuestions = Math.max(
    ...Object.values(agentResults).map(r => r.questions?.length || 0),
    1
  )

  const isCurrentLaunched = launchedIndices.has(currentIndex)
  const isCurrentQueued = queue.includes(currentIndex)
  const isCurrentPending = pending?.slot === currentIndex
  const isLastQuestion = currentIndex >= totalQuestions - 1
  const allDone = launchedIndices.size >= totalQuestions

  // Evaluator result for a slot. Older responses had no status; a recommendation with an agent
  // id counts as 'recommended'.
  const evalFor = (slot) => evaluatorResults.find(r => r.questionIndex === slot) || null
  const statusOf = (r) => r?.status || (r?.recommendedAgentId ? 'recommended' : null)
  const currentRecommendation = evalFor(currentIndex)
  const recStatus = statusOf(currentRecommendation)
  const hasPick = !!currentRecommendation?.recommendedAgentId &&
    (recStatus === 'recommended' || recStatus === 'needs_review')
  const getCandidateEval = (agentId) =>
    currentRecommendation?.candidates?.find(c => c.agentId === agentId) || null

  // Get the question for an agent at a slot (the teacher's edits win)
  const getQuestionAt = (agentId, slot) => {
    const editKey = `${agentId}_${slot}`
    if (editedQuestions[editKey]) return editedQuestions[editKey]
    return agentResults[agentId]?.questions?.[slot] || null
  }
  const getQuestion = (agentId) => getQuestionAt(agentId, currentIndex)

  // Can auto-launch send this slot's pick without the teacher? Agent 4 marks it (autoLaunchable);
  // older responses: only a 'recommended' pick.
  const autoPickFor = (slot) => {
    const r = evalFor(slot)
    const ok = r?.autoLaunchable ?? statusOf(r) === 'recommended'
    return ok && r?.recommendedAgentId && getQuestionAt(r.recommendedAgentId, slot) ? r.recommendedAgentId : null
  }
  const isAutoSlot = (slot) => autoMode && !manualSlots.has(slot) && !queue.includes(slot) && !!autoPickFor(slot)

  // The card shown as chosen: what was launched / queued / is about to launch, else the selection.
  const lockedChoice = isCurrentPending ? pending.agentId
    : (isCurrentLaunched || isCurrentQueued) ? slotChoice[currentIndex] : null
  const shownSelected = lockedChoice || selectedAgent

  // Auto-select the evaluator's recommendation
  const handleUseRecommendation = () => {
    if (hasPick && !isCurrentLaunched && !isCurrentQueued) {
      setSelectedAgent(currentRecommendation.recommendedAgentId)
    }
  }

  // Handle question edit
  const handleQuestionEdit = (agentId, updatedQuestion) => {
    const editKey = `${agentId}_${currentIndex}`
    setEditedQuestions(prev => ({ ...prev, [editKey]: updatedQuestion }))
  }

  // The teacher acting on a slot (select / edit / cancel) takes it out of auto-launch.
  const takeOverSlot = (slot = currentIndex) => {
    if (!autoMode) return
    setManualSlots(prev => new Set([...prev, slot]))
    setPending(p => (p && p.slot === slot && !queue.includes(slot) ? null : p))
  }

  // Handle select
  const handleSelect = (agentId) => {
    if (isCurrentLaunched || isCurrentQueued) return
    takeOverSlot()
    setSelectedAgent(agentId === selectedAgent ? null : agentId)
  }

  // Send a slot's question to the students now.
  const launchSlot = (slot, agentId) => {
    if (launchedIndices.has(slot)) return
    const question = getQuestionAt(agentId, slot)
    if (!question) return
    const agentInfo = agentResults[agentId]
    const timer = roomSettings.timeToAnswer || 30
    setLaunchedIndices(prev => new Set([...prev, slot]))
    setSlotChoice(prev => ({ ...prev, [slot]: agentId }))
    setQueue(prev => prev.filter(s => s !== slot))
    setLive({ slot, remaining: timer })
    onApprove({
      ...question,
      timeToAnswer: timer,
      points: roomSettings.points || 100,
      agent: agentId,
      efficiencyLevel: agentInfo?.efficiencyLevel
    }, { agentId, ...agentInfo })
  }

  // Something is live, counting down, or still due to launch automatically: a teacher's pick waits.
  const autoSlotsLeft = Array.from({ length: totalQuestions }, (_, i) => i)
    .filter(i => i !== currentIndex && !launchedIndices.has(i) && isAutoSlot(i))
  const launcherBusy = !!live || !!pending || autoSlotsLeft.length > 0

  // The teacher's Launch: straight away when nothing else is running (manual mode), otherwise
  // queued — after every automatic launch, in the order chosen, AUTO_LAUNCH_DELAY_S apart.
  const handleLaunch = () => {
    const agentId = selectedAgent
    if (!agentId || isCurrentLaunched || isCurrentQueued || !getQuestion(agentId)) return
    setSlotChoice(prev => ({ ...prev, [currentIndex]: agentId }))
    if (!autoMode && !launcherBusy) {
      launchSlot(currentIndex, agentId)
      return
    }
    takeOverSlot()
    setQueue(prev => [...prev, currentIndex])
  }

  const removeFromQueue = (slot) => {
    setQueue(prev => prev.filter(s => s !== slot))
    setPending(p => (p && p.slot === slot ? null : p))
  }

  // Cancel the launch that is counting down: an automatic one becomes the teacher's choice; a
  // queued one leaves the queue.
  const cancelPending = () => {
    if (!pending) return
    if (queue.includes(pending.slot)) removeFromQueue(pending.slot)
    else takeOverSlot(pending.slot)
  }

  // --- Launcher ---
  // The live question's answer time is over.
  useEffect(() => {
    if (live && live.remaining === 0) setLive(null)
  }, [live])

  // The countdown reached zero: launch that slot.
  useEffect(() => {
    if (pending && pending.remaining === 0) {
      setPending(null)
      launchSlot(pending.slot, pending.agentId)
    }
  }, [pending]) // eslint-disable-line react-hooks/exhaustive-deps

  // An automatic countdown stops while questions are regenerated or when auto-launch is switched off.
  useEffect(() => {
    if (pending && !queue.includes(pending.slot) && (isRegenerating || !autoMode)) setPending(null)
  }, [isRegenerating, autoMode]) // eslint-disable-line react-hooks/exhaustive-deps

  // When nothing is live or counting down, start the next launch: first every slot Agent 4 can
  // launch (in question order), then the teacher's queued picks (in the order chosen). Each gets
  // the AUTO_LAUNCH_DELAY_S countdown, so questions go out one after another with a short gap.
  useEffect(() => {
    if (live || pending || isRegenerating) return
    let next = null
    for (let i = 0; i < totalQuestions && !next; i++) {
      if (!launchedIndices.has(i) && isAutoSlot(i)) next = { slot: i, agentId: autoPickFor(i) }
    }
    if (!next) {
      const slot = queue.find(s => !launchedIndices.has(s) && slotChoice[s])
      if (slot !== undefined) next = { slot, agentId: slotChoice[slot] }
    }
    if (!next) return
    setPending({ ...next, remaining: AUTO_LAUNCH_DELAY_S })
    // Follow the launcher, unless the teacher is looking at a question that still needs them.
    if (launchedIndices.has(currentIndex)) setCurrentIndex(next.slot)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // Every question launched and the last answer time has ended: close the popup (same as
  // "All Done") so the teacher is back on the room screen without a click.
  useEffect(() => {
    if (allDone && !live && !pending) onClose?.()
  }, [allDone, live, pending]) // eslint-disable-line react-hooks/exhaustive-deps

  // What the launcher is doing, for the status bar.
  const slotLabel = (slot) => `Question ${slot + 1}`
  const queuePosition = queue.indexOf(currentIndex)

  // Why auto-launch is not sending the question being viewed (shown to the teacher).
  const autoPauseReason = !autoMode || isCurrentLaunched || isCurrentQueued || isCurrentPending || isAutoSlot(currentIndex) ? null
    : manualSlots.has(currentIndex) ? 'you took over this question'
      : isRegenerating ? 'questions are being regenerated'
        : !currentRecommendation ? 'Agent 4 has no recommendation for this question'
          : recStatus === 'needs_review' ? 'Agent 4 wants you to review its pick first'
            : recStatus === 'unavailable' ? 'Agent 4 could not evaluate this question'
              : recStatus === 'no_good_candidate' ? 'no candidate met the quality bar'
                : 'no recommended question is available'

  // Navigate to next question
  const handleNext = () => {
    if (currentIndex < totalQuestions - 1) {
      setCurrentIndex(prev => prev + 1)
    }
  }

  // Navigate to previous question
  const handlePrev = () => {
    if (currentIndex > 0) {
      setCurrentIndex(prev => prev - 1)
    }
  }

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0, 0, 0, 0.75)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 2000,
      padding: '20px'
    }}>
      <div
        style={{
          background: 'var(--bg-card, #1e1e2e)',
          borderRadius: '20px',
          padding: '28px',
          width: '100%',
          maxWidth: '1100px',
          maxHeight: '90vh',
          overflow: 'auto',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.5)',
          border: '1px solid var(--border-color, #333)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '20px'
        }}>
          <div>
            <h2 style={{
              margin: 0,
              fontSize: '20px',
              fontWeight: '700',
              color: 'var(--text-primary, #fff)'
            }}>
              🤖 AI Agent Question Comparison
            </h2>
            <p style={{
              margin: '4px 0 0',
              fontSize: '13px',
              color: 'var(--text-secondary, #999)'
            }}>
              Compare questions from different AI agents and select the best one to launch
            </p>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              onClick={onRegenerate}
              disabled={isRegenerating}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                border: '1px solid var(--border-color, #333)',
                background: 'var(--bg-secondary, #2a2a3e)',
                color: 'var(--text-primary, #fff)',
                fontSize: '13px',
                cursor: isRegenerating ? 'not-allowed' : 'pointer',
                opacity: isRegenerating ? 0.5 : 1
              }}
            >
              {isRegenerating ? '⏳ Regenerating...' : '🔄 Regenerate'}
            </button>
            <button
              onClick={onClose}
              style={{
                padding: '8px 16px',
                borderRadius: '8px',
                border: 'none',
                background: 'var(--bg-secondary, #2a2a3e)',
                color: 'var(--text-secondary, #999)',
                fontSize: '13px',
                cursor: 'pointer'
              }}
            >
              ✕ Close
            </button>
          </div>
        </div>

        {/* Auto-launch status (room setting: launch Agent 4's pick automatically) */}
        {launchMode === 'auto' && (
          <div
            data-testid="auto-launch-bar"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              marginBottom: '14px',
              padding: '10px 14px',
              borderRadius: '10px',
              background: autoMode ? '#f59e0b10' : 'var(--bg-secondary, #2a2a3e)',
              border: autoMode ? '1px solid #f59e0b40' : '1px solid var(--border-color, #333)',
              fontSize: '13px',
              color: 'var(--text-primary, #fff)'
            }}
          >
            <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
              {!autoMode && <div>Auto-launch is off for this session — select and launch questions yourself.</div>}
              {live && (
                <div>🟢 <strong>{slotLabel(live.slot)}</strong> is live — <strong>{live.remaining}s</strong> left</div>
              )}
              {pending && (
                <div>⭐ {live ? 'Then launching' : 'Launching'} <strong>{slotLabel(pending.slot)}</strong>
                  {' '}({agentResults[pending.agentId]?.label || 'Agent 4’s pick'}’s question{queue.includes(pending.slot) ? ', your choice' : ''}) in <strong>{pending.remaining}s</strong></div>
              )}
              {autoMode && autoPauseReason && (
                <div>⏸ Auto-launch is waiting — {autoPauseReason}. Select and launch a question yourself; it is sent after the recommended ones.</div>
              )}
              {autoMode && !isCurrentLaunched && !isCurrentPending && !isCurrentQueued && isAutoSlot(currentIndex) && (
                <div>⏭ {slotLabel(currentIndex)} launches automatically in its turn.</div>
              )}
              {autoMode && !live && !pending && !autoPauseReason && autoSlotsLeft.length === 0 && queue.length === 0 && launchedIndices.size > 0 && (
                <div>✓ All recommended questions launched.</div>
              )}
            </div>
            <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
              {pending && (
                <button
                  onClick={cancelPending}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: '1px solid #f59e0b',
                    background: 'transparent',
                    color: '#f59e0b',
                    fontSize: '12px',
                    fontWeight: '600',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
              )}
              <button
                onClick={() => setAutoMode(prev => !prev)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'var(--bg-primary, #1a1a2e)',
                  color: 'var(--text-secondary, #999)',
                  fontSize: '12px',
                  cursor: 'pointer'
                }}
              >
                {autoMode ? 'Switch to manual' : 'Turn auto-launch back on'}
              </button>
            </div>
          </div>
        )}

        {/* Question Navigation Bar (only when multiple questions) */}
        {totalQuestions > 1 && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            marginBottom: '18px',
            padding: '10px 16px',
            borderRadius: '10px',
            background: 'var(--bg-secondary, #2a2a3e)'
          }}>
            <button
              onClick={handlePrev}
              disabled={currentIndex === 0}
              style={{
                padding: '6px 14px',
                borderRadius: '6px',
                border: 'none',
                background: currentIndex === 0 ? 'transparent' : 'var(--bg-primary, #1a1a2e)',
                color: currentIndex === 0 ? 'var(--text-secondary, #666)' : 'var(--text-primary, #fff)',
                fontSize: '13px',
                fontWeight: '600',
                cursor: currentIndex === 0 ? 'not-allowed' : 'pointer'
              }}
            >
              ← Prev
            </button>

            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              {Array.from({ length: totalQuestions }, (_, i) => (
                <button
                  key={i}
                  onClick={() => setCurrentIndex(i)}
                  title={live?.slot === i ? 'Live now' : pending?.slot === i ? 'Launching soon' : queue.includes(i) ? 'Queued' : undefined}
                  style={{
                    boxShadow: live?.slot === i ? '0 0 0 3px #10b98155' : (pending?.slot === i || queue.includes(i)) ? '0 0 0 3px #f59e0b55' : 'none',
                    width: '32px',
                    height: '32px',
                    borderRadius: '50%',
                    border: i === currentIndex ? '2px solid #3b82f6' : '2px solid transparent',
                    background: launchedIndices.has(i)
                      ? '#10b981'
                      : i === currentIndex
                        ? '#3b82f620'
                        : 'var(--bg-primary, #1a1a2e)',
                    color: launchedIndices.has(i) ? 'white' : 'var(--text-primary, #fff)',
                    fontSize: '13px',
                    fontWeight: '700',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'all 0.2s ease'
                  }}
                >
                  {launchedIndices.has(i) ? '✓' : i + 1}
                </button>
              ))}
            </div>

            <button
              onClick={handleNext}
              disabled={isLastQuestion}
              style={{
                padding: '6px 14px',
                borderRadius: '6px',
                border: 'none',
                background: isLastQuestion ? 'transparent' : 'var(--bg-primary, #1a1a2e)',
                color: isLastQuestion ? 'var(--text-secondary, #666)' : 'var(--text-primary, #fff)',
                fontSize: '13px',
                fontWeight: '600',
                cursor: isLastQuestion ? 'not-allowed' : 'pointer'
              }}
            >
              Next →
            </button>

            <span style={{ fontSize: '12px', color: 'var(--text-secondary, #999)', marginLeft: '8px' }}>
              Question {currentIndex + 1} of {totalQuestions}
              {launchedIndices.size > 0 && ` • ${launchedIndices.size} launched`}
              {launchMode !== 'auto' && live && ` • ${slotLabel(live.slot)} live (${live.remaining}s)`}
              {queue.length > 0 && ` • ${queue.length} queued`}
            </span>
          </div>
        )}

        {/* Long-input notice: the agents only saw the most recent part of the text */}
        {transcriptInfo?.truncated && (
          <div style={{
            marginBottom: '12px',
            padding: '8px 14px',
            borderRadius: '10px',
            background: 'var(--bg-secondary, #2a2a3e)',
            fontSize: '12px',
            color: 'var(--text-secondary, #999)'
          }}>
            ℹ️ The text was long ({transcriptInfo.wordCount.toLocaleString()} words), so questions were generated from the most recent {transcriptInfo.usedWords.toLocaleString()} words.
          </div>
        )}

        {/* An AI did not do its share of the work, and why */}
        {providerNotes.length > 0 && (
          <div style={{
            marginBottom: '12px',
            padding: '8px 14px',
            borderRadius: '10px',
            background: 'var(--bg-secondary, #2a2a3e)',
            fontSize: '12px',
            color: 'var(--text-secondary, #999)',
            overflowWrap: 'anywhere'
          }}>
            {providerNotes.map((n, i) => (
              <div key={i}>ℹ️ {n.name} ({n.job}): {n.reason}</div>
            ))}
          </div>
        )}

        {/* Evaluator: no usable recommendation for this question */}
        {currentRecommendation && !hasPick && (
          <div style={{
            marginBottom: '18px',
            padding: '14px 18px',
            borderRadius: '12px',
            background: recStatus === 'unavailable' ? 'var(--bg-secondary, #2a2a3e)' : '#ef444410',
            border: recStatus === 'unavailable' ? '1.5px solid var(--border-color, #333)' : '1.5px solid #ef444440',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px'
          }}>
            <div style={{ fontSize: '22px', flexShrink: 0, marginTop: '1px' }}>
              {recStatus === 'unavailable' ? 'ℹ️' : '⚠️'}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{
                fontSize: '12px',
                fontWeight: '700',
                color: recStatus === 'unavailable' ? 'var(--text-secondary, #999)' : '#ef4444',
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                marginBottom: '5px'
              }}>
                {recStatus === 'unavailable' ? 'AI Evaluator Unavailable' : 'No Strong Candidate'}
              </div>
              <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary, #bbb)', lineHeight: '1.5' }}>
                {currentRecommendation.reasoning}
              </p>
              <SourceBadge label="Evaluated by" source={currentRecommendation.evaluatedBy} />
            </div>
          </div>
        )}

        {/* Evaluator Recommendation Banner */}
        {currentRecommendation && hasPick && (
          <div style={{
            marginBottom: '18px',
            padding: '14px 18px',
            borderRadius: '12px',
            background: 'linear-gradient(135deg, #f59e0b12, #f59e0b06)',
            border: `1.5px solid #f59e0b50`,
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px'
          }}>
            {/* Star icon */}
            <div style={{
              fontSize: '22px',
              flexShrink: 0,
              marginTop: '1px'
            }}>⭐</div>

            {/* Recommendation text */}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                marginBottom: '5px',
                flexWrap: 'wrap'
              }}>
                <span style={{
                  fontSize: '12px',
                  fontWeight: '700',
                  color: '#f59e0b',
                  textTransform: 'uppercase',
                  letterSpacing: '0.05em'
                }}>{recStatus === 'needs_review' ? 'Best Available — Review Before Launching' : 'AI Evaluator Recommends'}</span>
                <span style={{
                  padding: '2px 10px',
                  borderRadius: '20px',
                  background: `${currentRecommendation.agentColor}22`,
                  border: `1px solid ${currentRecommendation.agentColor}60`,
                  color: currentRecommendation.agentColor,
                  fontSize: '12px',
                  fontWeight: '700'
                }}>
                  {currentRecommendation.agentIcon} {currentRecommendation.agentLabel}
                </span>
                {typeof currentRecommendation.score === 'number' && (
                  <span style={{ fontSize: '12px', color: 'var(--text-secondary, #999)' }}>
                    Score {currentRecommendation.score}/100
                  </span>
                )}
              </div>
              <p style={{
                margin: 0,
                fontSize: '13px',
                color: 'var(--text-secondary, #bbb)',
                lineHeight: '1.5'
              }}>
                {currentRecommendation.reasoning}
              </p>
              <SourceBadge label="Evaluated by" source={currentRecommendation.evaluatedBy} />
            </div>

            {/* Use Recommendation button */}
            {!isCurrentLaunched && !isCurrentQueued && !isCurrentPending && (
              <button
                onClick={handleUseRecommendation}
                style={{
                  padding: '8px 14px',
                  borderRadius: '8px',
                  border: 'none',
                  background: selectedAgent === currentRecommendation.recommendedAgentId
                    ? '#f59e0b'
                    : '#f59e0b20',
                  color: selectedAgent === currentRecommendation.recommendedAgentId
                    ? 'white'
                    : '#f59e0b',
                  fontSize: '12px',
                  fontWeight: '700',
                  cursor: 'pointer',
                  flexShrink: 0,
                  transition: 'all 0.2s ease',
                  whiteSpace: 'nowrap'
                }}
              >
                {selectedAgent === currentRecommendation.recommendedAgentId ? '✓ Selected' : 'Use This'}
              </button>
            )}
          </div>
        )}

        {/* Agent Cards */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: sortedAgents.length <= 2 ? `repeat(${sortedAgents.length}, 1fr)` : 'repeat(3, 1fr)',
          gap: '16px',
          marginBottom: '20px'
        }}>
          {sortedAgents.map(([agentId, result]) => {
            const question = getQuestion(agentId)
            const isSelected = shownSelected === agentId
            const isEditing = editingAgent === agentId
            const isRecommended = hasPick && currentRecommendation.recommendedAgentId === agentId
            const candidateEval = getCandidateEval(agentId)
            const verdictStyle = candidateEval ? VERDICT_STYLE[candidateEval.verdict] : null
            const hasError = !!result.error && result.questions.length === 0
            const hasNoQuestionAtIndex = !question && !hasError

            return (
              <div
                key={agentId}
                style={{
                  borderRadius: '14px',
                  border: isSelected
                    ? `2px solid ${result.color || '#3b82f6'}`
                    : isRecommended
                      ? `2px solid #f59e0b80`
                      : '2px solid var(--border-color, #333)',
                  background: isSelected
                    ? `${result.color || '#3b82f6'}08`
                    : isRecommended
                      ? '#f59e0b06'
                      : 'var(--bg-secondary, #2a2a3e)',
                  padding: '18px',
                  transition: 'all 0.2s ease',
                  position: 'relative',
                  opacity: ((isCurrentLaunched || isCurrentQueued) && !isSelected) ? 0.4 : 1
                }}
              >
                {/* Star badge on recommended card */}
                {isRecommended && (
                  <div style={{
                    position: 'absolute',
                    top: '-10px',
                    right: '12px',
                    background: '#f59e0b',
                    color: 'white',
                    fontSize: '10px',
                    fontWeight: '700',
                    padding: '2px 8px',
                    borderRadius: '20px',
                    letterSpacing: '0.04em',
                    boxShadow: '0 2px 6px #f59e0b40'
                  }}>⭐ RECOMMENDED</div>
                )}

                {/* Agent Header */}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: '14px'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{ fontSize: '20px' }}>{result.icon || '🤖'}</span>
                    <div>
                      <div style={{
                        fontSize: '14px',
                        fontWeight: '700',
                        color: result.color || 'var(--text-primary, #fff)'
                      }}>
                        {result.label || agentId}
                      </div>
                      <div style={{
                        fontSize: '11px',
                        color: 'var(--text-secondary, #999)'
                      }}>
                        {result.elapsed ? `${result.elapsed}s` : ''} {result.questions.length > 0 ? `• ${result.questions.filter(Boolean).length} Q` : ''}
                      </div>
                      <SourceBadge label="By" source={question?.generatedBy} />
                    </div>
                  </div>
                  {/* Evaluator verdict for this candidate */}
                  {verdictStyle && question && !hasError && (
                    <span
                      title={candidateEval.note || ''}
                      style={{
                        padding: '2px 8px',
                        borderRadius: '20px',
                        fontSize: '11px',
                        fontWeight: '700',
                        whiteSpace: 'nowrap',
                        color: verdictStyle.color,
                        background: `${verdictStyle.color}18`,
                        border: `1px solid ${verdictStyle.color}50`
                      }}
                    >
                      {verdictStyle.label}{typeof candidateEval.score === 'number' ? ` · ${candidateEval.score}` : ''}
                    </span>
                  )}
                </div>

                {/* Evaluator flags (why a candidate needs review / was not recommended) */}
                {candidateEval?.flags?.length > 0 && question && !hasError && (
                  <div style={{
                    marginBottom: '10px',
                    fontSize: '11px',
                    color: 'var(--text-secondary, #999)',
                    lineHeight: '1.4'
                  }}>
                    ⚠️ {candidateEval.flags.map(f => FLAG_LABELS[f] || f).join(' · ')}
                  </div>
                )}

                {/* Error State */}
                {hasError && (
                  <div style={{
                    padding: '16px',
                    borderRadius: '10px',
                    background: '#ef444415',
                    border: '1px solid #ef444440',
                    color: '#ef4444',
                    fontSize: '13px',
                    textAlign: 'center'
                  }}>
                    ❌ {result.error}
                  </div>
                )}

                {/* No question at this index (agent generated fewer questions) */}
                {hasNoQuestionAtIndex && !hasError && (
                  <div style={{
                    padding: '16px',
                    borderRadius: '10px',
                    background: 'var(--bg-primary, #1a1a2e)',
                    color: 'var(--text-secondary, #999)',
                    fontSize: '13px',
                    textAlign: 'center',
                    fontStyle: 'italic'
                  }}>
                    {result.withheld?.[currentIndex]
                      ? `This question did not pass the AI check, so it was left out: ${result.withheld[currentIndex]}`
                      : 'No question generated at this index'}
                  </div>
                )}

                {/* Question Display */}
                {question && !hasError && (
                  <div>
                    {/* Question Type Badge */}
                    <div style={{
                      display: 'inline-block',
                      padding: '2px 8px',
                      borderRadius: '4px',
                      fontSize: '11px',
                      fontWeight: '600',
                      background: 'var(--bg-primary, #1a1a2e)',
                      color: 'var(--text-secondary, #999)',
                      marginBottom: '10px'
                    }}>
                      {question.type || 'MCQ'}
                    </div>

                    {isEditing ? (
                      <QuestionEditor
                        question={question}
                        onChange={(updated) => handleQuestionEdit(agentId, updated)}
                      />
                    ) : (
                      <>
                        {/* Question Text */}
                        <div style={{
                          fontSize: '14px',
                          lineHeight: '1.5',
                          color: 'var(--text-primary, #fff)',
                          marginBottom: '12px',
                          fontWeight: '500'
                        }}>
                          {question.question}
                        </div>

                        {/* Options */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '12px' }}>
                          {(question.options || []).map((opt, idx) => (
                            <div
                              key={idx}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '8px',
                                padding: '6px 10px',
                                borderRadius: '6px',
                                background: opt.isCorrect ? '#10b98115' : 'var(--bg-primary, #1a1a2e)',
                                border: opt.isCorrect ? '1px solid #10b98140' : '1px solid transparent',
                                fontSize: '13px',
                                color: 'var(--text-primary, #fff)'
                              }}
                            >
                              <span style={{
                                width: '20px',
                                height: '20px',
                                borderRadius: question.type === 'MSQ' ? '4px' : '50%',
                                border: opt.isCorrect ? '2px solid #10b981' : '2px solid var(--border-color, #444)',
                                background: opt.isCorrect ? '#10b981' : 'transparent',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                fontSize: '10px',
                                color: 'white',
                                flexShrink: 0
                              }}>
                                {opt.isCorrect && '✓'}
                              </span>
                              {opt.text}
                            </div>
                          ))}
                        </div>

                        {/* Explanation */}
                        {question.explanation && (
                          <div style={{
                            padding: '8px 10px',
                            borderRadius: '8px',
                            background: 'var(--bg-primary, #1a1a2e)',
                            fontSize: '12px',
                            color: 'var(--text-secondary, #999)',
                            lineHeight: '1.4',
                            borderLeft: `3px solid ${result.color || '#3b82f6'}`
                          }}>
                            💡 {question.explanation}
                          </div>
                        )}
                      </>
                    )}

                    {/* Action Buttons */}
                    <div style={{
                      display: 'flex',
                      gap: '8px',
                      marginTop: '14px'
                    }}>
                      {!isCurrentLaunched && !isCurrentQueued && (
                        <>
                          <button
                            onClick={() => { takeOverSlot(); setEditingAgent(isEditing ? null : agentId) }}
                            style={{
                              flex: 1,
                              padding: '8px',
                              borderRadius: '8px',
                              border: '1px solid var(--border-color, #333)',
                              background: 'transparent',
                              color: 'var(--text-secondary, #999)',
                              fontSize: '12px',
                              cursor: 'pointer'
                            }}
                          >
                            {isEditing ? '✓ Done' : '✏️ Edit'}
                          </button>
                          <button
                            onClick={() => handleSelect(agentId)}
                            style={{
                              flex: 2,
                              padding: '8px',
                              borderRadius: '8px',
                              border: 'none',
                              background: isSelected ? result.color || '#3b82f6' : 'var(--bg-primary, #1a1a2e)',
                              color: isSelected ? 'white' : 'var(--text-primary, #fff)',
                              fontSize: '13px',
                              fontWeight: '600',
                              cursor: 'pointer',
                              transition: 'all 0.2s ease'
                            }}
                          >
                            {isSelected ? '✓ Selected' : 'Select'}
                          </button>
                        </>
                      )}
                      {isCurrentLaunched && isSelected && (
                        <div style={{
                          width: '100%',
                          padding: '8px',
                          borderRadius: '8px',
                          background: '#10b981',
                          color: 'white',
                          fontSize: '13px',
                          fontWeight: '600',
                          textAlign: 'center'
                        }}>
                          ✓ Launched {live?.slot === currentIndex && live.remaining > 0 ? `(${live.remaining}s)` : ''}
                        </div>
                      )}
                      {isCurrentQueued && isSelected && (
                        <div style={{
                          width: '100%',
                          padding: '8px',
                          borderRadius: '8px',
                          background: '#f59e0b',
                          color: 'white',
                          fontSize: '13px',
                          fontWeight: '600',
                          textAlign: 'center'
                        }}>
                          ⏳ Queued {isCurrentPending ? `— launching in ${pending.remaining}s` : `#${queuePosition + 1}`}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Queued: the teacher's pick waits for the live question and every automatic launch */}
        {isCurrentQueued && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            padding: '14px 20px',
            borderRadius: '12px',
            background: '#f59e0b12',
            border: '1px solid #f59e0b50',
            fontSize: '14px',
            color: 'var(--text-primary, #fff)'
          }}>
            <div>
              ⏳ <strong>{agentResults[slotChoice[currentIndex]]?.label}</strong>’s question is queued
              {isCurrentPending ? ` — launching in ${pending.remaining}s.` : ` (#${queuePosition + 1}). It launches after the current question and every recommended question, ${AUTO_LAUNCH_DELAY_S}s apart.`}
            </div>
            <button
              onClick={() => removeFromQueue(currentIndex)}
              style={{
                padding: '8px 14px',
                borderRadius: '8px',
                border: '1px solid #f59e0b',
                background: 'transparent',
                color: '#f59e0b',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer',
                flexShrink: 0
              }}
            >
              Remove from queue
            </button>
          </div>
        )}

        {/* Launch Bar — visible when a question is selected but not yet launched */}
        {selectedAgent && !isCurrentLaunched && !isCurrentQueued && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '16px 20px',
            borderRadius: '12px',
            background: `${agentResults[selectedAgent]?.color || '#3b82f6'}15`,
            border: `1px solid ${agentResults[selectedAgent]?.color || '#3b82f6'}40`
          }}>
            <div style={{ fontSize: '14px', color: 'var(--text-primary, #fff)' }}>
              <strong>{agentResults[selectedAgent]?.icon} {agentResults[selectedAgent]?.label}</strong>
              {' '}question selected
            </div>
            <button
              onClick={handleLaunch}
              style={{
                padding: '10px 24px',
                borderRadius: '10px',
                border: 'none',
                background: agentResults[selectedAgent]?.color || '#3b82f6',
                color: 'white',
                fontSize: '14px',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                boxShadow: `0 4px 12px ${agentResults[selectedAgent]?.color || '#3b82f6'}40`
              }}
            >
              {launcherBusy ? '⏳ Queue — launch after the others'
                : autoMode ? `🚀 Launch to Students (in ${AUTO_LAUNCH_DELAY_S}s)` : '🚀 Launch to Students'}
            </button>
          </div>
        )}

        {/* Post-launch: Next Question button or Finish */}
        {isCurrentLaunched && (
          <div style={{
            display: 'flex',
            justifyContent: 'center',
            gap: '12px',
            marginTop: '8px'
          }}>
            {!isLastQuestion ? (
              <button
                onClick={handleNext}
                style={{
                  padding: '10px 24px',
                  borderRadius: '10px',
                  border: 'none',
                  background: '#3b82f6',
                  color: 'white',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
              >
                Next Question →
              </button>
            ) : (
              <button
                onClick={onClose}
                style={{
                  padding: '10px 24px',
                  borderRadius: '10px',
                  border: 'none',
                  background: '#10b981',
                  color: 'white',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                ✅ All Done ({launchedIndices.size}/{totalQuestions} launched)
              </button>
            )}
          </div>
        )}

        {/* All agents failed — show clear error state */}
        {sortedAgents.length > 0 && sortedAgents.every(([, r]) => r.error && r.questions.length === 0) && (
          <div style={{
            textAlign: 'center',
            padding: '20px',
            borderRadius: '12px',
            background: '#ef444410',
            border: '1px solid #ef444430',
            marginBottom: '12px'
          }}>
            <div style={{ fontSize: '16px', marginBottom: '8px' }}>❌ All agents failed to generate questions</div>
            <div style={{ fontSize: '13px', color: 'var(--text-secondary, #999)', marginBottom: '12px' }}>
              This can happen due to API rate limits, network issues, or very short transcripts.
            </div>
            <button
              onClick={onRegenerate}
              disabled={isRegenerating}
              style={{
                padding: '10px 20px',
                borderRadius: '8px',
                border: 'none',
                background: '#3b82f6',
                color: 'white',
                fontSize: '14px',
                fontWeight: '600',
                cursor: isRegenerating ? 'not-allowed' : 'pointer',
                opacity: isRegenerating ? 0.5 : 1
              }}
            >
              {isRegenerating ? '⏳ Retrying...' : '🔄 Try Again'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

export default MultiAgentQuestionPopup
