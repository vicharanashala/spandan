import React, { useEffect, useState } from 'react'
import { Captions } from 'lucide-react'

export const SUBTITLE_LANGUAGE_OPTIONS = [
  { code: 'off', label: 'Off' },
  { code: 'hi', label: 'Hindi' },
  { code: 'mr', label: 'Marathi' },
  { code: 'ta', label: 'Tamil' },
  { code: 'bn', label: 'Bengali' },
  { code: 'te', label: 'Telugu' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'gu', label: 'Gujarati' }
]

const FONT_SIZES = {
  small: '13px',
  medium: '16px',
  large: '20px'
}

function LiveCaptionsBar({
  captions,
  language,
  status = 'waiting',
  fontSize,
  onFontSizeChange,
  showOriginal,
  onToggleOriginal,
  isMobile
}) {
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReducedMotion(mq.matches)
    const onChange = (e) => setReducedMotion(e.matches)
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])

  if (!language || language === 'off') return null

  const langLabel = SUBTITLE_LANGUAGE_OPTIONS.find(l => l.code === language)?.label || language
  const visible = captions.slice(-2)
  const textSize = FONT_SIZES[fontSize] || FONT_SIZES.medium
  const statusLabel = status === 'unavailable'
    ? 'Captions unavailable for this video'
    : status === 'translating'
      ? 'Translating…'
      : (status === 'on' || visible.length > 0 ? 'Captions on' : 'Waiting')
  const statusColor = status === 'unavailable'
    ? '#ef4444'
    : status === 'translating'
      ? '#f59e0b'
      : (statusLabel === 'Captions on' ? '#10b981' : 'var(--text-secondary)')

  return (
    <section
      aria-label="Live captions"
      aria-live="polite"
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border-color)',
        borderRadius: 'var(--radius-lg)',
        padding: isMobile ? '12px 14px' : '14px 18px',
        boxShadow: 'var(--shadow-sm)',
        marginBottom: '20px'
      }}
    >
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        marginBottom: '10px',
        paddingBottom: '8px',
        borderBottom: '1px solid var(--border-color)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', fontWeight: 600, color: 'var(--text-secondary)' }}>
          <Captions size={15} aria-hidden="true" style={{ color: 'var(--accent)' }} />
          <span>Live Captions ({langLabel})</span>
          <span style={{ color: statusColor, fontWeight: 600 }}>• {statusLabel}</span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showOriginal}
              onChange={(e) => onToggleOriginal(e.target.checked)}
              style={{ accentColor: 'var(--accent)', cursor: 'pointer' }}
            />
            Show original
          </label>

          <div role="group" aria-label="Caption font size" style={{ display: 'inline-flex', border: '1px solid var(--border-color)', borderRadius: '6px', overflow: 'hidden' }}>
            {(['small', 'medium', 'large']).map((size) => {
              const active = fontSize === size
              return (
                <button
                  key={size}
                  type="button"
                  onClick={() => onFontSizeChange(size)}
                  aria-pressed={active}
                  style={{
                    padding: '3px 8px',
                    fontSize: '11px',
                    fontWeight: active ? 700 : 500,
                    border: 'none',
                    cursor: 'pointer',
                    background: active ? 'var(--accent)' : 'transparent',
                    color: active ? '#ffffff' : 'var(--text-secondary)',
                    textTransform: 'capitalize'
                  }}
                >
                  {size[0].toUpperCase()}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {visible.length === 0 ? (
        <p style={{ margin: 0, fontSize: '13px', color: status === 'unavailable' ? '#ef4444' : 'var(--text-secondary)', fontStyle: 'italic' }}>
          {status === 'unavailable'
            ? 'Captions unavailable for this video.'
            : 'Waiting for speech or video playback…'}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          {visible.map((item, idx) => {
            const isOlder = visible.length === 2 && idx === 0
            const isPending = Boolean(item.pending || (status === 'translating' && !item.text))
            return (
              <div
                key={item.id}
                style={{
                  opacity: isOlder ? 0.58 : 1,
                  transition: reducedMotion ? 'none' : 'opacity 250ms ease',
                  lineHeight: 1.45
                }}
              >
                <div
                  style={{
                    fontSize: textSize,
                    fontWeight: isOlder || isPending ? 400 : 500,
                    fontStyle: isPending ? 'italic' : 'normal',
                    color: isPending ? 'var(--text-secondary)' : 'var(--text-primary)'
                  }}
                >
                  {isPending ? 'Translating...' : item.text}
                </div>
                {showOriginal && item.originalText && item.originalText !== item.text && (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '2px' }}>
                    {item.originalText}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

export default LiveCaptionsBar
