// Reject request input that carries MongoDB operator keys ($ne, $gt, $in, $regex, $where, ...).
// Spandan's clients never send such keys, while several routes pass ids from the body or query
// straight into Mongo filters: an object such as {"$gte": "<id>"} would turn an equality check into a
// range query (e.g. read other rooms' questions). Query/body VALUES are untouched, only keys.
const MAX_DEPTH = 32

export function hasOperatorKey(value, depth = 0) {
  if (depth > MAX_DEPTH) return true
  if (Array.isArray(value)) return value.some((v) => hasOperatorKey(v, depth + 1))
  if (value && typeof value === 'object') {
    return Object.keys(value).some((k) => k.startsWith('$') || hasOperatorKey(value[k], depth + 1))
  }
  return false
}

export function rejectOperatorKeys(req, res, next) {
  if (hasOperatorKey(req.body) || hasOperatorKey(req.query)) {
    return res.status(400).json({ error: 'Invalid request' })
  }
  next()
}

// A single 24-hex ObjectId string. Arrays (?roomId=a&roomId=b, which Mongoose turns into $in) and
// objects are refused, so an ownership/membership check and the query after it see the same room.
export const isObjectIdString = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v)
