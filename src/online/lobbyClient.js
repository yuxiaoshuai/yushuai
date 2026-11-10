import { createInviteStore } from './invite/inviteState.js'
import { createRoomStore } from './room/roomState.js'
import { OnlineSessionError } from './session.js'

export const LOBBY_CONFIRM_TIMEOUT_MS = 12000

/** Shared, framework-free coordination. Stores change only from server events. */
export function createLobbyClient({
  connection, now = () => globalThis.performance.now(),
  setTimer = setTimeout, clearTimer = clearTimeout,
  eventTarget, visibilityTarget,
  isActive = () => visibilityTarget?.visibilityState !== 'hidden' && (visibilityTarget?.hasFocus?.() ?? true),
  inviteStore = createInviteStore(), roomStore = createRoomStore(),
}) {
  let disposed = false
  let generation = 0
  let online = false
  let clockAnchor = null
  let syncPromise = null
  let activityTimer = null
  let activityPending = false
  let lastActivity = null
  const waiters = new Set()
  const notifications = new Set()
  const operations = new Set()
  const selfId = () => connection.store.getState().self?.playerId ?? null
  const failure = code => new OnlineSessionError(code)

  function confirm(type, payload, context, accepts, result) {
    const current = generation
    let resolve, reject
    const promise = new Promise((yes, no) => { resolve = yes; reject = no })
    const waiter = { accepts, seen: false, ack: null, finish, reject: error => finish(error) }
    const timer = setTimer(() => finish(new OnlineSessionError('SYNC_TIMEOUT', true)), LOBBY_CONFIRM_TIMEOUT_MS)
    function finish(error = null) {
      if (!waiters.delete(waiter)) return
      clearTimer(timer)
      if (error) reject(error)
      else {
        try { resolve(result ? result() : waiter.ack) } catch (reason) { reject(reason) }
      }
    }
    waiters.add(waiter)
    // Register before sending: fake sockets and server callbacks may answer now.
    connection.request(type, payload, context).then(ack => {
      if (current !== generation || !waiters.has(waiter)) return
      waiter.ack = ack
      if (waiter.seen) finish()
    }, error => finish(error))
    return promise
  }

  function notifyWaiters(message) {
    for (const waiter of [...waiters]) {
      if (waiter.accepts(message)) {
        waiter.seen = true
        if (waiter.ack) waiter.finish()
      }
    }
  }

  function reset(reason) {
    generation += 1
    online = false
    clockAnchor = null
    syncPromise = null
    lastActivity = null
    activityPending = false
    if (activityTimer !== null) clearTimer(activityTimer)
    activityTimer = null
    for (const waiter of [...waiters]) waiter.reject(reason || new OnlineSessionError('CONNECTION_RESET', true))
    operations.clear()
    inviteStore.clear()
    roomStore.clear()
  }

  function receive(message) {
    if (disposed) return
    const { type, payload, roomId, matchId } = message
    if (type === 'connection.welcome') {
      clockAnchor = { serverTime: payload.serverTime, receivedAt: now() }
      return
    }
    const playerId = selfId()
    if (!playerId) return
    try {
      if (type === 'invite.updated') {
        const changed = inviteStore.applyUpdated(payload, playerId)
        if (changed === 'applied' && payload.notify && payload.invite.state === 'pending'
          && payload.invite.targetPlayerId === playerId) {
          const invitation = inviteStore.getState().incoming.find(invite => invite.inviteId === payload.invite.inviteId)
          for (const listener of [...notifications]) { try { listener(invitation) } catch { /* Independent UI observers. */ } }
        }
      } else if (type === 'invite.snapshot') inviteStore.applySnapshot(payload, playerId)
      else if (type === 'room.snapshot') roomStore.applySnapshot(roomId, payload, playerId)
      else if (type === 'room.absent') roomStore.applyAbsent()
      else if (type === 'room.left') roomStore.applyLeft(roomId, payload.reason)
      else if (type === 'control.changed') roomStore.applyControl(roomId, payload)
      else if (type === 'game.loading') roomStore.applyLoading(roomId, matchId, payload)
      else if (type === 'game.recovered' && roomStore.getState().room?.matchId === matchId) {
        roomStore.applyControl(roomId, { selfControl: payload.selfControl })
      }
      notifyWaiters(message)
    } catch {
      const error = failure('INVALID_MESSAGE')
      if (type.startsWith('invite.')) inviteStore.setError(error)
      else roomStore.setError(error)
    }
  }

  function requireRoom(control = false) {
    const room = roomStore.getState().room
    if (!room || room.state === 'closed') throw failure('NOT_FOUND')
    if (control && !room.selfControl.canControl) throw failure('STALE_CONTROL')
    return room
  }

  function context(room) { return { roomId: room.roomId, controlEpoch: room.selfControl.controlEpoch } }

  function membership(roomId, gameId) {
    const room = roomStore.getState().room
    if (!room || room.state === 'closed' || (roomId && room.roomId !== roomId)
      || (gameId && room.gameId !== gameId) || !room.members.some(member => member.playerId === selfId())) throw failure('NOT_FOUND')
    return { room }
  }

  function run(type, store, action, inviteId = null, key = type) {
    if (disposed || !online) return Promise.reject(failure('NOT_READY'))
    if (operations.has(key)) return Promise.reject(failure('CONFLICT'))
    const current = generation
    operations.add(key)
    store.setError(null)
    store.setPending(type, true, inviteId)
    // Calling action synchronously captures room/control context before a later event.
    let operation
    try { operation = action() } catch (error) { operation = Promise.reject(error) }
    return Promise.resolve(operation).catch(error => {
      if (current === generation) {
        store.setError(error)
        // ACK timeout is ambiguous. Recover authority, never replay a side effect
        // under a new request ID or on a new connection.
        if (['ACK_TIMEOUT', 'SYNC_TIMEOUT', 'STALE_CONTROL'].includes(error.code)) sync().catch(() => {})
      }
      throw error
    }).finally(() => {
      if (current !== generation) return
      operations.delete(key)
      store.setPending(type, false, inviteId)
    })
  }

  function sync() {
    if (disposed || !online) return Promise.reject(failure('NOT_READY'))
    if (syncPromise) return syncPromise
    const current = generation
    inviteStore.setPending('invite.sync', true)
    roomStore.setPending('room.current', true)
    const invite = confirm('invite.sync', {}, {}, message => message.type === 'invite.snapshot')
      .catch(error => { if (current === generation) inviteStore.setError(error); throw error })
    const room = confirm('room.current', {}, {}, message => ['room.snapshot', 'room.absent'].includes(message.type))
      .catch(error => { if (current === generation) roomStore.setError(error); throw error })
    const task = Promise.allSettled([invite, room]).then(results => {
      const rejected = results.find(result => result.status === 'rejected')
      if (rejected) throw rejected.reason
      return { room: roomStore.getState().room }
    }).finally(() => {
      if (current !== generation) return
      syncPromise = null
      inviteStore.setPending('invite.sync', false)
      roomStore.setPending('room.current', false)
    })
    syncPromise = task
    return task
  }

  function sendActivity() {
    activityTimer = null
    if (!online || disposed || activityPending) return
    const value = Boolean(isActive())
    if (value === lastActivity) return
    const current = generation
    lastActivity = value
    activityPending = true
    connection.request('connection.activity', { active: value }).catch(() => {}).finally(() => {
      if (current !== generation) return
      activityPending = false
      if (Boolean(isActive()) !== lastActivity) activityChanged()
    })
  }

  function activityChanged() {
    if (disposed || !online || activityTimer !== null) return
    // Only focus/visibility transitions, coalesced; no mousemove traffic.
    activityTimer = setTimer(sendActivity, 100)
  }

  const unsubscribeMessages = connection.subscribeMessages(receive)
  const unsubscribeReset = connection.subscribeConnectionReset(reset)
  const unsubscribeState = connection.store.subscribe(state => {
    if (disposed || online || state.connectionStatus !== 'open' || !state.hasSnapshot || !state.self) return
    online = true
    sendActivity()
    sync().catch(() => {})
  })
  eventTarget?.addEventListener('focus', activityChanged)
  eventTarget?.addEventListener('blur', activityChanged)
  visibilityTarget?.addEventListener('visibilitychange', activityChanged)

  return Object.freeze({
    inviteStore, roomStore,
    getServerTime() { return clockAnchor ? clockAnchor.serverTime + Math.max(0, now() - clockAnchor.receivedAt) : null },
    subscribeNotifications(listener) { if (!disposed) notifications.add(listener); return () => notifications.delete(listener) },
    sync,
    createRoom(gameId, capacity = 4) {
      return run('room.create', roomStore, () => {
        if (roomStore.getState().room && roomStore.getState().room.state !== 'closed') throw failure('PLAYER_BUSY')
        let confirmedRoomId = null
        return confirm('room.create', { gameId, capacity }, {}, message => {
          if (message.type !== 'room.snapshot' || message.payload.gameId !== gameId || message.payload.ownerPlayerId !== selfId()
            || !message.payload.members.some(member => member.playerId === selfId())) return false
          confirmedRoomId = message.roomId
          return true
        }, () => membership(confirmedRoomId, gameId))
      }, null, 'room-operation')
    },
    sendInvite(targetPlayerId) {
      return run('invite.send', inviteStore, () => {
        const room = requireRoom(true)
        return connection.request('invite.send', { targetPlayerId, gameId: room.gameId }, context(room))
      }, null, 'invite-send')
    },
    respondInvite(inviteId, accept) {
      return run('invite.respond', inviteStore, () => {
        const invite = inviteStore.getState().incoming.find(item => item.inviteId === inviteId)
        if (!invite || invite.state !== 'pending') throw failure('INVITE_TERMINAL')
        if (!accept) return connection.request('invite.respond', { inviteId, accept })
        return confirm('invite.respond', { inviteId, accept }, {}, message => message.type === 'room.snapshot'
          && message.roomId === invite.roomId && message.payload.members.some(member => member.playerId === selfId()),
        () => membership(invite.roomId, invite.gameId))
      }, inviteId, `invite-${inviteId}`)
    },
    cancelInvite(inviteId) {
      return run('invite.cancel', inviteStore, () => {
        const room = requireRoom(true)
        return connection.request('invite.cancel', { inviteId }, context(room))
      }, inviteId, `invite-${inviteId}`)
    },
    setReady(ready) { return run('room.ready', roomStore, () => connection.request('room.ready', { ready }, context(requireRoom(true))), null, 'room-operation') },
    leaveRoom() {
      return run('room.leave', roomStore, () => {
        const room = requireRoom(true)
        // ACK alone cannot prove membership was removed. A new room may only
        // be created after the matching authoritative departure arrives.
        return confirm('room.leave', {}, context(room), message => message.type === 'room.left' && message.roomId === room.roomId)
      }, null, 'room-operation')
    },
    startRoom() { return run('room.start', roomStore, () => connection.request('room.start', {}, context(requireRoom(true))), null, 'room-operation') },
    claimControl() { return run('control.claim', roomStore, () => connection.request('control.claim', {}, { roomId: requireRoom().roomId }), null, 'room-operation') },
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribeMessages(); unsubscribeReset(); unsubscribeState()
      eventTarget?.removeEventListener('focus', activityChanged)
      eventTarget?.removeEventListener('blur', activityChanged)
      visibilityTarget?.removeEventListener('visibilitychange', activityChanged)
      reset(new OnlineSessionError('CONNECTION_RESET', true))
      notifications.clear()
    },
  })
}
