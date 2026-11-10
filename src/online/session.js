import { toPublicIdentity } from './identity.js'

export class OnlineSessionError extends Error {
  constructor(code, retryable = false, retryAfterMs = 0) {
    // Raw response bodies, tokens and ticket values never appear in errors/logs.
    super(code)
    this.name = 'OnlineSessionError'
    this.code = code
    this.retryable = retryable
    this.retryAfterMs = Number.isSafeInteger(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : 0
  }
}

/** Issue a fresh, single-use ticket. This intentionally bypasses legacy http.js. */
export async function issueOnlineSession({ fetchImpl, token = '', signal }) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  let response
  try {
    response = await fetchImpl('/api/online/session', {
      method: 'POST', credentials: 'same-origin', headers, body: '{}', signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new OnlineSessionError('NETWORK_ERROR', true)
  }
  // CORS/proxy rejection may have no JSON body. Status is still authoritative.
  if (response.status === 401) throw new OnlineSessionError('AUTH_REQUIRED')
  if (response.status === 403) throw new OnlineSessionError('ORIGIN_DENIED')
  let body
  try { body = await response.json() } catch { /* Classify a proxy failure below. */ }
  if (!response.ok) {
    const code = typeof body?.code === 'string' && body.code.length >= 1 && body.code.length <= 48 && !/[^A-Z_]/.test(body.code)
      ? body.code : 'SERVER_ERROR'
    // Vite emits a plain 500 when its upstream is restarting. Retry transient
    // server failures; explicit policy responses and 401/403 above stay final.
    const retryable = typeof body?.retryable === 'boolean' ? body.retryable : [500, 502, 503, 504].includes(response.status)
    throw new OnlineSessionError(code, retryable, body?.retryAfterMs)
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || Object.keys(body).some(key => !['player', 'wsTicket', 'expiresAt'].includes(key))
    || typeof body.wsTicket !== 'string' || body.wsTicket.length !== 43 || /[^A-Za-z0-9_-]/.test(body.wsTicket)
    // Only the server can decide expiry. A visitor's fast clock must not reject
    // a freshly issued ticket; it is consumed immediately without persistence.
    || !Number.isSafeInteger(body.expiresAt) || body.expiresAt <= 0) throw new OnlineSessionError('INVALID_SESSION')
  let player
  try { player = toPublicIdentity(body.player) } catch { throw new OnlineSessionError('INVALID_SESSION') }
  return { player, wsTicket: body.wsTicket, expiresAt: body.expiresAt }
}

export function createOnlineSocketUrl(origin) {
  const url = new URL('/ws/online', origin)
  if (!['http:', 'https:'].includes(url.protocol)) throw new OnlineSessionError('ORIGIN_DENIED')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}
