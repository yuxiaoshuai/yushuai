import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { loginWithEmail, sendEmailCode } from '@/api/auth/emailCodeService.js'

// Match the backend's accepted local parts and domain labels.
const EMAIL_PATTERN = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
const REQUEST_TIMEOUT_MS = 15000

export function useEmailLogin() {
  const email = ref('')
  const code = ref('')
  const sending = ref(false)
  const submitting = ref(false)
  const remainingSeconds = ref(0)
  const hasSentCode = ref(false)
  const error = ref('')
  const success = ref('')
  const busy = computed(() => sending.value || submitting.value)
  const validEmail = computed(() => {
    const value = email.value.trim()
    return value.length <= 254 && value.indexOf('@') <= 64 && EMAIL_PATTERN.test(value)
  })
  const canSubmit = computed(() => validEmail.value && /^[0-9]{6}$/.test(code.value))
  let deadline = 0
  let cooldownTimer = null
  let activeController = null
  let disposed = false

  function clearFeedback() {
    error.value = ''
    success.value = ''
  }

  function updateCooldown() {
    remainingSeconds.value = Math.max(0, Math.ceil((deadline - performance.now()) / 1000))
    if (remainingSeconds.value === 0 && cooldownTimer !== null) {
      window.clearInterval(cooldownTimer)
      cooldownTimer = null
    }
  }

  function startCooldown() {
    deadline = performance.now() + 60000
    if (cooldownTimer !== null) window.clearInterval(cooldownTimer)
    cooldownTimer = window.setInterval(updateCooldown, 250)
    updateCooldown()
  }

  function validateEmail() {
    if (validEmail.value) return true
    error.value = email.value.trim() ? '请输入正确的邮箱地址' : '请输入邮箱地址'
    return false
  }

  async function request(action) {
    const controller = new AbortController()
    activeController = controller
    let timedOut = false
    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    try {
      const result = await action(controller.signal)
      return disposed ? null : result
    } catch (cause) {
      if (!disposed) error.value = timedOut ? '请求超时，请检查网络和后端服务后重试' : cause?.message || '请求失败，请稍后重试'
      return null
    } finally {
      window.clearTimeout(timeout)
      if (activeController === controller) activeController = null
    }
  }

  async function requestCode() {
    updateCooldown()
    if (disposed || busy.value || remainingSeconds.value > 0) return false
    clearFeedback()
    if (!validateEmail()) return false

    const destination = email.value.trim()
    sending.value = true
    try {
      const result = await request(signal => sendEmailCode({ email: destination }, { signal }))
      if (!result) return false
      code.value = ''
      hasSentCode.value = true
      startCooldown()
      success.value = `验证码已发送至 ${destination}，请查收邮件`
      return true
    } finally {
      sending.value = false
    }
  }

  async function submitLogin() {
    if (disposed || busy.value) return null
    clearFeedback()
    if (!validateEmail()) return null
    if (!/^[0-9]{6}$/.test(code.value)) {
      error.value = '请输入 6 位数字验证码'
      return null
    }

    submitting.value = true
    try {
      return await request(signal => loginWithEmail({ email: email.value.trim(), code: code.value }, { signal }))
    } finally {
      submitting.value = false
    }
  }

  function updateCode(value) {
    code.value = String(value).replace(/\D/g, '').slice(0, 6)
  }

  watch(email, () => { code.value = ''; clearFeedback() }, { flush: 'sync' })
  watch(code, clearFeedback, { flush: 'sync' })

  onBeforeUnmount(() => {
    disposed = true
    activeController?.abort()
    if (cooldownTimer !== null) window.clearInterval(cooldownTimer)
  })

  return {
    email, code, sending, submitting, remainingSeconds, hasSentCode,
    busy, validEmail, canSubmit, error, success,
    requestCode, submitLogin, updateCode,
  }
}
