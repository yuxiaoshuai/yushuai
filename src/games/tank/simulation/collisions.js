// Geometry is deliberately smaller than int32: fraction cross-products stay exact in JS and Java long.
export const GEOMETRY_LIMIT = 2000000

export function geometryInteger(value, min = -GEOMETRY_LIMIT, max = GEOMETRY_LIMIT) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError('Invalid geometry integer')
  return value
}

export function validateRect(rect) {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect) || Object.keys(rect).length !== 4 ||
      !['x', 'y', 'width', 'height'].every(key => Object.hasOwn(rect, key))) throw new TypeError('Expected rectangle')
  geometryInteger(rect.x); geometryInteger(rect.y)
  geometryInteger(rect.width, 1); geometryInteger(rect.height, 1)
  geometryInteger(rect.x + rect.width); geometryInteger(rect.y + rect.height)
  return rect
}

/** Strict overlap: touching edges alone do not occupy the same space. */
export function overlaps(a, b) {
  validateRect(a); validateRect(b)
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

function fraction(numerator, denominator) {
  let a = numerator, b = denominator
  while (b) { const remainder = a % b; a = b; b = remainder }
  return numerator === 0 ? { numerator: 0, denominator: 1 } : { numerator: numerator / a, denominator: denominator / a }
}

/** First contact on an axis-aligned swept AABB, represented as a reduced rational in [0,1]. */
export function sweepAabb(moving, dx, dy, target) {
  validateRect(moving); validateRect(target); geometryInteger(dx); geometryInteger(dy)
  if (dx && dy) throw new RangeError('Only four-direction movement is supported')
  validateRect({ ...moving, x: moving.x + dx, y: moving.y + dy })
  if (overlaps(moving, target)) return { numerator: 0, denominator: 1 }
  if (!dx && !dy) return null
  const vertical = dy !== 0, delta = vertical ? dy : dx
  const near = vertical ? 'y' : 'x', cross = vertical ? 'x' : 'y'
  const length = vertical ? 'height' : 'width', crossLength = vertical ? 'width' : 'height'
  if (moving[cross] >= target[cross] + target[crossLength] || moving[cross] + moving[crossLength] <= target[cross]) return null
  const distance = delta > 0 ? target[near] - (moving[near] + moving[length]) : moving[near] - (target[near] + target[length])
  if (distance < 0 || distance > Math.abs(delta)) return null
  return fraction(distance, Math.abs(delta))
}

export function compareTimes(a, b) { return a.numerator * b.denominator - b.numerator * a.denominator }

/** Place a square projectile immediately outside the current tank barrel; sizes remain rule parameters. */
export function muzzle(tank, size, direction = tank.direction) {
  const position = { x: tank.x + (tank.width - size) / 2, y: tank.y + (tank.height - size) / 2, width: size, height: size }
  if (direction === 'up') position.y = tank.y - size
  if (direction === 'right') position.x = tank.x + tank.width
  if (direction === 'down') position.y = tank.y + tank.height
  if (direction === 'left') position.x = tank.x - size
  return position
}

/** Same distance: wall before tank, then tileId/seat. Candidate order never decides a hit. */
export function firstCollision(moving, dx, dy, candidates) {
  if (!Array.isArray(candidates)) throw new TypeError('Expected collision candidates')
  // Validate movement even if there are no candidates.
  validateRect(moving); geometryInteger(dx); geometryInteger(dy)
  if (dx && dy) throw new RangeError('Only four-direction movement is supported')
  validateRect({ ...moving, x: moving.x + dx, y: moving.y + dy })
  const keys = new Set()
  let closest = null
  for (const candidate of candidates) {
    if (!candidate || Object.keys(candidate).length !== 3 || !['kind', 'key', 'rect'].every(key => Object.hasOwn(candidate, key)) ||
        !['wall', 'tank'].includes(candidate.kind)) throw new TypeError('Invalid collision kind')
    geometryInteger(candidate.key, 0)
    const identity = `${candidate.kind}:${candidate.key}`
    if (keys.has(identity)) throw new TypeError('Duplicate collision candidate')
    keys.add(identity)
    const time = sweepAabb(moving, dx, dy, candidate.rect)
    if (!time) continue
    const order = closest ? compareTimes(time, closest.time) : -1
    if (!closest || order < 0 || (order === 0 && ((candidate.kind === 'wall' && closest.kind === 'tank') ||
        (candidate.kind === closest.kind && candidate.key < closest.key)))) closest = { kind: candidate.kind, key: candidate.key, time }
  }
  return closest
}

/** Tanks take the complete fixed step or stay put; arriving exactly against a wall is legal. */
export function canMove(moving, dx, dy, obstacles, bounds) {
  validateRect(moving); validateRect(bounds); geometryInteger(dx); geometryInteger(dy)
  if (dx && dy) throw new RangeError('Only four-direction movement is supported')
  if (!Array.isArray(obstacles)) throw new TypeError('Expected obstacles')
  const destination = { ...moving, x: moving.x + dx, y: moving.y + dy }
  validateRect(destination)
  // Validate every obstacle even if the boundary already blocks the move.
  obstacles.forEach(validateRect)
  if (destination.x < bounds.x || destination.y < bounds.y || destination.x + destination.width > bounds.x + bounds.width || destination.y + destination.height > bounds.y + bounds.height) return false
  return !obstacles.some(obstacle => {
    const time = sweepAabb(moving, dx, dy, obstacle)
    return time && time.numerator < time.denominator
  })
}
