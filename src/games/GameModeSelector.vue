<template>
  <section class="game-modes" aria-label="选择玩法">
    <div class="mode-options">
      <button type="button" data-testid="mode-local" :aria-pressed="local" @click="local = true">自己玩</button>
      <button type="button" data-testid="mode-online" @click="$emit('online')">联机玩</button>
    </div>
    <form v-if="local" class="local-options" @submit.prevent="start">
      <fieldset>
        <legend>对手机器人</legend>
        <label v-for="count in counts" :key="count">
          <input v-model.number="botCount" type="radio" name="bot-count" :value="count" :data-testid="`bots-${count}`" />{{ count }} 名
        </label>
      </fieldset>
      <button type="submit" data-testid="local-start">开始</button>
    </form>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import { botOptions, validateBotCount } from './modeOptions.js'

const props = defineProps({ game: { type: Object, required: true } })
const emit = defineEmits(['local', 'online'])
const local = ref(false)
const counts = computed(() => botOptions(props.game))
const botCount = ref(props.game.bots.default)
watch(() => props.game.gameId, () => { local.value = false; botCount.value = props.game.bots.default })
function start() { emit('local', validateBotCount(props.game, botCount.value)) }
</script>

<style scoped>
.game-modes { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 20px; min-width: 0; font-size: 14px; }
.mode-options, .local-options { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.local-options { gap: 12px; min-width: 0; }
fieldset { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; min-width: 0; margin: 0; padding: 0; border: 0; }
legend { float: left; margin-right: 12px; padding: 7px 0; color: var(--site-muted); }
label { display: flex; align-items: center; gap: 5px; min-height: 34px; cursor: pointer; white-space: nowrap; }
input { accent-color: var(--site-accent); }
button { border: 1px solid var(--site-border); border-radius: 5px; background: var(--site-header-background); color: var(--site-text); padding: 7px 15px; font: inherit; cursor: pointer; }
button[aria-pressed='true'] { border-color: var(--site-accent); color: var(--site-accent); }
button[type='submit'] { border-color: var(--site-accent); color: var(--site-accent); }
button:focus-visible, input:focus-visible { outline: 2px solid var(--site-accent); outline-offset: 3px; }
@media (max-width: 480px) {
  .game-modes { gap: 10px; }
  .local-options { width: 100%; }
  fieldset { gap: 4px 8px; }
  legend { margin-right: 8px; }
}
</style>
