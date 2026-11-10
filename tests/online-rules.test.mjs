import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { validateTankRules, movementDelta, canFire, resolveWallHit, applyDamage, settleMatch } from '../src/games/tank/simulation/rule-contract.js'

const readContract = name => readFile(new URL(`../docs/online/contracts/${name}`, import.meta.url), 'utf8').then(JSON.parse)
const rules = await readContract('tank-rules.v1.json')
const vectors = await readContract('tank-vectors.v1.json')

test('tank v1 validates the versioned rules', () => {
  assert.equal(validateTankRules(rules), rules)
  assert.equal(vectors.rulesVersion, rules.rulesVersion)
  assert.throws(() => validateTankRules({ ...rules, rulesVersion: 'tank-v2' }))
  assert.throws(() => validateTankRules({ ...rules, simulationHz: 0 }))
  assert.throws(() => validateTankRules({ ...rules, tank: { ...rules.tank, maxHp: 4 } }))
  for (const invalidSpeed of [null, '3000', 1.5]) {
    assert.throws(() => validateTankRules({ ...rules, tank: { ...rules.tank, moveUnitsPerTick: invalidSpeed } }))
  }
})

test('tank JS consumes all shared legal JSON vectors', () => {
  for (const v of vectors.movement) assert.deepEqual(movementDelta(rules, v.direction, v.ticks), v.expected)
  for (const v of vectors.cooldown) assert.equal(canFire(rules, v.currentTick, v.lastFireTick), v.expected)
  for (const v of vectors.wallHits) assert.deepEqual(resolveWallHit(v.wall), v.expected)
  for (const v of vectors.damage) assert.equal(applyDamage(rules, v.hp, v.damage), v.expected)
  for (const v of vectors.settlement) assert.deepEqual(settleMatch(rules, v.players, v.elapsedTicks), v.expected)
})

test('tank JS rejects all shared illegal JSON vectors', () => {
  const operations = {
    movement: v => movementDelta(rules, v.direction, v.ticks),
    cooldown: v => canFire(rules, v.currentTick, v.lastFireTick),
    wallHit: v => resolveWallHit(v.wall),
    damage: v => applyDamage(rules, v.hp, v.damage),
    settlement: v => settleMatch(rules, v.players, v.elapsedTicks),
  }
  for (const v of vectors.invalid) assert.throws(() => operations[v.operation](v), JSON.stringify(v))
  assert.throws(() => movementDelta(rules, 'right', 2147483647), /Expected integer/)
})
