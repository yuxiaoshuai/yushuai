<template>
  <section class="blog-page article-page">
    <div class="article-actions">
      <ElButton text :icon="ArrowLeft" @click="router.push(returnTo)">返回列表</ElButton>
      <div v-if="article" class="article-actions-right">
        <ElButton :icon="Link" @click="copyArticleLink">复制文章链接</ElButton>
      </div>
    </div>
    <div v-if="loading" class="article-loading" role="status" aria-label="正在读取文章"><ElSkeleton :rows="10" animated /></div>
    <ElAlert v-else-if="error" type="error" :title="error" :closable="false" show-icon><ElButton text @click="load">重试</ElButton></ElAlert>
    <ElEmpty v-else-if="!article" description="文章不存在、尚未发布或已被删除"><ElButton @click="router.push(returnTo)">返回博客</ElButton></ElEmpty>
    <div v-else class="article-layout" :class="{ 'has-toc': articleHeadings.length }">
      <article class="article-main">
        <header class="article-heading">
          <h1>{{ article.published.title }}</h1>
          <div class="article-metadata">
            <time v-if="validDate(article.published.publishedAt)" :datetime="article.published.publishedAt" :title="dateTime(article.published.publishedAt)">{{ formatDate(article.published.publishedAt) }}</time>
            <span v-if="wasUpdated">更新于 <time :datetime="article.published.updatedAt" :title="dateTime(article.published.updatedAt)">{{ formatDate(article.published.updatedAt) }}</time></span>
            <RouterLink v-if="category" :to="{ name: 'Blog', query: { category: category.id } }">{{ category.name }}</RouterLink>
          </div>
          <div v-if="articleTags.length" class="article-tags"><RouterLink v-for="tag in articleTags" :key="tag.id" :to="{ name: 'Blog', query: { tag: tag.id } }">{{ tag.name }}</RouterLink></div>
          <p v-if="blogRepository.mode === 'local'" class="local-reading-note">本地阅读版本，仅当前浏览器可见。</p>
        </header>
        <div id="blog-article-body"><ArticleBody :content="article.published.content" @headings="articleHeadings = $event" /></div>
        <footer class="article-footer"><ElButton text :icon="ArrowLeft" @click="router.push(returnTo)">返回列表</ElButton><ElButton text :icon="Top" @click="backToTop">回到顶部</ElButton></footer>
      </article>
      <ArticleToc v-if="articleHeadings.length" :headings="articleHeadings" content-id="blog-article-body" />
    </div>
  </section>
</template>

<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { ElAlert, ElButton, ElEmpty, ElMessage, ElSkeleton } from 'element-plus'
import { ArrowLeft, Link, Top } from '@element-plus/icons-vue'
import ArticleBody from '@/blog/components/ArticleBody.vue'
import ArticleToc from '@/blog/components/ArticleToc.vue'
import { useBlogSeo } from '@/blog/composables/useBlogSeo.js'
import { blogRepository } from '@/blog/data/repository.js'
import { excerpt } from '@/blog/utils/content.js'
import '@/blog/styles/blog.css'
import '@/blog/styles/content.css'

const route = useRoute(), router = useRouter()
const article = ref(null), terms = ref({ categories: [], tags: [] }), articleHeadings = ref([])
const loading = ref(false), error = ref('')
let request = 0
const returnTo = computed(() => {
  const value = Array.isArray(route.query.from) ? route.query.from[0] : route.query.from
  return typeof value === 'string' && (value === '/blog' || value.startsWith('/blog?')) ? value : '/blog'
})
const category = computed(() => terms.value.categories.find(term => term.id === article.value?.published.categoryId))
const articleTags = computed(() => (article.value?.published.tagIds || []).map(id => terms.value.tags.find(tag => tag.id === id)).filter(Boolean))
const validDate = value => Boolean(value) && Number.isFinite(new Date(value).getTime())
const formatDate = value => validDate(value) ? new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) : ''
const dateTime = value => validDate(value) ? new Date(value).toLocaleString('zh-CN') : ''
const wasUpdated = computed(() => {
  const published = article.value?.published
  return published && validDate(published.publishedAt) && validDate(published.updatedAt) && new Date(published.updatedAt).getTime() > new Date(published.publishedAt).getTime()
})

async function load() {
  const current = ++request, slug = String(route.params.slug || '')
  loading.value = true; error.value = ''; article.value = null; articleHeadings.value = []
  try {
    const [record, taxonomy] = await Promise.all([blogRepository.getPublished(slug), blogRepository.listTaxonomy()])
    if (current !== request) return
    article.value = record; terms.value = taxonomy
  } catch (cause) { if (current === request) error.value = cause.message || '文章读取失败，请重试。' }
  finally { if (current === request) loading.value = false }
}

async function copyArticleLink() {
  if (!article.value?.published) return
  const path = router.resolve({ name: 'BlogArticle', params: { slug: article.value.published.slug } }).href
  const url = new URL(path, window.location.origin).href
  try {
    if (!navigator.clipboard?.writeText) throw new Error('当前浏览器未开放剪贴板，请从地址栏复制链接。')
    await navigator.clipboard.writeText(url)
    ElMessage.success(blogRepository.mode === 'local' ? '链接已复制；本地文章仅在当前浏览器可用' : '文章链接已复制')
  } catch { ElMessage.error('复制失败，请从浏览器地址栏复制文章链接。') }
}
function backToTop() { window.scrollTo({ top: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }) }

watch(() => route.params.slug, load, { immediate: true })
onBeforeUnmount(() => { ++request })
useBlogSeo(
  computed(() => article.value?.published.title || (loading.value ? '博客' : '文章不可用')),
  computed(() => article.value ? article.value.published.summary.trim() || excerpt(article.value.published.content) : 'YuShuai 的博客文章。'),
)
</script>

<style scoped>
.article-page{max-width:1120px;margin:auto}.article-actions{display:flex;justify-content:space-between;gap:12px;align-items:center;margin-bottom:26px}.article-actions-right{display:flex;gap:10px;flex-wrap:wrap}.article-actions-right .el-button+.el-button{margin-left:0}.article-loading{max-width:760px;margin:40px auto}.article-layout{min-width:0;max-width:780px;margin:auto}.article-layout.has-toc{display:grid;grid-template-columns:minmax(0,780px) 200px;align-items:start;gap:56px;max-width:none}.article-main{min-width:0}.article-heading{margin-bottom:40px}.article-heading h1{font-size:clamp(28px,3.2vw,40px);line-height:1.45;margin:0 0 20px;font-weight:650;color:var(--site-heading);overflow-wrap:anywhere}.article-metadata{display:flex;align-items:center;flex-wrap:wrap;gap:9px 16px;color:var(--site-muted);font-size:13px;line-height:1.7}.article-metadata a{color:var(--site-accent, #40b4ff);text-decoration:none}.article-tags{display:flex;flex-wrap:wrap;gap:10px;margin-top:14px}.article-tags a{font-size:12px;line-height:1.5;padding:3px 8px;border:1px solid var(--site-border);border-radius:5px;color:var(--site-muted);text-decoration:none}.article-tags a:hover{color:var(--site-accent, #40b4ff)}.local-reading-note{font-size:12px;color:var(--site-muted);margin:18px 0 0}.article-footer{display:flex;justify-content:space-between;gap:16px;margin-top:56px;padding-top:22px;border-top:1px solid var(--site-border)}#blog-article-body{min-width:0}@media(max-width:900px){.article-layout.has-toc{display:block;max-width:780px}.article-heading{margin-bottom:32px}}@media(max-width:560px){.article-actions{gap:8px;align-items:flex-start}.article-actions-right{justify-content:flex-end;gap:6px}.article-actions-right .el-button{padding:8px 10px}.article-heading h1{font-size:28px}.article-footer{margin-top:38px}}
</style>
