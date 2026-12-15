import { landmarkNames } from './landmarks.js'
import { motionSkill } from './motionSkill.js'
import { check, DialogueError, validatePlan } from './motionValidator.js'
import { byBone, channels, joints } from './skeleton.js'
export { joints, DialogueError, validatePlan }
export { motionSchema } from './motionValidator.js'
const localHost = new Set(['127.0.0.1', 'localhost', '[::1]'])

export const protocolBases = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
}
const deepSeekBase = 'https://api.deepseek.com'
const deepSeekModel = 'deepseek-flash'
const deepSeekEndpoint = deepSeekBase + '/chat/completions'

export function resolveEndpoint(base, protocol) {
  let url
  try {
    url = new URL(base.trim())
  } catch {
    throw new DialogueError('请输入完整的 API 地址。')
  }
  check(
    !url.username && !url.password && !url.search && !url.hash,
    '地址里不能包含账号、查询参数或密钥。',
  )
  check(protocol === 'openai' || protocol === 'anthropic', '请选择 OpenAI 或 Anthropic 接口格式。')
  const local = localHost.has(url.hostname)
  check(
    url.protocol === 'https:' || (local && url.protocol === 'http:'),
    '请使用 HTTPS 地址，只有本机服务可用 HTTP。',
  )
  let path = url.pathname.replace(/\/+$/, '')
  if (protocol === 'anthropic') {
    check(
      !path.endsWith('/chat/completions'),
      'Anthropic 格式请填写 Base URL 或 Messages 接口地址。',
    )
    if (!path.endsWith('/messages')) {
      if (!path.endsWith('/v1')) path += '/v1'
      path += '/messages'
    }
  } else if (url.origin === deepSeekBase) {
    check(
      /^(?:\/v1)?(?:\/chat\/completions)?$/.test(path),
      '请将 DeepSeek 官方 API 地址填为 https://api.deepseek.com。',
    )
    return deepSeekEndpoint
  } else {
    check(!path.endsWith('/messages'), 'OpenAI 格式请填写 Base URL 或 Chat Completions 接口地址。')
    if (!path) path = '/v1'
    if (!path.endsWith('/chat/completions')) path += '/chat/completions'
  }
  url.pathname = path
  return url.href
}

// A gateway may intentionally use the product name as its deployment ID.
function resolveModel(endpoint, model) {
  const id = model.trim()
  if (
    endpoint === deepSeekEndpoint &&
    /^deepseek[- _]+(?:v4\.1[- _]+)?flash(?:[- _]+(?:1017|1214))?$/i.test(id)
  ) {
    return deepSeekModel
  }
  return id
}

export function prepareConnection({ protocol, base, model, key = '' }) {
  const endpoint = resolveEndpoint(base, protocol)
  const id = model.trim()
  const secret = key.trim()
  check(id, '请填写模型名称。')
  check(!/\s/.test(secret), '密钥不能包含空格或换行。')
  const host = new URL(endpoint).hostname
  if (['api.openai.com', 'api.anthropic.com', 'api.deepseek.com'].includes(host))
    check(secret, '请填写 API Key。')
  return { protocol, base: base.trim(), model: id, key: secret, endpoint }
}

// Classify the provider's diagnostic, but never echo its body: it can contain credentials or user data.
async function providerError(response, official) {
  const status = response.status
  const fail = (message) => new DialogueError('HTTP ' + status + ' · ' + message)
  if ([400, 404, 422].includes(status)) {
    const raw = await response.text().catch(() => '')
    let reason = raw
    try {
      const data = JSON.parse(raw)
      const error = data?.error ?? data
      if (typeof error === 'object' && error)
        reason = [error.code, error.param, error.message, error.type]
          .filter((v) => typeof v === 'string')
          .join(' ')
    } catch {
      /* Some compatible services return plain text. */
    }
    if (/response_format|json[_ ]?(?:mode|object|schema)|JSON 模式/i.test(reason))
      return fail('模型不支持所需的 JSON 输出格式，请更换模型。')
    if (
      /invalid[_ ]model|unknown[_ ]model|no such model|model.{0,100}(?:not|invalid|unknown|unsupported|unavailable|exist)|模型.{0,24}(?:无效|不支持|不存在|不可用|未找到)|^model\b/i.test(
        reason,
      )
    )
      return fail(
        official
          ? 'DeepSeek 未识别模型。V4.1 Flash 的官方模型 ID 是 deepseek-flash。'
          : '服务商未识别模型，请填写该接口提供的模型 ID 或部署名称。',
      )
    if (/context_length|context window|too many tokens|上下文.{0,10}(?:超|长)/i.test(reason))
      return fail('对话超过模型的上下文长度，请清空对话后重试。')
    if (/insufficient.balance|余额不足/i.test(reason))
      return fail('模型服务账户余额不足，请检查可用额度。')
  }
  const errors = {
    400: '接口拒绝了请求。请核对接口格式、Base URL 和模型名称。',
    401: '鉴权失败，请检查 API Key。',
    402: '模型服务账户余额不足，请检查可用额度。',
    403: '没有访问权限，请检查调用权限和允许的网页来源。',
    404: '找不到模型或接口，请核对模型 ID 和 API 地址。',
    422: '服务商无法处理提交的参数，请核对所选模型支持的接口格式。',
    429: '调用过于频繁或额度不足，请稍后再试。',
  }
  return fail(errors[status] || '模型服务暂不可用，请稍后再试。')
}

const shortcuts = channels.filter((r) => r.digit)
function limits(r) {
  return r.key + '=' + r.title + '[' + r.min + ',' + r.max + ']' + r.unit
}
function systemPrompt(pose) {
  const current = Object.fromEntries(
    Object.entries(pose.joints ?? pose).filter(
      ([k, v]) => joints.has(k) && Number.isFinite(v) && v,
    ),
  )
  const skeleton = [...byBone]
    .map(([bone, rows]) => {
      const parent = pose.parents?.[bone]
      return (parent ? '(' + parent + ') ' : '') + rows.map(limits).join(' ')
    })
    .join('\n')
  return [
    motionSkill,
    '可用标记名 ' + landmarkNames.join(' '),
    '实际骨架。括号为父骨骼，等号左侧为完整键名，方括号为闭区间，数值不带单位。',
    skeleton,
    '手指联动 ' + shortcuts.map(limits).join(' '),
    '本轮起始关节，未列出为 0。' + JSON.stringify(current),
    ...(pose.spatial
      ? [
          '当前世界状态。points 为部分标记坐标，reach 中 arm、leg 是到指尖、足尖的链长上界。support 为有效支撑，contacts 每项为末端、模式和可选剩余秒数，unmet 为未满足项，errors 中 m、deg、slip 分别为位置误差、朝向误差和滑移米数。',
          JSON.stringify(pose.spatial),
        ]
      : []),
  ].join('\n')
}

export function parseReply(raw) {
  check(typeof raw === 'string')
  check(raw.length <= 131072, '模型回复过长，请减少关键帧或约束后重试。')
  const text = raw
    .trim()
    .replace(/^\x60{3}(?:json)?\s*/i, '')
    .replace(/\s*\x60{3}$/, '')
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new DialogueError('模型没有返回完整的 JSON，请重试或切换支持结构化输出的模型。')
  }
  return validatePlan(data)
}

export async function requestPlan(config, history, text, pose, signal, correction = '') {
  const { protocol, endpoint, key, model: configuredName } = prepareConnection(config)
  // Preserve the user's model name in the form and resolve provider aliases only on the wire.
  const model = resolveModel(endpoint, configuredName)
  const anthropic = protocol === 'anthropic'
  const official = endpoint === deepSeekEndpoint
  let system = systemPrompt(pose)
  // Only explicit retries include the local validator's diagnostic.
  if (correction)
    system +=
      '\n上一次生成的参数未通过校验。' + correction + ' 请检查所有关键帧后重新生成完整回复。'
  const messages = [...history.slice(-8), { role: 'user', content: text }]
  const body = { model, messages, stream: false }
  const headers = { 'Content-Type': 'application/json' }
  if (anthropic) {
    body.system = system
    body.max_tokens = 6144
    headers['anthropic-version'] = '2023-06-01'
    if (key) headers['x-api-key'] = key
    if (new URL(endpoint).origin === protocolBases.anthropic)
      headers['anthropic-dangerous-direct-browser-access'] = 'true'
  } else {
    messages.unshift({ role: 'system', content: system })
    if (key) headers.Authorization = 'Bearer ' + key
    // Compatible gateways may reject response_format. All replies are validated locally.
    if (official || new URL(endpoint).hostname === 'api.openai.com')
      body.response_format = { type: 'json_object' }
    if (official && model === deepSeekModel) body.thinking = { type: 'disabled' }
  }
  let response, payload
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
      cache: 'no-store',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    })
    if (response.ok) payload = await response.json()
  } catch {
    throw new DialogueError('连接失败，请检查接口地址、网络和浏览器跨域权限。')
  }
  if (!response.ok) throw await providerError(response, official)
  const choice = payload?.choices?.[0]
  const reason = anthropic ? payload?.stop_reason : choice?.finish_reason
  check(
    !['length', 'max_tokens', 'model_context_window_exceeded'].includes(reason),
    '模型回复未完成，已放弃本次动作。请减少步骤或换个模型。',
  )
  const raw = anthropic
    ? Array.isArray(payload?.content) &&
      payload.content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('')
    : choice?.message?.content
  check(
    typeof raw === 'string' && raw.trim(),
    '模型返回了空内容，未执行动作。请重试或检查接口格式。',
  )
  check(!key || !raw.includes(key), '回复包含密钥，已隐藏本次结果。')
  let plan
  try {
    plan = parseReply(raw)
  } catch (error) {
    if (error instanceof DialogueError) error.validation = true
    throw error
  }
  check(!key || !plan.reply.includes(key), '回复包含密钥，已隐藏本次结果。')
  return plan
}
