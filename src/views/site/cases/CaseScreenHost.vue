<template>
  <section class="case-screen-host" :class="{ 'is-game-screen': caseItem?.gameId }" :aria-label="caseItem?.title || '案例展示'">
    <div v-if="currentScreenComponent" class="screen-viewport">
      <component
        :is="currentScreenComponent"
        :key="caseItem.id"
        :case-item="caseItem"
        :light-on="true"
      />
    </div>

    <div v-else class="missing-screen" :aria-busy="isLoading">
      <div>
        <p>{{ isLoading ? '正在加载案例…' : loadError ? '案例加载失败，请重试' : caseItem ? '大屏组件未配置' : '案例不存在' }}</p>
        <button v-if="loadError" class="screen-retry" type="button" @click="reloadFailedScreen">重新加载页面</button>
        <RouterLink class="screen-back-inline" to="/demo">返回案例列表</RouterLink>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { findCase } from './caseData'

const screenLoaders = {
  OptimusCaseScreen: () => import('./screens/optimus/OptimusCaseScreen.vue'),
  FaceMorphCaseScreen: () => import('./screens/FaceMorphCaseScreen.vue'),
  SmartCommunityCaseScreen: () => import('./screens/SmartCommunityCaseScreen.vue'),
  FactoryRayInspectionCaseScreen: () => import('./screens/FactoryRayInspectionCaseScreen.vue'),
  ModelViewerCaseScreen: () => import('./screens/ModelViewerCaseScreen.vue'),
  RobotScrollShowcase: () => import('./screens/RobotScrollShowcase.vue'),
  TankBattlePage: () => import('../../../games/tank/TankBattlePage.vue'),
}

const props = defineProps({ caseId: { type: String, default: '' } })
const route = useRoute()
const caseItem = computed(() => findCase(props.caseId || route.params.caseId))
const currentScreenComponent = shallowRef(null)
const isLoading = ref(false)
const loadError = ref(false)
let loadId = 0

// Native ES modules reuse successful imports. Only the selected screen and its
// dependencies are fetched; no screen instances survive route changes.
async function loadScreen() {
  const id = ++loadId
  const loader = screenLoaders[caseItem.value?.screenKey]
  currentScreenComponent.value = null
  loadError.value = false
  isLoading.value = Boolean(loader)
  if (!loader) return

  try {
    const module = await loader()
    if (id === loadId) currentScreenComponent.value = module.default
  } catch (error) {
    if (id === loadId) {
      loadError.value = true
      console.error('Unable to load case screen:', error)
    }
  } finally {
    if (id === loadId) isLoading.value = false
  }
}

function reloadFailedScreen() {
  // A failed dynamic module can remain in the browser's module map. Reload
  // only for this recovery action; normal case navigation stays within the SPA.
  window.location.reload()
}

watch(() => caseItem.value?.id, loadScreen, { immediate: true })
onBeforeUnmount(() => { loadId += 1 })
</script>

<style scoped>
.case-screen-host,
.screen-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #08080c;
}

.missing-screen {
  display: grid;
  width: 100%;
  height: 100%;
  min-height: 0;
  place-items: center;
  background: #08080c;
  color: #fff;
  text-align: center;
}

.case-screen-host.is-game-screen,
.is-game-screen .screen-viewport {
  height: 100%;
  overflow: visible;
  background: transparent;
}

.missing-screen p {
  margin: 0 0 14px;
  font-size: 22px;
  font-weight: 650;
}

.screen-back-inline {
  color: #40b4ff;
}

.screen-retry {
  margin-right: 16px;
  padding: 6px 12px;
  border: 1px solid #40b4ff;
  border-radius: 6px;
  background: transparent;
  color: #40b4ff;
  font: inherit;
  cursor: pointer;
}
</style>
