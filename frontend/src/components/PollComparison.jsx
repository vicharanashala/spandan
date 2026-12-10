import React, { useState } from 'react'
import { cardStyle } from './InsightUI'

const outcomes = [
  ['wc', 'Incorrect, then correct'],
  ['cw', 'Correct, then incorrect'],
  ['cc', 'Correct on both'],
  ['ww', 'Incorrect on both'],
]

export default function PollComparison({ questions, heatmap, isMobile }) {
  const [firstId, setFirstId] = useState('')
  const [secondId, setSecondId] = useState('')
  const firstIndex = Math.max(0, questions.slice(0, -1).findIndex(q => q.id === firstId))
  const first = questions[firstIndex]
  const later = questions.slice(firstIndex + 1)
  const second = later.find(q => q.id === secondId) || later[0]
  if (!second) return null

  const a = heatmap.questionIds.indexOf(first.id)
  const b = heatmap.questionIds.indexOf(second.id)
  if (a < 0 || b < 0) return null
  const counts = { wc: 0, cw: 0, cc: 0, ww: 0 }
  for (const { cells } of heatmap.rows) {
    const pair = cells[a] + cells[b]
    if (Object.hasOwn(counts, pair)) counts[pair]++
  }
  const matched = Object.values(counts).reduce((sum, n) => sum + n, 0)
  const choices = list => list.map(q => <option key={q.id} value={q.id}>Q{q.n} · {q.text}</option>)

  return (
    <section className="insight-card poll-comparison" aria-label="Compare two polls" style={cardStyle(isMobile)}>
      <h3>Compare two polls</h3>
      <p>See how the same students answered an earlier and a later question.</p>
      <div className="poll-selectors">
        <label>Earlier poll<select value={first.id} onChange={e => setFirstId(e.target.value)}>{choices(questions.slice(0, -1))}</select></label>
        <label>Later poll<select value={second.id} onChange={e => setSecondId(e.target.value)}>{choices(later)}</select></label>
      </div>
      <div aria-live="polite" aria-atomic="true">
        <p><strong>{matched} of {heatmap.rows.length}</strong> students answered both polls.</p>
        {matched > 0 && <dl>{outcomes.map(([key, label]) => (
          <div key={key}><dt>{label}</dt><dd>{counts[key]}</dd></div>
        ))}</dl>}
      </div>
    </section>
  )
}
