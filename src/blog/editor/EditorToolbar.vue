<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { ElButton, ElDialog, ElDropdown, ElDropdownItem, ElDropdownMenu, ElFormItem, ElIcon, ElInput, ElMessage, ElPopover, ElTooltip } from 'element-plus'
import { ArrowDown, Link, Picture, RefreshLeft, RefreshRight } from '@element-plus/icons-vue'
import { safeUrl } from '../utils/content.js'

const props = defineProps({ editor: { type: Object, required: true } })
const emit = defineEmits(['images', 'media-text'])
const revision = ref(0)
const linkOpen = ref(false)
const linkUrl = ref('')
let savedSelection = null
let boundEditor = null
const refresh = () => revision.value++
watch(() => props.editor, (editor) => {
  boundEditor?.off('transaction', refresh)
  boundEditor = editor
  editor?.on('transaction', refresh)
}, { immediate: true })
onBeforeUnmount(() => boundEditor?.off('transaction', refresh))
const palette = ['#1f2937', '#64748b', '#b91c1c', '#c2410c', '#15803d', '#1d4ed8', '#7e22ce']
const highlights = ['#fef08a', '#bbf7d0', '#bfdbfe', '#fbcfe8']
const marks = [
  { label: 'B', title: '加粗 · Ctrl/Cmd+B', name: 'bold', command: 'toggleBold' },
  { label: 'I', title: '斜体 · Ctrl/Cmd+I', name: 'italic', command: 'toggleItalic' },
  { label: 'U', title: '下划线 · Ctrl/Cmd+U', name: 'underline', command: 'toggleUnderline' },
  { label: 'S', title: '删除线', name: 'strike', command: 'toggleStrike' },
]
function remember() { savedSelection = props.editor.state.selection.getBookmark() }
// Bookmarks stay mapped while a dialog is open, even if pending image nodes finish.
function mapSelection({ transaction }) {
  if (savedSelection && transaction.docChanged) savedSelection = savedSelection.map(transaction.mapping)
}
watch(() => props.editor, (editor, old) => {
  old?.off('transaction', mapSelection)
  editor?.on('transaction', mapSelection)
}, { immediate: true })
onBeforeUnmount(() => props.editor?.off('transaction', mapSelection))
function restore() {
  if (savedSelection) {
    try { props.editor.view.dispatch(props.editor.state.tr.setSelection(savedSelection.resolve(props.editor.state.doc))) } catch { /* A deleted selection falls back to the editor's current selection. */ }
    savedSelection = null
  }
  return props.editor.chain().focus()
}
function run(command, value) {
  const chain = restore()
  if (command === 'heading') return value === 0 ? chain.setParagraph().run() : chain.toggleHeading({ level: value }).run()
  if (command === 'clear') return chain.unsetAllMarks().clearNodes().run()
  if (command === 'table') return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).command(({ tr, state }) => {
    if (tr.doc.lastChild?.type.name === 'table') tr.insert(tr.doc.content.size, state.schema.nodes.paragraph.create())
    return true
  }).run()
  return chain[command](value).run()
}
function editLink() {
  remember()
  linkUrl.value = props.editor.getAttributes('link').href || ''
  linkOpen.value = true
}
function applyLink() {
  const url = linkUrl.value.trim()
  const safe = safeUrl(url)
  if (url && !safe) return ElMessage.error('请输入 http、https、mailto 或 tel 开头的有效链接。')
  const chain = restore().extendMarkRange('link')
  if (safe) chain.setLink({ href: safe, target: '_blank', rel: 'noopener noreferrer nofollow' }).run()
  else chain.unsetLink().run()
  linkOpen.value = false
}
function color(value, highlight = false) {
  const chain = restore()
  if (highlight) value ? chain.setHighlight({ color: value }).run() : chain.unsetHighlight().run()
  else value ? chain.setColor(value).run() : chain.unsetColor().run()
}
function imageCommand(command) {
  restore()
  if (command === 'image') emit('images')
  else emit('media-text', command)
}
const tableCommands = [
  ['addRowBefore', '上方插入行'], ['addRowAfter', '下方插入行'], ['deleteRow', '删除行'],
  ['addColumnBefore', '左侧插入列'], ['addColumnAfter', '右侧插入列'], ['deleteColumn', '删除列'],
  ['toggleHeaderRow', '切换表头行'], ['toggleHeaderColumn', '切换表头列'], ['deleteTable', '删除表格'],
]
const languages = [['plaintext', '纯文本'], ['javascript', 'JavaScript'], ['typescript', 'TypeScript'], ['css', 'CSS'], ['xml', 'HTML / XML'], ['json', 'JSON'], ['bash', 'Shell'], ['python', 'Python']]
</script>

<template>
  <div class="blog-editor-toolbar" role="toolbar" aria-label="正文格式" :data-revision="revision">
    <div class="blog-toolbar-group">
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="value => run('heading', value)">
        <ElButton aria-label="段落与标题" size="small">{{ editor.isActive('heading') ? `H${editor.getAttributes('heading').level}` : '正文' }}<ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem :command="0">正文</ElDropdownItem><ElDropdownItem v-for="level in [2, 3, 4]" :key="level" :command="level">H{{ level }} 标题</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
      <ElTooltip v-for="mark in marks" :key="mark.name" :content="mark.title">
        <ElButton size="small" :class="['blog-mark', `mark-${mark.name}`, { 'is-active': editor.isActive(mark.name) }]" :aria-label="mark.title" :aria-pressed="editor.isActive(mark.name)" :disabled="!editor.can()[mark.command]()" @mousedown.prevent @click="run(mark.command)">{{ mark.label }}</ElButton>
      </ElTooltip>
      <ElPopover trigger="click" :teleported="false" width="240" @show="remember">
        <template #reference><ElButton size="small" aria-label="文字颜色与高亮" @mousedown.prevent>A<span class="blog-color-indicator" /></ElButton></template>
        <div class="blog-palette-label">文字颜色</div>
        <div class="blog-palette"><button v-for="value in palette" :key="value" :style="{ background: value }" :aria-label="`文字颜色 ${value}`" @mousedown.prevent @click="color(value)" /><ElButton size="small" text @click="color(null)">默认</ElButton></div>
        <div class="blog-palette-label">背景高亮</div>
        <div class="blog-palette"><button v-for="value in highlights" :key="value" :style="{ background: value }" :aria-label="`背景高亮 ${value}`" @mousedown.prevent @click="color(value, true)" /><ElButton size="small" text @click="color(null, true)">清除</ElButton></div>
      </ElPopover>
    </div>
    <div class="blog-toolbar-group">
      <ElTooltip content="链接"><ElButton size="small" :icon="Link" :class="{ 'is-active': editor.isActive('link') }" aria-label="插入或修改链接" @mousedown.prevent @click="editLink" /></ElTooltip>
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="imageCommand">
        <ElButton size="small" :icon="Picture" aria-label="插入图片或图文块"><ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="image">插入图片</ElDropdownItem><ElDropdownItem command="left">左图右文</ElDropdownItem><ElDropdownItem command="right">右图左文</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="run">
        <ElButton size="small" :class="{ 'is-active': editor.isActive('bulletList') || editor.isActive('orderedList') || editor.isActive('taskList') }">列表<ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="toggleBulletList">无序列表</ElDropdownItem><ElDropdownItem command="toggleOrderedList">有序列表</ElDropdownItem><ElDropdownItem command="toggleTaskList">任务列表</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="value => run('setTextAlign', value)">
        <ElButton size="small">对齐<ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="left">左对齐</ElDropdownItem><ElDropdownItem command="center">居中</ElDropdownItem><ElDropdownItem command="right">右对齐</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="run">
        <ElButton size="small" :class="{ 'is-active': editor.isActive('table') }">表格<ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="table">插入 3 × 3 表格</ElDropdownItem><ElDropdownItem v-for="[command, title] in tableCommands" :key="command" :command="command" :disabled="!editor.isActive('table')">{{ title }}</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
      <ElDropdown trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="run">
        <ElButton size="small">更多<ElIcon><ArrowDown /></ElIcon></ElButton>
        <template #dropdown><ElDropdownMenu><ElDropdownItem command="toggleBlockquote">引用</ElDropdownItem><ElDropdownItem command="toggleCode">行内代码</ElDropdownItem><ElDropdownItem command="toggleCodeBlock">代码块</ElDropdownItem><ElDropdownItem command="setHorizontalRule">分割线</ElDropdownItem><ElDropdownItem command="clear" divided>清除格式</ElDropdownItem></ElDropdownMenu></template>
      </ElDropdown>
    </div>
    <div class="blog-toolbar-group">
      <ElTooltip content="撤销 · Ctrl/Cmd+Z"><ElButton size="small" :icon="RefreshLeft" aria-label="撤销" :disabled="!editor.can().undo()" @mousedown.prevent @click="run('undo')" /></ElTooltip>
      <ElTooltip content="重做 · Ctrl/Cmd+Shift+Z"><ElButton size="small" :icon="RefreshRight" aria-label="重做" :disabled="!editor.can().redo()" @mousedown.prevent @click="run('redo')" /></ElTooltip>
    </div>
    <ElDropdown v-if="editor.isActive('codeBlock')" trigger="click" :teleported="false" @visible-change="visible => visible && remember()" @command="value => restore().updateAttributes('codeBlock', { language: value }).run()">
      <ElButton size="small">{{ editor.getAttributes('codeBlock').language || '纯文本' }}<ElIcon><ArrowDown /></ElIcon></ElButton>
      <template #dropdown><ElDropdownMenu><ElDropdownItem v-for="[value, title] in languages" :key="value" :command="value">{{ title }}</ElDropdownItem></ElDropdownMenu></template>
    </ElDropdown>
    <ElDialog v-model="linkOpen" title="链接" class="blog-dialog" width="min(440px, 94vw)" append-to-body append-to=".site-layout" :close-on-click-modal="false">
      <ElFormItem label="网址"><ElInput v-model="linkUrl" placeholder="https://" clearable @keyup.enter="applyLink" /></ElFormItem>
      <template #footer><ElButton @click="linkOpen = false">取消</ElButton><ElButton :disabled="!editor.isActive('link')" @click="linkUrl = ''; applyLink()">移除链接</ElButton><ElButton type="primary" @click="applyLink">应用</ElButton></template>
    </ElDialog>
  </div>
</template>

<style scoped>
.blog-editor-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 0; border-bottom: 1px solid var(--el-border-color); position: sticky; top: 74px; z-index: 8; background: var(--el-bg-color); }
.blog-toolbar-group { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; min-width: 0; max-width: 100%; padding-right: 8px; border-right: 1px solid var(--el-border-color-lighter); }
.blog-toolbar-group:last-of-type { border-right: 0; }
.blog-editor-toolbar :deep(.el-button + .el-button) { margin-left: 0; }
.blog-editor-toolbar :deep(.el-button.is-active) { color: var(--el-color-primary); background: var(--el-color-primary-light-9); border-color: var(--el-color-primary-light-5); }
.blog-mark { min-width: 29px; font-family: Georgia, serif; font-size: 15px; }
.mark-bold { font-weight: 800; }.mark-italic { font-style: italic; }.mark-underline { text-decoration: underline; }.mark-strike { text-decoration: line-through; }
.blog-color-indicator { width: 12px; height: 3px; background: var(--el-color-primary); margin-left: 3px; }
.blog-palette-label { margin: 6px 0; font-size: 12px; color: var(--el-text-color-secondary); }
.blog-palette { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.blog-palette button:not(.el-button) { width: 22px; height: 22px; border-radius: 4px; border: 1px solid #8c939d66; cursor: pointer; }
.blog-palette button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
@media (max-width: 640px) { .blog-editor-toolbar { top: calc(var(--site-header-height, 70px) + 4px); gap: 6px; padding: 9px 0; }.blog-toolbar-group { padding-right: 5px; } }
.blog-editor-toolbar { padding: 10px; border: 1px solid var(--el-border-color); border-radius: 10px; margin-bottom: 12px; box-shadow: 0 6px 18px rgba(0, 0, 0, .12); }
.blog-editor-toolbar :deep(.el-button) { min-width: 36px; min-height: 36px; padding: 0 10px; font-size: 13px; }
.blog-editor-toolbar :deep(.el-button:focus-visible) { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
@media (max-width: 640px) { .blog-editor-toolbar { padding: 8px; } }
</style>
