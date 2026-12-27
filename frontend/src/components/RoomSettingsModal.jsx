import React, { useState, useEffect } from 'react'
import { getAIProviders } from '../services/questionService'
import { ChevronDown, Settings, X } from 'lucide-react'
import { Ico } from './icons'

const MAX_GENERATORS = 2 // question generators that can be used together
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
  const [generatorsOpen, setGeneratorsOpen] = useState(false)

  useEffect(() => {
    if (isOpen) {
      // Clamp on open so a room saved under the old list (e.g. 20 or 30 min) shows an in-range value.
      setLocalSettings({ ...settings, segmentTime: clampSegmentTime(settings?.segmentTime) })
      setGeneratorsOpen(false)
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

  // Question generators: Auto on its own, or up to MAX_GENERATORS chosen ones (used together for speed).
  // Stored as questionProvider (first) + secondQuestionProvider (second, '' when there is none).
  const selectedGenerators = [...new Set([localSettings?.questionProvider || 'auto', localSettings?.secondQuestionProvider])].filter(Boolean)
  const isAuto = selectedGenerators[0] === 'auto'
  const generatorLimitReached = !isAuto && selectedGenerators.length >= MAX_GENERATORS
  const toggleGenerator = (id) => {
    let next
    if (id === 'auto') next = ['auto']
    else if (selectedGenerators.includes(id)) next = selectedGenerators.filter(g => g !== id)
    else next = [...selectedGenerators.filter(g => g !== 'auto'), id].slice(0, MAX_GENERATORS)
    setLocalSettings(prev => ({ ...prev, questionProvider: next[0] || 'auto', secondQuestionProvider: next[1] || '' }))
  }
  const generatorLabel = (id) => {
    const p = providers.find(x => x.id === id)
    return p ? `${p.icon} ${p.name}` : id
  }
  const hasKey = (id) => providers.some(p => p.id === id && p.enabled)
  const nameOf = (id) => providers.find(p => p.id === id)?.name || id
  const autoPair = ['google', 'groq', 'openrouter', 'nvidia'].filter(hasKey).slice(0, 2) // same order as the backend
  const generatorHint = isAuto
    ? (autoPair.length > 1 ? `Auto uses ${autoPair.map(nameOf).join(' and ')} together.` : 'Auto uses a generator that is available.')
    : generatorLimitReached
      ? `${nameOf(selectedGenerators[0])} writes the Basic and Advanced questions. ${nameOf(selectedGenerators[1])} writes the Intermediate ones and evaluates all of them.`
      : providers.filter(p => p.enabled && p.id !== 'auto').length > 1
        ? 'You can select one more generator to get questions faster.'
        : 'Only one generator has an API key, so questions are generated with that one.'

  if (!isOpen) return null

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
          padding: '24px',
          width: '480px',
          maxHeight: '80vh',
          overflow: 'auto',
          boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          border: '1px solid var(--border-color)'
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '20px',
          paddingBottom: '16px',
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

        {/* Segment Time */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Segment Time (t)
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <input
              type="number"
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
            Whole minutes only. After this time, a new segment starts and questions are auto-generated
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
            Questions / Segment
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
            Number of questions to generate per segment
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
          <div id="question-generator-label" style={{
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Question Generator (select up to {MAX_GENERATORS})
          </div>
          <button
            type="button"
            id="question-generator"
            aria-labelledby="question-generator-label question-generator"
            aria-expanded={generatorsOpen}
            onClick={() => setGeneratorsOpen(o => !o)}
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: '8px',
              padding: '10px 12px',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              fontSize: '14px',
              textAlign: 'left',
              cursor: 'pointer'
            }}
          >
            <span>{loadingProviders ? 'Loading providers...' : selectedGenerators.map(generatorLabel).join('  +  ')}</span>
            <ChevronDown size={16} aria-hidden="true" style={{ flexShrink: 0, transform: generatorsOpen ? 'rotate(180deg)' : 'none' }} />
          </button>
          {generatorsOpen && !loadingProviders && (
            <div role="group" aria-labelledby="question-generator-label" style={{
              marginTop: '4px',
              padding: '4px',
              borderRadius: '8px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-primary)'
            }}>
              {providers.map(p => {
                const checked = selectedGenerators.includes(p.id)
                // A chosen generator can always be unticked, even if its key was removed since.
                const disabled = !checked && (!p.enabled || (generatorLimitReached && p.id !== 'auto'))
                return (
                  <label key={p.id} style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '10px',
                    padding: '8px',
                    fontSize: '14px',
                    color: 'var(--text-primary)',
                    cursor: disabled ? 'not-allowed' : 'pointer',
                    opacity: disabled ? 0.5 : 1
                  }}>
                    <input type="checkbox" checked={checked} disabled={disabled} onChange={() => toggleGenerator(p.id)} />
                    <span>{p.icon} {p.name}{!p.enabled && ' (No API Key)'}</span>
                  </label>
                )
              })}
            </div>
          )}
          {!loadingProviders && (
            <div style={{ marginTop: '4px', fontSize: '12px', color: 'var(--text-secondary)' }}>
              {generatorHint}
            </div>
          )}
        </div>

        {/* Multi-Agent Question Generation */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            marginBottom: '10px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            <span>🤖 Multi-Agent Generation</span>
            <button
              onClick={() => setLocalSettings(prev => ({ ...prev, multiAgentEnabled: !prev.multiAgentEnabled }))}
              style={{
                padding: '4px 12px',
                borderRadius: '20px',
                border: 'none',
                fontSize: '12px',
                fontWeight: '600',
                cursor: 'pointer',
                background: localSettings.multiAgentEnabled ? '#10b981' : 'var(--bg-secondary)',
                color: localSettings.multiAgentEnabled ? 'white' : 'var(--text-secondary)',
                transition: 'all 0.2s ease'
              }}
            >
              {localSettings.multiAgentEnabled ? 'ON' : 'OFF'}
            </button>
          </label>

          {localSettings.multiAgentEnabled && (
            <div style={{
              background: 'var(--bg-secondary)',
              borderRadius: '10px',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px'
            }}>
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: '4px' }}>
                Select which agents to run (each generates a question for you to compare):
              </div>
              {[
                { id: 'agent_1', label: '⚡ Agent 1 — Basic', color: '#f59e0b' },
                { id: 'agent_2', label: '🎯 Agent 2 — Intermediate', color: '#3b82f6' },
                { id: 'agent_3', label: '🧠 Agent 3 — Advanced', color: '#10b981' }
              ].map(agent => {
                const isActive = (localSettings.activeAgents || ['agent_1', 'agent_2', 'agent_3']).includes(agent.id)
                const activeAgents = localSettings.activeAgents || ['agent_1', 'agent_2', 'agent_3']
                const canDeselect = activeAgents.filter(a => a !== agent.id).length >= 1

                return (
                  <button
                    key={agent.id}
                    onClick={() => {
                      if (isActive && !canDeselect) return // must have at least 1
                      const current = localSettings.activeAgents || ['agent_1', 'agent_2', 'agent_3']
                      const next = isActive
                        ? current.filter(a => a !== agent.id)
                        : [...current, agent.id]
                      setLocalSettings(prev => ({ ...prev, activeAgents: next }))
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 12px',
                      borderRadius: '8px',
                      border: isActive ? `2px solid ${agent.color}` : '2px solid transparent',
                      background: isActive ? `${agent.color}15` : 'var(--bg-primary)',
                      color: 'var(--text-primary)',
                      fontSize: '13px',
                      fontWeight: isActive ? '600' : '400',
                      cursor: (isActive && !canDeselect) ? 'not-allowed' : 'pointer',
                      opacity: (isActive && !canDeselect) ? 0.7 : 1,
                      transition: 'all 0.2s ease'
                    }}
                  >
                    <span style={{
                      width: '18px',
                      height: '18px',
                      borderRadius: '4px',
                      border: isActive ? `2px solid ${agent.color}` : '2px solid var(--border-color)',
                      background: isActive ? agent.color : 'transparent',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: '11px',
                      color: 'white',
                      flexShrink: 0
                    }}>
                      {isActive && '✓'}
                    </span>
                    {agent.label}
                  </button>
                )
              })}
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                Agents run in parallel • At least 1 required
              </div>

              {/* Who launches the question: the teacher, or Agent 4's recommendation automatically */}
              <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '10px' }}>
                Question launch:
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {[
                  { id: 'manual', label: '👩‍🏫 Teacher selects' },
                  { id: 'auto', label: '⭐ Auto-launch Agent 4’s pick' }
                ].map(opt => {
                  const isActive = (localSettings.launchMode || 'manual') === opt.id
                  return (
                    <button
                      key={opt.id}
                      onClick={() => setLocalSettings(prev => ({ ...prev, launchMode: opt.id }))}
                      aria-pressed={isActive}
                      style={{
                        flex: 1,
                        padding: '8px 10px',
                        borderRadius: '8px',
                        border: isActive ? '2px solid #f59e0b' : '2px solid transparent',
                        background: isActive ? '#f59e0b15' : 'var(--bg-primary)',
                        color: 'var(--text-primary)',
                        fontSize: '13px',
                        fontWeight: isActive ? '600' : '400',
                        cursor: 'pointer',
                        transition: 'all 0.2s ease'
                      }}
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                {(localSettings.launchMode || 'manual') === 'auto'
                  ? 'Agent 4’s recommended question launches after a short countdown you can cancel; the next one follows when its answer time ends. Questions Agent 4 isn’t sure about wait for you.'
                  : 'You compare the agents’ questions and launch the one you choose.'}
              </div>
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
                  min="0"
                  max="100"
                  value={localSettings.questionTypeMix?.[type] ??
                    (type === 'MCQ' ? 50 : type === 'TF' ? 30 : 20)}
                  onChange={(e) => setLocalSettings(prev => ({
                    ...prev,
                    questionTypeMix: {
                      ...(prev.questionTypeMix || { MCQ: 50, TF: 30, MSQ: 20 }),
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

        {/* Time to Answer (TTA) */}
        <div style={{ marginBottom: '20px' }}>
          <label style={{
            display: 'block',
            marginBottom: '8px',
            fontSize: '14px',
            fontWeight: '500',
            color: 'var(--text-primary)'
          }}>
            Time to Answer (TTA)
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <input
              type="number"
              min="0"
              max="300"
              value={localSettings.timeToAnswer || 30}
              onChange={(e) => setLocalSettings(prev => ({ 
                ...prev, 
                timeToAnswer: Math.min(300, Math.max(0, parseInt(e.target.value) || 30))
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
              seconds (0-300)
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

        {/* Save Button */}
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
  )
}

export default RoomSettingsModal