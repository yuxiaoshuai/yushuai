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
onBeforeUnmount(() => { active = false; loadSequence++; release() })
const style = computed(() => ({ width: `${props.node.attrs.displayWidth || 100}%` }))
const placeholderStyle = computed(() => props.node.attrs.width && props.node.attrs.height ? { aspectRatio: `${props.node.attrs.width} / ${props.node.attrs.height}` } : {})
const actions = () => props.editor.storage.mediaImage.actions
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
    <img v-else :src="source" :alt="node.attrs.alt || ''" :width="node.attrs.width" :height="node.attrs.height" draggable="false" @error="failure = '图片无法显示，请重新选择。'" />
    <figcaption v-if="node.attrs.caption">{{ node.attrs.caption }}</figcaption>
    <div class="blog-image-actions">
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
