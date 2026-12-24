import React, { useSyncExternalStore } from 'react'
import { getEngineState, subscribeEngine } from '../services/browserTranscriber'

// One small line in the capture card: where the speech is being transcribed right now.
export const engineLabel = ({ mode, progress }) => {
  if (mode === 'device') return 'Transcribing on this device'
  if (mode === 'server') return 'Transcribing on server'
  if (mode === 'loading') {
    return progress != null
      ? `Transcribing on server · preparing this device ${Math.floor(progress * 100)}%`
      : 'Transcribing on server · preparing this device'
  }
  return null
}

export default function TranscriptionEngineNote({ style }) {
  const state = useSyncExternalStore(subscribeEngine, getEngineState)
  const label = engineLabel(state)
  if (!label) return null
  return (
    <span data-testid="transcription-engine" data-mode={state.mode}
      style={{ display: 'block', marginTop: '4px', fontSize: '11px', color: 'var(--text-secondary)', ...style }}>
      {label}
    </span>
  )
}
