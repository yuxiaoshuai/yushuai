<template>
  <section class="room-lobby" data-testid="room-lobby" aria-label="联机房间">
    <template v-if="room">
      <div class="room-toolbar">
        <div class="room-heading">
          <h2>{{ room.gameTitle }}房间</h2>
          <span class="room-muted">{{ room.members.length }}/{{ room.capacity }} 人</span>
        </div>
        <div class="room-actions">
          <button v-if="room.state === 'waiting' && actions.canControl" type="button" data-testid="room-ready" :disabled="!actions.canReady" @click="setReady">{{ actions.member?.ready ? '取消准备' : '准备' }}</button>
          <button v-if="room.state === 'waiting' && actions.owner && actions.canControl" type="button" data-testid="room-invite" :disabled="!actions.canInvite" :aria-expanded="selecting" aria-controls="room-invite-list" @click="selecting = !selecting">邀请</button>
          <button v-if="room.state === 'waiting' && actions.owner && actions.canControl" type="button" data-testid="room-start" :disabled="!actions.canStart" @click="startRoom">开始</button>
          <button v-if="!room.selfControl.canControl" type="button" data-testid="room-claim-control" :disabled="!actions.canClaim" @click="claimControl">在此标签页操作</button>
          <button type="button" data-testid="room-leave" :disabled="!actions.canLeave" @click="leaveRoom">离开</button>
        </div>
      </div>
      <ul class="room-members" aria-label="房间成员">
        <li v-for="member in room.members" :key="member.playerId" :data-player-id="member.playerId" :data-owner="member.playerId === room.ownerPlayerId" :data-self="member.playerId === online.self?.playerId">
          <span class="room-member-name">{{ member.displayName }}</span>
          <span v-if="member.playerId === online.self?.playerId" class="room-muted">自己</span>
          <span v-if="member.playerId === room.ownerPlayerId" class="room-muted">房主</span>
          <span class="room-muted">{{ !member.connected ? '暂离' : member.ready ? '已准备' : '未准备' }}</span>
        </li>
      </ul>
      <p v-if="room.state !== 'waiting'" class="room-muted" role="status">{{ room.state === 'loading' ? '正在等待成员就绪…' : room.state === 'finished' ? '本局已结束。' : '对局正在进行。' }}</p>
      <p v-else-if="!connected" class="room-muted" role="status">连接恢复后可继续操作。</p>
      <p v-else-if="!actions.canControl" class="room-muted" role="status">房间由你的另一个标签页操作。</p>
      <section v-if="selecting && room.state === 'waiting' && actions.owner && actions.canControl" id="room-invite-list" class="room-invite-list" tabindex="0" aria-label="邀请在线访客">
        <OnlinePlayerList :players="online.hasSnapshot ? online.players : []" :self-player-id="online.self?.playerId" mode="select" :excluded-ids="room.members.map(member => member.playerId)" :pending-player-ids="outgoing.map(invite => invite.targetPlayerId)" :disabled="busy || !online.hasSnapshot || !actions.canInvite" @select="sendInvite" />
        <ul v-if="outgoing.length" class="room-outgoing" aria-label="已发送邀请">
          <li v-for="invite in outgoing" :key="invite.inviteId" :data-invite-id="invite.inviteId">
            <span class="room-member-name">{{ invite.target.displayName }}</span><span class="room-muted">待回应</span>
            <button type="button" data-testid="invite-cancel" :data-invite-id="invite.inviteId" :disabled="busy || inviteState.processingIds.includes(invite.inviteId)" @click="cancelInvite(invite)">取消</button>
          </li>
        </ul>
      </section>
    </template>
    <template v-else>
      <div class="room-actions">
        <label class="room-capacity">人数
          <select v-model.number="capacity" aria-label="房间人数" :disabled="busy"><option :value="2">2 人</option><option :value="3">3 人</option><option :value="4">4 人</option></select>
        </label>
        <button type="button" data-testid="room-create" :disabled="!connected || busy" @click="createRoom">创建房间</button>
      </div>
      <p v-if="closedMessage" class="room-muted">{{ closedMessage }}</p>
      <p v-if="!connected" class="room-muted" role="status">{{ online.error?.code === 'ONLINE_DISABLED' ? '联机暂未开放，请返回选择自己玩。' : online.connectionStatus === 'closed' ? '暂时无法连接，请从在线列表重试。' : '正在连接…' }}</p>
    </template>
    <p v-if="error" class="room-error" role="status">{{ error }}</p>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { acquireOnlineClient } from '../browserClient.js'
import { createOnlineStore } from '../store/onlineStore.js'
import OnlinePlayerList from './OnlinePlayerList.vue'
import { getRoomActions, onlineErrorMessage } from './lobbyView.js'

const props = defineProps({ gameId: { type: String, required: true } })
const online = shallowRef(createOnlineStore().getState())
const roomState = shallowRef({ room: null, loading: null, pendingTypes: [], lastLeft: null })
const inviteState = shallowRef({ incoming: [], outgoing: [], processingIds: [], pendingTypes: [] })
const capacity = ref(4)
const selecting = ref(false)
const working = ref(false)
const error = ref('')
const serverTime = ref(null)
const connected = computed(() => online.value.connectionStatus === 'open' && Boolean(online.value.self))
const room = computed(() => roomState.value.room?.state !== 'closed' ? roomState.value.room : null)
const busy = computed(() => working.value || roomState.value.pendingTypes.length > 0 || inviteState.value.pendingTypes.length > 0)
const actions = computed(() => getRoomActions(room.value, online.value.self?.playerId, connected.value, busy.value))
const outgoing = computed(() => inviteState.value.outgoing.filter(invite => invite.roomId === room.value?.roomId && invite.state === 'pending' && serverTime.value !== null && invite.expiresAt > serverTime.value))
const closedMessage = computed(() => roomState.value.lastLeft?.reason === 'load_timeout' || roomState.value.room?.state === 'closed' ? '房间已关闭。' : '')
let lease = null
let lobby = null
let mounted = false
let identityGeneration = 0
let expiryTimer = null
const subscriptions = []

function refreshClock() {
  window.clearTimeout(expiryTimer)
  serverTime.value = lobby?.getServerTime() ?? null
  const deadlines = inviteState.value.outgoing.filter(invite => invite.state === 'pending' && serverTime.value !== null && invite.expiresAt > serverTime.value).map(invite => invite.expiresAt)
  if (deadlines.length) expiryTimer = window.setTimeout(refreshClock, Math.min(Math.min(...deadlines) - serverTime.value + 1, 2147483647))
}
async function perform(action) {
  if (!connected.value || busy.value || !lobby) return
  const generation = identityGeneration
  working.value = true
  error.value = ''
  try { await action() }
  catch (failure) { if (mounted && generation === identityGeneration) error.value = onlineErrorMessage(failure) }
  finally { if (mounted && generation === identityGeneration) working.value = false }
}
function createRoom() { perform(() => lobby.createRoom(props.gameId, capacity.value)) }
function setReady() { if (actions.value.canReady) perform(() => lobby.setReady(!actions.value.member.ready)) }
function startRoom() { if (actions.value.canStart) perform(() => lobby.startRoom()) }
function leaveRoom() { if (actions.value.canLeave) perform(() => lobby.leaveRoom()) }
function claimControl() { if (actions.value.canClaim) perform(() => lobby.claimControl()) }
function sendInvite(player) { if (actions.value.canInvite && online.value.hasSnapshot) perform(() => lobby.sendInvite(player.playerId)) }
function cancelInvite(invite) { perform(() => lobby.cancelInvite(invite.inviteId)) }

onMounted(() => {
  mounted = true
  // A second lease keeps the same tab-wide client alive; it never opens another socket.
  lease = acquireOnlineClient()
  lobby = lease.client.lobby
  subscriptions.push(
    lease.client.store.subscribe(next => {
      if (next.self?.playerId !== online.value.self?.playerId || next.connectionStatus === 'closed' || next.connectionStatus === 'reconnecting') {
        identityGeneration += 1
        working.value = false
        error.value = ''
        selecting.value = false
      }
      online.value = next
    }),
    lobby.roomStore.subscribe(next => {
      if (next.room?.roomId !== roomState.value.room?.roomId || next.room?.state !== 'waiting') selecting.value = false
      roomState.value = next
    }),
    lobby.inviteStore.subscribe(next => { inviteState.value = next; refreshClock() }),
  )
})
onBeforeUnmount(() => {
  mounted = false
  identityGeneration += 1
  subscriptions.forEach(stop => stop())
  window.clearTimeout(expiryTimer)
  lease?.release()
})
</script>

<style scoped>
.room-lobby { display: flex; flex: 0 1 auto; flex-direction: column; width: 100%; min-width: 0; min-height: 0; font-size: 14px; line-height: 1.6; }
.room-toolbar, .room-members, .room-actions, .room-lobby > p { flex-shrink: 0; }
.room-toolbar, .room-heading, .room-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; }
.room-toolbar { justify-content: space-between; }
.room-heading h2 { margin: 0; color: var(--site-heading, #f5f7fb); font-size: 16px; }
.room-muted { color: var(--site-muted, rgba(230, 237, 243, 0.68)); }
p { margin: 8px 0 0; }
.room-members, .room-outgoing { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 8px; margin: 12px 0 0; padding: 0; list-style: none; }
.room-members li, .room-outgoing li { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 8px 10px; border: 1px solid var(--site-border, #2a2a39); border-radius: 6px; }
.room-member-name { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.room-members .room-muted, .room-outgoing .room-muted { flex: 0 0 auto; font-size: 12px; }
button, select { padding: 5px 12px; border: 1px solid var(--site-border, #2a2a39); border-radius: 5px; color: var(--site-text, #e6edf3); background: var(--site-header-background, #0f0f16); font: inherit; }
button { cursor: pointer; }
button:disabled { opacity: 0.45; cursor: default; }
button:focus-visible, select:focus-visible { outline: 2px solid var(--site-accent, #40b4ff); outline-offset: 2px; }
.room-capacity { display: flex; align-items: center; gap: 8px; }
.room-invite-list { min-height: 76px; overflow: auto; overscroll-behavior: contain; margin-top: 12px; padding: 8px 2px 2px; border-top: 1px solid var(--site-border, #2a2a39); }
.room-invite-list:focus-visible { outline: 2px solid var(--site-accent, #40b4ff); outline-offset: -2px; }
.room-invite-list :deep(.online-players) { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 230px), 1fr)); gap: 0 16px; }
.room-invite-list :deep(.online-players li) { min-width: 0; }
.room-outgoing { padding-top: 8px; border-top: 1px solid var(--site-border, #2a2a39); }
.room-outgoing button { padding: 3px 8px; }
.room-error { color: var(--site-accent, #40b4ff); }
@media (max-width: 480px) {
  .room-toolbar { gap: 10px; }
  .room-actions { gap: 8px; }
  .room-members li { gap: 7px; }
}
</style>
