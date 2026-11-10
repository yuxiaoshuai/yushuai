<template>
  <aside v-if="headings.length" class="blog-toc" aria-label="文章目录">
    <div class="blog-toc-desktop">
      <p class="blog-toc-title">目录</p>
      <nav>
        <a v-for="heading in headings" :key="heading.id" :href="`#${heading.id}`" :class="{ 'is-active': activeId === heading.id }" :style="{ paddingLeft: `${(heading.level - 2) * 13 + 12}px` }" :aria-current="activeId === heading.id ? 'location' : undefined" @click.prevent="navigate(heading.id)">{{ heading.text }}</a>
      </nav>
    </div>
    <ElButton class="blog-toc-mobile" :icon="Menu" aria-label="打开文章目录" @click="drawerOpen = true">目录</ElButton>
    <ElDrawer v-model="drawerOpen" class="blog-dialog blog-toc-drawer" title="文章目录" size="min(86vw, 340px)" :append-to-body="false" @closed="afterClosed">
      <nav class="blog-toc-links">
        <a v-for="heading in headings" :key="heading.id" :href="`#${heading.id}`" :class="{ 'is-active': activeId === heading.id }" :style="{ paddingLeft: `${(heading.level - 2) * 13 + 12}px` }" :aria-current="activeId === heading.id ? 'location' : undefined" @click.prevent="navigate(heading.id)">{{ heading.text }}</a>
      </nav>
    </ElDrawer>
  </aside>
</template>

<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElButton, ElDrawer } from 'element-plus'
import { Menu } from '@element-plus/icons-vue'

const props = defineProps({ headings: { type: Array, default: () => [] }, contentId: { type: String, default: 'blog-article-body' } })
const activeId = ref('')
const drawerOpen = ref(false)
let frame = 0
let pendingId = ''
let resizeObserver
function findHeading(id) {
  const element = document.getElementById(id)
  const content = document.getElementById(props.contentId)
  return element && (!content || content.contains(element)) ? element : null
}
function updateActive() {
  frame = 0
  if (!props.headings.length) { activeId.value = ''; return }
  const content = document.getElementById(props.contentId)
  const offset = (content ? parseInt(getComputedStyle(content).getPropertyValue('--site-header-height'), 10) : 70) || 70
  let selected = props.headings[0].id
  for (const heading of props.headings) {
    const element = findHeading(heading.id)
    if (!element) continue
    if (element.getBoundingClientRect().top <= offset + 44) selected = heading.id
    else break
  }
  activeId.value = selected
}
function requestUpdate() { if (!frame) frame = requestAnimationFrame(updateActive) }
function scrollToHeading(id) {
  const element = findHeading(id)
  if (!element) return
  activeId.value = id
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  element.scrollIntoView({ behavior: reducedMotion ? 'instant' : 'smooth', block: 'start' })
  element.focus({ preventScroll: true })
  // Anchor changes do not reload the record or discard list search parameters.
  history.replaceState(history.state, '', `${location.pathname}${location.search}#${encodeURIComponent(id)}`)
}
function navigate(id) {
  if (drawerOpen.value) { pendingId = id; drawerOpen.value = false }
  else scrollToHeading(id)
}
function afterClosed() { if (pendingId) { const id = pendingId; pendingId = ''; scrollToHeading(id) } }
async function refresh() {
  await nextTick()
  resizeObserver?.disconnect()
  const content = document.getElementById(props.contentId)
  if (content && resizeObserver) resizeObserver.observe(content)
  requestUpdate()
}
watch(() => props.headings, refresh, { deep: false })
onMounted(() => {
  window.addEventListener('scroll', requestUpdate, { passive: true })
  window.addEventListener('resize', requestUpdate, { passive: true })
  if (typeof ResizeObserver !== 'undefined') resizeObserver = new ResizeObserver(requestUpdate)
  refresh()
})
onBeforeUnmount(() => {
  window.removeEventListener('scroll', requestUpdate)
  window.removeEventListener('resize', requestUpdate)
  resizeObserver?.disconnect()
  cancelAnimationFrame(frame)
})
</script>

<style scoped>
.blog-toc { position: sticky; top: calc(var(--site-header-height, 70px) + 28px); min-width: 0; }
.blog-toc-title { margin: 0 0 14px; color: var(--site-heading, #f5f7fb); font-size: 14px; font-weight: 650; }
.blog-toc-desktop nav { max-height: calc(100dvh - var(--site-header-height, 70px) - 100px); overflow-y: auto; }
.blog-toc-desktop a, .blog-toc-links a { display: block; padding: 7px 8px 7px 12px; border-left: 2px solid transparent; font-size: 13px; line-height: 1.65; color: var(--site-muted, #979eac); text-decoration: none; overflow-wrap: anywhere; transition: color .15s, border-color .15s; }
.blog-toc-desktop a:hover, .blog-toc-links a:hover { color: var(--site-heading, #f5f7fb); }
.blog-toc-desktop a.is-active, .blog-toc-links a.is-active { color: var(--site-accent, #40b4ff); border-left-color: currentColor; }
.blog-toc-mobile { display: none; }
@media (max-width: 900px) {
  .blog-toc { position: static; }
  .blog-toc-desktop { display: none; }
  .blog-toc-mobile { display: inline-flex; position: fixed; bottom: max(22px, env(safe-area-inset-bottom)); right: 20px; z-index: 100; box-shadow: 0 2px 12px #0002; }
  .blog-toc-links a { font-size: 15px; padding-top: 10px; padding-bottom: 10px; }
}
</style>
