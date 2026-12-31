import React, { useState, useEffect, useRef } from 'react'
import QuestionEditor from './QuestionEditor'
import { Library, Check, Pencil, X, RefreshCw, ChevronDown, ChevronRight, Timer } from 'lucide-react'
import { Ico } from './icons'
import RingClassButton from './RingClassButton'
import useLiveQuestionTimer from '../hooks/useLiveQuestionTimer'
import { answerKeyProblem } from '../lib/answerKey'

// Question Bank popup (Session Mode "Question Bank"). Lists EVERY question of the room, grouped by segment,
// latest segment first. Waiting questions can be edited, launched (one at a time: students hold one live
// question, so a second launch replaces the first) or rejected; launched,
// rejected and unused ones stay visible, flagged, and can never be launched again. The teacher closes it
// when they choose (it does not close on its own).
//
// segments: GET /rooms/:id/bank result. onLaunch(question, meta) resolves to { ok, error }. onReject(draft)
// resolves to { ok, error }. onRetry(segmentIndex). onRing() resolves to { ok, error, cooldownMs }.
// readOnly (room ended): the bank can be read, nothing can be launched, rejected, retried or rung.

const TYPE_LABEL = { MCQ: 'MCQ', TF: 'True / False', MSQ: 'Multiple Select' }
const TYPE_COLOR = { MCQ: 'var(--accent)', TF: '#10b981', MSQ: '#8b5cf6' }
const FLAG = {
  launched: { text: 'Launched', color: '#10b981' },
  rejected: { text: 'Rejected', color: '#ef4444' },
  unused: { text: 'Not used', color: '#6b7280' }
}
const clock = (d) => { try { return new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } catch { return '' } }

function SegmentStatus({ seg, onRetry, readOnly }) {
  if (seg.generation === 'pending') return <span style={{ color: 'var(--text-secondary)' }}><Ico as={RefreshCw} /> Generating…</span>
  if (seg.generation === 'skipped') return <span style={{ color: 'var(--text-secondary)' }}>Not enough speech for questions</span>
  if (seg.generation === 'failed') {
    if (readOnly) return <span style={{ color: '#ef4444' }}>Couldn't generate</span>
    return (
      <span style={{ color: '#ef4444' }}>
        Couldn't generate ·{' '}
        <button type="button" onClick={() => onRetry(seg.segmentIndex)} style={{ background: 'none', border: 'none', color: 'var(--accent)', fontWeight: 600, cursor: 'pointer', padding: 0, fontSize: 'inherit' }}>Retry</button>
      </span>
    )
  }
  const waiting = seg.questions.filter(q => q.status === 'new').length
  return <span style={{ color: 'var(--text-secondary)' }}>{seg.questions.length} questions{waiting ? ` · ${waiting} waiting` : ''}</span>
}

function QuestionBankPopup({ segments = [], loading = false, readOnly = false, onClose, onLaunch, onReject, onRetry, onRing, classChimeOn = true, defaults = {} }) {
  const [edits, setEdits] = useState({}) // draftId -> edited question (only drafts the teacher edited)
  const [editingId, setEditingId] = useState(null)
  const [busy, setBusy] = useState(() => new Set()) // draftIds being launched / rejected
  const [openTranscripts, setOpenTranscripts] = useState(() => new Set())
  const [notice, setNotice] = useState('')
  // draft ids whose Launch was refused for a missing / invalid answer key (message shown on the card until fixed)
  const [keyTried, setKeyTried] = useState(() => new Set())
  const timer = useLiveQuestionTimer(() => {})

  // Escape: leaves edit mode first, otherwise closes, like the X.
  const escapeRef = useRef(null)
  escapeRef.current = () => { if (editingId) setEditingId(null); else onClose() }
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') escapeRef.current?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const current = (q) => edits[q._id] || q
  const setBusyFor = (ids, on) => setBusy(prev => {
    const next = new Set(prev)
    ids.forEach(id => (on ? next.add(id) : next.delete(id)))
    return next
  })

  const launchOne = async (q) => {
    const id = String(q._id)
    const final = current(q)
    const res = await onLaunch(
      { ...final, segmentIndex: q.segmentIndex, timeToAnswer: defaults.timeToAnswer || 30, points: defaults.points || 100, draftId: id },
      { generated: { type: q.type, question: q.question, options: q.options, explanation: q.explanation }, batchId: q.batchId, position: q.position }
    )
    if (res?.ok) timer.start(id, defaults.timeToAnswer || 30)
    return res
  }

  const launch = async (q) => {
    const id = String(q._id)
    // No valid answer key -> do not launch; the question stays waiting with a message on its card until fixed
    if (answerKeyProblem(current(q))) { setKeyTried(prev => new Set(prev).add(id)); return }
    setBusyFor([id], true)
    setNotice('')
    const res = await launchOne(q)
    setBusyFor([id], false)
    setEditingId(null)
    if (!res?.ok) setNotice(res?.error || 'Launch failed')
  }

  const reject = async (q) => {
    const id = String(q._id)
    setBusyFor([id], true)
    const res = await onReject(q)
    setBusyFor([id], false)
    if (!res?.ok) setNotice(res?.error || 'Could not reject the question')
  }

  const toggleTranscript = (seg) => setOpenTranscripts(prev => {
    const next = new Set(prev)
    next.has(seg) ? next.delete(seg) : next.add(seg)
    return next
  })

  const allQuestions = segments.flatMap(s => s.questions)
  const waitingCount = allQuestions.filter(q => q.status === 'new').length

  const pill = (bg, color, border) => ({
    padding: '6px 12px', borderRadius: '20px', border: `1px solid ${border}`, background: bg, color,
    fontSize: '13px', fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap'
  })

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0, 0, 0, 0.7)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 2000 }}>
      <div role="dialog" aria-modal="true" aria-labelledby="bank-title" style={{
        background: 'var(--bg-card)', borderRadius: '20px', width: '760px', maxWidth: '94vw', maxHeight: '88vh',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 25px 80px rgba(0,0,0,0.4)', border: '1px solid var(--border-color)'
      }}>
        {/* Header */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, padding: '20px 24px 14px', borderBottom: '1px solid var(--border-color)' }}>
          <div>
            <h2 id="bank-title" style={{ margin: 0, fontSize: '20px', fontWeight: 600, color: 'var(--text-primary)' }}>
              <Ico as={Library} style={{ color: 'var(--accent)' }} /> Question Bank
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
              {waitingCount} waiting · {segments.length} segment{segments.length === 1 ? '' : 's'}
            </p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            {timer.liveIndex !== -1 && (
              <span style={{ ...pill(timer.isActive ? 'rgba(16,185,129,0.15)' : 'rgba(107,114,128,0.12)', timer.isActive ? '#10b981' : '#6b7280', timer.isActive ? '#10b981' : '#6b7280'), cursor: 'default' }}>
                <Ico as={Timer} /> {timer.isActive ? `Live poll · ${timer.timeLeft}s` : "Time's up"}
              </span>
            )}
            {!readOnly && <RingClassButton onRing={onRing} classChimeOn={classChimeOn} onError={setNotice} />}
            <button type="button" onClick={onClose} aria-label="Close" style={{ background: 'transparent', border: 'none', fontSize: '20px', cursor: 'pointer', color: 'var(--text-secondary)', display: 'inline-flex' }}>
              <Ico as={X} />
            </button>
          </div>
        </div>

        {notice && (
          <div role="alert" style={{ margin: '12px 24px 0', padding: '8px 12px', borderRadius: '8px', background: 'rgba(239,68,68,0.1)', border: '1px solid #fca5a5', color: '#b91c1c', fontSize: '13px' }}>{notice}</div>
        )}

        {/* Segments, latest first */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px 24px 8px' }}>
          {segments.length === 0 && (
            <p style={{ color: 'var(--text-secondary)', fontSize: '14px', textAlign: 'center', padding: '32px 0' }}>
              {loading ? 'Loading…' : 'No questions yet. Each segment\'s questions appear here a short while after the segment ends.'}
            </p>
          )}
          {segments.map(seg => (
            <section key={seg.segmentIndex} aria-label={`Segment ${seg.segmentIndex}`} style={{ marginBottom: '20px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '8px', fontSize: '13px' }}>
                <strong style={{ color: 'var(--text-primary)', fontSize: '14px' }}>Segment {seg.segmentIndex}{seg.createdAt ? ` · ${clock(seg.createdAt)}` : ''}</strong>
                <SegmentStatus seg={seg} onRetry={onRetry} readOnly={readOnly} />
              </div>
              <button type="button" onClick={() => toggleTranscript(seg.segmentIndex)} style={{ background: 'none', border: 'none', padding: 0, marginBottom: '8px', color: 'var(--accent)', fontSize: '12px', fontWeight: 600, cursor: 'pointer' }}>
                <Ico as={openTranscripts.has(seg.segmentIndex) ? ChevronDown : ChevronRight} /> {openTranscripts.has(seg.segmentIndex) ? 'Hide transcript' : 'Show transcript'}
              </button>
              {openTranscripts.has(seg.segmentIndex) && (
                <p style={{ margin: '0 0 10px', padding: '10px 12px', borderRadius: '8px', background: 'var(--bg-primary)', border: '1px solid var(--border-color)', fontSize: '12px', lineHeight: 1.5, color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{seg.transcript}</p>
              )}

              {seg.questions.map(q => {
                const id = String(q._id)
                const shown = current(q)
                const waiting = q.status === 'new'
                const actionable = waiting && !readOnly
                const isBusy = busy.has(id)
                const flag = FLAG[q.status]
                return (
                  <div key={id} data-testid="bank-question" style={{
                    border: '1px solid var(--border-color)', borderRadius: '12px', padding: '14px 16px', marginBottom: '10px',
                    background: waiting ? 'var(--bg-primary)' : 'transparent', opacity: waiting ? 1 : 0.6
                  }}>
                    <div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '6px' }}>
                          <span style={{ padding: '2px 10px', borderRadius: '20px', background: `color-mix(in srgb, ${TYPE_COLOR[shown.type] || '#6b7280'} 13%, transparent)`, color: TYPE_COLOR[shown.type] || '#6b7280', fontSize: '11px', fontWeight: 600 }}>
                            {TYPE_LABEL[shown.type] || shown.type}
                          </span>
                          {flag && <span style={{ color: flag.color, fontSize: '12px', fontWeight: 700 }}>{flag.text}</span>}
                          {waiting && edits[id] && <span style={{ color: 'var(--text-secondary)', fontSize: '12px' }}>Edited</span>}
                        </div>
                        {editingId === id ? (
                          <QuestionEditor question={shown} onChange={(u) => setEdits(prev => ({ ...prev, [id]: u }))} />
                        ) : (
                          <>
                            <p style={{ margin: '0 0 8px', fontSize: '15px', fontWeight: 500, color: 'var(--text-primary)', lineHeight: 1.45 }}>{shown.question}</p>
                            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              {shown.options.map((o, i) => (
                                <li key={i} style={{ fontSize: '13px', color: o.isCorrect ? '#047857' : 'var(--text-secondary)', fontWeight: o.isCorrect ? 600 : 400 }}>
                                  {String.fromCharCode(65 + i)}. {o.text}{o.isCorrect ? ' ✓' : ''}
                                </li>
                              ))}
                            </ul>
                          </>
                        )}
                      </div>
                    </div>
                    {actionable && keyTried.has(id) && answerKeyProblem(current(q)) && (
                      <div role="alert" data-testid="answer-key-problem" style={{ marginTop: '10px', padding: '8px 12px', borderRadius: '8px', background: 'rgba(239,68,68,0.1)', border: '1px solid #fca5a5', color: '#b91c1c', fontSize: '13px' }}>
                        {answerKeyProblem(current(q))}
                      </div>
                    )}
                    {actionable && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', justifyContent: 'flex-end', marginTop: '10px' }}>
                        <button type="button" disabled={isBusy} onClick={() => setEditingId(editingId === id ? null : id)} style={pill('transparent', 'var(--text-secondary)', 'var(--border-color)')}>
                          {editingId === id ? <><Ico as={Check} /> Done</> : <><Ico as={Pencil} /> Edit</>}
                        </button>
                        <button type="button" disabled={isBusy} onClick={() => reject(q)} style={pill('transparent', '#ef4444', '#ef4444')}>
                          <Ico as={X} /> Reject
                        </button>
                        <button type="button" disabled={isBusy} onClick={() => launch(q)} style={pill('linear-gradient(135deg, #10b981, #059669)', 'white', '#059669')}>
                          <Ico as={Check} /> {isBusy ? 'Launching…' : 'Launch'}
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}

export default QuestionBankPopup
