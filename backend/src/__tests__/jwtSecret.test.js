// The login-token secret: outside tests the server must refuse a missing, short or placeholder JWT_SECRET
// (it used to fall back to a public string, letting anyone forge a token for any user).
import { getJwtSecret, assertJwtSecret } from '../config/jwtSecret.js'

describe('JWT secret guard', () => {
  const saved = { secret: process.env.JWT_SECRET, env: process.env.NODE_ENV }
  afterEach(() => {
    process.env.JWT_SECRET = saved.secret
    process.env.NODE_ENV = saved.env
    if (saved.secret === undefined) delete process.env.JWT_SECRET
  })
  const asProd = (secret) => {
    process.env.NODE_ENV = 'production'
    if (secret === undefined) delete process.env.JWT_SECRET
    else process.env.JWT_SECRET = secret
  }

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['short (31 chars)', 'a'.repeat(31)],
    ['the old code fallback', 'your-secret-key-change-in-production'],
    ['the .env.example placeholder', 'your-super-secret-jwt-string-here']
  ])('refuses a %s secret outside tests', (_label, secret) => {
    asProd(secret)
    expect(() => assertJwtSecret()).toThrow(/JWT_SECRET/)
    expect(() => getJwtSecret()).toThrow(/JWT_SECRET/)
  })

  it('accepts a real random secret (64 hex chars, like prod)', () => {
    const real = 'a3f1'.repeat(16)
    asProd(real)
    expect(getJwtSecret()).toBe(real)
    expect(() => assertJwtSecret()).not.toThrow()
  })

  it('also applies when NODE_ENV is unset (e.g. a dev box)', () => {
    delete process.env.NODE_ENV
    process.env.JWT_SECRET = 'short'
    expect(() => getJwtSecret()).toThrow(/JWT_SECRET/)
  })

  it('reads the value at call time (after dotenv has run)', () => {
    asProd(undefined)
    expect(() => getJwtSecret()).toThrow()
    process.env.JWT_SECRET = 'b'.repeat(40)
    expect(getJwtSecret()).toBe('b'.repeat(40))
  })

  it('tests keep their old behaviour', () => {
    process.env.NODE_ENV = 'test'
    process.env.JWT_SECRET = 'test-secret-key'
    expect(getJwtSecret()).toBe('test-secret-key')
  })
})
