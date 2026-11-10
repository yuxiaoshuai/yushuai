<template>
  <ul v-if="visiblePlayers.length" class="online-players" :aria-label="mode === 'select' ? '选择邀请对象' : '在线访客'">
    <li v-for="player in visiblePlayers" :key="player.playerId" :data-player-id="player.playerId" :data-self="player.playerId === selfPlayerId">
      <span class="online-name">{{ player.displayName }}</span>
      <span v-if="player.playerId === selfPlayerId" class="online-note">自己</span>
      <span v-if="mode === 'browse' && player.status !== 'available'" class="online-note">{{ presenceLabels[player.status] }}</span>
      <button
        v-if="mode === 'select'" type="button" class="online-select" data-testid="invite-player"
        :data-player-id="player.playerId" :disabled="disabled || pendingPlayerIds.includes(player.playerId)"
        @click="$emit('select', player)"
      >{{ pendingPlayerIds.includes(player.playerId) ? '已邀请' : '邀请' }}</button>
    </li>
  </ul>
  <p v-else class="online-list-empty">{{ mode === 'select' ? '暂无可邀请的在线访客' : '暂无在线访客' }}</p>
</template>

<script setup>
import { computed } from 'vue'
import { inviteCandidates } from './lobbyView.js'

const props = defineProps({
  players: { type: Array, default: () => [] },
  selfPlayerId: { type: String, default: '' },
  mode: { type: String, default: 'browse' },
  excludedIds: { type: Array, default: () => [] },
  pendingPlayerIds: { type: Array, default: () => [] },
  disabled: Boolean,
})
defineEmits(['select'])
const presenceLabels = { in_room: '房间中', playing: '游戏中', away: '暂离' }
const visiblePlayers = computed(() => props.mode === 'select'
  ? inviteCandidates(props.players, props.selfPlayerId, props.excludedIds)
  : [...props.players].sort((a, b) => Number(b.playerId === props.selfPlayerId) - Number(a.playerId === props.selfPlayerId)))
</script>

<style scoped>
.online-players { margin: 0; padding: 0; list-style: none; }
.online-players li { display: flex; align-items: center; gap: 8px; padding: 7px 0; }
.online-name { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.online-note { flex: 0 0 auto; color: var(--online-muted, var(--site-muted, #667085)); font-size: 12px; }
.online-list-empty { margin: 0; color: var(--online-muted, var(--site-muted, #667085)); line-height: 1.6; }
.online-select { padding: 3px 8px; border: 1px solid currentColor; border-radius: 5px; color: var(--online-accent, var(--site-accent, #40b4ff)); background: transparent; font: inherit; cursor: pointer; }
.online-select:disabled { opacity: 0.5; cursor: default; }
.online-select:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
</style>
