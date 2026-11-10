const MAX_INTEGER = 2147483647
const DIRECTIONS = { none: [0, 0], up: [0, -1], right: [1, 0], down: [0, 1], left: [-1, 0] }

function integer(value, min, max = MAX_INTEGER) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`Expected integer in [${min}, ${max}]`)
  }
  return value
}

/** Validates the rule data used by both runtimes; this is not a game engine. */
export function validateTankRules(rules) {
  if (!rules || rules.schemaVersion !== 1 || rules.rulesVersion !== 'tank-v1' || rules.mapId !== 'arena-v1' || rules.gameId !== 'tank-battle') {
    throw new TypeError('Unsupported tank rule version')
  }
  integer(rules.simulationHz, 1, 120)
  integer(rules.durationTicks, 1)
  integer(rules.coordinates?.unitsPerPixel, 1)
  for (const name of ['widthUnits', 'heightUnits', 'tileUnits']) integer(rules.world?.[name], 1)
  for (const name of ['widthUnits', 'heightUnits', 'maxHp', 'moveUnitsPerTick']) integer(rules.tank?.[name], 1)
  for (const name of ['sizeUnits', 'moveUnitsPerTick', 'damage', 'fireCooldownTicks']) integer(rules.projectile?.[name], 1)
  if (rules.simulationHz !== 30 || rules.durationTicks !== 180 * rules.simulationHz || rules.tank.maxHp !== 3 ||
      rules.walls?.brickHitPoints !== 1 || rules.walls?.steelDestructible !== false ||
      rules.players?.localHumans !== 1 || rules.players?.localMinBots !== 1 || rules.players?.localMaxBots !== 3 ||
      rules.players?.networkMinHumans !== 2 || rules.players?.networkMaxHumans !== 4 || rules.players?.networkBots !== 0 ||
      rules.limits?.maxProjectiles !== 64 || rules.limits?.maxDestructibleBricks !== 256) {
    throw new TypeError('Rules conflict with the v1 game contract')
  }
  return rules
}

/** Integer units and whole simulation ticks avoid JS/Java floating-point rounding differences. */
export function movementDelta(rules, direction, ticks = 1) {
  validateTankRules(rules)
  integer(ticks, 0)
  const vector = Object.prototype.hasOwnProperty.call(DIRECTIONS, direction) && DIRECTIONS[direction]
  if (!vector) throw new TypeError('Unsupported movement direction')
  const distance = integer(rules.tank.moveUnitsPerTick * ticks, 0)
  return { x: vector[0] * distance || 0, y: vector[1] * distance || 0 }
}

/** lastFireTick is null before the first shot; cooldown is inclusive at its ending tick. */
export function canFire(rules, currentTick, lastFireTick = null) {
  validateTankRules(rules)
  integer(currentTick, 0)
  if (lastFireTick === null) return true
  integer(lastFireTick, 0, currentTick)
  return currentTick - lastFireTick >= rules.projectile.fireCooldownTicks
}

export function resolveWallHit(wall) {
  if (!['empty', 'brick', 'steel'].includes(wall)) throw new TypeError('Unsupported wall type')
  return { blocked: wall !== 'empty', destroyed: wall === 'brick' }
}

export function applyDamage(rules, hp, damage = rules.projectile.damage) {
  validateTankRules(rules)
  integer(hp, 0, rules.tank.maxHp)
  integer(damage, 0)
  return Math.max(0, hp - damage)
}

/** Evaluate after all hits in a tick so simultaneous elimination can finish as a draw. */
export function settleMatch(rules, players, elapsedTicks) {
  validateTankRules(rules)
  integer(elapsedTicks, 0)
  if (!Array.isArray(players) || players.length < 2 || players.length > 4) throw new TypeError('Expected 2 to 4 players')
  const ids = new Set()
  for (const player of players) {
    if (typeof player?.playerId !== 'string' || player.playerId.length < 1 || player.playerId.length > 64 ||
        /[^A-Za-z0-9_-]/.test(player.playerId) || ids.has(player.playerId)) {
      throw new TypeError('Invalid or duplicate playerId')
    }
    ids.add(player.playerId)
    integer(player.hp, 0, rules.tank.maxHp)
  }
  const alive = players.filter(player => player.hp > 0)
  const finished = (reason, winners = []) => ({
    status: 'finished', reason, outcome: winners.length === 1 ? 'winner' : 'draw', winnerPlayerIds: winners,
  })
  if (alive.length === 0) return finished('no_survivors')
  if (alive.length === 1) return finished('last_alive', [alive[0].playerId])
  if (elapsedTicks >= rules.durationTicks) {
    const maxHp = Math.max(...alive.map(player => player.hp))
    const leaders = alive.filter(player => player.hp === maxHp)
    return finished('timeout', leaders.length === 1 ? [leaders[0].playerId] : [])
  }
  return { status: 'running', reason: null, outcome: null, winnerPlayerIds: [] }
}
