const { cleanCaptionText } = require('../utils/captionCleaner.js')

describe('cleanCaptionText', () => {
  it('leaves normal sentences completely unchanged', () => {
    expect(cleanCaptionText("right so then okay, it's just")).toBe("right so then okay, it's just")
    expect(cleanCaptionText('Today we study Newton laws of motion and inertia.')).toBe('Today we study Newton laws of motion and inertia.')
    expect(cleanCaptionText('We spell h e l l o carefully')).toBe('We spell h e l l o carefully')
  })

  it('repairs spaced-out word fragments when no normal-length words exist', () => {
    expect(cleanCaptionText('wh at y ou un de rs ta nd')).toBe('what you understand')
  })

  it('strips speaker labels and participant IDs and repairs fragments', () => {
    expect(cleanCaptionText('>> 2 3F 30 04 18 6 VI SH NU K UM AR J HA : Sa id')).toBe('Said')
  })

  it('collapses repeated spaces and strips plain speaker labels', () => {
    expect(cleanCaptionText('>> DR SMITH :   Hello   world   today  ')).toBe('Hello world today')
  })

  it('strips standalone alphanumeric participant IDs', () => {
    expect(cleanCaptionText('23F3004186 welcome to class')).toBe('welcome to class')
  })

  it('fixes spacing around apostrophes and punctuation without altering words', () => {
    expect(cleanCaptionText("it ' s just right , okay ?")).toBe("it's just right, okay?")
    expect(cleanCaptionText("don ' t forget we ' re testing this .")).toBe("don't forget we're testing this.")
  })

  it('leaves math terms and equations unchanged', () => {
    expect(cleanCaptionText('f(x) = x^2 + 2x + 1, where x >= 0')).toBe('f(x) = x^2 + 2x + 1, where x >= 0')
    expect(cleanCaptionText('sin(x) + cos(x) = 1')).toBe('sin(x) + cos(x) = 1')
    expect(cleanCaptionText('ratio a : b = 2 : 3')).toBe('ratio a : b = 2 : 3')
  })

  it('never glues normal short words when a cue contains normal-length words', () => {
    expect(cleanCaptionText('so it is up to us to understand the graph')).toBe('so it is up to us to understand the graph')
  })
})
