<template>
  <div class="tank-online">
    <button v-if="!showGame" type="button" class="mode-back" data-testid="mode-back" :disabled="working" @click="exit">选择玩法</button>
    <div v-if="showGame" ref="playArea" class="tank-play-area" tabindex="0" aria-label="坦克游戏操作区域" data-testid="tank-play-area">
      <TankHud :hud="hud" network :pending="working" @restart="playAgain" @exit="exit" @claim="claim" />
      <div class="tank-canvas-wrap">
        <canvas ref="canvas" width="960" height="640" data-testid="tank-canvas" aria-label="联机坦克战场，白框标记自己">浏览器需要支持 Canvas 2D。</canvas>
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
    <RoomLobby v-else :game-id="game.gameId" />
    <p v-if="error" class="tank-error" role="status">{{ error }}</p>
  </div>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { acquireOnlineClient } from '../../online/browserClient.js'
import { onlineErrorMessage } from '../../online/ui/lobbyView.js'
import RoomLobby from '../../online/ui/RoomLobby.vue'
import TankHud from './TankHud.vue'

const props = defineProps({ game: { type: Object, required: true } })
const emit = defineEmits(['exit'])
const RESOURCE_LOAD_TIMEOUT_MS = 15000
const playArea = ref(null), canvas = ref(null), controls = ref(null)
const showGame = ref(false), working = ref(false), error = ref('')
const hud = shallowRef({ status: 'loading', hp: null, remainingSeconds: null, canControl: false, message: '正在准备…', result: null })
let lease = null, session = null, activeMatch = null, generation = 0, mounted = false
let starting = false, suppressedMatch = null
let deferredUnavailable = null
let resourceTimer = null, cancelResourceLoad = null
const stops = []
const room = () => lease?.client.lobby.roomStore.getState().room
const connected = () => lease?.client.store.getState().connectionStatus === 'open'

function stopResourceLoad() {
  if (resourceTimer !== null) window.clearTimeout(resourceTimer)
  resourceTimer = null
  const cancel = cancelResourceLoad
  cancelResourceLoad = null
  // import() itself cannot be aborted. Settle our wait and let the generation
  // check discard a module that the browser finishes downloading later.
  cancel?.()
}
function disposeGame() {
  generation += 1
  stopResourceLoad()
  session?.dispose()
  session = null; activeMatch = null; starting = false; showGame.value = false
  deferredUnavailable = null
}

function unavailable(failure) {
  if (working.value) { deferredUnavailable = failure; return }
  suppressedMatch = activeMatch?.matchId
  // A retained server result remains useful after the room's retention expires.
  if (hud.value.result) return
  error.value = failure.message || '房间已结束，请重新创建或接受邀请。'
  disposeGame()
}

function resourceUnavailable(message) {
  stopResourceLoad()
  starting = false
  suppressedMatch = activeMatch?.matchId
  // A normal leave may deliver room.left before its ACK. Keep that operation's
  // generation until perform() can decide success; never start another import.
  unavailable({ message })
}

async function reconcile() {
  if (!mounted || !lease || session) return
  const currentRoom = room(), self = lease.client.store.getState().self
  if (starting) {
    const stillMember = connected() && self?.playerId === activeMatch?.playerId
      && currentRoom?.roomId === activeMatch?.roomId && currentRoom?.matchId === activeMatch?.matchId
      && currentRoom.state !== 'closed' && currentRoom.members.some(member => member.playerId === self.playerId)
    if (!stillMember) {
      resourceUnavailable('房间或身份已变化，请在大厅重新加入。')
    }
    return
  }
  if (working.value || !connected()) return
  // URL/query data never supplies a seat, player identity or match context.
  if (!currentRoom || currentRoom.gameId !== props.game.gameId || !currentRoom.matchId
    || !['loading', 'playing', 'finished'].includes(currentRoom.state)
    || !currentRoom.members.some(member => member.playerId === self?.playerId)
    || currentRoom.matchId === suppressedMatch) return
  const current = ++generation
  activeMatch = { roomId: currentRoom.roomId, matchId: currentRoom.matchId, playerId: self.playerId, capacity: currentRoom.capacity }
  starting = true; showGame.value = true; error.value = ''
  hud.value = { status: 'loading', hp: null, remainingSeconds: null, canControl: currentRoom.selfControl.canControl, message: '正在准备…', result: null }
  try {
    const deadline = new Promise((resolve, reject) => {
      cancelResourceLoad = () => reject(Object.assign(new Error('Resource wait cancelled'), { code: 'RESOURCE_CANCELLED' }))
      resourceTimer = window.setTimeout(() => {
        resourceTimer = null
        reject(Object.assign(new Error('Resource load timeout'), { code: 'RESOURCE_TIMEOUT' }))
      }, RESOURCE_LOAD_TIMEOUT_MS)
    })
    const module = await Promise.race([import('./adapters/networkGameSession.js'), deadline])
    if (!mounted || current !== generation) return
    stopResourceLoad()
    await nextTick()
    if (!mounted || current !== generation) return
    // A leave/identity event may have arrived while the lazy resource loaded.
    const verified = room()
    if (!connected() || lease.client.store.getState().self?.playerId !== activeMatch.playerId
      || verified?.roomId !== activeMatch.roomId || verified?.matchId !== activeMatch.matchId || verified.state === 'closed') {
      resourceUnavailable('房间或身份已变化，请在大厅重新加入。'); return
    }
    session = module.createNetworkGameSession({
      canvas: canvas.value, focusElement: playArea.value, controls: controls.value,
      connection: lease.client, lobby: lease.client.lobby,
      onHud: value => { if (mounted && current === generation) hud.value = value },
      onUnavailable: failure => {
        if (!mounted || current !== generation) return
        unavailable(failure)
      },
    })
    starting = false
    session.start()
  } catch (failure) {
    if (!mounted || current !== generation) return
    if (failure?.code === 'RESOURCE_CANCELLED') return
    resourceUnavailable(failure?.code === 'RESOURCE_TIMEOUT' ? '游戏资源加载超时，请刷新页面后重新加入。' : '游戏资源未能就绪，请离开房间后重试。')
  }
}

async function perform(action, leaving = false) {
  if (!mounted || working.value || !lease) return false
  const current = generation
  const playerId = lease.client.store.getState().self?.playerId
  const sameIdentity = () => playerId && lease?.client.store.getState().self?.playerId === playerId
  let completed = false
  working.value = true; error.value = ''
  try { await action(); completed = Boolean(mounted && current === generation && sameIdentity()); return completed }
  catch (failure) { if (mounted && current === generation && sameIdentity()) error.value = onlineErrorMessage(failure); return false }
  finally {
    if (mounted) {
      working.value = false
      const failure = deferredUnavailable
      deferredUnavailable = null
      // room.left is expected during a successful leave. A failed leave or a
      // concurrent takeover must not swallow the room's terminal notification.
      if (failure && (!leaving || !completed) && current === generation) unavailable(failure)
    }
  }
}

async function leaveForNavigation() {
  if (working.value) return false
  const currentRoom = room()
  if (connected() && currentRoom?.state !== 'closed' && currentRoom?.selfControl.canControl) {
    session?.submitInput({ direction: 'none', fire: false })
    if (!await perform(() => lease.client.lobby.leaveRoom(), true)) return false
  }
  // A readonly tab cannot remove another tab's shared seat. Offline navigation
  // leaves authority to the server's grace window and never closes global online.
  disposeGame()
  return true
}
async function exit() { if (await leaveForNavigation()) emit('exit') }
async function claim() {
  await perform(async () => { await session?.claimControl(); playArea.value?.focus({ preventScroll: true }) })
}
async function playAgain() {
  if (!hud.value.result || !connected()) return
  const capacity = activeMatch?.capacity || props.game.players.max
  // Never replay another member's participation. A rematch starts in waiting;
  // fresh invitations and readiness produce a new server-issued matchId.
  const ok = await perform(async () => {
    const currentRoom = room()
    if (currentRoom && currentRoom.state !== 'closed') {
      if (!currentRoom.selfControl.canControl) throw { code: 'STALE_CONTROL' }
      await lease.client.lobby.leaveRoom()
    }
  }, true)
  if (!ok) return
  disposeGame(); suppressedMatch = null
  await perform(() => lease.client.lobby.createRoom(props.game.gameId, capacity))
}

onMounted(() => {
  mounted = true
  lease = acquireOnlineClient()
  stops.push(lease.client.lobby.roomStore.subscribe(reconcile), lease.client.store.subscribe(reconcile))
})
onBeforeUnmount(() => {
  mounted = false; stops.forEach(stop => stop()); disposeGame(); lease?.release()
})
defineExpose({ leaveForNavigation })
</script>

<style scoped>
.tank-online { display: flex; flex: 1; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; }
.mode-back { align-self: flex-start; flex: 0 0 auto; padding: 5px 0; margin: 0; border: 0; background: none; color: var(--site-accent); font: inherit; font-size: 14px; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--site-accent); outline-offset: 3px; }
.tank-error { flex: 0 0 auto; margin: 0; color: var(--site-muted); font-size: 14px; }
</style>

<style scoped src="./tankPlayArea.css"></style>
