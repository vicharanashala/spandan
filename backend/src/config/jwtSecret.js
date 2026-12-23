// The secret that signs and verifies every login token (HTTP, sockets, Google OAuth state). There used to be
// a public fallback ('your-secret-key-change-in-production', visible in the repo): if JWT_SECRET was ever
// missing, anyone could forge a token for any user, admin included. Outside tests the server now refuses to
// start without a real secret.
//
// Read at USE time, not at import: in this ESM app the imports run before index.js calls dotenv.config().
const PLACEHOLDERS = new Set([
  'your-secret-key-change-in-production', // the old code fallback
  'your-super-secret-jwt-string-here' // backend/.env.example
])
const MIN_LENGTH = 32

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET
  if (process.env.NODE_ENV === 'test') return secret || 'your-secret-key-change-in-production' // unchanged for tests
  if (!secret || secret.length < MIN_LENGTH || PLACEHOLDERS.has(secret)) {
    throw new Error(`JWT_SECRET must be set to a random string of at least ${MIN_LENGTH} characters ` +
      '(e.g. `openssl rand -hex 32`); refusing to run with a missing, short or placeholder secret.')
  }
  return secret
}

// Called once at startup so a bad config stops the process immediately with a clear message.
export function assertJwtSecret() {
  getJwtSecret()
}
