import { validateMessage } from '../protocol.js'

export function createRoomState() {
  return { room: null }
}

const order = ['waiting', 'loading', 'playing', 'finished', 'closed']

/** Low-frequency room authority only. No engine, inputs or game snapshots. */
export function createRoomStore() {
  let room = null
  let loading = null
  let error = null
  let lastLeft = null
  const pending = new Set()
  const departed = new Map()
  const listeners = new Set()
  const getState = () => Object.freeze({ room, loading, error, lastLeft, pendingTypes: Object.freeze([...pending]) })
  const publish = () => { for (const listener of [...listeners]) listener(getState()) }
  return Object.freeze({
    getState,
    subscribe(listener) { listeners.add(listener); listener(getState()); return () => listeners.delete(listener) },
    applySnapshot(roomId, payload, selfId) {
      validateMessage({ version: 1, type: 'room.snapshot', requestId: null, roomId, payload }, 's2c')
      if (departed.has(roomId) && payload.revision <= departed.get(roomId)) return 'duplicate'
      if (payload.members.length > payload.capacity || payload.minPlayers > payload.capacity
        || new Set(payload.members.map(member => member.playerId)).size !== payload.members.length
        || new Set(payload.members.map(member => member.seat)).size !== payload.members.length
        || payload.members.some(member => member.seat >= payload.capacity)
        || (payload.state !== 'closed' && (!payload.members.some(member => member.playerId === selfId)
          || !payload.members.some(member => member.playerId === payload.ownerPlayerId)))) throw new TypeError('Invalid room membership')
      if (room?.roomId === roomId && (payload.revision < room.revision
        || order.indexOf(payload.state) < order.indexOf(room.state))) return 'duplicate'
      // A control event can precede an older in-flight room snapshot.
      const control = room?.roomId === roomId && payload.selfControl.controlEpoch < room.selfControl.controlEpoch
        ? room.selfControl : Object.freeze({ ...payload.selfControl })
      room = Object.freeze({ ...payload, roomId, members: Object.freeze(payload.members.map(member => Object.freeze({ ...member }))), selfControl: control })
      if (room.state !== 'loading' || loading?.matchId !== room.matchId) loading = null
      lastLeft = null; publish()
      return 'applied'
    },
    applyControl(roomId, payload) {
      validateMessage({ version: 1, type: 'control.changed', requestId: null, roomId, payload }, 's2c')
      if (room?.roomId !== roomId || payload.selfControl.controlEpoch < room.selfControl.controlEpoch) return
      room = Object.freeze({ ...room, selfControl: Object.freeze({ ...payload.selfControl }) }); publish()
    },
    applyLoading(roomId, matchId, payload) {
      validateMessage({ version: 1, type: 'game.loading', requestId: null, roomId, matchId, payload }, 's2c')
      if (room?.roomId !== roomId || room.state !== 'loading' || room.matchId !== matchId) return
      loading = Object.freeze({ ...payload, roomId, matchId, players: Object.freeze(payload.players.map(player => Object.freeze({ ...player }))) })
      publish()
    },
    applyLeft(roomId, reason) {
      departed.set(roomId, room?.roomId === roomId ? room.revision : 0)
      if (departed.size > 64) departed.delete(departed.keys().next().value)
      if (room?.roomId !== roomId) return
      room = null; loading = null; lastLeft = Object.freeze({ roomId, reason }); publish()
    },
    applyAbsent() { room = null; loading = null; publish() },
    setPending(type, value) { value ? pending.add(type) : pending.delete(type); publish() },
    setError(value) { error = value ? Object.freeze({ code: value.code, retryable: value.retryable === true }) : null; publish() },
    clear() { room = null; loading = null; error = null; lastLeft = null; pending.clear(); departed.clear(); publish() },
  })
}
