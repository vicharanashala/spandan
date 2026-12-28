import React from 'react'
import { render, screen } from '@testing-library/react'
import LiveCaptionsBar, { SUBTITLE_LANGUAGE_OPTIONS } from '../components/LiveCaptionsBar'

describe('LiveCaptionsBar subtitle languages', () => {
  it('exposes Off plus the 7 supported languages and excludes removed ones', () => {
    expect(SUBTITLE_LANGUAGE_OPTIONS).toEqual([
      { code: 'off', label: 'Off' },
      { code: 'hi', label: 'Hindi' },
      { code: 'mr', label: 'Marathi' },
      { code: 'ta', label: 'Tamil' },
      { code: 'bn', label: 'Bengali' },
      { code: 'te', label: 'Telugu' },
      { code: 'ml', label: 'Malayalam' },
      { code: 'gu', label: 'Gujarati' }
    ])

    const codes = SUBTITLE_LANGUAGE_OPTIONS.map(o => o.code)
    for (const removed of ['es', 'fr', 'de', 'ar', 'zh', 'ja']) {
      expect(codes).not.toContain(removed)
    }
  })

  it('displays full names for newly added languages', () => {
    render(
      <LiveCaptionsBar
        captions={[{ id: '1', text: 'నమస్కారం', originalText: 'Hello' }]}
        language="te"
        status="on"
        fontSize="medium"
        onFontSizeChange={() => {}}
        showOriginal={false}
        onToggleOriginal={() => {}}
      />
    )
    expect(screen.getByText('Live Captions (Telugu)')).toBeInTheDocument()
  })

  it('shows "Translating..." instead of English fallback while a cue translation is pending', () => {
    render(
      <LiveCaptionsBar
        captions={[{ id: '1', text: '', originalText: 'Hello students', pending: true }]}
        language="te"
        status="translating"
        fontSize="medium"
        onFontSizeChange={() => {}}
        showOriginal={false}
        onToggleOriginal={() => {}}
      />
    )
    expect(screen.getByText('Translating...')).toBeInTheDocument()
    expect(screen.queryByText('Hello students')).not.toBeInTheDocument()
  })
})
