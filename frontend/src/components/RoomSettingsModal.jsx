import React, { useState, useEffect } from 'react'
import { getAIProviders } from '../services/questionService'
import { Settings, X } from 'lucide-react'
import { Ico } from './icons'

const DIFFICULTY_LEVELS = ['easy', 'medium', 'hard']
// Segment Time is a free whole-minute input, 1–15 min (was a fixed 1/2/3/5/10/15/20/30 button list).
const SEGMENT_MIN = 1
const SEGMENT_MAX = 15
const SEGMENT_DEFAULT = 2
const clampSegmentTime = (v) => {
  const n = parseInt(v, 10)
  if (Number.isNaN(n)) return SEGMENT_DEFAULT // empty / non-numeric → default (0 must clamp to 1, not fall back)
  return Math.min(SEGMENT_MAX, Math.max(SEGMENT_MIN, n))
}

function RoomSettingsModal({ isOpen, onClose, settings, onSave }) {
  const [localSettings, setLocalSettings] = useState(settings)
  const [providers, setProviders] = useState([])
  const [loadingProviders, setLoadingProviders] = useState(false)

  useEffect(() => {
    if (isOpen) {
      // Clamp on open so a room saved under the old list (e.g. 20 or 30 min) shows an in-range value.
      setLocalSettings({ ...settings, segmentTime: clampSegmentTime(settings?.segmentTime) })
      loadProviders()
    }
  }, [isOpen, settings])

  const loadProviders = async () => {
    setLoadingProviders(true)
    try {
      const data = await getAIProviders()
      if (data.success) {
        setProviders(data.providers)
      }
    } catch (error) {
      console.error('Failed to load AI providers:', error)
    }
    setLoadingProviders(false)
  }

  const handleSave = () => {
    onSave(localSettings)
    onClose()
  }

  // Escape closes without saving, like the X.
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, onClose])

  if (!isOpen) return null

  // Only generators that can actually run are offered; the room's current one is always kept in the
  // list so an older room set to a now-unavailable generator still shows its value.
  const shownProviders = providers.filter(p => p.enabled || p.id === (localSettings.questionProvider || 'minimax'))

  return (
    <div 
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: 'rgba(0, 0, 0, 0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000
      }}
      onClick={onClose}
    >
      <div 
        style={{
          background: 'var(--bg-card)',
          borderRadius: '16px',
          width: '480px',
          maxWidth: '92vw',
          maxHeight: '80vh',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          border: '1px solid var(--border-color)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header (fixed; only the form scrolls) */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexShrink: 0,
          padding: '24px 24px 16px',
          borderBottom: '1px solid var(--border-color)'
        }}>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '600', color: 'var(--text-primary)' }}>
            <Ico as={Settings} style={{ color: 'var(--accent)' }} /> Room Settings
          </h2>
          <button
            onClick={onClose}
            style={{
              background: 'transparent',
              border: 'none',
              fontSize: '20px',
              cursor: 'pointer',
              color: 'var(--text-secondary)',
              display: 'inline-flex'
            }}
            aria-label="Close settings"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '20px 24px 4px' }}>

        {/* Segment Time */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Make questions every
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <input
              type="number"
              onWheel={(e) => e.currentTarget.blur()}
              min={SEGMENT_MIN}
              max={SEGMENT_MAX}
              step="1"
              value={localSettings.segmentTime || SEGMENT_DEFAULT}
              onChange={(e) => setLocalSettings(prev => ({
                ...prev,
                segmentTime: clampSegmentTime(e.target.value)
              }))}
              style={{
                width: '100px',
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                fontSize: '18px',
                fontWeight: '600',
                textAlign: 'center'
              }}
            />
            <span style={{
              fontSize: '16px',
              color: 'var(--text-secondary)'
            }}>
              minutes ({SEGMENT_MIN}-{SEGMENT_MAX})
            </span>
          </div>
          <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
            Whole minutes only. Spandan makes new questions from what you said every this many minutes.
          </p>
        </div>

        {/* Questions per Segment */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Questions each time
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <button
              onClick={() => setLocalSettings(prev => ({ 
                ...prev, 
                questionsPerSegment: Math.max(1, (prev.questionsPerSegment || 2) - 1)
              }))}
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                fontSize: '18px',
                fontWeight: '600'
              }}
            >
              −
            </button>
            <span style={{
              fontSize: '24px',
              fontWeight: '600',
              color: 'var(--text-primary)',
              minWidth: '40px',
              textAlign: 'center'
            }}>
              {localSettings.questionsPerSegment || 2}
            </span>
            <button
              onClick={() => setLocalSettings(prev => ({ 
                ...prev, 
                questionsPerSegment: Math.min(10, (prev.questionsPerSegment || 2) + 1)
              }))}
              style={{
                width: '36px',
                height: '36px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                cursor: 'pointer',
                fontSize: '18px',
                fontWeight: '600'
              }}
            >
              +
            </button>
          </div>
          <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
            How many questions to make each time
          </p>
        </div>

        {/* Difficulty Level */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Difficulty Level
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            {DIFFICULTY_LEVELS.map(level => (
              <button
                key={level}
                onClick={() => setLocalSettings(prev => ({ ...prev, difficulty: level }))}
                style={{
                  flex: 1,
                  padding: '10px 16px',
                  borderRadius: '8px',
                  border: localSettings.difficulty === level 
                    ? '2px solid var(--accent)' 
                    : '1px solid var(--border-color)',
                  background: localSettings.difficulty === level ? '#dbeafe' : 'transparent',
                  color: localSettings.difficulty === level ? 'var(--accent)' : 'var(--text-primary)',
                  cursor: 'pointer',
                  fontSize: '14px',
                  fontWeight: localSettings.difficulty === level ? '600' : '400',
                  textTransform: 'capitalize'
                }}
              >
                {level}
              </button>
            ))}
          </div>
        </div>

        {/* Question Generator Model */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Question Generator
          </label>
          <select
            value={localSettings.questionProvider || 'minimax'}
            onChange={(e) => setLocalSettings(prev => ({ ...prev, questionProvider: e.target.value }))}
            style={{
              width: '100%',
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              fontSize: '14px',
              cursor: 'pointer'
            }}
          >
            {loadingProviders ? (
              <option value="">Loading providers...</option>
            ) : (
              shownProviders.map(p => (
                <option key={p.id} value={p.id} disabled={!p.enabled}>
                  {p.icon} {p.name} {!p.enabled && '(not available)'}
                </option>
              ))
            )}
          </select>
        </div>

        {/* Question generation mode: normal / AI review pass / compare & choose between two AIs */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Question Generation Mode
          </label>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {[
              { id: 'off', label: 'Standard' },
              { id: 'review', label: '✨ AI Review Pass' },
              { id: 'compare', label: '🆚 Compare & Choose' }
            ].map(mode => (
              <button
                key={mode.id}
                type="button"
                onClick={() => setLocalSettings(prev => ({ ...prev, questionGenMode: mode.id }))}
                style={{
                  padding: '8px 14px',
                  borderRadius: '10px',
                  border: `1.5px solid ${(localSettings.questionGenMode || 'off') === mode.id ? '#3b82f6' : 'var(--border-color)'}`,
                  background: (localSettings.questionGenMode || 'off') === mode.id ? 'rgba(59,130,246,0.1)' : 'transparent',
                  color: 'var(--text-primary)',
                  fontSize: '13px',
                  fontWeight: (localSettings.questionGenMode || 'off') === mode.id ? '700' : '400',
                  cursor: 'pointer'
                }}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {localSettings.questionGenMode === 'review' && (
            <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
              After generating, a second AI model reviews and fixes ambiguous questions or weak answer
              options before they reach you for approval. Roughly doubles generation time.
            </p>
          )}

          {localSettings.questionGenMode === 'compare' && (
            <div style={{ marginTop: '10px' }}>
              <p style={{ margin: '0 0 10px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                Two AI models each generate a full, independent set of questions. You pick whichever
                version you prefer for every question, or skip ones neither gets right. Roughly
                doubles generation time.
              </p>
              <div style={{ display: 'flex', gap: '10px' }}>
                {['compareProviderA', 'compareProviderB'].map((key, idx) => (
                  <select
                    key={key}
                    value={localSettings[key] || ''}
                    onChange={(e) => setLocalSettings(prev => ({ ...prev, [key]: e.target.value }))}
                    style={{
                      flex: 1,
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-color)',
                      background: 'var(--bg-primary)',
                      color: 'var(--text-primary)',
                      fontSize: '14px',
                      cursor: 'pointer'
                    }}
                  >
                    <option value="" disabled>AI {idx + 1}...</option>
                    {providers.map(p => (
                      <option key={p.id} value={p.id} disabled={!p.enabled}>
                        {p.icon} {p.name} {!p.enabled && '(No API Key)'}
                      </option>
                    ))}
                  </select>
                ))}
              </div>
              {localSettings.compareProviderA && localSettings.compareProviderA === localSettings.compareProviderB && (
                <p style={{ margin: '8px 0 0', fontSize: '12px', color: '#ef4444' }}>
                  Pick two DIFFERENT models to compare — the same model twice won't give you a real choice.
                </p>
              )}
            </div>
          )}
        </div>

        {/* Question Type Distribution */}
        <div style={{ marginBottom: '24px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Question Type Distribution
          </label>
          <div style={{ display: 'flex', gap: '16px' }}>
            {['MCQ', 'TF', 'MSQ'].map(type => (
              <div key={type} style={{ flex: 1 }}>
                <p style={{ margin: '0 0 4px', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {type}
                </p>
                <input
                  type="number"
                  onWheel={(e) => e.currentTarget.blur()}
                  min="0"
                  max="100"
                  value={localSettings.questionTypeMix?.[type] ??
                    (type === 'MCQ' ? 0 : type === 'TF' ? 100 : 0)}
                  onChange={(e) => setLocalSettings(prev => ({
                    ...prev,
                    questionTypeMix: {
                      ...(prev.questionTypeMix || { MCQ: 0, TF: 100, MSQ: 0 }),
                      [type]: parseInt(e.target.value) || 0
                    }
                  }))}
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                    fontSize: '14px'
                  }}
                />
              </div>
            ))}
          </div>
          <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
            Percentages for question types when generating 4+ questions
          </p>
        </div>

        {/* Time to answer */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Time to answer
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <input
              type="number"
              onWheel={(e) => e.currentTarget.blur()}
              min="1"
              max="300"
              value={localSettings.timeToAnswer || 30}
              onChange={(e) => setLocalSettings(prev => ({ 
                ...prev, 
                timeToAnswer: Math.min(300, Math.max(1, parseInt(e.target.value) || 30))
              }))}
              style={{
                width: '100px',
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                fontSize: '18px',
                fontWeight: '600',
                textAlign: 'center'
              }}
            />
            <span style={{
              fontSize: '16px',
              color: 'var(--text-secondary)'
            }}>
              seconds (1-300)
            </span>
          </div>
        </div>

        {/* Points */}
        <div style={{ marginBottom: '24px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Points per Question
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <input
              type="number"
              onWheel={(e) => e.currentTarget.blur()}
              min="1"
              max="500"
              value={localSettings.points || 10}
              onChange={(e) => setLocalSettings(prev => ({ 
                ...prev, 
                points: Math.min(500, Math.max(1, parseInt(e.target.value) || 10))
              }))}
              style={{
                width: '100px',
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                fontSize: '18px',
                fontWeight: '600',
                textAlign: 'center'
              }}
            />
            <span style={{
              fontSize: '16px',
              color: 'var(--text-secondary)'
            }}>
              points (1-500)
            </span>
          </div>
        </div>

        {/* Anonymous Leaderboard */}
        <div style={{ marginBottom: '24px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Anonymous Leaderboard
          </label>
          <div style={{ display: 'flex', gap: '8px' }}>
            {[{ label: 'Off', value: false }, { label: 'On', value: true }].map(opt => {
              const active = !!localSettings.anonymousLeaderboard === opt.value
              return (
                <button
                  key={opt.label}
                  onClick={() => setLocalSettings(prev => ({
                    ...prev,
                    anonymousLeaderboard: opt.value,
                    // Seed a sensible default the first time it's switched on.
                    anonymityPercent: opt.value ? (prev.anonymityPercent ?? 20) : prev.anonymityPercent
                  }))}
                  style={{
                    flex: 1,
                    padding: '10px 16px',
                    borderRadius: '8px',
                    border: active ? '2px solid var(--accent)' : '1px solid var(--border-color)',
                    background: active ? '#dbeafe' : 'transparent',
                    color: active ? 'var(--accent)' : 'var(--text-primary)',
                    cursor: 'pointer',
                    fontSize: '14px',
                    fontWeight: active ? '600' : '400'
                  }}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>

          {localSettings.anonymousLeaderboard && (
            <div style={{ marginTop: '12px' }}>
              <label style={{
                display: 'block',
                marginBottom: '8px',
                fontSize: '13px',
                fontWeight: '500',
                color: 'var(--text-primary)'
              }}>
                Anonymity Percentage
              </label>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <input
                  type="number"
                  onWheel={(e) => e.currentTarget.blur()}
                  min="0"
                  max="100"
                  value={localSettings.anonymityPercent ?? 20}
                  onChange={(e) => setLocalSettings(prev => ({
                    ...prev,
                    anonymityPercent: Math.min(100, Math.max(0, parseInt(e.target.value) || 0))
                  }))}
                  style={{
                    width: '100px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-primary)',
                    color: 'var(--text-primary)',
                    fontSize: '18px',
                    fontWeight: '600',
                    textAlign: 'center'
                  }}
                />
                <span style={{ fontSize: '16px', color: 'var(--text-secondary)' }}>
                  % (0-100)
                </span>
              </div>
              <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                You see real names for the bottom {localSettings.anonymityPercent ?? 20}% (lowest scorers);
                everyone else is anonymised. Students always see an anonymised board.
              </p>

              {/* Reveal bottom names to students — only meaningful while anonymous mode is on. */}
              <div style={{ marginTop: '16px' }}>
                <label style={{
                  display: 'block',
                  marginBottom: '8px',
                  fontSize: '13px',
                  fontWeight: '500',
                  color: 'var(--text-primary)'
                }}>
                  Show bottom names to students
                </label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {[{ label: 'Off', value: false }, { label: 'On', value: true }].map(opt => {
                    const active = !!localSettings.revealBottomToStudents === opt.value
                    return (
                      <button
                        key={opt.label}
                        onClick={() => setLocalSettings(prev => ({ ...prev, revealBottomToStudents: opt.value }))}
                        style={{
                          flex: 1,
                          padding: '10px 16px',
                          borderRadius: '8px',
                          border: active ? '2px solid var(--accent)' : '1px solid var(--border-color)',
                          background: active ? '#dbeafe' : 'transparent',
                          color: active ? 'var(--accent)' : 'var(--text-primary)',
                          cursor: 'pointer',
                          fontSize: '14px',
                          fontWeight: active ? '600' : '400'
                        }}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
                <p style={{ margin: '8px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  When On, students also see the real names of the bottom {localSettings.anonymityPercent ?? 20}%
                  (lowest scorers); the rest of the board stays anonymised for them.
                </p>
              </div>
            </div>
          )}
        </div>

        </div>

        {/* Save Button (fixed at the bottom) */}
        <div style={{ flexShrink: 0, padding: '14px 24px 20px', borderTop: '1px solid var(--border-color)' }}>
        <button
          onClick={handleSave}
          style={{
            width: '100%',
            padding: '12px',
            borderRadius: '10px',
            border: 'none',
            background: 'var(--accent-gradient)',
            color: 'white',
            fontSize: '14px',
            fontWeight: '600',
            cursor: 'pointer'
          }}
        >
          Save Settings
        </button>
        </div>
      </div>
    </div>
  )
}

export default RoomSettingsModal