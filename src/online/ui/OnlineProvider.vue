<template>
  <aside v-if="visible" ref="root" class="online-provider" :data-status="state.connectionStatus">
    <button
      ref="toggle" class="online-toggle" type="button" aria-label="在线列表"
      aria-controls="online-panel" :aria-expanded="expanded" data-testid="online-toggle"
      @click="expanded = !expanded"
    >online · <span data-testid="online-status">{{ indicator }}</span><span v-if="pendingInvites.length" class="online-invite-count" aria-label="待处理邀请">{{ pendingInvites.length }}</span></button>
    <section v-if="expanded" id="online-panel" class="online-panel" data-testid="online-panel" aria-label="在线列表">
      <template v-if="state.hasSnapshot">
        <section v-if="pendingInvites.length" class="online-pending-invites" aria-label="待处理邀请">
          <h2>待处理邀请</h2>
          <button v-for="invite in pendingInvites" :key="invite.inviteId" type="button" class="online-pending-invite" data-testid="pending-invite" :data-invite-id="invite.inviteId" :disabled="inviteState.processingIds.length > 0" @click="openInvite(invite)">
            {{ invite.sender.displayName }} · {{ invite.gameTitle }}
          </button>
        </section>
        <button v-if="currentRoom" type="button" class="online-room-entry" data-testid="online-room-entry" @click="navigateRoom(currentRoom)">返回{{ currentRoom.gameTitle }}房间</button>
        <OnlinePlayerList :players="state.players" :self-player-id="state.self?.playerId" />
      </template>
      <template v-else>
        <p class="online-message" role="status">{{ connectionMessage }}</p>
        <button v-if="state.connectionStatus === 'closed' && state.error?.code !== 'ONLINE_DISABLED'" class="online-retry" type="button" @click="retry">重新连接</button>
      </template>
    </section>
    <InviteNotification v-if="activeNotification && lobby" :key="activeNotification.inviteId" :invite="activeNotification" :lobby="lobby" :connected="connected" :processing="inviteState.processingIds.includes(activeNotification.inviteId)" @accepted="navigateRoom" @closed="closeInvite" />
  </aside>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { acquireOnlineClient } from '../browserClient.js'
import { createOnlineStore } from '../store/onlineStore.js'
import OnlinePlayerList from './OnlinePlayerList.vue'
import InviteNotification from './InviteNotification.vue'

const props = defineProps({ games: { type: Object, default: () => ({}) } })
const router = useRouter()
const route = useRoute()
// Keep the shared connection alive when only the provider UI leaves the page.
const visible = computed(() => route.path === '/demo')

const state = shallowRef(createOnlineStore().getState())
const root = ref(null)
const toggle = ref(null)
const expanded = ref(false)
const lobby = shallowRef(null)
const inviteState = shallowRef({ incoming: [], outgoing: [], processingIds: [] })
const roomState = shallowRef({ room: null, loading: null })
const notifications = shallowRef([])
const serverTime = ref(null)
const connected = computed(() => state.value.connectionStatus === 'open' && Boolean(state.value.self))
const pendingInvites = computed(() => inviteState.value.incoming.filter(invite => invite.state === 'pending' && Number.isFinite(serverTime.value) && invite.expiresAt > serverTime.value))
const currentRoom = computed(() => roomState.value.room?.state !== 'closed' ? roomState.value.room : null)
const activeNotification = computed(() => {
  const first = notifications.value[0]
  if (!first) return null
  return inviteState.value.incoming.find(invite => invite.inviteId === first.inviteId) || { ...first, state: 'cancelled' }
})
const labels = { idle: '未连接', connecting: '连接中', reconnecting: '重连中', closed: '未连接', open: '同步中' }
const indicator = computed(() => state.value.error?.code === 'ONLINE_DISABLED' ? '未开放' : state.value.hasSnapshot ? state.value.players.length : labels[state.value.connectionStatus])
const connectionMessage = computed(() => {
  if (state.value.error?.code === 'ONLINE_DISABLED') return '联机暂未开放，仍可自己玩。'
  if (state.value.error?.code === 'AUTH_REQUIRED') return '登录状态已失效，请重新登录。'
  if (state.value.error?.code === 'NETWORK_OFFLINE') return '网络已断开，恢复后会重新连接。'
  if (state.value.error?.code === 'CAPACITY_REACHED') return '在线列表暂满，稍后重试。'
  return state.value.connectionStatus === 'closed' ? '暂时无法连接。' : `${labels[state.value.connectionStatus]}…`
})
let lease = null
let unsubscribe = null
let inviteExpiryTimer = null
const lobbySubscriptions = []

function refreshInviteClock() {
  window.clearTimeout(inviteExpiryTimer)
  if (!lobby.value) return
  serverTime.value = lobby.value.getServerTime()
  const deadlines = inviteState.value.incoming.filter(invite => invite.state === 'pending' && Number.isFinite(serverTime.value) && invite.expiresAt > serverTime.value).map(invite => invite.expiresAt)
  if (deadlines.length) inviteExpiryTimer = window.setTimeout(refreshInviteClock, Math.min(Math.min(...deadlines) - serverTime.value + 1, 2147483647))
}
function openInvite(invite) {
  refreshInviteClock()
  if (invite.state !== 'pending' || !Number.isFinite(serverTime.value) || invite.expiresAt <= serverTime.value || inviteState.value.processingIds.length) return
  notifications.value = [invite, ...notifications.value.filter(item => item.inviteId !== invite.inviteId)]
}
function enqueueInvite(invite) {
  if (visible.value && invite.state === 'pending' && !notifications.value.some(item => item.inviteId === invite.inviteId)) notifications.value = [...notifications.value, invite]
}
function closeInvite(inviteId) { notifications.value = notifications.value.filter(invite => invite.inviteId !== inviteId) }
function navigateRoom(room) {
  const confirmed = lobby.value?.roomStore.getState().room
  const path = props.games[room.gameId]?.routePath
  if (!connected.value || !path || confirmed?.roomId !== room.roomId || confirmed.state === 'closed'
    || !confirmed.members.some(member => member.playerId === state.value.self?.playerId)) return
  expanded.value = false
  router.push({ path, query: { mode: 'online' } })
}

function retry() { lease?.client.retry() }
function outside(event) { if (!root.value?.contains(event.target)) expanded.value = false }
function keydown(event) {
  if (event.key === 'Escape') { expanded.value = false; toggle.value?.focus() }
}
function removePopoverListeners() {
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', keydown)
}
watch(visible, (show) => {
  if (!show) {
    expanded.value = false
    notifications.value = []
  }
})
watch(expanded, (open) => {
  removePopoverListeners()
  if (open) {
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', keydown)
  }
})
onMounted(() => {
  lease = acquireOnlineClient()
  lobby.value = lease.client.lobby
  unsubscribe = lease.client.store.subscribe(next => {
    const changedIdentity = next.self?.playerId !== state.value.self?.playerId
    state.value = next
    // Presence resync does not invalidate an in-flight acceptance. Identity or
    // connection loss does; that old confirmation must never navigate a new user.
    if (changedIdentity || next.connectionStatus === 'closed' || next.connectionStatus === 'reconnecting') notifications.value = []
  })
  lobbySubscriptions.push(
    lobby.value.inviteStore.subscribe(next => { inviteState.value = next; refreshInviteClock() }),
    lobby.value.roomStore.subscribe(next => { roomState.value = next }),
    lobby.value.subscribeNotifications(enqueueInvite),
  )
})
onBeforeUnmount(() => {
  removePopoverListeners()
  unsubscribe?.()
  lobbySubscriptions.forEach(stop => stop())
  window.clearTimeout(inviteExpiryTimer)
  lease?.release()
})
</script>

<style scoped>
.online-provider {
  --online-background: #0f0f16;
  --online-border: #1f1f2e;
  --online-text: #e6edf3;
  --online-muted: rgba(230, 237, 243, 0.68);
  --online-accent: #40b4ff;
  position: fixed;
  right: max(18px, env(safe-area-inset-right));
  bottom: max(18px, env(safe-area-inset-bottom));
  z-index: 1001;
  color: var(--online-text);
  font-size: 13px;
}
:global(html:has(.site-layout.is-daytime) .online-provider) {
  --online-background: #fff;
  --online-border: #e1e5ed;
  --online-text: #1f2937;
  --online-muted: #667085;
  --online-accent: #087dbb;
}
.online-toggle, .online-panel {
  border: 1px solid var(--online-border);
  border-radius: 8px;
  background: var(--online-background);
}
.online-toggle {
  padding: 8px 12px;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.online-toggle:focus-visible, .online-retry:focus-visible {
  outline: 2px solid var(--online-accent);
  outline-offset: 3px;
}
.online-panel {
  position: absolute;
  right: 0;
  bottom: calc(100% + 8px);
  width: min(280px, calc(100vw - 36px));
  max-height: min(320px, 55vh);
  overflow-y: auto;
  padding: 12px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.12);
}
:global(html:has(.site-layout.is-game-screen) .online-provider) {
  top: 86px;
  right: clamp(16px, 6vw, 96px);
  bottom: auto;
}
:global(html:has(.site-layout.is-game-screen) .online-panel) {
  top: calc(100% + 8px);
  bottom: auto;
}
@media (max-height: 500px) and (orientation: landscape) {
  :global(html:has(.site-layout.is-game-screen) .online-provider) { top: 78px; }
}
.online-invite-count { margin-left: 8px; padding: 1px 5px; border-radius: 4px; background: var(--online-accent); color: var(--online-background); font-size: 11px; }
.online-pending-invites { padding-bottom: 10px; margin-bottom: 6px; border-bottom: 1px solid var(--online-border); }
.online-pending-invites h2 { margin: 0 0 6px; font-size: 13px; }
.online-pending-invite, .online-room-entry { display: block; padding: 6px 0; border: 0; color: var(--online-accent); background: transparent; font: inherit; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.online-room-entry { margin-bottom: 6px; }
.online-message { margin: 0; color: var(--online-muted); line-height: 1.6; }
.online-retry { margin-top: 10px; padding: 0; border: 0; background: none; color: var(--online-accent); font: inherit; cursor: pointer; }
</style>
