import React, { useState, useEffect, useMemo, useRef } from 'react'
import QuestionEditor from './QuestionEditor'
import { FileText, Check, Pencil, X } from 'lucide-react'
import { Ico } from './icons'
import useLiveQuestionTimer from '../hooks/useLiveQuestionTimer'
import LiveTimerChip from './LiveTimerChip'
import QuestionNavPills from './QuestionNavPills'
import { newReviewBatchId } from '../lib/reviewBatchId'
import { answerKeyProblem } from '../lib/answerKey'

// batchId / remoteStatus: co-hosts share one review batch (the generating host's id) and see each other's decisions.
function QuestionApprovalPopup({ questions, onApprove, onReject, onSkip, onClose, onComplete, batchId: sharedBatchId = null, remoteStatus = null }) {
  const [currentIndex, setCurrentIndex] = useState(0)
  const [pendingQuestions, setPendingQuestions] = useState(questions || [])
  const [status, setStatus] = useState({}) // index -> 'launched' | 'rejected'
  const [isEditing, setIsEditing] = useState(false)
  // index -> true once Approve & Launch was refused for a missing / invalid answer key (message shown until fixed)
  const [keyTried, setKeyTried] = useState({})
  const defaultTimeToAnswer = 30

  useEffect(() => {
    setPendingQuestions(questions || [])
    setCurrentIndex(0)
    setStatus({})
    setRemoteBy({})
    setKeyTried({})
  }, [questions])

  // Review log: `questions` keeps each question exactly as generated (edits only touch
  // pendingQuestions), so every decision can be reported with its original.
  const batchId = useMemo(() => sharedBatchId || newReviewBatchId(), [questions, sharedBatchId])
  const skipsReportedRef = useRef(null)
  const reviewMeta = (i) => ({ generated: (questions || [])[i], batchId, position: i })
  // Questions still undecided when the pop-up closes are reported once as skipped. A caller that has
  // just decided a question passes the updated status, since `status` only catches up on re-render.
  const reportSkipped = (st = status) => {
    if (skipsReportedRef.current === batchId) return
    skipsReportedRef.current = batchId
    const skipped = pendingQuestions.map((_, i) => i).filter((i) => !st[i]).map(reviewMeta)
    if (skipped.length && onSkip) onSkip(skipped)
  }
  const handleClose = () => {
    reportSkipped()
    onClose()
  }

  // Escape: while editing it only leaves edit mode (the edit is kept); otherwise it closes, like the X.
  const escapeRef = useRef(null)
  escapeRef.current = () => { if (isEditing) setIsEditing(false); else handleClose() }
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') escapeRef.current?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Leave edit mode whenever we move to a different question.
  useEffect(() => { setIsEditing(false) }, [currentIndex])

  // Persist an edited question back into local state so Approve & Launch sends the edited version.
  const updateCurrent = (updated) =>
    setPendingQuestions(prev => prev.map((q, i) => (i === currentIndex ? updated : q)))

  // All questions reviewed - call onComplete instead of just onClose
  const finish = (st = status) => {
    reportSkipped(st)
    if (onComplete) onComplete()
    else onClose()
  }

  // The next question still waiting for a decision after `from` (wrapping round), or -1 if none.
  const nextUnhandled = (from, st) => {
    for (let step = 1; step <= pendingQuestions.length; step++) {
      const i = (from + step) % pendingQuestions.length
      if (!st[i]) return i
    }
    return -1
  }

  // When the live question's time runs out: close if nothing is left to review; otherwise move on
  // only if the teacher is looking at that question, so a question they are reading is not snatched away.
  const timer = useLiveQuestionTimer((index) => {
    const next = nextUnhandled(index, status)
    if (next === -1) setTimeout(finish, 300)
    else if (currentIndex === index) setTimeout(() => setCurrentIndex(next), 300)
  })

  // Co-hosts: another host launched or rejected a question of this shared batch (remoteStatus:
  // index -> { status: 'launched' | 'rejected', by }). Shown with their name; a launch runs the live timer here too.
  const [remoteBy, setRemoteBy] = useState({})
  useEffect(() => {
    if (!remoteStatus) return
    const fresh = Object.entries(remoteStatus).filter(([i]) => !status[i])
    if (!fresh.length) return
    const st = { ...status }
    const by = { ...remoteBy }
    for (const [i, d] of fresh) {
      st[i] = d.status
      by[i] = d.by
      if (d.status === 'launched') timer.start(Number(i), pendingQuestions[i]?.timeToAnswer || defaultTimeToAnswer)
    }
    setStatus(st)
    setRemoteBy(by)
    if (st[currentIndex]) {
      const next = nextUnhandled(currentIndex, st)
      if (next !== -1) setCurrentIndex(next)
      else if (!timer.isActive && !fresh.some(([, d]) => d.status === 'launched')) finish(st)
    }
  }, [remoteStatus]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleApprove = () => {
    if (status[currentIndex]) return // already launched or rejected - never launch twice
    const current = pendingQuestions[currentIndex]
    // No valid answer key -> do not launch; the question stays in review with a message until fixed
    if (answerKeyProblem(current)) { setKeyTried(prev => ({ ...prev, [currentIndex]: true })); return }
    onApprove(current, reviewMeta(currentIndex))
    setStatus(prev => ({ ...prev, [currentIndex]: 'launched' }))
    // Start (or replace) the timer when the question is launched
    timer.start(currentIndex, current?.timeToAnswer || defaultTimeToAnswer)
  }

  const handleReject = () => {
    if (status[currentIndex]) return
    onReject(pendingQuestions[currentIndex], reviewMeta(currentIndex))
    const st = { ...status, [currentIndex]: 'rejected' }
    setStatus(st)
    const next = nextUnhandled(currentIndex, st)
    if (next !== -1) setCurrentIndex(next)
    else if (!timer.isActive) finish(st) // a live question's timer still running closes the pop-up when it ends
  }

  const moveToNext = () => {
    const next = nextUnhandled(currentIndex, status)
    if (next !== -1) setCurrentIndex(next)
  }

  if (pendingQuestions.length === 0) {
    return null
  }

  const currentQuestion = pendingQuestions[currentIndex]
  const currentStatus = status[currentIndex]
  const hasNext = nextUnhandled(currentIndex, status) !== -1

  const getTypeLabel = (type) => {
    switch (type) {
      case 'MCQ': return 'MCQ'
      case 'TF': return 'True / False'
      case 'MSQ': return 'Multiple Select'
      default: return type
    }
  }

  const getTypeColor = (type) => {
    switch (type) {
      case 'MCQ': return 'var(--accent)'
      case 'TF': return '#10b981'
      case 'MSQ': return '#8b5cf6'
      default: return '#6b7280'
    }
  }

  return (
    <div style={{
      position: 'fixed',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      background: 'rgba(0, 0, 0, 0.7)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 2000
    }}>
      <div style={{
        background: 'var(--bg-card)',
        borderRadius: '20px',
        width: '680px',
        maxWidth: '92vw',
        maxHeight: '85vh',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        boxShadow: '0 25px 80px rgba(0,0,0,0.4)',
        border: '1px solid var(--border-color)'
      }}>
        {/* Header (fixed; only the question scrolls) */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexShrink: 0,
          padding: '24px 24px 16px',
          borderBottom: '1px solid var(--border-color)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '20px', fontWeight: '600', color: 'var(--text-primary)' }}>
                <Ico as={FileText} style={{ color: 'var(--accent)' }} /> Question Approval
              </h2>
              <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                Question {currentIndex + 1} of {pendingQuestions.length}
                {currentStatus === 'launched' && <span style={{ color: '#10b981', fontWeight: '600' }}> · Launched{remoteBy[currentIndex] ? ` by ${remoteBy[currentIndex]}` : ''}</span>}
                {currentStatus === 'rejected' && <span style={{ color: '#ef4444', fontWeight: '600' }}> · Rejected{remoteBy[currentIndex] ? ` by ${remoteBy[currentIndex]}` : ''}</span>}
              </p>
            </div>
            <LiveTimerChip liveIndex={timer.liveIndex} timeLeft={timer.timeLeft} isActive={timer.isActive} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {!currentStatus && (
              <button
                onClick={() => setIsEditing(e => !e)}
                style={{
                  padding: '6px 12px',
                  borderRadius: '20px',
                  border: `1px solid ${isEditing ? '#10b981' : 'var(--border-color)'}`,
                  background: isEditing ? 'rgba(16, 185, 129, 0.12)' : 'transparent',
                  color: isEditing ? '#10b981' : 'var(--text-secondary)',
                  fontSize: '13px',
                  fontWeight: '600',
                  cursor: 'pointer'
                }}
              >
                {isEditing ? <><Ico as={Check} /> Done</> : <><Ico as={Pencil} /> Edit</>}
              </button>
            )}
            <button
              onClick={handleClose}
              style={{
                background: 'transparent',
                border: 'none',
                fontSize: '20px',
                cursor: 'pointer',
                color: 'var(--text-secondary)'
              }}
              aria-label="Close"
            >
              <Ico as={X} />
            </button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '20px 24px 4px' }}>
        {/* Question Navigation Pills */}
        <QuestionNavPills
          questions={pendingQuestions}
          currentIndex={currentIndex}
          status={status}
          onSelect={setCurrentIndex}
        />

        {/* Current Question Card — editable when the teacher taps Edit, read-only otherwise */}
        {isEditing ? (
          <QuestionEditor question={currentQuestion} onChange={updateCurrent} />
        ) : (
        <div style={{
          background: 'var(--bg-primary)',
          borderRadius: '16px',
          padding: '24px',
          marginBottom: '20px',
          border: '1px solid var(--border-color)'
        }}>
          {/* Question Type Badge */}
          <div style={{
            display: 'inline-block',
            padding: '4px 12px',
            borderRadius: '20px',
            background: `color-mix(in srgb, ${getTypeColor(currentQuestion.type)} 13%, transparent)`,
            color: getTypeColor(currentQuestion.type),
            fontSize: '12px',
            fontWeight: '600',
            marginBottom: '12px'
          }}>
            {getTypeLabel(currentQuestion.type)}
          </div>

          {/* Question Text */}
          <h3 style={{ 
            margin: '0 0 20px', 
            fontSize: '18px', 
            fontWeight: '500', 
            color: 'var(--text-primary)',
            lineHeight: '1.5'
          }}>
            {currentQuestion.question}
          </h3>

          {/* Options */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {currentQuestion.options?.map((option, optIndex) => (
              <div
                key={optIndex}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '12px',
                  padding: '12px 16px',
                  borderRadius: '10px',
                  background: option.isCorrect ? '#d1fae5' : 'var(--bg-card)',
                  border: option.isCorrect ? '2px solid #10b981' : '1px solid var(--border-color)',
                  color: 'var(--text-primary)'
                }}
              >
                <span style={{
                  width: '28px',
                  height: '28px',
                  borderRadius: '50%',
                  background: option.isCorrect ? '#10b981' : 'var(--nav-hover)',
                  color: 'white',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '12px',
                  fontWeight: '600'
                }}>
                  {String.fromCharCode(65 + optIndex)}
                </span>
                <span style={{ flex: 1, fontSize: '14px' }}>{option.text}</span>
                {option.isCorrect && (
                  <span style={{ 
                    padding: '2px 8px', 
                    borderRadius: '4px', 
                    background: '#10b981', 
                    color: 'white', 
                    fontSize: '10px', 
                    fontWeight: '600'
                  }}>
                    CORRECT
                  </span>
                )}
              </div>
            ))}
          </div>

          {/* Explanation */}
          {currentQuestion.explanation && (
            <div style={{
              marginTop: '16px',
              padding: '12px',
              borderRadius: '8px',
              background: '#fef3c7',
              border: '1px solid #fcd34d',
              fontSize: '13px',
              color: '#92400e'
            }}>
              <strong>Explanation:</strong> {currentQuestion.explanation}
            </div>
          )}
        </div>
        )}

        </div>

        {/* Action Buttons + progress (fixed at the bottom so they never scroll out of view) */}
        <div style={{ flexShrink: 0, padding: '14px 24px 20px', borderTop: '1px solid var(--border-color)' }}>
        {keyTried[currentIndex] && answerKeyProblem(currentQuestion) && (
          <div role="alert" data-testid="answer-key-problem" style={{ marginBottom: '10px', padding: '8px 12px', borderRadius: '8px', background: 'rgba(239,68,68,0.1)', border: '1px solid #fca5a5', color: '#b91c1c', fontSize: '13px' }}>
            {answerKeyProblem(currentQuestion)}
          </div>
        )}
        <div style={{ display: 'flex', gap: '12px' }}>
          {currentStatus ? (
            hasNext ? (
              <button
                onClick={moveToNext}
                style={{
                  flex: 1,
                  padding: '14px',
                  borderRadius: '12px',
                  border: 'none',
                  background: 'var(--accent-gradient)',
                  color: 'white',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                Next Question →
              </button>
            ) : (
              <button
                onClick={handleClose}
                style={{
                  flex: 1,
                  padding: '14px',
                  borderRadius: '12px',
                  border: '2px solid #6b7280',
                  background: 'transparent',
                  color: '#6b7280',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <Ico as={X} /> Close
              </button>
            )
          ) : (
            <>
              <button
                onClick={handleReject}
                style={{
                  flex: 1,
                  padding: '14px',
                  borderRadius: '12px',
                  border: '2px solid #ef4444',
                  background: 'transparent',
                  color: '#ef4444',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <Ico as={X} /> Reject
              </button>
              <button
                onClick={handleApprove}
                style={{
                  flex: 1,
                  padding: '14px',
                  borderRadius: '12px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #10b981, #059669)',
                  color: 'white',
                  fontSize: '14px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px'
                }}
              >
                <Ico as={Check} /> Approve & Launch
              </button>
            </>
          )}
        </div>

        {/* Progress Bar */}
        <div style={{
          marginTop: '16px',
          height: '4px',
          background: 'var(--border-color)',
          borderRadius: '2px',
          overflow: 'hidden'
        }}>
          <div style={{
            height: '100%',
            width: `${((currentIndex + 1) / pendingQuestions.length) * 100}%`,
            background: 'linear-gradient(90deg, var(--accent), #10b981)',
            transition: 'width 0.3s ease'
          }} />
        </div>
        </div>
      </div>
    </div>
  )
}

export default QuestionApprovalPopup