import assert from 'node:assert/strict'
import test from 'node:test'
import { canRespondToInvite, getRoomActions, inviteCandidates, onlineErrorMessage } from '../src/online/ui/lobbyView.js'

const member = (playerId, extra = {}) => ({ playerId, displayName: playerId, ready: true, connected: true, ...extra })
const waiting = () => ({ state: 'waiting', ownerPlayerId: 'a', capacity: 4, minPlayers: 2, selfControl: { canControl: true }, members: [member('a'), member('b')] })

test('room UI permits start only for the controlling owner with enough ready connected members', () => {
  const room = waiting()
  assert.equal(getRoomActions(room, 'a', true).canStart, true)
  assert.equal(getRoomActions(room, 'b', true).canStart, false)
  assert.equal(getRoomActions(room, 'outside', true).canReady, false)
  room.members.pop()
  assert.equal(getRoomActions(room, 'a', true).canStart, false)
  room.members.push(member('b', { ready: false }))
  assert.equal(getRoomActions(room, 'a', true).canStart, false)
  room.members[1] = member('b', { connected: false })
  assert.equal(getRoomActions(room, 'a', true).canStart, false)
})

test('control loss, pending commands and disconnection disable mutating room buttons', () => {
  for (const [connected, busy, control] of [[false, false, true], [true, true, true], [true, false, false]]) {
    const room = waiting()
    room.selfControl.canControl = control
    const actions = getRoomActions(room, 'a', connected, busy)
    for (const name of ['canReady', 'canInvite', 'canStart', 'canLeave']) assert.equal(actions[name], false, name)
    assert.equal(actions.canClaim, connected && !busy && !control)
  }
})

test('loading only leaves a controlling member the leave action; closed rooms grant none', () => {
  const room = { ...waiting(), state: 'loading' }
  const actions = getRoomActions(room, 'a', true)
  assert.equal(actions.canLeave, true)
  for (const name of ['canReady', 'canInvite', 'canStart']) assert.equal(actions[name], false)
  room.state = 'closed'
  for (const name of ['canReady', 'canInvite', 'canStart', 'canLeave', 'canClaim']) assert.equal(getRoomActions(room, 'a', true)[name], false)
  assert.equal(getRoomActions(null, 'a', true).canLeave, false)
})

test('invite selection excludes self, room members and unavailable players without altering presence', () => {
  const players = ['a', 'b', 'c'].map(playerId => ({ playerId, status: 'available' }))
  players.push({ playerId: 'd', status: 'in_room' }, { playerId: 'e', status: 'away' }, { playerId: 'f', status: 'playing' })
  assert.deepEqual(inviteCandidates(players, 'a', ['b']).map(player => player.playerId), ['c'])
  assert.equal(players.length, 6)
  const room = waiting()
  room.capacity = 2
  assert.equal(getRoomActions(room, 'a', true).canInvite, false)
})

test('invite responses stop at server-estimated deadline and for terminal, pending or disconnected UI', () => {
  const invite = { state: 'pending', expiresAt: 1000 }
  assert.equal(canRespondToInvite(invite, 999, true), true)
  for (const time of [1000, 1001, null, undefined, NaN]) assert.equal(canRespondToInvite(invite, time, true), false)
  assert.equal(canRespondToInvite(invite, 999, false), false)
  assert.equal(canRespondToInvite(invite, 999, true, true), false)
  for (const state of ['accepted', 'declined', 'expired', 'cancelled']) assert.equal(canRespondToInvite({ ...invite, state }, 999, true), false)
})

test('UI errors only expose approved localized messages, never a server-provided detail', () => {
  const detail = 'private credential and profile detail'
  assert.equal(onlineErrorMessage({ code: 'ROOM_FULL', message: detail }), '房间已满。')
  assert.equal(onlineErrorMessage({ code: 'UNRECOGNIZED', message: detail }), '操作未完成，请稍后重试。')
  assert.equal(onlineErrorMessage(null), '操作未完成，请稍后重试。')
})
