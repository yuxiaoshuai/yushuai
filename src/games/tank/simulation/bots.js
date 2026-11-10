import { TANK_MAP, TANK_RULES, TANK_LOCAL_CONFIG } from './rules.js'
import { firstCollision, canMove, muzzle } from './collisions.js'

const DIRECTIONS = ['up', 'right', 'down', 'left']
const OFFSETS = [[0, -1], [1, 0], [0, 1], [-1, 0]]
const rect = item => ({ x: item.x, y: item.y, width: item.width, height: item.height })
const tile = TANK_MAP.tileUnits
const center = tank => ({ x: tank.x + tank.width / 2, y: tank.y + tank.height / 2 })

/** Unsigned LCG state is part of the deterministic local replay; never use Math.random in a tick. */
function nextRandom(world) {
  world.randomState = (Math.imul(world.randomState, 1664525) + 1013904223) >>> 0
  return world.randomState
}

function shotDirection(world, tank, enemies) {
  const origin = center(tank), tolerance = (TANK_RULES.tank.widthUnits + TANK_RULES.projectile.sizeUnits) / 2
  for (const enemy of enemies) {
    const destination = center(enemy), dx = destination.x - origin.x, dy = destination.y - origin.y
    let direction
    if (Math.abs(dy) < tolerance && Math.abs(dx) > Math.abs(dy)) direction = dx > 0 ? 'right' : 'left'
    else if (Math.abs(dx) < tolerance && Math.abs(dy) > Math.abs(dx)) direction = dy > 0 ? 'down' : 'up'
    else continue
    const vector = OFFSETS[DIRECTIONS.indexOf(direction)]
    const distance = Math.abs(vector[0] ? dx : dy)
    const candidates = world.walls.map(wall => ({ kind: 'wall', key: wall.tileId, rect: rect(wall) }))
      .concat(enemies.map(target => ({ kind: 'tank', key: target.seat, rect: rect(target) })))
    const hit = firstCollision(muzzle(tank, TANK_RULES.projectile.sizeUnits, direction), vector[0] * distance, vector[1] * distance, candidates)
    if (hit && (hit.kind === 'tank' || world.walls.find(wall => wall.tileId === hit.key)?.type === 'brick')) return direction
  }
  return null
}

function cellOf(tank) {
  const position = center(tank)
  return Math.floor(position.y / tile) * TANK_MAP.columns + Math.floor(position.x / tile)
}

function nearCellCenter(tank) {
  const position = center(tank), cell = cellOf(tank)
  return Math.abs(position.x - (cell % 30 + 0.5) * tile) <= 1500 && Math.abs(position.y - (Math.floor(cell / 30) + 0.5) * tile) <= 1500
}

function plan(world, tank, enemies, brain) {
  // Only steel blocks route search. A brick on the route is cleared using ordinary shots/cooldown.
  const blocked = new Set(world.walls.filter(wall => wall.type === 'steel').map(wall => wall.tileId))
  const goals = new Map(enemies.map(enemy => [cellOf(enemy), enemy.playerId]))
  const start = cellOf(tank), queue = [start], parents = new Int32Array(600).fill(-1)
  parents[start] = start
  // Low LCG bits alternate predictably; upper bits avoid two bots perpetually circling the same cover.
  const rotation = (nextRandom(world) >>> 16) % 4
  let goal = -1
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index]
    if (goals.has(current)) { goal = current; break }
    const x = current % 30, y = Math.floor(current / 30)
    for (let n = 0; n < 4; n++) {
      const [dx, dy] = OFFSETS[(n + rotation) % 4], nx = x + dx, ny = y + dy, next = ny * 30 + nx
      if (nx >= 0 && nx < 30 && ny >= 0 && ny < 20 && parents[next] === -1 && !blocked.has(next)) { parents[next] = current; queue.push(next) }
    }
  }
  brain.path = []
  if (goal >= 0) {
    brain.targetId = goals.get(goal)
    for (let cell = goal; cell !== start; cell = parents[cell]) brain.path.unshift(cell)
    if (goal === start) {
      // Two non-overlapping tanks can share a tile diagonally. An empty BFS path does not mean they can aim.
      // Align the smaller offset, preserving separation on the other axis; aiming toward the other tank's
      // exact moving position can make both bots oscillate. Clamp the waypoint to the tile's safe interior.
      const target = center(enemies.find(enemy => enemy.playerId === brain.targetId)), position = center(tank)
      const axis = Math.abs(target.x - position.x) <= Math.abs(target.y - position.y) ? 'x' : 'y'
      const base = axis === 'x' ? (start % 30) * tile : Math.floor(start / 30) * tile
      const half = (axis === 'x' ? tank.width : tank.height) / 2
      brain.decision = { mode: 'align', axis, coordinate: Math.max(base + half, Math.min(base + tile - half, target[axis])) }
    }
  }
  brain.nextThinkTick = world.tick + TANK_LOCAL_CONFIG.botThinkIntervalTicks
}

function dodge(world, tank, enemies, brain) {
  if (world.tick < (brain.evadeUntilTick || 0)) return brain.evadeDirection
  for (const bullet of world.bullets) {
    if (bullet.ownerPlayerId === tank.playerId) continue
    const vector = OFFSETS[DIRECTIONS.indexOf(bullet.direction)]
    const distance = TANK_RULES.projectile.moveUnitsPerTick * TANK_LOCAL_CONFIG.botDangerLookaheadTicks
    const hit = firstCollision(rect(bullet), vector[0] * distance, vector[1] * distance,
      world.walls.map(wall => ({ kind: 'wall', key: wall.tileId, rect: rect(wall) })).concat([{ kind: 'tank', key: tank.seat, rect: rect(tank) }]))
    if (hit?.kind !== 'tank') continue
    const choices = vector[0] ? ['up', 'down'] : ['left', 'right']
    if ((nextRandom(world) >>> 16) % 2) choices.reverse()
    for (const direction of choices) {
      const [dx, dy] = OFFSETS[DIRECTIONS.indexOf(direction)]
      if (!canMove(rect(tank), dx * TANK_RULES.tank.moveUnitsPerTick, dy * TANK_RULES.tank.moveUnitsPerTick,
        world.walls.map(rect).concat(enemies.map(rect)), { x: 0, y: 0, width: world.width, height: world.height })) continue
      brain.evadeDirection = direction; brain.evadeUntilTick = world.tick + TANK_LOCAL_CONFIG.botDodgeHoldTicks
      brain.path = []
      return direction
    }
  }
  return null
}

/** Bots submit the same direction/fire intent as a human; they cannot move, hit, or damage directly. */
export function botIntent(world, tank) {
  const brain = world.botBrains[tank.playerId]
  if (world.tick >= (brain.nextDecisionTick || 0)) {
    const enemies = world.tanks.filter(other => other.hp > 0 && other.playerId !== tank.playerId)
      .sort((a, b) => Math.abs(a.x - tank.x) + Math.abs(a.y - tank.y) - Math.abs(b.x - tank.x) - Math.abs(b.y - tank.y) || a.seat - b.seat)
    brain.nextDecisionTick = world.tick + TANK_LOCAL_CONFIG.botThinkIntervalTicks
    // Perception, aiming and avoidance run at most 5Hz. Between decisions only a cached intent follows waypoints.
    const evade = enemies.length ? dodge(world, tank, enemies, brain) : null
    const aim = evade || !enemies.length ? null : shotDirection(world, tank, enemies)
    brain.decision = evade ? { mode: 'evade', direction: evade } : aim ? { mode: 'aim', direction: aim } : { mode: 'path' }
    if (!evade && !aim && enemies.length && world.tick >= brain.nextThinkTick && (nearCellCenter(tank) || !brain.path.length)) plan(world, tank, enemies, brain)
    brain.pathFire = world.walls.some(wall => wall.tileId === brain.path[0] && wall.type === 'brick')
  }
  if (brain.decision?.mode === 'evade') return { direction: brain.decision.direction, fire: false }
  if (brain.decision?.mode === 'aim') return { direction: tank.direction === brain.decision.direction ? 'none' : brain.decision.direction, fire: true }
  const position = center(tank)
  if (brain.decision?.mode === 'align') {
    const distance = brain.decision.coordinate - position[brain.decision.axis]
    if (Math.abs(distance) <= 1500) return { direction: 'none', fire: false }
    return { direction: brain.decision.axis === 'x' ? (distance > 0 ? 'right' : 'left') : (distance > 0 ? 'down' : 'up'), fire: false }
  }
  while (brain.path.length) {
    const cell = brain.path[0], x = (cell % 30 + 0.5) * tile, y = (Math.floor(cell / 30) + 0.5) * tile
    const dx = x - position.x, dy = y - position.y
    if (Math.abs(dx) <= 1500 && Math.abs(dy) <= 1500) { brain.path.shift(); continue }
    const direction = Math.abs(dx) > 1500 ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up')
    return { direction, fire: Boolean(brain.pathFire) }
  }
  return { direction: 'none', fire: false }
}
