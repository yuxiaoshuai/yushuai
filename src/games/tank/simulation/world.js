import { TANK_RULES, TANK_MAP, TANK_LOCAL_CONFIG, createMapWalls } from './rules.js'
import { movementDelta, canFire, applyDamage, settleMatch } from './rule-contract.js'
import { canMove, firstCollision, muzzle } from './collisions.js'
import { botIntent } from './bots.js'

const VECTORS = { up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0], none: [0, 0] }
const rect = item => ({ x: item.x, y: item.y, width: item.width, height: item.height })
const copyResult = result => result ? { ...result, winnerPlayerIds: [...result.winnerPlayerIds] } : null

export function createWorld({ botCount, seed = 1 } = {}) {
  if (!Number.isInteger(botCount) || botCount < 1 || botCount > 3) throw new RangeError('Expected 1 to 3 bots')
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Expected an unsigned 32-bit seed')
  const tanks = TANK_MAP.spawns.slice(0, botCount + 1).map(spawn => ({
    playerId: spawn.seat === 0 ? TANK_LOCAL_CONFIG.humanPlayerId : `bot-${spawn.seat}`, seat: spawn.seat, isBot: spawn.seat !== 0,
    x: spawn.column * TANK_MAP.tileUnits + (TANK_MAP.tileUnits - TANK_RULES.tank.widthUnits) / 2,
    y: spawn.row * TANK_MAP.tileUnits + (TANK_MAP.tileUnits - TANK_RULES.tank.heightUnits) / 2,
    width: TANK_RULES.tank.widthUnits, height: TANK_RULES.tank.heightUnits, direction: spawn.direction,
    hp: TANK_RULES.tank.maxHp, alive: true, lastFireTick: null,
  }))
  return { rulesVersion: TANK_RULES.rulesVersion, mapId: TANK_MAP.mapId, seed, randomState: seed, botCount,
    width: TANK_RULES.world.widthUnits, height: TANK_RULES.world.heightUnits, tick: 0, status: 'playing', result: null,
    tanks, walls: createMapWalls(), bullets: [], effects: [], nextBulletId: 1, nextEffectId: 1,
    botBrains: Object.fromEntries(tanks.filter(tank => tank.isBot).map(tank => [tank.playerId, { path: [], targetId: null, nextThinkTick: 1 }])),
    counters: { shotsFired: 0, hits: 0, botShots: 0, botHits: 0, botMoves: 0 },
  }
}

function validateIntent(intent) {
  if (!intent || typeof intent !== 'object' || !Object.hasOwn(VECTORS, intent.direction) || typeof intent.fire !== 'boolean') throw new TypeError('Invalid tank intent')
  return intent
}

function effect(world, type, x, y) {
  // Drop only old visual effects at this cap. Combat state is never truncated to fit the renderer.
  if (world.effects.length >= TANK_LOCAL_CONFIG.maxEffects) world.effects.shift()
  world.effects.push({ id: world.nextEffectId++, type, x, y, bornTick: world.tick, expiresTick: world.tick + TANK_LOCAL_CONFIG.effectLifetimeTicks })
}

function moveTanks(world, intents) {
  const living = world.tanks.filter(tank => tank.hp > 0).sort((a, b) => a.seat - b.seat)
  const starts = new Map(living.map(tank => [tank.playerId, rect(tank)])), accepted = new Map()
  const wallRects = world.walls.map(rect), bounds = { x: 0, y: 0, width: world.width, height: world.height }
  for (const tank of living) {
    const intent = intents.get(tank.playerId)
    if (intent.direction === 'none') continue
    tank.direction = intent.direction
    const delta = movementDelta(TANK_RULES, intent.direction)
    const obstacles = wallRects.concat([...starts].filter(([id]) => id !== tank.playerId).map(([, value]) => value),
      [...accepted].filter(([id]) => id !== tank.playerId).map(([, value]) => value))
    // Starting positions remain obstacles even after another tank moved: two tanks cannot swap through each other.
    if (canMove(rect(tank), delta.x, delta.y, obstacles, bounds)) {
      tank.x += delta.x; tank.y += delta.y
      if (tank.isBot) world.counters.botMoves++
    }
    accepted.set(tank.playerId, rect(tank))
  }
}

function fire(world, intents) {
  for (const tank of [...world.tanks].sort((a, b) => a.seat - b.seat)) {
    if (tank.hp <= 0 || !intents.get(tank.playerId).fire || !canFire(TANK_RULES, world.tick, tank.lastFireTick)) continue
    if (world.bullets.length >= TANK_RULES.limits.maxProjectiles) continue
    const position = muzzle(tank, TANK_RULES.projectile.sizeUnits)
    world.bullets.push({ id: world.nextBulletId++, ownerPlayerId: tank.playerId, direction: tank.direction, ...position, bornTick: world.tick })
    tank.lastFireTick = world.tick
    world.counters.shotsFired++; if (tank.isBot) world.counters.botShots++
    effect(world, 'shot', position.x + position.width / 2, position.y + position.height / 2)
  }
}

function projectiles(world) {
  const damage = new Map(), remaining = []
  for (const bullet of [...world.bullets].sort((a, b) => a.id - b.id)) {
    if (world.tick - bullet.bornTick >= TANK_LOCAL_CONFIG.projectileTtlTicks) continue
    const vector = VECTORS[bullet.direction], dx = vector[0] * TANK_RULES.projectile.moveUnitsPerTick, dy = vector[1] * TANK_RULES.projectile.moveUnitsPerTick
    const candidates = world.walls.map(wall => ({ kind: 'wall', key: wall.tileId, rect: rect(wall) }))
      .concat(world.tanks.filter(tank => tank.hp > 0 && tank.playerId !== bullet.ownerPlayerId).map(tank => ({ kind: 'tank', key: tank.seat, rect: rect(tank) })))
    const hit = firstCollision(rect(bullet), dx, dy, candidates)
    if (hit) {
      const x = bullet.x + dx * hit.time.numerator / hit.time.denominator + bullet.width / 2
      const y = bullet.y + dy * hit.time.numerator / hit.time.denominator + bullet.height / 2
      if (hit.kind === 'wall') {
        const wall = world.walls.find(candidate => candidate.tileId === hit.key)
        if (wall.type === 'brick') { world.walls = world.walls.filter(candidate => candidate !== wall); effect(world, 'destroyed', x, y) }
        else effect(world, 'impact', x, y)
      } else {
        const tank = world.tanks.find(candidate => candidate.seat === hit.key)
        damage.set(tank.playerId, (damage.get(tank.playerId) || 0) + TANK_RULES.projectile.damage)
        world.counters.hits++
        if (world.tanks.find(candidate => candidate.playerId === bullet.ownerPlayerId)?.isBot) world.counters.botHits++
        effect(world, 'impact', x, y)
      }
      continue
    }
    bullet.x += dx; bullet.y += dy
    if (bullet.x >= 0 && bullet.y >= 0 && bullet.x + bullet.width <= world.width && bullet.y + bullet.height <= world.height) remaining.push(bullet)
  }
  world.bullets = remaining
  // Every projectile sees this tick's living roster. Damage is applied together, including simultaneous lethal hits.
  for (const tank of world.tanks) {
    if (!damage.has(tank.playerId)) continue
    tank.hp = applyDamage(TANK_RULES, tank.hp, damage.get(tank.playerId)); tank.alive = tank.hp > 0
    if (!tank.alive) effect(world, 'eliminated', tank.x + tank.width / 2, tank.y + tank.height / 2)
  }
}

/** Advance exactly one 1/30-second tick. The session owns pause/RAF; a finished world is immutable to further steps. */
export function stepWorld(world, humanIntent = { direction: 'none', fire: false }) {
  if (world.status === 'finished') return world
  validateIntent(humanIntent)
  world.tick++
  world.effects = world.effects.filter(item => item.expiresTick > world.tick)
  const intents = new Map()
  for (const tank of world.tanks) if (tank.hp > 0) intents.set(tank.playerId, tank.isBot ? botIntent(world, tank) : humanIntent)
  moveTanks(world, intents)
  fire(world, intents)
  projectiles(world)
  const result = settleMatch(TANK_RULES, world.tanks, world.tick)
  if (result.status === 'finished') { world.status = 'finished'; world.result = result }
  return world
}

export function getHud(world) {
  const human = world.tanks.find(tank => tank.playerId === TANK_LOCAL_CONFIG.humanPlayerId)
  const remainingTicks = Math.max(0, TANK_RULES.durationTicks - world.tick)
  return { tick: world.tick, remainingTicks, remainingSeconds: Math.ceil(remainingTicks / TANK_RULES.simulationHz),
    hp: human.hp, aliveCount: world.tanks.filter(tank => tank.hp > 0).length, botCount: world.botCount, humanPlayerId: human.playerId,
    status: world.status, result: copyResult(world.result) }
}

/** A detached presentation/replay snapshot; mutation by a renderer cannot feed back into the simulation. */
export function snapshotWorld(world) {
  return { rulesVersion: world.rulesVersion, mapId: world.mapId, width: world.width, height: world.height, tick: world.tick, status: world.status,
    result: copyResult(world.result), tanks: world.tanks.map(tank => ({ ...tank })), bullets: world.bullets.map(bullet => ({ ...bullet })),
    walls: world.walls.map(wall => ({ ...wall })), effects: world.effects.map(item => ({ ...item })) }
}
