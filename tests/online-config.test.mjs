import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = name => JSON.parse(readFileSync(new URL(`../docs/online/contracts/${name}`, import.meta.url), 'utf8'))

test('transport frequencies, rule ticks and wire limits stay compatible', () => {
  const config = read('online-config.v1.json')
  const rules = read('tank-rules.v1.json')
  const protocol = read('protocol.v1.json')
  assert.equal(config.simulationHz, 30)
  assert.equal(config.snapshotHz, 15)
  assert.equal(config.maxInputHz, 20)
  assert.equal(config.inviteTtlMs, 30000)
  assert.equal(config.disconnectGraceMs, 30000)
  assert.equal(config.simulationHz, rules.simulationHz)
  assert.equal(config.simulationHz % config.snapshotHz, 0)
  assert.equal(rules.durationTicks, 180 * rules.simulationHz)
  assert.equal(config.maxMessageBytes, protocol.maxMessageBytes)
  assert.equal(protocol.defs.Snapshot.properties.remainingTicks.maximum, rules.durationTicks)
  assert.equal(protocol.defs.Tank.properties.hp.maximum, rules.tank.maxHp)
  assert.equal(protocol.defs.Snapshot.properties.bullets.maxItems, rules.limits.maxProjectiles)
  assert.equal(config.maxOnlinePlayers, protocol.messages['online.snapshot'].payload.properties.players.maxItems)
  assert.equal(config.maxOnlinePlayers, protocol.messages['online.delta'].payload.properties.upserts.maxItems)
})
