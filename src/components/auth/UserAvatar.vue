<template>
  <span class="user-avatar" aria-hidden="true">
    <img v-if="src && !imageFailed" :src="src" alt="" referrerpolicy="no-referrer" @error="imageFailed = true" />
    <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20v-1a7 7 0 0 1 14 0v1" />
    </svg>
  </span>
</template>

<script setup>
import { ref, watch } from 'vue'

const props = defineProps({ src: { type: String, default: '' } })
const imageFailed = ref(false)
watch(() => props.src, () => { imageFailed.value = false })
</script>

<style scoped>
.user-avatar {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: 50%;
  color: var(--site-accent, #40b4ff);
  background: color-mix(in srgb, var(--site-accent, #40b4ff) 12%, transparent);
}

.user-avatar img { width: 100%; height: 100%; object-fit: cover; }
.user-avatar svg { width: 64%; height: 64%; }
</style>
