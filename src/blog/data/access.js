import { shallowRef } from 'vue'
import { blogApi } from './server.js'

export function createAuthorAccess({ request = blogApi } = {}) {
  const emptyState = () => ({ allowed: false, loaded: false, passwordConfigured: null, error: '' })
  const state = shallowRef(emptyState())
  let flight, generation = 0
  function canAuthor() { return state.value.allowed }
  function invalidate() { generation++; state.value = emptyState(); flight = null }
  function update(result) {
    state.value = { allowed: result?.canAuthor === true, loaded: true, passwordConfigured: result?.passwordConfigured !== false, error: '' }
  }
  async function refresh({ force = false } = {}) {
    if (!force && state.value.loaded) return canAuthor()
    if (flight) return flight
    const ticket = ++generation
    const promise = (async () => {
      try {
        const result = await request('/access')
        if (ticket === generation) update(result)
      } catch (error) {
        if (ticket === generation) state.value = { ...emptyState(), loaded: true, error: error.message || '无法读取管理验证状态，请重试。' }
      }
      return ticket === generation && canAuthor()
    })()
    flight = promise
    try { return await promise } finally { if (flight === promise) flight = null }
  }
  async function unlock(password) {
    invalidate()
    const ticket = generation
    const result = await request('/session', { method: 'POST', body: { password } })
    if (ticket === generation) update(result)
    return ticket === generation && canAuthor()
  }
  async function lock() {
    // Invalidate before awaiting, so a late /access result cannot restore access.
    invalidate()
    try { await request('/session', { method: 'DELETE' }) }
    finally { invalidate() }
  }
  return { state, canAuthor, refresh, unlock, lock, invalidate }
}

const access = createAuthorAccess()
export const authorAccessState = access.state
export const canAuthor = access.canAuthor
export const refreshAuthorAccess = access.refresh
export const unlockAuthorAccess = access.unlock
export const lockAuthorAccess = access.lock

// Password verification in another tab updates the cookie. Recheck without
// navigating or touching an editor's unsaved working copy.
if (typeof window !== 'undefined') window.addEventListener('focus', () => { void access.refresh({ force: true }) })

export function authorDestination(value) {
  if (typeof value !== 'string') return '/blog/manage'
  return /^\/blog\/(?:manage|write)\/?$/.test(value) || /^\/blog\/edit\/[A-Za-z0-9_-]+\/?$/.test(value) ? value : '/blog/manage'
}

export function authorUnlockUrl(destination) {
  return `/blog/unlock?redirect=${encodeURIComponent(authorDestination(destination))}`
}

export function requireAuthor(isAuthor = canAuthor) {
  if (!isAuthor()) {
    const error = new Error('请先验证文章管理密码，验证后可继续保存；当前输入仍保留。')
    error.code = 'UNAUTHORIZED'
    error.status = 401
    throw error
  }
}
