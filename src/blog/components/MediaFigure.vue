<template>
  <figure class="blog-media" :class="{ 'blog-media--compact': compact }" :data-align="attrs.align || 'center'" :style="figureStyle">
    <component :is="zoom ? 'button' : 'div'" v-if="src && !failed" :class="{ 'blog-media__button': zoom }" :type="zoom ? 'button' : undefined" :aria-label="zoom ? `放大图片${attrs.alt ? `：${attrs.alt}` : ''}` : undefined" @click="openPreview">
      <img :src="src" :alt="attrs.alt || ''" :width="width" :height="height" loading="lazy" decoding="async" @error="failed = true" />
    </component>
    <div v-else class="blog-media__placeholder" :style="{ aspectRatio: `${width} / ${height}` }" role="status">
      <span>{{ statusText }}</span>
      <span v-if="attrs.alt && !compact">{{ attrs.alt }}</span>
      <ElButton v-if="failed && attrs.mediaId" size="small" :loading="loading" @click="loadImage">重新加载</ElButton>
    </div>
    <figcaption v-if="attrs.caption && !compact">{{ attrs.caption }}</figcaption>
    <ElImageViewer v-if="previewOpen && src" :url-list="[src]" :teleported="true" :z-index="5000" :close-on-press-escape="true" @close="previewOpen = false" />
  </figure>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElImageViewer } from 'element-plus'
import { mediaAdapter } from '../data/media.js'

const props = defineProps({ attrs: { type: Object, required: true }, zoom: { type: Boolean, default: true }, compact: Boolean })
const src = ref('')
const failed = ref(false)
const loading = ref(false)
const previewOpen = ref(false)
let generation = 0
const width = computed(() => Math.max(1, Number(props.attrs.width) || 640))
const height = computed(() => Math.max(1, Number(props.attrs.height) || 400))
const figureStyle = computed(() => ({ width: `${Math.min(100, Math.max(20, Number(props.attrs.displayWidth) || 100))}%` }))
const statusText = computed(() => loading.value ? '图片加载中…' : props.attrs.state === 'processing' ? '图片上传中…' : props.attrs.state === 'error' ? props.attrs.error || '图片处理失败' : '图片暂不可用，请检查网络或重新上传。')

function clearUrl() {
  if (src.value) URL.revokeObjectURL(src.value)
  src.value = ''
}
async function loadImage() {
  const current = ++generation
  previewOpen.value = false
  clearUrl()
  failed.value = false
  loading.value = Boolean(props.attrs.mediaId)
  if (!props.attrs.mediaId) { failed.value = true; return }
  try {
    const blob = await mediaAdapter.resolve(props.attrs.mediaId)
    if (current !== generation) return
    if (!blob) { failed.value = true; return }
    // URLs only live for this view; stable media IDs remain the persisted source.
    src.value = URL.createObjectURL(blob)
  } catch { if (current === generation) failed.value = true }
  finally { if (current === generation) loading.value = false }
}
function openPreview() { if (props.zoom && src.value && !failed.value) previewOpen.value = true }
watch(() => [props.attrs.mediaId, props.attrs.state], loadImage, { immediate: true })
onBeforeUnmount(() => { generation++; clearUrl() })
</script>
