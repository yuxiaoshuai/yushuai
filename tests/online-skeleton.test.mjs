import assert from 'node:assert/strict'
import test from 'node:test'
import { toPublicIdentity } from '../src/online/identity.js'
import { createOnlineStore } from '../src/online/store/onlineStore.js'
import { caseGroups, findCase } from '../src/views/site/cases/caseData.js'
import { gameRegistry } from '../src/games/registry.js'

const guest = { playerId: 'guest-1', displayName: '访客 1', identityKind: 'guest' }

test('public identity and presence discard private profile and connection fields', () => {
  const input = {
    ...guest, status: 'available', phone: 'test-phone', email: 'test-email',
    token: 'test-only', ip: 'test-ip', connectionId: 'private-connection', tabId: 'private-tab',
  }
  const store = createOnlineStore()
  store.setSelf(input)
  store.replacePlayers([input])
  assert.deepEqual(toPublicIdentity(input), guest)
  assert.deepEqual(store.getSnapshot(), {
    self: guest,
    players: [{ ...guest, status: 'available' }],
  })
  input.displayName = 'changed outside the store'
  assert.equal(store.getSnapshot().self.displayName, guest.displayName)
  assert.equal(store.getSnapshot().players[0].displayName, guest.displayName)
})

test('invalid presence does not partially replace the last valid server list', () => {
  const store = createOnlineStore()
  store.replacePlayers([{ ...guest, status: 'available' }])
  const previous = store.getSnapshot()
  assert.throws(() => store.replacePlayers([
    { ...guest, status: 'away' },
    { ...guest, playerId: 'guest-2', status: 'invented' },
  ]), TypeError)
  assert.deepEqual(store.getSnapshot(), previous)
  assert.throws(() => store.setSelf({ ...guest, displayName: { token: 'private' } }), TypeError)
})

test('leaving online clears identity without changing another mounted store', () => {
  const first = createOnlineStore()
  const second = createOnlineStore()
  first.setSelf(guest)
  second.setSelf({ ...guest, playerId: 'guest-2' })
  first.replacePlayers([{ ...guest, status: 'available' }])
  first.clear()
  assert.deepEqual(first.getSnapshot(), { self: null, players: [] })
  assert.equal(second.getSnapshot().self.playerId, 'guest-2')
})

test('online group follows excellent cases and retains all existing case routes', () => {
  const excellentIndex = caseGroups.findIndex((group) => group.id === 'excellent-cases')
  assert.equal(caseGroups[excellentIndex + 1].title, 'Online联动')
  for (const caseId of ['factory-ray-inspection', 'smart-community', 'robot-scroll', 'face-morph-targets', '3d-model-viewer']) {
    assert.equal(findCase(caseId).routePath, `/demo/${caseId}`)
  }
  assert.equal(findCase('tank-battle').routePath, gameRegistry['tank-battle'].routePath)
  assert.equal(gameRegistry['tank-battle'].available, true)
  assert.equal(findCase('tank-battle').screenKey, 'TankBattlePage')
})
