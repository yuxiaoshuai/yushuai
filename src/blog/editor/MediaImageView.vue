<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { ElButton, ElDialog, ElForm, ElFormItem, ElInput, ElRadioButton, ElRadioGroup, ElSlider } from 'element-plus'
import { mediaAdapter } from '../data/media.js'

const props = defineProps(nodeViewProps)
const source = ref('')
const loading = ref(false)
const failure = ref('')
const settingsOpen = ref(false)
const draft = ref({})
let loadSequence = 0
let active = true
function release() {
  if (source.value) URL.revokeObjectURL(source.value)
  source.value = ''
}
watch(() => props.node.attrs.mediaId, async (id) => {
  const sequence = ++loadSequence
  release()
  failure.value = ''
  loading.value = false
  if (!id) return
  loading.value = true
  try {
    const blob = await mediaAdapter.resolve(id)
    if (!active || sequence !== loadSequence) return
    if (!blob) failure.value = '图片不存在，请重新选择并上传。'
    else source.value = URL.createObjectURL(blob)
  } catch (error) {
    if (active && sequence === loadSequence) failure.value = error.message || '无法读取图片，请检查网络后重试。'
  } finally {
    if (active && sequence === loadSequence) loading.value = false
  }
}, { immediate: true })
const resizePreview = ref(null)
let cancelResize = () => {}
const limitWidth = value => Math.max(20, Math.min(100, Math.round(value)))
function startResize(event) {
  if (event.button !== 0) return
  cancelResize()
  const handle = event.currentTarget
  const figure = handle.closest('figure')
  if (!figure) return
  const initial = limitWidth(Number(props.node.attrs.displayWidth) || 100)
  const pixelsPerPercent = figure.getBoundingClientRect().width / initial
  if (!pixelsPerPercent) return
  const startX = event.clientX, pointerId = event.pointerId
  const direction = handle.dataset.side === 'left' ? -1 : 1
  const factor = (props.node.attrs.align || 'center') === 'center' ? 2 : 1
  let next = initial
  const move = e => { if (e.pointerId === pointerId) { next = limitWidth(initial + direction * factor * (e.clientX - startX) / pixelsPerPercent); resizePreview.value = next } }
  const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); window.removeEventListener('blur', cleanup); window.removeEventListener('keydown', key); if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId); resizePreview.value = null; cancelResize = () => {} }
  const end = e => { if (e.pointerId !== pointerId) return; const result = next; cleanup(); if (e.type === 'pointerup' && result !== initial) props.updateAttributes({ displayWidth: result }) }
  const key = e => { if (e.key === 'Escape') { e.preventDefault(); cleanup() } }
  cancelResize = cleanup
  handle.setPointerCapture(pointerId)
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end)
  window.addEventListener('pointercancel', end)
  window.addEventListener('blur', cleanup)
  window.addEventListener('keydown', key)
}
onBeforeUnmount(() => { cancelResize(); active = false; loadSequence++; release() })
const style = computed(() => ({ width: `${resizePreview.value ?? props.node.attrs.displayWidth ?? 100}%` }))
const placeholderStyle = computed(() => props.node.attrs.width && props.node.attrs.height ? { aspectRatio: `${props.node.attrs.width} / ${props.node.attrs.height}` } : {})
const actions = () => props.editor.storage.mediaImage.actions
function resizeImage(step) { props.updateAttributes({ displayWidth: Math.max(20, Math.min(100, (Number(props.node.attrs.displayWidth) || 100) + step)) }) }
function settings() {
  draft.value = { alt: props.node.attrs.alt || '', caption: props.node.attrs.caption || '', align: props.node.attrs.align || 'center', displayWidth: props.node.attrs.displayWidth || 100 }
  settingsOpen.value = true
}
function applySettings() {
  props.updateAttributes(draft.value)
  settingsOpen.value = false
  props.editor.commands.focus()
}
function remove() { actions()?.remove(props.getPos()) }
</script>

<template>
  <NodeViewWrapper as="figure" class="blog-media" :class="{ 'is-selected': selected }" :data-align="node.attrs.align" :style="style" contenteditable="false">
    <div v-if="node.attrs.state === 'processing' || loading" class="blog-media-placeholder" :style="placeholderStyle" role="status">正在上传或读取图片…</div>
    <div v-else-if="node.attrs.state === 'error' || failure || !source" class="blog-media-placeholder blog-media-error" :style="placeholderStyle" role="status">
      <span>{{ node.attrs.error || failure || '请为此位置选择图片' }}</span>
      <div>
        <ElButton v-if="node.attrs.uploadId && node.attrs.state === 'error'" size="small" @click="actions()?.retry(node.attrs.uploadId)">重试</ElButton>
        <ElButton size="small" @click="actions()?.replace(getPos())">选择图片</ElButton>
        <ElButton size="small" @click="remove">移除</ElButton>
      </div>
    </div>
    <div v-else class="blog-image-frame">
      <img :src="source" :alt="node.attrs.alt || ''" :width="node.attrs.width" :height="node.attrs.height" draggable="false" @error="failure = '图片无法显示，请重新选择。'" />
      <button v-if="selected" type="button" class="blog-image-handle is-left" data-side="left" aria-label="调整图片宽度，拖动或使用左右方向键" @pointerdown.stop.prevent="startResize" @click.stop @keydown.left.prevent.stop="resizeImage(-1)" @keydown.right.prevent.stop="resizeImage(1)"></button>
      <button v-if="selected" type="button" class="blog-image-handle is-right" data-side="right" aria-label="调整图片宽度，拖动或使用左右方向键" @pointerdown.stop.prevent="startResize" @click.stop @keydown.left.prevent.stop="resizeImage(-1)" @keydown.right.prevent.stop="resizeImage(1)"></button>
      </div>
    <figcaption v-if="node.attrs.caption">{{ node.attrs.caption }}</figcaption>
    <div class="blog-image-actions">
      <div v-if="source && !loading && !failure && node.attrs.state !== 'processing' && node.attrs.state !== 'error'" class="blog-image-resize" aria-label="调整图片宽度"><ElButton size="small" aria-label="缩小图片" :disabled="(Number(node.attrs.displayWidth) || 100) <= 20" @mousedown.prevent @click="resizeImage(-10)">−</ElButton><span>{{ resizePreview ?? node.attrs.displayWidth ?? 100 }}%</span><ElButton size="small" aria-label="放大图片" :disabled="(Number(node.attrs.displayWidth) || 100) >= 100" @mousedown.prevent @click="resizeImage(10)">+</ElButton></div>
      <ElButton size="small" @click="settings">图片设置</ElButton>
      <ElButton size="small" @click="actions()?.replace(getPos())">替换</ElButton>
      <ElButton size="small" @click="remove">删除</ElButton>
    </div>
    <ElDialog v-model="settingsOpen" title="图片设置" class="blog-dialog" width="min(440px, 94vw)" append-to-body append-to=".site-layout" :close-on-click-modal="false">
      <ElForm label-position="top">
        <ElFormItem label="替代文本"><ElInput v-model="draft.alt" maxlength="300" placeholder="简短描述图片内容" /></ElFormItem>
        <ElFormItem label="图片说明"><ElInput v-model="draft.caption" maxlength="500" /></ElFormItem>
        <ElFormItem label="对齐"><ElRadioGroup v-model="draft.align"><ElRadioButton value="left">左对齐</ElRadioButton><ElRadioButton value="center">居中</ElRadioButton><ElRadioButton value="right">右对齐</ElRadioButton></ElRadioGroup></ElFormItem>
        <ElFormItem label="显示宽度（保持比例）"><ElSlider v-model="draft.displayWidth" :min="20" :max="100" :step="5" show-input /></ElFormItem>
      </ElForm>
      <template #footer><ElButton @click="settingsOpen = false">取消</ElButton><ElButton type="primary" @click="applySettings">应用</ElButton></template>
    </ElDialog>
  </NodeViewWrapper>
</template>

<style scoped>
.blog-image-resize { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
.blog-image-resize span { min-width: 3em; text-align: center; font-size: 12px; }
.blog-image-frame { position: relative; line-height: 0; }
.blog-image-frame img { display: block; width: 100%; height: auto; }
.blog-image-handle { position: absolute; top: 50%; width: 18px; height: 18px; padding: 0; border: 2px solid #409eff; border-radius: 50%; background: #fff; box-shadow: 0 1px 4px #0003; transform: translateY(-50%); cursor: ew-resize; touch-action: none; z-index: 2; }
.blog-image-handle.is-left { left: -9px; }
.blog-image-handle.is-right { right: -9px; }
.blog-image-handle:hover, .blog-image-handle:focus-visible { background: #409eff; outline: 2px solid #fff; }
[data-align="left"] .blog-image-handle.is-left, [data-align="right"] .blog-image-handle.is-right { display: none; }
</style>