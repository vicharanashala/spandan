// Pure, conservative helper for cleaning auto-generated / ASR YouTube & live caption text
// before display and before translation.
//
// NOTE: Sub-word XML tags (e.g. <s>) are stripped without inserting spaces in
// youtubeCaptionService.parseXmlCaptions. This cleaner acts only as a rare safety net:
// it NEVER alters a cue that contains normal-length words (4+ letters).

const COMMON_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'can', 'do', 'for', 'from',
  'go', 'had', 'has', 'have', 'he', 'her', 'his', 'how', 'i', 'if', 'in', 'into', 'is',
  'it', 'its', 'just', 'know', 'let', 'like', 'make', 'me', 'more', 'my', 'new', 'no',
  'not', 'now', 'of', 'on', 'one', 'or', 'our', 'out', 'said', 'say', 'see', 'she', 'so',
  'some', 'take', 'tell', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'they',
  'this', 'time', 'to', 'too', 'two', 'understand', 'under', 'stand', 'up', 'us', 'use',
  'very', 'want', 'was', 'way', 'we', 'well', 'were', 'what', 'when', 'where', 'which',
  'who', 'why', 'will', 'with', 'work', 'would', 'yes', 'you', 'your'
])

function segmentMergedWord(word) {
  const lower = word.toLowerCase()
  const n = lower.length
  if (n <= 4 || COMMON_WORDS.has(lower)) return word

  const dp = new Array(n + 1).fill(null)
  dp[0] = []
  for (let i = 0; i < n; i++) {
    if (!dp[i]) continue
    for (let j = i + 1; j <= Math.min(n, i + 14); j++) {
      const piece = lower.slice(i, j)
      if (COMMON_WORDS.has(piece)) {
        const candidate = [...dp[i], word.slice(i, j)]
        if (!dp[j] || candidate.length < dp[j].length) {
          dp[j] = candidate
        }
      }
    }
  }
  if (dp[n] && dp[n].length >= 2) {
    return dp[n].join(' ')
  }
  return word
}

function stripOuterPunct(tok) {
  return tok.replace(/^["'([{]+/g, '').replace(/[.,!?;:"'()[\]{}]+$/g, '')
}

function isShortAlphaToken(tok) {
  const bare = stripOuterPunct(tok)
  return /^[A-Za-z]{1,2}$/.test(bare)
}

function hasNormalLengthWord(tokens) {
  return tokens.some((tok) => {
    const bare = stripOuterPunct(tok)
    return /^[A-Za-z]{4,}$/.test(bare)
  })
}

function fixPunctuationSpacing(text) {
  // Fix contractions split around apostrophes: "it ' s" -> "it's", "don ' t" -> "don't"
  let out = text.replace(/\b([A-Za-z]+)\s*['’]\s*(s|t|re|ve|ll|d|m)\b/gi, "$1'$2")
  // Remove stray spaces before common sentence punctuation (without disturbing math like "x = 1" or "a : b")
  out = out.replace(/\s+([,.;!?])/g, '$1')
  return out
}

function repairRareSpacedFragments(text) {
  const tokens = text.split(' ').filter(Boolean)
  if (tokens.length < 2) return text

  // Never alter a cue that contains any normal-length alphabetic word (4+ chars).
  if (hasNormalLengthWord(tokens)) return text

  const alphaTokens = tokens.filter(t => /[A-Za-z]/.test(t))
  if (alphaTokens.length < 2) return text

  // Only repair when most tokens (at least 75%) are 1-2 letter fragments
  // (e.g. "wh at y ou un de rs ta nd", "Sa id").
  const shortCount = alphaTokens.filter(isShortAlphaToken).length
  if (shortCount / alphaTokens.length < 0.75) return text

  const out = []
  let i = 0
  while (i < tokens.length) {
    if (isShortAlphaToken(tokens[i])) {
      let j = i
      while (j < tokens.length && isShortAlphaToken(tokens[j])) j++
      if (j - i >= 2) {
        const last = tokens[j - 1]
        const trailMatch = last.match(/([.,!?;:"')\]}]+)$/)
        const trail = trailMatch ? trailMatch[1] : ''
        const coreTokens = tokens.slice(i, j).map((tok, idx) =>
          idx === j - i - 1 && trail ? tok.slice(0, -trail.length) : tok
        )
        const merged = coreTokens.join('')
        const segmented = segmentMergedWord(merged)
        out.push(`${segmented}${trail}`)
      } else {
        out.push(tokens[i])
      }
      i = j
    } else {
      out.push(tokens[i])
      i++
    }
  }

  return out.join(' ')
}

/**
 * Clean caption text before display and before translation:
 * - Strip speaker labels like ">> NAME :" and leading ">>" markers
 * - Strip standalone participant ID numbers (e.g. "23F3004186")
 * - Fix spacing around apostrophes and punctuation ("it ' s" -> "it's")
 * - Only repair spaced-out letter fragments when most tokens are 1-2 chars AND no normal-length words exist
 * - Collapse repeated whitespace and trim
 */
export function cleanCaptionText(raw) {
  if (typeof raw !== 'string') return ''
  let text = raw.replace(/\u00a0/g, ' ').replace(/[\r\n\t]+/g, ' ')

  // Strip speaker labels like ">> 2 3F 30 04 18 6 VI SH NU K UM AR J HA : Sa id" -> "Sa id"
  text = text.replace(/(?:^|\s)>{1,3}\s*[^:]{1,120}:\s*/g, ' ')
  // Strip any leftover leading speaker chevrons
  text = text.replace(/^\s*>{1,3}\s*/, '')
  // Strip standalone alphanumeric participant IDs (e.g. 23F3004186) or 7+ digit IDs
  text = text.replace(/\b(?=[A-Z0-9]*\d)(?=[A-Z0-9]*[A-Z])[A-Z0-9]{7,}\b/g, ' ')
  text = text.replace(/\b\d{7,}\b/g, ' ')

  // Collapse repeated spaces and fix apostrophe/punctuation spacing
  text = text.replace(/\s+/g, ' ').trim()
  if (!text) return ''

  text = fixPunctuationSpacing(text)
  text = repairRareSpacedFragments(text)

  return text.replace(/\s+/g, ' ').trim()
}
