<template>
  <section class="blog-page blog-writing">
    <div v-if="loading" class="blog-muted">正在读取文章…</div>
    <ElResult v-else-if="loadError" icon="error" title="无法打开文章" :sub-title="loadError"><template #extra><ElButton @click="load">重试</ElButton><ElButton @click="router.push('/blog/manage')">文章管理</ElButton></template></ElResult>
    <template v-else>
      <div class="writing-bar">
        <ElButton @click="router.push('/blog/manage')">返回</ElButton>
        <span class="save-status" role="status" aria-live="polite">{{ statusLabel }}</span>
        <ElButton :loading="draft.saving.value" :disabled="publishing || composing" @click="manualSave">保存草稿</ElButton>
        <ElButton :disabled="publishing" @click="preview">预览</ElButton>
        <ElButton @click="settingsOpen = true">文章设置</ElButton>
        <ElButton type="primary" :loading="publishing" :disabled="draft.saving.value || composing || coverBusy || draft.conflict.value" @click="publish">{{ draft.record.value?.published ? '更新发布' : '发布文章' }}</ElButton>
      </div>
      <ElAlert v-if="draft.error.value" :title="draft.error.value" type="error" :closable="false" show-icon>
        <template #default><ElButton v-if="!draft.conflict.value" text @click="manualSave">重试保存</ElButton><a v-if="draft.authRequired.value" :href="authorUnlockUrl(route.path)" target="_blank" rel="noopener">在新标签页重新验证密码，保留当前输入</a><template v-else-if="draft.conflict.value"><span>当前输入仍保留。可保存为新草稿，或重新载入服务器上的版本。</span><ElButton text :disabled="recovering" @click="saveConflictCopy">另存为新草稿</ElButton><ElButton text @click="reloadConflict">重新载入</ElButton></template></template>
      </ElAlert>
      <ElInput v-model="working.title" class="article-title-input" placeholder="文章标题" maxlength="160" aria-label="文章标题"/>
      <BlogEditor :key="editorKey" ref="editor" :model-value="initialContent" @change="bodyChanged" @composition="compositionChanged" @save="manualSave"/>
      <p class="blog-muted word-count">{{ wordCount }} 字</p>
      <ArticleSettings v-model="settingsOpen" :working="working" :terms="terms" @slug-edited="slugManual = true" @terms-changed="loadTerms" @manage-terms="termsOpen = true" @processing="coverBusy = $event"/>
      <TaxonomyManager v-model="termsOpen" :terms="terms" @changed="taxonomyChanged"/>
      <ArticlePreview v-model="previewOpen" :working="previewWorking" :published-at="draft.record.value?.firstPublishedAt" :categories="terms.categories" :tags="terms.tags" @closed="editor?.focus()"/>
    </template>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { ElInput, ElButton, ElAlert, ElResult, ElMessage, ElMessageBox } from 'element-plus'
import BlogEditor from '@/blog/editor/BlogEditor.vue'
import ArticleSettings from '@/blog/components/ArticleSettings.vue'
import TaxonomyManager from '@/blog/components/TaxonomyManager.vue'
import ArticlePreview from '@/blog/components/ArticlePreview.vue'
import { useBlogDraft } from '@/blog/composables/useBlogDraft.js'
import { blogRepository } from '@/blog/data/repository.js'
import { authorUnlockUrl, refreshAuthorAccess, requireAuthor } from '@/blog/data/access.js'
import { emptyContent, plainText, slugify } from '@/blog/utils/content.js'
import '@/blog/styles/blog.css'
import '@/blog/styles/content.css'

const route = useRoute(), router = useRouter()
const fresh = () => ({ title: '', summary: '', slug: '', categoryId: '', tagIds: [], cover: null, content: emptyContent() })
const working = reactive(fresh()), terms = ref({ categories: [], tags: [] })
const editor = ref(), initialContent = ref(emptyContent()), editorKey = ref(0)
const loading = ref(true), loadError = ref(''), composing = ref(false), coverBusy = ref(false), publishing = ref(false)
const settingsOpen = ref(false), termsOpen = ref(false), previewOpen = ref(false), previewWorking = ref(fresh())
const slugManual = ref(false), wordCount = ref(0), recovering = ref(false)
let initialized = false, countTimer, loadSequence = 0
const content = () => editor.value?.getJSON() || initialContent.value
const draft = useBlogDraft({ working, getContent: content, isComposing: () => composing.value,
  isPaused: () => publishing.value || recovering.value || !initialized,
  hasPending: () => coverBusy.value || editor.value?.hasPendingMedia || publishing.value || recovering.value,
  onCreated: record => { router.replace({ name: 'BlogEdit', params: { id: record.id } }) },
})
const statusLabel = computed(() => ({ saved: draft.record.value ? '已保存' : '未保存', dirty: '未保存', saving: '保存中…', error: '保存失败' })[draft.status.value])

watch(() => [working.title, working.summary, working.slug, working.categoryId, working.tagIds, working.cover], () => { if (initialized) draft.changed() }, { deep: true, flush: 'sync' })
watch(() => working.title, value => {
  if (initialized && !slugManual.value && !draft.record.value?.firstPublishedAt) working.slug = slugify(value)
}, { flush: 'sync' })
async function loadTerms() { terms.value = await blogRepository.listTaxonomy() }
async function load() {
  const ticket = ++loadSequence
  const requestedId = route.params.id ? String(route.params.id) : ''
  initialized = false; loading.value = true; loadError.value = ''
  composing.value = false; coverBusy.value = false
  settingsOpen.value = false; previewOpen.value = false; termsOpen.value = false
  draft.initialize(null)
  try {
    await loadTerms()
    const record = requestedId ? await blogRepository.get(requestedId) : null
    if (ticket !== loadSequence) return
    if (requestedId && (!record || record.deletedAt)) throw new Error('文章不存在或已在回收站。')
    Object.assign(working, record ? JSON.parse(JSON.stringify(record.working)) : fresh())
    initialContent.value = working.content
    wordCount.value = plainText(working.content).replace(/\s/g, '').length
    slugManual.value = Boolean(record?.working.slug)
    editorKey.value += 1
    draft.initialize(record)
    document.title = `${record ? '编辑文章' : '写文章'} · YuShuai`
    await nextTick(); initialized = true
  } catch (e) { if (ticket === loadSequence) loadError.value = e.message } finally { if (ticket === loadSequence) loading.value = false }
}
function bodyChanged() {
  if (!initialized) return
  draft.changed()
  clearTimeout(countTimer)
  countTimer = setTimeout(() => { wordCount.value = plainText(content()).replace(/\s/g, '').length }, 500)
}
function compositionChanged(value) { composing.value = value; if (!value) draft.schedule() }
async function manualSave() {
  if (publishing.value || recovering.value || !initialized) return
  try { await recheckAccess(); await draft.save() }
  catch (e) { ElMessage.error(e.message) }
}
async function recheckAccess() {
  if (!draft.authRequired.value) return
  await refreshAuthorAccess({ force: true })
  requireAuthor()
  draft.authRequired.value = false
  draft.error.value = ''
  draft.status.value = draft.dirty.value ? 'dirty' : 'saved'
}
function showMutationError(cause) {
  if (cause.status === 401 || cause.code === 'UNAUTHORIZED' || cause.code === 'VERSION_CONFLICT') {
    draft.authRequired.value = cause.status === 401 || cause.code === 'UNAUTHORIZED'
    draft.conflict.value = cause.code === 'VERSION_CONFLICT'
    draft.error.value = cause.message
    draft.status.value = 'error'
  }
  ElMessage.error(cause.message)
}
function preview() { previewWorking.value = JSON.parse(JSON.stringify({ ...working, content: content() })); previewOpen.value = true }
async function publish() {
  if (publishing.value || coverBusy.value) return
  publishing.value = true
  draft.cancelScheduled()
  try {
    if (editor.value?.hasPendingMedia) throw new Error('请等待图片处理完成，或移除失败的图片。')
    await recheckAccess()
    const record = await draft.save()
    const submitted = draft.sequence.value
    const result = await blogRepository.publish(record.id, record.version)
    // Publishing uses the already persisted working copy; later typing stays dirty.
    draft.record.value = result
    if (draft.sequence.value !== submitted) draft.schedule()
    ElMessage.success('文章已发布到网站')
  } catch (e) { showMutationError(e) }
  finally { publishing.value = false; if (draft.dirty.value) draft.schedule() }
}
async function confirmLeave(to) {
  if (to?.name === 'BlogEdit' && to.params.id === draft.record.value?.id) return true
  if (publishing.value || recovering.value) { ElMessage.info('正在完成操作，请稍候。'); return false }
  if (!draft.dirty.value && !draft.saving.value && !coverBusy.value && !editor.value?.hasPendingMedia) return true
  try { await ElMessageBox.confirm('仍有未保存内容或正在处理的图片，离开可能丢失这些修改。', '离开编辑器', { confirmButtonText: '离开', cancelButtonText: '继续编辑', type: 'warning' }); return true } catch { return false }
}
async function reloadConflict() {
  try { await ElMessageBox.confirm('重新载入会丢弃当前未保存修改，建议先另存为新草稿。', '重新载入', { confirmButtonText: '重新载入', cancelButtonText: '取消' }); await load() } catch {}
}
async function saveConflictCopy() {
  if (recovering.value) return
  recovering.value = true
  try {
    const snapshot = JSON.parse(JSON.stringify({ ...working, content: content(), slug: `${slugify(working.title).slice(0, 100).replace(/-+$/g, '') || 'article'}-${Date.now().toString(36)}` }))
    const submitted = draft.sequence.value
    const record = await blogRepository.create(snapshot)
    const newerInput = draft.sequence.value !== submitted
    initialized = false; working.slug = snapshot.slug; draft.initialize(record); initialized = true
    if (newerInput) draft.changed()
    await router.replace({ name: 'BlogEdit', params: { id: record.id } }); ElMessage.success('已保留为新草稿')
  } catch(e) { showMutationError(e) } finally { recovering.value = false; if (draft.dirty.value) draft.schedule() }
}
async function taxonomyChanged() {
  await loadTerms()
  // Taxonomy removal changes article versions; never silently adopt that version over local edits.
  if (draft.record.value) {
    const latest = await blogRepository.get(draft.record.value.id)
    if (latest?.version !== draft.record.value.version) {
      if (!draft.dirty.value) await load()
      else { draft.conflict.value = true; draft.error.value = '分类或标签已更新，请保留当前修改或重新载入。'; draft.status.value = 'error' }
    }
  }
}
function keydown(event) { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!composing.value) manualSave() } }
window.addEventListener('keydown', keydown)
onBeforeRouteLeave(confirmLeave)
onBeforeRouteUpdate(async to => { if (to.params.id === draft.record.value?.id) return true; return confirmLeave() })
watch(() => route.params.id, id => { if (id !== draft.record.value?.id) load() })
onBeforeUnmount(() => { ++loadSequence; clearTimeout(countTimer); window.removeEventListener('keydown', keydown) })
load()
</script>

<style scoped>
.blog-writing{max-width:1080px;margin:auto;min-width:0}.writing-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:26px}.writing-bar .el-button+.el-button{margin-left:0}.save-status{font-size:13px;color:var(--site-muted);margin-right:auto;min-width:65px}.article-title-input{margin:12px 0 24px}.article-title-input :deep(.el-input__wrapper){box-shadow:none;background:transparent;padding:10px 0}.article-title-input :deep(.el-input__inner){font-size:clamp(24px,4vw,34px);font-weight:600;height:1.7em;color:var(--site-heading)}.word-count{text-align:right;font-size:13px;margin-top:16px}@media(max-width:600px){.writing-bar{gap:8px}.writing-bar .el-button{padding:8px 10px}.save-status{flex:1}.writing-bar .el-button:first-child{margin-right:0}}
.writing-bar { padding-bottom: 16px; border-bottom: 1px solid var(--el-border-color); }
.writing-bar :deep(.el-button) { min-height: 36px; }
.article-title-input :deep(.el-input__wrapper) { border-bottom: 1px solid var(--el-border-color); border-radius: 0; transition: border-color .2s; }
.article-title-input :deep(.el-input__wrapper.is-focus) { border-bottom-color: var(--el-color-primary); }
</style>
