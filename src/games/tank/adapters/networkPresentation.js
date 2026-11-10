import { validateMessage } from '../../../online/protocol.js'
import { TANK_RULES, TANK_LOCAL_CONFIG, validateMap } from '../simulation/rules.js'

const MAX_FRAMES = 32
const MAX_FRAME_AGE_MS = 2000
const CLOCK_JUMP_MS = 2000
const copy = value => value === null ? null : JSON.parse(JSON.stringify(value))
const success = () => ({ ok: true, recover: false })
const failure = (reason, recover = true) => ({ ok: false, reason, recover })
const validTime = value => Number.isFinite(value) && value >= 0

function mapSignature(map) {
  return JSON.stringify([map.mapId, map.rulesVersion, map.grid,
    [...map.spawns].sort((a, b) => a.seat - b.seat).map(({ seat, column, row, direction }) => [seat, column, row, direction])])
}

function mapWalls(map) {
  let brickId = 0
  const walls = []
  map.grid.forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell === '.') return
    const tileId = y * map.columns + x
    walls.push({ id: tileId, tileId, brickId: cell === 'B' ? brickId++ : null,
      type: map.legend[cell], x: x * map.tileUnits, y: y * map.tileUnits,
      width: map.tileUnits, height: map.tileUnits })
  }))
  return walls
}

/**
 * Detached presentation only: no DOM, local simulation, input, or connection ownership.
 * Arrival/sample times are monotonic milliseconds (performance.now), serverTime is Unix ms.
 * The server's complete terrain set permits skipped ticks without replaying terrain deltas.
 */
export function createNetworkPresentation({ roomId, matchId, playerId, interpolationDelayMs = 100 }) {
  if (![roomId, matchId, playerId].every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id))) throw new TypeError('Invalid game identity')
  if (!Number.isFinite(interpolationDelayMs) || interpolationDelayMs < 0 || interpolationDelayMs > 250) throw new RangeError('Invalid interpolation delay')
  let map = null, signature = null, walls = [], bricks = new Map()
  let frames = [], latest = null, roster = null, offsetMs = null
  let result = null, resultTick = null, effects = [], nextEffectId = 1
  let lastArrivalMs = -Infinity, lastSampleMs = -Infinity

  function matches(message) { return message?.roomId === roomId && message?.matchId === matchId }
  function prune(time) {
    // Keep the last known frame as a read-only picture even after a prolonged outage.
    while (frames.length > 1 && (frames.length > MAX_FRAMES || time - frames[0].arrivalMs > MAX_FRAME_AGE_MS)) frames.shift()
    effects = effects.filter(item => time < item.expiresAtMs)
  }
  function initialize(metadata, arrivalTimeMs = 0) {
    if (!validTime(arrivalTimeMs)) return failure('INVALID_TIME', false)
    if (metadata?.rulesVersion !== TANK_RULES.rulesVersion) return failure('RULES_MISMATCH')
    if (metadata?.mapId !== metadata?.staticMap?.mapId) return failure('MAP_MISMATCH')
    try { validateMap(metadata.staticMap) } catch { return failure('MAP_MISMATCH') }
    if (metadata.staticMap.rulesVersion !== metadata.rulesVersion) return failure('RULES_MISMATCH')
    const nextSignature = mapSignature(metadata.staticMap)
    if (signature && signature !== nextSignature) return failure('MAP_CHANGED')
    if (!map) {
      // All wall coordinates are derived from the authenticated server's map, never a new seed.
      map = copy(metadata.staticMap)
      signature = nextSignature
      walls = mapWalls(map)
      bricks = new Map(walls.filter(wall => wall.brickId !== null).map(wall => [wall.brickId, wall]))
    }
    return success()
  }
  function addEffect(type, x, y, tick, time) {
    if (effects.length >= TANK_LOCAL_CONFIG.maxEffects) effects.shift()
    effects.push({ id: nextEffectId++, type, x, y, bornTick: tick,
      expiresTick: tick + TANK_LOCAL_CONFIG.effectLifetimeTicks,
      expiresAtMs: time + TANK_LOCAL_CONFIG.effectLifetimeTicks * 1000 / TANK_RULES.simulationHz })
  }
  function recordEffects(previous, current, tick, time) {
    if (!previous) return
    const beforeTanks = new Map(previous.tanks.map(tank => [tank.playerId, tank]))
    for (const tank of current.tanks) {
      const before = beforeTanks.get(tank.playerId)
      if (before && tank.hp < before.hp) addEffect(tank.alive ? 'impact' : 'eliminated',
        tank.x + TANK_RULES.tank.widthUnits / 2, tank.y + TANK_RULES.tank.heightUnits / 2, tick, time)
    }
    const oldBricks = new Set(previous.destroyedBricks)
    for (const id of current.destroyedBricks) if (!oldBricks.has(id)) {
      const wall = bricks.get(id)
      addEffect('destroyed', wall.x + wall.width / 2, wall.y + wall.height / 2, tick, time)
    }
    const oldBullets = new Set(previous.bullets.map(bullet => bullet.bulletId))
    for (const bullet of current.bullets) if (!oldBullets.has(bullet.bulletId)) addEffect('shot',
      bullet.x + TANK_RULES.projectile.sizeUnits / 2, bullet.y + TANK_RULES.projectile.sizeUnits / 2, tick, time)
  }
  function pushSnapshot(message, arrivalTimeMs) {
    if (!matches(message)) return failure('MATCH_MISMATCH', false)
    if (!validTime(arrivalTimeMs)) return failure('INVALID_TIME', false)
    const recovered = message.type === 'game.recovered'
    if (!recovered && message.type !== 'game.snapshot') return failure('INVALID_SNAPSHOT')
    const snapshot = recovered ? message.payload?.snapshot : message.payload
    if (snapshot?.rulesVersion !== TANK_RULES.rulesVersion) return failure('RULES_MISMATCH')
    try { validateMessage(message, 's2c') } catch { return failure('INVALID_SNAPSHOT') }
    if (latest && (message.serverTick < latest.serverTick || (!recovered && message.serverTick === latest.serverTick))) return failure('STALE_SNAPSHOT', false)
    if (recovered) {
      const initialized = initialize({ ...message.payload, rulesVersion: snapshot.rulesVersion }, arrivalTimeMs)
      if (!initialized.ok) return initialized
    }
    if (!map) return failure('MAP_MISSING')
    const tick = message.serverTick
    if (tick > TANK_RULES.durationTicks || snapshot.remainingTicks !== TANK_RULES.durationTicks - tick) return failure('INVALID_SNAPSHOT')
    if (resultTick !== null && tick > resultTick) return failure('FINISHED_SNAPSHOT', false)
    const currentRoster = snapshot.tanks.map(tank => `${tank.playerId}:${tank.seat}`).sort().join('|')
    if (!snapshot.tanks.some(tank => tank.playerId === playerId) || (roster && roster !== currentRoster)) return failure('ROSTER_MISMATCH')
    const players = new Set(snapshot.tanks.map(tank => tank.playerId))
    if (snapshot.tanks.some(tank => tank.alive !== (tank.hp > 0) ||
        tank.x + TANK_RULES.tank.widthUnits > TANK_RULES.world.widthUnits || tank.y + TANK_RULES.tank.heightUnits > TANK_RULES.world.heightUnits) ||
        snapshot.bullets.some(bullet => !players.has(bullet.ownerPlayerId) ||
          bullet.x + TANK_RULES.projectile.sizeUnits > TANK_RULES.world.widthUnits || bullet.y + TANK_RULES.projectile.sizeUnits > TANK_RULES.world.heightUnits)) return failure('INVALID_SNAPSHOT')
    const destroyed = new Set(snapshot.destroyedBricks)
    if (snapshot.destroyedBricks.some(id => !bricks.has(id)) ||
        (latest && latest.payload.destroyedBricks.some(id => !destroyed.has(id)))) return failure('TERRAIN_MISMATCH')
    if (latest && snapshot.tanks.some(tank => {
      const before = latest.payload.tanks.find(item => item.playerId === tank.playerId)
      return tank.hp > before.hp || tank.controlEpoch < before.controlEpoch ||
        (tank.controlEpoch === before.controlEpoch && tank.lastInputSeq < before.lastInputSeq)
    })) return failure('STATE_REGRESSION')

    const arrivalMs = Math.max(lastArrivalMs, arrivalTimeMs)
    const previous = latest
    // Wall-clock changes must not create seconds of interpolation or freeze the board.
    // A complete recovery deliberately reanchors and drops every pre-disconnect frame.
    const clockJump = previous && (snapshot.serverTime < previous.payload.serverTime ||
      Math.abs((snapshot.serverTime - previous.payload.serverTime) - (arrivalMs - previous.arrivalMs)) > CLOCK_JUMP_MS)
    if (recovered || clockJump) { frames = []; effects = []; offsetMs = null }
    const observedOffset = arrivalMs - snapshot.serverTime
    // The least delayed sample maps server wall time to this tab's monotonic clock.
    offsetMs = offsetMs === null ? observedOffset : Math.min(offsetMs, observedOffset)
    latest = { serverTick: tick, payload: copy(snapshot), arrivalMs }
    roster = currentRoster
    lastArrivalMs = arrivalMs
    frames.push(latest)
    if (!recovered) recordEffects(previous?.payload, snapshot, tick, arrivalMs)
    prune(arrivalMs)
    if (recovered && message.payload.result) {
      result = copy(message.payload.result)
      resultTick = tick
    }
    return success()
  }
  function acceptResult(message) {
    if (!matches(message)) return failure('MATCH_MISMATCH', false)
    if (message.type !== 'game.finished') return failure('INVALID_RESULT')
    try { validateMessage(message, 's2c') } catch { return failure('INVALID_RESULT') }
    if (message.serverTick > TANK_RULES.durationTicks || (latest && message.serverTick < latest.serverTick)) return failure('STALE_RESULT', false)
    if (result && (message.serverTick !== resultTick || JSON.stringify(message.payload) !== JSON.stringify(result))) return failure('RESULT_CHANGED')
    result = copy(message.payload)
    resultTick = message.serverTick
    return success()
  }
  function sample(nowMs) {
    if (!validTime(nowMs) || !latest || !map) return null
    const time = Math.max(lastSampleMs, nowMs)
    lastSampleMs = time
    prune(time)
    const finished = result !== null && latest.serverTick >= resultTick
    const targetTime = time - offsetMs - interpolationDelayMs
    let before = frames[0], after = null
    if (finished) before = latest
    else for (const frame of frames) {
      if (frame.payload.serverTime <= targetTime) before = frame
      else { if (frame !== before) after = frame; break }
    }
    // There is intentionally no velocity extrapolation after the newest confirmed frame.
    const duration = after ? after.payload.serverTime - before.payload.serverTime : 0
    const alpha = duration > 0 ? Math.max(0, Math.min(1, (targetTime - before.payload.serverTime) / duration)) : 0
    const interpolate = (items, future, key, size, compatible) => items.map(item => {
      const next = future?.find(candidate => candidate[key] === item[key])
      const canBlend = next && compatible(item, next)
      return { ...item, ...size, x: canBlend ? item.x + (next.x - item.x) * alpha : item.x,
        y: canBlend ? item.y + (next.y - item.y) * alpha : item.y }
    })
    const current = before.payload
    const destroyed = new Set(current.destroyedBricks)
    const tick = before.serverTick + (after ? (after.serverTick - before.serverTick) * alpha : 0)
    return { rulesVersion: current.rulesVersion, mapId: map.mapId,
      width: TANK_RULES.world.widthUnits, height: TANK_RULES.world.heightUnits,
      tick, remainingTicks: current.remainingTicks, serverTime: current.serverTime,
      status: finished ? 'finished' : 'playing', result: finished ? copy(result) : null,
      tanks: interpolate(current.tanks, after?.payload.tanks, 'playerId', { width: TANK_RULES.tank.widthUnits, height: TANK_RULES.tank.heightUnits },
        (a, b) => a.alive && b.alive && a.seat === b.seat && a.controlEpoch === b.controlEpoch).map(tank => ({ ...tank, isSelf: tank.playerId === playerId })),
      bullets: interpolate(current.bullets, after?.payload.bullets, 'bulletId', { width: TANK_RULES.projectile.sizeUnits, height: TANK_RULES.projectile.sizeUnits },
        (a, b) => a.ownerPlayerId === b.ownerPlayerId && a.direction === b.direction).map(bullet => ({ ...bullet, id: bullet.bulletId })),
      walls: walls.filter(wall => wall.brickId === null || !destroyed.has(wall.brickId)).map(wall => ({ ...wall })),
      effects: effects.filter(item => item.bornTick <= tick && item.expiresTick > tick).map(({ expiresAtMs, ...item }) => ({ ...item })),
    }
  }
  return Object.freeze({ initialize, pushSnapshot, acceptResult, sample,
    getLatestSnapshot: () => latest ? { ...copy(latest.payload), serverTick: latest.serverTick } : null,
    stats: () => ({ bufferedFrames: frames.length, effects: effects.length, latestTick: latest?.serverTick ?? null, hasMap: Boolean(map) }),
    clear() {
      map = null; signature = null; walls = []; bricks.clear(); frames = []; latest = null; roster = null
      offsetMs = null; result = null; resultTick = null; effects = []; nextEffectId = 1
      lastArrivalMs = -Infinity; lastSampleMs = -Infinity
    },
  })
}
