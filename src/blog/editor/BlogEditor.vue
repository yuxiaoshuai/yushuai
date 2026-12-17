<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import StarterKit from '@tiptap/starter-kit'
import { Color, TextStyle } from '@tiptap/extension-text-style'
import Highlight from '@tiptap/extension-highlight'
import TextAlign from '@tiptap/extension-text-align'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { createLowlight } from 'lowlight'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import json from 'highlight.js/lib/languages/json'
import bash from 'highlight.js/lib/languages/bash'
import python from 'highlight.js/lib/languages/python'
import plaintext from 'highlight.js/lib/languages/plaintext'
import { ElMessage } from 'element-plus'
import EditorToolbar from './EditorToolbar.vue'
import { MediaImage, MediaText } from './extensions/media.js'
import { MEDIA_LIMITS, mediaAdapter } from '../data/media.js'
import { emptyContent, safeUrl, sanitizeContent } from '../utils/content.js'
import '../styles/content.css'

const props = defineProps({ modelValue: { type: Object, default: emptyContent } })
const emit = defineEmits(['change', 'composition', 'save'])
const lowlight = createLowlight({ javascript, typescript, css, xml, json, bash, python, plaintext })
const picker = ref(null)
const isComposing = ref(false)
const docRevision = ref(0)
const processingCount = ref(0)
let destroyed = false
let pickerTarget = null
let mediaRecoveryQueued = false
const filesById = new Map()
const processing = new Set()
const newId = () => globalThis.crypto?.randomUUID?.() || `image-${Date.now()}-${Math.random().toString(36).slice(2)}`

function recoverContent(value) {
  const content = sanitizeContent(value || emptyContent())
  const visit = node => {
    if (node.type === 'mediaImage' && node.attrs?.state === 'processing') {
      node.attrs = { ...node.attrs, state: 'error', error: '此前的图片处理未完成，请重新选择图片。' }
    }
    node.content?.forEach(visit)
  }
  visit(content)
  return content
}
function cleanPastedHTML(html) {
  const document = new DOMParser().parseFromString(html, 'text/html')
  document.querySelectorAll('script,style,iframe,object,embed,form,input,button,svg,img').forEach(node => node.remove())
  document.querySelectorAll('*').forEach(element => {
    const localMedia = element.matches('figure[data-blog-media]') && /^[a-zA-Z0-9_-]{1,150}$/.test(element.getAttribute('data-media-id') || '')
    const localLayout = element.matches('div[data-blog-media-text]')
    for (const attribute of [...element.attributes]) {
      if (attribute.name === 'href') {
        const url = safeUrl(attribute.value)
        if (url) element.setAttribute('href', url)
        else element.removeAttribute('href')
      } else if (localMedia && ['data-blog-media', 'data-media-id', 'width', 'height', 'displaywidth', 'align', 'alt', 'caption'].includes(attribute.name)) {
        // Internal copy/paste keeps stable references, never a source URL.
      } else if (localLayout && ['data-blog-media-text', 'side'].includes(attribute.name)) {
        // Keep the isolated layout only; external CSS is still stripped.
      } else if (!['colspan', 'rowspan', 'start', 'checked', 'data-type'].includes(attribute.name)) element.removeAttribute(attribute.name)
    }
  })
  return document.body.innerHTML
}
const editor = useEditor({
  content: recoverContent(props.modelValue),
  extensions: [
    StarterKit.configure({
      heading: { levels: [2, 3, 4] },
      codeBlock: false,
      // Loading or merely focusing an existing document must not mutate it and
      // trigger autosave. Media insertion adds its own following paragraph.
      trailingNode: false,
      link: { openOnClick: false, autolink: true, defaultProtocol: 'https', isAllowedUri: url => Boolean(safeUrl(url)), HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow' } },
    }),
    TextStyle, Color, Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'], alignments: ['left', 'center', 'right'] }),
    Table.configure({ resizable: true, allowTableNodeSelection: true }), TableRow, TableHeader, TableCell,
    TaskList, TaskItem.configure({ nested: true }),
    CodeBlockLowlight.configure({ lowlight, defaultLanguage: 'plaintext' }), MediaImage, MediaText,
  ],
  editorProps: {
    attributes: { class: 'blog-prose blog-editable', 'aria-label': '文章正文', role: 'textbox', 'aria-multiline': 'true', spellcheck: 'false' },
    transformPastedHTML: cleanPastedHTML,
    handlePaste(view, event) {
      const files = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith('image/'))
      if (!files.length) return false
      event.preventDefault()
      insertImages(files)
      return true
    },
    handleDrop(view, event, slice, moved) {
      if (moved) return false
      const files = Array.from(event.dataTransfer?.files || []).filter(file => file.type.startsWith('image/'))
      if (!files.length) return false
      event.preventDefault()
      const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
      insertImages(files, { position })
      return true
    },
    handleDOMEvents: {
      compositionstart() { isComposing.value = true; emit('composition', true); return false },
      compositionend() {
        isComposing.value = false
        emit('composition', false)
        return false
      },
    },
    handleKeyDown(view, event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
        emit('save')
        return true
      }
      return false
    },
  },
  onTransaction({ transaction }) {
    if (pickerTarget?.bookmark && transaction.docChanged) pickerTarget.bookmark = pickerTarget.bookmark.map(transaction.mapping)
    if (transaction.docChanged) { docRevision.value++; recoverInterruptedMedia() }
  },
  // Notify the page cheaply. It reads getJSON once after its debounce or on an
  // explicit save, rather than serializing a long document on every keystroke.
  onUpdate() { emit('change') },
  onCreate({ editor: instance }) {
    instance.storage.mediaImage.actions = { replace: chooseReplacement, retry: retryImage, remove: removeImage }
  },
})

watch(() => props.modelValue, (value) => {
  if (!editor.value || !value) return
  editor.value.commands.setContent(recoverContent(value), { emitUpdate: false })
})
const hasPendingMedia = computed(() => {
  void docRevision.value
  void processingCount.value
  let pending = false
  editor.value?.state.doc.descendants(node => { if (node.type.name === 'mediaImage' && node.attrs.state === 'processing') pending = true })
  return pending
})

function findImage(uploadId) {
  let found = null
  editor.value?.state.doc.descendants((node, pos) => {
    if (node.type.name === 'mediaImage' && node.attrs.uploadId === uploadId) found = { node, pos }
  })
  return found
}
function recoverInterruptedMedia() {
  if (mediaRecoveryQueued) return
  mediaRecoveryQueued = true
  // Undo can restore a deleted placeholder after its async task has finished.
  // Defer until new insertions have registered their files/tasks, then convert
  // genuinely interrupted nodes to an actionable error instead of spinning.
  queueMicrotask(() => {
    mediaRecoveryQueued = false
    if (destroyed || !editor.value || editor.value.isDestroyed) return
    const missing = []
    editor.value.state.doc.descendants((node, pos) => {
      if (node.type.name === 'mediaImage' && node.attrs.state === 'processing' && !processing.has(node.attrs.uploadId)) {
        const file = filesById.get(node.attrs.uploadId)
        if (file) processImage(file, node.attrs.uploadId)
        else missing.push({ node, pos })
      }
    })
    if (!missing.length) return
    const transaction = editor.value.state.tr
    missing.forEach(({ node, pos }) => transaction.setNodeMarkup(pos, undefined, { ...node.attrs, state: 'error', error: '图片处理已中断，请重新选择图片。' }))
    editor.value.view.dispatch(transaction.setMeta('addToHistory', false))
  })
}
function updateImage(uploadId, attributes) {
  if (destroyed || !editor.value || editor.value.isDestroyed) return
  const current = findImage(uploadId)
  // Async processing always finds its placeholder in the CURRENT document. A
  // deleted placeholder stays deleted; continued typing cannot shift insertion.
  if (!current) { filesById.delete(uploadId); return }
  const transaction = editor.value.state.tr.setNodeMarkup(current.pos, undefined, { ...current.node.attrs, ...attributes }).setMeta('addToHistory', false)
  editor.value.view.dispatch(transaction)
}
async function processImage(file, uploadId) {
  if (processing.has(uploadId)) return
  processing.add(uploadId)
  processingCount.value++
  try {
    const saved = await mediaAdapter.save(file)
    updateImage(uploadId, { ...saved, state: 'ready', error: '' })
    filesById.delete(uploadId)
  } catch (error) {
    const message = error?.message || '图片上传失败，请重试或重新选择。'
    updateImage(uploadId, { state: 'error', error: message })
  } finally {
    processing.delete(uploadId)
    processingCount.value--
  }
}
function placeholder(uploadId) {
  return { type: 'mediaImage', attrs: { uploadId, state: 'processing', mediaId: null, displayWidth: 100, align: 'center', alt: '', caption: '', error: '' } }
}
function insertImages(input, options = {}) {
  if (!editor.value || destroyed) return
  const files = Array.from(input || [])
  if (!files.length) return
  const entries = files.map(file => ({ file, uploadId: newId() }))
  const nodes = entries.map(({ uploadId }) => options.side ? {
    type: 'mediaText', attrs: { side: options.side }, content: [placeholder(uploadId), { type: 'paragraph' }],
  } : placeholder(uploadId))
  nodes.push({ type: 'paragraph' })
  let position = options.position ?? editor.value.state.selection.from
  const resolved = editor.value.state.doc.resolve(position)
  for (let depth = resolved.depth; depth > 0; depth--) {
    if (resolved.node(depth).type.name === 'mediaText') {
      // Each media/text block owns exactly one image. New images belong after
      // that block, rather than becoming unsupported nested layout children.
      position = resolved.after(depth)
    }
  }
  const inserted = editor.value.chain().focus().insertContentAt(position, nodes).run()
  if (!inserted) return ElMessage.error('此处无法插入图片，请将光标移到正文段落。')
  // All placeholders are inserted in order before any file can finish.
  entries.forEach(({ file, uploadId }) => { filesById.set(uploadId, file); processImage(file, uploadId) })
}
function chooseImages(side = null) {
  pickerTarget = { bookmark: editor.value.state.selection.getBookmark(), side }
  picker.value?.click()
}
function chooseReplacement(position) {
  if (!editor.value) return
  const node = editor.value.state.doc.nodeAt(position)
  if (node?.type.name !== 'mediaImage') return
  const uploadId = node.attrs.uploadId || newId()
  if (!node.attrs.uploadId) editor.value.view.dispatch(editor.value.state.tr.setNodeMarkup(position, undefined, { ...node.attrs, uploadId }).setMeta('addToHistory', false))
  pickerTarget = { replaceId: uploadId }
  picker.value?.click()
}
function fileSelected(event) {
  const files = Array.from(event.target.files || [])
  event.target.value = ''
  const target = pickerTarget
  pickerTarget = null
  if (!files.length || !target) return
  if (target.replaceId) {
    const current = findImage(target.replaceId)
    if (!current) return
    const uploadId = newId()
    editor.value.view.dispatch(editor.value.state.tr.setNodeMarkup(current.pos, undefined, { ...current.node.attrs, uploadId, mediaId: null, width: null, height: null, state: 'processing', error: '' }))
    filesById.set(uploadId, files[0])
    processImage(files[0], uploadId)
  } else {
    let position = editor.value.state.selection.from
    try { position = target.bookmark.resolve(editor.value.state.doc).from } catch { /* Keep current insertion position if the bookmarked paragraph was removed. */ }
    insertImages(files, { position, side: target.side })
  }
}
function retryImage(uploadId) {
  const file = filesById.get(uploadId)
  const current = findImage(uploadId)
  if (!current) return
  if (!file) return chooseReplacement(current.pos)
  updateImage(uploadId, { state: 'processing', error: '' })
  processImage(file, uploadId)
}
function removeImage(position) {
  const instance = editor.value
  const node = instance?.state.doc.nodeAt(position)
  if (node?.type.name !== 'mediaImage') return
  const resolved = instance.state.doc.resolve(position)
  if (resolved.parent.type.name === 'mediaText') {
    const start = resolved.before()
    instance.chain().focus().deleteRange({ from: start, to: start + resolved.parent.nodeSize }).run()
  } else instance.chain().focus().deleteRange({ from: position, to: position + node.nodeSize }).run()
  filesById.delete(node.attrs.uploadId)
}
onBeforeUnmount(() => {
  destroyed = true
  filesById.clear()
  pickerTarget = null
})
defineExpose({
  getJSON: () => editor.value?.getJSON() || recoverContent(props.modelValue),
  focus: () => editor.value?.commands.focus(),
  isComposing,
  hasPendingMedia,
  insertImages,
  insertMediaText: side => chooseImages(side),
})
</script>

<template>
  <div class="blog-editor">
    <EditorToolbar v-if="editor" :editor="editor" @images="chooseImages()" @media-text="chooseImages" />
    <input ref="picker" class="blog-image-input" type="file" :accept="MEDIA_LIMITS.accept" multiple aria-label="选择本地图片" @change="fileSelected" @cancel="pickerTarget = null" />
    <EditorContent :editor="editor" />
    <p class="blog-editor-hint">支持粘贴或拖入 JPG、PNG、WebP 图片。 · Ctrl/⌘ + S 保存草稿</p>
  </div>
</template>

<style scoped>
.blog-editor { min-width: 0; }
.blog-image-input { display: none; }
.blog-editor :deep(.blog-editable) { min-height: 440px; outline: none; padding: 24px 0 70px; }
.blog-editor :deep(.blog-editable > p:first-child:last-child:empty::before) { content: '开始写作…'; float: left; color: var(--el-text-color-placeholder); pointer-events: none; height: 0; }
.blog-editor :deep(.ProseMirror-selectednode), .blog-editor :deep(.blog-media.is-selected) { outline: 2px solid var(--el-color-primary); outline-offset: 3px; }
.blog-editor :deep(.blog-image-actions), .blog-editor :deep(.blog-layout-actions) { display: flex; justify-content: center; flex-wrap: wrap; gap: 6px; margin: 8px 0; opacity: .75; font-size: 12px; line-height: 1.5; }
.blog-editor :deep(.blog-image-actions .el-button + .el-button), .blog-editor :deep(.blog-layout-actions .el-button + .el-button) { margin-left: 0; }
.blog-editor :deep(.blog-media:hover .blog-image-actions), .blog-editor :deep(.blog-media-text:hover .blog-layout-actions) { opacity: 1; }
.blog-editor :deep(.blog-media-text) { display: block; padding: 10px; border: 1px dashed var(--el-border-color); border-radius: 6px; }
.blog-editor :deep(.blog-media-text__content) { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); column-gap: 24px; }
.blog-editor :deep(.blog-media-text__content > .blog-media) { grid-column: 1; grid-row: 1 / span 100; margin-top: 0; align-self: start; }
.blog-editor :deep(.blog-media-text__content > :not(.blog-media)) { grid-column: 2; min-width: 0; }
.blog-editor :deep(.blog-media-text[data-side='right'] > .blog-media-text__content > .blog-media) { grid-column: 2; }
.blog-editor :deep(.blog-media-text[data-side='right'] > .blog-media-text__content > :not(.blog-media)) { grid-column: 1; }
.blog-editor :deep(.blog-media-placeholder) { display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 12px; min-height: 140px; padding: 18px; background: var(--el-fill-color-light); border: 1px dashed var(--el-border-color); border-radius: 4px; font-size: 14px; text-align: center; }
.blog-editor :deep(.blog-media-error) { color: var(--el-color-danger); }
.blog-editor :deep(.column-resize-handle) { position: absolute; right: -2px; top: 0; bottom: -2px; width: 4px; background: var(--el-color-primary-light-5); pointer-events: none; }
.blog-editor :deep(.resize-cursor) { cursor: col-resize; }
.blog-editor :deep(.selectedCell::after) { position: absolute; inset: 0; content: ''; background: var(--el-color-primary-light-8); opacity: .6; pointer-events: none; }
.blog-editor :deep(td), .blog-editor :deep(th) { position: relative; }
.blog-editor-hint { font-size: 12px; color: var(--el-text-color-secondary); margin: 10px 0; }
@media (max-width: 640px) {
  .blog-editor :deep(.blog-editable) { min-height: 360px; }
  .blog-editor :deep(.blog-media-text__content) { display: flex; flex-direction: column; gap: 0; }
}
.blog-editor :deep(.blog-editable) { box-sizing: border-box; min-height: max(440px, 50vh); padding: 24px clamp(20px, 4vw, 40px) 72px; border: 1px solid var(--el-border-color); border-radius: 12px; background: color-mix(in srgb, var(--el-text-color-primary) 3%, var(--el-bg-color)); line-height: 1.8; transition: border-color .2s, box-shadow .2s; }
.blog-editor :deep(.blog-editable:focus) { border-color: var(--el-color-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--el-color-primary) 16%, transparent); }
.blog-editor :deep(.blog-editable > p:first-child:last-child:has(> br.ProseMirror-trailingBreak:only-child)::before) { content: '开始写作…'; float: left; height: 0; color: var(--el-text-color-placeholder); pointer-events: none; }
@media (max-width: 640px) { .blog-editor :deep(.blog-editable) { min-height: 360px; padding: 20px 20px 56px; } }
</style>
