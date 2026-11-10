import { parseMessage, validateMessage } from '../protocol.js'
import { createOnlineStore } from '../store/onlineStore.js'
import { createOnlineSocketUrl, issueOnlineSession, OnlineSessionError } from '../session.js'
import config from '../../../docs/online/contracts/online-config.v1.json' with { type: 'json' }
import catalog from '../../../docs/online/contracts/protocol.v1.json' with { type: 'json' }

/** @typedef {'idle'|'connecting'|'open'|'reconnecting'|'closed'} ConnectionStatus */
export function createConnectionState() {
  return { status: 'idle', lastError: null }
}

const permanentCodes = new Set([
  'AUTH_REQUIRED', 'ORIGIN_DENIED', 'INVALID_SESSION', 'INVALID_JSON', 'INVALID_MESSAGE',
  'MESSAGE_TOO_LARGE', 'UNSUPPORTED_VERSION', 'UNKNOWN_TYPE', 'WRONG_DIRECTION',
  'REQUEST_ID_REUSED',
])
const permanentCloseCodes = new Set([1002, 1003, 1008, 1009])
export const MAX_PENDING_REQUESTS = 32

/**
 * One tab's connection owner. All timer values are milliseconds. Dependencies
 * are injectable so races can be tested without real sockets or wall-clock waits.
 * The game/invite/room implementations never enter this transport module.
 */
export function createOnlineConnection({
  fetchImpl, WebSocketImpl, origin, getToken, getTabId,
  eventTarget, isOnline = () => true, enabled = true,
  identityEvent = 'yushuai:identity-change', tokenKey = 'yushuai_token',
  // Elapsed liveness must not depend on adjustments to the visitor's wall clock.
  now = () => globalThis.performance.now(), random = Math.random,
  setTimer = setTimeout, clearTimer = clearTimeout,
  AbortControllerImpl = AbortController,
  createRequestId = () => globalThis.crypto.randomUUID(),
  store = createOnlineStore(),
}) {
  let active = false
  let disposed = false
  let blocked = false
  let generation = 0
  let socket = null
  let abort = null
  let reconnectAttempt = 0
  let credentialRefreshUsed = false
  let welcomed = false
  let subscribed = false
  let syncRequested = false
  let syncAcknowledged = false
  let helloRequestId = null
  let helloTimer = null
  let snapshotTimer = null
  let lastReceivedAt = 0
  const timers = new Set()
  const pending = new Map()
  const messageListeners = new Set()
  const resetListeners = new Set()

  function publish(listeners, value) {
    // An observer does not own the connection or another observer's lifecycle.
    for (const listener of [...listeners]) { try { listener(value) } catch { /* Isolate observers. */ } }
  }

  function schedule(callback, delay) {
    const handle = setTimer(() => { timers.delete(handle); callback() }, delay)
    timers.add(handle)
    return handle
  }

  function cancel(handle) {
    if (handle !== null && handle !== undefined) { clearTimer(handle); timers.delete(handle) }
  }

  function invalidate(reason = new OnlineSessionError('CONNECTION_RESET', true)) {
    // Increment first: abort/close may synchronously trigger an old callback.
    generation += 1
    abort?.abort()
    abort = null
    for (const handle of timers) clearTimer(handle)
    timers.clear()
    for (const record of pending.values()) record.reject?.(reason)
    pending.clear()
    helloTimer = null
    snapshotTimer = null
    welcomed = false
    subscribed = false
    syncRequested = false
    syncAcknowledged = false
    helloRequestId = null
    const previous = socket
    socket = null
    if (previous) {
      previous.onopen = previous.onmessage = previous.onerror = previous.onclose = null
      try { previous.close(1000) } catch { /* A failed handshake may already be closed. */ }
    }
    publish(resetListeners, reason)
  }

  function fail(error) {
    if (!active || disposed) return
    const retryable = error.retryable === true && !permanentCodes.has(error.code)
    invalidate(error)
    store.clear()
    blocked = !retryable
    if (!retryable || !isOnline()) {
      store.setConnectionStatus('closed', error)
      return
    }
    store.setConnectionStatus('reconnecting', error)
    const baseDelay = Math.min(30000, 1000 * 2 ** Math.min(reconnectAttempt++, 5))
    const jittered = Math.min(30000, Math.max(1000, Math.round(baseDelay * (0.8 + random() * 0.4))))
    // A server rate/capacity deadline takes precedence over the normal 30s cap.
    const delay = Math.max(jittered, error.retryAfterMs || 0)
    const current = generation
    schedule(() => { if (current === generation && active && !disposed) connect(true) }, delay)
  }

  function transient(code = 'NETWORK_ERROR') {
    fail(new OnlineSessionError(code, true))
  }

  function isCurrent(current, candidate = socket) {
    return active && !disposed && current === generation && socket === candidate
  }

  function message(type, payload = {}, context = {}) {
    if (!context || typeof context !== 'object' || Array.isArray(context)
      || ['version', 'type', 'requestId', 'payload'].some(key => Object.hasOwn(context, key))) {
      throw new OnlineSessionError('INVALID_MESSAGE')
    }
    const envelope = validateMessage({ ...context, version: 1, type, requestId: createRequestId(), payload }, 'c2s')
    // Retries retain the original body even if the caller edits its form state.
    return JSON.parse(JSON.stringify(envelope))
  }

  function transmit(envelope) {
    if (!socket || socket.readyState !== 1) return false
    try { socket.send(JSON.stringify(envelope)); return true } catch { transient(); return false }
  }

  function waitForSnapshot() {
    cancel(snapshotTimer)
    const current = generation
    snapshotTimer = schedule(() => { if (isCurrent(current)) transient('SYNC_TIMEOUT') }, 10000)
  }

  function command(envelope, acknowledged, reject = null) {
    const current = generation
    const record = { envelope, retries: 0, timer: null, acknowledged, reject }
    pending.set(envelope.requestId, record)
    function arm(delay) {
      record.timer = schedule(() => {
        if (!isCurrent(current) || pending.get(envelope.requestId) !== record) return
        if (record.retries === 3) {
          if (!record.reject) { transient('ACK_TIMEOUT'); return }
          pending.delete(envelope.requestId)
          record.reject(new OnlineSessionError('ACK_TIMEOUT', true))
          return
        }
        record.retries += 1
        // Retry only within this connection generation, retaining ID and body.
        if (transmit(envelope) && isCurrent(current) && pending.get(envelope.requestId) === record) arm([2000, 4000, 4000][record.retries - 1])
      }, delay)
    }
    if (transmit(envelope) && isCurrent(current) && pending.get(envelope.requestId) === record) arm(1000)
    else if (pending.get(envelope.requestId) === record) transient('CONNECTION_CLOSED')
  }

  function request(type, payload = {}, context = {}) {
    if (!active || disposed || !welcomed || store.getState().connectionStatus !== 'open') {
      return Promise.reject(new OnlineSessionError('NOT_READY', true))
    }
    if (pending.size >= MAX_PENDING_REQUESTS) return Promise.reject(new OnlineSessionError('CAPACITY_REACHED', true))
    let envelope
    try {
      envelope = message(type, payload, context)
      if (catalog.messages[type].ack !== true) throw new OnlineSessionError('INVALID_MESSAGE')
      if (pending.has(envelope.requestId)) throw new OnlineSessionError('REQUEST_ID_REUSED')
    } catch (error) { return Promise.reject(error) }
    return new Promise((resolve, reject) => command(envelope, resolve, reject))
  }

  // Ephemeral commands have no ACK/retry history. A reconnect must never replay
  // held input, and a backed-up browser socket must not accumulate old actions.
  function send(type, payload = {}, context = {}) {
    if (!active || disposed || !welcomed || !subscribed || store.getState().connectionStatus !== 'open') return false
    const envelope = message(type, payload, context)
    if (catalog.messages[type].ack !== false || type.startsWith('connection.')) throw new OnlineSessionError('INVALID_MESSAGE')
    if ((socket?.bufferedAmount || 0) > 32768) { transient('SEND_CONGESTED'); return false }
    return transmit(envelope)
  }

  function requestSync() {
    if (!subscribed || syncRequested) return
    syncRequested = true
    syncAcknowledged = false
    command(message('online.sync'), () => { syncAcknowledged = true; waitForSnapshot() })
  }

  function heartbeat(current, candidate) {
    schedule(() => {
      if (!isCurrent(current, candidate)) return
      if (now() - lastReceivedAt >= config.heartbeatTimeoutMs) { transient('HEARTBEAT_TIMEOUT'); return }
      if (transmit(message('connection.ping')) && isCurrent(current, candidate)) heartbeat(current, candidate)
    }, config.heartbeatIntervalMs)
  }

  function receive(event, current, candidate, expectedPlayer) {
    if (!isCurrent(current, candidate)) return
    let incoming
    try { incoming = parseMessage(event.data, 's2c') } catch (error) {
      fail(new OnlineSessionError(error.code || 'INVALID_MESSAGE'))
      return
    }
    lastReceivedAt = now()
    const { type, requestId, payload } = incoming
    if (type === 'error') {
      const error = new OnlineSessionError(payload.code, payload.retryable, payload.retryAfterMs)
      const record = pending.get(requestId)
      if (record?.reject) {
        pending.delete(requestId)
        cancel(record.timer)
        record.reject(error)
        // A denied room operation does not invalidate authenticated presence.
        if (permanentCodes.has(payload.code)) fail(error)
      } else if (record || permanentCodes.has(payload.code) || requestId === null) fail(error)
      publish(messageListeners, incoming)
      return
    }
    try {
      if (type === 'connection.welcome') {
        if (requestId !== helloRequestId || payload.player.playerId !== expectedPlayer.playerId
          || payload.player.identityKind !== expectedPlayer.identityKind) throw new TypeError('Unexpected welcome')
        if (welcomed) return
        welcomed = true
        cancel(helloTimer)
        store.setSelf(payload.player)
        heartbeat(current, candidate)
        command(message('online.subscribe'), () => { subscribed = true; waitForSnapshot() })
        publish(messageListeners, incoming)
        return
      }
      if (!welcomed) throw new TypeError('Welcome required')
      if (type === 'ack') {
        const record = pending.get(requestId)
        if (!record) return
        if (payload.acceptedType !== record.envelope.type) throw new TypeError('Mismatched ACK')
        pending.delete(requestId)
        cancel(record.timer)
        record.acknowledged(incoming)
      } else if (type === 'online.snapshot') {
        if (!subscribed) throw new TypeError('Subscription ACK required')
        if (syncRequested && !syncAcknowledged) return
        const result = store.applySnapshot(payload)
        if (result === 'applied') {
          cancel(snapshotTimer)
          syncRequested = false
          syncAcknowledged = false
          reconnectAttempt = 0
          credentialRefreshUsed = false
          store.setConnectionStatus('open')
        }
      } else if (type === 'online.delta') {
        if (!subscribed) throw new TypeError('Subscription ACK required')
        if (store.applyDelta(payload) === 'gap') requestSync()
      }
      if (isCurrent(current, candidate)) publish(messageListeners, incoming)
    } catch {
      fail(new OnlineSessionError('INVALID_MESSAGE'))
    }
  }

  async function connect(reconnecting = false) {
    if (!active || disposed || blocked) return
    invalidate()
    store.clear()
    if (!isOnline()) { store.setConnectionStatus('closed', { code: 'NETWORK_OFFLINE', retryable: true }); return }
    store.setConnectionStatus(reconnecting ? 'reconnecting' : 'connecting')
    const current = generation
    abort = new AbortControllerImpl()
    const sessionTimeout = schedule(() => { if (current === generation) transient('SESSION_TIMEOUT') }, 10000)
    try {
      const session = await issueOnlineSession({ fetchImpl, token: getToken(), signal: abort.signal })
      if (!active || disposed || current !== generation) return
      cancel(sessionTimeout)
      abort = null
      // The ticket lives only in this constructor call, never URL/storage/state.
      const candidate = new WebSocketImpl(createOnlineSocketUrl(origin), ['online-v1', `ticket.${session.wsTicket}`])
      const expectedPlayer = session.player
      socket = candidate
      helloTimer = schedule(() => { if (isCurrent(current, candidate)) transient('HELLO_TIMEOUT') }, 10000)
      candidate.onopen = () => {
        if (!isCurrent(current, candidate)) return
        if (candidate.protocol !== 'online-v1') { fail(new OnlineSessionError('UNSUPPORTED_VERSION')); return }
        try {
          const hello = message('connection.hello', { tabId: getTabId() })
          helloRequestId = hello.requestId
          transmit(hello)
        } catch { fail(new OnlineSessionError('INVALID_MESSAGE')) }
      }
      candidate.onmessage = event => receive(event, current, candidate, expectedPlayer)
      // Browsers hide handshake details here. Wait for close so a permanent
      // policy/protocol close is not accidentally retried as a generic error.
      candidate.onerror = () => {}
      candidate.onclose = event => {
        if (!isCurrent(current, candidate)) return
        if (event.code === 4001) {
          if (credentialRefreshUsed) { fail(new OnlineSessionError('AUTH_REQUIRED')); return }
          credentialRefreshUsed = true
        }
        fail(new OnlineSessionError(permanentCloseCodes.has(event.code) ? 'INVALID_MESSAGE' : 'CONNECTION_CLOSED',
          !permanentCloseCodes.has(event.code)))
      }
    } catch (error) {
      if (!active || disposed || current !== generation) return
      fail(error instanceof OnlineSessionError ? error : new OnlineSessionError('IDENTITY_UNAVAILABLE'))
    }
  }

  function identityChanged() {
    if (!active || disposed) return
    blocked = false
    reconnectAttempt = 0
    credentialRefreshUsed = false
    // Clearing comes before issuing the next identity, including token removal.
    connect()
  }

  function storageChanged(event) {
    if (event.key === tokenKey) identityChanged()
  }

  function offline() {
    if (!active || disposed) return
    invalidate(new OnlineSessionError('NETWORK_OFFLINE', true))
    store.clear()
    store.setConnectionStatus('closed', { code: 'NETWORK_OFFLINE', retryable: true })
  }

  function online() {
    if (active && !disposed && !blocked) connect(true)
  }

  const listeners = [['offline', offline], ['online', online], [identityEvent, identityChanged], ['storage', storageChanged]]
  return Object.freeze({
    store,
    request,
    send,
    subscribeMessages(listener) {
      if (disposed) return () => {}
      messageListeners.add(listener)
      return () => messageListeners.delete(listener)
    },
    subscribeConnectionReset(listener) {
      if (disposed) return () => {}
      resetListeners.add(listener)
      return () => resetListeners.delete(listener)
    },
    start() {
      if (active || disposed) return
      // A build-time shutdown must also cover leases from a manually opened
      // game route, without HTTP, WebSocket, retry timers or identity listeners.
      if (!enabled) {
        store.setConnectionStatus('closed', { code: 'ONLINE_DISABLED', retryable: false })
        return
      }
      active = true
      listeners.forEach(([name, listener]) => eventTarget?.addEventListener(name, listener))
      connect()
    },
    retry: identityChanged,
    dispose() {
      if (disposed) return
      active = false
      disposed = true
      invalidate()
      listeners.forEach(([name, listener]) => eventTarget?.removeEventListener(name, listener))
      store.clear()
      store.setConnectionStatus('closed')
      messageListeners.clear()
      resetListeners.clear()
    },
  })
}
