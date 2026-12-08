import React from 'react'
import { Check, Lightbulb, TriangleAlert, Users } from 'lucide-react'

/**
 * Live Poll Misconception Signal card for the teacher's live room console.
 *
 * Renders ONLY when an active supported poll (MCQ or TF) has met all detection
 * thresholds (`hasMisconceptionSignal === true`). Hidden otherwise so teachers
 * are never distracted by noisy alerts from small or scattered sample sizes.
 */
export default function LiveMisconceptionAlert({ insight, isMobile = false }) {
  if (
    !insight ||
    !insight.active ||
    !insight.supported ||
    !insight.hasMisconceptionSignal ||
    !insight.topIncorrectOption
  ) {
    return null
  }

  const {
    questionText,
    questionType,
    totalResponses,
    correctCount,
    incorrectCount,
    correctPercentage,
    incorrectPercentage,
    optionCounts = [],
    topIncorrectOption,
    suggestion
  } = insight

  return (
    <section
      role="region"
      aria-label="Live Poll Misconception Signal"
      data-testid="live-misconception-alert"
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--tint-warn-border)',
        borderLeft: '4px solid var(--tint-warn-border)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: 'var(--shadow-md)',
        padding: isMobile ? '16px' : '20px',
        marginBottom: '20px',
        boxSizing: 'border-box',
        maxWidth: '100%'
      }}
    >
      {/* Header */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
        marginBottom: '12px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0, flexWrap: 'wrap' }}>
          <span
            aria-hidden="true"
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '10px',
              background: 'var(--tint-warn-bg)',
              color: 'var(--tint-warn-fg)',
              border: '1px solid var(--tint-warn-border)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0
            }}
          >
            <TriangleAlert size={17} />
          </span>
          <span style={{ fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
            Live Poll Misconception Signal
          </span>
          {questionType && (
            <span style={{
              padding: '2px 8px',
              borderRadius: '999px',
              fontSize: '11px',
              fontWeight: 700,
              background: 'var(--tint-info-bg)',
              color: 'var(--tint-info-fg)',
              border: '1px solid var(--tint-info-border)'
            }}>
              {questionType}
            </span>
          )}
        </div>

        <span style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '6px',
          padding: '4px 10px',
          borderRadius: '999px',
          fontSize: '12px',
          fontWeight: 600,
          background: 'var(--bg-primary)',
          color: 'var(--text-secondary)',
          border: '1px solid var(--border-color)'
        }}>
          <Users size={13} aria-hidden="true" />
          {totalResponses} submitted
        </span>
      </div>

      {/* Active poll question */}
      <p style={{
        margin: '0 0 14px',
        fontSize: '14.5px',
        fontWeight: 600,
        lineHeight: 1.45,
        color: 'var(--text-primary)'
      }}>
        {questionText}
      </p>

      {/* Key metrics */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))',
        gap: '10px',
        marginBottom: '14px'
      }}>
        <MetricBox
          label="Total Answers"
          value={`${totalResponses}`}
          sub="responses submitted"
        />
        <MetricBox
          label="Correct"
          value={`${correctPercentage}%`}
          sub={`${correctCount} of ${totalResponses}`}
          valueColor="var(--tint-success-fg)"
        />
        <MetricBox
          label="Incorrect"
          value={`${incorrectPercentage}%`}
          sub={`${incorrectCount} of ${totalResponses}`}
          valueColor="var(--tint-danger-fg)"
        />
        <MetricBox
          label="Top Incorrect Option"
          value={`Option ${topIncorrectOption.label}`}
          sub={`${topIncorrectOption.count} (${topIncorrectOption.percentageOfIncorrect}% of incorrect)`}
          valueColor="var(--tint-warn-fg)"
          highlight
        />
      </div>

      {/* Most selected incorrect option detail */}
      <div style={{
        padding: '10px 12px',
        borderRadius: 'var(--radius-sm)',
        background: 'var(--tint-warn-bg)',
        border: '1px solid var(--tint-warn-border)',
        color: 'var(--tint-warn-fg)',
        fontSize: '13px',
        fontWeight: 600,
        marginBottom: optionCounts.length > 0 ? '12px' : (suggestion ? '12px' : 0)
      }}>
        Most selected incorrect option: Option {topIncorrectOption.label}
        {topIncorrectOption.text ? ` — "${topIncorrectOption.text}"` : ''} ({topIncorrectOption.count} students, {topIncorrectOption.percentageOfIncorrect}% of incorrect responses)
      </div>

      {/* Option distribution */}
      {optionCounts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: suggestion ? '12px' : 0 }}>
          {optionCounts.map((opt) => {
            const isTopWrong = opt.index === topIncorrectOption.index
            const barBg = opt.isCorrect
              ? 'var(--tint-success-border)'
              : isTopWrong
                ? 'var(--tint-warn-border)'
                : 'var(--border-color)'
            return (
              <div key={opt.index} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12.5px' }}>
                <span style={{
                  width: '22px',
                  height: '22px',
                  borderRadius: '50%',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: '11px',
                  fontWeight: 700,
                  flexShrink: 0,
                  background: opt.isCorrect
                    ? 'var(--tint-success-bg)'
                    : isTopWrong
                      ? 'var(--tint-warn-bg)'
                      : 'var(--bg-primary)',
                  color: opt.isCorrect
                    ? 'var(--tint-success-fg)'
                    : isTopWrong
                      ? 'var(--tint-warn-fg)'
                      : 'var(--text-secondary)',
                  border: `1px solid ${opt.isCorrect ? 'var(--tint-success-border)' : isTopWrong ? 'var(--tint-warn-border)' : 'var(--border-color)'}`
                }}>
                  {opt.label}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', marginBottom: '3px' }}>
                    <span style={{
                      color: 'var(--text-primary)',
                      fontWeight: opt.isCorrect || isTopWrong ? 600 : 400,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px'
                    }}>
                      {opt.text}
                      {opt.isCorrect && <Check size={13} aria-label="Correct option" style={{ color: 'var(--tint-success-fg)', flexShrink: 0 }} />}
                    </span>
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 600, flexShrink: 0 }}>
                      {opt.count} ({opt.percentageOfTotal}%)
                    </span>
                  </div>
                  <div style={{
                    height: '6px',
                    borderRadius: '999px',
                    background: 'var(--bg-primary)',
                    border: '1px solid var(--border-color)',
                    overflow: 'hidden'
                  }}>
                    <div style={{
                      height: '100%',
                      width: `${Math.max(0, Math.min(100, opt.percentageOfTotal || 0))}%`,
                      background: barBg,
                      borderRadius: '999px',
                      transition: 'width 0.25s ease'
                    }} />
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Actionable teaching suggestion */}
      {suggestion && (
        <div style={{
          display: 'flex',
          alignItems: 'flex-start',
          gap: '8px',
          padding: '10px 12px',
          borderRadius: 'var(--radius-sm)',
          background: 'var(--bg-primary)',
          border: '1px solid var(--border-color)',
          fontSize: '13px',
          lineHeight: 1.45,
          color: 'var(--text-primary)'
        }}>
          <Lightbulb size={16} aria-hidden="true" style={{ color: 'var(--accent)', flexShrink: 0, marginTop: '2px' }} />
          <div>
            <strong style={{ color: 'var(--accent)' }}>Teaching suggestion: </strong>
            <span>{suggestion}</span>
          </div>
        </div>
      )}
    </section>
  )
}

function MetricBox({ label, value, sub, valueColor = 'var(--text-primary)', highlight = false }) {
  return (
    <div style={{
      padding: '10px 12px',
      borderRadius: 'var(--radius-sm)',
      background: highlight ? 'var(--tint-warn-bg)' : 'var(--bg-primary)',
      border: `1px solid ${highlight ? 'var(--tint-warn-border)' : 'var(--border-color)'}`,
      minWidth: 0
    }}>
      <div style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '2px' }}>
        {label}
      </div>
      <div style={{ fontSize: '18px', fontWeight: 700, color: valueColor, lineHeight: 1.2 }}>
        {value}
      </div>
      {sub && (
        <div style={{ fontSize: '11px', color: 'var(--text-secondary)', marginTop: '2px' }}>
          {sub}
        </div>
      )}
    </div>
  )
}
