<template>
  <section class="blog-page blog-manage">
    <div class="blog-page-heading"><h1>文章管理</h1><div class="blog-actions"><ElButton @click="router.push('/blog')">博客</ElButton><ElButton @click="termsOpen = true">分类与标签</ElButton><ElButton type="primary" @click="router.push('/blog/write')">写文章</ElButton><ElButton :loading="locking" :disabled="Boolean(busyId)" @click="lock">退出管理</ElButton></div></div>
    <LocalModeNotice/>
    <ElTabs v-model="status"><ElTabPane label="全部" name="all"/><ElTabPane label="草稿" name="draft"/><ElTabPane label="已发布" name="published"/><ElTabPane label="回收站" name="trash"/></ElTabs>
    <div class="blog-filters"><ElInput v-model="search" clearable placeholder="搜索文章标题" aria-label="搜索文章标题"/><ElSelect v-model="categoryId" clearable placeholder="全部分类" aria-label="分类筛选"><ElOption v-for="term in terms.categories" :key="term.id" :label="term.name" :value="term.id"/></ElSelect><ElSelect v-model="sort" aria-label="更新时间排序"><ElOption label="最近更新" value="updated"/><ElOption label="最早更新" value="updated-asc"/></ElSelect></div>
    <ElAlert v-if="error" type="error" :title="error" :closable="false"><ElButton text @click="load">重试</ElButton><RouterLink v-if="authRequired" :to="authorUnlockUrl('/blog/manage')">重新验证管理密码</RouterLink></ElAlert>
    <p v-if="loading" role="status" class="blog-muted">正在读取文章…</p>
    <ElEmpty v-else-if="!items.length && !error" :description="search || categoryId ? '没有符合条件的文章' : status === 'trash' ? '回收站为空' : '暂无文章'"/>
    <div v-else class="manage-rows" :aria-busy="loading">
      <article v-for="article in items" :key="article.id" class="manage-row">
        <div><h2><RouterLink v-if="!article.deletedAt" :to="`/blog/edit/${article.id}`">{{ article.working.title || '未命名文章' }}</RouterLink><span v-else>{{ article.working.title || '未命名文章' }}</span></h2><p class="row-meta"><ElTag size="small" :type="article.deletedAt ? 'info' : article.published ? 'success' : 'warning'">{{ article.deletedAt ? '回收站' : article.published ? '已发布' : '草稿' }}</ElTag><span v-if="article.pinned">置顶</span><span>{{ categoryName(article.working.categoryId) }}</span><time :datetime="article.updatedAt">{{ formatDate(article.updatedAt) }}</time></p></div>
        <div class="row-actions">
          <ElButton text :disabled="Boolean(busyId)" @click="preview(article)">预览</ElButton>
          <template v-if="!article.deletedAt">
            <ElButton text :disabled="Boolean(busyId)" @click="router.push(`/blog/edit/${article.id}`)">编辑</ElButton>
            <ElDropdown trigger="click" :disabled="Boolean(busyId)" @command="command => act(command, article)"><ElButton :loading="busyId === article.id">操作<ElIcon><ArrowDown/></ElIcon></ElButton><template #dropdown><ElDropdownMenu><ElDropdownItem command="publish">{{ article.published ? '更新发布' : '发布文章' }}</ElDropdownItem><ElDropdownItem v-if="article.published" command="unpublish">取消发布</ElDropdownItem><ElDropdownItem v-if="article.published" command="pin">{{ article.pinned ? '取消置顶' : '置顶' }}</ElDropdownItem><ElDropdownItem divided command="trash">移入回收站</ElDropdownItem></ElDropdownMenu></template></ElDropdown>
          </template>
          <template v-else><ElButton :loading="busyId === article.id" :disabled="Boolean(busyId)" @click="act('restore', article)">恢复为草稿</ElButton><ElButton type="danger" plain :disabled="Boolean(busyId)" @click="act('remove', article)">永久删除</ElButton></template>
        </div>
      </article>
    </div>
    <ElPagination v-if="total > pageSize" v-model:current-page="page" :page-size="pageSize" :total="total" layout="prev, pager, next" :pager-count="5"/>
    <TaxonomyManager v-model="termsOpen" :terms="terms" @changed="refresh"/>
    <ArticlePreview v-model="previewOpen" :working="previewWorking" :categories="terms.categories" :tags="terms.tags"/>
  </section>
</template>
<script setup>
import { onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElDropdown, ElDropdownItem, ElDropdownMenu, ElEmpty, ElIcon, ElInput, ElMessage, ElMessageBox, ElOption, ElPagination, ElSelect, ElTabPane, ElTabs, ElTag } from 'element-plus'
import { ArrowDown } from '@element-plus/icons-vue'
import LocalModeNotice from '@/blog/components/LocalModeNotice.vue'
import TaxonomyManager from '@/blog/components/TaxonomyManager.vue'
import ArticlePreview from '@/blog/components/ArticlePreview.vue'
import { blogRepository } from '@/blog/data/repository.js'
import { authorUnlockUrl, lockAuthorAccess } from '@/blog/data/access.js'
import { emptyContent } from '@/blog/utils/content.js'
import '@/blog/styles/blog.css'
const router = useRouter(), status = ref('all'), search = ref(''), categoryId = ref(''), page = ref(1), sort = ref('updated')
const items = ref([]), total = ref(0), pageSize = 10, terms = ref({ categories: [], tags: [] }), termsOpen = ref(false)
const loading = ref(false), error = ref(''), busyId = ref(''), previewOpen = ref(false), previewWorking = ref({ content: emptyContent() })
const locking = ref(false), authRequired = ref(false)
let timer, request = 0
const categoryName = id => terms.value.categories.find(term => term.id === id)?.name || ''
const formatDate = value => value ? new Date(value).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }) : ''
async function load() {
  const current = ++request; loading.value = true; error.value = ''; authRequired.value = false
  try {
    const result = await blogRepository.list({ status: status.value, search: search.value.trim(), categoryId: categoryId.value, page: page.value, pageSize, sort: sort.value })
    if (current !== request) return
    items.value = result.items; total.value = result.total
    if (page.value > 1 && !items.value.length) page.value = Math.max(1, Math.ceil(total.value / pageSize))
  } catch(e) { if (current === request) { error.value = e.message; authRequired.value = e.status === 401 || e.code === 'UNAUTHORIZED' } } finally { if (current === request) loading.value = false }
}
async function lock() {
  if (locking.value || busyId.value) return
  locking.value = true
  try { await lockAuthorAccess(); await router.replace('/blog') }
  catch (cause) { ElMessage.error(cause.message || '退出管理失败，请重试。') }
  finally { locking.value = false }
}
async function refresh() { try { terms.value = await blogRepository.listTaxonomy(); await load() } catch(e) { error.value = e.message } }
function preview(article) { previewWorking.value = JSON.parse(JSON.stringify(article.working)); previewOpen.value = true }
async function act(command, article) {
  if (busyId.value) return
  busyId.value = article.id
  try {
    if (command === 'unpublish' || command === 'remove') await ElMessageBox.confirm(command === 'remove' ? '永久删除这篇文章后无法恢复。是否继续？' : '取消后将从网站阅读列表移除，工作副本仍会保留。', command === 'remove' ? '永久删除' : '取消发布', { type: 'warning', confirmButtonText: '确认', cancelButtonText: '取消' })
    if (command === 'pin') await blogRepository.setPinned(article.id, !article.pinned, article.version)
    else await blogRepository[command](article.id, article.version)
    await load()
    ElMessage.success(command === 'publish' ? '文章已发布到网站' : '操作已保存')
  } catch(e) { if (e !== 'cancel' && e !== 'close') { if (e.code === 'VERSION_CONFLICT') await refresh(); error.value = e.message || '操作失败，请重试。'; authRequired.value = e.status === 401 || e.code === 'UNAUTHORIZED'; ElMessage.error(error.value) } } finally { busyId.value = '' }
}
watch(search, () => { clearTimeout(timer); timer = setTimeout(() => { if (page.value !== 1) page.value = 1; else load() }, 300) })
watch([status, categoryId, sort], () => { if (page.value !== 1) page.value = 1; else load() })
watch(page, load)
onBeforeUnmount(() => { clearTimeout(timer); ++request })
document.title = '文章管理 · YuShuai'
refresh()
</script>
<style scoped>
.blog-page-heading{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:16px}.blog-page-heading h1{font-size:30px;margin:0}.manage-row{display:flex;justify-content:space-between;align-items:center;gap:20px;border-bottom:1px solid var(--site-border);padding:24px 0;min-width:0}.manage-row>div:first-child{min-width:0}.manage-row h2{font-size:18px;line-height:1.6;margin:0 0 8px;overflow-wrap:anywhere}.row-meta{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:13px;color:var(--site-muted);margin:0}.row-actions{display:flex;align-items:center;flex-shrink:0;gap:4px}.row-actions .el-button+.el-button{margin:0}.el-pagination{margin-top:24px}@media(max-width:720px){.manage-row{align-items:flex-start;flex-direction:column;gap:12px}.row-actions{align-self:flex-end;flex-wrap:wrap}.blog-page-heading h1{width:100%}}
</style>
