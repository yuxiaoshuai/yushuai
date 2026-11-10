import { toPublicIdentity } from '../identity.js'
import config from '../../../docs/online/contracts/online-config.v1.json' with { type: 'json' }

const presenceStatuses = new Set(['available', 'in_room', 'playing', 'away'])

function toPresenceEntry(player) {
  const identity = toPublicIdentity(player)
  if (!presenceStatuses.has(player.status)) throw new TypeError('Invalid presence status')
  return Object.freeze({ ...identity, status: player.status })
}

function projectPlayers(input) {
  if (!Array.isArray(input) || input.length > config.maxOnlinePlayers) throw new TypeError('Invalid presence list')
  const projected = input.map(toPresenceEntry)
  if (new Set(projected.map(player => player.playerId)).size !== projected.length) {
    throw new TypeError('Duplicate presence identity')
  }
  return Object.freeze(projected)
}

/** Low-frequency public state only. Game snapshots stay outside this store. */
export function createOnlineStore() {
  let self = null
  let players = Object.freeze([])
  let revision = null
  let minimumSnapshotRevision = 0
  let hasSnapshot = false
  let connectionStatus = 'idle'
  let error = null
  const listeners = new Set()

  function getState() {
    return Object.freeze({ self, players, revision, hasSnapshot, connectionStatus, error })
  }

  function publish() {
    const state = getState()
    for (const listener of listeners) listener(state)
  }

  return Object.freeze({
    getSnapshot() {
      return Object.freeze({ self, players })
    },
    getState,
    subscribe(listener) {
      listeners.add(listener)
      listener(getState())
      return () => listeners.delete(listener)
    },
    setConnectionStatus(status, nextError = null) {
      connectionStatus = status
      // Keep only an error code; never persist server details or request contents.
      error = nextError ? Object.freeze({ code: nextError.code, retryable: Boolean(nextError.retryable) }) : null
      publish()
    },
    setSelf(identity) {
      self = toPublicIdentity(identity)
      publish()
    },
    replacePlayers(nextPlayers) {
      // Validate/project the whole list before publishing it; a malformed entry
      // must not leave a partially replaced presence list visible to the UI.
      players = projectPlayers(nextPlayers)
      publish()
    },
    applySnapshot(payload) {
      if (!Number.isSafeInteger(payload.revision) || payload.revision < 0) throw new TypeError('Invalid revision')
      // A gap proves a newer revision exists. An older in-flight snapshot cannot
      // restore trust, even when it matches the last successfully applied state.
      if (payload.revision < minimumSnapshotRevision) return 'duplicate'
      if (revision !== null && (payload.revision < revision || (hasSnapshot && payload.revision === revision))) return 'duplicate'
      const next = projectPlayers(payload.players)
      players = next
      revision = payload.revision
      minimumSnapshotRevision = revision
      hasSnapshot = true
      publish()
      return 'applied'
    },
    applyDelta(payload) {
      if (!Number.isSafeInteger(payload.baseRevision) || !Number.isSafeInteger(payload.revision)
        || payload.baseRevision < 0 || payload.revision <= payload.baseRevision) throw new TypeError('Invalid revision')
      if (revision !== null && payload.revision <= revision) return 'duplicate'
      if (!hasSnapshot || payload.baseRevision !== revision) {
        minimumSnapshotRevision = Math.max(minimumSnapshotRevision, payload.revision)
        hasSnapshot = false
        publish()
        return 'gap'
      }
      const upserts = projectPlayers(payload.upserts)
      const removed = payload.removedPlayerIds
      if (!Array.isArray(removed) || removed.length > config.maxOnlinePlayers || new Set(removed).size !== removed.length
        || removed.some(id => typeof id !== 'string' || id.length < 1 || id.length > 64 || /[^A-Za-z0-9_-]/.test(id))
        || upserts.some(player => removed.includes(player.playerId))) throw new TypeError('Invalid presence delta')
      const next = new Map(players.map(player => [player.playerId, player]))
      removed.forEach(id => next.delete(id))
      upserts.forEach(player => next.set(player.playerId, player))
      players = projectPlayers([...next.values()])
      revision = payload.revision
      minimumSnapshotRevision = revision
      publish()
      return 'applied'
    },
    clear() {
      // Leaving online or changing identity drops references to the prior visitor.
      self = null
      players = Object.freeze([])
      revision = null
      minimumSnapshotRevision = 0
      hasSnapshot = false
      publish()
    },
  })
}
