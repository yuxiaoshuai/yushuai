export const TOKEN_KEY = 'yushuai_token'
export const ME_KEY = 'yushuai_me'
export const AUTH_IDENTITY_CHANGED_EVENT = 'yushuai:identity-change'
export const AUTH_PROFILE_CHANGED_EVENT = 'yushuai:profile-change'

function notifyIdentityChange() {
  window.dispatchEvent(new Event(AUTH_IDENTITY_CHANGED_EVENT))
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || ''
}

export function setToken(token) {
  if (!token) return
  const changed = getToken() !== token
  localStorage.setItem(TOKEN_KEY, token)
  if (changed) notifyIdentityChange()
}

export function clearToken() {
  const changed = Boolean(getToken())
  localStorage.removeItem(TOKEN_KEY)
  if (changed) notifyIdentityChange()
}

export function getMe() {
  const raw = localStorage.getItem(ME_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

export function setMe(me) {
  if (!me) return
  const value = JSON.stringify(me)
  if (localStorage.getItem(ME_KEY) === value) return
  localStorage.setItem(ME_KEY, value)
  window.dispatchEvent(new Event(AUTH_PROFILE_CHANGED_EVENT))
}

export function clearMe() {
  const changed = localStorage.getItem(ME_KEY) !== null
  localStorage.removeItem(ME_KEY)
  if (changed) window.dispatchEvent(new Event(AUTH_PROFILE_CHANGED_EVENT))
}

export function logoutLocal() {
  clearMe()
  clearToken()
}
