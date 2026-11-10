import test from 'node:test'
import assert from 'node:assert/strict'
import { createNetworkPresentation } from '../src/games/tank/adapters/networkPresentation.js'
import { TANK_MAP, TANK_RULES } from '../src/games/tank/simulation/rules.js'

const clone = value => JSON.parse(JSON.stringify(value))
const roomId = 'room_1', matchId = 'match_1', playerId = 'player_1'
const epoch = 1
const metadata = () => ({ rulesVersion: 'tank-v1', mapId: 'arena-v1', staticMap: clone(TANK_MAP), seed: 1 })
const tank = (id, seat) => ({ playerId: id, seat, x: 66000 + seat * 96000, y: 34000,
  direction: 'right', hp: 3, alive: true, connected: true, controlEpoch: epoch, lastInputSeq: 0 })
function snapshot(tick = 0, serverTime = 1000000 + tick * 1000 / 30) {
  return { version: 1, type: 'game.snapshot', requestId: null, roomId, matchId, serverTick: tick,
    payload: { rulesVersion: 'tank-v1', remainingTicks: 5400 - tick, serverTime: Math.round(serverTime),
      terrainRevision: 0, tanks: [tank(playerId, 0), tank('player_2', 1)], bullets: [], destroyedBricks: [] } }
}
function recovered(frame) {
  const { rulesVersion, ...resources } = metadata()
  return { ...frame, type: 'game.recovered', payload: { ...resources, controlEpoch: epoch,
    selfControl: { connectionId: 'conn_1', controlEpoch: epoch, canControl: true },
    snapshot: clone(frame.payload), result: null } }
}
function presentation(options = {}) {
  const view = createNetworkPresentation({ roomId, matchId, playerId, ...options })
  assert.deepEqual(view.initialize(metadata()), { ok: true, recover: false })
  return view
}
const finished = (tick, scores = [{ playerId, hp: 3 }, { playerId: 'player_2', hp: 0 }]) => ({
  version: 1, type: 'game.finished', requestId: null, roomId, matchId, serverTick: tick,
  payload: { reason: 'last_alive', winnerPlayerId: playerId, tiedPlayerIds: [], scores },
})

test('requires authenticated match context, validated static map, and a first snapshot before drawing', () => {
  const view = createNetworkPresentation({ roomId, matchId, playerId })
  assert.equal(view.sample(0), null)
  assert.equal(view.pushSnapshot(snapshot(), 0).reason, 'MAP_MISSING')
  assert.equal(view.initialize({ ...metadata(), rulesVersion: 'other' }).reason, 'RULES_MISMATCH')
  assert.equal(view.initialize({ ...metadata(), mapId: 'other' }).reason, 'MAP_MISMATCH')
  const malformed = metadata(); malformed.staticMap.grid[1] = 'broken'
  assert.equal(view.initialize(malformed).reason, 'MAP_MISMATCH')
  assert.equal(view.initialize(metadata()).ok, true)
  assert.equal(view.sample(0), null)
  assert.equal(view.pushSnapshot(snapshot(), 0).ok, true)
  assert.equal(view.sample(0).tanks[0].isSelf, true)
  assert.equal(view.sample(0).width, 960000)
})

test('interpolates tanks and existing bullets 100ms behind mapped server timestamps', () => {
  const view = presentation()
  const a = snapshot(0, 1000000), b = snapshot(3, 1000100)
  a.payload.bullets = [{ bulletId: 1, ownerPlayerId: playerId, x: 100000, y: 50000, direction: 'right' }]
  b.payload.bullets = [{ ...a.payload.bullets[0], x: 118000 }]
  b.payload.tanks[0].x += 9000
  assert.equal(view.pushSnapshot(a, 1000).ok, true)
  assert.equal(view.pushSnapshot(b, 1100).ok, true)
  const mid = view.sample(1150)
  assert.equal(mid.tanks[0].x, 70500)
  assert.equal(mid.bullets[0].x, 109000)
  assert.equal(mid.bullets[0].width, 4000)
  assert.equal(mid.tick, 1.5)
  assert.equal(view.getLatestSnapshot().tanks[0].x, 75000)
})

test('does not extrapolate tanks, bullets, time or results after a prolonged gap', () => {
  const view = presentation()
  const message = snapshot(3)
  message.payload.bullets = [{ bulletId: 7, ownerPlayerId: playerId, x: 110000, y: 50000, direction: 'right' }]
  view.pushSnapshot(message, 100)
  const later = view.sample(600000)
  assert.equal(later.tanks[0].x, message.payload.tanks[0].x)
  assert.equal(later.bullets[0].x, 110000)
  assert.equal(later.tick, 3)
  assert.equal(later.remainingTicks, 5397)
  assert.equal(later.status, 'playing')
  assert.equal(later.result, null)
  assert.equal(view.stats().bufferedFrames, 1)
})

test('discards other rooms, old matches, duplicate and older ticks without requesting recovery', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(12), 500)
  for (const frame of [{ ...snapshot(15), roomId: 'other' }, { ...snapshot(15), matchId: 'old' }, snapshot(12), snapshot(9)]) {
    const result = view.pushSnapshot(frame, 600)
    assert.equal(result.ok, false)
    assert.equal(result.recover, false)
  }
  assert.equal(view.getLatestSnapshot().serverTick, 12)
})

test('complete terrain sets tolerate skipped revisions but reject missing or unknown brick IDs', () => {
  const view = presentation({ interpolationDelayMs: 0 })
  view.pushSnapshot(snapshot(), 0)
  const original = view.sample(0).walls
  const change = snapshot(12)
  change.payload.destroyedBricks = [0, 2, 5]
  change.payload.terrainRevision = 3
  assert.equal(view.pushSnapshot(change, 400).ok, true)
  const walls = view.sample(400).walls
  assert.equal(walls.length, original.length - 3)
  assert.equal(walls.filter(wall => wall.type === 'steel').length, original.filter(wall => wall.type === 'steel').length)
  const missing = snapshot(15); missing.payload.destroyedBricks = [0, 5]; missing.payload.terrainRevision = 2
  assert.equal(view.pushSnapshot(missing, 500).reason, 'TERRAIN_MISMATCH')
  const unknown = snapshot(18); unknown.payload.destroyedBricks = [0, 2, 5, 255]; unknown.payload.terrainRevision = 4
  assert.equal(view.pushSnapshot(unknown, 600).reason, 'TERRAIN_MISMATCH')
  const duplicate = snapshot(18); duplicate.payload.destroyedBricks = [0, 0]; duplicate.payload.terrainRevision = 2
  assert.equal(view.pushSnapshot(duplicate, 600).reason, 'INVALID_SNAPSHOT')
})

test('a complete recovery clears pre-disconnect interpolation and does not revive dead tanks', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(), 0)
  const next = snapshot(3); next.payload.tanks[0].x += 9000
  view.pushSnapshot(next, 100)
  const complete = recovered(snapshot(60))
  complete.payload.snapshot.tanks[0].hp = 0
  complete.payload.snapshot.tanks[0].alive = false
  complete.payload.snapshot.tanks[0].controlEpoch = 2
  complete.payload.controlEpoch = 2
  complete.payload.selfControl.controlEpoch = 2
  assert.equal(view.pushSnapshot(complete, 8000).ok, true)
  assert.equal(view.stats().bufferedFrames, 1)
  assert.equal(view.sample(8000).tanks[0].hp, 0)
  assert.equal(view.pushSnapshot(complete, 8050).ok, true, 'same-tick complete resync is valid')
  const revived = recovered(snapshot(63)); revived.payload.controlEpoch = 2; revived.payload.selfControl.controlEpoch = 2
  revived.payload.snapshot.tanks[0].controlEpoch = 2
  assert.equal(view.pushSnapshot(revived, 8100).reason, 'STATE_REGRESSION')
})

test('repeated same map initialization preserves buffers; same version cannot change map silently', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(), 0); view.pushSnapshot(snapshot(3), 100)
  assert.equal(view.initialize(metadata(), 150).ok, true)
  assert.equal(view.stats().bufferedFrames, 2)
  const changed = metadata()
  changed.staticMap.spawns[0].direction = 'left'
  assert.equal(view.initialize(changed, 150).reason, 'MAP_CHANGED')
  assert.equal(view.stats().bufferedFrames, 2)
})

test('only positions blend: HP, alive, direction, bullets and terrain use confirmed discrete states', () => {
  const view = presentation()
  const first = snapshot(), next = snapshot(3)
  first.payload.bullets = [{ bulletId: 1, ownerPlayerId: playerId, x: 100000, y: 50000, direction: 'right' }]
  next.payload.tanks[1].hp = 0; next.payload.tanks[1].alive = false
  next.payload.tanks[0].direction = 'down'; next.payload.tanks[0].x += 9000
  next.payload.bullets = [{ bulletId: 2, ownerPlayerId: playerId, x: 110000, y: 50000, direction: 'down' }]
  next.payload.destroyedBricks = [0]; next.payload.terrainRevision = 1
  view.pushSnapshot(first, 0); view.pushSnapshot(next, 100)
  const halfway = view.sample(150)
  assert.equal(halfway.tanks[1].hp, 3)
  assert.equal(halfway.tanks[1].alive, true)
  assert.equal(halfway.tanks[0].direction, 'right')
  assert.deepEqual(halfway.bullets.map(bullet => bullet.id), [1])
  assert(halfway.walls.some(wall => wall.brickId === 0))
  const arrived = view.sample(200)
  assert.equal(arrived.tanks[1].hp, 0)
  assert.deepEqual(arrived.bullets.map(bullet => bullet.id), [2])
  assert(!arrived.walls.some(wall => wall.brickId === 0))
  assert.equal(arrived.status, 'playing', 'even an apparent winner waits for server result')
})

test('epoch changes snap rather than blending control histories and prevent acknowledgement regression', () => {
  const view = presentation()
  const first = snapshot(); first.payload.tanks[0].lastInputSeq = 5
  const next = snapshot(3); next.payload.tanks[0].x += 9000; next.payload.tanks[0].controlEpoch = 2
  view.pushSnapshot(first, 0); view.pushSnapshot(next, 100)
  assert.equal(view.sample(150).tanks[0].x, 66000)
  const stale = snapshot(6)
  assert.equal(view.pushSnapshot(stale, 200).reason, 'STATE_REGRESSION')
  const sequence = snapshot(6); sequence.payload.tanks[0].controlEpoch = 2; sequence.payload.tanks[0].lastInputSeq = 2
  assert.equal(view.pushSnapshot(sequence, 200).ok, true)
  const regression = snapshot(9); regression.payload.tanks[0].controlEpoch = 2; regression.payload.tanks[0].lastInputSeq = 1
  assert.equal(view.pushSnapshot(regression, 300).reason, 'STATE_REGRESSION')
})

test('malformed or semantically impossible snapshots never enter the buffer', () => {
  const mutations = [
    message => { message.payload.remainingTicks-- },
    message => { message.payload.tanks[0].x = 960000 },
    message => { message.payload.tanks[0].hp = 0 },
    message => { message.payload.tanks[0].playerId = 'outsider' },
    message => { message.payload.tanks[1].seat = 0 },
    message => { message.payload.bullets = [{ bulletId: 1, ownerPlayerId: 'outsider', x: 0, y: 0, direction: 'right' }] },
    message => { message.payload.terrainRevision = 1 },
    message => { message.payload.rulesVersion = 'tank-v2' },
    message => { message.payload.tanks[0].x = NaN },
  ]
  for (const mutate of mutations) {
    const view = presentation(), frame = snapshot()
    mutate(frame)
    assert.equal(view.pushSnapshot(frame, 0).ok, false)
    assert.equal(view.stats().bufferedFrames, 0)
  }
})

test('detached frames, maps, results and sampled worlds cannot mutate presentation authority', () => {
  const view = presentation(), frame = snapshot()
  view.pushSnapshot(frame, 0)
  frame.payload.tanks[0].x = 123
  const sample = view.sample(0); sample.tanks[0].x = 456; sample.walls.length = 0
  const latest = view.getLatestSnapshot(); latest.tanks[0].hp = 0
  assert.equal(view.sample(0).tanks[0].x, 66000)
  assert.equal(view.getLatestSnapshot().tanks[0].hp, 3)
  assert(view.sample(0).walls.length > 0)
  const result = finished(0)
  view.acceptResult(result); result.payload.winnerPlayerId = 'outsider'
  assert.equal(view.sample(0).result.winnerPlayerId, playerId)
})

test('terminal result is server-owned, idempotent, and immediately presents the terminal frame', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(), 0)
  const end = snapshot(3); end.payload.tanks[1].hp = 0; end.payload.tanks[1].alive = false
  view.pushSnapshot(end, 100)
  assert.equal(view.acceptResult(finished(3)).ok, true)
  const world = view.sample(100)
  assert.equal(world.status, 'finished')
  assert.equal(world.tick, 3)
  assert.equal(world.tanks[1].hp, 0)
  assert.equal(view.acceptResult(finished(3)).ok, true)
  const changed = finished(3); changed.payload.winnerPlayerId = 'player_2'
  assert.equal(view.acceptResult(changed).reason, 'RESULT_CHANGED')
  assert.equal(view.pushSnapshot(snapshot(6), 200).recover, false)
})

test('pending final result waits for its matching world instead of deriving a new final state', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(), 0)
  view.acceptResult(finished(3))
  assert.equal(view.sample(100).status, 'playing')
  const end = snapshot(3); end.payload.tanks[1].hp = 0; end.payload.tanks[1].alive = false
  assert.equal(view.pushSnapshot(end, 100).ok, true)
  assert.equal(view.sample(100).status, 'finished')
})

test('finished complete recovery restores the original server result without local settlement', () => {
  const view = createNetworkPresentation({ roomId, matchId, playerId })
  const message = recovered(snapshot(5400))
  message.payload.result = { reason: 'timeout', winnerPlayerId: null,
    tiedPlayerIds: [playerId, 'player_2'], scores: [{ playerId, hp: 3 }, { playerId: 'player_2', hp: 3 }] }
  assert.equal(view.pushSnapshot(message, 0).ok, true)
  assert.deepEqual(view.sample(0).result, message.payload.result)
  assert.equal(view.sample(100).status, 'finished')
})

test('snapshot and effect registries stay bounded across long play and a hidden-tab gap', () => {
  const view = presentation({ interpolationDelayMs: 0 })
  for (let tick = 0; tick < 200; tick++) {
    const frame = snapshot(tick, 1000000 + tick)
    frame.payload.bullets = Array.from({ length: 64 }, (_, index) => ({ bulletId: tick * 64 + index + 1,
      ownerPlayerId: playerId, x: 100000 + index * 4000, y: 50000, direction: 'right' }))
    assert.equal(view.pushSnapshot(frame, tick).ok, true)
    assert(view.stats().bufferedFrames <= 32)
    assert(view.stats().effects <= 64)
  }
  assert.equal(view.sample(100000).effects.length, 0)
  assert.equal(view.stats().bufferedFrames, 1)
  assert.equal(view.stats().effects, 0)
})

test('server clock jumps reanchor using monotonic arrival without replaying seconds of stale motion', () => {
  const view = presentation()
  view.pushSnapshot(snapshot(0, 1000000), 1000)
  const forward = snapshot(3, 2000000); forward.payload.tanks[0].x += 9000
  assert.equal(view.pushSnapshot(forward, 1100).ok, true)
  assert.equal(view.stats().bufferedFrames, 1)
  assert.equal(view.sample(1100).tanks[0].x, 75000)
  const backwards = snapshot(6, 500000); backwards.payload.tanks[0].x += 18000
  assert.equal(view.pushSnapshot(backwards, 1200).ok, true)
  assert.equal(view.sample(1200).tanks[0].x, 84000)
})

test('latency jitter interpolates using server time rather than irregular arrival intervals', () => {
  const view = presentation()
  const a = snapshot(0, 1000000), b = snapshot(3, 1000100), c = snapshot(6, 1000200)
  b.payload.tanks[0].x += 9000; c.payload.tanks[0].x += 18000
  view.pushSnapshot(a, 1000); view.pushSnapshot(b, 1120); view.pushSnapshot(c, 1205)
  assert.equal(view.sample(1250).tanks[0].x, 79500)
})

test('clear releases all per-match state and old callbacks cannot initialize a different match', () => {
  const view = presentation(); view.pushSnapshot(snapshot(), 0)
  view.clear()
  assert.deepEqual(view.stats(), { bufferedFrames: 0, effects: 0, latestTick: null, hasMap: false })
  assert.equal(view.sample(0), null)
  assert.equal(view.pushSnapshot({ ...snapshot(), matchId: 'other' }, 0).reason, 'MATCH_MISMATCH')
  assert.throws(() => createNetworkPresentation({ roomId, matchId, playerId, interpolationDelayMs: 500 }), RangeError)
  assert.throws(() => createNetworkPresentation({ roomId: '../room', matchId, playerId }), TypeError)
  assert.equal(view.initialize(metadata(), NaN).ok, false)
})
