const identityKinds = new Set(['guest', 'user'])

/**
 * Project only the server's public identity. Stored login profiles may contain
 * contact details or credentials and must never be copied into online state.
 * @param {{playerId: string, displayName: string, identityKind: 'guest'|'user'}} identity
 */
export function toPublicIdentity(identity) {
  if (!identity || typeof identity.playerId !== 'string' || !identity.playerId
    || typeof identity.displayName !== 'string' || !identity.displayName
    || identity.playerId.length > 64 || /[^A-Za-z0-9_-]/.test(identity.playerId)
    || [...identity.displayName].length > 24
    || /[\u0000-\u001f\u007f]/.test(identity.displayName)
    || !identityKinds.has(identity.identityKind)) {
    throw new TypeError('Invalid public identity')
  }

  return Object.freeze({
    playerId: identity.playerId,
    displayName: identity.displayName,
    identityKind: identity.identityKind,
  })
}
