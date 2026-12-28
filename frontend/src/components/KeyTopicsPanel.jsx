import React, { useMemo, useState } from 'react'
import { Check, Copy, Search, Sparkles } from 'lucide-react'

export const VIDEO_TOPIC_SEGMENT_MS = 2 * 60 * 1000

/**
 * Filter Key Topics by playback time for recorded Video Mode rooms so future
 * segments are never revealed before the student reaches them.
 * Live mic lectures, live streams, and ended rooms (Room History) show all.
 */
export function filterTopicsByPlaybackTime(
  topics = [],
  currentTimeMs = 0,
  { isVideoMode = false, isLiveStream = false, isEnded = false } = {}
) {
  if (!Array.isArray(topics)) return []
  if (!isVideoMode || isLiveStream || isEnded) return topics
  const safeMs = Number.isFinite(currentTimeMs) && currentTimeMs > 0 ? currentTimeMs : 0
  return topics.filter((doc) => {
    const segNum = Number(doc?.segmentNumber)
    if (!Number.isFinite(segNum) || segNum < 0) return true
    return segNum * VIDEO_TOPIC_SEGMENT_MS <= safeMs
  })
}

function segmentLabel(segmentNumber) {
  if (segmentNumber === -1) return 'Pasted text'
  return `Segment ${Number(segmentNumber) + 1}`
}

function formatTopicsForCopy(topics) {
  return topics
    .map((doc) => {
      const lines = [segmentLabel(doc.segmentNumber)]
      if (doc.keywords?.length) lines.push(`Keywords: ${doc.keywords.join(', ')}`)
      for (const t of doc.topics || []) {
        lines.push(`- ${t.title}${t.summary ? `: ${t.summary}` : ''}`)
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

export default function KeyTopicsPanel({
  topics = [],
  loading = false,
  error = '',
  title = 'Key Topics',
  subtitle = '',
  emptyMessage = 'Topics will appear as the lecture goes on',
  onClose = null,
  isMobile = false
}) {
  const [query, setQuery] = useState('')
  const [copied, setCopied] = useState(false)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return topics
    return topics.filter((doc) => {
      const inKeywords = (doc.keywords || []).some(k => k.toLowerCase().includes(q))
      const inTopics = (doc.topics || []).some(t =>
        (t.title || '').toLowerCase().includes(q) || (t.summary || '').toLowerCase().includes(q)
      )
      return inKeywords || inTopics
    })
  }, [topics, query])

  const handleCopy = async () => {
    const text = formatTopicsForCopy(filtered)
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      // Clipboard blocked in some non-HTTPS contexts
    }
  }

  return (
    <section
      aria-label={title}
      style={{
        background: 'var(--bg-card)',
        border: '1px solid var(--border-color)',
        borderRadius: 'var(--radius-lg)',
        padding: isMobile ? '16px' : '22px',
        boxShadow: 'var(--shadow-md)',
        marginBottom: '24px'
      }}
    >
      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        marginBottom: '14px'
      }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Sparkles size={18} aria-hidden="true" style={{ color: 'var(--accent)' }} />
            <span>{title}</span>
          </h2>
          {subtitle && (
            <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: 'var(--text-secondary)' }}>{subtitle}</p>
          )}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
          {topics.length > 0 && (
            <button
              type="button"
              onClick={handleCopy}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)',
                color: 'var(--text-primary)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: '1px solid var(--border-color)',
                background: 'transparent',
                color: 'var(--text-secondary)',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Close
            </button>
          )}
        </div>
      </div>

      {topics.length > 0 && (
        <div style={{ position: 'relative', marginBottom: '14px' }}>
          <Search
            size={15}
            aria-hidden="true"
            style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-secondary)' }}
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search keywords or topics..."
            aria-label="Search key topics"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '8px 12px 8px 34px',
              borderRadius: '10px',
              border: '1px solid var(--border-color)',
              background: 'var(--bg-primary)',
              color: 'var(--text-primary)',
              fontSize: '13px'
            }}
          />
        </div>
      )}

      {error ? (
        <div role="alert" style={{ padding: '14px', borderRadius: '10px', background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.3)', color: '#ef4444', fontSize: '13.5px' }}>
          {error}
        </div>
      ) : loading ? (
        <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)' }}>Loading topics…</p>
      ) : filtered.length === 0 ? (
        <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
          {query.trim() ? 'No matching topics found.' : emptyMessage}
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {filtered.map((doc) => (
            <article
              key={`${doc._id || doc.segmentNumber}`}
              style={{
                padding: '14px',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
                background: 'var(--bg-primary)'
              }}
            >
              <div style={{ fontSize: '12px', fontWeight: 700, color: 'var(--accent)', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {segmentLabel(doc.segmentNumber)}
              </div>

              {doc.keywords?.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: doc.topics?.length ? '10px' : 0 }}>
                  {doc.keywords.map((kw, i) => (
                    <span
                      key={`${kw}-${i}`}
                      style={{
                        padding: '3px 9px',
                        borderRadius: '999px',
                        fontSize: '12px',
                        fontWeight: 500,
                        background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                        color: 'var(--text-primary)',
                        border: '1px solid color-mix(in srgb, var(--accent) 24%, transparent)'
                      }}
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              )}

              {doc.topics?.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {doc.topics.map((t, i) => (
                    <div key={`${t.title}-${i}`}>
                      <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--text-primary)' }}>{t.title}</div>
                      {t.summary && (
                        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', marginTop: '2px', lineHeight: 1.45 }}>
                          {t.summary}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
