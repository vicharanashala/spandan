// The plain-language summary of a room's settings shown under the console microphone.

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const PROVIDER_NAMES = { minimax: 'MiniMax', openai: 'OpenAI', anthropic: 'Claude', google: 'Gemini' }

// "2 questions every 2 minutes, 30 seconds to answer". An answer time of 0 / unset means the default
// 30 s everywhere (launch, student timer, server), so that is what is shown.
export const settingsSummary = (st) =>
  `${plural(st.questionsPerSegment || 0, 'question')} every ${plural(st.segmentTime || 10, 'minute')}, ${plural(st.timeToAnswer || 30, 'second')} to answer`

// "Medium · 100 points · MiniMax"
export const settingsDetails = (st) => {
  const provider = st.questionProvider || 'minimax'
  return [
    st.difficulty ? st.difficulty.charAt(0).toUpperCase() + st.difficulty.slice(1) + (st.adaptiveDifficulty ? ' (auto)' : '') : null,
    st.points != null ? plural(st.points, 'point') : null,
    PROVIDER_NAMES[provider] || provider,
  ].filter(Boolean).join(' · ')
}
