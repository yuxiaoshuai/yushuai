<template>
  <section class="community-case" aria-label="园区三维展示">
    <div ref="sceneHost" class="community-scene" @pointerdown="closeTooltip" />

    <div v-if="loading || errorMessage" class="community-status" role="status" aria-live="polite">
      <template v-if="errorMessage">
        <p>{{ errorMessage }}</p>
        <button type="button" @click="initialize">重新加载</button>
      </template>
      <template v-else>
        <p>正在加载园区模型{{ progress ? ` ${progress}%` : '…' }}</p>
        <progress :value="progress || undefined" max="100" aria-label="园区模型加载进度" />
      </template>
    </div>

    <template v-if="ready">
      <aside v-if="floorModel" class="community-layers" aria-label="楼层选择">
        <span>{{ floorModel.name }}</span>
        <button
          v-for="layer in layers"
          :key="layer"
          type="button"
          :aria-pressed="currentLayer === layer"
          @click="changeLayer(layer)"
        >{{ layer }}</button>
        <button type="button" class="community-floor-back" @click="backToBuildings">返回楼栋</button>
      </aside>

      <aside v-if="notifications.length" class="community-notifications" aria-label="监测告警">
        <div class="community-notification-heading">
          <span>监测告警 · 演示数据</span>
          <button type="button" aria-label="关闭监测告警" @click="notifications = []">×</button>
        </div>
        <p v-for="(item, index) in notifications" :key="index">{{ item.message }}</p>
      </aside>

      <div
        v-if="tooltip?.show"
        class="community-tooltip"
        :style="tooltipPosition"
        role="dialog"
        aria-label="设备详情"
        @pointerdown.stop
      >
        <button type="button" class="community-tooltip-close" aria-label="关闭设备详情" @click="closeTooltip">×</button>
        <h3>{{ tooltip['楼栋'] }} · {{ tooltip['楼层'] }}</h3>
        <template v-if="tooltip.type === '摄像头'">
          <p>摄像头：{{ tooltip.name }}</p>
          <video v-if="tooltip['视频']" :key="tooltip['视频']" :src="tooltip['视频']" autoplay loop controls muted playsinline />
          <p v-else>暂无视频</p>
        </template>
        <template v-else>
          <p>房间号：{{ tooltip['房间号'] }}</p>
          <p v-if="tooltip.type === '电'">用电量：{{ tooltip['度数'] ?? '暂无数据' }} 度</p>
          <p v-else>用水量：{{ tooltip['度数'] ?? '暂无数据' }} 方</p>
        </template>
        <small>演示数据</small>
      </div>

      <div class="community-controls">
        <p class="community-hint">{{ modeHint }}</p>
        <nav aria-label="园区展示模式">
          <button
            v-for="item in modes"
            :key="item.key"
            type="button"
            :aria-pressed="activeMode === item.key"
            @click="selectMode(item.key)"
          >{{ item.label }}</button>
        </nav>
      </div>
    </template>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { CSS3DRenderer } from 'three/examples/jsm/renderers/CSS3DRenderer.js'
import ZThree from '../community/three/ZThree.js'
import { cssRender } from '../community/three/cssRender.js'
import { createReprocessing } from '../community/three/reprocessing.js'
import { loaderModel, destroyControlsGroup, resetModelState } from '../community/three/loaderModel.js'
import { loaderFloorManage, setModelLayer } from '../community/three/floorManage.js'
import { loaderParkElectricity } from '../community/three/parkElectricity.js'
import { loaderParkWater } from '../community/three/parkWater.js'
import '../community/styles/style.css'

defineProps({
  caseItem: { type: Object, required: true },
  lightOn: { type: Boolean, default: true },
  activeModel: { type: Object, default: null },
})

const sceneHost = ref(null)
const loading = ref(true)
const ready = ref(false)
const progress = ref(0)
const errorMessage = ref('')
const activeMode = ref('home')
const floorModel = shallowRef(null)
const layers = ref([])
const currentLayer = ref('全楼')
const tooltip = shallowRef(null)
const notifications = ref([])
const modes = [
  { key: 'home', label: '首页' },
  { key: 'floors', label: '楼层管理' },
  { key: 'electricity', label: '电力监测' },
  { key: 'water', label: '水力监测' },
]
const modeHint = computed(() => ({
  home: '拖动旋转 · 滚轮缩放',
  floors: floorModel.value ? '选择楼层，点击设备标记查看详情' : '点击楼栋标记进入楼层管理',
  electricity: '点击电表查看用电量 · 演示数据',
  water: '点击水管查看用水量 · 演示数据',
})[activeMode.value])
const tooltipPosition = computed(() => {
  const width = sceneHost.value?.clientWidth || 320
  const height = sceneHost.value?.clientHeight || 480
  return {
    left: `${Math.max(12, Math.min(tooltip.value?.x || 12, width - 332))}px`,
    top: `${Math.max(12, Math.min(tooltip.value?.y || 12, height - 330))}px`,
  }
})

let app = null
let unmounted = false
let loadAttempt = 0

function closeTooltip() {
  tooltip.value = null
}

function clearMode() {
  app.stopTransitions()
  app.destroyRaycaster('click')
  destroyControlsGroup(app)
  resetModelState(app)
  app.rayModel = []
  app.selectedObjects = []
  app.outlinePass.selectedObjects = app.selectedObjects
  floorModel.value = null
  layers.value = []
  currentLayer.value = '全楼'
  notifications.value = []
  closeTooltip()
}

function selectMode(mode) {
  if (!ready.value || !app || mode === activeMode.value) return
  clearMode()
  activeMode.value = mode
  if (mode === 'floors') loaderFloorManage(app)
  else if (mode === 'electricity') loaderParkElectricity(app)
  else if (mode === 'water') loaderParkWater(app)
  else app.flyTo({ position: app.cameraPosition, controls: app.controlsTarget })
}

function backToBuildings() {
  clearMode()
  loaderFloorManage(app)
}

function changeLayer(layer) {
  if (!floorModel.value || currentLayer.value === layer) return
  app.stopTransitions()
  closeTooltip()
  currentLayer.value = layer
  setModelLayer(app, floorModel.value, layer, layers.value)
}

async function initialize() {
  const attempt = ++loadAttempt
  app?.dispose()
  app = null
  loading.value = true
  ready.value = false
  progress.value = 0
  errorMessage.value = ''
  let instance
  try {
    instance = new ZThree(sceneHost.value)
    app = instance
    instance.initThree()
    instance.initOrbitControls()
    instance.initLight()
    instance.instance = new cssRender(CSS3DRenderer, instance)
    instance.cssRenderer = instance.instance.cssRenderer
    createReprocessing(instance)
    instance.events.on('changeFloorUI', (payload) => {
      floorModel.value = payload.model
      currentLayer.value = '全楼'
      layers.value = ['全楼', ...payload.model.children
        .map((child) => child.name)
        .filter((name) => /^\d+F/.test(name))
        .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))]
      closeTooltip()
    })
    instance.events.on('changeRoomTooltip', (payload) => { tooltip.value = payload })
    instance.events.on('changeTooltip', (payload) => { tooltip.value = payload })
    instance.events.on('notification', (payload) => {
      if (notifications.value.length < 6) notifications.value.push(payload)
    })
    await loaderModel(instance, (event) => {
      if (!unmounted && attempt === loadAttempt && event.total) {
        progress.value = Math.round(event.loaded / event.total * 100)
      }
    })
    if (unmounted || attempt !== loadAttempt) return
    activeMode.value = 'home'
    instance.render((delta) => instance.renderFrame(delta))
    ready.value = true
  } catch (error) {
    instance?.dispose()
    if (unmounted || attempt !== loadAttempt) return
    app = null
    errorMessage.value = '园区加载失败，请检查模型资源或浏览器的 WebGL 支持后重试。'
    console.error('园区场景加载失败', error)
  } finally {
    if (!unmounted && attempt === loadAttempt) loading.value = false
  }
}

onMounted(initialize)
onBeforeUnmount(() => {
  unmounted = true
  loadAttempt += 1
  app?.dispose()
  app = null
})
</script>

<style scoped>
.community-case {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: #000;
  color: #fff;
}
.community-scene { position: absolute; inset: 0; }
.community-case button {
  font: inherit;
  color: inherit;
  cursor: pointer;
  border: 1px solid rgba(126, 203, 255, 0.35);
  background: rgba(12, 30, 55, 0.92);
  border-radius: 8px;
}
.community-case button:hover,
.community-case button[aria-pressed='true'] { background: #285782; border-color: #8cd5ff; }
.community-case button:focus-visible { outline: 2px solid #bde9ff; outline-offset: 3px; }
.community-controls {
  position: absolute;
  z-index: 3;
  bottom: 24px;
  left: 12px;
  right: 12px;
  display: grid;
  justify-items: center;
  gap: 10px;
  pointer-events: none;
}
.community-hint { font-size: 14px; color: #c7d7e8; text-shadow: 0 1px 5px #000; text-align: center; }
.community-controls nav {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  pointer-events: auto;
  padding: 8px;
  border-radius: 16px;
  background: rgba(0, 8, 20, 0.72);
  backdrop-filter: blur(8px);
}
.community-controls button { padding: 9px 18px; font-size: 16px; }
.community-status {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 18px;
  padding: 24px;
  background: #080e18;
  text-align: center;
}
.community-status button { padding: 8px 18px; }
.community-status progress { width: min(280px, 80%); accent-color: #5299d3; }
.community-layers {
  position: absolute;
  z-index: 4;
  right: 20px;
  top: 25%;
  max-height: 50%;
  overflow-y: auto;
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid #5299d3;
  border-radius: 10px;
  background: rgba(3, 18, 37, 0.9);
  text-align: center;
}
.community-layers button { padding: 6px 12px; }
.community-layers .community-floor-back { margin-top: 8px; font-size: 14px; }
.community-notifications {
  position: absolute;
  z-index: 4;
  top: 20px;
  right: 20px;
  width: min(320px, calc(100% - 40px));
  max-height: 36%;
  overflow-y: auto;
  padding: 12px 16px;
  border: 1px solid rgba(245, 184, 76, 0.55);
  border-radius: 10px;
  background: rgba(30, 21, 9, 0.92);
  color: #f6d7a0;
  font-size: 14px;
}
.community-notification-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.community-notification-heading button { font-size: 20px; line-height: 1; padding: 3px 7px; }
.community-notifications p { margin-top: 10px; }
.community-tooltip {
  position: absolute;
  z-index: 6;
  width: 320px;
  max-width: calc(100% - 24px);
  max-height: calc(100% - 24px);
  overflow: auto;
  padding: 18px;
  border: 1px solid #2294ff;
  border-radius: 8px;
  background: linear-gradient(to bottom, #081a30, #003678);
  box-shadow: inset 0 0 10px rgba(13, 150, 255, 0.5);
}
.community-tooltip h3 { font-size: 20px; margin: 0 24px 12px 0; }
.community-tooltip p { margin: 6px 0; font-size: 15px; }
.community-tooltip small { display: block; margin-top: 8px; color: #afd1e7; }
.community-tooltip video { display: block; width: 100%; margin-top: 10px; }
.community-tooltip .community-tooltip-close { position: absolute; right: 8px; top: 8px; padding: 0 7px; font-size: 20px; }
@media (max-width: 640px) {
  .community-controls { bottom: 12px; }
  .community-controls button { font-size: 14px; padding: 8px 10px; }
  .community-layers { right: 12px; padding: 8px; }
}
</style>
