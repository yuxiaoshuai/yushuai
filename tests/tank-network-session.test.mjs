import assert from 'node:assert/strict'
import test from 'node:test'
import { createNetworkGameSession } from '../src/games/tank/adapters/networkGameSession.js'
import map from '../docs/online/contracts/tank-map.v1.json' with { type: 'json' }

const clone = value => JSON.parse(JSON.stringify(value))
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
class Events {
  listeners = new Map()
  addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(callback) }
  removeEventListener(type, callback) { this.listeners.get(type)?.delete(callback) }
  emit(type) { for (const callback of [...(this.listeners.get(type) || [])]) callback({ target: this }) }
  count() { return [...this.listeners.values()].reduce((n, list) => n + list.size, 0) }
}
function store(initial) {
  let value = initial
  const listeners = new Set()
  return { getState: () => value, update(patch) { value = { ...value, ...patch }; for (const callback of [...listeners]) callback(value) },
    subscribe(callback) { listeners.add(callback); callback(value); return () => listeners.delete(callback) }, count: () => listeners.size }
}
function loading() {
  return { roomId: 'room_1', matchId: 'match_1', rulesVersion: 'tank-v1', mapId: 'arena-v1', seed: 1,
    loadDeadlineAt: 1700000015000, serverTime: 1700000000000, staticMap: clone(map), players: [{ playerId: 'p1', seat: 0 }, { playerId: 'p2', seat: 1 }] }
}
function initialRoom({ state = 'loading', canControl = true, controlEpoch = 1 } = {}) {
  return { roomId: 'room_1', matchId: 'match_1', state, gameId: 'tank-battle', gameTitle: '坦克大战', capacity: 4, ownerPlayerId: 'p1',
    members: [{ playerId: 'p1', seat: 0 }, { playerId: 'p2', seat: 1 }], selfControl: { connectionId: 'connection_1', canControl, controlEpoch } }
}
function snapshot(tick = 0, changes = {}) {
  const payload = { rulesVersion: 'tank-v1', remainingTicks: 5400 - tick, serverTime: 1700000000000 + Math.round(tick * 1000 / 30),
    terrainRevision: 0, destroyedBricks: [], bullets: [], tanks: [0, 1].map(seat => ({ playerId: `p${seat + 1}`, seat,
      x: seat ? 866000 : 66000, y: 66000, direction: seat ? 'left' : 'right', hp: 3, alive: true, connected: true,
      controlEpoch: 1, lastInputSeq: 0 })), ...changes }
  return { version: 1, type: 'game.snapshot', requestId: null, roomId: 'room_1', matchId: 'match_1', serverTick: tick, payload }
}
function fixture(options = {}) {
  let time = 0, handle = 0, disposedInput = 0, disposedRenderer = 0
  const timers = new Map(), frames = new Map(), oldFrames = [], messages = new Set(), resets = new Set()
  const requests = [], inputs = [], draws = [], hud = [], unavailable = []
  const roomStore = store({ room: initialRoom(options), loading: options.state === 'playing' ? null : loading() })
  const onlineStore = store({ self: { playerId: 'p1' }, hasSnapshot: true, connectionStatus: 'open' })
  const window = new Events(), document = new Events(), focus = new Events()
  document.hidden = false; document.visibilityState = 'visible'
  let intention = { direction: 'none', fire: false }, inputOptions
  const connection = { store: onlineStore,
    request(type, payload = {}, context = {}) {
      const record = { type, payload, context }; requests.push(record)
      if (options.request) return options.request(record)
      return Promise.resolve({ type: 'ack', payload: { acceptedType: type, duplicate: false } })
    },
    send(type, payload, context) { inputs.push({ at: time, type, payload, context }); return options.send !== false },
    subscribeMessages(callback) { messages.add(callback); return () => messages.delete(callback) },
    subscribeConnectionReset(callback) { resets.add(callback); return () => resets.delete(callback) },
  }
  let claims = 0
  const lobby = { roomStore, claimControl() { claims++; return options.claim ? options.claim() : Promise.resolve() } }
  const session = createNetworkGameSession({ connection, lobby, canvas: {}, focusElement: focus,
    eventTarget: window, visibilityTarget: document, now: () => time,
    setTimer(callback, delay) { const id = ++handle; timers.set(id, { at: time + delay, callback }); return id },
    clearTimer(id) { timers.delete(id) },
    requestFrame(callback) { const id = ++handle; frames.set(id, callback); oldFrames.push(callback); return id }, cancelFrame(id) { frames.delete(id) },
    onHud: value => hud.push(value), onUnavailable: value => unavailable.push(value),
    inputFactory(config) {
      inputOptions = config
      const change = next => { const differs = next.direction !== intention.direction || next.fire !== intention.fire; intention = { ...next }; if (differs) config.onChange(intention) }
      return { getIntent: () => config.isEnabled() ? { ...intention } : { direction: 'none', fire: false },
        submitInput(value) { if (!config.isEnabled()) return false; change(value); return true },
        clear() { change({ direction: 'none', fire: false }) }, dispose() { disposedInput++ } }
    },
    rendererFactory() { if (options.rendererFailure) throw new Error('Canvas unavailable'); return { draw: world => draws.push(world), dispose() { disposedRenderer++ } } },
  })
  const emit = value => { for (const callback of [...messages]) callback(value) }
  function setRoom(patch) { roomStore.update({ room: { ...roomStore.getState().room, ...patch } }) }
  function play(tick = 0, changes = {}) { setRoom({ state: 'playing' }); emit(snapshot(tick, changes)) }
  function advance(ms) {
    const end = time + ms
    for (let steps = 0; steps < 10000; steps++) {
      const next = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!next) break
      time = next[1].at; timers.delete(next[0]); next[1].callback()
      assert.ok(steps < 9999, 'timers must remain bounded')
    }
    time = end
  }
  function frame() { const current = [...frames.values()]; frames.clear(); current.forEach(callback => callback(time)) }
  function recover(tick = 2, overrides = {}) {
    const frame = snapshot(tick, overrides.snapshot)
    frame.type = 'game.recovered'
    frame.payload = { controlEpoch: roomStore.getState().room.selfControl.controlEpoch,
      selfControl: clone(roomStore.getState().room.selfControl), mapId: 'arena-v1', seed: 1, staticMap: clone(map), snapshot: frame.payload, result: null, ...overrides }
    emit(frame)
  }
  function disconnect() {
    roomStore.update({ room: null, loading: null })
    for (const callback of [...resets]) callback({ code: 'NETWORK_OFFLINE' })
    onlineStore.update({ connectionStatus: 'reconnecting', hasSnapshot: false, self: null })
  }
  function reconnect(controlEpoch = 2) {
    onlineStore.update({ connectionStatus: 'open', hasSnapshot: true, self: { playerId: 'p1' } })
    roomStore.update({ room: initialRoom({ state: 'playing', controlEpoch }) })
  }
  return { session, requests, inputs, draws, hud, unavailable, roomStore, onlineStore, emit, setRoom, play, advance, frame, recover,
    disconnect, reconnect, window, document, timers, frames, oldFrames, messages, resets,
    pause: () => { inputOptions.onPause('blur') }, get claims() { return claims },
    get disposedInput() { return disposedInput }, get disposedRenderer() { return disposedRenderer } }
}

test('a confirmed member loads resources once; ACK alone cannot start the battle', async () => {
  const f = fixture()
  try {
    assert.equal(f.session.start(), true); assert.equal(f.session.start(), false)
    await flush()
    assert.equal(f.requests.filter(item => item.type === 'game.loaded').length, 1)
    assert.deepEqual(f.requests[0], { type: 'game.loaded', payload: { rulesVersion: 'tank-v1', mapId: 'arena-v1' }, context: { roomId: 'room_1', matchId: 'match_1', controlEpoch: 1 } })
    assert.equal(f.session.getHud().status, 'loading'); assert.equal(f.inputs.length, 0)
    const meta = loading(); delete meta.roomId; delete meta.matchId
    f.emit({ type: 'game.loading', roomId: 'room_1', matchId: 'match_1', payload: meta })
    assert.equal(f.requests.filter(item => item.type === 'game.loaded').length, 1)
    f.play(); assert.equal(f.session.getHud().status, 'playing'); assert.equal(f.session.getHud().hp, 3)
    assert.equal(f.inputs[0].context.inputSeq, 1)
  } finally { f.session.dispose() }
})

test('missing loading metadata requests the complete state before acknowledging resources', async () => {
  const f = fixture()
  try {
    f.roomStore.update({ loading: null })
    f.session.start(); f.advance(100); await flush()
    assert.equal(f.requests.filter(item => item.type === 'game.loaded').length, 0)
    assert.equal(f.requests.filter(item => item.type === 'game.recover').length, 1)
    const meta = loading(); delete meta.roomId; delete meta.matchId
    f.emit({ type: 'game.loading', roomId: 'room_1', matchId: 'match_1', payload: meta })
    assert.equal(f.requests.filter(item => item.type === 'game.loaded').length, 1)
    assert.equal(f.inputs.length, 0)
  } finally { f.session.dispose() }
})

test('a URL-like room id cannot construct a session without authenticated membership', () => {
  for (const room of [null, { ...initialRoom(), members: [{ playerId: 'other' }] }, { ...initialRoom(), matchId: null }, { ...initialRoom(), state: 'waiting' }]) {
    assert.throws(() => createNetworkGameSession({ roomStore: store({ room }), connection: { store: store({ self: { playerId: 'p1' } }) } }), /Confirmed game membership/)
  }
})

test('input changes send promptly and remain at most 20 per rolling second independent of RAF', () => {
  const f = fixture()
  try {
    f.session.start(); f.play()
    for (let i = 0; i < 150; i++) {
      f.advance(10); f.session.submitInput({ direction: i % 2 ? 'left' : 'right', fire: i % 3 === 0 })
      for (let frame = 0; frame < 4; frame++) f.frame()
    }
    assert.ok(f.inputs.length > 20)
    for (const input of f.inputs) assert.ok(f.inputs.filter(other => other.at > input.at - 1000 && other.at <= input.at).length <= 20)
    for (let i = 1; i < f.inputs.length; i++) {
      assert.ok(f.inputs[i].at - f.inputs[i - 1].at >= 50)
      assert.equal(f.inputs[i].context.inputSeq, f.inputs[i - 1].context.inputSeq + 1)
    }
    const count = f.inputs.length
    for (let i = 0; i < 200; i++) f.frame()
    assert.equal(f.inputs.length, count)
    assert.deepEqual(Object.keys(f.inputs.at(-1).payload).sort(), ['direction', 'fire'])
  } finally { f.session.dispose() }
})

test('held input refreshes below the 250ms lease and blur sends neutral within the same rate budget', () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.session.submitInput({ direction: 'up', fire: true }); f.advance(350)
    assert.equal(f.inputs.at(-1).payload.direction, 'up')
    for (let i = 1; i < f.inputs.length; i++) assert.ok(f.inputs[i].at - f.inputs[i - 1].at <= 100)
    f.pause(); f.advance(50)
    assert.deepEqual(f.inputs.at(-1).payload, { direction: 'none', fire: false })
    f.document.hidden = true; f.document.visibilityState = 'hidden'; f.document.emit('visibilitychange'); f.advance(100)
    assert.equal(f.session.getHud().paused, false)
    assert.deepEqual(f.inputs.at(-1).payload, { direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('disconnect clears held input; snapshots alone cannot restore control before full recovery', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.session.submitInput({ direction: 'up', fire: true }); f.advance(50)
    f.disconnect(); const count = f.inputs.length
    f.advance(1000); assert.equal(f.inputs.length, count); assert.equal(f.session.getHud().status, 'reconnecting')
    assert.ok(f.draws.length > 0, 'last authoritative picture is retained')
    f.reconnect(2); f.emit(snapshot(10, { tanks: snapshot().payload.tanks.map(tank => ({ ...tank, controlEpoch: tank.playerId === 'p1' ? 2 : 1 })) }))
    f.advance(100); await flush(); assert.equal(f.inputs.length, count)
    assert.ok(f.requests.some(item => item.type === 'game.recover'))
    f.recover(12, { snapshot: snapshot(12, { tanks: snapshot().payload.tanks.map(tank => ({ ...tank, controlEpoch: tank.playerId === 'p1' ? 2 : 1 })) }).payload })
    assert.equal(f.session.getHud().status, 'playing')
    assert.equal(f.inputs.at(-1).context.controlEpoch, 2); assert.equal(f.inputs.at(-1).context.inputSeq, 1)
    assert.deepEqual(f.inputs.at(-1).payload, { direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('read-only tags require explicit server control; local claim ACK cannot grant it', async () => {
  const f = fixture({ state: 'playing', canControl: false })
  try {
    f.session.start(); f.advance(100); await flush(); f.recover()
    assert.equal(f.session.getHud().canControl, false)
    assert.equal(f.session.submitInput({ direction: 'up', fire: true }), false)
    assert.equal(f.inputs.length, 0)
    await f.session.claimControl(); assert.equal(f.claims, 1); assert.equal(f.inputs.length, 0)
    f.advance(500)
    f.setRoom({ selfControl: { connectionId: 'connection_2', canControl: true, controlEpoch: 2 } })
    f.recover(4, { snapshot: snapshot(4, { tanks: snapshot().payload.tanks.map(tank => ({ ...tank, controlEpoch: tank.playerId === 'p1' ? 2 : 1 })) }).payload })
    assert.equal(f.session.getHud().canControl, true)
    const count = f.inputs.length
    f.setRoom({ selfControl: { connectionId: 'connection_3', canControl: false, controlEpoch: 3 } })
    f.advance(200); assert.equal(f.inputs.length, count); assert.equal(f.session.getHud().canControl, false)
  } finally { f.session.dispose() }
})

test('old match and old tick snapshots cannot move the world or change the result', () => {
  const f = fixture()
  try {
    f.session.start(); f.play(10)
    const old = snapshot(20); old.matchId = 'old_match'; f.emit(old)
    f.emit(snapshot(8)); f.frame()
    assert.equal(f.session.getHud().tick, 10)
    const oldResult = { version: 1, type: 'game.finished', requestId: null, roomId: 'room_1', matchId: 'old_match', serverTick: 20,
      payload: { reason: 'last_alive', winnerPlayerId: 'p1', tiedPlayerIds: [], scores: [{ playerId: 'p1', hp: 3 }, { playerId: 'p2', hp: 0 }] } }
    f.emit(oldResult); assert.equal(f.session.getHud().result, null)
  } finally { f.session.dispose() }
})

test('server result is displayed once and disables input; client fire never changes HP', () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.session.submitInput({ direction: 'none', fire: true }); f.advance(300)
    assert.equal(f.session.getHud().hp, 3)
    const terminal = snapshot(12, { tanks: snapshot().payload.tanks.map(tank => tank.playerId === 'p2' ? { ...tank, hp: 0, alive: false } : tank) })
    f.emit(terminal); f.setRoom({ state: 'finished' })
    const result = { reason: 'last_alive', winnerPlayerId: 'p1', tiedPlayerIds: [], scores: [{ playerId: 'p1', hp: 3 }, { playerId: 'p2', hp: 0 }] }
    f.emit({ ...terminal, type: 'game.finished', payload: result })
    const count = f.inputs.length; f.advance(1000)
    assert.equal(f.inputs.length, count); assert.deepEqual(f.session.getHud().result, result)
    assert.equal(f.session.getHud().status, 'finished')
    assert.equal(f.session.submitInput({ direction: 'up', fire: true }), false)
  } finally { f.session.dispose() }
})

test('recovery ACK without a complete frame never silently resumes', async () => {
  const f = fixture({ state: 'playing' })
  try {
    f.session.start(); f.advance(100); await flush()
    assert.equal(f.session.getHud().status, 'loading'); assert.equal(f.inputs.length, 0)
    f.advance(12000); assert.equal(f.session.getHud().synchronizing, true)
    assert.ok(f.session.getHud().message.includes('同步'))
    f.advance(23000); assert.equal(f.unavailable.length, 1)
    assert.equal(f.unavailable[0].code, 'RECOVERY_TIMEOUT')
  } finally { f.session.dispose() }
})

test('long missing snapshots trigger complete sync and never replay held input', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.session.submitInput({ direction: 'right', fire: true }); f.advance(2200); await flush()
    assert.ok(f.requests.some(item => item.type === 'game.recover'))
    const count = f.inputs.length; f.advance(500); assert.equal(f.inputs.length, count)
    f.recover(60); f.advance(50)
    assert.deepEqual(f.inputs.at(-1).payload, { direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('returning from hidden state synchronizes instead of pausing the whole room', () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.document.hidden = true; f.document.emit('visibilitychange')
    f.advance(500); f.emit(snapshot(15)); assert.equal(f.session.getHud().tick, 15)
    f.document.hidden = false; f.document.emit('visibilitychange')
    assert.ok(f.requests.some(item => item.type === 'game.recover'))
    assert.equal(f.session.getHud().paused, false)
  } finally { f.session.dispose() }
})

test('server restart, explicit room loss and identity changes leave an actionable page once', () => {
  for (const trigger of [f => f.emit({ type: 'room.absent', payload: {} }),
    f => f.emit({ type: 'room.left', roomId: 'room_1', payload: { reason: 'disconnect_timeout' } }),
    f => f.onlineStore.update({ self: { playerId: 'different_identity' } })]) {
    const f = fixture()
    try {
      f.session.start(); f.play(); trigger(f); trigger(f)
      assert.equal(f.unavailable.length, 1); assert.equal(f.session.getHud().status, 'unavailable')
      assert.ok(f.unavailable[0].message.includes('大厅'))
      assert.equal(f.requests.filter(item => item.type === 'room.create').length, 0)
    } finally { f.session.dispose() }
  }
})

test('disposing releases all session resources and ignores queued frames and late ACKs without disposing online', async () => {
  let resolveLoaded
  const f = fixture({ request: item => item.type === 'game.loaded' ? new Promise(resolve => { resolveLoaded = resolve }) : Promise.resolve() })
  f.session.start(); f.play()
  const frames = [...f.oldFrames]
  f.session.dispose(); f.session.dispose()
  const count = f.hud.length, commands = f.requests.length
  resolveLoaded({ type: 'ack' }); await flush(); frames.forEach(frame => frame(99999)); f.advance(99999)
  assert.equal(f.hud.length, count); assert.equal(f.requests.length, commands)
  assert.equal(f.disposedInput, 1); assert.equal(f.disposedRenderer, 1)
  assert.equal(f.timers.size, 0); assert.equal(f.frames.size, 0); assert.equal(f.messages.size, 0); assert.equal(f.resets.size, 0)
  assert.equal(f.onlineStore.count(), 0); assert.equal(f.roomStore.count(), 0)
  assert.equal(f.window.count(), 0); assert.equal(f.document.count(), 0)
  assert.equal(f.onlineStore.getState().connectionStatus, 'open')
})

test('canvas initialization failure cleans up input rather than retaining a partial session', () => {
  const f = fixture({ rendererFailure: true })
  assert.throws(() => f.session.start(), /Canvas unavailable/)
  assert.equal(f.disposedInput, 1); assert.equal(f.timers.size, 0)
  assert.equal(f.messages.size, 0); assert.equal(f.window.count(), 0)
})

test('ordinary 15Hz snapshots keep HUD publication low-frequency', () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); const before = f.hud.length
    for (let i = 1; i <= 15; i++) { f.advance(67); f.emit(snapshot(i * 2)); f.frame() }
    assert.ok(f.hud.length - before <= 7, 'entities and every network tick must not enter Vue HUD state')
    assert.equal(f.session.getHud().tick, 30)
  } finally { f.session.dispose() }
})

test('input errors without room fields revoke sending and recover instead of retrying rejected intent', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.session.submitInput({ direction: 'up', fire: true }); f.advance(100)
    f.emit({ version: 1, type: 'error', requestId: 'rejected_input', payload: { code: 'STALE_INPUT', message: 'stale', retryable: false } })
    await flush(); const count = f.inputs.length
    f.advance(250); assert.equal(f.inputs.length, count)
    assert.equal(f.requests.filter(request => request.type === 'game.recover').length, 1)
    f.recover(10, { snapshot: snapshot(10, { tanks: snapshot().payload.tanks.map(tank => ({ ...tank, lastInputSeq: tank.playerId === 'p1' ? 27 : 0 })) }).payload })
    assert.equal(f.inputs.at(-1).context.inputSeq, 28)
    assert.deepEqual(f.inputs.at(-1).payload, { direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('retaking control cannot bypass the rolling input budget or accept an old recovered epoch', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play()
    for (let i = 0; i < 12; i++) { f.advance(50); f.session.submitInput({ direction: i % 2 ? 'up' : 'down', fire: false }) }
    f.setRoom({ selfControl: { connectionId: 'new_control', canControl: true, controlEpoch: 2 } })
    f.recover(18, { controlEpoch: 1, selfControl: { connectionId: 'old_control', canControl: true, controlEpoch: 1 } })
    assert.equal(f.session.getHud().synchronizing, true)
    f.recover(20, { snapshot: snapshot(20, { tanks: snapshot().payload.tanks.map(tank => ({ ...tank, controlEpoch: tank.playerId === 'p1' ? 2 : 1 })) }).payload })
    for (let i = 0; i < 12; i++) { f.advance(50); f.session.submitInput({ direction: i % 2 ? 'up' : 'down', fire: false }) }
    for (const input of f.inputs) assert.ok(f.inputs.filter(other => other.at > input.at - 1000 && other.at <= input.at).length <= 20)
    assert.equal(f.inputs.at(-1).context.controlEpoch, 2)
  } finally { f.session.dispose() }
})

test('recovered eliminated members remain read-only and preserve the authoritative terminal result', () => {
  const f = fixture({ state: 'finished' })
  try {
    f.session.start()
    const result = { reason: 'last_alive', winnerPlayerId: 'p2', tiedPlayerIds: [], scores: [{ playerId: 'p1', hp: 0 }, { playerId: 'p2', hp: 2 }] }
    const terminal = snapshot(100, { tanks: snapshot().payload.tanks.map(tank => tank.playerId === 'p1' ? { ...tank, hp: 0, alive: false } : { ...tank, hp: 2 }) })
    f.recover(100, { snapshot: terminal.payload, result })
    assert.equal(f.session.getHud().hp, 0); assert.equal(f.session.getHud().status, 'finished')
    assert.deepEqual(f.session.getHud().result, result)
    assert.equal(f.session.submitInput({ direction: 'up', fire: true }), false)
    assert.equal(f.inputs.length, 0)
  } finally { f.session.dispose() }
})

test('a missing authoritative room rejects recovery without secretly creating a replacement', async () => {
  const f = fixture({ state: 'playing', request: () => Promise.reject({ code: 'NOT_FOUND' }) })
  try {
    f.session.start(); f.advance(100); await flush()
    assert.equal(f.unavailable.length, 1); assert.equal(f.unavailable[0].code, 'NOT_FOUND')
    assert.deepEqual(f.requests.map(request => request.type), ['game.recover'])
    assert.equal(f.inputs.length, 0)
  } finally { f.session.dispose() }
})

test('rules mismatch requests full state and then provides a refresh action if still incompatible', async () => {
  const f = fixture()
  try {
    f.roomStore.update({ loading: { ...loading(), rulesVersion: 'different_rules' } })
    f.session.start(); await flush()
    assert.equal(f.requests.filter(request => request.type === 'game.loaded').length, 0)
    assert.equal(f.requests.filter(request => request.type === 'game.recover').length, 1)
    f.setRoom({ state: 'playing' })
    f.recover(2, { snapshot: { ...snapshot(2).payload, rulesVersion: 'different_rules' } })
    assert.equal(f.unavailable.length, 1); assert.equal(f.unavailable[0].code, 'RULES_MISMATCH')
    assert.ok(f.unavailable[0].message.includes('刷新'))
  } finally { f.session.dispose() }
})

test('read-only loading tags never acknowledge resources for the controller and recover when play begins', async () => {
  const f = fixture({ canControl: false })
  try {
    f.session.start()
    assert.equal(f.requests.filter(request => request.type === 'game.loaded').length, 0)
    f.play(); f.advance(100); await flush()
    assert.equal(f.requests.filter(request => request.type === 'game.recover').length, 1)
    f.recover(4)
    assert.equal(f.session.getHud().status, 'playing'); assert.equal(f.session.getHud().canControl, false)
    assert.equal(f.inputs.length, 0)
  } finally { f.session.dispose() }
})

test('a late loaded ACK failure cannot roll back an already confirmed playing world', async () => {
  let rejectLoaded
  const f = fixture({ request: item => item.type === 'game.loaded'
    ? new Promise((resolve, reject) => { rejectLoaded = reject }) : Promise.resolve() })
  try {
    f.session.start(); f.play()
    for (let i = 1; i <= 55; i++) { f.advance(200); f.emit(snapshot(i * 6)) }
    rejectLoaded({ code: 'ACK_TIMEOUT' }); await flush()
    assert.equal(f.session.getHud().status, 'playing')
    assert.equal(f.session.getHud().synchronizing, false)
    const count = f.inputs.length
    f.advance(100); f.emit(snapshot(333))
    assert.ok(f.inputs.length > count)
    assert.equal(f.unavailable.length, 0)
  } finally { f.session.dispose() }
})

test('explicit full recovery cannot be satisfied by an ordinary snapshot', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.advance(100)
    await f.session.recover()
    const count = f.inputs.length
    f.emit(snapshot(6)); f.advance(100)
    assert.equal(f.session.getHud().synchronizing, true)
    assert.equal(f.inputs.length, count)
    f.recover(8)
    assert.equal(f.session.getHud().status, 'playing')
    assert.ok(f.inputs.length > count)
  } finally { f.session.dispose() }
})

test('initial metadata and loaded ACK cannot leave a silent loading screen indefinitely', async () => {
  const f = fixture()
  try {
    f.session.start(); await flush()
    f.advance(35000)
    assert.equal(f.unavailable.length, 1)
    assert.equal(f.unavailable[0].code, 'RECOVERY_TIMEOUT')
    assert.equal(f.inputs.length, 0)
    assert.equal(f.requests.filter(item => item.type === 'room.create').length, 0)
  } finally { f.session.dispose() }
})

test('late recovery ACK timeout cannot revoke a complete authoritative recovery already received', async () => {
  let rejectRecovery
  const f = fixture({ state: 'playing', request: item => item.type === 'game.recover'
    ? new Promise((resolve, reject) => { rejectRecovery = reject }) : Promise.resolve() })
  try {
    f.session.start(); f.advance(100)
    f.recover(3)
    assert.equal(f.session.getHud().status, 'playing')
    rejectRecovery({ code: 'ACK_TIMEOUT' }); await flush()
    assert.equal(f.session.getHud().status, 'playing')
    assert.equal(f.session.getHud().synchronizing, false)
  } finally { f.session.dispose() }
})

test('a throttled second recovery becomes read-only immediately instead of accepting partial state', async () => {
  const f = fixture()
  try {
    f.session.start(); f.play(); f.advance(100)
    await f.session.recover(); f.recover(3)
    f.advance(100); await f.session.recover()
    const count = f.inputs.length
    f.emit(snapshot(6)); f.advance(100)
    assert.equal(f.session.getHud().synchronizing, true)
    assert.equal(f.inputs.length, count)
    f.recover(9)
    assert.equal(f.session.getHud().status, 'playing')
  } finally { f.session.dispose() }
})
