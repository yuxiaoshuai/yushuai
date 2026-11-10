const SUCCESS_CODES = new Set([0, 200, '0', '200'])

function responseError(data, status) {
  const message = typeof data === 'string' ? data : data?.message || data?.msg || data?.error
  const error = new Error(message || (status === 401 ? '管理验证已失效，请在新标签页重新验证密码，然后重试保存。' : `请求失败（HTTP ${status}）`))
  error.status = status
  error.code = data?.code || (status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : 'REQUEST_FAILED')
  if (data?.currentVersion !== undefined) error.currentVersion = data.currentVersion
  return error
}

// Keep authentication failures in the editor: navigating away here could lose
// unsaved input. The server remains the authority for every protected request.
export function createBlogApi({
  baseUrl = import.meta.env?.VITE_BLOG_API_BASE ?? import.meta.env?.VITE_API_BASE ?? '',
  fetchImpl = (...args) => globalThis.fetch(...args),
  origin = () => globalThis.window?.location?.origin || 'http://localhost',
} = {}) {
  return async function request(path, { method = 'GET', query, body, blob = false } = {}) {
    const url = new URL(`${baseUrl.replace(/\/$/, '')}/api/blog${path}`, origin())
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value))
    }
    const headers = { Accept: blob ? 'image/*' : 'application/json' }
    // The server owns the HttpOnly management session; website account tokens
    // and client-side flags never grant article management access.
    const options = { method, headers, credentials: 'include' }
    if (body !== undefined) {
      if (typeof FormData !== 'undefined' && body instanceof FormData) options.body = body
      else { headers['Content-Type'] = 'application/json'; options.body = JSON.stringify(body) }
    }
    let response
    try { response = await fetchImpl(url.toString(), options) }
    catch { throw responseError('无法连接文章服务，请检查网络后重试；当前输入仍保留。', 0) }
    if (blob && response.ok) return response.blob()
    const raw = await response.text()
    let data
    try { data = raw ? JSON.parse(raw) : null } catch { data = raw }
    if (!response.ok) throw responseError(data, response.status)
    if (data && typeof data === 'object' && 'code' in data) {
      if (!SUCCESS_CODES.has(data.code)) throw responseError(data, response.status)
      return 'data' in data ? data.data : data
    }
    return data
  }
}

export const blogApi = createBlogApi()
