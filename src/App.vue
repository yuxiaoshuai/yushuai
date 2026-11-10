<template>
  <RouterView v-if="isBlankLayout" />
  <MainLayout v-else />
  <OnlineProvider :games="gameRegistry" />
</template>

<script setup>
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import MainLayout from '@/layouts/MainLayout.vue'
import OnlineProvider from '@/online/ui/OnlineProvider.vue'
import { gameRegistry } from '@/games/registry.js'

const route = useRoute()
const isBlankLayout = computed(() => route.meta?.layout === 'blank')
</script>

<style scoped>
</style>
