<template>
  <section
    class="talk"
    :class="{ collapsed: !open, configuring: settings && open }"
    aria-label="动作对话"
  >
    <div class="talk-head">
      <button
        type="button"
        class="talk-title"
        aria-label="动作对话"
        title="动作对话"
        :aria-expanded="open"
        @click="emit('toggle')"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M7 18H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-6l-5 3z"
          />
          <path d="M7 10h1m3.5 0h1m3.5 0h1" />
        </svg>
        <span>动作对话</span>
      </button>
      <button
        v-if="open"
        type="button"
        class="talk-settings"
        :disabled="configBusy"
        aria-label="模型设置"
        :aria-expanded="settings"
        :title="settings ? '返回对话' : '模型设置'"
        @click="toggleSettings"
      >
        <span>{{ settings ? '返回对话' : modeLabel }}</span>
        <svg v-if="!settings" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path
            d="m10 2-.6 2.4-2 .9-2.2-1-2 3.6 1.7 1.7V12l-1.7 1.7 2 3.6 2.2-.6 2 1.1L10 21h4l.6-3.2 2-1.1 2.2.6 2-3.6-1.7-1.7V9.6l1.7-1.7-2-3.6-2.2 1-2-.9L14 2Z"
          />
        </svg>
      </button>
    </div>
    <template v-if="open && !restoring">
      <form v-if="settings" class="config" autocomplete="off" @submit.prevent="applyConfig">
        <label
          >模型设置
          <select
            :disabled="configBusy"
            :value="protocol"
            @change="changeProtocol($event.target.value)"
          >
            <option value="openai">OpenAI</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </label>
        <label
          >Base URL<input
            :disabled="configBusy"
            v-model.trim="base"
            type="url"
            :placeholder="protocolBases[protocol]"
            @input="eraseDraftKey"
            required
            spellcheck="false"
            autocomplete="off"
        /></label>
        <label
          >模型名称<input
            :disabled="configBusy"
            v-model.trim="model"
            required
            maxlength="128"
            placeholder="服务商提供的模型 ID"
            autocomplete="off"
            spellcheck="false"
        /></label>
        <label
          >API Key<input
            ref="keyInput"
            :disabled="configBusy"
            type="password"
            autocomplete="new-password"
            :placeholder="reuseKey ? '已配置，留空沿用' : '输入 API Key'"
            maxlength="1024"
        /></label>
        <p v-if="configError || storageError" role="alert" class="failure">
          {{ configError || storageError }}
        </p>
        <div class="config-buttons">
          <button
            v-if="mode || storageError"
            type="button"
            :disabled="configBusy"
            @click="disconnect"
          >
            清除模型配置
          </button>
          <button type="submit" class="apply" :disabled="configBusy">应用设置</button>
        </div>
      </form>
      <template v-else>
        <div
          class="transcript"
          :class="{ empty: !turns.length }"
          ref="log"
          role="log"
          aria-label="对话记录"
          aria-live="polite"
        >
          <div v-if="!turns.length" class="welcome">
            <small v-if="storageError" class="failure" role="alert">{{ storageError }}</small>
            <p>{{ mode ? '你好！想让我做什么动作？' : '连接大模型，开始动作对话' }}</p>
            <small>{{
              mode
                ? '描述动作和顺序，回复后可查看每帧的骨骼参数。'
                : '模型会根据你的描述和当前姿态生成动作。'
            }}</small>
            <button
              v-if="!mode"
              :disabled="configBusy"
              type="button"
              class="connect"
              @click="toggleSettings"
            >
              配置大模型
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6" /></svg>
            </button>
          </div>
          <div v-for="turn in turns" :key="turn.id" class="turn">
            <div class="mine">{{ turn.text }}</div>
            <template v-if="turn.error">
              <div class="failure" role="alert">{{ turn.error }}</div>
              <button
                v-if="turn === turns.at(-1)"
                type="button"
                class="retry"
                @click="send(turn.text, turn)"
              >
                重试
              </button>
            </template>
            <div v-else-if="turn.waiting" class="pending">正在思考<span>…</span></div>
            <template v-else>
              <div v-if="turn.reply" class="reply">{{ turn.reply }}</div>
              <small v-if="turn.stopped">已停止</small>
              <small v-else-if="turn.approximation">{{ turn.approximation }}</small>
              <details
                v-if="turn.plan?.actions.length"
                :open="turn.expanded"
                @toggle="toggleFrames($event, turn)"
              >
                <summary>骨骼参数 · {{ turn.plan.actions.length }} 帧</summary>
                <small v-if="turn.expanded"
                  >以下是模型目标值，播放时会根据受力和接触情况调整。</small
                >
                <ol v-if="turn.expanded">
                  <li v-for="(step, i) in turn.plan.actions" :key="i">
                    <div class="frame">
                      <span>第 {{ i + 1 }} 帧</span>
                      <span v-if="step.type !== 'pose'">{{
                        step.type === 'stand' ? '恢复站姿' : '保持'
                      }}</span>
                      <span>{{ step.duration }} 秒</span>
                    </div>
                    <div
                      v-for="goal in [...(step.targets || []), ...(step.contacts || [])]"
                      :key="goal.effector + (goal.mode || '')"
                    >
                      <code>{{ goal.effector }}</code> {{ goal.mode || '→' }}
                      {{ goal.target ?? goal.orientation }}
                    </div>
                    <small v-if="step.support?.length">支撑 {{ step.support.join('、') }}</small>
                    <dl v-if="step.joints">
                      <div v-for="(value, key) in step.joints" :key="key">
                        <dt>
                          {{ joints.get(key).title }} <code>{{ key }}</code>
                        </dt>
                        <dd>{{ value }}{{ joints.get(key).unit }}</dd>
                      </div>
                    </dl>
                  </li>
                </ol>
              </details>
            </template>
          </div>
        </div>
        <div class="compose">
          <div class="compose-row">
            <button
              v-if="turns.length"
              type="button"
              class="erase"
              aria-label="清空对话"
              title="清空对话"
              @click="clearChat"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7" />
              </svg>
            </button>
            <textarea
              v-model="input"
              aria-label="对话输入"
              rows="2"
              maxlength="600"
              placeholder="输入一句话…"
              @keydown.enter.exact="onEnter"
            ></textarea>
            <button
              v-if="active"
              type="button"
              class="submit stop"
              aria-label="停止回复和动作"
              title="停止回复和动作"
              @click="interrupt"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
              </svg>
            </button>
            <button
              v-else
              type="button"
              class="submit"
              aria-label="发送"
              :title="mode ? '发送' : '先配置大模型，保留当前输入'"
              :disabled="configBusy || !input.trim()"
              @click="send(input)"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5m-6 6 6-6 6 6" /></svg>
            </button>
          </div>
        </div>
      </template>
    </template>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { DialogueError, joints, prepareConnection, protocolBases, requestPlan } from './dialogue.js'
import { clearModelConfig, loadModelConfig, saveModelConfig } from './modelConfig.js'

const props = defineProps({
  open: Boolean,
  performing: Boolean,
  prepare: { type: Function, required: true },
})
const emit = defineEmits(['toggle', 'perform', 'stop'])
const log = ref(null),
  keyInput = ref(null)
const input = ref(''),
  turns = ref([]),
  pending = ref(false),
  typing = ref(false)
const active = computed(() => pending.value || typing.value || props.performing)
const settings = ref(false),
  protocol = ref('openai'),
  base = ref(''),
  model = ref(''),
  configError = ref('')
const mode = ref(''),
  reuseKey = ref(false)
const modeLabel = computed(
  () => ({ openai: 'OpenAI', anthropic: 'Anthropic' })[mode.value] || '未配置',
)
const restoring = ref(true)
const writing = ref(false)
const configBusy = computed(() => restoring.value || writing.value)
const storageError = ref('')
// Keep the unmasked credential out of reactive state. Only applied settings are saved.
let channel,
  disposed = false,
  restoreId = 0
let connection = null,
  request = null,
  sequence = 0,
  animation = null

function scrollToEnd() {
  nextTick(() => {
    if (log.value) log.value.scrollTop = log.value.scrollHeight
  })
}
function toggleFrames(event, turn) {
  const panel = event.currentTarget
  turn.expanded = panel.open
  if (panel.open)
    nextTick(() => {
      const box = log.value
      if (box?.contains(panel)) {
        box.scrollTop += panel.getBoundingClientRect().top - box.getBoundingClientRect().top - 8
      }
    })
}
watch(
  () => props.open,
  (open) => {
    if (!open) settings.value = false
    else scrollToEnd()
  },
)
function eraseDraftKey() {
  if (keyInput.value) keyInput.value.value = ''
  reuseKey.value = false
}
function changeProtocol(value) {
  eraseDraftKey()
  protocol.value = value
  configError.value = ''
  const current = connection?.protocol === value ? connection : null
  base.value = current?.base ?? protocolBases[value]
  model.value = current?.model ?? ''
  reuseKey.value = !!current?.key
}
function toggleSettings() {
  if (configBusy.value) return
  settings.value = !settings.value
  if (settings.value) changeProtocol(mode.value || 'openai')
  else {
    eraseDraftKey()
    scrollToEnd()
  }
}
function forgetConnection() {
  ++restoreId
  restoring.value = false
  clearChat()
  connection = null
  mode.value = ''
  storageError.value = ''
  changeProtocol('openai')
  settings.value = false
}

async function restoreConnection() {
  const id = ++restoreId
  restoring.value = true
  try {
    const saved = await loadModelConfig()
    if (disposed || id !== restoreId) return
    if (
      connection &&
      (connection.endpoint !== saved?.endpoint ||
        connection.model !== saved?.model ||
        connection.key !== saved?.key)
    )
      clearChat()
    connection = saved
    mode.value = saved?.protocol ?? ''
    storageError.value = ''
    if (settings.value) changeProtocol(mode.value || 'openai')
  } catch {
    if (disposed || id !== restoreId) return
    storageError.value = '无法读取本地模型配置，请检查浏览器的存储权限或重新配置。'
  } finally {
    if (id === restoreId) restoring.value = false
  }
}

function onPageShow(event) {
  if (event.persisted && !writing.value) restoreConnection()
}
onMounted(() => {
  // Notify other open tabs about removal without sending any credentials.
  try {
    channel = new BroadcastChannel('yushuai.optimus.config')
    channel.onmessage = ({ data }) => {
      if (data === 'cleared') forgetConnection()
    }
  } catch {
    // Some embedded browsers disable cross-tab messaging independently of IndexedDB.
  }
  window.addEventListener('pageshow', onPageShow)
  restoreConnection()
})

async function disconnect() {
  if (configBusy.value) return
  writing.value = true
  try {
    await clearModelConfig()
    if (!disposed) {
      forgetConnection()
      channel?.postMessage('cleared')
    }
  } catch {
    if (!disposed) {
      forgetConnection()
      storageError.value = '已断开当前页面，但未能清除本地记录。请检查存储权限后重试。'
    }
  } finally {
    writing.value = false
  }
}

async function applyConfig() {
  if (configBusy.value) return
  let next
  try {
    const reuse =
      reuseKey.value && connection?.protocol === protocol.value && connection.base === base.value
    next = prepareConnection({
      protocol: protocol.value,
      base: base.value,
      model: model.value,
      key: keyInput.value.value.trim() || (reuse ? connection.key : ''),
    })
  } catch (e) {
    configError.value = e instanceof DialogueError ? e.message : '配置无效，请核对后再试。'
    return
  }
  writing.value = true
  try {
    await saveModelConfig(next)
    storageError.value = ''
  } catch {
    storageError.value = '未能保存到浏览器，本次配置仅在当前页面可用。'
  } finally {
    writing.value = false
  }
  if (disposed) return
  // Applying settings never sends a request. Keep an unsent first message.
  if (connection) clearChat()
  connection = next
  mode.value = next.protocol
  eraseDraftKey()
  settings.value = false
}
function interrupt() {
  request?.abort()
  request = null
  animation = null
  if (active.value) {
    const turn = turns.value.at(-1)
    if (turn) {
      turn.waiting = false
      turn.stopped = true
    }
  }
  pending.value = typing.value = false
  emit('stop')
}
function clearChat() {
  interrupt()
  turns.value = []
  input.value = ''
}
function onEnter(event) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  if (input.value.trim()) send(input.value)
}
function playReply(turn, plan) {
  turn.plan = plan
  const letters = Array.from(plan.reply)
  const duration = Math.min(
    5,
    Math.max(0.45, letters.length * 0.055, Math.min(plan.seconds, letters.length * 0.12)),
  )
  animation = { turn, letters, duration, elapsed: 0 }
  typing.value = true
  emit('perform', plan.actions)
}
function recentHistory() {
  // Prefer recent motion data. If an older sequence is very large, retain the
  // conversation text without cutting JSON or inventing intermediate frames.
  const completed = turns.value.filter((t) => t.plan && !t.stopped).slice(-4)
  const messages = []
  let remaining = 6000
  for (const turn of completed.reverse()) {
    const { reply, actions } = turn.plan
    const response = JSON.stringify({ reply, actions })
    const include = response.length <= remaining
    if (include) remaining -= response.length
    messages.unshift(
      { role: 'user', content: turn.text },
      { role: 'assistant', content: include ? response : JSON.stringify({ reply }) },
    )
  }
  return messages
}
async function send(message, retry) {
  const text = message.trim()
  if (!text || configBusy.value) return
  if (!connection) {
    toggleSettings()
    return
  }
  if (retry && (retry !== turns.value.at(-1) || !retry.error)) return
  if (active.value) interrupt()
  const history = recentHistory()
  if (retry) turns.value.pop()
  else input.value = ''
  turns.value.push({ id: ++sequence, text, waiting: true, reply: '' })
  if (turns.value.length > 24) turns.value.shift()
  const turn = turns.value.at(-1)
  scrollToEnd()
  const controller = new AbortController()
  request = controller
  pending.value = true
  const timeout = setTimeout(() => controller.abort(), 150000)
  try {
    const plan = await requestPlan(
      connection,
      history,
      text,
      props.prepare(),
      controller.signal,
      retry?.correction,
    )
    if (request !== controller) return
    if (controller.signal.aborted) throw new DialogueError('等待模型回复超时，请重试。')
    playReply(turn, plan)
  } catch (e) {
    if (request !== controller) return
    if (e instanceof DialogueError && e.validation) turn.correction = e.message
    turn.error = controller.signal.aborted
      ? '等待模型回复超时，请重试。'
      : e instanceof DialogueError
        ? e.message
        : '本次对话失败，请重试。'
  } finally {
    clearTimeout(timeout)
    if (request === controller) {
      pending.value = false
      request = null
      turn.waiting = false
      scrollToEnd()
    }
  }
}
// Share the scene clock so text and movements start together, even on a slow device.
function tick(dt) {
  if (!animation) return
  const a = animation
  a.elapsed += dt
  const length = Math.ceil((a.letters.length * a.elapsed) / a.duration)
  const reply = a.letters.slice(0, length).join('')
  if (reply !== a.turn.reply) {
    a.turn.reply = reply
    if (!a.turn.expanded) scrollToEnd()
  }
  if (length >= a.letters.length) {
    animation = null
    typing.value = false
  }
}
onBeforeUnmount(() => {
  disposed = true
  channel?.close()
  window.removeEventListener('pageshow', onPageShow)
  request?.abort()
  request = connection = animation = null
})
function completed(keys) {
  const turn = turns.value.at(-1)
  if (!turn?.plan || turn.stopped) return
  const errors = keys.flatMap((key) => key.errors.filter((e) => !e.satisfied))
  if (errors.length) {
    const mm = Math.round(Math.max(...errors.map((e) => e.position)) * 1000)
    const angle = Math.round(Math.max(...errors.map((e) => e.angle)))
    turn.approximation =
      '部分目标只能近似完成，最大偏差 ' +
      ([mm && mm + ' mm', angle && angle + '°'].filter(Boolean).join('、') || '不足 1 mm') +
      '。'
  } else if (keys.some((key) => key.unmet.length)) {
    turn.approximation = '部分姿态未能同时满足支撑、平衡或避碰要求。'
  }
}
defineExpose({ tick, interrupt, completed })
</script>

<style scoped>
.talk {
  position: absolute;
  left: var(--side);
  top: calc(var(--top) + 51px);
  width: clamp(278px, 23.5vw, 350px);
  max-height: calc(100% - 2 * var(--top) - 51px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: 13px;
  border: 1px solid #d6efff26;
  background: var(--panel);
  box-shadow: 0 12px 42px #0c131d30;
  backdrop-filter: blur(14px);
  font-size: 13px;
  color: var(--ink);
}
.talk * {
  box-sizing: border-box;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
}
button {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  border: 0;
  background: transparent;
  border-radius: 7px;
  white-space: nowrap;
  padding: 0;
  transition: background-color 0.15s;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
button:not(:disabled):hover {
  background-color: #e7f6ff18;
  color: white;
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible,
select:focus-visible,
summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.75;
  stroke-linejoin: round;
  stroke-linecap: round;
  flex: none;
}
.talk-head {
  display: flex;
  align-items: center;
  gap: 3px;
  flex: none;
  min-height: 45px;
  padding: 0 9px 0 12px;
  border-bottom: 1px solid var(--line);
}
.talk-title {
  font-size: 14px;
  font-weight: 600;
  gap: 8px;
  margin-right: auto;
  min-height: 34px;
  padding: 0 4px;
}
.talk-title svg {
  color: var(--accent);
  width: 19px;
  height: 19px;
}
.talk-settings {
  color: var(--muted);
  font-size: 12px;
  min-height: 30px;
  padding: 0 5px;
}
.talk-settings svg {
  width: 16px;
}
.collapsed {
  width: auto;
}
.collapsed .talk-head {
  border: 0;
  padding: 0 9px;
}
.transcript,
.config {
  overflow: auto;
  min-height: 0;
  scrollbar-width: thin;
  scrollbar-color: #ffffff38 transparent;
  overscroll-behavior: contain;
}
.transcript {
  height: clamp(235px, 34vh, 380px);
  padding: 17px 15px;
  display: flex;
  flex-direction: column;
  gap: 15px;
  user-select: text;
  line-height: 1.65;
}
.transcript.empty {
  height: auto;
  min-height: min(145px, 22dvh);
}
.welcome {
  margin: auto 0;
  display: grid;
  gap: 6px;
  flex: none;
}
.welcome p {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
}
.welcome svg {
  width: 14px;
  height: 14px;
  color: var(--accent);
}
.connect {
  justify-self: start;
  margin-top: 5px;
}
.turn {
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow-wrap: anywhere;
  flex: none;
}
.mine,
.reply {
  white-space: pre-wrap;
  max-width: 94%;
}
.mine {
  align-self: flex-end;
  padding: 7px 12px;
  border-radius: 11px 11px 2px 11px;
  background: #85dbff24;
  color: #d7f2ff;
}
.reply {
  align-self: flex-start;
}
small,
.pending,
details {
  font-size: 12px;
  color: var(--muted);
}
summary {
  color: var(--accent);
  cursor: pointer;
  width: fit-content;
  padding: 2px 0;
}
ol {
  list-style: none;
  padding: 0;
  margin: 0;
}
li {
  margin-top: 7px;
  background: #0a111c78;
  padding: 7px 9px;
  border-radius: 8px;
  font-variant-numeric: tabular-nums;
}
.frame,
dl > div {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}
.frame {
  color: var(--ink);
  font-weight: 500;
}
dl {
  margin: 5px 0 0;
  padding-top: 4px;
  border-top: 1px solid var(--line);
}
dt {
  display: flex;
  flex-wrap: wrap;
  gap: 0 6px;
}
code {
  color: #dfeaf6;
  font-family: Consolas, monospace;
}
dd {
  margin: 0;
  color: var(--accent);
  text-align: right;
  max-width: 42%;
}
.retry,
.connect {
  align-self: flex-start;
  padding: 5px 8px;
  background: #85dbff15;
  color: var(--accent);
  font-size: 12px;
}
.failure {
  color: #ffbf9a;
  font-size: 12px;
}
.pending span {
  animation: pulse 1s alternate infinite;
}
@keyframes pulse {
  from {
    opacity: 0.2;
  }
  to {
    opacity: 1;
  }
}
.compose {
  padding: 0 11px 11px;
}
.compose-row {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  padding: 9px;
  background: #0a111c96;
  border-radius: 10px;
  border: 1px solid #a8ceef38;
}
.compose-row:focus-within {
  border-color: #85dbff9c;
}
textarea {
  flex: 1;
  resize: none;
  min-width: 0;
  line-height: 1.55;
  padding: 2px 3px;
  border: 0;
  outline: none;
  background: transparent;
  user-select: text;
}
textarea:focus-visible {
  outline: none;
}
textarea::placeholder,
input::placeholder {
  color: #9aaabb;
}
.submit,
.apply {
  color: #0e2333;
  background: var(--accent);
  font-weight: 600;
}
.submit {
  width: 31px;
  height: 31px;
  flex: none;
  border-radius: 8px;
}
.submit svg {
  stroke-width: 2.2;
  width: 19px;
  height: 19px;
}
.submit:not(:disabled):hover,
.apply:not(:disabled):hover {
  background: #bdefff;
  color: #0e2333;
}
.erase {
  width: 22px;
  height: 31px;
  color: var(--muted);
}
.config {
  display: flex;
  flex-direction: column;
  gap: 13px;
  padding: 16px 15px;
}
.config label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  font-size: 12px;
  color: #d5e0ee;
}
.config input,
.config select {
  background: #0c141f;
  color: var(--ink);
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 7px;
  width: 100%;
  font-size: 13px;
  min-width: 0;
  user-select: text;
}
.config .failure {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
}
.config-buttons {
  display: flex;
  align-items: center;
  gap: 10px;
}
.config-buttons button {
  padding: 8px;
  flex: 1;
  font-size: 13px;
}
@media (max-width: 1079px) {
  .talk {
    width: min(300px, calc(100% - 28px));
  }
  .collapsed {
    width: auto;
  }
}
@media (max-width: 739px) and (min-height: 501px) {
  .talk {
    top: auto;
    bottom: calc(14px + env(safe-area-inset-bottom));
    width: calc(100% - 28px);
    max-height: calc(100% - 105px);
  }
  .collapsed {
    top: 10px;
    left: 124px;
    bottom: auto;
    width: auto;
    max-height: 38px;
  }
  .collapsed .talk-head {
    padding: 0 5px;
    min-height: 34px;
  }
  .collapsed .talk-title {
    font-size: 12px;
    gap: 4px;
  }
  .collapsed .talk-title span {
    display: none;
  }
  @media (min-width: 375px) {
    .collapsed .talk-title span {
      display: inline;
    }
  }
  .talk-head {
    min-height: 40px;
  }
  .transcript {
    height: clamp(105px, 23dvh, 210px);
    padding: 10px 13px;
  }
  .welcome {
    gap: 4px;
  }
  .welcome p {
    font-size: 13px;
    margin-bottom: 1px;
  }
  .compose {
    padding: 0 9px 9px;
  }
  .compose-row {
    padding: 5px 7px;
  }
  textarea {
    height: 34px;
    padding: 6px 3px;
  }
}
@media (max-height: 500px) {
  .talk {
    top: calc(var(--top) + 30px);
    max-height: calc(100% - 50px);
    width: min(260px, 45vw);
  }
  .collapsed {
    width: auto;
  }
  .talk-head {
    min-height: 37px;
  }
  .transcript {
    padding: 8px 12px;
  }
  .compose {
    padding: 0 7px 7px;
  }
  .compose-row {
    padding: 4px;
  }
  textarea {
    height: 33px;
  }
}
</style>
