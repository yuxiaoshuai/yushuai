<template>
  <div class="tank-hud">
    <div class="hud-row">
      <span data-testid="tank-hp" :aria-label="`生命 ${hud.hp ?? '等待同步'}`">生命 {{ hud.hp ?? '—' }}/3</span>
      <span data-testid="tank-time" aria-label="剩余时间">{{ time }}</span>
      <span v-if="!network" class="hud-pause-state" role="status">{{ hud.paused ? '已暂停' : '' }}</span>
      <div class="hud-actions">
        <details class="tank-help">
          <summary>操作说明</summary>
          <p>{{ network ? '白框标记你的坦克。' : '你驾驶蓝色坦克。' }}点击战场后，用 WASD 或方向键移动，空格开火。手机使用下方按钮。每车 3 点生命，最后存活者获胜；3 分钟到时按生命判定，同分平局。</p>
        </details>
        <button v-if="!network && hud.status !== 'finished'" class="hud-pause" type="button" data-testid="tank-pause" :aria-pressed="hud.paused" @click="$emit(hud.paused ? 'resume' : 'pause')">{{ hud.paused ? '继续' : '暂停' }}</button>
        <button v-if="network && !hud.canControl && !hud.reconnecting && ['loading', 'playing', 'finished'].includes(hud.status)" type="button" data-testid="tank-claim" :disabled="pending" @click="$emit('claim')">在此标签页操作</button>
        <button v-if="!network || hud.result" type="button" data-testid="tank-restart" :disabled="pending || (network && hud.reconnecting)" @click="$emit('restart')">{{ network || hud.status === 'finished' ? '再玩一次' : '重开' }}</button>
        <button type="button" data-testid="tank-exit" :disabled="pending" @click="$emit('exit')">退出</button>
      </div>
    </div>
    <p v-if="hud.result" class="game-result" data-testid="tank-result" role="status">{{ resultText }}</p>
    <p v-if="network && hud.message" class="hud-note" data-testid="tank-network-status" role="status">{{ hud.message }}</p>
    <p v-else-if="hud.hp === 0 && !hud.result" class="hud-note" role="status">已淘汰，等待本局结束。</p>
  </div>
</template>

<script setup>
import { computed } from 'vue'
const props = defineProps({ hud: { type: Object, required: true }, network: Boolean, pending: Boolean })
defineEmits(['pause', 'resume', 'restart', 'exit', 'claim'])
const time = computed(() => {
  if (props.hud.remainingSeconds == null) return '—:—'
  const seconds = Math.max(0, props.hud.remainingSeconds)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})
const resultText = computed(() => {
  const result = props.hud.result
  if (props.network) {
    if (result?.reason === 'aborted') return '本局已取消'
    if (!result?.winnerPlayerId) return '平局'
    return result.winnerPlayerId === props.hud.humanPlayerId ? '你赢了' : '本局结束'
  }
  if (result?.outcome === 'draw') return '平局'
  return result?.winnerPlayerIds.includes(props.hud.humanPlayerId) ? '你赢了' : '本局结束'
})
</script>

<style scoped>
.tank-hud { position: relative; flex: 0 0 auto; padding: 8px 12px; border: 1px solid var(--site-border); border-radius: 8px; background: var(--site-header-background); font-size: 14px; line-height: 1.5; }
.hud-row, .hud-actions { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
.hud-row { row-gap: 8px; }
.hud-row > span { white-space: nowrap; font-variant-numeric: tabular-nums; }
.hud-pause-state { flex: 0 0 3em; color: var(--site-muted); }
.hud-pause { flex: 0 0 56px; white-space: nowrap; }
.hud-actions { margin-left: auto; gap: 8px; }
button { padding: 5px 11px; color: var(--site-text); background: var(--site-header-background); border: 1px solid var(--site-border); border-radius: 5px; font: inherit; cursor: pointer; }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--site-accent); outline-offset: 3px; }
.hud-note, .game-result { margin: 6px 0 0; }
.hud-note, .tank-help { color: var(--site-muted); }
.game-result { color: var(--site-heading); font-weight: 600; }
.tank-help { font-size: 12px; }
summary { width: max-content; padding: 6px 0; cursor: pointer; }
.tank-help p { position: absolute; top: calc(100% + 6px); right: 0; z-index: 5; width: min(360px, 100%); max-height: min(220px, 40dvh); overflow: auto; margin: 0; padding: 12px 14px; border: 1px solid var(--site-border); border-radius: 8px; background: var(--site-header-background); color: var(--site-text); box-shadow: 0 8px 24px #0002; }
@media (max-width: 560px) { .tank-hud { padding: 8px; } .hud-row { gap: 8px; } .hud-actions { width: 100%; margin-left: 0; gap: 6px; } .tank-help { margin-right: auto; } button { padding: 5px 8px; } }
@media (max-height: 500px) and (orientation: landscape) {
  .tank-hud { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 12px; padding: 5px 8px; }
  .hud-row { flex: 1; }
  .hud-note, .game-result { max-width: min(260px, 100%); margin: 0; font-size: 12px; }
}
</style>
