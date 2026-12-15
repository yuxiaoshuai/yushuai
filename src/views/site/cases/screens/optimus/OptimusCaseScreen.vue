<template>
  <section
    class="optimus"
    :class="{ editing: panel, choosing: showMotions, chatting: chatOpen }"
    aria-label="人形机器人演示"
  >
    <div ref="host" class="stage" />
    <header>
      <h1>人形机器人</h1>
    </header>

    <div v-if="!ready" class="loading" role="status">
      <template v-if="error">
        <p>机器人加载失败</p>
        <small>{{ error }}</small>
        <button type="button" @click="initialize">重新加载</button>
      </template>
      <template v-else>
        <p>正在加载机器人 · {{ percent }}%</p>
        <progress max="100" :value="percent" aria-label="模型加载进度" />
      </template>
    </div>

    <RobotChat
      v-else
      ref="chat"
      :open="chatOpen"
      :performing="performing"
      :prepare="prepareChat"
      @perform="perform"
      @stop="stopTimeline"
      @toggle="toggleChat"
    />
    <aside v-if="ready" aria-label="机器人控制">
      <div class="panel animations">
        <button
          type="button"
          class="panel-title"
          :aria-expanded="showMotions"
          @click="toggleMotions"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="M10 8.5 15.5 12 10 15.5Z" />
          </svg>
          动画组合
          <svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        <div v-if="showMotions" class="modes" role="group" aria-label="选择动作">
          <button
            v-for="m in choices"
            :key="m.id"
            type="button"
            :aria-pressed="selected === m.id"
            @click="selectMotion(m)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path :d="icons[m.id]" /></svg>
            {{ m.name }}
          </button>
        </div>
        <div v-if="showMotions" class="tools">
          <button type="button" :aria-pressed="bonesOn" @click="toggleBones">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="6" cy="6" r="3" />
              <circle cx="18" cy="9" r="3" />
              <circle cx="10" cy="18" r="3" />
              <path d="m9 7 6 1M7 9l2 6m3 1 4-5" />
            </svg>
            {{ bonesOn ? '隐藏骨架' : '显示骨架' }}
          </button>
          <button type="button" @click="stand">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <circle cx="12" cy="4" r="2" />
              <path d="M5 11l4-3h6l4 3m-9-3v6l-2 7m6-13v6l2 7" />
            </svg>
            恢复站姿
          </button>
        </div>
      </div>
      <div class="panel joints">
        <button type="button" class="panel-title" :aria-expanded="panel" @click="togglePanel">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 4v4m10 2v4M7 16v4" />
          </svg>
          关节参数
          <svg class="arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        </button>
        <div v-if="panel" class="panel-body">
          <select
            class="mobile-group"
            aria-label="选择关节部位"
            :value="Math.max(0, opened)"
            @change="chooseGroup($event)"
          >
            <option v-for="(g, i) in groups" :key="g.name" :value="i">{{ g.name }}</option>
          </select>
          <div v-for="(g, i) of groups" :key="g.name" class="group">
            <button
              type="button"
              class="group-title"
              :aria-expanded="opened === i"
              @click="openGroup(i, $event)"
            >
              {{ g.name }}
              <svg class="arrow" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            <div
              v-if="Math.max(0, opened) === i"
              :class="{ folded: opened < 0 }"
              class="parameters"
            >
              <label v-for="r of g.rows" :key="r.key">
                <span>{{ r.title }}</span>
                <input
                  type="range"
                  :aria-label="g.name + ' ' + r.title"
                  :min="r.min"
                  :max="r.max"
                  :value="values[r.key]"
                  :style="bar(values[r.key], r.min, r.max)"
                  @pointerdown="pauseForEdit"
                  @input="adjust(r, $event.target.value)"
                />
                <output>{{ values[r.key] }}{{ r.unit }}</output>
              </label>
            </div>
          </div>
        </div>
      </div>
    </aside>
  </section>
</template>

<script setup>
import { nextTick, onActivated, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { createStage } from './scene.js'
import RobotChat from './RobotChat.vue'
import { createTimeline, readJoints } from './timeline.js'
import { groups, motions } from './motion.js'

const props = defineProps({
  caseItem: Object,
  lightOn: Boolean,
  modelUrl: {
    type: String,
    default: () => import.meta.env.BASE_URL + 'models/gltf/optimus-motion.glb',
  },
})
const choices = [...motions, { id: 'custom', name: '我的动作' }]
const icons = {
  custom: 'M12 3a3 3 0 1 0 0 6 3 3 0 1 0 0-6ZM4 20v-2a6 6 0 0 1 6-6h3m2 8 6-6-2-2-6 6-.5 2.5Z',
  all: 'M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM15 15l6 3-6 3z',
  wave: 'M6 12 4 8a1.5 1.5 0 0 1 3-1l2 4-2-7a1.5 1.5 0 0 1 3-1l2 7-1-6a1.5 1.5 0 0 1 3-.5l1 7V7a1.5 1.5 0 0 1 3 0l1 7a7 7 0 0 1-12 5l-5-5a1.5 1.5 0 0 1 2-2l3 2M18 2l3 2 1 3',
  squat: 'M14 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM10 8l-5 7h10l-4 6h5M9 10l5 1h7',
  grip: 'M4 13V7a2 2 0 0 1 4 0v4-6a2 2 0 0 1 4 0v6-6a2 2 0 0 1 4 0v6-4a2 2 0 0 1 4 0v7l-3 6H8l-1-3-4-5a1.5 1.5 0 0 1 2-2l4 3h4',
  march: 'M15 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM4 12l3-4 5-1 4 5h4M12 7l-3 7 5 2 2 5M9 14l-2 5-5 2',
}
const host = ref(null),
  ready = ref(false),
  percent = ref(0),
  error = ref('')
const chat = ref(null)
const chatOpen = ref(false)
const performing = ref(false)
let timeline
const selected = ref(null)
const showMotions = ref(false)
const panel = ref(false)
const opened = ref(0)
const bonesOn = ref(false)
const values = shallowRef({})
const frameTime = 1.25
let poses = []
let manualPose = null
let elapsed = 0
let duration = 0
let stage, rig, compact
let revision = 0
let refreshTime = 0

function bar(v, min, max) {
  return { '--progress': (100 * (v - min)) / (max - min) + '%' }
}
function refresh() {
  if (!rig || !panel.value || !groups[Math.max(0, opened.value)]) return
  values.value = Object.fromEntries(
    groups[Math.max(0, opened.value)].rows.map((r) => [r.key, rig.read(r)]),
  )
}
function chooseGroup(event) {
  opened.value = Number(event.target.value)
  event.target.parentElement.scrollTop = 0
  refresh()
}
function toggleChat() {
  chatOpen.value = !chatOpen.value
}
function stopTimeline() {
  const interrupted = timeline?.busy
  timeline?.clear()
  // Clear a suspended body when cancelling in flight. Grounded end poses
  // stay available to the model as the starting state of the next turn.
  if (interrupted && rig?.generated && rig.currentFrame()['root:ty'] > 0) {
    rig.neutral()
    stage.invalidate()
    refresh()
  }
  performing.value = false
}
function prepareChat() {
  stopTimeline()
  if (duration > 0 && selected.value !== 'custom') {
    rig.neutral()
    stage.invalidate()
    refresh()
  }
  duration = 0
  selected.value = null
  return { joints: readJoints(rig), parents: rig.parents, spatial: timeline.diagnostics.feedback() }
}
function perform(actions) {
  for (const action of actions) timeline.enqueue(action)
  performing.value = timeline.busy
}
function toggleMotions() {
  showMotions.value = !showMotions.value
  if (compact.matches && showMotions.value) panel.value = false
}
function togglePanel() {
  panel.value = !panel.value
  if (compact.matches && panel.value) showMotions.value = false
  if (opened.value < 0) opened.value = 0
  refresh()
}
function onLayoutChange() {
  if (compact.matches && panel.value) showMotions.value = false
}
function pauseForEdit() {
  chat.value?.interrupt()
  duration = 0
  refresh()
}
function openGroup(i, event) {
  const button = event.currentTarget
  opened.value = opened.value === i ? -1 : i
  refresh()
  if (opened.value >= 0)
    nextTick(() => {
      button.parentElement.scrollIntoView({ block: 'nearest' })
    })
}
function pose() {
  if (selected.value === 'custom') {
    const k = elapsed / frameTime
    const i = Math.floor(k) % poses.length
    rig.blend(poses[i], poses[(i + 1) % poses.length], k - Math.floor(k))
  } else rig.sample(selected.value, elapsed)
}
function tick(dt) {
  if (!ready.value) return false
  chat.value?.tick(dt)
  if (timeline.busy) {
    const dirty = timeline.tick(dt)
    if (!timeline.busy) {
      performing.value = false
      chat.value?.completed(timeline.diagnostics.keys)
      refresh()
      return dirty
    }
    if (!dirty) return false
  } else if (duration) {
    elapsed = (elapsed + dt) % duration
    pose()
  } else return false
  refreshTime += dt
  if (refreshTime > 1 / 24) {
    refresh()
    refreshTime = 0
  }
  return true
}
function selectMotion(motion) {
  chat.value?.interrupt()
  selected.value = motion.id
  elapsed = 0
  if (motion.id === 'custom' && !poses.length) {
    duration = 0
    if (manualPose) rig.blend(manualPose, manualPose, 0)
    else manualPose = rig.snapshot()
    if (!panel.value) togglePanel()
  } else {
    duration = motion.duration ?? poses.length * frameTime
    pose()
    if (poses.length === 1 && motion.id === 'custom') duration = 0
  }
  stage.invalidate()
  refresh()
}
function adjust(row, v) {
  chat.value?.interrupt()
  duration = 0
  rig.adjust(row, v)
  timeline.diagnostics.reset()
  selected.value = 'custom'
  if (!poses.length) manualPose = rig.snapshot()
  stage.invalidate()
  refresh()
}
function stand() {
  chat.value?.interrupt()
  elapsed = duration = 0
  selected.value = null
  rig.neutral()
  stage.invalidate()
  refresh()
}
// Both Vue and browser history can bring back the same mounted scene.
function resetView() {
  showMotions.value = false
  if (ready.value) stand()
}
function onPageShow(event) {
  if (event.persisted) resetView()
}
function toggleBones() {
  bonesOn.value = !bonesOn.value
  stage.showBones(bonesOn.value)
}
function loadPoses() {
  // Keep previously authored sequences playable without modifying browser storage.
  try {
    return rig.restore(localStorage.getItem('yushuai.optimus.poses.v1') || '[]')
  } catch {
    return []
  }
}
async function initialize() {
  const id = ++revision
  stage?.dispose()
  rig = null
  error.value = ''
  percent.value = 0
  ready.value = false
  function fail(e) {
    if (id !== revision) return
    revision++
    stage?.dispose()
    stage = null
    ready.value = false
    error.value = e.message || '请检查浏览器的 WebGL 支持'
  }
  try {
    stage = createStage(host.value, { tick, onError: fail })
    const loaded = await stage.load(props.modelUrl, (v) => {
      if (id === revision) percent.value = v
    })
    if (id !== revision) return
    rig = loaded
    timeline = createTimeline(rig)
    performing.value = false
    ready.value = true
    poses = loadPoses()
    stage.showBones(bonesOn.value)
    resetView()
  } catch (e) {
    fail(e)
  }
}
onActivated(resetView)
onMounted(() => {
  compact = window.matchMedia('(max-width: 739px), (max-height: 540px)')
  chatOpen.value = !window.matchMedia('(max-width: 1079px), (max-height: 540px)').matches
  compact.addEventListener('change', onLayoutChange)
  window.addEventListener('pageshow', onPageShow)
  panel.value = !compact.matches && host.value.clientWidth >= 980
  initialize()
})
onBeforeUnmount(() => {
  revision++
  compact?.removeEventListener('change', onLayoutChange)
  window.removeEventListener('pageshow', onPageShow)
  stage?.dispose()
})
</script>

<style scoped src="./optimus.css"></style>
