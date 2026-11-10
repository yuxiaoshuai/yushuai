import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { overlaps, sweepAabb, firstCollision, canMove } from '../src/games/tank/simulation/collisions.js'
import { TANK_RULES, TANK_MAP, TANK_LOCAL_CONFIG, validateMap, createMapWalls } from '../src/games/tank/simulation/rules.js'
import { createWorld, stepWorld, getHud, snapshotWorld } from '../src/games/tank/simulation/world.js'
import { botIntent } from '../src/games/tank/simulation/bots.js'

const vectors = JSON.parse(await readFile(new URL('../docs/online/contracts/tank-simulation-vectors.v1.json', import.meta.url), 'utf8'))
const idle = { direction: 'none', fire: false }
const operations = {
  overlaps: input => overlaps(input.a, input.b),
  sweepAabb: input => sweepAabb(input.moving, input.dx, input.dy, input.target),
  firstCollision: input => firstCollision(input.moving, input.dx, input.dy, input.candidates),
  canMove: input => canMove(input.moving, input.dx, input.dy, input.obstacles, input.bounds),
  validateMap: input => validateMap(input.map),
}

for (const vector of vectors.primitives) test(`shared geometry/map: ${vector.id}`, () => {
  if (vector.error) assert.throws(() => operations[vector.op](vector.input))
  else assert.deepEqual(operations[vector.op](vector.input), vector.expected)
})

// Handwritten world scenes pin bot intent to idle. Live bot policy is exercised independently below.
// This alters test-owned plain data only; createWorld never accepts a supplied map, speed or damage value.
function scene(setup = {}) {
  const world = createWorld({ botCount: (setup.tanks?.length || 2) - 1, seed: 1 })
  world.tick = setup.tick || 0
  for (const tank of world.tanks) {
    Object.assign(tank, { x: tank.seat ? 600000 : 100000, y: tank.seat ? 400000 : 100000,
      direction: tank.seat ? 'left' : 'right', lastFireTick: world.tick }, setup.tanks?.find(value => value.seat === tank.seat))
    tank.alive = tank.hp > 0
  }
  for (const brain of Object.values(world.botBrains)) { brain.nextThinkTick = brain.nextDecisionTick = 5401; brain.path = []; brain.decision = { mode: 'path' } }
  let brickId = 0
  world.walls = (setup.walls || []).map(wall => ({ ...wall, id: wall.tileId, brickId: wall.type === 'brick' ? brickId++ : null, width: 32000, height: 32000 }))
  world.bullets = (setup.bullets || []).map(({ ownerSeat, ...bullet }) => ({ ...bullet, ownerPlayerId: world.tanks[ownerSeat].playerId, width: 4000, height: 4000 }))
  world.nextBulletId = Math.max(0, ...world.bullets.map(bullet => bullet.id)) + 1
  return world
}

function assertSubset(actual, expected, path = 'world') {
  if (expected === null || typeof expected !== 'object') { assert.deepEqual(actual, expected, path); return }
  if (Array.isArray(expected)) assert.equal(actual.length, expected.length, `${path}.length`)
  for (const [key, value] of Object.entries(expected)) assertSubset(actual[key], value, `${path}.${key}`)
}

for (const vector of vectors.worldReplays) test(`handwritten world replay: ${vector.id}`, () => {
  assert.equal(vector.botIntents, 'none')
  const world = scene(vector.setup)
  for (const action of vector.steps) for (let tick = 0; tick < action.ticks; tick++) stepWorld(world, action.humanIntent)
  assertSubset({ ...world, wallTileIds: world.walls.map(wall => wall.tileId), bulletCount: world.bullets.length }, vector.expected)
})

test('map, units, spawn space and identifiers follow the frozen rule version', () => {
  assert.equal(validateMap(TANK_MAP), true)
  assert.equal(TANK_MAP.columns * TANK_MAP.tileUnits, TANK_RULES.world.widthUnits)
  assert.equal(TANK_MAP.rows * TANK_MAP.tileUnits, TANK_RULES.world.heightUnits)
  assert.equal(TANK_RULES.simulationHz, 30); assert.equal(TANK_RULES.durationTicks, 5400)
  assert.equal(TANK_RULES.tank.moveUnitsPerTick, 3000); assert.equal(TANK_RULES.projectile.fireCooldownTicks, 12)
  assert.ok(Object.isFrozen(TANK_RULES.tank)); assert.ok(Object.isFrozen(TANK_MAP.grid))
  const world = createWorld({ botCount: 3 }), walls = createMapWalls(), toRect = ({ x, y, width, height }) => ({ x, y, width, height })
  for (const tank of world.tanks) {
    assert.ok(walls.every(wall => !overlaps(toRect(tank), toRect(wall))))
    assert.ok(world.tanks.every(other => other === tank || !overlaps(toRect(tank), toRect(other))))
  }
  const brickIds = walls.filter(wall => wall.type === 'brick').map(wall => wall.brickId)
  assert.deepEqual(brickIds, Array.from({ length: brickIds.length }, (_, index) => index))
  assert.ok(brickIds.length <= 256)
  assert.equal(new Set(walls.map(wall => wall.tileId)).size, walls.length)
})

test('invalid bot counts, seeds and input are rejected before a tick changes', () => {
  for (const botCount of [undefined, null, 0, 4, 1.5, '1', NaN]) assert.throws(() => createWorld({ botCount }))
  for (const seed of [-1, 0x100000000, null, '1', 1.5]) assert.throws(() => createWorld({ botCount: 1, seed }))
  const world = createWorld({ botCount: 1 })
  for (const intent of [null, { direction: 'diagonal', fire: true }, { direction: 'none', fire: 1 }]) assert.throws(() => stepWorld(world, intent))
  assert.equal(world.tick, 0)
})

test('movement uses starting occupancy and cannot swap two tanks through each other', () => {
  const world = scene({ tanks: [{ seat: 0, x: 100000, y: 100000 }, { seat: 1, x: 130000, y: 100000, direction: 'right' }] })
  world.botBrains['bot-1'].decision = { mode: 'aim', direction: 'left' }
  stepWorld(world, { direction: 'right', fire: false })
  assert.equal(world.tanks[0].x, 100000); assert.equal(world.tanks[1].x, 130000)
  assert.equal(world.tanks[0].direction, 'right'); assert.equal(world.tanks[1].direction, 'left')
})

test('projectile cap rejects a shot without spending its cooldown', () => {
  const world = scene({ tanks: [{ seat: 0, lastFireTick: null }, { seat: 1 }], bullets: Array.from({ length: 64 }, (_, index) =>
    ({ id: index + 1, ownerSeat: 0, x: 50000, y: 50000, direction: 'right', bornTick: 0 })) })
  stepWorld(world, { direction: 'none', fire: true })
  assert.equal(world.bullets.length, 64); assert.equal(world.tanks[0].lastFireTick, null); assert.equal(world.counters.shotsFired, 0)
  world.bullets.pop(); stepWorld(world, { direction: 'none', fire: true })
  assert.equal(world.bullets.length, 64); assert.equal(world.tanks[0].lastFireTick, 2); assert.equal(world.counters.shotsFired, 1)
})

test('projectiles have finite TTL and effects have bounded storage and expiry', () => {
  const expired = scene({ tick: 179, bullets: [{ id: 1, ownerSeat: 0, x: 50000, y: 50000, direction: 'right', bornTick: 0 }] })
  stepWorld(expired); assert.equal(expired.bullets.length, 0)
  const world = scene({ walls: [{ tileId: 9, type: 'steel', x: 140000, y: 100000 }],
    bullets: Array.from({ length: 64 }, (_, index) => ({ id: index + 1, ownerSeat: 0, x: 133000, y: 112000, direction: 'right', bornTick: 0 })) })
  stepWorld(world); assert.equal(world.effects.length, 64); assert.equal(world.bullets.length, 0)
  for (let tick = 0; tick < TANK_LOCAL_CONFIG.effectLifetimeTicks; tick++) stepWorld(world)
  assert.equal(world.effects.length, 0)
})

test('projectiles pass each other and only tank ownership exempts a tank hit', () => {
  const world = scene({ bullets: [{ id: 1, ownerSeat: 0, x: 150000, y: 200000, direction: 'right', bornTick: 0 },
    { id: 2, ownerSeat: 1, x: 160000, y: 200000, direction: 'left', bornTick: 0 }] })
  stepWorld(world)
  assert.equal(world.bullets.length, 2); assert.equal(world.bullets[0].x, 156000); assert.equal(world.bullets[1].x, 154000)
})

test('an eliminated human cannot act, respawn or cause a replacement bot', () => {
  const world = scene({ tanks: [{ seat: 0, hp: 0 }, { seat: 1 }, { seat: 2, x: 300000, y: 200000 }] })
  const before = { ...world.tanks[0] }
  for (let tick = 0; tick < 30; tick++) stepWorld(world, { direction: 'right', fire: true })
  assert.deepEqual(world.tanks[0], before); assert.equal(world.tanks.length, 3); assert.equal(world.botCount, 2)
  assert.equal(world.bullets.length, 0); assert.equal(world.status, 'playing')
})

test('terminal settlement is idempotent and snapshots cannot mutate simulation state', () => {
  const fixture = vectors.worldReplays.find(vector => vector.id === 'simultaneous-lethal-damage-draw')
  const world = scene(fixture.setup); stepWorld(world)
  const before = JSON.stringify(world), result = world.result
  for (let tick = 0; tick < 60; tick++) assert.equal(stepWorld(world, { direction: 'right', fire: true }), world)
  assert.equal(JSON.stringify(world), before); assert.equal(world.result, result)
  const snapshot = snapshotWorld(world); snapshot.tanks[0].hp = 999; snapshot.result.winnerPlayerIds.push('forged')
  assert.equal(world.tanks[0].hp, 0); assert.deepEqual(world.result.winnerPlayerIds, [])
})

test('bot perception and fire decisions are cached for six ticks', () => {
  const world = scene({ tanks: [{ seat: 0, x: 100000, y: 100000 }, { seat: 1, x: 200000, y: 100000 }] })
  const bot = world.tanks[1], brain = world.botBrains[bot.playerId]
  brain.nextDecisionTick = 0; world.tick = 1
  assert.deepEqual(botIntent(world, bot), { direction: 'none', fire: true })
  world.tanks[0].x = 600000; world.tanks[0].y = 400000
  for (world.tick = 2; world.tick < 7; world.tick++) assert.equal(botIntent(world, bot).fire, true)
  assert.equal(botIntent(world, bot).fire, false)
})

test('a bot can evade an approaching shot only through ordinary movement', () => {
  const world = scene({ tanks: [{ seat: 0, x: 100000, y: 100000 }, { seat: 1, x: 200000, y: 100000, hp: 2 }],
    bullets: [{ id: 1, ownerSeat: 0, x: 160000, y: 112000, direction: 'right', bornTick: 0 }] })
  const bot = world.tanks[1]; world.botBrains[bot.playerId].nextDecisionTick = 0
  stepWorld(world)
  assert.equal(Math.abs(bot.y - 100000), TANK_RULES.tank.moveUnitsPerTick)
  assert.equal(bot.x, 200000); assert.equal(bot.hp, 2); assert.ok(['up', 'down'].includes(bot.direction))
  assert.equal(world.counters.botShots, 0)
})

test('identical seed and input stream reproduce the same world', () => {
  const first = createWorld({ botCount: 3, seed: 42 }), second = createWorld({ botCount: 3, seed: 42 })
  for (let tick = 0; tick < 800; tick++) {
    const direction = ['right', 'down', 'left', 'up'][Math.floor(tick / 60) % 4]
    const intent = { direction, fire: tick % 2 === 0 }
    stepWorld(first, intent); stepWorld(second, intent)
  }
  assert.deepEqual(snapshotWorld(first), snapshotWorld(second)); assert.deepEqual(first.counters, second.counters)
})

for (const secondY of [81000, 72000]) test(`same-cell bots align instead of waiting forever: second y=${secondY}`, () => {
  const world = createWorld({ botCount: 2, seed: 1 })
  world.tanks[0].hp = 0; world.tanks[0].alive = false
  Object.assign(world.tanks[1], { x: 83000, y: 51000 })
  Object.assign(world.tanks[2], { x: 113000, y: secondY })
  const toRect = ({ x, y, width, height }) => ({ x, y, width, height })
  assert.equal(overlaps(toRect(world.tanks[1]), toRect(world.tanks[2])), false)
  for (const tank of world.tanks.slice(1)) assert.ok(world.walls.every(wall => !overlaps(toRect(tank), toRect(wall))))
  // The 21k vertical offset case must align vertically: closing its horizontal gap would hit the other tank.
  for (let tick = 0; tick < 600 && world.status === 'playing'; tick++) stepWorld(world)
  assert.ok(world.counters.botMoves > 0); assert.ok(world.counters.botShots > 0); assert.ok(world.counters.botHits > 0)
  assert.equal(world.status, 'finished'); assert.notEqual(world.result.reason, 'timeout')
})

for (const botCount of [1, 2, 3]) for (const seed of [1, 2, 7, 42]) test(`live bots pursue, shoot and finish: ${botCount} bots / seed ${seed}`, context => {
  const world = createWorld({ botCount, seed })
  while (world.status === 'playing' && world.tick < TANK_RULES.durationTicks) {
    stepWorld(world, idle)
    assert.ok(world.bullets.length <= 64); assert.ok(world.effects.length <= 64)
    assert.equal(world.tanks.length, botCount + 1)
  }
  assert.equal(world.status, 'finished'); assert.notEqual(world.result.reason, 'timeout')
  assert.ok(world.counters.botMoves > 20); assert.ok(world.counters.botShots > 0); assert.ok(world.counters.botHits >= 3)
  if (botCount !== 2 || [2, 42].includes(seed)) assert.equal(getHud(world).hp, 0)
  context.diagnostic(JSON.stringify({ botCount, seed, tick: world.tick, result: world.result, ...world.counters }))
})

test('pure simulation modules have no UI, browser socket or wall-clock dependency', async () => {
  for (const file of ['world.js', 'bots.js', 'collisions.js', 'rules.js', 'rule-contract.js']) {
    const source = await readFile(new URL(`../src/games/tank/simulation/${file}`, import.meta.url), 'utf8')
    assert.doesNotMatch(source, /(?:from\s+['"](?:vue|vue-router)|\b(?:window|document|WebSocket|Date\.now|Math\.random|setInterval|setTimeout)\s*[.(])/)
  }
})
