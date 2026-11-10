<template>
  <section class="blog-page blog-list-page">
    <header class="blog-list-heading">
      <h1>博客</h1>
    </header>
    <div class="blog-filters list-filters">
      <ElInput v-model="searchInput" clearable placeholder="搜索标题、摘要或标签" aria-label="搜索文章" @input="searchChanged">
        <template #prefix><ElIcon><Search /></ElIcon></template>
      </ElInput>
      <ElSelect :model-value="categoryId" clearable placeholder="全部分类" aria-label="筛选文章分类" @change="value => setFilters({ category: value })">
        <ElOption v-for="category in terms.categories" :key="category.id" :label="category.name" :value="category.id" />
      </ElSelect>
      <ElSelect :model-value="tagId" clearable placeholder="全部标签" aria-label="筛选文章标签" @change="value => setFilters({ tag: value })">
        <ElOption v-for="tag in terms.tags" :key="tag.id" :label="tag.name" :value="tag.id" />
      </ElSelect>
      <ElButton v-if="filtered" text @click="clearFilters">清除条件</ElButton>
    </div>

    <ElAlert v-if="error" type="error" :title="error" :closable="false" show-icon>
      <ElButton text @click="load">重试</ElButton>
    </ElAlert>
    <div v-else-if="loading" class="list-loading" role="status" aria-label="正在读取文章"><ElSkeleton :rows="5" animated /></div>
    <ElEmpty v-else-if="!items.length" :description="filtered ? '没有符合条件的文章' : '暂无已发布文章'">
      <ElButton v-if="filtered" @click="clearFilters">清除条件</ElButton>
    </ElEmpty>
    <div v-else class="reading-list" :aria-busy="loading">
      <article v-for="article in items" :key="article.id" class="reading-list-item">
        <div class="list-item-copy">
          <div class="list-item-meta">
            <ElTag v-if="article.pinned" size="small" effect="plain">置顶</ElTag>
            <time v-if="validDate(article.published.publishedAt)" :datetime="article.published.publishedAt">{{ formatDate(article.published.publishedAt) }}</time>
            <button v-if="categoryName(article.published.categoryId)" class="metadata-filter" type="button" @click="setFilters({ category: article.published.categoryId })">{{ categoryName(article.published.categoryId) }}</button>
          </div>
          <h2><RouterLink :to="articleLocation(article)">{{ article.published.title }}</RouterLink></h2>
          <p v-if="summary(article)" class="list-item-summary">{{ summary(article) }}</p>
          <div v-if="article.published.tagIds.length" class="list-item-tags">
            <button v-for="tag in articleTags(article)" :key="tag.id" class="metadata-filter tag-filter" type="button" @click="setFilters({ tag: tag.id })">{{ tag.name }}</button>
          </div>
        </div>
        <div v-if="article.published.cover" class="list-cover">
          <MediaFigure :attrs="article.published.cover" :zoom="false" compact />
        </div>
      </article>
    </div>
    <ElPagination v-if="!error && total > pageSize" :current-page="page" :page-size="pageSize" :total="total" :pager-count="5" layout="prev, pager, next" aria-label="文章分页" @current-change="changePage" />
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElEmpty, ElIcon, ElInput, ElOption, ElPagination, ElSelect, ElSkeleton, ElTag } from 'element-plus'
import { Search } from '@element-plus/icons-vue'
import MediaFigure from '@/blog/components/MediaFigure.vue'
import { useBlogSeo } from '@/blog/composables/useBlogSeo.js'
import { blogRepository } from '@/blog/data/repository.js'
import { excerpt } from '@/blog/utils/content.js'
import '@/blog/styles/blog.css'
import '@/blog/styles/content.css'

const route = useRoute(), router = useRouter()
const items = ref([]), total = ref(0), terms = ref({ categories: [], tags: [] })
const loading = ref(false), error = ref(''), searchInput = ref(''), pageSize = 10
let debounce, request = 0
const queryValue = key => {
  const value = route.query[key]
  return typeof value === 'string' ? value : Array.isArray(value) && typeof value[0] === 'string' ? value[0] : ''
}
const categoryId = computed(() => queryValue('category'))
const tagId = computed(() => queryValue('tag'))
const page = computed(() => {
  const value = Number(queryValue('page'))
  return Number.isSafeInteger(value) && value > 0 ? value : 1
})
const filtered = computed(() => Boolean(searchInput.value.trim() || categoryId.value || tagId.value))
const categoryName = id => terms.value.categories.find(term => term.id === id)?.name || ''
const articleTags = article => article.published.tagIds.map(id => terms.value.tags.find(tag => tag.id === id)).filter(Boolean).slice(0, 3)
const validDate = value => Boolean(value) && Number.isFinite(new Date(value).getTime())
const formatDate = value => validDate(value) ? new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) : ''
const summary = article => article.published.summary.trim() || excerpt(article.published.content)
const articleLocation = article => ({ name: 'BlogArticle', params: { slug: article.published.slug }, query: { from: route.fullPath } })

function setFilters(overrides = {}, requestedPage = 1) {
  clearTimeout(debounce)
  const next = { q: searchInput.value.trim(), category: categoryId.value, tag: tagId.value, ...overrides }
  if (requestedPage > 1) next.page = String(requestedPage)
  for (const key of Object.keys(next)) if (!next[key]) delete next[key]
  router.replace({ name: 'Blog', query: next })
}
function searchChanged() { clearTimeout(debounce); debounce = setTimeout(() => setFilters(), 300) }
function changePage(value) { setFilters({}, searchInput.value.trim() === queryValue('q').trim() ? value : 1) }
function clearFilters() { searchInput.value = ''; setFilters({ q: '', category: '', tag: '' }) }

async function load() {
  const current = ++request
  loading.value = true; error.value = ''
  try {
    const [result, taxonomy] = await Promise.all([
      blogRepository.list({ publicOnly: true, search: queryValue('q'), categoryId: categoryId.value, tagId: tagId.value, page: page.value, pageSize }),
      blogRepository.listTaxonomy(),
    ])
    if (current !== request) return
    items.value = result.items; total.value = result.total; terms.value = taxonomy
    if (page.value > 1 && !items.value.length) setFilters({}, Math.max(1, Math.ceil(result.total / pageSize)))
  } catch (cause) { if (current === request) error.value = cause.message || '文章读取失败，请重试。' }
  finally { if (current === request) loading.value = false }
}

// Query parameters are the persisted filter state, including when returning
// from an article or moving through browser history.
watch(() => [route.query.q, route.query.category, route.query.tag, route.query.page], () => {
  clearTimeout(debounce)
  searchInput.value = queryValue('q')
  load()
}, { immediate: true })
onBeforeUnmount(() => { clearTimeout(debounce); ++request })
useBlogSeo('博客', 'YuShuai 的博客文章。')
</script>

<style scoped>
.blog-list-page{max-width:980px;margin:auto}.blog-list-heading{display:flex;align-items:center;justify-content:space-between;gap:20px;margin-bottom:24px}.blog-list-heading h1{font-size:32px;margin:0}.list-loading{padding:30px 0}.list-filters{margin-bottom:12px}.list-filters>.el-input{flex:1 1 270px}.list-filters>.el-select{flex:0 1 160px}.reading-list-item{display:flex;gap:28px;align-items:center;padding:30px 0;border-bottom:1px solid var(--site-border);min-width:0}.list-item-copy{min-width:0;flex:1}.list-item-meta{display:flex;align-items:center;flex-wrap:wrap;gap:12px;color:var(--site-muted);font-size:13px}.reading-list-item h2{margin:10px 0;font-size:23px;line-height:1.5;overflow-wrap:anywhere}.reading-list-item h2 a{color:var(--site-heading);text-decoration:none}.reading-list-item h2 a:hover{color:var(--site-accent, #40b4ff)}.list-item-summary{font-size:15px;line-height:1.85;margin:0;color:var(--site-text);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}.list-item-tags{display:flex;flex-wrap:wrap;gap:12px;margin-top:14px}.metadata-filter{padding:0;border:0;font:inherit;background:transparent;color:var(--site-muted);cursor:pointer;text-align:left}.metadata-filter:hover{color:var(--site-accent, #40b4ff)}.metadata-filter:focus-visible{outline:2px solid var(--site-accent, #40b4ff);outline-offset:4px;border-radius:2px}.tag-filter{font-size:12px;padding:3px 8px;border:1px solid var(--site-border);border-radius:5px}.list-cover{flex:0 0 168px;min-width:0;display:block;color:var(--site-muted)}.list-cover :deep(figure){margin:0;width:100%!important}.list-cover :deep(img){width:100%;aspect-ratio:3/2;object-fit:cover}.el-pagination{margin-top:28px;justify-content:center}@media(max-width:600px){.blog-list-heading{align-items:flex-start;gap:14px;flex-wrap:wrap}.blog-list-heading h1{font-size:28px}.reading-list-item{gap:16px;padding:24px 0;align-items:flex-start}.reading-list-item h2{font-size:20px}.list-cover{flex-basis:96px;margin-top:30px}.list-filters>.el-select{flex:1 1 135px}.list-item-summary{font-size:14px;-webkit-line-clamp:3}}@media(max-width:380px){.reading-list-item{flex-direction:column}.list-cover{width:150px;flex-basis:auto;margin-top:0}}
</style>
