import { createOnlineConnection } from './transport/connection.js'
import { createLobbyClient } from './lobbyClient.js'
import { AUTH_IDENTITY_CHANGED_EVENT, getToken } from '../utils/auth.js'

let shared = null
let owners = 0
let tabId = null

function getTabId() {
  if (tabId) return tabId
  try {
    const stored = window.sessionStorage.getItem('yushuai_online_tab')
    if (typeof stored === 'string' && stored.length >= 1 && stored.length <= 64 && !/[^A-Za-z0-9_-]/.test(stored)) tabId = stored
  } catch { /* Storage restrictions do not prevent an ephemeral tab hint. */ }
  if (!tabId) {
    tabId = window.crypto.randomUUID()
    try { window.sessionStorage.setItem('yushuai_online_tab', tabId) } catch { /* Keep only in memory. */ }
  }
  return tabId
}

/** Root provider owns a lease; SPA layout changes do not recreate this singleton. */
export function acquireOnlineClient() {
  if (!shared) {
    const connection = createOnlineConnection({
      enabled: import.meta.env?.VITE_ONLINE_ENABLED !== 'false',
      fetchImpl: window.fetch.bind(window), WebSocketImpl: window.WebSocket,
      origin: window.location.origin, getToken, getTabId,
      eventTarget: window, isOnline: () => window.navigator.onLine !== false,
      identityEvent: AUTH_IDENTITY_CHANGED_EVENT,
      createRequestId: () => window.crypto.randomUUID(),
    })
    const lobby = createLobbyClient({ connection, eventTarget: window, visibilityTarget: window.document })
    shared = Object.freeze({ ...connection, lobby, dispose() { lobby.dispose(); connection.dispose() } })
  }
  const client = shared
  owners += 1
  client.start()
  let released = false
  return {
    client,
    release() {
      if (released) return
      released = true
      if (shared !== client) return
      owners -= 1
      if (owners === 0 && shared === client) { client.dispose(); shared = null }
    },
  }
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    // Module replacement must stop retry timers/listeners as well as the socket.
    shared?.dispose()
    shared = null
    owners = 0
  })
}
