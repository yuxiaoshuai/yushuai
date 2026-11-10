<template>
  <section class="tank-page" aria-labelledby="tank-title" @contextmenu.prevent @selectstart.prevent>
    <header class="tank-heading">
      <h1 id="tank-title">坦克大战</h1>
      <RouterLink class="tank-back" to="/demo">返回案例</RouterLink>
    </header>
    <GameModeSelector v-if="mode === null" :game="game" @local="startLocal" @online="selectOnline" />
    <TankOnlineGame v-else-if="mode === 'online'" ref="onlineGame" :game="game" @exit="exitMode" />
    <div v-else ref="playArea" class="tank-play-area" tabindex="0" aria-label="坦克游戏操作区域" data-testid="tank-play-area">
      <TankHud v-if="!starting" :hud="hud" @pause="session?.pause()" @resume="session?.resume()" @restart="restart" @exit="exitMode" />
      <div class="tank-canvas-wrap">
        <canvas ref="canvas" data-testid="tank-canvas" width="960" height="640" aria-label="坦克战场，你是蓝色坦克">浏览器需要支持 Canvas 2D。</canvas>
        <p v-if="starting" class="canvas-loading" role="status">正在准备…</p>
      </div>
      <div ref="controls" class="tank-touch-controls" data-testid="tank-controls" aria-label="触屏控制">
        <div class="tank-directions">
          <button type="button" data-direction="up" aria-label="向上">↑</button>
          <button type="button" data-direction="left" aria-label="向左">←</button>
          <button type="button" data-direction="down" aria-label="向下">↓</button>
          <button type="button" data-direction="right" aria-label="向右">→</button>
        </div>
        <button type="button" data-fire class="tank-fire" aria-label="开火">开火</button>
      </div>
    </div>
    <p v-if="startError" class="tank-error" role="alert">{{ startError }}</p>
  </section>
</template>

<script setup>
import { nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from 'vue-router'
import { gameRegistry } from '../registry.js'
import { validateBotCount } from '../modeOptions.js'
import GameModeSelector from '../GameModeSelector.vue'
import TankOnlineGame from './TankOnlineGame.vue'
import TankHud from './TankHud.vue'

const route = useRoute()
const router = useRouter()
const game = gameRegistry['tank-battle']
const mode = ref(route.query.mode === 'online' ? 'online' : null)
const playArea = ref(null)
const canvas = ref(null)
const controls = ref(null)
const onlineGame = ref(null)
const starting = ref(false)
const startError = ref('')
const hud = shallowRef({ hp: 3, remainingSeconds: 180, status: 'playing', paused: false, humanPlayerId: 'player-human', result: null })
let session = null
let botCount = game.bots.default
let generation = 0

function destroyLocal() {
  generation += 1
  session?.dispose()
  session = null
  starting.value = false
}
async function startLocal(count) {
  if (starting.value) return
  botCount = validateBotCount(game, count)
  destroyLocal()
  const current = generation
  mode.value = 'local'
  startError.value = ''
  starting.value = true
  try {
    // The engine is only imported on local play; online or case lists need no simulation.
    const module = await import('./adapters/localGameSession.js')
    await nextTick()
    if (generation !== current || mode.value !== 'local') return
    session = module.createLocalGameSession({
      canvas: canvas.value, focusElement: playArea.value, controls: controls.value, botCount,
      onHud: next => { if (generation === current) hud.value = next },
    })
    starting.value = false
    session.start()
  } catch {
    if (generation !== current) return
    destroyLocal()
    mode.value = null
    startError.value = '暂时无法启动游戏，请重试。'
  }
}
function restart() { session?.restart({ botCount }) }
function selectOnline() {
  destroyLocal()
  mode.value = 'online'
  startError.value = ''
  router.replace({ query: { ...route.query, mode: 'online' } })
}
function exitMode() {
  destroyLocal()
  mode.value = null
  startError.value = ''
  if (route.query.mode) {
    const query = { ...route.query }
    delete query.mode
    router.replace({ query })
  }
}
// An accepted invite or the common room entry chooses the online mode explicitly.
watch(() => route.query.mode, next => {
  if (next === 'online' && mode.value !== 'online') {
    destroyLocal()
    mode.value = 'online'
    startError.value = ''
  }
})
onBeforeUnmount(destroyLocal)
onBeforeRouteLeave(() => mode.value === 'online' ? onlineGame.value?.leaveForNavigation() ?? true : true)
</script>

<style scoped>
.tank-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  color: var(--site-text, #fff);
  touch-action: manipulation;
  -webkit-user-select: none;
  user-select: none;
  -webkit-touch-callout: none;
}

.tank-heading {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 32px;
}

.tank-back {
  color: var(--site-accent, #40b4ff);
  font-size: 14px;
  text-decoration: none;
}

.tank-page h1 {
  margin: 0;
  color: var(--site-heading, #f5f7fb);
  font-size: 22px;
  line-height: 1.2;
}

.canvas-loading { position: absolute; top: 45%; width: 100%; margin: 0; color: #e6edf3; text-align: center; }
.tank-error { flex: 0 0 auto; margin: 0; color: var(--site-muted); font-size: 14px; }
@media (max-width: 560px) {
  .tank-heading { justify-content: flex-start; flex-wrap: wrap; gap: 2px 12px; min-height: 48px; }
  .tank-page h1 { font-size: 20px; }
}
@media (max-height: 500px) and (orientation: landscape) {
  .tank-page { gap: 6px; }
  .tank-heading { min-height: 34px; }
}

</style>

<style scoped src="./tankPlayArea.css"></style>
