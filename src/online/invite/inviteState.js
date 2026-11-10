import { validateMessage } from '../protocol.js'

export function createInviteState() {
  return { incoming: [], outgoing: [] }
}

const freezeInvite = invite => Object.freeze({
  ...invite, sender: Object.freeze({ ...invite.sender }), target: Object.freeze({ ...invite.target }),
})

/** Server transitions only; local countdowns never expire or accept an invite. */
export function createInviteStore() {
  let invites = new Map()
  let playerId = null
  let error = null
  const processing = new Set()
  const pending = new Map()
  const listeners = new Set()
  const getState = () => Object.freeze({
    incoming: Object.freeze([...invites.values()].filter(invite => invite.targetPlayerId === playerId)),
    outgoing: Object.freeze([...invites.values()].filter(invite => invite.sender.playerId === playerId)),
    processingIds: Object.freeze([...processing]), pendingTypes: Object.freeze([...pending.keys()]), error,
  })
  const publish = () => { for (const listener of [...listeners]) listener(getState()) }

  function checked(invite, selfId) {
    validateMessage({ version: 1, type: 'invite.updated', requestId: null, payload: { invite, notify: false } }, 's2c')
    if (invite.target.playerId !== invite.targetPlayerId || invite.sender.playerId === invite.targetPlayerId
      || invite.expiresAt <= invite.createdAt
      || (invite.sender.playerId !== selfId && invite.targetPlayerId !== selfId)) throw new TypeError('Invalid invite relationship')
    return freezeInvite(invite)
  }

  function merge(next, invite) {
    const previous = next.get(invite.inviteId)
    if (previous) {
      if (previous.roomId !== invite.roomId || previous.sender.playerId !== invite.sender.playerId
        || previous.targetPlayerId !== invite.targetPlayerId) throw new TypeError('Changed invite identity')
      // A duplicate pending event or a late snapshot cannot revive a terminal ID.
      if (previous.state !== 'pending' || JSON.stringify(previous) === JSON.stringify(invite)) return false
    }
    next.set(invite.inviteId, invite)
    return true
  }

  function trim() {
    // Retain a small terminal history so open notifications can close explicitly.
    const terminal = [...invites.values()].filter(invite => invite.state !== 'pending')
    terminal.slice(0, Math.max(0, terminal.length - 20)).forEach(invite => invites.delete(invite.inviteId))
  }

  return Object.freeze({
    getState,
    subscribe(listener) { listeners.add(listener); listener(getState()); return () => listeners.delete(listener) },
    applyUpdated(payload, selfId) {
      const invite = checked(payload.invite, selfId)
      const next = new Map(invites)
      if (!merge(next, invite)) return 'duplicate'
      invites = next; playerId = selfId; trim(); publish()
      return 'applied'
    },
    applySnapshot(payload, selfId) {
      validateMessage({ version: 1, type: 'invite.snapshot', requestId: null, payload }, 's2c')
      const checkedInvites = payload.invites.map(invite => checked(invite, selfId))
      if (checkedInvites.some(invite => invite.state !== 'pending')
        || new Set(checkedInvites.map(invite => invite.inviteId)).size !== checkedInvites.length) throw new TypeError('Invalid invite snapshot')
      const next = new Map([...invites].filter(([, invite]) => invite.state !== 'pending'))
      checkedInvites.forEach(invite => merge(next, invite))
      invites = next; playerId = selfId; trim(); publish()
    },
    setPending(type, value, inviteId = null) {
      if (value) { pending.set(type, (pending.get(type) || 0) + 1); if (inviteId) processing.add(inviteId) }
      else {
        const count = (pending.get(type) || 0) - 1
        count > 0 ? pending.set(type, count) : pending.delete(type)
        if (inviteId) processing.delete(inviteId)
      }
      publish()
    },
    setError(value) {
      error = value ? Object.freeze({ code: value.code, retryable: value.retryable === true }) : null
      publish()
    },
    clear() { invites.clear(); playerId = null; error = null; processing.clear(); pending.clear(); publish() },
  })
}
