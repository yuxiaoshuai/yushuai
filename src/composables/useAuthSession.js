import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'
import {
  AUTH_IDENTITY_CHANGED_EVENT,
  AUTH_PROFILE_CHANGED_EVENT,
  ME_KEY,
  TOKEN_KEY,
  getMe,
  getToken,
  logoutLocal,
} from '@/utils/auth.js'

function readSession() {
  const token = getToken()
  const me = token ? getMe() : null
  return { token, profile: me && typeof me === 'object' && !Array.isArray(me) ? me : null }
}

// Each consumer owns its listeners, so unmounting the header releases them.
export function useAuthSession() {
  const session = shallowRef(readSession())

  function syncSession() {
    session.value = readSession()
  }

  function syncStorage(event) {
    if (event.storageArea === localStorage && (event.key === null || event.key === TOKEN_KEY || event.key === ME_KEY)) {
      syncSession()
    }
  }

  onMounted(() => {
    window.addEventListener(AUTH_IDENTITY_CHANGED_EVENT, syncSession)
    window.addEventListener(AUTH_PROFILE_CHANGED_EVENT, syncSession)
    window.addEventListener('storage', syncStorage)
    syncSession()
  })

  onBeforeUnmount(() => {
    window.removeEventListener(AUTH_IDENTITY_CHANGED_EVENT, syncSession)
    window.removeEventListener(AUTH_PROFILE_CHANGED_EVENT, syncSession)
    window.removeEventListener('storage', syncStorage)
  })

  return {
    isLoggedIn: computed(() => Boolean(session.value.token)),
    profile: computed(() => session.value.profile),
    logout: logoutLocal,
  }
}
