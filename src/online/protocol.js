import catalog from '../../docs/online/contracts/protocol.v1.json' with { type: 'json' }

const owns = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const idPattern = /^[A-Za-z0-9_-]+$/
const fullMatch = (pattern, value) => pattern.exec(value)?.[0] === value

export class ProtocolError extends Error {
  constructor(code, path = '$') {
    // Do not include raw frames: future identity handshakes may carry credentials.
    super(`${code} at ${path}`)
    this.name = 'ProtocolError'
    this.code = code
    this.path = path
  }
}

const reject = (path, code = 'INVALID_MESSAGE') => { throw new ProtocolError(code, path) }

function matchesType(value, type) {
  switch (type) {
    case 'null': return value === null
    case 'object': return isObject(value)
    case 'array': return Array.isArray(value)
    case 'integer': return Number.isSafeInteger(value)
    case 'string': return typeof value === 'string'
    case 'boolean': return typeof value === 'boolean'
    default: throw new Error(`Unknown contract type: ${type}`)
  }
}

function check(value, schema, path) {
  if (schema.$ref) return check(value, catalog.defs[schema.$ref.slice(7)], path)
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (!types.some(type => matchesType(value, type))) reject(path)
  if (schema.enum && !schema.enum.includes(value)) reject(path)
  if (typeof value === 'string') {
    // JSON string limits count Unicode code points, not UTF-16 code units.
    const length = [...value].length
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? Infinity)) reject(path)
    if (schema.pattern && !fullMatch(new RegExp(schema.pattern), value)) reject(path)
  }
  if (typeof value === 'number' && (value < (schema.minimum ?? -Infinity) || value > (schema.maximum ?? Infinity))) reject(path)
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) reject(path)
    value.forEach((item, index) => check(item, schema.items, `${path}[${index}]`))
  } else if (isObject(value)) {
    for (const name of schema.required ?? []) if (!owns(value, name)) reject(`${path}.${name}`)
    for (const name of Object.keys(value)) {
      if (!owns(schema.properties ?? {}, name)) {
        if (schema.additionalProperties === false) reject(`${path}.${name}`)
      } else check(value[name], schema.properties[name], `${path}.${name}`)
    }
  }
}

function unique(items, key, path) {
  const seen = new Set()
  items.forEach((item, index) => {
    const value = key === null ? item : item[key]
    if (seen.has(value)) reject(`${path}[${index}]${key === null ? '' : `.${key}`}`)
    seen.add(value)
  })
}

function checkSnapshot(snapshot, path) {
  // Each snapshot replaces dynamic state and terrain completely. These checks
  // prevent coalescing a malformed snapshot from silently losing entities/walls.
  if (snapshot.terrainRevision !== snapshot.destroyedBricks.length) reject(`${path}.terrainRevision`)
  unique(snapshot.destroyedBricks, null, `${path}.destroyedBricks`)
  unique(snapshot.tanks, 'playerId', `${path}.tanks`)
  unique(snapshot.tanks, 'seat', `${path}.tanks`)
  unique(snapshot.bullets, 'bulletId', `${path}.bullets`)
}

/**
 * Structural validation only. A valid message does not grant identity, a seat,
 * control, or permission; the server must check those against its own state.
 * @param {unknown} message
 * @param {'c2s'|'s2c'} direction Expected wire direction, chosen by the caller.
 * @returns {object} The validated message; never merge its keys into application state.
 */
export function validateMessage(message, direction) {
  if (!isObject(message)) reject('$')
  if (!owns(message, 'version')) reject('$.version')
  if (message.version !== catalog.version) reject('$.version', 'UNSUPPORTED_VERSION')
  if (!owns(message, 'type')) reject('$.type')
  if (typeof message.type !== 'string' || !owns(catalog.messages, message.type)) reject('$.type', 'UNKNOWN_TYPE')
  const spec = catalog.messages[message.type]
  if (spec.direction !== direction) reject('$.type', 'WRONG_DIRECTION')
  const allowed = new Set(['version', 'type', 'requestId', 'payload', ...Object.keys(spec.context)])
  for (const key of Object.keys(message)) if (!allowed.has(key)) reject(`$.${key}`)
  if (!owns(message, 'requestId')) reject('$.requestId')
  const requestId = message.requestId
  const validId = typeof requestId === 'string' && requestId.length <= 64 && fullMatch(idPattern, requestId)
  const validRequest = spec.request === 'event'
    ? requestId === null
    : validId || (spec.request === 'response' && spec.nullableRequestId === true && requestId === null)
  if (!validRequest) reject('$.requestId')
  for (const [key, schema] of Object.entries(spec.context)) check(message[key], schema, `$.${key}`)
  check(message.payload, spec.payload, '$.payload')
  if (message.type === 'game.snapshot') checkSnapshot(message.payload, '$.payload')
  if (message.type === 'game.recovered') {
    checkSnapshot(message.payload.snapshot, '$.payload.snapshot')
    // The compatibility epoch and recipient-specific control state cannot disagree.
    if (message.payload.controlEpoch !== message.payload.selfControl.controlEpoch) reject('$.payload.controlEpoch')
  }
  return message
}

/** Receive complete native WebSocket text frames, bounded in encoded UTF-8 bytes. */
export function parseMessage(raw, direction) {
  if (typeof raw !== 'string') reject('$', 'INVALID_JSON')
  if (new TextEncoder().encode(raw).byteLength > catalog.maxMessageBytes) reject('$', 'MESSAGE_TOO_LARGE')
  let message
  try { message = JSON.parse(raw) } catch { reject('$', 'INVALID_JSON') }
  return validateMessage(message, direction)
}
