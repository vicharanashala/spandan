import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import Sidebar from '../components/Sidebar'
import ThemeToggle from '../components/ThemeToggle'
import ProfileDropdown from '../components/ProfileDropdown'
import useIsMobile from '../hooks/useIsMobile'
import { API_URL } from '../config.js'
import { classApi } from '../lib/api'
import { ClipboardList, ChartNoAxesColumn } from 'lucide-react'

const formatDate = (date) => {
  if (!date) return '—'
  const parsed = new Date(date)
  if (Number.isNaN(parsed.getTime())) return '—'
  return new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short', year: 'numeric' }).format(parsed)
}

const formatRank = (rank) => rank == null ? '—' : `#${rank}`

// ---------------------------------------------------------------------------
// Theme-matched line icons
// Every symbol used on this page is an SVG icon so all symbols share the same
// stroke weight, rounded caps and soft tinted-tile treatment used elsewhere in
// the Spandan student app. They inherit `currentColor`, so they follow the
// active light / dark theme automatically.
// ---------------------------------------------------------------------------
const ICON_PATHS = {
  target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" /></>,
  star: <path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z" />,
  pencil: <><path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" /></>,
  checkCircle: <><circle cx="12" cy="12" r="9" /><path d="m8.5 12.2 2.5 2.5 4.6-5" /></>,
  xCircle: <><circle cx="12" cy="12" r="9" /><path d="m9.2 9.2 5.6 5.6" /><path d="m14.8 9.2-5.6 5.6" /></>,
  skip: <><path d="m5 4 10 8-10 8Z" /><path d="M19 5v14" /></>,
  flame: <path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z" />,
  trending: <><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
  trophy: <><path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6" /><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18" /><path d="M4 22h16" /><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22" /><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22" /><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z" /></>,
  zap: <path d="M13 2 3 14h8l-1 8 10-12h-8l1-8Z" />,
  award: <><circle cx="12" cy="8" r="6" /><path d="m15.5 12.9 1.5 9.1-5-3-5 3 1.5-9.1" /></>,
  search: <><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
  refresh: <><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M3 16h5v5" /></>,
  timer: <><path d="M10 2h4" /><path d="m12 14 3-3" /><circle cx="12" cy="14" r="8" /></>,
  calendar: <><rect x="3" y="4.5" width="18" height="16.5" rx="3" /><path d="M16 2.5v4" /><path d="M8 2.5v4" /><path d="M3 10h18" /></>,
  lightbulb: <><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" /><path d="M9 18h6" /><path d="M10 22h4" /></>,
  sparkle: <path d="M12 3 14.2 9.8 21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3Z" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  equal: <><path d="M6 9h12" /><path d="M6 15h12" /></>
}

function UiIcon({ name, size = 20, strokeWidth = 1.9 }) {
  return (
    <svg className={`pj-ui-icon pj-ui-icon--${name}`} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{ display: 'block', flexShrink: 0 }}>
      {ICON_PATHS[name] || null}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Unique symbol (icon tile) backgrounds
// Every symbol on the page is given its own accent colour, so no two symbol
// backgrounds ever repeat. Each accent is mixed with the card colour, so the
// tiles keep working in both light and dark mode.
// The `uid` of a symbol selects its accent from this table.
// ---------------------------------------------------------------------------
const TILE_ACCENTS = {
  'journey-score': '#2563eb',      // blue
  'journey-accuracy': '#7c3aed',   // violet
  'journey-rank': '#c2410c',       // rust
  'journey-speed': '#0891b2',      // cyan
  'streak': '#ea580c',             // orange
  'metric-accuracy': '#4f46e5',    // indigo
  'metric-score': '#9333ea',       // purple
  'metric-attempted': '#0284c7',   // sky
  'metric-correct': '#16a34a',     // green
  'metric-incorrect': '#e11d48',   // rose
  'metric-missed': '#d97706',      // amber
  'milestone': '#db2777',          // pink
  'insights': '#0d9488',            // teal
  'best': '#65a30d',                // olive
  'weakest': '#b45309',             // bronze
  'explorer-week': '#c026d3',      // fuchsia
  'explorer-response': '#059669',  // emerald
  'change-score': '#0ea5e9',       // bright sky
  'change-accuracy': '#0369a1',    // deep sky
  'change-correct': '#84cc16',     // lime
  'change-rank': '#a21caf'         // magenta
}

// Rounded-square tinted tile (same treatment as the sidebar icons in the Spandan student app).
// tone: brand | pos | neg | warn | info  (used when no `uid` is supplied)
// uid:   key of TILE_ACCENTS — gives the symbol its own unique background colour
function IconTile({ name, size = 42, iconSize = 21, tone = 'brand', className = '', uid = null }) {
  const accent = uid ? TILE_ACCENTS[uid] : null
  const style = { width: size, height: size }
  if (accent) {
    // The accent is mixed with the current ink colour, so the symbol stays readable
    // in light mode and in dark mode while keeping its own unique colour.
    style.color = `color-mix(in srgb, ${accent} 80%, var(--pj-ink))`
    style.background = `color-mix(in srgb, ${accent} 13%, var(--pj-card))`
    style.borderColor = `color-mix(in srgb, ${accent} 28%, var(--pj-border))`
  }
  return (
    <span aria-hidden="true" className={`pj-icon-tile pj-icon-icon--${name} pj-icon-tile--${tone}${className ? ` ${className}` : ''} `} style={style}>
      <UiIcon name={name} size={iconSize} />
    </span>
  )
}

// Distinct colours for the three journey charts + the speed/accuracy quadrants,
// so every graph is easy to tell apart at a glance.
const JOURNEY_COLORS = {
  score: '#2563eb',     // blue
  accuracy: '#8b5cf6',  // violet
  rank: '#6366f1'       // indigo (rank ladder rails use podium colours for ranks 1-3)
}

const QUADRANT_COLORS = {
  fastAccurate: '#0d9488', // teal
  slowAccurate: '#6366f1', // indigo
  fastWrong: '#f59e0b',    // amber
  slowWrong: '#e11d48'     // rose
}

function getSessionLabel(point, index, maxLength = 20) {
  const name = String(point?.name || `Session ${index + 1}`)
  return name.length > maxLength ? `${name.slice(0, maxLength - 1)}…` : name
}

function getSessionLabelLines(name) {
  const words = String(name || 'Session').split(/\s+/)
  if (words.length <= 1) return [String(name || 'Session')]
  const midpoint = Math.ceil(words.length / 2)
  return [words.slice(0, midpoint).join(' '), words.slice(midpoint).join(' ')].filter(Boolean)
}

// Wraps a session name into up to `maxLines` short lines so the whole name stays readable
// under each chart column instead of being cut to a few characters.
function wrapSessionLabel(name, maxChars = 12, maxLines = 3) {
  const words = String(name || 'Session').trim().split(/\s+/).filter(Boolean)
  const lines = []
  let current = ''
  for (let word of words) {
    while (word.length > maxChars) {
      if (current) { lines.push(current); current = '' }
      lines.push(word.slice(0, maxChars))
      word = word.slice(maxChars)
    }
    if (!word) continue
    if (!current) current = word
    else if ((`${current} ${word}`).length <= maxChars) current = `${current} ${word}`
    else { lines.push(current); current = word }
  }
  if (current) lines.push(current)
  if (!lines.length) lines.push('Session')
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines)
    const last = kept[maxLines - 1]
    kept[maxLines - 1] = `${last.length >= maxChars ? last.slice(0, maxChars - 1) : last}…`
    return kept
  }
  return lines
}

function SessionAxisLabel({ x, y, point, index, slotWidth }) {
  const maxChars = Math.max(7, Math.floor(slotWidth / 6.4))
  const lines = wrapSessionLabel(point?.name || `Session ${index + 1}`, maxChars, 3)
  return (
    <text x={x} y={y} textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--text-primary)" opacity="0.88">
      {lines.map((line, lineIndex) => <tspan key={lineIndex} x={x} dy={lineIndex === 0 ? 0 : 13}>{line}</tspan>)}
      <title>{point?.name || `Session ${index + 1}`}</title>
    </text>
  )
}

function TrendLine({ points, unit = '%', yLabel = 'Score (%)', color = '#2563eb' }) {
  const cleanPoints = (points || []).filter(point => Number.isFinite(Number(point.value))).slice(-5)
  if (!cleanPoints.length) {
    return <div style={{ minHeight: 280, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>Complete a session to start your journey.</div>
  }

  // Fit the latest five sessions inside the card; labels wrap like Session-to-Session Score Change.
  const width = Math.max(520, cleanPoints.length * 48 + 100)
  const height = 320
  const left = 64
  const right = 10
  const top = 22
  const bottom = 72
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const xAt = index => left + ((index + 0.5) / cleanPoints.length) * plotWidth
  const yAt = value => top + (100 - Math.max(0, Math.min(100, Number(value) || 0))) / 100 * plotHeight
  const path = cleanPoints.map((point, index) => `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(point.value).toFixed(1)}`).join(' ')
  const area = `${path} L ${xAt(cleanPoints.length - 1).toFixed(1)} ${top + plotHeight} L ${xAt(0).toFixed(1)} ${top + plotHeight} Z`

  return (
    <div style={{ minWidth: 0, width: '100%', overflow: 'hidden' }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${yLabel} by session`} style={{ width: '100%', minWidth: 0, height: 'auto', display: 'block' }}>
        {[0, 20, 40, 60, 80, 100].map(tick => {
          const y = yAt(tick)
          return <g key={tick}>
            <line x1={left} y1={y} x2={width - right} y2={y} stroke="var(--border-color)" strokeDasharray="4 5" />
            <text x={left - 10} y={y + 4} textAnchor="end" fontSize="11" fill="var(--text-secondary)">{tick}</text>
          </g>
        })}
        <path d={area} fill={color} opacity="0.12" />
        <path className="trend-line" pathLength="1" d={path} fill="none" stroke={color} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        {cleanPoints.map((point, index) => (
          <g key={`${point.roomId || point.date || point.name}-${index}`}>
            <circle className="trend-point" cx={xAt(index)} cy={yAt(point.value)} r="5" fill="var(--bg-card)" stroke={color} strokeWidth="3">
              <title>{`${point.name || `Session ${index + 1}`}: ${point.value}${unit}`}</title>
            </circle>
            <text x={xAt(index)} y={top + plotHeight + 18} textAnchor="middle" fontSize="10" fill="var(--text-secondary)">{getSessionLabelLines(getSessionLabel(point, index, 24)).map((line, lineIndex) => <tspan key={lineIndex} x={xAt(index)} dy={lineIndex === 0 ? 0 : 12}>{line}</tspan>)}<title>{point.name || `Session ${index + 1}`}</title></text>
          </g>
        ))}
        <line x1={left} y1={top} x2={left} y2={top + plotHeight} stroke="var(--border-color)" />
        <line x1={left} y1={top + plotHeight} x2={width - right} y2={top + plotHeight} stroke="var(--border-color)" />
        <text x={left + plotWidth / 2} y={height - 8} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--text-secondary)">Session name</text>
      </svg>
    </div>
  )
}

function AccuracyBarChart({ points, color = '#8b5cf6' }) {
  const cleanPoints = (points || []).filter(point => Number.isFinite(Number(point.value)))
  if (!cleanPoints.length) {
    return <div style={{ minHeight: 280, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>Accuracy data will appear after a completed session.</div>
  }
  const width = Math.max(520, cleanPoints.length * 48 + 100)
  const height = 330
  const left = 64
  const right = 22
  const top = 22
  const bottom = 82
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const slotWidth = plotWidth / cleanPoints.length
  const average = cleanPoints.reduce((sum, point) => sum + Number(point.value), 0) / cleanPoints.length
  const xAt = index => left + ((index + 0.5) / cleanPoints.length) * plotWidth
  const yAt = value => top + (100 - Math.max(0, Math.min(100, Number(value) || 0))) / 100 * plotHeight
  return (
    <div style={{ minWidth: 0, width: '100%', overflow: 'hidden' }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Accuracy percentage by session, shown as bars with an average accuracy line" style={{ width: '100%', minWidth: 0, height: 'auto', display: 'block' }}>
        <defs>
          <linearGradient id="accuracy-bar-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="1" />
            <stop offset="100%" stopColor={color} stopOpacity="0.55" />
          </linearGradient>
        </defs>
        {[0, 20, 40, 60, 80, 100].map(tick => {
          const y = yAt(tick)
          return <g key={tick}>
            <line x1={left} y1={y} x2={width - right} y2={y} stroke="var(--border-color)" strokeDasharray="4 5" />
            <text x={left - 10} y={y + 4} textAnchor="end" fontSize="12" fill="var(--text-secondary)">{tick}</text>
          </g>
        })}
        {cleanPoints.map((point, index) => {
          const value = Math.max(0, Math.min(100, Number(point.value) || 0))
          const barWidth = Math.min(42, slotWidth * 0.58)
          const y = yAt(value)
          return <g key={`${point.roomId || point.date || point.name}-${index}`}>
            <rect x={xAt(index) - barWidth / 2} y={y} width={barWidth} height={Math.max(1, top + plotHeight - y)} rx="5" fill="url(#accuracy-bar-gradient)">
              <title>{`${point.name || `Session ${index + 1}`}: ${value}% accuracy`}</title>
            </rect>
            <text x={xAt(index)} y={Math.max(12, y - 6)} textAnchor="middle" fontSize="11" fontWeight="800" fill={color}>{Math.round(value)}%</text>
            <SessionAxisLabel x={xAt(index)} y={top + plotHeight + 18} point={point} index={index} slotWidth={slotWidth} />
          </g>
        })}
        <line x1={left} y1={yAt(average)} x2={width - right} y2={yAt(average)} stroke="#6d28d9" strokeWidth="2.5" strokeDasharray="7 5" />
        <text x={width - right - 3} y={Math.max(14, yAt(average) - 9)} textAnchor="end" fontSize="12" fontWeight="800" fill="#6d28d9">Average {Math.round(average)}%</text>
        <line x1={left} y1={top} x2={left} y2={top + plotHeight} stroke="var(--border-color)" />
        <line x1={left} y1={top + plotHeight} x2={width - right} y2={top + plotHeight} stroke="var(--border-color)" />
        <text x="17" y={top + plotHeight / 2} transform={`rotate(-90 17 ${top + plotHeight / 2})`} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">Accuracy (%)</text>
        <text x={left + plotWidth / 2} y={height - 6} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">Session name</text>
      </svg>
    </div>
  )
}

// Podium positions get a metallic marker; every other rank uses the chart colour.
const RANK_TIERS = {
  1: { fill: '#e4aa14', text: '#2b1d00' },
  2: { fill: '#aab5c6', text: '#111827' },
  3: { fill: '#cd8644', text: '#1f1103' }
}

// Rank Journey — "rank ladder".
// Each session is its own row and the marker slides to the right as the rank improves (rank 1 sits at the far
// right of the track). The data, the 1…axisMax scale and the "lower number is better" rule are unchanged — only
// the presentation is different from the line / bar / scatter charts used elsewhere on this page.
function RankJourneyChart({ points, color = '#6366f1' }) {
  const cleanPoints = (points || []).filter(point => Number.isFinite(Number(point.value)) && Number(point.value) > 0)
  if (!cleanPoints.length) {
    return <div style={{ minHeight: 280, display: 'grid', placeItems: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>Rank data will appear when session rankings are available.</div>
  }
  const highestRank = Math.max(1, ...cleanPoints.map(point => Number(point.value)))
  const axisMax = Math.max(5, Math.ceil(highestRank / 5) * 5)
  // 0% = worst end of the scale, 100% = rank 1.
  const standingAt = rank => ((axisMax - Math.max(1, Math.min(axisMax, Number(rank) || 1))) / Math.max(axisMax - 1, 1)) * 100
  const tickValues = [...new Set(Array.from({ length: 6 }, (_, index) => Math.round(1 + ((axisMax - 1) / 5) * index)))]

  return (
    <div className="rl-root">
      <div className="rl-grid" style={{ gridTemplateRows: `repeat(${cleanPoints.length}, minmax(48px, 1fr)) auto` }} role="img" aria-label="Rank by session shown as a ladder. The further right a marker sits, the better the rank; rank 1 is the far right.">
        {cleanPoints.map((point, index) => {
          const rank = Number(point.value)
          const tier = RANK_TIERS[rank] || { fill: color, text: '#ffffff' }
          const name = point.name || `Session ${index + 1}`
          const previousRank = index > 0 ? Number(cleanPoints[index - 1].value) : null
          const moved = previousRank == null ? null : previousRank - rank
          const isLatest = index === cleanPoints.length - 1 && cleanPoints.length > 1
          const deltaTone = moved == null || moved === 0 ? 'flat' : moved > 0 ? 'pos' : 'neg'
          const deltaTitle = moved == null
            ? 'First ranked session in this view'
            : moved === 0
              ? `Same rank as ${cleanPoints[index - 1].name || 'the previous session'}`
              : `${moved > 0 ? 'Moved up' : 'Dropped'} ${Math.abs(moved)} ${Math.abs(moved) === 1 ? 'place' : 'places'} vs ${cleanPoints[index - 1].name || 'the previous session'}`
          const rowKey = `${point.roomId || point.date || point.name}-${index}`
          return (
            <React.Fragment key={rowKey}>
              <div className="rl-name" title={name}>
                <span>{name}</span>
                {isLatest && <em>Latest</em>}
              </div>
              <div className="rl-track" title={`${name}: rank ${rank} (lower is better)`} style={{ '--rl-pos': `${standingAt(rank)}%`, '--rl-tier': tier.fill, '--rl-text': tier.text }}>
                <div className="rl-rail">
                  <span className="rl-fill" />
                  {tickValues.map(tick => <span key={tick} className="rl-tick" style={{ left: `${standingAt(tick)}%` }} />)}
                  <span className="rl-dot">#{rank}</span>
                </div>
              </div>
              <span className={`rl-delta rl-delta--${deltaTone}`} title={deltaTitle}>
                {moved == null ? 'Start' : moved === 0 ? <><UiIcon name="equal" size={11} strokeWidth={2.6} />0</> : <><UiIcon name={moved > 0 ? 'chevronUp' : 'chevronDown'} size={12} strokeWidth={2.8} />{Math.abs(moved)}</>}
              </span>
            </React.Fragment>
          )
        })}
        <div aria-hidden="true" />
        <div className="rl-axis">
          <div className="rl-axis-rail">{tickValues.map(tick => <span key={tick} style={{ left: `${standingAt(tick)}%` }}>{tick}</span>)}</div>
          <div className="rl-axis-note"><span>← Worse</span><span>Rank number</span><span>Better →</span></div>
        </div>
        <div aria-hidden="true" />
      </div>
    </div>
  )
}

function getAttendanceActivity(history) {
  const sessionsByDay = new Map()
  for (const session of (history || []).filter(item => item.attended && item.date)) {
    const date = new Date(session.date)
    if (Number.isNaN(date.getTime())) continue
    date.setHours(0, 0, 0, 0)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    sessionsByDay.set(key, (sessionsByDay.get(key) || 0) + 1)
  }
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const days = []
  for (let offset = 27; offset >= 0; offset--) {
    const date = new Date(today)
    date.setDate(today.getDate() - offset)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const count = sessionsByDay.get(key) || 0
    days.push({ date, count, key, level: count === 0 ? 0 : count === 1 ? 1 : count === 2 ? 2 : 3 })
  }
  let longestStreak = 0
  let streak = 0
  for (const day of days) {
    streak = day.count ? streak + 1 : 0
    longestStreak = Math.max(longestStreak, streak)
  }
  let currentStreak = 0
  let index = days.length - 1
  // Keep a streak alive through today if the last attendance was yesterday.
  if (index >= 0 && days[index].count === 0) index -= 1
  while (index >= 0 && days[index].count > 0) {
    currentStreak += 1
    index -= 1
  }
  const activeDays = days.filter(day => day.count > 0).length
  return { days, currentStreak, longestStreak, activeDays }
}

function AttendanceStreak({ history, isMobile }) {
  const activity = getAttendanceActivity(history)
  const cellColors = ['var(--bg-secondary, #eef2f7)', '#aec3f0', '#4474db', '#0452fb']
  return (
    <div style={{ marginTop: 4 }}>
      <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
        <span id="your-week" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Your Week</span>
        <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
      </div>
    <section className="chart-card attendance-streak" style={{ padding: isMobile ? 16 : 22, marginBottom: 18, background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22 }} aria-label="Session attendance streak">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 180 }}>
          <IconTile name="flame" tone="info" uid="streak" size={54} iconSize={28} /> 
          <div>
            <div style={{ color: 'var(--text-primary)', fontSize: 15, fontWeight: 800 }}>Session Streak</div>
            <div style={{ color: 'var(--pj-brand)', fontSize: 25, lineHeight: 1.2, fontWeight: 900, letterSpacing: '-0.03em' }}>{activity.currentStreak} {activity.currentStreak === 1 ? 'day' : 'days'}</div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 3 }}>{activity.currentStreak ? 'Great consistency—keep your streak going!' : 'Attend sessions regularly to start building your streak.'}</div>
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 11, fontWeight: 700, marginBottom: 8 }}>Last 28 Days</div>
          <div className="streak-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(28, minmax(5px, 1fr))', gap: 4, alignItems: 'center' }}>
            {activity.days.map(day => (
              <span key={day.key} title={`${formatDate(day.date)}: ${day.count} attended ${day.count === 1 ? 'session' : 'sessions'}`} aria-label={`${formatDate(day.date)}: ${day.count} sessions`} style={{ display: 'block', aspectRatio: '1', minWidth: 5, borderRadius: 3, background: cellColors[day.level], outline: day.count ? '1px solid rgba(22,163,74,.12)' : '1px solid var(--border-color)' }} />
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--text-secondary)', fontSize: 10, marginTop: 6 }}><span>28 days ago</span><span>Today</span></div>
        </div>
        <div style={{ display: 'flex', gap: 22, alignItems: 'center', paddingLeft: isMobile ? 0 : 18, borderLeft: isMobile ? 'none' : '1px solid var(--border-color)' }}>
          <div><div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Longest in 28 days</div><strong style={{ display: 'block', color: 'var(--text-primary)', fontSize: 21, marginTop: 4 }}>{activity.longestStreak} days</strong></div>
          <div><div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Active days</div><strong style={{ display: 'block', color: 'var(--text-primary)', fontSize: 21, marginTop: 4 }}>{activity.activeDays}/28</strong></div>
        </div>
      </div>
    </section>
    </div>
  )
}

function PerformanceMetric({ label, value, caption, icon, tone = 'brand', uid = null }) {
  const isMissedQuestionsCard = label === 'Missed Questions'
  return (
    <div className={`performance-metric${isMissedQuestionsCard ? ' performance-metric--missed' : ''}`} style={{
      background: 'var(--bg-card)',
      border: '1px solid var(--border-color)',
      borderRadius: '18px',
      padding: '20px',
      boxShadow: 'var(--shadow-sm, 0 1px 3px rgba(0,0,0,0.06))',
      minWidth: 0
    }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <span style={{ color: 'var(--text-secondary)', fontSize: 13, fontWeight: 600 }}>{label}</span>
        <IconTile name={icon} tone={tone} uid={uid} size={42} iconSize={21} className="metric-icon" />
      </div>
      <div style={{ marginTop: 10, fontSize: 30, lineHeight: 1.1, fontWeight: 800, color: 'var(--text-primary)', letterSpacing: '-0.03em' }}>{value}</div>
      <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-secondary)' }}>{caption}</div>
    </div>
  )
}

function NextAccuracyMilestone({ history, isMobile }) {
  const attended = (history || []).filter(session => session?.attended)
  const previousSessions = attended.slice(-6, -3)
  const recentSessions = attended.slice(-3)

  const calculateAccuracy = (sessions) => {
    const attempted = sessions.reduce((total, session) => total + (Number(session.attemptedQuestions) || 0), 0)
    const correct = sessions.reduce((total, session) => total + (Number(session.correctAnswers) || 0), 0)
    return attempted > 0 ? Math.round((correct / attempted) * 100) : null
  }

  const baselineAccuracy = calculateAccuracy(previousSessions)
  const recentAccuracy = calculateAccuracy(recentSessions)

  if (recentAccuracy == null) {
    return (
      <section className="chart-card" style={{ padding: isMobile ? 16 : 22, background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, boxShadow: 'var(--shadow-md)', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center' }} aria-label="Next accuracy milestone">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <IconTile name="target" tone="pos" uid="milestone" size={42} iconSize={21} />
          <div><h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 18 }}>Next Accuracy Milestone</h2><p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>Your next accuracy target</p></div>
        </div>
        <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.6 }}>Your accuracy goal will appear after you answer questions in a completed live session.</p>
      </section>
    )
  }

  const hasComparison = baselineAccuracy != null
  const targetBase = hasComparison ? baselineAccuracy : recentAccuracy
  const targetAccuracy = Math.min(100, targetBase + 5)
  const goalRange = targetAccuracy - targetBase
  const progress = hasComparison
    ? (goalRange <= 0
        ? (recentAccuracy >= targetAccuracy ? 100 : 0)
        : Math.max(0, Math.min(100, Math.round(((recentAccuracy - targetBase) / goalRange) * 100))))
    : null
  const goalReached = hasComparison && recentAccuracy >= targetAccuracy
  const difference = recentAccuracy - (baselineAccuracy ?? recentAccuracy)

  return (
    <section className="chart-card" style={{ padding: isMobile ? 16 : 22, background: 'linear-gradient(145deg, rgba(22,163,74,.07), var(--bg-card) 66%)', border: '1px solid var(--border-color)', borderRadius: 22, boxShadow: 'var(--shadow-md)', minWidth: 0, display: 'flex', flexDirection: 'column' }} aria-label="Next accuracy milestone">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
        <IconTile name="target" tone="pos" uid="milestone" size={42} iconSize={21} />
        <div>
          <h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 18 }}>Next Accuracy Milestone</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>A personal target calculated from session data</p>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10, marginBottom: 12 }}>
        <div>
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginBottom: 4 }}>Next target</div>
          <div style={{ color: 'var(--pj-pos)', fontSize: 38, lineHeight: 1, fontWeight: 900, letterSpacing: '-0.04em' }}>{targetAccuracy}%</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginBottom: 4 }}>Recent accuracy</div>
          <div style={{ color: 'var(--text-primary)', fontSize: 24, fontWeight: 850 }}>{recentAccuracy}%</div>
        </div>
      </div>

      {hasComparison ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 7 }}>
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>Progress toward target</span>
            <strong style={{ color: goalReached ? 'var(--pj-pos)' : 'var(--text-primary)', fontSize: 12 }}>{goalReached ? 'Goal reached' : `${progress}%`}</strong>
          </div>
          <div role="progressbar" aria-label="Progress toward next accuracy milestone" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} style={{ height: 10, borderRadius: 999, overflow: 'hidden', background: 'var(--bg-secondary, #e5e7eb)' }}>
            <div style={{ height: '100%', width: `${progress}%`, borderRadius: 999, background: goalReached ? '#16a34a' : 'linear-gradient(90deg, #22c55e, #0d9488)', transition: 'width .3s ease' }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 8, color: 'var(--text-secondary)', fontSize: 11 }}>
            <span>Baseline: {baselineAccuracy}%</span>
            <span>Target: {targetAccuracy}%</span>
          </div>
          <div style={{ marginTop: 14, borderRadius: 12, padding: 11, background: 'rgba(22,163,74,.08)', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
            {goalReached
              ? `You have reached the target based on the previous ${previousSessions.length} attended ${previousSessions.length === 1 ? 'session' : 'sessions'}. Keep up the consistency in your next live sessions.`
              : difference > 0
                ? `Your latest ${recentSessions.length} attended sessions are ${difference} percentage point${difference === 1 ? '' : 's'} above the previous baseline. Keep checking each option carefully to reach the target.`
                : `Aim to improve by up to 5 percentage points from the previous-session baseline. Read each question and its options carefully before submitting.`}
          </div>
        </>
      ) : (
        <>
          <div style={{ height: 10, borderRadius: 999, background: 'var(--bg-secondary, #e5e7eb)', overflow: 'hidden' }}>
            <div style={{ width: '0%', height: '100%', borderRadius: 999, background: '#16a34a' }} />
          </div>
          <div style={{ marginTop: 12, borderRadius: 12, padding: 11, background: 'rgba(22,163,74,.08)', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
            Your starting accuracy is based on your latest {recentSessions.length} attended {recentSessions.length === 1 ? 'session' : 'sessions'}. The target is set 5 percentage points higher (up to 100%). Complete more sessions to compare against a previous baseline and calculate meaningful progress.
          </div>
        </>
      )}
    </section>
  )
}

function EmptyState({ onJoin }) {
  return (
    <div className="journey-empty" style={{
      background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22,
      padding: 36, textAlign: 'center', boxShadow: 'var(--shadow-md)'
    }}>
      <div className="empty-icon" style={{ marginBottom: 12, color: 'var(--pj-icon)' }}><UiIcon name="trending" size={36} /></div>
      <h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 22 }}>Your performance journey starts here</h2>
      <p style={{ margin: '10px auto 20px', maxWidth: 520, color: 'var(--text-secondary)', lineHeight: 1.6, fontSize: 14 }}>
        Finish a Spandan live session and this page will automatically build your long-term performance history.
      </p>
      <button className="empty-join-btn" onClick={onJoin} style={{
        border: 'none', borderRadius: 12, padding: '11px 18px', background: 'var(--accent-gradient)', color: '#fff',
        fontWeight: 700, cursor: 'pointer', fontSize: 14
      }}>Join a Session</button>
    </div>
  )
}

function buildAnsweringInsights(summary, sessions, questionTypes) {
  const strengths = []
  const improvements = []
  const keyInsights = []
  const validTypes = questionTypes
    .filter(item => Number(item.attempted) >= 5 && Number.isFinite(Number(item.accuracy)))
    .map(item => ({ ...item, attempted: Number(item.attempted), accuracy: Number(item.accuracy) }))
  const overallAccuracy = Number(summary?.overallAccuracy) || 0
  const totalQuestions = Number(summary?.totalQuestions) || 0
  const missedQuestions = Number(summary?.missedQuestions) || 0
  const attemptedQuestions = Number(summary?.attemptedQuestions) || 0
  const missedRate = totalQuestions > 0 ? missedQuestions / totalQuestions * 100 : 0

  // Prefer a well-supported question type that performs above the student's overall accuracy.
  const strongestType = [...validTypes].sort((a, b) => b.accuracy - a.accuracy || b.attempted - a.attempted)[0]
  if (strongestType && (strongestType.accuracy >= 70 || strongestType.accuracy >= overallAccuracy + 5)) {
    strengths.push({
      title: 'Strong question type',
      text: `Keep up your ${strongestType.label} performance.`
    })
  }

  // Use overall accuracy as a second evidence-based strength when type-level data isn't decisive.
  if (overallAccuracy >= 70 && attemptedQuestions >= 5 && strengths.length < 2) {
    strengths.push({
      title: 'Good overall accuracy',
      text: 'Keep checking answers before submitting.'
    })
  }
  if (missedRate < 5 && totalQuestions >= 10 && strengths.length < 2) {
    strengths.push({
      title: 'Consistent participation',
      text: 'Keep participating in every poll.'
    })
  }

  const weakestType = [...validTypes].sort((a, b) => a.accuracy - b.accuracy || b.attempted - a.attempted)[0]
  if (weakestType && (weakestType.accuracy < 65 || weakestType.accuracy <= overallAccuracy - 10)) {
    improvements.push({
      title: 'Question type to practise',
      text: `Practise ${weakestType.label} questions more carefully.`
    })
  }
  if (totalQuestions > 0 && missedRate >= 10) {
    improvements.push({
      title: 'Unanswered questions',
      text: 'Answer every question before time ends.'
    })
  }
  if (!improvements.length && attemptedQuestions >= 5 && overallAccuracy < 60) {
    improvements.push({
      title: 'Overall accuracy to improve',
      text: 'Read carefully before choosing answers.'
    })
  }

  // Avoid duplicating the latest-session change as both a Strength and a Key Insight.
  if (sessions.length >= 4) {
    const windowSize = Math.min(3, Math.floor(sessions.length / 2))
    const previousWindow = sessions.slice(-2 * windowSize, -windowSize)
    const recentWindow = sessions.slice(-windowSize)
    const weightedAccuracy = items => {
      const attempted = items.reduce((sum, item) => sum + (Number(item.attemptedQuestions) || 0), 0)
      const correct = items.reduce((sum, item) => sum + (Number(item.correctAnswers) || 0), 0)
      return attempted > 0 ? Math.round(correct / attempted * 100) : null
    }
    const before = weightedAccuracy(previousWindow)
    const now = weightedAccuracy(recentWindow)
    if (before != null && now != null) {
      const change = now - before
      keyInsights.push({
        title: change >= 5 ? 'Long-term progress' : change <= -5 ? 'Long-term trend to review' : 'Long-term accuracy is steady',
        text: change >= 5 ? 'Recent sessions show clear progress.' : change <= -5 ? 'Recent accuracy needs attention.' : 'Your accuracy remains consistent.'
      })
    }
  }

  if (keyInsights.length < 2 && sessions.length >= 2) {
    const latest = sessions[sessions.length - 1]
    const previous = sessions[sessions.length - 2]
    const change = Number(latest.accuracy) - Number(previous.accuracy)
    keyInsights.push({
      title: change >= 5 ? 'Recent accuracy improved' : change <= -5 ? 'Recent accuracy declined' : 'Recent accuracy is steady',
      text: change >= 5 ? 'Your latest session improved.' : change <= -5 ? 'Your latest session declined.' : 'Your latest session stayed steady.'
    })
  }

  if (!strengths.length) strengths.push({
    title: 'Strengths still emerging',
    text: validTypes.length
      ? `Keep practising ${strongestType.label} questions.`
      : 'Complete more sessions to find strengths.'
  })
  if (!improvements.length) improvements.push({
    title: 'No major concern detected',
    text: validTypes.length || attemptedQuestions >= 5
      ? 'Keep checking questions carefully.'
      : 'Answer more questions to identify focus areas.'
  })
  if (!keyInsights.length) keyInsights.push({
    title: 'More sessions needed for trends',
    text: 'Complete more sessions to reveal trends.'
  })

  return { strengths: strengths.slice(0, 2), improvements: improvements.slice(0, 2), keyInsights: keyInsights.slice(0, 2) }
}

// Compact, full-width performance insight rows. Insight-generation logic remains unchanged.
function InsightsCard({ improvements, keyInsights, isMobile }) {
  const groups = [
    { key: 'improve', label: 'Improve', icon: 'target', tone: 'warn', items: improvements },
    { key: 'insights', label: 'Insight', icon: 'sparkle', tone: 'info', items: keyInsights }
  ]
  // Each insight row gets its own tone so no two symbol badges share a background.
  const rowTones = {
    improve: ['#a16207', '#c2410c'],
    insights: ['#6257e8', '#7e22ce']
  }
  return (
    <div className="chart-card insight-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, padding: isMobile ? 16 : 22, minWidth: 0, boxShadow: 'var(--shadow-md)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 18 }}>
        <IconTile name="lightbulb" uid="insights" size={42} iconSize={21} />
        <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 17, fontWeight: 800, letterSpacing: '-0.02em' }}>Areas to Improve &amp; Key Insights</h3>
      </div>
      <div className="insight-rows">
        {groups.flatMap(group => group.items.map((item, index) => (
          <div
            key={`${group.key}-${item.title}-${index}`}
            className={`insight-row insight-row--${group.tone}`}
            style={{ '--insight-tone': rowTones[group.key][index % rowTones[group.key].length] }}
            title={`${item.title}: ${item.text}`}
            tabIndex={0}
          >
            <span className="insight-row-tag">
              <UiIcon name={group.icon} size={14} strokeWidth={2.1} />
              <span>{group.label}</span>
            </span>
            <span className="insight-row-copy">
              <strong>{item.title}</strong>
              <span className="insight-row-dash"> — </span>
              <span className="insight-row-description">{item.text}</span>
            </span>
          </div>
        )))}
      </div>
    </div>
  )
}

function AnsweringPatternSection({ summary, history, answeringPattern, isMobile }) {
  const attended = useMemo(() => (history || []).filter(item => item.attended), [history])
  const recentSessions = useMemo(() => attended.slice(-5), [attended])
  const typeLabels = { TF: 'True / False', MCQ: 'Single Answer (MCQ)', MSQ: 'Multiple Select (MSQ)' }
  const shortTypeLabels = { TF: 'True / False', MCQ: 'MCQ', MSQ: 'MSQ' }
  const questionTypes = useMemo(() => (['MCQ', 'MSQ', 'TF']).map(type => {
    const existing = (answeringPattern?.questionTypes || []).find(item => String(item.type).toUpperCase() === type)
    return {
      type,
      label: typeLabels[type],
      shortLabel: shortTypeLabels[type],
      attempted: Number(existing?.attempted) || 0,
      correct: Number(existing?.correct) || 0,
      incorrect: Number(existing?.incorrect) || Math.max(0, (Number(existing?.attempted) || 0) - (Number(existing?.correct) || 0)),
      accuracy: Number(existing?.accuracy) || 0,
      available: Boolean(existing && Number(existing.attempted) > 0)
    }
  }), [answeringPattern])
  const insights = useMemo(() => buildAnsweringInsights(summary, attended, questionTypes), [summary, attended, questionTypes])
  const cardStyle = {
    background: 'var(--bg-card)', border: '1px solid var(--border-color)',
    borderRadius: 22, padding: isMobile ? 16 : 22, minWidth: 0, boxShadow: 'var(--shadow-md)'
  }

  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, margin: '24px 0 14px' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
          <span id="answering-pattern" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Answering Pattern</span>
          <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
        </div>
        </div>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Last {Math.min(5, attended.length)} attended sessions shown in the chart</span>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 16, marginBottom: 16 }}>
        {/* Answers per Session: horizontal stacked bars */}
        <div className="chart-card" style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                <div className="pj-answer-session-icon" style={{ width: 38, height: 38, borderRadius: 12, background: 'color-mix(in srgb, #0f766e 13%, var(--pj-card))', border: '1px solid color-mix(in srgb, #0f766e 28%, var(--pj-border))', color: 'color-mix(in srgb, #0f766e 80%, var(--pj-ink))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><ClipboardList size={20} /></div>
                <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 17, fontWeight: 800 }}>
                  Answers per Session
                </h3>
              </div>
              <p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>Correct, incorrect and unanswered questions across your latest sessions</p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 11, color: 'var(--text-secondary)' }}>
              {[['Correct', '#0d9488'], ['Incorrect', '#f97316'], ['Unanswered', '#6366f1']].map(([label, color]) => (
                <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 3, background: color }} />{label}
                </span>
              ))}
            </div>
          </div>

          {recentSessions.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 20 }}>Attend a completed session to see this graph.</p>
          ) : (() => {
            const sessionValues = recentSessions.map((session, index) => {
              const correctCount = Number(session.correctAnswers) || 0
              const incorrectCount = Number(session.incorrectAnswers) || 0
              const unansweredCount = Number(session.missedQuestions) || 0
              const total = correctCount + incorrectCount + unansweredCount
              return { session, index, correctCount, incorrectCount, unansweredCount, total }
            })
            const maxCount = Math.max(1, ...sessionValues.map(item => item.total))
            const axisMax = Math.max(5, Math.ceil(maxCount / 5) * 5)
            const tickCount = 5
            const ticks = Array.from({ length: tickCount + 1 }, (_, index) => Math.round((axisMax / tickCount) * index))

            return (
              <div style={{ marginTop: 20, display: 'grid', gap: 13 }}>
                {sessionValues.map(({ session, index, correctCount, incorrectCount, unansweredCount, total }) => (
                  <div key={session.roomId || `${session.name}-${index}`} style={{ display: 'grid', gridTemplateColumns: 'minmax(76px, 27%) minmax(0, 1fr) 42px', alignItems: 'center', gap: 9 }}>
                    <div title={session.name || `Session ${index + 1}`} style={{ minWidth: 0, color: 'var(--text-primary)', fontSize: 11, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {session.name || `Session ${index + 1}`}
                    </div>
                    <div title={`${correctCount} correct, ${incorrectCount} incorrect, ${unansweredCount} unanswered`} style={{ position: 'relative', height: 30, minWidth: 0, overflow: 'hidden', borderRadius: 9, background: 'color-mix(in srgb, var(--pj-ink) 6%, var(--pj-card))', border: '1px solid color-mix(in srgb, var(--pj-ink) 10%, var(--pj-border))' }}>
                      <div aria-hidden="true" style={{ position: 'absolute', inset: 0, pointerEvents: 'none', background: `repeating-linear-gradient(to right, transparent 0, transparent calc(20% - 1px), color-mix(in srgb, var(--text-primary) 14%, transparent) calc(20% - 1px), color-mix(in srgb, var(--text-primary) 14%, transparent) 20%)` }} />
                      <div style={{ position: 'relative', zIndex: 1, display: 'flex', height: '100%', width: `${Math.min(100, (total / axisMax) * 100)}%`, minWidth: total > 0 ? 2 : 0, overflow: 'hidden', borderRadius: 9 }}>
                        {[
                          { value: correctCount, color: '#0d9488' },
                          { value: incorrectCount, color: '#f97316' },
                          { value: unansweredCount, color: '#6366f1' }
                        ].map((part, partIndex) => part.value > 0 ? (
                          <span key={partIndex} style={{ flex: `${part.value} 1 0`, minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: part.color, color: '#ffffff', fontSize: 10, fontWeight: 800 }}>
                            {part.value}
                          </span>
                        ) : null)}
                      </div>
                    </div>
                    <div style={{ textAlign: 'right', color: 'var(--text-primary)', fontSize: 12, fontWeight: 800 }}>{total}</div>
                  </div>
                ))}

                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(76px, 27%) minmax(0, 1fr) 42px', gap: 9, alignItems: 'start', marginTop: -3 }}>
                  <span />
                  <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', fontSize: 10 }}>
                    {ticks.map((tick, index) => <span key={`${tick}-${index}`}>{tick}</span>)}
                  </div>
                  <span />
                </div>
                <div style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 700, marginTop: -4 }}>Number of questions</div>
              </div>
            )
          })()}
        </div>

        {/* Question Type Performance: horizontal accuracy bars */}
        <div className="chart-card" style={cardStyle}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <div className="pj-question-type-icon" style={{ width: 38, height: 38, borderRadius: 12, background: 'color-mix(in srgb, #7e22ce 13%, var(--pj-card))', border: '1px solid color-mix(in srgb, #7e22ce 28%, var(--pj-border))', color: 'color-mix(in srgb, #7e22ce 80%, var(--pj-ink))', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><ChartNoAxesColumn size={20} /></div>
            <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 17, fontWeight: 800 }}>
              Question Type Performance
            </h3>
          </div>
          <p style={{ margin: '5px 0 18px', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.5 }}>
            Accuracy comparison across MCQ, MSQ and True / False questions
          </p>
          <div style={{ display: 'grid', gap: 16 }}>
            {questionTypes.map(item => {
              const typeColor = item.type === 'MCQ' ? '#6366f1' : item.type === 'MSQ' ? '#0d9488' : '#d97706'
              const accuracy = item.available ? Math.max(0, Math.min(100, Number(item.accuracy) || 0)) : 0
              return (
                <div key={item.type}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 7, fontSize: 12 }}>
                    <strong style={{ color: 'var(--text-primary)' }}>{item.shortLabel}</strong>
                    <span style={{ color: 'var(--text-secondary)', textAlign: 'right' }}>
                      {item.available ? `${accuracy}% accuracy · ${item.attempted} attempted` : 'No data yet'}
                    </span>
                  </div>
                  <div
                    style={{
                      height: 10,
                      borderRadius: 999,
                      overflow: 'hidden',
                      background: 'var(--bg-secondary, #e5e7eb)',
                      border: '1px solid var(--border-color)'
                    }}
                    role="progressbar"
                    aria-label={`${item.shortLabel} accuracy`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={accuracy}
                  >
                    <div
                      style={{
                        width: `${accuracy}%`,
                        height: '100%',
                        borderRadius: 999,
                        background: typeColor,
                        transition: 'width .3s ease'
                      }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </div>

      <div style={{ margin: '24px 0 14px' }}>
        <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
          <span id="performance-insights" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Performance Insights</span>
          <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
        </div>
      </div>
      <InsightsCard improvements={insights.improvements} keyInsights={insights.keyInsights} isMobile={isMobile} />
    </div>
  )
}

function PerformanceHighlights({ best, weakest, history, isMobile, navigate, embedded, selectedClassId, embeddedClassId }) {
  // These were previously referenced without being defined in this component, which would throw on click.
  const location = useLocation()
  const routeClassId = location.pathname.match(/^\/student\/classes\/([^/]+)/)?.[1]
  const queryClassId = new URLSearchParams(location.search).get('classId')
  const highlightItems = [
    { label: 'Best Performance', description: 'Your highest-scoring attended session', item: best, icon: 'award', tone: 'pos', uid: 'best', color: 'var(--pj-pos)', sideColor: 'var(--pj-brand)' },
    { label: 'Weakest Performance', description: 'A session worth reviewing', item: weakest, icon: 'search', tone: 'warn', uid: 'weakest', color: 'var(--pj-warn)', sideColor: 'var(--pj-brand)' }
  ]
  return (
    <section style={{ marginTop: 20 }}>
      <div style={{ marginBottom: 13 }}>
        <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
          <span id="best-weakest-performance" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Best & Weakest Performance</span>
          <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 14 }}>
        {highlightItems.map(({ label, description, item, icon, tone, uid, color, sideColor }) => {
          const relatedSession = item?.roomId ? history.find(session => String(session.roomId) === String(item.roomId)) : null
          return (
            <div className="chart-card highlight-card" key={label} style={{ position: 'relative', padding: isMobile ? 17 : 22, background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 20, minWidth: 0, overflow: 'hidden' }}>
              <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, background: sideColor || color }} />
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
                <IconTile name={icon} tone={tone} uid={uid} size={44} iconSize={22} />
                <div style={{ minWidth: 0 }}>
                  <h3 style={{ margin: 0, color, fontSize: 16, fontWeight: 850 }}>{label}</h3>
                  <p style={{ margin: '4px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>{description}</p>
                </div>
              </div>
              {item ? <>
                <div style={{ color: 'var(--text-primary)', fontSize: 17, fontWeight: 850, lineHeight: 1.35, overflowWrap: 'anywhere' }}>{item.name || 'Untitled session'}</div>
                <div style={{ color: 'var(--text-secondary)', fontSize: 12, marginTop: 4 }}>{relatedSession?.date ? formatDate(relatedSession.date) : 'Completed session'}</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, marginTop: 17 }}>
                  <div style={{ borderRadius: 12, padding: 11, background: 'color-mix(in srgb, var(--pj-brand) 10%, var(--pj-card))', border: '1px solid color-mix(in srgb, var(--pj-brand) 18%, var(--pj-border))' }}><div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Score</div><strong style={{ display: 'block', color, fontSize: 20, marginTop: 3 }}>{Number(item.score) || 0}%</strong></div>
                  <div style={{ borderRadius: 12, padding: 11, background: 'color-mix(in srgb, var(--pj-brand) 10%, var(--pj-card))', border: '1px solid color-mix(in srgb, var(--pj-brand) 18%, var(--pj-border))' }}><div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Accuracy</div><strong style={{ display: 'block', color: 'var(--text-primary)', fontSize: 20, marginTop: 3 }}>{Number(item.accuracy) || 0}%</strong></div>
                  <div style={{ borderRadius: 12, padding: 11, background: 'color-mix(in srgb, var(--pj-brand) 10%, var(--pj-card))', border: '1px solid color-mix(in srgb, var(--pj-brand) 18%, var(--pj-border))' }}><div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Rank</div><strong style={{ display: 'block', color: 'var(--text-primary)', fontSize: 20, marginTop: 3 }}>{formatRank(item.rank)}</strong></div>
                </div>
                {item.roomId && <button type="button" className="session-view-button" style={{ marginTop: 14 }} onClick={() => {
                  const currentClassId = embeddedClassId || routeClassId || queryClassId || location.state?.classId || (selectedClassId !== 'all' ? selectedClassId : null)
                  const returnTo = currentClassId && currentClassId !== 'all'
                    ? `/student/classes/${currentClassId}`
                    : location.pathname
                  navigate(`/student/room/${item.roomId}/results`, { state: { from: 'performance', classId: currentClassId, returnTo } })
                }}><UiIcon name="eye" size={14} />View session details</button>}
              </> : <p style={{ color: 'var(--text-secondary)', fontSize: 13, margin: 0 }}>This insight will appear when enough completed-session data is available.</p>}
            </div>
          )
        })}
      </div>
    </section>
  )
}

function RecentChangeIcon({ type }) {
  const paths = {
    score: <><path d="M4 19V5" /><path d="M4 19h16" /><path d="m7 14 4-4 3 2 5-6" /></>,
    accuracy: <><circle cx="12" cy="12" r="8.5" /><path d="m8.5 12 2.2 2.2 4.8-5" /></>,
    correct: <><path d="m5 12 4 4L19 6" /></>,
    rank: <><path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9Z" /></>
  }
  return <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[type]}</svg>
}

function RecentChangesSection({ history, recent, isMobile }) {
  const latest = history[history.length - 1] || null
  const previous = history[history.length - 2] || null
  const correctChange = latest && previous ? Number(latest.correctAnswers || 0) - Number(previous.correctAnswers || 0) : null
  const metrics = [
    { label: 'Score', value: recent?.scoreChange ?? (latest && previous ? latest.score - previous.score : null), unit: ' pts', detail: latest && previous ? `${previous.score}% → ${latest.score}%` : 'Need two sessions', icon: 'score', tile: 'change-score', tone: (recent?.scoreChange ?? (latest && previous ? latest.score - previous.score : 0)) >= 0 ? 'positive' : 'negative' },
    { label: 'Accuracy', value: recent?.accuracyChange ?? (latest && previous ? latest.accuracy - previous.accuracy : null), unit: ' pp', detail: latest && previous ? `${previous.accuracy}% → ${latest.accuracy}%` : 'Need two sessions', icon: 'accuracy', tile: 'change-accuracy', tone: (recent?.accuracyChange ?? (latest && previous ? latest.accuracy - previous.accuracy : 0)) >= 0 ? 'positive' : 'negative' },
    { label: 'Correct Answers', value: correctChange, unit: ' answers', detail: latest && previous ? `${previous.correctAnswers || 0} → ${latest.correctAnswers || 0}` : 'Need two sessions', icon: 'correct', tile: 'change-correct', tone: (correctChange ?? 0) >= 0 ? 'positive' : 'negative' },
    { label: 'Rank Improvement', value: recent?.rankChange ?? (latest && previous && latest.rank != null && previous.rank != null ? previous.rank - latest.rank : null), unit: ' places', detail: latest && previous ? `${formatRank(previous.rank)} → ${formatRank(latest.rank)}` : 'Need two sessions', icon: 'rank', tile: 'change-rank', tone: (recent?.rankChange ?? (latest && previous && latest.rank != null && previous.rank != null ? previous.rank - latest.rank : 0)) >= 0 ? 'positive' : 'negative' }
  ]
  return (
    <section style={{ marginTop: 22, marginBottom: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
            <span id="recent-changes" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Recent Changes</span>
            <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
          </div>
        </div>
        <span style={{ borderRadius: 999, padding: '6px 10px', background: 'var(--bg-secondary, rgba(127,127,127,.06))', color: 'var(--text-secondary)', fontSize: 11, fontWeight: 750 }}>Latest vs previous</span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, minmax(0, 1fr))', gap: 13 }}>
        {metrics.map(metric => {
          const positive = metric.tone === 'positive'
          const neutral = metric.value === 0
          const statusLabel = metric.value == null ? 'Not enough data' : neutral ? 'No change' : positive ? 'Improved' : 'Decreased'
          const accent = metric.value == null || neutral ? 'var(--pj-neutral)' : positive ? 'var(--pj-pos)' : 'var(--pj-neg)'
          // Each symbol tile keeps its own unique background colour.
          const tileAccent = TILE_ACCENTS[metric.tile]
          const valueText = metric.value == null ? '—' : `${metric.value > 0 ? '+' : ''}${metric.value}${metric.unit}`
          return <div className="change-card" key={metric.label} style={{ padding: isMobile ? 14 : 18, background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 19, minWidth: 0, boxShadow: 'var(--shadow-sm, 0 1px 3px rgba(0,0,0,.05))' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 15 }}>
              <span aria-hidden="true" className="pj-icon-tile" style={{ width: 40, height: 40, color: `color-mix(in srgb, ${tileAccent} 80%, var(--pj-ink))`, background: `color-mix(in srgb, ${tileAccent} 13%, var(--pj-card))`, borderColor: `color-mix(in srgb, ${tileAccent} 28%, var(--pj-border))` }}><RecentChangeIcon type={metric.icon} /></span>
              <span style={{ fontSize: 10, fontWeight: 800, borderRadius: 999, padding: '5px 7px', color: accent, background: `color-mix(in srgb, ${accent} 12%, transparent)`, whiteSpace: 'nowrap' }}>{statusLabel}</span>
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 12, fontWeight: 750 }}>{metric.label}</div>
            <div style={{ color: accent, fontSize: isMobile ? 19 : 23, fontWeight: 900, letterSpacing: '-0.03em', lineHeight: 1.2, marginTop: 5, overflowWrap: 'anywhere' }}>{valueText}</div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 11, fontWeight: 700, marginTop: 9, paddingTop: 9, borderTop: '1px solid var(--border-color)' }}>{metric.detail}</div>
          </div>
        })}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------------------
// Added analytics helpers
// Kept separate from the dashboard sections so the original charts, data
// calculations, navigation and session history remain untouched.
// ---------------------------------------------------------------------------

function AddedAnalyticsCard({ title, children, isMobile, compact = false, className = '', uid = null }) {
  return (
    <section className={`chart-card ${className}`} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: compact ? 18 : 22, padding: compact ? (isMobile ? 12 : 15) : (isMobile ? 16 : 22), boxShadow: 'var(--shadow-md)', minWidth: 0, height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: compact ? 10 : 12, marginBottom: compact ? 9 : 14 }}>
        <IconTile name="trending" uid={uid} size={compact ? 36 : 42} iconSize={compact ? 18 : 21} />
        <div style={{ minWidth: 0 }}>
          <h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: compact ? 16 : 18, fontWeight: 850 }}>{title}</h2>
        </div>
      </div>
      {children}
    </section>
  )
}

function getSessionAccuracyValue(session) {
  const attempted = Number(session?.attemptedQuestions) || (Number(session?.correctAnswers || 0) + Number(session?.incorrectAnswers || 0))
  const correct = Number(session?.correctAnswers) || 0
  if (attempted > 0) return (correct / attempted) * 100
  if (session?.accuracy == null || session.accuracy === '') return null
  const accuracy = Number(session.accuracy)
  return Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 100 ? accuracy : null
}

function getSessionAverageResponseSeconds(session) {
  const secondsCandidates = [
    session?.averageResponseTimeSeconds,
    session?.avgResponseTimeSeconds,
    session?.meanResponseTimeSeconds,
    session?.averageResponseTime,
    session?.avgResponseTime,
    session?.responseStats?.averageResponseTimeSeconds,
    session?.responseStats?.averageResponseTime,
    session?.answeringPattern?.averageResponseTimeSeconds,
    session?.answeringPattern?.averageResponseTime,
    session?.timing?.averageResponseTimeSeconds,
    session?.timing?.averageResponseTime
  ]
  for (const candidate of secondsCandidates) {
    if (candidate != null && candidate !== '' && Number.isFinite(Number(candidate)) && Number(candidate) >= 0) return Number(candidate)
  }
  const milliseconds = Number(session?.averageResponseTimeMs ?? session?.avgResponseTimeMs)
  if (Number.isFinite(milliseconds) && milliseconds >= 0) return milliseconds / 1000
  return null
}

function getParticipantCount(session) {
  const candidates = [
    session?.participantCount,
    session?.totalParticipants,
    session?.participantsCount,
    session?.rankedParticipants,
    session?.rankedParticipantCount,
    session?.totalStudents,
    session?.attendeeCount,
    session?.participantTotal,
    session?.leaderboardCount,
    session?.participantStats?.total,
    session?.ranking?.participantCount,
    session?.ranking?.totalParticipants
  ]
  for (const candidate of candidates) {
    const number = Number(candidate)
    if (candidate != null && candidate !== '' && Number.isFinite(number) && number > 1) return Math.floor(number)
  }
  if (Array.isArray(session?.participants) && session.participants.length > 1) return session.participants.length
  return null
}

function AdvancedChartEmpty({ children }) {
  return <div style={{ minHeight: 150, display: 'grid', placeItems: 'center', textAlign: 'center', padding: 16, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.65 }}>{children}</div>
}

// Speed vs Accuracy: one numbered dot per session, positioned by average response time (x) and accuracy (y).
// Quadrant lines are the student's own averages, so the chart answers "does answering faster help or hurt me?".
function SpeedAccuracyChart({ history }) {
  const points = (history || [])
    .map((session, index) => ({ session, index, seconds: getSessionAverageResponseSeconds(session), accuracy: getSessionAccuracyValue(session) }))
    .filter(point => point.seconds != null && point.accuracy != null && Number.isFinite(point.accuracy))
    .slice(-5)
    .map((point, i) => ({ ...point, n: i + 1 }))

  if (!points.length) {
    return <div style={{ minHeight: 280, display: 'grid', placeItems: 'center', textAlign: 'center', padding: 16, color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.65 }}>Speed vs Accuracy needs an average response time for each session. Once the performance history includes it, every session will appear here as a dot.</div>
  }

  const width = 520
  const height = 330
  const left = 56
  const right = 20
  const top = 22
  const bottom = 56
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const maxSeconds = Math.max(1, ...points.map(point => point.seconds))
  const rawMax = maxSeconds * 1.2
  const step = rawMax <= 10 ? 2 : rawMax <= 30 ? 5 : rawMax <= 60 ? 10 : 20
  const xMax = Math.max(step * 2, Math.ceil(rawMax / step) * step)
  const xTicks = Array.from({ length: Math.floor(xMax / step) + 1 }, (_, i) => i * step)
  const xAt = seconds => left + (Math.max(0, Math.min(xMax, seconds)) / xMax) * plotWidth
  const yAt = value => top + (100 - Math.max(0, Math.min(100, value))) / 100 * plotHeight

  const hasQuadrants = points.length >= 2
  const avgSeconds = points.reduce((sum, point) => sum + point.seconds, 0) / points.length
  const avgAccuracy = points.reduce((sum, point) => sum + point.accuracy, 0) / points.length
  const classify = point => {
    if (!hasQuadrants) return { key: 'single', label: 'Session', color: QUADRANT_COLORS.fastAccurate }
    const fast = point.seconds <= avgSeconds
    const accurate = point.accuracy >= avgAccuracy
    if (fast && accurate) return { key: 'fastAccurate', label: 'Fast & accurate', color: QUADRANT_COLORS.fastAccurate }
    if (!fast && accurate) return { key: 'slowAccurate', label: 'Slow & accurate', color: QUADRANT_COLORS.slowAccurate }
    if (fast && !accurate) return { key: 'fastWrong', label: 'Fast but less accurate', color: QUADRANT_COLORS.fastWrong }
    return { key: 'slowWrong', label: 'Slow & less accurate', color: QUADRANT_COLORS.slowWrong }
  }
  const classified = points.map(point => ({ ...point, quadrant: classify(point) }))
  const fastAccurateCount = classified.filter(point => point.quadrant.key === 'fastAccurate').length
  const splitX = xAt(avgSeconds)
  const splitY = yAt(avgAccuracy)

  return (
    <div style={{ minWidth: 0, width: '100%' }}>
      <div style={{ width: '100%', overflow: 'hidden' }}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Speed versus accuracy scatter plot. Each numbered dot is a session, placed by average response time and accuracy." style={{ width: '100%', minWidth: 0, height: 'auto', display: 'block' }}>
          {hasQuadrants && <g>
            <rect x={left} y={top} width={splitX - left} height={splitY - top} fill={QUADRANT_COLORS.fastAccurate} opacity="0.08" />
            <rect x={splitX} y={top} width={left + plotWidth - splitX} height={splitY - top} fill={QUADRANT_COLORS.slowAccurate} opacity="0.08" />
            <rect x={left} y={splitY} width={splitX - left} height={top + plotHeight - splitY} fill={QUADRANT_COLORS.fastWrong} opacity="0.08" />
            <rect x={splitX} y={splitY} width={left + plotWidth - splitX} height={top + plotHeight - splitY} fill={QUADRANT_COLORS.slowWrong} opacity="0.08" />
          </g>}
          {[0, 25, 50, 75, 100].map(tick => <g key={tick}>
            <line x1={left} y1={yAt(tick)} x2={left + plotWidth} y2={yAt(tick)} stroke="var(--border-color)" strokeDasharray="4 5" />
            <text x={left - 9} y={yAt(tick) + 4} textAnchor="end" fontSize="11" fill="var(--text-secondary)">{tick}</text>
          </g>)}
          {xTicks.map(tick => <g key={tick}>
            <line x1={xAt(tick)} y1={top + plotHeight} x2={xAt(tick)} y2={top + plotHeight + 4} stroke="var(--border-color)" />
            <text x={xAt(tick)} y={top + plotHeight + 17} textAnchor="middle" fontSize="11" fill="var(--text-secondary)">{tick}s</text>
          </g>)}
          {hasQuadrants && <g>
            <line x1={splitX} y1={top} x2={splitX} y2={top + plotHeight} stroke="var(--text-secondary)" strokeWidth="1.5" strokeDasharray="6 5" opacity="0.55" />
            <line x1={left} y1={splitY} x2={left + plotWidth} y2={splitY} stroke="var(--text-secondary)" strokeWidth="1.5" strokeDasharray="6 5" opacity="0.55" />
            <text x={left + 7} y={top + 14} fontSize="10" fontWeight="800" fill={QUADRANT_COLORS.fastAccurate} opacity="0.9">Fast &amp; accurate</text>
            <text x={left + plotWidth - 7} y={top + 14} textAnchor="end" fontSize="10" fontWeight="800" fill={QUADRANT_COLORS.slowAccurate} opacity="0.9">Slow &amp; accurate</text>
            <text x={left + 7} y={top + plotHeight - 8} fontSize="10" fontWeight="800" fill={QUADRANT_COLORS.fastWrong} opacity="0.95">Fast, less accurate</text>
            <text x={left + plotWidth - 7} y={top + plotHeight - 8} textAnchor="end" fontSize="10" fontWeight="800" fill={QUADRANT_COLORS.slowWrong} opacity="0.9">Slow, less accurate</text>
          </g>}
          <line x1={left} y1={top} x2={left} y2={top + plotHeight} stroke="var(--border-color)" />
          <line x1={left} y1={top + plotHeight} x2={left + plotWidth} y2={top + plotHeight} stroke="var(--border-color)" />
          {classified.map(point => (
            <g key={`${point.session.roomId || point.session.name || point.index}-${point.n}`}>
              <circle cx={xAt(point.seconds)} cy={yAt(point.accuracy)} r="11" fill={point.quadrant.color} stroke="var(--bg-card)" strokeWidth="2.5" opacity="0.95">
                <title>{`${point.session.name || `Session ${point.index + 1}`}: ${point.seconds.toFixed(1)}s average response, ${point.accuracy.toFixed(1)}% accuracy (${point.quadrant.label})`}</title>
              </circle>
              <text x={xAt(point.seconds)} y={yAt(point.accuracy) + 4} textAnchor="middle" fontSize="11" fontWeight="900" fill="#fff" pointerEvents="none">{point.n}</text>
            </g>
          ))}
          <text x="15" y={top + plotHeight / 2} transform={`rotate(-90 15 ${top + plotHeight / 2})`} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">Accuracy (%)</text>
          <text x={left + plotWidth / 2} y={height - 6} textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--text-secondary)">Average response time per question (seconds)</text>
        </svg>
      </div>
      {hasQuadrants && <div style={{ marginTop: 6, padding: '9px 11px', borderRadius: 12, background: 'var(--bg-secondary, rgba(127,127,127,.06))', color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.55 }}>
        {fastAccurateCount} of {classified.length} sessions were <strong style={{ color: QUADRANT_COLORS.fastAccurate }}>fast &amp; accurate</strong>. Dashed lines mark your own averages ({avgSeconds.toFixed(1)}s · {avgAccuracy.toFixed(0)}% accuracy).
      </div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(165px, 1fr))', gap: '6px 12px', marginTop: 10 }}>
        {classified.map(point => (
          <div key={`legend-${point.n}`} title={point.session.name || `Session ${point.index + 1}`} style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, fontSize: 11, color: 'var(--text-secondary)' }}>
            <span style={{ flex: '0 0 18px', height: 18, borderRadius: 99, display: 'grid', placeItems: 'center', background: point.quadrant.color, color: '#fff', fontSize: 10, fontWeight: 900 }}>{point.n}</span>
            <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{point.session.name || `Session ${point.index + 1}`}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// Average Response Time — line chart across latest five sessions. Lower values mean faster responses.
function AverageResponseTimeChart({ history }) {
  const lineColor = '#16a34a'
  const values = (history || []).map((session, index) => ({
    session,
    index,
    seconds: getSessionAverageResponseSeconds(session)
  })).filter(point => point.seconds != null).slice(-5)

  if (!values.length) return <AdvancedChartEmpty>Per-session response times are not included in the current performance history. The backend must return an average response-time value for each session to plot this accurately; an overall average cannot be split into invented session values.</AdvancedChartEmpty>

  // Plot the latest five sessions as a simple line chart. Lower values mean faster responses.
  const width = Math.max(520, values.length * 90 + 100)
  const height = 290
  const left = 58
  const right = 22
  const top = 24
  const bottom = 76
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const minValue = Math.min(...values.map(point => point.seconds))
  const maxValue = Math.max(...values.map(point => point.seconds))
  const range = Math.max(maxValue - minValue, 1)
  const axisMin = Math.max(0, Math.floor((minValue - range * 0.2) * 2) / 2)
  const axisMax = Math.ceil((maxValue + range * 0.2) * 2) / 2
  const axisRange = Math.max(axisMax - axisMin, 1)
  const xAt = index => left + (values.length === 1 ? plotWidth / 2 : (index / (values.length - 1)) * plotWidth)
  const yAt = value => top + ((axisMax - value) / axisRange) * plotHeight
  const path = values.map((point, index) =>
    `${index === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(point.seconds).toFixed(1)}`
  ).join(' ')
  const ticks = Array.from({ length: 5 }, (_, index) => axisMin + (axisRange / 4) * index)

  return (
    <div style={{ minWidth: 0, width: '100%', overflowX: 'auto' }}>
      <div style={{ color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.5, marginBottom: 8 }}>
        Average response time across the latest five sessions. Lower values indicate faster responses.
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Line chart showing average response time in seconds across the latest five sessions"
        style={{ width: '100%', minWidth: 0, height: 'auto', display: 'block' }}
      >
        {ticks.map((tick, index) => {
          const y = yAt(tick)
          return (
            <g key={`tick-${index}`}>
              <line
                x1={left}
                y1={y}
                x2={width - right}
                y2={y}
                stroke="var(--border-color)"
                strokeDasharray="4 5"
              />
              <text
                x={left - 9}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill="var(--text-secondary)"
              >
                {tick.toFixed(1)}s
              </text>
            </g>
          )
        })}

        <path
          d={path}
          fill="none"
          stroke={lineColor}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {values.map((point, index) => {
          const x = xAt(index)
          const y = yAt(point.seconds)
          const name = point.session.name || `Session ${point.index + 1}`
          return (
            <g key={`${point.session.roomId || name}-${index}`}>
              <circle
                cx={x}
                cy={y}
                r="5"
                fill="var(--bg-card)"
                stroke={lineColor}
                strokeWidth="3"
              >
                <title>{`${name}: ${point.seconds.toFixed(2)} seconds`}</title>
              </circle>
              <text
                x={x}
                y={y - 12}
                textAnchor="middle"
                fontSize="11"
                fontWeight="800"
                fill={lineColor}
              >
                {point.seconds.toFixed(1)}s
              </text>
              <text
                x={x}
                y={height - 43}
                textAnchor="middle"
                fontSize="10"
                fill="var(--text-secondary)"
              >
                {getSessionLabelLines(getSessionLabel(point.session, point.index, 22)).map((line, lineIndex) => (
                  <tspan key={lineIndex} x={x} dy={lineIndex === 0 ? 0 : 12}>{line}</tspan>
                ))}
                <title>{name}</title>
              </text>
            </g>
          )
        })}

        <line x1={left} y1={top} x2={left} y2={top + plotHeight} stroke="var(--border-color)" />
        <line x1={left} y1={top + plotHeight} x2={width - right} y2={top + plotHeight} stroke="var(--border-color)" />
        <text
          x={left + plotWidth / 2}
          y={height - 8}
          textAnchor="middle"
          fontSize="11"
          fontWeight="700"
          fill="var(--text-secondary)"
        >
          Session
        </text>
      </svg>
    </div>
  )
}
function getWeekStart(date) {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  const daysSinceMonday = (start.getDay() + 6) % 7
  start.setDate(start.getDate() - daysSinceMonday)
  return start
}

function summarizeAccuracy(sessions) {
  const attempted = sessions.reduce((sum, session) => sum + (Number(session.attemptedQuestions) || (Number(session.correctAnswers || 0) + Number(session.incorrectAnswers || 0))), 0)
  const correct = sessions.reduce((sum, session) => sum + (Number(session.correctAnswers) || 0), 0)
  if (attempted > 0) return correct / attempted * 100
  const valid = sessions.map(getSessionAccuracyValue).filter(value => value != null && Number.isFinite(value))
  return valid.length ? valid.reduce((sum, value) => sum + value, 0) / valid.length : null
}

function getWeekKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function formatWeekRange(start) {
  const end = new Date(start)
  end.setDate(end.getDate() + 6)
  const format = value => new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(value)
  return `${format(start)}–${format(end)}`
}

function WeeklyPerformanceComparison({ history }) {
  // Compare the two latest calendar weeks that actually contain recorded accuracy data.
  // Anchoring this chart to available session records prevents it disappearing simply because
  // no session has happened yet in the current calendar week.
  const groupedWeeks = new Map()
  for (const session of history || []) {
    const rawDate = session?.date ?? session?.endedAt ?? session?.updatedAt ?? session?.createdAt
    if (!rawDate) continue
    const date = new Date(rawDate)
    if (Number.isNaN(date.getTime()) || getSessionAccuracyValue(session) == null) continue
    const start = getWeekStart(date)
    const key = getWeekKey(start)
    if (!groupedWeeks.has(key)) groupedWeeks.set(key, { start, sessions: [] })
    groupedWeeks.get(key).sessions.push(session)
  }

  const weeks = [...groupedWeeks.values()]
    .map(week => ({ ...week, accuracy: summarizeAccuracy(week.sessions) }))
    .filter(week => week.accuracy != null && Number.isFinite(week.accuracy))
    .sort((a, b) => a.start.getTime() - b.start.getTime())

  if (weeks.length < 2) {
    return <AdvancedChartEmpty>Week-by-week accuracy appears after your history contains sessions with valid accuracy data in at least two different calendar weeks. A missing week is not treated as 0%.</AdvancedChartEmpty>
  }

  const previous = weeks[weeks.length - 2]
  const current = weeks[weeks.length - 1]
  const todayWeek = getWeekStart(new Date())
  const latestWeekIsThisCalendarWeek = getWeekKey(current.start) === getWeekKey(todayWeek)
  const weeksAreAdjacent = (current.start.getTime() - previous.start.getTime()) <= (7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000)
  const previousLabel = latestWeekIsThisCalendarWeek && weeksAreAdjacent ? 'Previous week' : 'Previous recorded week'
  const currentLabel = latestWeekIsThisCalendarWeek ? 'Current week' : 'Latest recorded week'
  const delta = current.accuracy - previous.accuracy
  const changeColor = delta > 0 ? '#16a34a' : delta < 0 ? '#ea580c' : '#64748b'
  const changeLabel = `${delta > 0 ? '+' : ''}${delta.toFixed(1)} percentage points`

  // Compact, responsive chart: no horizontal scroll is needed for two bars.
  const width = 520, height = 285, left = 54, right = 18, top = 24, bottom = 62
  const plotH = height - top - bottom
  const plotW = width - left - right
  const y = value => top + (100 - Math.max(0, Math.min(100, value))) / 100 * plotH
  const centers = [left + plotW * 0.29, left + plotW * 0.73]
  const barW = 76
  const values = [previous.accuracy, current.accuracy]
  const fills = ['#94a3b8', delta >= 0 ? '#2563eb' : '#ea580c']
  const labels = [previousLabel, currentLabel]
  const ranges = [formatWeekRange(previous.start), formatWeekRange(current.start)]

  return <div>
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) auto minmax(0,1fr)', alignItems: 'center', gap: 6, marginBottom: 10 }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{previousLabel}</div>
        <div style={{ color: 'var(--text-primary)', fontSize: 22, fontWeight: 900 }}>{previous.accuracy.toFixed(1)}%</div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 10 }}>{ranges[0]}</div>
      </div>
      <div style={{ textAlign: 'center', color: changeColor, fontSize: 11, fontWeight: 850, maxWidth: 120 }}>
        <div style={{ fontSize: 21, lineHeight: 1.1 }}>{delta > 0 ? '↗' : delta < 0 ? '↘' : '→'}</div>
        <div>{changeLabel}</div>
      </div>
      <div style={{ minWidth: 0, textAlign: 'right' }}>
        <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>{currentLabel}</div>
        <div style={{ color: changeColor, fontSize: 22, fontWeight: 900 }}>{current.accuracy.toFixed(1)}%</div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 10 }}>{ranges[1]}</div>
      </div>
    </div>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Week-by-week accuracy comparison. X-axis: recorded week. Y-axis: accuracy percentage. ${previousLabel} ${previous.accuracy.toFixed(1)}%, latest week ${current.accuracy.toFixed(1)}%, change ${changeLabel}.`} style={{ width: '100%', height: 'auto', minWidth: 0, display: 'block' }}>
      {[0, 25, 50, 75, 100].map(tick => <g key={tick}>
        <line x1={left} y1={y(tick)} x2={width - right} y2={y(tick)} stroke="var(--border-color)" strokeDasharray="4 5" />
        <text x={left - 9} y={y(tick) + 4} textAnchor="end" fill="var(--text-secondary)" fontSize="10.5">{tick}%</text>
      </g>)}
      {values.map((value, index) => {
        const barY = y(value)
        return <g key={index}>
          <rect x={centers[index] - barW / 2} y={barY} width={barW} height={top + plotH - barY} rx="7" fill={fills[index]} opacity="0.93"><title>{`${labels[index]} (${ranges[index]}): ${value.toFixed(1)}% accuracy, ${[previous, current][index].sessions.length} attended sessions`}</title></rect>
          <text x={centers[index]} y={Math.max(14, barY - 7)} textAnchor="middle" fill="var(--text-primary)" fontSize="12" fontWeight="850">{value.toFixed(1)}%</text>
          <text x={centers[index]} y={height - 32} textAnchor="middle" fill="var(--text-secondary)" fontSize="10.5">{index === 0 ? 'Previous' : 'Latest'}</text>
        </g>
      })}
      <line x1={left} y1={top} x2={left} y2={top + plotH} stroke="var(--border-color)" />
      <line x1={left} y1={top + plotH} x2={width - right} y2={top + plotH} stroke="var(--border-color)" />
      <text x="15" y={top + plotH / 2} transform={`rotate(-90 15 ${top + plotH / 2})`} textAnchor="middle" fill="var(--text-secondary)" fontSize="11" fontWeight="700">Accuracy (%)</text>
      <text x={left + plotW / 2} y={height - 7} textAnchor="middle" fill="var(--text-secondary)" fontSize="11" fontWeight="700">Recorded week</text>
    </svg>
  </div>
}

function RankPercentileDistribution({ history }) {
  const points = (history || []).map((session, index) => {
    const rank = Number(session?.rank)
    const participants = getParticipantCount(session)
    if (!Number.isFinite(rank) || rank < 1 || participants == null || rank > participants) return null
    const standing = participants > 1 ? ((participants - rank) / (participants - 1)) * 100 : 100
    const topPercent = Math.max(1, Math.min(100, Math.ceil((rank / participants) * 100)))
    return { session, index, rank, participants, standing, topPercent }
  }).filter(Boolean).slice(-8)

  if (!points.length) return <AdvancedChartEmpty>Rank percentile needs a valid rank and participant count. The API's session history should include both values before this chart can calculate a real relative standing.</AdvancedChartEmpty>

  // Radial progress rings provide a different visual form from the dashboard's line, bar and scatter charts.
  const radius = 28
  const circumference = 2 * Math.PI * radius
  return <div style={{ minWidth: 0 }}>
    <div style={{ color: 'var(--text-secondary)', fontSize: 10.5, marginBottom: 12 }}>Latest {points.length} sessions with rank data · higher relative standing is better.</div>
    <div className="rank-percentile-grid" role="img" aria-label="Rank percentile radial chart. Each ring shows relative standing from zero to one hundred percent." style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12 }}>
      {points.map((point, index) => {
        const color = point.standing >= 75 ? '#0d9488' : point.standing >= 50 ? '#6366f1' : '#f59e0b'
        const offset = circumference * (1 - point.standing / 100)
        return <div key={`${point.session.roomId || point.session.name || index}`} title={`${point.session.name || `Session ${point.index + 1}`}: rank ${point.rank} of ${point.participants}, top ${point.topPercent}%, relative standing ${point.standing.toFixed(1)}%`} style={{ minWidth: 0, padding: '12px 7px', border: '1px solid var(--border-color)', borderRadius: 14, background: 'var(--bg-secondary, rgba(127,127,127,.04))', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 7 }}>
          <svg viewBox="0 0 76 76" style={{ width: 76, height: 76, display: 'block' }} aria-hidden="true">
            <circle cx="38" cy="38" r={radius} fill="none" stroke="var(--border-color)" strokeWidth="7" />
            <circle cx="38" cy="38" r={radius} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={offset} transform="rotate(-90 38 38)" />
            <text x="38" y="42" textAnchor="middle" fill="var(--text-primary)" fontSize="14" fontWeight="800">{Math.round(point.standing)}%</text>
          </svg>
          <strong style={{ color: 'var(--text-primary)', fontSize: 11, textAlign: 'center', overflowWrap: 'anywhere' }}>{getSessionLabel(point.session, point.index, 12)}</strong>
          <span style={{ color: 'var(--text-secondary)', fontSize: 10 }}>Rank #{point.rank}/{point.participants}</span>
        </div>
      })}
    </div>
    <div style={{ color: 'var(--text-secondary)', fontSize: 10.5, lineHeight: 1.5, marginTop: 10 }}>Relative standing is calculated from recorded rank and participant count; 100% represents first place.</div>
  </div>
}

function WhatIfLab({ history }) {
  const [mode, setMode] = useState('missed')
  const [missedExtra, setMissedExtra] = useState(0)
  const [incorrectExtra, setIncorrectExtra] = useState(0)
  const eligibleHistory = (history || []).filter(session => session?.attended !== false)
  const datedHistory = eligibleHistory.filter(session => session?.date && Number.isFinite(Date.parse(session.date)))
  const latest = datedHistory.length
    ? datedHistory.reduce((current, session) => Date.parse(session.date) > Date.parse(current.date) ? session : current)
    : eligibleHistory[eligibleHistory.length - 1] || null
  const correct = Number(latest?.correctAnswers) || 0
  const incorrect = Number(latest?.incorrectAnswers) || 0
  const missed = Number(latest?.missedQuestions) || 0
  const attempted = Number(latest?.attemptedQuestions) || (correct + incorrect)
  const totalQuestionsRaw = Number(latest?.totalQuestions)
  const totalAvailable = Number.isFinite(totalQuestionsRaw) && totalQuestionsRaw > 0 ? totalQuestionsRaw : attempted + missed
  const actualAccuracy = attempted > 0 ? (correct / attempted) * 100 : null
  const maxExtra = mode === 'incorrect' ? Math.min(5, incorrect) : missed
  const storedExtra = mode === 'missed' ? missedExtra : incorrectExtra
  const extra = Math.min(Math.max(0, storedExtra), maxExtra)
  const hypotheticalCorrect = correct + extra
  const hypotheticalAttempted = mode === 'missed' ? attempted + extra : attempted
  const hypotheticalAccuracy = hypotheticalAttempted > 0 ? (hypotheticalCorrect / hypotheticalAttempted) * 100 : null
  const buttonStyle = active => ({
    border: `1px solid ${active ? '#7c3aed' : 'var(--border-color)'}`,
    background: active ? 'rgba(124,58,237,.09)' : 'var(--bg-secondary, rgba(127,127,127,.04))',
    color: active ? '#7c3aed' : 'var(--text-primary)',
    borderRadius: 10,
    padding: '8px 9px',
    fontSize: 11,
    lineHeight: 1.35,
    fontWeight: 800,
    cursor: 'pointer',
    textAlign: 'left',
    minWidth: 0
  })
  const statStyle = { borderRadius: 10, padding: '8px 10px', background: 'var(--bg-secondary, rgba(127,127,127,.06))', minWidth: 0 }

  if (!latest || actualAccuracy == null) return <AdvancedChartEmpty>Complete a session with recorded question counts to use the What-If Lab.</AdvancedChartEmpty>

  return <div style={{ minWidth: 0 }}>
    <div style={{ color: 'var(--text-secondary)', fontSize: 10.5, marginBottom: 8 }}>Based on: <strong style={{ color: 'var(--text-primary)' }}>{latest.name || 'Most recent session'}</strong></div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 7 }}>
      <div style={statStyle}><div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Correct</div><div style={{ color: 'var(--text-primary)', fontSize: 21, fontWeight: 900, marginTop: 2 }}>{correct}</div></div>
      <div style={statStyle}><div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Attempted</div><div style={{ color: 'var(--text-primary)', fontSize: 21, fontWeight: 900, marginTop: 2 }}>{attempted}</div></div>
      <div style={statStyle}><div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Unanswered</div><div style={{ color: 'var(--text-primary)', fontSize: 21, fontWeight: 900, marginTop: 2 }}>{missed}</div></div>
    </div>
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 6, color: 'var(--text-secondary)', fontSize: 10.5 }}>
      <span>{totalAvailable} questions available</span><span>{incorrect} incorrect answers</span>
    </div>

    <div style={{ borderTop: '1px solid var(--border-color)', margin: '12px 0 10px' }} />
    <div style={{ color: 'var(--text-primary)', fontSize: 13, fontWeight: 850, marginBottom: 8 }}>Try a what-if scenario</div>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 7, marginBottom: 10 }}>
      <button type="button" aria-pressed={mode === 'missed'} style={buttonStyle(mode === 'missed')} onClick={() => setMode('missed')}>
        Answer missed correctly<span style={{ display: 'block', marginTop: 3, fontWeight: 600, opacity: .8 }}>{missed} unanswered</span>
      </button>
      <button type="button" aria-pressed={mode === 'incorrect'} style={buttonStyle(mode === 'incorrect')} onClick={() => setMode('incorrect')}>
        Turn incorrect correct<span style={{ display: 'block', marginTop: 3, fontWeight: 600, opacity: .8 }}>{incorrect} incorrect · change up to 5</span>
      </button>
    </div>

    {maxExtra > 0 ? <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 }}>
        <label htmlFor="what-if-extra" style={{ color: 'var(--text-secondary)', fontSize: 11, fontWeight: 700, lineHeight: 1.4 }}>{mode === 'missed' ? 'Missed answers changed to correct' : 'Incorrect answers changed to correct'}</label>
        <strong style={{ color: 'var(--text-primary)', fontSize: 14, flexShrink: 0 }}>{extra}/{maxExtra}</strong>
      </div>
      <input
        id="what-if-extra"
        type="range"
        min="0"
        max={maxExtra}
        step="1"
        value={extra}
        onChange={event => mode === 'missed' ? setMissedExtra(Number(event.target.value)) : setIncorrectExtra(Number(event.target.value))}
        aria-label={mode === 'missed' ? 'Number of unanswered questions hypothetically answered correctly' : 'Number of incorrect answers hypothetically corrected, up to five'}
        style={{ display: 'block', width: '100%', accentColor: '#7c3aed', cursor: 'pointer', margin: '5px 0 0' }}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, color: 'var(--text-secondary)', fontSize: 10, marginTop: 2 }}><span>0 changed</span><span>{mode === 'incorrect' ? `Maximum 5 (${incorrect} available)` : `${missed} available`}</span></div>
    </> : <div style={{ padding: 9, borderRadius: 9, background: 'var(--bg-secondary, rgba(127,127,127,.06))', color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.45 }}>
      {mode === 'missed' ? 'There are no unanswered questions in this session. Select the other scenario to explore incorrect answers.' : 'There are no incorrect answers in this session. Select the other scenario to explore unanswered questions.'}
    </div>}

    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 7, marginTop: 11 }}>
      <div style={{ padding: '9px 10px', border: '1px solid var(--border-color)', borderRadius: 10 }}><div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>Actual accuracy</div><div style={{ color: 'var(--text-primary)', fontSize: 22, fontWeight: 900, marginTop: 2 }}>{actualAccuracy.toFixed(1)}%</div></div>
      <div style={{ padding: '9px 10px', border: '1px solid rgba(22,163,74,.35)', borderRadius: 10, background: 'rgba(22,163,74,.045)' }}><div style={{ color: 'var(--text-secondary)', fontSize: 10.5 }}>What-if accuracy</div><div style={{ color: '#16a34a', fontSize: 22, fontWeight: 900, marginTop: 2 }}>{hypotheticalAccuracy == null ? '—' : `${hypotheticalAccuracy.toFixed(1)}%`}</div><div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 1 }}>{hypotheticalAccuracy != null ? `${hypotheticalAccuracy - actualAccuracy >= 0 ? '+' : ''}${(hypotheticalAccuracy - actualAccuracy).toFixed(1)} pp` : '—'}</div></div>
    </div>
    <div style={{ color: 'var(--text-secondary)', fontSize: 10, lineHeight: 1.45, marginTop: 7 }}>Simulation only. It does not change saved results or predict the official Spandan score or rank.</div>
  </div>
}

function SessionToSessionScoreChangeChart({ history }) {
  // Include every attended session with a valid recorded score; do not truncate the history.
  const sessions = (history || [])
    .filter(session => session?.score != null && session.score !== '' && Number.isFinite(Number(session.score)) && Number(session.score) >= 0 && Number(session.score) <= 100)
    .map((session, index) => ({
      name: session.name || `Session ${index + 1}`,
      score: Number(session.score)
    }))
  const changes = sessions.slice(1).map((session, index) => ({
    name: session.name,
    previousName: sessions[index].name,
    change: Math.round((session.score - sessions[index].score) * 10) / 10
  }))
  if (changes.length < 1) {
    return <AdvancedChartEmpty>Session-to-session changes need at least two recorded session scores. Complete more sessions to compare your results.</AdvancedChartEmpty>
  }
  const maxAbs = Math.max(5, Math.ceil(Math.max(...changes.map(point => Math.abs(point.change))) / 5) * 5)
  // Keep session labels readable on the chart; full names are also available on hover.
  const width = Math.max(520, changes.length * 55 + 110)
  const height = 250
  const left = 44
  const right = 14
  const top = 20
  const bottom = 52
  const plotWidth = width - left - right
  const plotHeight = height - top - bottom
  const zeroY = top + plotHeight / 2
  const xAt = index => left + ((index + 0.5) / changes.length) * plotWidth
  const yAt = value => zeroY - (value / maxAbs) * (plotHeight / 2)
  return <div style={{ minWidth: 0 }}>
    <div style={{ color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.5, marginBottom: 8 }}>Each bar compares the named session with the previous attended session. Hover over a bar for both session names and the exact change.</div>
    <div className="advanced-chart-scroll" style={{ minWidth: 0 }}>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Score change compared with the previous session; positive means an increase and negative means a decrease" style={{ width: `${width}px`, minWidth: `${width}px`, height: 'auto', display: 'block' }}>
        {[-maxAbs, -maxAbs / 2, 0, maxAbs / 2, maxAbs].map((tick, index) => {
          const y = yAt(tick)
          return <g key={`${tick}-${index}`}>
            <line x1={left} y1={y} x2={width - right} y2={y} stroke="var(--border-color)" strokeDasharray={tick === 0 ? '0' : '4 4'} strokeWidth={tick === 0 ? 1.5 : 1} />
            <text x={left - 7} y={y + 4} textAnchor="end" fontSize="10" fill="var(--text-secondary)">{tick > 0 ? `+${tick}` : tick}</text>
          </g>
        })}
        {changes.map((point, index) => {
          const x = xAt(index)
          const y = yAt(point.change)
          const color = point.change > 0 ? '#16a34a' : point.change < 0 ? '#ef4444' : '#94a3b8'
          return <g key={`${point.name}-${index}`}>
            <rect x={x - Math.min(17, plotWidth / changes.length * 0.28)} y={Math.min(y, zeroY)} width={Math.min(34, plotWidth / changes.length * 0.56)} height={Math.max(2, Math.abs(zeroY - y))} rx="5" fill={color} opacity="0.82">
              <title>{`${point.name}: ${point.change > 0 ? '+' : ''}${point.change} points versus ${point.previousName}`}</title>
            </rect>
            <circle cx={x} cy={y} r="3.5" fill={color} stroke="var(--bg-card)" strokeWidth="1.5" />
            <text x={x} y={point.change >= 0 ? Math.max(top + 10, y - 8) : Math.min(top + plotHeight - 2, y + 14)} textAnchor="middle" fontSize="10" fontWeight="800" fill={color}>{point.change > 0 ? '+' : ''}{point.change}</text>
            <text x={x} y={height - 34} textAnchor="middle" fontSize="10" fill="var(--text-secondary)">{getSessionLabelLines(point.name).map((line, lineIndex) => <tspan key={lineIndex} x={x} dy={lineIndex === 0 ? 0 : 12}>{line}</tspan>)}<title>{point.name}</title></text>
          </g>
        })}
        <text x={left + plotWidth / 2} y={height - 8} textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--text-secondary)">Attended session</text>
      </svg>
    </div>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 8, color: 'var(--text-secondary)', fontSize: 11 }}>
      <span><span style={{ color: '#16a34a', fontWeight: 900 }}>●</span> Score increased</span>
      <span><span style={{ color: '#ef4444', fontWeight: 900 }}>●</span> Score decreased</span>
      <span><span style={{ color: '#94a3b8', fontWeight: 900 }}>●</span> No change</span>
    </div>
  </div>
}

function SessionConsistencyGauge({ history }) {
  const scores = (history || [])
    .map(session => session?.score)
    .filter(value => value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100)
    .map(Number)

  if (scores.length < 2) {
    return <AdvancedChartEmpty>Session consistency needs at least two recorded session scores. Complete more sessions to see how steadily your scores are performing.</AdvancedChartEmpty>
  }

  const average = scores.reduce((sum, score) => sum + score, 0) / scores.length
  const variance = scores.reduce((sum, score) => sum + (score - average) ** 2, 0) / scores.length
  const standardDeviation = Math.sqrt(variance)
  // Consistency index is 100 minus the population standard deviation in score percentage points.
  const consistency = Math.max(0, Math.min(100, 100 - standardDeviation))
  const status = standardDeviation <= 5
    ? { label: 'Very consistent', color: '#16a34a', detail: 'Your scores have varied only slightly across sessions.' }
    : standardDeviation <= 10
      ? { label: 'Fairly consistent', color: '#0d9488', detail: 'Your scores show some variation, but remain relatively steady.' }
      : { label: 'Scores vary', color: '#d97706', detail: 'Your scores have varied noticeably between sessions.' }

  return <div style={{ minWidth: 0 }}>
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 12, alignItems: 'center' }}>
      <div style={{ minWidth: 0, textAlign: 'center' }}>
        <svg viewBox="0 0 200 126" role="img" aria-label={`Session consistency ${consistency.toFixed(1)} out of 100, based on ${scores.length} session scores. Standard deviation ${standardDeviation.toFixed(1)} percentage points.`} style={{ width: '100%', maxWidth: 250, display: 'block', margin: '0 auto' }}>
          <path d="M 24 104 A 76 76 0 0 1 176 104" fill="none" stroke="var(--bg-secondary, #e5e7eb)" strokeWidth="15" strokeLinecap="round" pathLength="100" />
          <path d="M 24 104 A 76 76 0 0 1 176 104" fill="none" stroke={status.color} strokeWidth="15" strokeLinecap="round" pathLength="100" strokeDasharray={`${consistency} 100`} />
          <text x="100" y="76" textAnchor="middle" fontSize="29" fontWeight="900" fill="var(--text-primary)">{Math.round(consistency)}</text>
          <text x="100" y="94" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--text-secondary)">OUT OF 100</text>
          <text x="23" y="122" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">0</text>
          <text x="177" y="122" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">100</text>
        </svg>
        <div style={{ color: status.color, fontSize: 13, fontWeight: 850, marginTop: 0 }}>{status.label}</div>
      </div>
      <div style={{ display: 'grid', gap: 9, minWidth: 0 }}>
        <div style={{ borderRadius: 12, padding: 12, background: 'var(--bg-secondary, rgba(127,127,127,.06))' }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Average score</div>
          <strong style={{ display: 'block', marginTop: 3, color: 'var(--text-primary)', fontSize: 23 }}>{average.toFixed(1)}%</strong>
        </div>
        <div style={{ borderRadius: 12, padding: 12, background: 'var(--bg-secondary, rgba(127,127,127,.06))' }}>
          <div style={{ color: 'var(--text-secondary)', fontSize: 11 }}>Score variation (standard deviation)</div>
          <strong style={{ display: 'block', marginTop: 3, color: 'var(--text-primary)', fontSize: 23 }}>{standardDeviation.toFixed(1)} pp</strong>
        </div>
        <div style={{ color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.5 }}>{scores.length} recorded session scores</div>
      </div>
    </div>
    <p style={{ margin: '10px 0 0', color: 'var(--text-secondary)', fontSize: 11, lineHeight: 1.55 }}>
      {status.detail} Consistency index = 100 − score standard deviation (in percentage points).
    </p>
  </div>
}

function AddedAnalyticsSection({ history, isMobile }) {
  const attended = useMemo(() => (history || []).filter(session => session?.attended), [history])
  return <>
    <style>{`
      .advanced-chart-scroll { width: 100%; max-width: 100%; overflow-x: auto; overflow-y: hidden; padding-bottom: 8px; scrollbar-width: thin; scrollbar-color: rgba(100,116,139,.75) rgba(148,163,184,.12); -webkit-overflow-scrolling: touch; }
      .advanced-chart-scroll::-webkit-scrollbar { height: 9px; }
      .advanced-chart-scroll::-webkit-scrollbar-track { background: rgba(148,163,184,.12); border-radius: 999px; }
      .advanced-chart-scroll::-webkit-scrollbar-thumb { background: rgba(100,116,139,.75); border-radius: 999px; }
      .advanced-chart-scroll { scrollbar-gutter: stable; }
      /* Skip painting off-screen dashboard charts until they approach the viewport. */
      .performance-content .chart-card { content-visibility: auto; contain-intrinsic-size: auto 360px; }
      .rank-percentile-grid > div { height: 100%; box-sizing: border-box; }
      @media (max-width: 640px) { .rank-percentile-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; } }
    `}</style>
    <section aria-label="Additional performance comparisons" style={{ marginTop: 24, marginBottom: 22 }}>
      <div style={{ marginBottom: 14 }}>
        <div className="performance-section-heading" style={{ display: 'flex', alignItems: 'center', gap: 14, width: '100%', marginBottom: 14 }}>
          <span id="advanced-performance-lab" style={{ scrollMarginTop: 100, color: 'var(--text-secondary)', fontSize: 14, fontWeight: 750, letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>Performance Explorer</span>
          <div aria-hidden="true" style={{ flex: 1, height: 1, background: 'var(--border-color)', minWidth: 20 }} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 16, alignItems: 'stretch' }}>
        <AddedAnalyticsCard className="weekly-accuracy-card" title="Week-by-Week Accuracy Comparison" isMobile={isMobile} uid="explorer-week">
          <WeeklyPerformanceComparison history={attended} />
        </AddedAnalyticsCard>
        <AddedAnalyticsCard className="rt-card" title="Average Response Time per Session" isMobile={isMobile} uid="explorer-response">
          <AverageResponseTimeChart history={attended} />
        </AddedAnalyticsCard>
      </div>
    </section>
  </>
}

const CLASS_PALETTE = [
  { main: '#3b65d9', soft: 'rgba(59,101,217,.10)', second: '#3b65d9' },
  { main: '#168a83', soft: 'rgba(22,138,131,.10)', second: '#168a83' },
  { main: '#6477a8', soft: 'rgba(100,119,168,.10)', second: '#6477a8' },
  { main: '#4c83b6', soft: 'rgba(76,131,182,.10)', second: '#4c83b6' },
  { main: '#527c78', soft: 'rgba(82,124,120,.10)', second: '#527c78' },
  { main: '#7584a0', soft: 'rgba(117,132,160,.10)', second: '#7584a0' }
]

// Memoized versions of the heavy components: they only re-render when their own props change,
// so scroll-spy highlight updates no longer re-render every SVG chart on the page.
const MTrendLine = memo(TrendLine)
const MAccuracyBarChart = memo(AccuracyBarChart)
const MRankJourneyChart = memo(RankJourneyChart)
const MSpeedAccuracyChart = memo(SpeedAccuracyChart)
const MAttendanceStreak = memo(AttendanceStreak)
const MRecentChangesSection = memo(RecentChangesSection)
const MPerformanceHighlights = memo(PerformanceHighlights)
const MAnsweringPatternSection = memo(AnsweringPatternSection)
const MAddedAnalyticsSection = memo(AddedAnalyticsSection)
const MPerformanceMetric = memo(PerformanceMetric)

// Stable references so memoized children don't see "new" props on every render.
const EMPTY_HISTORY = []
const EMPTY_PATTERN = { averageResponseTime: null, totalResponses: 0, questionTypes: [] }
const PERFORMANCE_STYLES = `
  @keyframes pjPageIn { from { opacity: 0; transform: translateY(18px) scale(.992); } to { opacity: 1; transform: translateY(0) scale(1); } }
  .performance-shell {
    --pj-brand: var(--accent, #4f46e5);
    --pj-card: var(--bg-card, #ffffff);
    --pj-page: var(--bg-primary, #f6f8fc);
    --pj-border: var(--border-color, rgba(15,23,42,.08));
    --pj-muted: var(--text-secondary, #64748b);
    --pj-ink: var(--text-primary, #0f172a);
    --pj-icon: color-mix(in srgb, #2447a6 55%, var(--pj-ink));
    --pj-blue: #3b65d9;
    --pj-tile-bg: color-mix(in srgb, var(--pj-blue) 11%, var(--pj-card));
    --pj-tile-border: color-mix(in srgb, var(--pj-blue) 20%, var(--pj-border));
    --pj-pos: color-mix(in srgb, #16a34a 66%, var(--pj-ink));
    --pj-neg: color-mix(in srgb, #dc2626 72%, var(--pj-ink));
    --pj-warn: color-mix(in srgb, #d97706 68%, var(--pj-ink));
    --pj-info: color-mix(in srgb, #4f46e5 62%, var(--pj-ink));
    --pj-neutral: var(--pj-muted);
    --pj-soft: var(--bg-secondary, rgba(99,102,241,.055));
    --pj-glass-hi: color-mix(in srgb, var(--pj-card) 93%, transparent);
    --pj-glass-lo: color-mix(in srgb, var(--pj-card) 70%, transparent);
    --pj-glass-faint: color-mix(in srgb, var(--pj-card) 58%, transparent);
    --pj-edge: color-mix(in srgb, var(--pj-card), white 18%);
    position: relative;
    overflow-x: clip;
    background:
      radial-gradient(circle at 14% 10%, rgba(99,102,241,.08), transparent 26%),
      radial-gradient(circle at 90% 34%, rgba(6,182,212,.06), transparent 22%),
      var(--pj-page) !important;
    color: var(--pj-ink);
    animation: pjPageIn .7s cubic-bezier(.2,.75,.2,1) backwards;
  }
  .performance-shell > * { position: relative; z-index: 1; }
  .performance-header {
    position: relative;
    overflow: hidden;
    border-bottom: 1px solid rgba(255,255,255,.14);
    background: linear-gradient(118deg, #0e1c46 0%, #162b60 55%, #1d3676 100%) !important;
    box-shadow: 0 16px 44px rgba(15,23,42,.18) !important;
  }
  .performance-header h1 { text-shadow: 0 10px 28px rgba(0,0,0,.18); font-weight: 850 !important; }
  .performance-content { position: relative; z-index: 2; }
  .performance-content > * { animation: pjPageIn .65s cubic-bezier(.2,.75,.2,1) both; }
  .performance-metric {
    position: relative;
    overflow: hidden;
    min-height: 126px;
    padding: 16px !important;
    border: 1px solid color-mix(in srgb, var(--pj-brand) 9%, var(--pj-border)) !important;
    border-radius: 24px !important;
    background: linear-gradient(145deg, var(--pj-glass-hi), var(--pj-glass-lo)) !important;
    box-shadow: 0 10px 24px rgba(15,23,42,.055), inset 0 1px 0 var(--pj-edge) !important;
    transition: transform .35s cubic-bezier(.2,.75,.2,1), box-shadow .35s ease, border-color .3s ease;
  }
  .performance-metric::before {
    content: '';
    position: absolute;
    top: 0; left: 0; right: 0;
    height: 3px;
    background: linear-gradient(90deg, var(--pj-icon), var(--pj-blue) 55%, transparent);
    opacity: .85;
  }
  .performance-metric:hover { transform: translateY(-8px) scale(1.015); }
  .performance-metric--missed { animation: none !important; }
  .chart-card, .change-card, .highlight-card {
    position: relative;
    overflow: hidden;
    border: 1px solid color-mix(in srgb, var(--pj-brand) 7%, var(--pj-border)) !important;
    border-radius: 26px !important;
    background: linear-gradient(145deg, var(--pj-glass-hi), var(--pj-glass-lo)) !important;
    box-shadow: 0 12px 30px rgba(15,23,42,.06), inset 0 1px 0 var(--pj-edge) !important;
    transition: transform .36s cubic-bezier(.2,.75,.2,1), box-shadow .36s ease, border-color .3s ease;
  }
  .chart-card:hover, .change-card:hover, .highlight-card:hover { transform: translateY(-6px); }
  .chart-card h2, .change-card h2, .highlight-card h2 { position: relative; z-index: 1; font-weight: 820 !important; letter-spacing: -.025em; }
  .chart-card p, .change-card p { position: relative; z-index: 1; }
  .chart-card > div > svg {
    border-radius: 18px;
    padding: 6px;
    background:
      linear-gradient(rgba(99,102,241,.045) 1px, transparent 1px),
      linear-gradient(90deg, rgba(99,102,241,.045) 1px, transparent 1px);
    background-size: 40px 40px;
    box-sizing: border-box;
  }
  .trend-line {
    stroke-dasharray: 1;
    stroke-dashoffset: 1;
    animation: pjDrawTrend 1.45s cubic-bezier(.22,.61,.36,1) .12s forwards;
    vector-effect: non-scaling-stroke;
  }
  @keyframes pjDrawTrend { from { stroke-dashoffset: 1; opacity: .15; } to { stroke-dashoffset: 0; opacity: 1; } }
  .trend-point { transform-box: fill-box; transform-origin: center; cursor: crosshair; }
  .trend-point:hover { r: 7 !important; stroke-width: 4; }
  .updated-label {
    padding: 8px 11px;
    width: fit-content;
    margin-left: auto;
    border: 1px solid var(--pj-border);
    border-radius: 999px;
    background: var(--pj-glass-faint);
    box-shadow: 0 8px 24px rgba(15,23,42,.045);
  }
  .journey-empty {
    position: relative;
    overflow: hidden;
    min-height: 380px;
    display: grid;
    place-items: center;
    align-content: center;
    background: linear-gradient(145deg, var(--pj-glass-hi), var(--pj-glass-lo)) !important;
    border: 1px solid rgba(99,102,241,.12) !important;
    box-shadow: 0 24px 54px rgba(15,23,42,.08), inset 0 1px 0 var(--pj-edge) !important;
  }
  .empty-icon {
    position: relative;
    z-index: 1;
    display: grid;
    place-items: center;
    width: 78px;
    height: 78px;
    margin-bottom: 18px !important;
    border-radius: 24px;
    background: linear-gradient(145deg, rgba(99,102,241,.13), rgba(6,182,212,.10));
    border: 1px solid rgba(99,102,241,.12);
    box-shadow: 0 16px 32px rgba(99,102,241,.12);
  }
  .performance-loading { min-height: 320px; display: grid; place-items: center; align-content: center; gap: 14px; color: var(--pj-muted); font-size: 14px; }
  .loading-orbit {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    border: 3px solid rgba(99,102,241,.11);
    border-top-color: var(--pj-brand);
    border-right-color: #06b6d4;
    animation: pjSpin .9s linear infinite;
  }
  @keyframes pjSpin { to { transform: rotate(360deg); } }
  .header-action-btn, .empty-join-btn, .performance-content button { position: relative; overflow: hidden; transform: translateZ(0); }
  .header-action-btn { transition: transform .22s cubic-bezier(.2,.75,.2,1), background .22s ease, border-color .22s ease, box-shadow .22s ease; }
  .header-action-btn:not(:disabled):hover { transform: translateY(-3px) scale(1.02); background: rgba(255,255,255,.17) !important; border-color: rgba(255,255,255,.50) !important; }
  .empty-join-btn { box-shadow: 0 14px 30px rgba(79,70,229,.22); transition: transform .28s cubic-bezier(.2,.75,.2,1), box-shadow .28s ease, filter .28s ease; }
  .empty-join-btn:hover { transform: translateY(-4px) scale(1.025); filter: saturate(1.07) brightness(1.04); }
  .pj-icon-tile { display: inline-grid; place-items: center; flex-shrink: 0; border-radius: 13px; color: var(--pj-icon); background: var(--pj-tile-bg); border: 1px solid var(--pj-tile-border); box-sizing: border-box; }
  .pj-icon-tile--pos { color: var(--pj-pos); background: color-mix(in srgb, var(--pj-pos) 12%, var(--pj-card)); border-color: color-mix(in srgb, var(--pj-pos) 26%, var(--pj-border)); }
  .pj-icon-tile--neg { color: var(--pj-neg); background: color-mix(in srgb, var(--pj-neg) 11%, var(--pj-card)); border-color: color-mix(in srgb, var(--pj-neg) 26%, var(--pj-border)); }
  .pj-icon-tile--warn { color: #f97706; background: color-mix(in srgb, #f97316 12%, var(--pj-card)); border-color: color-mix(in srgb, #f97316 28%, var(--pj-border)); }
  .pj-icon-tile--info { color: var(--pj-info); background: color-mix(in srgb, #4f46e5 11%, var(--pj-card)); border-color: color-mix(in srgb, #4f46e5 24%, var(--pj-border)); }
  .performance-section-heading > span:first-child { font-size: 13px !important; font-weight: 800 !important; letter-spacing: .13em !important; }
  /* Symbol tiles fade between their unique colours instead of repainting abruptly. */
  .pj-icon-tile { transition: background .2s ease, border-color .2s ease; }
  .pj-nav-pill {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid var(--pj-border);
    background: var(--pj-card);
    color: var(--pj-muted);
    font-family: inherit;
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;
    cursor: pointer;
    box-shadow: 0 1px 3px rgba(15,23,42,.05);
    transition: background .16s ease, border-color .16s ease, box-shadow .16s ease, color .16s ease;
  }
  .pj-nav-pill:hover { color: var(--pj-ink); border-color: color-mix(in srgb, var(--pj-blue) 45%, var(--pj-border)); }
  .pj-nav-pill[aria-current='location'] {
    background: linear-gradient(135deg, #142b63 0%, #2f55b0 100%);
    border-color: color-mix(in srgb, #5f86ec 55%, #142b63);
    color: #fff;
    font-weight: 850;
    box-shadow: 0 6px 16px rgba(30,58,138,.32);
  }
  .session-view-button {
    border: 1px solid color-mix(in srgb, var(--pj-brand) 22%, var(--pj-border));
    color: var(--pj-brand);
    background: color-mix(in srgb, var(--pj-brand) 7%, var(--pj-card));
    border-radius: 9px;
    padding: 7px 11px;
    font-weight: 750;
    font-size: 12px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: transform .2s ease, background .2s ease;
  }
  .session-view-button:hover { transform: translateY(-1px); background: color-mix(in srgb, var(--pj-brand) 13%, var(--pj-card)); }
  .streak-grid span { transition: transform .15s ease; }
  .streak-grid span:hover { transform: scale(1.2); z-index: 2; }
  /* ---- Rank ladder ---- */
  .rl-root { flex: 1; display: flex; flex-direction: column; justify-content: center; min-width: 0; }
  .rl-grid { flex: 1; display: grid; grid-template-columns: minmax(76px, 26%) minmax(0, 1fr) auto; column-gap: 12px; row-gap: 6px; align-items: center; min-width: 0; }
  .rl-name { min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .rl-name > span { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; font-size: 12px; font-weight: 700; line-height: 1.3; color: var(--text-primary); }
  .rl-name > em {
    width: fit-content;
    font-style: normal;
    font-size: 9.5px;
    font-weight: 800;
    letter-spacing: .08em;
    text-transform: uppercase;
    padding: 2px 7px;
    border-radius: 999px;
    color: var(--pj-info);
    background: color-mix(in srgb, var(--pj-info) 13%, transparent);
  }
  .rl-track { position: relative; height: 46px; min-width: 0; }
  .rl-track::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 8px; margin-top: -4px; border-radius: 999px; background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
  .rl-rail { position: absolute; left: 16px; right: 16px; top: 0; bottom: 0; }
  .rl-fill {
    position: absolute;
    left: -16px;
    top: 50%;
    height: 8px;
    margin-top: -4px;
    width: calc(var(--rl-pos) + 16px);
    border-radius: 999px;
    background: linear-gradient(90deg, color-mix(in srgb, var(--rl-tier) 6%, transparent), var(--rl-tier));
    transform-origin: left center;
    animation: rlGrow .9s cubic-bezier(.22,.61,.36,1) both;
  }
  @keyframes rlGrow { from { transform: scaleX(0); opacity: .3; } to { transform: scaleX(1); opacity: 1; } }
  .rl-tick { position: absolute; top: 50%; width: 3px; height: 3px; margin: -1.5px 0 0 -1.5px; border-radius: 50%; background: color-mix(in srgb, var(--text-primary) 30%, transparent); }
  .rl-dot {
    position: absolute;
    top: 50%;
    left: var(--rl-pos);
    transform: translate(-50%, -50%);
    min-width: 30px;
    height: 30px;
    padding: 0 5px;
    box-sizing: border-box;
    display: grid;
    place-items: center;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 850;
    color: var(--rl-text);
    background: var(--rl-tier);
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--rl-tier) 22%, transparent);
    transition: transform .2s ease;
    cursor: default;
  }
  .rl-track:hover .rl-dot { transform: translate(-50%, -50%) scale(1.12); }
  .rl-delta {
    min-width: 48px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 3px;
    padding: 4px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 800;
    white-space: nowrap;
    color: var(--pj-neutral);
    background: color-mix(in srgb, var(--pj-neutral) 11%, transparent);
  }
  .rl-delta--pos { color: var(--pj-pos); background: color-mix(in srgb, var(--pj-pos) 14%, transparent); }
  .rl-delta--neg { color: var(--pj-neg); background: color-mix(in srgb, var(--pj-neg) 13%, transparent); }
  .rl-axis { min-width: 0; margin-top: 2px; }
  .rl-axis-rail { position: relative; height: 18px; margin: 0 16px; }
  .rl-axis-rail span { position: absolute; top: 2px; transform: translateX(-50%); font-size: 11px; color: var(--text-secondary); }
  .rl-axis-note { display: flex; justify-content: space-between; gap: 8px; padding-top: 7px; border-top: 1px solid var(--border-color); font-size: 10.5px; font-weight: 700; color: var(--text-secondary); }
  /* ---- Performance Explorer ---- */
  .weekly-accuracy-card, .rt-card { height: 100% !important; min-width: 0 !important; align-self: stretch; box-sizing: border-box; }
  .rt-card { overflow: hidden !important; }
  .rt-radial-layout { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1fr); align-items: center; gap: 14px; width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; }
  .rt-radial-visual { min-width: 0; width: 100%; max-width: 100%; box-sizing: border-box; }
  .rt-radial-visual > svg { display: block; width: 100%; max-width: 310px; height: auto; margin: 0 auto; overflow: visible; }
  .rt-radial-scale { display: flex; justify-content: center; align-items: center; flex-wrap: wrap; gap: 6px 10px; margin-top: 8px; color: var(--text-secondary); font-size: 10.5px; text-align: center; }
  .rt-radial-scale span { display: inline-flex; align-items: center; gap: 5px; }
  .rt-radial-scale i { width: 9px; height: 9px; border-radius: 50%; display: inline-block; border: 1px solid transparent; }
  .rt-radial-scale .rt-range-fast { background: #24439b; }
  .rt-radial-scale .rt-range-medium { background: #168a83; }
  .rt-radial-scale .rt-range-slow { background: #d99127; }
  .rt-radial-hint { flex-basis: 100%; margin-bottom: 1px; }
  .rt-session-list { display: flex; flex-direction: column; justify-content: center; gap: 10px; min-width: 0; width: 100%; max-width: 100%; box-sizing: border-box; }
  .rt-session-row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    width: 100%;
    max-width: 100%;
    min-height: 54px;
    padding: 8px 10px;
    box-sizing: border-box;
    border: 1px solid color-mix(in srgb, var(--pj-brand) 16%, var(--pj-border));
    border-radius: 15px;
    background: color-mix(in srgb, var(--pj-brand) 6%, var(--pj-card));
  }
  .rt-session-number { flex: 0 0 29px; width: 29px; height: 29px; display: grid; place-items: center; border-radius: 50%; color: #29428f; background: #e8edfb; border: 1px solid #bdc9ec; font-size: 12px; font-weight: 850; }
  .rt-session-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary); font-size: 12.5px; font-weight: 750; }
  .rt-session-value { flex: 0 0 auto; color: var(--text-primary); font-size: 14px; font-weight: 900; white-space: nowrap; }
  .rt-session-delta { flex: 0 0 27px; width: 27px; height: 27px; display: grid; place-items: center; border-radius: 50%; font-size: 14px; font-weight: 900; }
  .rt-session-delta--better { color: #27834a; background: rgba(39,131,74,.13); }
  .rt-session-delta--worse { color: #c23b45; background: rgba(194,59,69,.13); }
  .rt-session-delta--neutral { color: var(--text-secondary); background: var(--pj-soft); }
  /* ---- Performance Insights ---- */
  .insight-rows { display: grid; gap: 11px; }
  .insight-row {
    --insight-tone: #a16207;
    display: flex;
    align-items: center;
    gap: 15px;
    min-width: 0;
    padding: 13px 16px;
    border: 1px solid color-mix(in srgb, var(--insight-tone) 25%, var(--pj-border));
    border-radius: 17px;
    background: color-mix(in srgb, var(--insight-tone) 7%, var(--pj-card));
  }
  .insight-row--info { --insight-tone: #6257e8; border-color: color-mix(in srgb, var(--insight-tone) 30%, var(--pj-border)); background: color-mix(in srgb, var(--insight-tone) 6%, var(--pj-card)); }
  .insight-row-tag {
    flex: 0 0 115px;
    min-height: 35px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 7px;
    padding: 6px 11px;
    border-radius: 999px;
    color: color-mix(in srgb, var(--insight-tone) 82%, var(--pj-ink));
    background: color-mix(in srgb, var(--insight-tone) 11%, var(--pj-card));
    border: 1px solid color-mix(in srgb, var(--insight-tone) 22%, var(--pj-border));
    font-size: 12px;
    font-weight: 850;
    white-space: nowrap;
  }
  .insight-row-copy { display: block; min-width: 0; color: var(--text-primary); font-size: 13px; line-height: 1.55; }
  .insight-row-copy strong { color: var(--text-primary); font-weight: 850; }
  .insight-row-dash, .insight-row-description { color: var(--text-secondary); font-weight: 450; }
  @media (max-width: 900px) { .streak-grid { grid-template-columns: repeat(14, minmax(7px, 1fr)) !important; } }
  @media (max-width: 760px) {
    .rt-radial-layout { grid-template-columns: minmax(0, 1fr); gap: 14px; }
    .rt-radial-visual > svg { max-width: 285px; }
    .weekly-accuracy-card, .rt-card { height: auto !important; }
  }
  @media (max-width: 600px) {
    .insight-row { align-items: flex-start; gap: 10px; padding: 11px 12px; }
    .insight-row-tag { flex-basis: 92px; min-height: 31px; font-size: 11px; }
    .insight-row-copy { font-size: 12px; }
  }
  @media (max-width: 520px) {
    .streak-grid { grid-template-columns: repeat(7, minmax(10px, 1fr)) !important; }
    .rl-grid { grid-template-columns: minmax(64px, 28%) minmax(0, 1fr) auto; column-gap: 8px; }
    .rl-axis-note span:nth-child(2) { display: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .performance-shell, .performance-content > *, .performance-metric, .trend-line, .trend-point, .loading-orbit, .journey-empty, .empty-icon, .empty-join-btn, .updated-label, .rl-fill {
      animation: none !important;
    }
  }
`

function StudentPerformancePage({ embedded = false, classId: embeddedClassId = null } = {}) {
  const isMobile = useIsMobile()
  const navigate = useNavigate()
  const location = useLocation()
  const { user, token } = useAuthStore()
  const [data, setData] = useState(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [classes, setClasses] = useState([])
  const routeClassId = location.pathname.match(/^\/student\/classes\/([^/]+)/)?.[1]
  const queryClassId = new URLSearchParams(location.search).get('classId')
  const [selectedClassId, setSelectedClassId] = useState(embeddedClassId || routeClassId || queryClassId || location.state?.classId || 'all')
  const [activeSection, setActiveSection] = useState('recent-changes')
  const isNavigationScrollingRef = useRef(false)
  const navigationScrollTimeoutRef = useRef(null)

  useEffect(() => {
    const currentClassId = embeddedClassId || routeClassId || queryClassId || location.state?.classId
    if (currentClassId) setSelectedClassId(currentClassId)
  }, [embeddedClassId, routeClassId, queryClassId, location.state])

  useEffect(() => {
    if (!token) return undefined
    let cancelled = false
    classApi.getAll()
      .then(payload => {
        if (!cancelled) setClasses((payload?.classes || []).filter(cls => cls?.memberStatus !== 'pending'))
      })
      .catch(err => console.error('Failed to load classes for performance filter:', err))
    return () => { cancelled = true }
  }, [token])

  const fetchPerformance = useCallback(async (silent = false) => {
    if (!token || !user?._id) return
    if (!silent) setIsLoading(true)
    setError('')
    try {
      const query = selectedClassId !== 'all' ? `?classId=${encodeURIComponent(selectedClassId)}` : ''
      const res = await fetch(`${API_URL}/responses/performance/student/${user._id}${query}`, {
        headers: { Authorization: `Bearer ${token}` }
      })
      const payload = await res.json().catch(() => null)
      if (!res.ok) throw new Error(payload?.error || `Failed to load performance (${res.status})`)
      // Keep the same object when nothing changed so memoized charts skip re-rendering.
      setData(prev => (JSON.stringify(prev) === JSON.stringify(payload) ? prev : payload))
      setLastUpdated(new Date())
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Failed to fetch student performance:', err)
        setError(err.message || 'Failed to load performance')
      }
    } finally {
      if (!silent) setIsLoading(false)
    }
  }, [token, user?._id, selectedClassId])

  useEffect(() => {
    fetchPerformance()
  }, [fetchPerformance])

  // Keep the navigation highlight in sync with the section currently being viewed.
  // PERF: the section offsets are measured once and cached, so scrolling only reads
  // `window.scrollY` (no getBoundingClientRect per frame). The old version forced a
  // synchronous layout of the whole page on every animation frame, which made the
  // page stutter while scrolling. Cached offsets are refreshed on resize, when the
  // scrolling finishes, and whenever a section changes size (ResizeObserver).
  useEffect(() => {
    if (!data?.history?.length) return undefined

    let rafId = null
    let sections = []

    const readSections = () => Array.from(document.querySelectorAll('[data-performance-section]')).map(link => {
      const id = link.getAttribute('data-performance-section')
      const el = id ? document.getElementById(id) : null
      return { id, el, top: 0 }
    })

    const measure = () => {
      const scrollY = window.scrollY
      sections = readSections().map(section => ({
        ...section,
        top: section.el ? section.el.getBoundingClientRect().top + scrollY : Number.POSITIVE_INFINITY
      }))
    }

    const compute = () => {
      rafId = null
      // Do not let intermediate sections steal the highlight during a navigation click.
      if (isNavigationScrollingRef.current) return
      // Self-heal in case the navigation pills were not mounted yet.
      if (!sections.length) measure()
      const scrollY = window.scrollY
      let currentId = sections[0]?.id || 'recent-changes'
      for (const s of sections) {
        if (s.top - scrollY <= 150) currentId = s.id
      }
      setActiveSection(previous => previous === currentId ? previous : currentId)
    }
    const schedule = () => { if (rafId == null) rafId = window.requestAnimationFrame(compute) }

    const onResize = () => { measure(); schedule() }
    const finishNavigationScroll = () => {
      if (isNavigationScrollingRef.current) {
        isNavigationScrollingRef.current = false
        if (navigationScrollTimeoutRef.current) {
          window.clearTimeout(navigationScrollTimeoutRef.current)
          navigationScrollTimeoutRef.current = null
        }
      }
      measure()
      schedule()
    }

    measure()
    compute()

    // The pills are rendered by the same commit that produced the data, but a slow
    // first paint can delay them — measure once more a moment later.
    const retryTimer = window.setTimeout(() => { measure(); compute() }, 250)

    // Sections grow when their charts render, so the cached offsets are refreshed
    // whenever one of them resizes — never inside a scroll frame.
    let resizeObserver = null
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => { measure(); schedule() })
      sections.forEach(section => { if (section.el) resizeObserver.observe(section.el) })
      // The page height changes when a chart finishes rendering, which moves the
      // sections below it — the body observer catches that.
      if (document.body) resizeObserver.observe(document.body)
    }

    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', onResize)
    window.addEventListener('scrollend', finishNavigationScroll)
    return () => {
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scrollend', finishNavigationScroll)
      window.clearTimeout(retryTimer)
      if (resizeObserver) resizeObserver.disconnect()
      if (rafId != null) window.cancelAnimationFrame(rafId)
      if (navigationScrollTimeoutRef.current) {
        window.clearTimeout(navigationScrollTimeoutRef.current)
        navigationScrollTimeoutRef.current = null
      }
    }
  }, [data?.history?.length, selectedClassId])

  // A completed session changes the journey state only after it ends. A modest refresh interval lets
  // an already-open dashboard pick up a newly completed session without touching the live room flow.
  // Skips refreshing while the tab is hidden.
  useEffect(() => {
    if (!token) return undefined
    const id = window.setInterval(() => {
      if (!document.hidden) fetchPerformance(true)
    }, 60000)
    return () => window.clearInterval(id)
  }, [token, fetchPerformance])

  const summary = data?.summary
  const history = data?.history || EMPTY_HISTORY
  const hasHistory = history.length > 0
  const chartTrends = useMemo(() => ({
    score: (data?.trends?.score || []).slice(-5),
    accuracy: (data?.trends?.accuracy || []).slice(-5),
    rank: (data?.trends?.rank || []).slice(-5)
  }), [data])
  const answeringPattern = data?.answeringPattern || EMPTY_PATTERN
  const attendedHistory = useMemo(() => history.filter(item => item.attended), [history])
  const chartHistoryCount = attendedHistory.length
  const recent = summary?.recentComparison
  const selectedClassIndex = classes.findIndex(cls => cls._id === selectedClassId)
  const chartTheme = selectedClassId === 'all' ? CLASS_PALETTE[0] : CLASS_PALETTE[(selectedClassIndex + 1) % CLASS_PALETTE.length]

  const sections = [
    { id: 'recent-changes', label: 'Recent Changes' },
    { id: 'your-week', label: 'Your Week' },
    { id: 'best-weakest-performance', label: 'Best & Weakest Performance' },
    { id: 'answering-pattern', label: 'Answering Pattern' },
    { id: 'performance-insights', label: 'Performance Insights' },
    { id: 'advanced-performance-lab', label: 'Performance Explorer' }
  ]

  const handleSectionNav = (id) => {
    setActiveSection(id)
    isNavigationScrollingRef.current = true
    if (navigationScrollTimeoutRef.current) window.clearTimeout(navigationScrollTimeoutRef.current)
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    navigationScrollTimeoutRef.current = window.setTimeout(() => {
      isNavigationScrollingRef.current = false
      navigationScrollTimeoutRef.current = null
      const links = document.querySelectorAll('[data-performance-section]')
      let currentId = links[0]?.getAttribute('data-performance-section') || id
      links.forEach(link => {
        const linkId = link.getAttribute('data-performance-section')
        const section = linkId ? document.getElementById(linkId) : null
        if (section && section.getBoundingClientRect().top <= 150) currentId = linkId
      })
      setActiveSection(currentId)
    }, 1600)
  }

  return (
    <>
      <style>{PERFORMANCE_STYLES}</style>

      <div className="performance-shell" style={{ '--selected-chart-color': chartTheme.main, '--selected-chart-soft': chartTheme.soft, display: 'flex', flexDirection: 'column', minHeight: embedded ? 'auto' : '100vh', background: 'var(--bg-primary)', fontFamily: '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif' }}>
        {!embedded && <Sidebar user={user} />}
        <main style={{ flex: 1, minWidth: 0, marginLeft: embedded ? 0 : 'var(--sidebar-width, 240px)' }}>
          {!embedded && (
          <header className="performance-header" style={{ background: 'var(--header-bg)', color: '#fff', padding: isMobile ? '20px 16px 22px' : '28px 32px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 18, paddingLeft: isMobile ? 48 : 0, minWidth: 0 }}>
                {!isMobile && <span className="pj-header-tile" aria-hidden="true"><UiIcon name="trending" size={30} /></span>}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12, opacity: 0.78, letterSpacing: '0.08em', textTransform: 'uppercase', fontWeight: 700 }}>Student Analytics</div>
                  <h1 style={{ margin: '7px 0 0', fontSize: isMobile ? 23 : 30, lineHeight: 1.15, letterSpacing: '-0.035em' }}>My Growth</h1>
                  <p style={{ margin: '8px 0 0', opacity: 0.86, fontSize: 14 }}>Track your progress and keep improving with every completed live session.</p>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 16 }}>
                    <label htmlFor="performance-class-filter" style={{ fontSize: 12, fontWeight: 750, color: 'rgba(255,255,255,.88)' }}>View performance for</label>
                    <select
                      id="performance-class-filter"
                      value={selectedClassId}
                      onChange={event => setSelectedClassId(event.target.value)}
                      style={{
                        minWidth: isMobile ? '100%' : 220,
                        maxWidth: '100%',
                        padding: '10px 13px',
                        borderRadius: 10,
                        border: '1px solid rgba(255,255,255,.32)',
                        background: 'rgba(255,255,255,.12)',
                        color: '#fff',
                        fontSize: 13,
                        fontWeight: 700,
                        outline: 'none',
                        cursor: 'pointer'
                      }}
                    >
                      <option value="all" style={{ color: '#111827', background: '#fff' }}>All Classes</option>
                      {classes.map(cls => (
                        <option key={cls._id} value={cls._id} style={{ color: '#111827', background: '#fff' }}>{cls.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button className="header-action-btn" onClick={() => fetchPerformance()} disabled={isLoading} style={{ border: '1px solid rgba(255,255,255,0.28)', background: 'rgba(255,255,255,0.1)', color: '#fff', borderRadius: 10, padding: '9px 12px', fontWeight: 700, cursor: isLoading ? 'wait' : 'pointer' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}><UiIcon name="refresh" size={15} />{isLoading ? 'Refreshing…' : 'Refresh'}</span></button>
                <ThemeToggle />
                <ProfileDropdown />
              </div>
            </div>
          </header>
          )}

          <section className="performance-content" style={{ padding: embedded ? (isMobile ? '16px 12px 20px' : '20px 24px 28px') : (isMobile ? '16px 14px 24px' : '24px 24px 32px'), width: '100%', maxWidth: 1500, margin: '0 auto', boxSizing: 'border-box' }}>
            {lastUpdated && !error && <div className="updated-label" style={{ marginBottom: 14, display: 'flex', justifyContent: 'flex-end', color: 'var(--text-secondary)', fontSize: 12 }}>Updated {lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>}

            {error && <div role="alert" style={{ marginBottom: 16, padding: '13px 15px', borderRadius: 14, border: '1px solid rgba(239,68,68,0.28)', background: 'rgba(239,68,68,0.08)', color: 'var(--text-primary)', fontSize: 14 }}><strong>Couldn’t load your performance.</strong> {error}<button onClick={() => fetchPerformance()} style={{ marginLeft: 10, border: 'none', background: 'transparent', color: 'var(--accent)', fontWeight: 700, cursor: 'pointer' }}>Try again</button></div>}

            {!isLoading && hasHistory && <nav aria-label="Performance section navigation" className="pj-section-nav" style={{ position: 'sticky', top: 0, zIndex: 50, display: 'flex', flexWrap: 'nowrap', gap: 8, overflowX: 'auto', padding: '10px 0 12px', marginBottom: 12, scrollbarWidth: 'thin', WebkitOverflowScrolling: 'touch', background: 'var(--bg-primary)', borderBottom: '1px solid var(--border-color)' }}>
              {sections.map(item => (
                <button
                  type="button"
                  key={item.id}
                  data-performance-section={item.id}
                  aria-current={activeSection === item.id ? 'location' : undefined}
                  onClick={() => handleSectionNav(item.id)}
                  className="pj-nav-pill"
                >
                  {item.label}
                </button>
              ))}
            </nav>}

            {isLoading && !data ? (
              <div className="performance-loading" aria-live="polite"><div className="loading-orbit" aria-hidden="true" /><div>Loading your performance journey…</div></div>
            ) : !hasHistory ? (
              <div className="journey-empty-wrap"><EmptyState onJoin={() => navigate('/student/join-room')} /></div>
            ) : (
              <>
                {/* Primary KPIs: the rank and session-attendance cards were replaced by question metrics. */}
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, minmax(0, 1fr))' : 'repeat(3, minmax(0, 1fr))', gap: 16, marginBottom: 20 }}>
                  <MPerformanceMetric label="Overall Accuracy" value={`${summary?.overallAccuracy ?? 0}%`} caption="Correct answers out of attempted" icon="target" uid="metric-accuracy" />
                  <MPerformanceMetric label="Average Score" value={`${summary?.averageScore ?? 0}%`} caption={`Across ${summary?.totalSessions ?? chartHistoryCount} attended sessions`} icon="star" uid="metric-score" />
                  <MPerformanceMetric label="Questions Attempted" value={summary?.attemptedQuestions ?? 0} caption="Answers submitted" icon="pencil" uid="metric-attempted" />
                  <MPerformanceMetric label="Correct Answers" value={summary?.correctAnswers ?? 0} caption="Correctly answered" icon="checkCircle" tone="pos" uid="metric-correct" />
                  <MPerformanceMetric label="Incorrect Answers" value={summary?.incorrectAnswers ?? 0} caption="Answers to review" icon="xCircle" tone="neg" uid="metric-incorrect" />
                  <MPerformanceMetric label="Missed Questions" value={summary?.missedQuestions ?? 0} caption="Questions left unanswered" icon="skip" tone="warn" uid="metric-missed" />
                </div>

                <MRecentChangesSection history={attendedHistory} recent={recent} isMobile={isMobile} />

                <MAttendanceStreak history={history} isMobile={isMobile} />

                {/* Journey charts: each uses its own colour (blue / violet / indigo); Speed vs Accuracy sits beside Rank Journey. */}
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 18, marginBottom: 20, alignItems: 'stretch' }}>
                  <div className="chart-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, padding: isMobile ? 16 : 22, boxShadow: 'var(--shadow-md)', minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 14 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                        <IconTile name="trending" uid="journey-score" size={44} iconSize={22} />
                        <div><h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 19 }}>Score Journey</h2><p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 13 }}>Your score across each completed session.</p></div>
                      </div>
                    </div>
                    <div style={{ color: JOURNEY_COLORS.score }}><MTrendLine points={chartTrends.score} yLabel="Score (%)" color={JOURNEY_COLORS.score} /></div>
                  </div>

                  <div className="chart-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, padding: isMobile ? 16 : 22, boxShadow: 'var(--shadow-md)', minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <IconTile name="target" uid="journey-accuracy" size={42} iconSize={21} />
                        <div><h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 18 }}>Accuracy Trend</h2><p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>Session accuracy with an overall average reference.</p></div>
                      </div>
                    </div>
                    <MAccuracyBarChart points={chartTrends.accuracy} color={JOURNEY_COLORS.accuracy} />
                  </div>

                  <div className="chart-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, padding: isMobile ? 16 : 22, boxShadow: 'var(--shadow-md)', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <IconTile name="trophy" uid="journey-rank" size={42} iconSize={21} />
                        <div><h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 18 }}>Rank Journey</h2><p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>Rank movement across sessions; a smaller rank number is better.</p></div>
                      </div>
                    </div>
                    <MRankJourneyChart points={chartTrends.rank} color={JOURNEY_COLORS.rank} />
                  </div>

                  <div className="chart-card" style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 22, padding: isMobile ? 16 : 22, boxShadow: 'var(--shadow-md)', minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0 }}>
                        <IconTile name="zap" uid="journey-speed" size={42} iconSize={21} />
                        <div><h2 style={{ margin: 0, color: 'var(--text-primary)', fontSize: 18 }}>Speed vs Accuracy</h2><p style={{ margin: '5px 0 0', color: 'var(--text-secondary)', fontSize: 12 }}>Does answering faster help or hurt? Each numbered dot is one session.</p></div>
                      </div>
                    </div>
                    <MSpeedAccuracyChart history={attendedHistory} />
                  </div>
                </div>

                <MPerformanceHighlights best={summary?.bestPerformance} weakest={summary?.weakestPerformance} history={attendedHistory} isMobile={isMobile} navigate={navigate} embedded={embedded} selectedClassId={selectedClassId} embeddedClassId={embeddedClassId} />

                <MAnsweringPatternSection summary={summary} history={history} answeringPattern={answeringPattern} isMobile={isMobile} />

                <MAddedAnalyticsSection history={attendedHistory} isMobile={isMobile} />
              </>
            )}
          </section>
        </main>
      </div>
    </>
  )
}

export default StudentPerformancePage