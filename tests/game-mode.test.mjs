import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { gameRegistry } from '../src/games/registry.js'
import { botOptions, validateBotCount } from '../src/games/modeOptions.js'
import { findCase } from '../src/views/site/cases/caseData.js'

const game = gameRegistry['tank-battle']
const rules = JSON.parse(readFileSync(new URL('../docs/online/contracts/tank-rules.v1.json', import.meta.url)))

test('mode metadata matches the versioned local and online player limits', () => {
  assert.deepEqual(game.players, { min: rules.players.networkMinHumans, max: rules.players.networkMaxHumans })
  assert.deepEqual(game.bots, { min: rules.players.localMinBots, max: rules.players.localMaxBots, default: 1 })
  assert.deepEqual(botOptions(game), [1, 2, 3])
  assert.equal(findCase(game.gameId).screenKey, 'TankBattlePage')
})

test('local mode rejects zero, excess, fractional and nonnumeric bot counts', () => {
  for (const count of [0, -1, 4, 99, 1.5, NaN, '1', null, undefined]) {
    assert.throws(() => validateBotCount(game, count), RangeError)
  }
  for (const count of [1, 2, 3]) assert.equal(validateBotCount(game, count), count)
})

test('reusable mode options come from metadata and reject malformed ranges', () => {
  assert.deepEqual(botOptions({ bots: { min: 2, max: 5, default: 3 } }), [2, 3, 4, 5])
  for (const bots of [{ min: 0, max: 3, default: 1 }, { min: 3, max: 1, default: 2 }, { min: 1, max: Infinity, default: 1 }, { min: 1, max: 3, default: 4 }]) {
    assert.throws(() => botOptions({ bots }), TypeError)
  }
})
