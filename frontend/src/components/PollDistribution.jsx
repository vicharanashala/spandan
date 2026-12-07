import React from 'react'

// Teacher-only live split. Percentages are of submitted answers (an MSQ can
// select more than one option, so the bars need not add up to 100). This
// component never renders correctness.

export default function PollDistribution({ questionText, optionTexts, distribution }) {
  const rows = Array.isArray(distribution?.options) ? distribution.options : []
  const answered = distribution?.answered || 0
  const open = !!distribution?.open
  const unanswered = Number.isFinite(distribution?.unanswered) ? distribution.unanswered : null

  return (
    <div style={{
      background: 'var(--bg-card)',
      borderRadius: 'var(--radius-lg)',
      border: '1px solid var(--border-color)',
      boxShadow: 'var(--shadow-md)',
      padding: '20px',
      boxSizing: 'border-box'
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '16px', fontWeight: '600', color: 'var(--text-primary)' }}>
          Live responses
        </span>
        <span style={{
          padding: '2px 10px',
          borderRadius: '12px',
          fontSize: '12px',
          fontWeight: '600',
          background: open ? 'var(--tint-success-bg)' : 'var(--tint-warn-bg)',
          color: open ? 'var(--tint-success-fg)' : 'var(--tint-warn-fg)'
        }}>
          {open ? 'Open' : 'Closed'}
        </span>
        <span style={{ marginLeft: 'auto', fontSize: '13px', color: 'var(--text-secondary)' }}>
          {answered} submitted{unanswered != null ? ` · ${unanswered} not yet` : ''}
        </span>
      </div>
      {questionText && (
        <p style={{ margin: '0 0 12px 0', fontSize: '14px', color: 'var(--text-primary)', lineHeight: '1.5' }}>
          {questionText}
        </p>
      )}
      <p style={{ margin: '0 0 12px 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
        Percent of submitted answers
      </p>
      {rows.length === 0 ? (
        <p style={{ margin: 0, fontSize: '13px', color: 'var(--text-secondary)' }}>No options on this question.</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {rows.map((row) => {
            const label = String.fromCharCode(65 + row.index)
            const text = optionTexts?.[row.index] || ''
            const pct = answered ? row.percentage : 0
            return (
              <div key={row.index}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', fontSize: '13px', marginBottom: '4px' }}>
                  <span style={{ color: 'var(--text-primary)', minWidth: 0, wordBreak: 'break-word' }}>
                    <strong>{label}.</strong> {text}
                  </span>
                  <span style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                    {row.count} · {pct}%
                  </span>
                </div>
                <div style={{ height: '8px', borderRadius: '99px', background: 'var(--bg-secondary)', overflow: 'hidden' }}>
                  <div style={{
                    width: `${pct}%`,
                    height: '100%',
                    background: 'var(--accent-solid)',
                    borderRadius: '99px'
                  }} />
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
