import assert from 'node:assert/strict'
import test from 'node:test'
import { createOnlineConnection } from '../src/online/transport/connection.js'
import { createOnlineStore } from '../src/online/store/onlineStore.js'
import { issueOnlineSession, createOnlineSocketUrl } from '../src/online/session.js'
import { setToken, clearToken, logoutLocal } from '../src/utils/auth.js'

const guest = { playerId: 'guest-1', displayName: '访客 1', identityKind: 'guest' }
const user = { playerId: 'user-1', displayName: '成员 1', identityKind: 'user' }
const presence = (player = guest, status = 'available') => ({ ...player, status })
const frame = (type, payload, requestId = null) => ({ version: 1, type, requestId, payload })
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve() }
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body })
const session = (player = guest, n = 1) => ({ player, wsTicket: `only_test_ticket_${n}`.padEnd(43, '_'), expiresAt: 1000000 })

test('disabled online opens no HTTP/socket, installs no connection listeners and schedules no retry', async () => {
  const h = harness({ enabled: false })
  await h.start()
  h.client.retry()
  h.setToken('synthetic-account-token')
  h.setOnline(false)
  h.setOnline(true)
  h.clock.advance(60000)
  await flush()
  assert.equal(h.requests.length, 0)
  assert.equal(h.sockets.length, 0)
  assert.equal(h.events.count(), 0)
  assert.equal(h.clock.count(), 0)
  assert.equal(h.client.store.getState().error.code, 'ONLINE_DISABLED')
  assert.equal(h.client.store.getState().hasSnapshot, false)
  assert.equal(h.client.send('game.input', {}), false)
  await assert.rejects(h.client.request('online.sync'), { code: 'NOT_READY' })
  h.client.dispose()
})

test('server online shutdown is a final policy response, not a proxy retry or account login redirect', async () => {
  const h = harness({ fetchImpl: async () => response({ code: 'ONLINE_DISABLED', retryable: false }, 503) })
  await h.start()
  h.clock.advance(60000)
  await flush()
  assert.equal(h.requests.length, 1)
  assert.equal(h.sockets.length, 0)
  assert.equal(h.client.store.getState().error.code, 'ONLINE_DISABLED')
  assert.equal(h.client.store.getState().connectionStatus, 'closed')
  assert.equal(h.clock.count(), 0)
  h.client.dispose()
})

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fakeClock() {
  let time = 0
  let sequence = 0
  const tasks = new Map()
  return {
    now: () => time,
    setTimer(fn, delay) { const id = ++sequence; tasks.set(id, { fn, due: time + delay }); return id },
    clearTimer(id) { tasks.delete(id) },
    count: () => tasks.size,
    advance(ms) {
      const target = time + ms
      while (true) {
        const next = [...tasks].filter(([, task]) => task.due <= target).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0]
        if (!next) break
        const [id, task] = next
        tasks.delete(id)
        time = task.due
        task.fn()
      }
      time = target
    },
  }
}

function eventTarget() {
  const listeners = new Map()
  return {
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn) },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn) },
    emit(type, properties = {}) { for (const fn of [...(listeners.get(type) || [])]) fn({ type, ...properties }) },
    dispatchEvent(event) { this.emit(event.type, event); return true },
    count: () => [...listeners.values()].reduce((total, set) => total + set.size, 0),
  }
}

function harness({ fetchImpl, token = '', online = true, enabled = true, useDefaultClock = false } = {}) {
  const clock = fakeClock()
  const events = eventTarget()
  const sockets = []
  const requests = []
  let currentToken = token
  let networkOnline = online
  let requestSequence = 0
  class FakeWebSocket {
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.protocol = 'online-v1'; this.readyState = 0; this.sent = []; sockets.push(this) }
    open() { this.readyState = 1; this.onopen?.({}) }
    send(data) { this.sent.push(JSON.parse(data)) }
    receive(message) { this.onmessage?.({ data: typeof message === 'string' ? message : JSON.stringify(message) }) }
    close(code = 1000) { this.readyState = 3; this.closeCode = code }
    remoteClose(code = 1006) { this.readyState = 3; this.onclose?.({ code }) }
  }
  const client = createOnlineConnection({
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return fetchImpl ? fetchImpl(url, options, requests.length) : response(session(guest, requests.length))
    },
    WebSocketImpl: FakeWebSocket, origin: 'https://local.test', getToken: () => currentToken,
    getTabId: () => 'tab-hint-1', createRequestId: () => `request-${++requestSequence}`,
    eventTarget: events, isOnline: () => networkOnline, enabled, ...clock,
    now: useDefaultClock ? undefined : clock.now, random: () => 0.5,
  })
  async function start() { client.start(); await flush(); return sockets.at(-1) }
  function welcome(socket = sockets.at(-1), player = guest) {
    socket.open()
    const hello = socket.sent.at(-1)
    socket.receive(frame('connection.welcome', { player, connectionId: 'private-connection', serverTime: clock.now(), heartbeatIntervalMs: 10000 }, hello.requestId))
    return socket.sent.at(-1)
  }
  function ack(socket, command) {
    socket.receive(frame('ack', { acceptedType: command.type, duplicate: false }, command.requestId))
  }
  function ready(socket = sockets.at(-1), player = guest, revision = 1) {
    const subscribe = welcome(socket, player)
    ack(socket, subscribe)
    socket.receive(frame('online.snapshot', { revision, players: [presence(player)] }))
  }
  return { client, clock, events, sockets, requests, start, welcome, ready, ack,
    setToken(value) { currentToken = value; events.emit('yushuai:identity-change') },
    setOnline(value) { networkOnline = value; events.emit(value ? 'online' : 'offline') },
  }
}

test('ephemeral input requires a synchronized connection and is neither acknowledged nor replayed', async () => {
  const h = harness()
  const input = { direction: 'up', fire: true }, scope = { roomId: 'room-1', matchId: 'match-1', controlEpoch: 2, inputSeq: 1 }
  assert.equal(h.client.send('game.input', input, scope), false)
  const ws = await h.start(); h.ready(ws)
  assert.equal(h.client.send('game.input', input, scope), true)
  const sent = ws.sent.at(-1)
  assert.deepEqual(sent.payload, input); assert.equal(sent.controlEpoch, 2)
  h.clock.advance(7000)
  assert.equal(ws.sent.filter(item => item.type === 'game.input').length, 1)
  assert.throws(() => h.client.send('room.ready', { ready: true }, { roomId: 'room-1', controlEpoch: 2 }), { code: 'INVALID_MESSAGE' })
  assert.throws(() => h.client.send('connection.ping'), { code: 'INVALID_MESSAGE' })
  ws.remoteClose(); assert.equal(h.client.send('game.input', input, { ...scope, inputSeq: 2 }), false)
  h.clock.advance(1000); await flush(); h.ready()
  assert.equal(h.sockets.at(-1).sent.filter(item => item.type === 'game.input').length, 0)
  h.client.dispose()
})

test('backed up browser socket reconnects without buffering more input', async () => {
  const h = harness(), ws = await h.start(); h.ready(ws)
  ws.bufferedAmount = 32769
  assert.equal(h.client.send('game.input', { direction: 'none', fire: false }, { roomId: 'r1', matchId: 'm1', controlEpoch: 1, inputSeq: 1 }), false)
  assert.equal(ws.sent.filter(item => item.type === 'game.input').length, 0)
  assert.equal(h.client.store.getState().connectionStatus, 'reconnecting')
  h.client.dispose()
})

test('session request is same-origin, keeps tickets out of URLs, and only adds a supplied bearer', async () => {
  const calls = []
  const fetchImpl = async (url, options) => { calls.push({ url, options }); return response(session()) }
  await issueOnlineSession({ fetchImpl, now: () => 0 })
  await issueOnlineSession({ fetchImpl, now: () => 0, token: 'test-only-token' })
  assert.equal(calls[0].url, '/api/online/session')
  assert.equal(calls[0].options.method, 'POST')
  assert.equal(calls[0].options.credentials, 'same-origin')
  assert.equal(calls[0].options.body, '{}')
  assert.equal(calls[0].options.headers.Authorization, undefined)
  assert.equal(calls[1].options.headers.Authorization, 'Bearer test-only-token')
  assert.equal(createOnlineSocketUrl('https://local.test/page'), 'wss://local.test/ws/online')
  assert.equal(createOnlineSocketUrl('http://localhost:5173'), 'ws://localhost:5173/ws/online')
})

test('HTTP auth/policy failures and malformed tickets are not retried as anonymous identities', async () => {
  for (const status of [401, 403]) {
    await assert.rejects(issueOnlineSession({ fetchImpl: async () => response({ retryable: true }, status) }), error => !error.retryable && ['AUTH_REQUIRED', 'ORIGIN_DENIED'].includes(error.code))
  }
  for (const body of [{ ...session(), wsTicket: 'space forbidden' }, { ...session(), wsTicket: `${'a'.repeat(42)}\n` }, { ...session(), expiresAt: 0 }]) {
    await assert.rejects(issueOnlineSession({ fetchImpl: async () => response(body), now: () => 0 }), { code: 'INVALID_SESSION' })
  }
})

test('a client clock ahead of the server does not reject a freshly issued ticket', async () => {
  assert.ok(session().expiresAt < Date.now())
  const result = await issueOnlineSession({ fetchImpl: async () => response(session()) })
  assert.equal(result.wsTicket, session().wsTicket)
})

test('plain HTTP auth rejection stays permanent while temporary HTML gateway failures can retry', async () => {
  for (const status of [401, 403, 500, 502, 503, 504]) {
    const fetchImpl = async () => ({ ok: false, status, json: async () => { throw new SyntaxError('HTML') } })
    await assert.rejects(issueOnlineSession({ fetchImpl }), error => {
      assert.equal(error.retryable, status >= 500)
      assert.equal(error.code, status === 401 ? 'AUTH_REQUIRED' : status === 403 ? 'ORIGIN_DENIED' : 'SERVER_ERROR')
      return true
    })
  }
})

test('plain development proxy 500 during restart retries a fresh ticket instead of blocking online', async () => {
  const h = harness({ fetchImpl: (_url, _options, count) => count === 1
    ? { ok: false, status: 500, json: async () => { throw new SyntaxError('upstream unavailable') } }
    : response(session(guest, count)) })
  await h.start()
  assert.equal(h.client.store.getState().connectionStatus, 'reconnecting')
  assert.equal(h.sockets.length, 0)
  h.clock.advance(1000); await flush(); h.ready()
  assert.equal(h.requests.length, 2)
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  assert.equal(h.sockets.length, 1)
  h.client.dispose()
  await assert.rejects(issueOnlineSession({ fetchImpl: async () => response({ code: 'SERVER_ERROR', retryable: false }, 500) }), error => !error.retryable)
})

test('one owner starts once; trustworthy presence requires welcome and subscription ACK', async () => {
  const h = harness()
  const ws = await h.start()
  h.client.start()
  assert.equal(h.requests.length, 1)
  assert.equal(ws.url, 'wss://local.test/ws/online')
  assert.deepEqual(ws.protocols, ['online-v1', `ticket.${session().wsTicket}`])
  assert.equal(h.client.store.getState().hasSnapshot, false)
  const subscribe = h.welcome(ws)
  assert.equal(ws.sent[0].type, 'connection.hello')
  assert.deepEqual(ws.sent[0].payload, { tabId: 'tab-hint-1' })
  assert.equal(subscribe.type, 'online.subscribe')
  assert.equal(h.client.store.getState().connectionStatus, 'connecting')
  h.ack(ws, subscribe)
  ws.receive(frame('online.snapshot', { revision: 1, players: [presence()] }))
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  assert.equal(h.client.store.getState().players.length, 1)
  assert.ok(!JSON.stringify(h.client.store.getState()).includes('private-connection'))
  assert.ok(!JSON.stringify(h.client.store.getState()).includes('ticket'))
  assert.ok(!JSON.stringify(ws.sent).includes('ticket'))
  h.client.dispose()
})

test('revision duplicates cannot roll back state; a gap sends one sync and hides untrusted count', async () => {
  const h = harness()
  const ws = await h.start()
  h.ready(ws)
  ws.receive(frame('online.delta', { baseRevision: 1, revision: 2, upserts: [presence(user)], removedPlayerIds: [] }))
  assert.equal(h.client.store.getState().players.length, 2)
  ws.receive(frame('online.snapshot', { revision: 1, players: [] }))
  ws.receive(frame('online.delta', { baseRevision: 0, revision: 1, upserts: [], removedPlayerIds: [guest.playerId] }))
  assert.equal(h.client.store.getState().revision, 2)
  const gap = frame('online.delta', { baseRevision: 5, revision: 6, upserts: [], removedPlayerIds: [] })
  ws.receive(gap)
  ws.receive(gap)
  assert.equal(h.client.store.getState().hasSnapshot, false)
  const syncs = ws.sent.filter(item => item.type === 'online.sync')
  assert.equal(syncs.length, 1)
  h.ack(ws, syncs[0])
  ws.receive(frame('online.snapshot', { revision: 6, players: [presence(user)] }))
  assert.equal(h.client.store.getState().hasSnapshot, true)
  assert.deepEqual(h.client.store.getState().players, [presence(user)])
  h.client.dispose()
})

test('presence lists reject duplicate IDs and contradictory deltas without partial application', () => {
  const store = createOnlineStore()
  store.applySnapshot({ revision: 1, players: [presence()] })
  const previous = store.getState()
  assert.throws(() => store.applySnapshot({ revision: 2, players: [presence(), presence()] }), TypeError)
  assert.throws(() => store.applyDelta({ baseRevision: 1, revision: 2, upserts: [presence(user)], removedPlayerIds: [user.playerId] }), TypeError)
  assert.deepEqual(store.getState(), previous)
})

test('a late snapshot older than an observed gap cannot restore a stale count or end synchronization', async () => {
  const h = harness()
  const ws = await h.start()
  h.ready(ws)
  ws.receive(frame('online.delta', { baseRevision: 5, revision: 6, upserts: [], removedPlayerIds: [] }))
  const sync = ws.sent.at(-1)
  h.ack(ws, sync)
  ws.receive(frame('online.snapshot', { revision: 1, players: [presence()] }))
  ws.receive(frame('online.snapshot', { revision: 5, players: [presence()] }))
  assert.equal(h.client.store.getState().hasSnapshot, false)
  assert.equal(h.client.store.getState().revision, 1)
  ws.receive(frame('online.snapshot', { revision: 6, players: [presence(), presence(user)] }))
  assert.equal(h.client.store.getState().hasSnapshot, true)
  assert.equal(h.client.store.getState().revision, 6)
  h.clock.advance(10000)
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  h.client.dispose()
})

test('identity changes abort old issuance and ignore a late response even if fetch ignores abort', async () => {
  const first = deferred()
  const h = harness({ fetchImpl: (_url, _options, count) => count === 1 ? first.promise : response(session(user, count)) })
  h.client.start()
  assert.equal(h.requests.length, 1)
  h.setToken('new-test-token')
  assert.equal(h.requests[0].options.signal.aborted, true)
  await flush()
  assert.equal(h.sockets.length, 1)
  assert.equal(h.requests[1].options.headers.Authorization, 'Bearer new-test-token')
  first.resolve(response(session(guest, 1)))
  await flush()
  assert.equal(h.sockets.length, 1)
  h.ready(h.sockets[0], user)
  assert.equal(h.client.store.getState().self.playerId, user.playerId)
  h.client.dispose()
})

test('disconnect drops old identity; reconnect issues a fresh ticket and suppresses captured old callbacks', async () => {
  const h = harness()
  const old = await h.start()
  h.ready(old)
  const lateMessage = old.onmessage
  const lateClose = old.onclose
  old.remoteClose(1006)
  assert.deepEqual(h.client.store.getSnapshot(), { self: null, players: [] })
  assert.equal(h.client.store.getState().connectionStatus, 'reconnecting')
  h.clock.advance(999)
  assert.equal(h.requests.length, 1)
  h.clock.advance(1)
  await flush()
  assert.equal(h.requests.length, 2)
  const current = h.sockets[1]
  assert.equal(current.protocols[1], `ticket.${session(guest, 2).wsTicket}`)
  h.ready(current)
  lateMessage({ data: JSON.stringify(frame('online.snapshot', { revision: 999, players: [] })) })
  lateClose({ code: 1008 })
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  assert.equal(h.client.store.getState().revision, 1)
  h.client.dispose()
})

test('offline pauses all activity; recovery and token-only storage events reissue identity', async () => {
  const h = harness({ online: false })
  await h.start()
  assert.equal(h.requests.length, 0)
  h.clock.advance(60000)
  h.setOnline(true)
  await flush()
  h.ready()
  h.events.emit('storage', { key: 'yushuai_online_tab' })
  h.events.emit('storage', { key: 'yushuai_me' })
  assert.equal(h.requests.length, 1)
  h.events.emit('storage', { key: 'yushuai_token' })
  assert.equal(h.client.store.getState().self, null)
  await flush()
  assert.equal(h.requests.length, 2)
  h.setOnline(false)
  assert.equal(h.clock.count(), 0)
  assert.equal(h.client.store.getState().hasSnapshot, false)
  h.clock.advance(60000)
  assert.equal(h.requests.length, 2)
  h.client.dispose()
})

test('text heartbeat pings every 10s and 30s without a server message triggers reconnection', async () => {
  const h = harness()
  const ws = await h.start()
  h.ready(ws)
  h.clock.advance(29999)
  assert.equal(ws.sent.filter(item => item.type === 'connection.ping').length, 2)
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  h.clock.advance(1)
  assert.equal(h.client.store.getState().error.code, 'HEARTBEAT_TIMEOUT')
  h.clock.advance(1000)
  await flush()
  assert.equal(h.requests.length, 2)
  h.client.dispose()
})

test('a valid pong refreshes liveness without counting outgoing pings as server activity', async () => {
  const h = harness()
  const ws = await h.start()
  h.ready(ws)
  h.clock.advance(10000)
  ws.receive(frame('connection.pong', { serverTime: h.clock.now() }, ws.sent.at(-1).requestId))
  h.clock.advance(20000)
  assert.equal(h.client.store.getState().connectionStatus, 'open')
  h.clock.advance(10000)
  assert.equal(h.client.store.getState().connectionStatus, 'reconnecting')
  h.client.dispose()
})

test('wall-clock rollback cannot postpone the 30s heartbeat timeout', async () => {
  const oldDateNow = Date.now
  const oldPerformance = globalThis.performance
  let wallTime = 100000
  Date.now = () => wallTime
  const h = harness({ useDefaultClock: true })
  globalThis.performance = { now: h.clock.now }
  try {
    const ws = await h.start()
    h.ready(ws)
    wallTime -= 86400000
    h.clock.advance(30000)
    assert.equal(h.client.store.getState().error?.code, 'HEARTBEAT_TIMEOUT')
  } finally {
    h.client.dispose()
    Date.now = oldDateNow
    globalThis.performance = oldPerformance
  }
})

test('lost subscribe ACK retries the same request at 1/2/4 second intervals then stops that connection', async () => {
  const h = harness()
  const ws = await h.start()
  const first = h.welcome(ws)
  for (const delay of [1000, 2000, 4000]) h.clock.advance(delay)
  const commands = ws.sent.filter(item => item.type === 'online.subscribe')
  assert.equal(commands.length, 4)
  commands.forEach(command => assert.deepEqual(command, first))
  h.clock.advance(4000)
  assert.equal(h.client.store.getState().error.code, 'ACK_TIMEOUT')
  h.client.dispose()
})

test('401 stops automatic retries but a later explicit identity change can recover', async () => {
  const h = harness({ token: 'bad-test-token', fetchImpl: (_url, _options, count) => count === 1
    ? response({ code: 'AUTH_REQUIRED', retryable: true, message: 'ignored details' }, 401) : response(session(user, count)) })
  await h.start()
  assert.equal(h.client.store.getState().error.code, 'AUTH_REQUIRED')
  h.clock.advance(60000)
  h.setOnline(true)
  await flush()
  assert.equal(h.requests.length, 1)
  h.setToken('new-test-token')
  await flush()
  h.ready(h.sockets[0], user)
  assert.equal(h.client.store.getState().self.identityKind, 'user')
  h.client.dispose()
})

test('WebSocket error waits for permanent close policy instead of starting a blind retry', async () => {
  for (const code of [1002, 1003, 1008, 1009]) {
    const h = harness()
    const ws = await h.start()
    h.ready(ws)
    ws.onerror({})
    ws.remoteClose(code)
    h.clock.advance(60000)
    await flush()
    assert.equal(h.requests.length, 1)
    assert.equal(h.client.store.getState().connectionStatus, 'closed')
    h.client.dispose()
  }
})

test('server capacity deadline delays retry beyond the local minimum', async () => {
  const h = harness({ fetchImpl: (_url, _options, count) => count === 1
    ? response({ code: 'CAPACITY_REACHED', retryable: true, retryAfterMs: 15000 }, 503) : response(session()) })
  await h.start()
  h.clock.advance(14999)
  assert.equal(h.requests.length, 1)
  h.clock.advance(1)
  await flush()
  assert.equal(h.requests.length, 2)
  h.client.dispose()
})

test('4001 permits one fresh issuance but repeated pre-welcome rejection stops automatic retry', async () => {
  const h = harness()
  const first = await h.start()
  first.remoteClose(4001)
  h.clock.advance(1000)
  await flush()
  h.sockets[1].remoteClose(4001)
  h.clock.advance(60000)
  await flush()
  assert.equal(h.requests.length, 2)
  assert.equal(h.client.store.getState().error.code, 'AUTH_REQUIRED')
  h.client.dispose()
})

test('dispose cancels pending fetch/timers/listeners and no captured callback can reopen the client', async () => {
  const pending = deferred()
  const first = harness({ fetchImpl: () => pending.promise })
  first.client.start()
  first.client.dispose()
  assert.equal(first.requests[0].options.signal.aborted, true)
  pending.resolve(response(session()))
  await flush()
  assert.equal(first.sockets.length, 0)
  const h = harness()
  const ws = await h.start()
  h.ready(ws)
  const oldClose = ws.onclose
  h.client.dispose()
  h.client.dispose()
  h.client.start()
  oldClose({ code: 1006 })
  h.events.emit('online')
  h.events.emit('yushuai:identity-change')
  h.clock.advance(120000)
  await flush()
  assert.equal(h.events.count(), 0)
  assert.equal(h.clock.count(), 0)
  assert.equal(h.requests.length, 1)
  assert.equal(ws.onmessage, null)
  assert.equal(ws.closeCode, 1000)
  assert.deepEqual(h.client.store.getSnapshot(), { self: null, players: [] })
})

test('wrong negotiated protocol, early snapshot, and wrong welcome identity never expose online data', async () => {
  for (const scenario of ['protocol', 'snapshot', 'identity']) {
    const h = harness()
    const ws = await h.start()
    if (scenario === 'protocol') { ws.protocol = 'ticket.must-not-be-selected'; ws.open() }
    if (scenario === 'snapshot') { h.welcome(ws); ws.receive(frame('online.snapshot', { revision: 1, players: [presence()] })) }
    if (scenario === 'identity') h.welcome(ws, user)
    assert.equal(h.client.store.getState().connectionStatus, 'closed')
    assert.equal(h.client.store.getState().hasSnapshot, false)
    assert.equal(h.client.store.getState().self, null)
    h.client.dispose()
  }
})

test('local auth functions announce changed credentials without changing existing profile semantics', () => {
  const oldWindow = globalThis.window
  const oldStorage = globalThis.localStorage
  const values = new Map()
  const events = eventTarget()
  let changes = 0
  events.addEventListener('yushuai:identity-change', () => { changes += 1 })
  globalThis.window = events
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }
  try {
    setToken('test-token')
    setToken('test-token')
    assert.equal(changes, 1)
    clearToken()
    clearToken()
    assert.equal(changes, 2)
    setToken('next-test-token')
    values.set('yushuai_me', JSON.stringify({ private: 'not broadcast' }))
    logoutLocal()
    assert.equal(changes, 4)
    assert.equal(values.size, 0)
  } finally {
    globalThis.window = oldWindow
    globalThis.localStorage = oldStorage
  }
})

test('browser leases share one tab socket and regenerate an invalid tab hint without reading a fake player identity', async () => {
  const previousWindow = globalThis.window
  const previousStorage = globalThis.localStorage
  const events = eventTarget()
  const stored = new Map([
    ['yushuai_online_tab', 'bad-tab\n'],
    ['playerId', 'forged-player'],
    ['yushuai_me', JSON.stringify({ playerId: 'forged-player' })],
  ])
  const storage = { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) }
  const sockets = []
  let calls = 0
  let ids = 0
  class FakeSocket {
    constructor(url, protocols) { this.url = url; this.protocols = protocols; this.protocol = 'online-v1'; this.readyState = 0; this.sent = []; sockets.push(this) }
    send(raw) { this.sent.push(JSON.parse(raw)) }
    close() { this.readyState = 3 }
  }
  globalThis.localStorage = storage
  globalThis.window = {
    ...events, localStorage: storage, sessionStorage: storage,
    crypto: { randomUUID: () => `random-${++ids}` }, navigator: { onLine: true },
    location: { origin: 'https://local.test' }, WebSocket: FakeSocket,
    fetch: async () => { calls += 1; return response(session()) },
  }
  const leases = []
  try {
    const { acquireOnlineClient } = await import('../src/online/browserClient.js')
    const first = acquireOnlineClient()
    const second = acquireOnlineClient()
    leases.push(first, second)
    assert.equal(first.client, second.client)
    await flush()
    assert.equal(calls, 1)
    assert.equal(sockets.length, 1)
    const ws = sockets[0]
    ws.readyState = 1
    ws.onopen({})
    assert.match(ws.sent[0].payload.tabId, /^random-\d+$/)
    assert.equal(stored.get('yushuai_online_tab'), ws.sent[0].payload.tabId)
    assert.deepEqual(Object.keys(ws.sent[0].payload), ['tabId'])
    first.release()
    assert.equal(ws.readyState, 1)
    second.release()
    assert.equal(ws.readyState, 3)
    assert.equal(events.count(), 0)
    const next = acquireOnlineClient()
    leases.push(next)
    await flush()
    assert.notEqual(next.client, first.client)
    assert.equal(calls, 2)
    next.release()
    assert.equal(events.count(), 0)
  } finally {
    leases.forEach(lease => lease.release())
    globalThis.window = previousWindow
    globalThis.localStorage = previousStorage
  }
})
