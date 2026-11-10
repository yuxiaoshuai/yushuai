import rulesData from '../../../../docs/online/contracts/tank-rules.v1.json' with { type: 'json' }
import mapData from '../../../../docs/online/contracts/tank-map.v1.json' with { type: 'json' }
import localConfig from '../../../../docs/online/contracts/tank-local-config.v1.json' with { type: 'json' }
import { validateTankRules } from './rule-contract.js'

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value) }
  return value
}
function exactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    throw new TypeError('Unexpected map fields')
  }
}

/** Validate the fixed map format without trusting external wall positions or spawn rectangles. */
export function validateMap(map) {
  exactKeys(map, ['schemaVersion', 'mapId', 'rulesVersion', 'columns', 'rows', 'tileUnits', 'legend', 'grid', 'spawns'])
  if (map.schemaVersion !== 1 || map.mapId !== 'arena-v1' || map.rulesVersion !== 'tank-v1' || map.columns !== 30 || map.rows !== 20 || map.tileUnits !== 32000) {
    throw new TypeError('Unsupported map version or dimensions')
  }
  exactKeys(map.legend, ['.', 'S', 'B'])
  if (map.legend['.'] !== 'empty' || map.legend.S !== 'steel' || map.legend.B !== 'brick') throw new TypeError('Invalid map legend')
  if (!Array.isArray(map.grid) || map.grid.length !== 20 || map.grid.some(row => typeof row !== 'string' || row.length !== 30 || /[^.SB]/.test(row))) throw new TypeError('Invalid map grid')
  if (map.grid.join('').split('B').length - 1 > 256) throw new RangeError('Too many destructible bricks')
  if (!Array.isArray(map.spawns) || map.spawns.length !== 4) throw new TypeError('Expected four spawn points')
  const seats = new Set(), spawnCells = new Set()
  for (const spawn of map.spawns) {
    exactKeys(spawn, ['seat', 'column', 'row', 'direction'])
    if (!Number.isInteger(spawn.seat) || spawn.seat < 0 || spawn.seat > 3 || seats.has(spawn.seat) ||
        !Number.isInteger(spawn.column) || spawn.column < 0 || spawn.column >= 30 || !Number.isInteger(spawn.row) || spawn.row < 0 || spawn.row >= 20 ||
        !['up', 'right', 'down', 'left'].includes(spawn.direction) || map.grid[spawn.row][spawn.column] !== '.') throw new TypeError('Invalid spawn')
    const cell = spawn.row * 30 + spawn.column
    if (spawnCells.has(cell)) throw new TypeError('Overlapping spawn points')
    seats.add(spawn.seat); spawnCells.add(cell)
  }
  // Every floor tile and all four spawns must be connected before destroying any brick.
  const visited = new Set([spawnCells.values().next().value]), queue = [...visited]
  for (let index = 0; index < queue.length; index++) {
    const cell = queue[index], row = Math.floor(cell / 30), column = cell % 30
    for (const [dr, dc] of [[-1, 0], [0, 1], [1, 0], [0, -1]]) {
      const nr = row + dr, nc = column + dc, next = nr * 30 + nc
      if (nr >= 0 && nr < 20 && nc >= 0 && nc < 30 && map.grid[nr][nc] === '.' && !visited.has(next)) { visited.add(next); queue.push(next) }
    }
  }
  if (visited.size !== map.grid.join('').split('.').length - 1) throw new TypeError('Disconnected floor space')
  return true
}

validateTankRules(rulesData)
validateMap(mapData)
export const TANK_RULES = freeze(rulesData)
export const TANK_MAP = freeze(mapData)
export const TANK_LOCAL_CONFIG = freeze(localConfig)

/** tileId orders geometry; brickId alone is the future destroyedBricks protocol identifier (0..255). */
export function createMapWalls() {
  const walls = []
  let brickId = 0
  TANK_MAP.grid.forEach((row, y) => [...row].forEach((cell, x) => {
    if (cell === '.') return
    const tileId = y * TANK_MAP.columns + x
    walls.push({ id: tileId, tileId, brickId: cell === 'B' ? brickId++ : null, type: TANK_MAP.legend[cell],
      x: x * TANK_MAP.tileUnits, y: y * TANK_MAP.tileUnits, width: TANK_MAP.tileUnits, height: TANK_MAP.tileUnits })
  }))
  return walls
}
