const API_BASE = import.meta.env.VITE_API_BASE || ''

function buildUrl(path) {
  return API_BASE ? `${API_BASE.replace(/\/+$/, '')}${path}` : path
}

function httpErrorMessage(status) {
  if (status === 400) return '请求参数不正确，请检查邮箱和验证码后重试'
  if (status === 429) return '请求过于频繁或已达每日上限，请稍后重试'
  return `验证码请求失败（HTTP ${status}），请稍后重试`
}

async function postEmailCode(path, body, { signal } = {}) {
  let response
  try {
    response = await fetch(buildUrl(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error
    throw new Error('无法连接验证码服务，请检查网络或确认后端服务已启动')
  }

  let result
  try {
    result = await response.json()
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error
    throw new Error(response.ok ? '验证码服务响应格式异常，请稍后重试' : httpErrorMessage(response.status))
  }

  if (!response.ok || result?.code !== 0) {
    const message = typeof result?.msg === 'string' ? result.msg.trim() : ''
    throw new Error(message || (response.ok ? '验证码请求未成功，请稍后重试' : httpErrorMessage(response.status)))
  }

  // Preserve the login payload, including its token and user profile.
  return result
}

export function sendEmailCode({ email }, options = {}) {
  return postEmailCode('/api/auth/email-code', { email }, options)
}

export function verifyEmailCode({ email, code }, options = {}) {
  return postEmailCode('/api/auth/email-code/verify', { email, code }, options)
}

export function loginWithEmail({ email, code }, options = {}) {
  return postEmailCode('/api/auth/email-login', { email, code }, options)
}
