import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseMessage, validateMessage, ProtocolError } from '../src/online/protocol.js'

const fixtures = JSON.parse(readFileSync(new URL('../docs/online/contracts/protocol-fixtures.v1.json', import.meta.url), 'utf8'))
assert.equal(fixtures.version, 1)
assert.ok(fixtures.cases.length > 0)
for (const fixture of fixtures.cases) {
  test(`shared protocol: ${fixture.name}`, () => {
    const action = () => parseMessage(JSON.stringify(fixture.message), fixture.direction)
    if (fixture.valid) {
      assert.deepEqual(action(), fixture.message)
      assert.equal(validateMessage(fixture.message, fixture.direction), fixture.message)
    } else {
      assert.throws(action, error => error instanceof ProtocolError && error.code === fixture.errorCode && error.path.startsWith('$'))
    }
  })
}

const command = JSON.stringify({ version: 1, type: 'online.sync', requestId: 'r_1', payload: {} })
test('invalid JSON and trailing tokens are rejected before shape validation', () => {
  for (const raw of [null, '', ' ', '{', '{} {}', '{"version":NaN}']) {
    assert.throws(() => parseMessage(raw, 'c2s'), { code: 'INVALID_JSON' })
  }
})
test('the frame limit is UTF-8 bytes, including whitespace', () => {
  const atLimit = command + ' '.repeat(32768 - Buffer.byteLength(command))
  assert.doesNotThrow(() => parseMessage(atLimit, 'c2s'))
  assert.throws(() => parseMessage(atLimit + ' ', 'c2s'), { code: 'MESSAGE_TOO_LARGE' })
  const multibyte = JSON.stringify({ value: '汉'.repeat(10924) })
  assert.ok(multibyte.length < 32768)
  assert.throws(() => parseMessage(multibyte, 'c2s'), { code: 'MESSAGE_TOO_LARGE' })
})
test('integer JSON spellings and last duplicate key follow native parser semantics', () => {
  assert.doesNotThrow(() => parseMessage(command.replace('"version":1', '"version":1.0'), 'c2s'))
  assert.doesNotThrow(() => parseMessage('{"version":99,' + command.slice(1), 'c2s'))
})

test('maximum legal presence batches fit the UTF-8 frame cap even with escaped names', () => {
  const players = Array.from({ length: 64 }, (_, index) => ({
    playerId: `p${index}`.padEnd(64, 'x'), displayName: '\u0000'.repeat(24),
    identityKind: 'guest', status: 'available',
  }))
  for (const message of [
    { version: 1, type: 'online.snapshot', requestId: null, payload: { revision: Number.MAX_SAFE_INTEGER, players } },
    { version: 1, type: 'online.delta', requestId: null, payload: {
      baseRevision: Number.MAX_SAFE_INTEGER - 1, revision: Number.MAX_SAFE_INTEGER,
      upserts: players, removedPlayerIds: players.map(player => player.playerId),
    } },
  ]) {
    const raw = JSON.stringify(message)
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 32768)
    assert.doesNotThrow(() => parseMessage(raw, 's2c'))
  }
})

test('maximum complete game snapshots and recovery maps fit the UTF-8 frame cap', () => {
  const staticMap = JSON.parse(readFileSync(new URL('../docs/online/contracts/tank-map.v1.json', import.meta.url), 'utf8'))
  const players = Array.from({ length: 4 }, (_, seat) => ({ playerId: `p${seat}`.padEnd(64, 'x'), seat }))
  const snapshot = {
    rulesVersion: 'tank-v1', remainingTicks: 5400, serverTime: Number.MAX_SAFE_INTEGER, terrainRevision: 256,
    tanks: players.map(player => ({
      ...player, x: 960000, y: 640000, direction: 'right', hp: 3, alive: true, connected: true,
      controlEpoch: Number.MAX_SAFE_INTEGER, lastInputSeq: 2147483647,
    })),
    bullets: Array.from({ length: 64 }, (_, index) => ({
      bulletId: 2147483647 - index, ownerPlayerId: players[index % 4].playerId,
      x: 960000, y: 640000, direction: 'right',
    })),
    destroyedBricks: Array.from({ length: 256 }, (_, index) => index),
  }
  const result = {
    reason: 'timeout', winnerPlayerId: null, tiedPlayerIds: players.map(player => player.playerId),
    scores: players.map(player => ({ playerId: player.playerId, hp: 3 })),
  }
  const envelope = { version: 1, requestId: null, roomId: 'r'.repeat(64), matchId: 'm'.repeat(64) }
  for (const message of [
    { ...envelope, type: 'game.loading', payload: {
      rulesVersion: 'tank-v1', mapId: 'arena-v1', seed: 4294967295,
      loadDeadlineAt: Number.MAX_SAFE_INTEGER, serverTime: Number.MAX_SAFE_INTEGER, players, staticMap,
    } },
    { ...envelope, type: 'game.snapshot', serverTick: Number.MAX_SAFE_INTEGER, payload: snapshot },
    { ...envelope, type: 'game.recovered', serverTick: Number.MAX_SAFE_INTEGER, payload: {
      controlEpoch: Number.MAX_SAFE_INTEGER, mapId: 'arena-v1', seed: 4294967295,
      staticMap, snapshot, result,
      selfControl: { connectionId: 'c'.repeat(64), controlEpoch: Number.MAX_SAFE_INTEGER, canControl: true },
    } },
  ]) {
    const raw = JSON.stringify(message)
    assert.ok(Buffer.byteLength(raw, 'utf8') <= 32768, `${message.type} must fit one complete text frame`)
    assert.deepEqual(parseMessage(raw, 's2c'), message)
  }
})

test('snapshot uniqueness uses mathematical integers for JSON 1 and 1.0', () => {
  const snapshot = structuredClone(fixtures.cases.find(item => item.name === 'valid:game.snapshot').message)
  snapshot.payload.terrainRevision = 2
  snapshot.payload.destroyedBricks = [1, 2]
  const raw = JSON.stringify(snapshot).replace('"destroyedBricks":[1,2]', '"destroyedBricks":[1,1.0]')
  assert.throws(() => parseMessage(raw, 's2c'), { code: 'INVALID_MESSAGE' })
})
