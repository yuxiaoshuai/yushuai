import assert from 'node:assert/strict'
import test from 'node:test'
import tankMap from '../docs/online/contracts/tank-map.v1.json' with { type: 'json' }
import { createOnlineConnection, MAX_PENDING_REQUESTS } from '../src/online/transport/connection.js'
import { createLobbyClient, LOBBY_CONFIRM_TIMEOUT_MS } from '../src/online/lobbyClient.js'
import { createInviteStore } from '../src/online/invite/inviteState.js'
import { createRoomStore } from '../src/online/room/roomState.js'

const self = { playerId: 'self-1', displayName: '访客 一', identityKind: 'guest' }
const other = { playerId: 'other-1', displayName: '用户 二', identityKind: 'user' }
const frame = (type, payload = {}, context = {}, requestId = null) => ({ version: 1, type, requestId, ...context, payload })
const flush = async () => { for (let i = 0; i < 16; i += 1) await Promise.resolve() }
const invite = (changes = {}) => ({ inviteId: 'invite-1', roomId: 'room-1', gameId: 'tank-battle', gameTitle: '坦克大战',
  sender: other, target: self, targetPlayerId: self.playerId, state: 'pending', createdAt: 50000, expiresAt: 80000, reason: null, ...changes })
const member = (player, seat) => ({ ...player, seat, ready: false, connected: true })
const room = (changes = {}) => ({ revision: 1, gameId: 'tank-battle', gameTitle: '坦克大战', state: 'waiting',
  ownerPlayerId: self.playerId, capacity: 4, minPlayers: 2, matchId: null,
  members: [member(self, 0)], selfControl: { connectionId: 'connection-1', controlEpoch: 1, canControl: true }, closeReason: null, ...changes })

function clock() {
  let time = 0, sequence = 0
  const tasks = new Map()
  return { now: () => time, setTimer(fn, delay) { const id = ++sequence; tasks.set(id, { fn, at: time + delay }); return id },
    clearTimer: id => tasks.delete(id), count: () => tasks.size,
    advance(ms) {
      const end = time + ms
      while (true) {
        const item = [...tasks].filter(([, task]) => task.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0]
        if (!item) break
        tasks.delete(item[0]); time = item[1].at; item[1].fn()
      }
      time = end
    },
  }
}
function events() {
  const listeners = new Map()
  return { addEventListener(type, listener) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(listener) },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener) },
    emit(type) { for (const listener of listeners.get(type) || []) listener({}) },
    count: () => [...listeners.values()].reduce((sum, values) => sum + values.size, 0),
  }
}
function harness({ lobby = true } = {}) {
  const timers = clock(), target = events(), sockets = []
  let sequence = 0, active = true
  class Socket {
    constructor() { this.readyState = 0; this.protocol = 'online-v1'; this.sent = []; sockets.push(this) }
    send(raw) { this.sent.push(JSON.parse(raw)) }
    open() { this.readyState = 1; this.onopen?.({}) }
    receive(message) { this.onmessage?.({ data: JSON.stringify(message) }) }
    close(code = 1000) { this.readyState = 3; this.closeCode = code }
    remoteClose(code = 1006) { this.readyState = 3; this.onclose?.({ code }) }
  }
  const connection = createOnlineConnection({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ player: self, wsTicket: 'a'.repeat(43), expiresAt: 80000 }) }),
    WebSocketImpl: Socket, origin: 'https://local.test', getToken: () => '', getTabId: () => 'tab-1',
    eventTarget: target, createRequestId: () => `request-${++sequence}`, ...timers, random: () => 0.5,
  })
  const client = lobby ? createLobbyClient({ connection, ...timers, eventTarget: target, visibilityTarget: target, isActive: () => active }) : null
  const current = () => sockets.at(-1)
  const ack = (command, socket = current()) => socket.receive(frame('ack', { acceptedType: command.type, duplicate: false }, {}, command.requestId))
  const last = type => current().sent.filter(command => command.type === type).at(-1)
  async function ready() {
    const socket = current()
    socket.open()
    socket.receive(frame('connection.welcome', { player: self, connectionId: 'connection-1', serverTime: 50000, heartbeatIntervalMs: 10000 }, {}, last('connection.hello').requestId))
    ack(last('online.subscribe'))
    socket.receive(frame('online.snapshot', { revision: 1, players: [{ ...self, status: 'available' }] }))
    if (client) {
      ack(last('connection.activity')); ack(last('invite.sync')); ack(last('room.current'))
      socket.receive(frame('invite.snapshot', { invites: [] })); socket.receive(frame('room.absent'))
    }
    await flush()
    return socket
  }
  return { connection, lobby: client, timers, target, sockets, current, last, ack,
    async start() { connection.start(); await flush(); return ready() }, ready,
    invite(value = invite(), notify = true) { current().receive(frame('invite.updated', { invite: value, notify })) },
    room(value = room(), roomId = 'room-1') { current().receive(frame('room.snapshot', value, { roomId })) },
    setActive(value, event = 'focus') { active = value; target.emit(event) },
    dispose() { client?.dispose(); connection.dispose() },
  }
}

test('public requests use immutable context/body and retry one ID only at 1/2/4 seconds', async () => {
  const h = harness({ lobby: false }); await h.start()
  const context = { roomId: 'room-1', controlEpoch: 1 }, payload = { ready: true }
  const promise = h.connection.request('room.ready', payload, context)
  const initial = h.last('room.ready')
  context.controlEpoch = 9; payload.ready = false
  for (const delay of [1000, 2000, 4000]) h.timers.advance(delay)
  assert.equal(h.current().sent.filter(command => command.type === 'room.ready').length, 4)
  h.current().sent.filter(command => command.type === 'room.ready').forEach(command => assert.deepEqual(command, initial))
  h.ack(initial); assert.equal((await promise).payload.acceptedType, 'room.ready')
  h.dispose()
})

test('correlated business denials reject one request without dropping online presence', async () => {
  for (const code of ['FORBIDDEN', 'STALE_CONTROL', 'ROOM_FULL', 'PLAYER_BUSY', 'INVITE_EXPIRED', 'RATE_LIMITED']) {
    const h = harness({ lobby: false }); await h.start()
    const promise = h.connection.request('room.create', { gameId: 'tank-battle', capacity: 4 })
    const rejected = assert.rejects(promise, { code })
    h.current().receive(frame('error', { code, message: '操作未完成', retryable: false }, {}, h.last('room.create').requestId))
    await rejected
    assert.equal(h.connection.store.getState().connectionStatus, 'open')
    assert.equal(h.connection.store.getState().self.playerId, self.playerId)
    h.dispose()
  }
})

test('disconnect rejects pending side effects and captured callbacks cannot resolve them or replay after recovery', async () => {
  const h = harness({ lobby: false }); await h.start()
  const promise = h.connection.request('room.create', { gameId: 'tank-battle', capacity: 4 })
  const rejected = assert.rejects(promise, { code: 'CONNECTION_CLOSED' })
  const old = h.current(), callback = old.onmessage, command = h.last('room.create')
  old.remoteClose(); await rejected
  h.timers.advance(1000); await flush(); await h.ready()
  callback({ data: JSON.stringify(frame('ack', { acceptedType: command.type, duplicate: false }, {}, command.requestId)) })
  assert.equal(h.current().sent.some(message => message.type === 'room.create'), false)
  h.dispose()
})

test('request queues are bounded; non-ACK types and reserved context cannot bypass validation', async () => {
  const h = harness({ lobby: false }); await h.start()
  await assert.rejects(h.connection.request('connection.ping'), { code: 'INVALID_MESSAGE' })
  await assert.rejects(h.connection.request('room.create', { gameId: 'tank-battle', capacity: 4 }, { playerId: 'forged' }), { code: 'INVALID_MESSAGE' })
  await assert.rejects(h.connection.request('online.sync', {}, { requestId: 'forged' }), { code: 'INVALID_MESSAGE' })
  const pending = Array.from({ length: MAX_PENDING_REQUESTS }, () => h.connection.request('room.current').catch(error => error.code))
  await assert.rejects(h.connection.request('room.current'), { code: 'CAPACITY_REACHED' })
  h.dispose(); assert.deepEqual(await Promise.all(pending), Array(MAX_PENDING_REQUESTS).fill('CONNECTION_RESET'))
  assert.equal(h.timers.count(), 0)
})

test('an exhausted business ACK deadline rejects without creating a new request or ending presence', async () => {
  const h = harness({ lobby: false }); await h.start()
  const rejected = assert.rejects(h.connection.request('room.current'), { code: 'ACK_TIMEOUT' })
  h.timers.advance(11000); await rejected
  assert.equal(h.current().sent.filter(command => command.type === 'room.current').length, 4)
  assert.equal(h.connection.store.getState().connectionStatus, 'open')
  h.dispose()
})

test('transport subscriptions unsubscribe independently and only validated current messages are delivered', async () => {
  const h = harness({ lobby: false }); await h.start()
  let count = 0, resets = 0
  const remove = h.connection.subscribeMessages(() => { count += 1 })
  h.connection.subscribeMessages(() => { throw Error('observer only') })
  const reset = h.connection.subscribeConnectionReset(() => { resets += 1 })
  h.current().receive(frame('room.absent')); assert.equal(count, 1)
  remove(); h.current().receive(frame('room.absent')); assert.equal(count, 1)
  h.current().receive({ invalid: true }); assert.equal(count, 1); assert.equal(resets, 1)
  reset(); h.dispose(); assert.equal(resets, 1)
})

test('invitation snapshots and duplicate updates cannot revive terminal invitations; unsafe identity changes are atomic', () => {
  const store = createInviteStore()
  store.applyUpdated({ invite: invite(), notify: false }, self.playerId)
  store.applyUpdated({ invite: invite({ state: 'expired', reason: 'expired' }), notify: false }, self.playerId)
  store.applySnapshot({ invites: [invite()] }, self.playerId)
  assert.equal(store.getState().incoming[0].state, 'expired')
  const previous = store.getState()
  assert.throws(() => store.applyUpdated({ invite: invite({ targetPlayerId: 'someone-else' }), notify: false }, self.playerId))
  assert.deepEqual(store.getState(), previous)
  assert.ok(Object.isFrozen(previous.incoming[0].sender))
})

test('room store prevents revision and control rollback, rejects duplicate seats, and permits a later reinvite after leaving', () => {
  const store = createRoomStore()
  store.applySnapshot('room-1', room({ revision: 3 }), self.playerId)
  store.applyControl('room-1', { selfControl: { connectionId: 'other-tab', controlEpoch: 2, canControl: false } })
  store.applySnapshot('room-1', room({ revision: 4 }), self.playerId)
  assert.equal(store.getState().room.selfControl.canControl, false)
  store.applySnapshot('room-1', room({ revision: 2 }), self.playerId)
  assert.equal(store.getState().room.revision, 4)
  const previous = store.getState()
  assert.throws(() => store.applySnapshot('room-1', room({ revision: 5, members: [member(self, 0), member(other, 0)] }), self.playerId))
  assert.deepEqual(store.getState(), previous)
  store.applyLeft('room-1', 'left')
  assert.equal(store.applySnapshot('room-1', room({ revision: 4 }), self.playerId), 'duplicate')
  store.applySnapshot('room-1', room({ revision: 6 }), self.playerId)
  assert.equal(store.getState().room.roomId, 'room-1')
})

test('recovery requests invite snapshot and current room once, without replaying create or accept', async () => {
  const h = harness(); await h.start()
  assert.equal(h.current().sent.filter(command => command.type === 'invite.sync').length, 1)
  assert.equal(h.current().sent.filter(command => command.type === 'room.current').length, 1)
  h.room(); h.invite()
  h.current().remoteClose()
  assert.equal(h.lobby.roomStore.getState().room, null)
  assert.deepEqual(h.lobby.inviteStore.getState().incoming, [])
  h.timers.advance(1000); await flush(); await h.ready()
  assert.equal(h.current().sent.filter(command => command.type === 'invite.sync').length, 1)
  assert.ok(!h.current().sent.some(command => ['room.create', 'invite.respond'].includes(command.type)))
  h.dispose()
})

test('normal leave waits for matching authoritative departure as well as ACK', async () => {
  for (const eventFirst of [true, false]) {
    const h = harness(); await h.start(); h.room()
    let completed = false
    const promise = h.lobby.leaveRoom().then(() => { completed = true })
    const command = h.last('room.leave')
    if (eventFirst) h.current().receive(frame('room.left', { reason: 'left' }, { roomId: 'room-1' }))
    else h.ack(command)
    await flush(); assert.equal(completed, false)
    h.current().receive(frame('room.left', { reason: 'left' }, { roomId: 'unrelated' }))
    await flush(); assert.equal(completed, false)
    if (eventFirst) h.ack(command)
    else h.current().receive(frame('room.left', { reason: 'left' }, { roomId: 'room-1' }))
    await promise
    assert.equal(h.lobby.roomStore.getState().room, null)
    assert.equal(h.connection.store.getState().connectionStatus, 'open')
    h.dispose()
  }
})

test('creating a room waits for ACK plus explicit membership in either delivery order', async () => {
  for (const eventFirst of [false, true]) {
    const h = harness(); await h.start()
    let completed = false
    const promise = h.lobby.createRoom('tank-battle').then(result => { completed = true; return result })
    const command = h.last('room.create')
    if (eventFirst) h.room(); else h.ack(command)
    await flush(); assert.equal(completed, false)
    if (eventFirst) h.ack(command); else h.room()
    assert.equal((await promise).room.roomId, 'room-1')
    assert.deepEqual(h.lobby.roomStore.getState().pendingTypes, [])
    h.dispose()
  }
})

test('acceptance never navigates on ACK/accepted alone and ignores a different room snapshot', async () => {
  const h = harness(); await h.start(); h.invite()
  let resolved = false
  const promise = h.lobby.respondInvite('invite-1', true).then(result => { resolved = true; return result })
  h.ack(h.last('invite.respond'))
  h.invite(invite({ state: 'accepted', reason: 'accepted' }), false)
  h.room(room(), 'unrelated-room'); await flush(); assert.equal(resolved, false)
  h.room(room({ ownerPlayerId: other.playerId, members: [member(other, 0), member(self, 1)] }))
  assert.equal((await promise).room.roomId, 'room-1')
  h.dispose()
})

test('acceptance supports event-before-ACK and one click at a time without locally taking a seat', async () => {
  const h = harness(); await h.start(); h.invite()
  const first = h.lobby.respondInvite('invite-1', true)
  await assert.rejects(h.lobby.respondInvite('invite-1', false), { code: 'CONFLICT' })
  assert.deepEqual(h.lobby.inviteStore.getState().processingIds, ['invite-1'])
  assert.equal(h.lobby.roomStore.getState().room, null)
  h.room(); h.ack(h.last('invite.respond'))
  assert.equal((await first).room.roomId, 'room-1')
  assert.deepEqual(h.lobby.inviteStore.getState().processingIds, [])
  h.dispose()
})

test('expired invite rejection keeps the connection and never resolves membership', async () => {
  const h = harness(); await h.start(); h.invite()
  const rejected = assert.rejects(h.lobby.respondInvite('invite-1', true), { code: 'INVITE_EXPIRED' })
  h.current().receive(frame('error', { code: 'INVITE_EXPIRED', message: '邀请已过期', retryable: false }, {}, h.last('invite.respond').requestId))
  await rejected
  assert.equal(h.connection.store.getState().connectionStatus, 'open')
  assert.equal(h.lobby.roomStore.getState().room, null)
  assert.equal(h.lobby.inviteStore.getState().error.code, 'INVITE_EXPIRED')
  h.dispose()
})

test('missing member confirmation times out and synchronizes authority without replaying create', async () => {
  const h = harness(); await h.start()
  const rejected = assert.rejects(h.lobby.createRoom('tank-battle'), { code: 'SYNC_TIMEOUT' })
  h.ack(h.last('room.create'))
  h.timers.advance(LOBBY_CONFIRM_TIMEOUT_MS); await rejected; await flush()
  assert.equal(h.current().sent.filter(command => command.type === 'room.create').length, 1)
  assert.equal(h.current().sent.filter(command => command.type === 'room.current').length, 2)
  h.dispose(); await flush()
})

test('reset between room snapshot and ACK rejects the intended navigation and clears old timers', async () => {
  const h = harness(); await h.start(); h.invite()
  const rejected = assert.rejects(h.lobby.respondInvite('invite-1', true), { code: 'CONNECTION_RESET' })
  h.room(); h.target.emit('yushuai:identity-change')
  await rejected
  assert.equal(h.lobby.roomStore.getState().room, null)
  assert.deepEqual(h.lobby.inviteStore.getState().processingIds, [])
  h.dispose(); await flush(); assert.equal(h.timers.count(), 0)
})

test('only a server-selected pending invite update notifies; other tabs and snapshots just update state', async () => {
  const h = harness(); await h.start()
  const notices = []; const unsubscribe = h.lobby.subscribeNotifications(value => notices.push(value.inviteId))
  h.invite(invite(), false)
  h.current().receive(frame('invite.snapshot', { invites: [invite()] }))
  assert.equal(notices.length, 0)
  h.invite(invite({ inviteId: 'invite-2' }), true)
  h.invite(invite({ inviteId: 'invite-2' }), true)
  h.invite(invite({ inviteId: 'invite-2', state: 'cancelled', reason: 'sender_cancelled' }), true)
  assert.deepEqual(notices, ['invite-2'])
  unsubscribe(); h.invite(invite({ inviteId: 'invite-3' }), true)
  assert.equal(notices.length, 1)
  h.dispose()
})

test('room actions use the server epoch and readonly tabs must explicitly claim control', async () => {
  const h = harness(); await h.start()
  h.room(room({ selfControl: { connectionId: 'other-tab', controlEpoch: 5, canControl: false } }))
  await assert.rejects(h.lobby.setReady(true), { code: 'STALE_CONTROL' })
  // The denial requests only read recovery, not a hidden control claim.
  assert.equal(h.current().sent.filter(command => command.type === 'control.claim').length, 0)
  const claimed = h.lobby.claimControl(); const command = h.last('control.claim')
  assert.deepEqual(Object.keys(command).sort(), ['payload', 'requestId', 'roomId', 'type', 'version'])
  h.current().receive(frame('control.changed', { selfControl: { connectionId: 'connection-1', controlEpoch: 6, canControl: true } }, { roomId: 'room-1' }))
  h.ack(command); await claimed
  const ready = h.lobby.setReady(true); assert.equal(h.last('room.ready').controlEpoch, 6)
  assert.equal(h.lobby.roomStore.getState().room.members[0].ready, false)
  h.ack(h.last('room.ready')); await ready
  h.dispose(); await flush()
})

test('server loading is stored without sending loaded/input or pretending playing; closure clears it', async () => {
  const h = harness(); await h.start(); h.room()
  const started = h.lobby.startRoom(); h.ack(h.last('room.start')); await started
  h.room(room({ revision: 2, state: 'loading', matchId: 'match-1', members: [member(self, 0), member(other, 1)] }))
  h.current().receive(frame('game.loading', { rulesVersion: 'tank-v1', mapId: 'arena-v1', seed: 1, loadDeadlineAt: 65000, serverTime: 50000, staticMap: tankMap,
    players: [{ playerId: self.playerId, seat: 0 }, { playerId: other.playerId, seat: 1 }] }, { roomId: 'room-1', matchId: 'match-1' }))
  assert.equal(h.lobby.roomStore.getState().loading.matchId, 'match-1')
  assert.equal(h.lobby.roomStore.getState().room.state, 'loading')
  assert.ok(!h.current().sent.some(command => ['game.loaded', 'game.input'].includes(command.type)))
  h.current().receive(frame('room.left', { reason: 'room_closed' }, { roomId: 'room-1' }))
  assert.equal(h.lobby.roomStore.getState().room, null); assert.equal(h.lobby.roomStore.getState().loading, null)
  h.dispose()
})

test('server clock uses monotonic elapsed time, activity transitions coalesce, and disposal releases all resources', async () => {
  const h = harness(); await h.start()
  assert.equal(h.lobby.getServerTime(), 50000)
  h.setActive(false, 'visibilitychange'); h.setActive(false, 'blur')
  h.timers.advance(100)
  assert.equal(h.current().sent.filter(command => command.type === 'connection.activity').length, 2)
  assert.deepEqual(h.last('connection.activity').payload, { active: false })
  h.setActive(true); h.timers.advance(100)
  assert.equal(h.current().sent.filter(command => command.type === 'connection.activity').length, 2)
  h.ack(h.last('connection.activity')); await flush(); h.timers.advance(100)
  assert.deepEqual(h.last('connection.activity').payload, { active: true })
  assert.equal(h.lobby.getServerTime(), 50300)
  h.dispose(); await flush()
  assert.equal(h.timers.count(), 0); assert.equal(h.target.count(), 0); assert.equal(h.lobby.getServerTime(), null)
})
