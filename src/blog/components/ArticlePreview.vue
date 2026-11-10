<template>
  <ElDialog :model-value="modelValue" class="blog-dialog" title="文章预览" fullscreen destroy-on-close :append-to-body="false" @update:model-value="$emit('update:modelValue', $event)" @closed="$emit('closed')">
    <article class="blog-preview-article">
      <header>
        <h1>{{ working?.title || '未命名文章' }}</h1>
        <div class="blog-meta">
          <time v-if="publishedAt" :datetime="publishedAt">{{ formatDate(publishedAt) }}</time>
          <span v-else>未发布</span>
          <span v-if="category">{{ category.name }}</span>
          <span v-for="tag in selectedTags" :key="tag.id">{{ tag.name }}</span>
          <span v-if="hasUpdate">更新于 {{ formatDate(updatedAt) }}</span>
        </div>
      </header>
      <ArticleBody :content="working?.content" anchor-prefix="preview-" />
    </article>
  </ElDialog>
</template>

<script setup>
import { computed } from 'vue'
import { ElDialog } from 'element-plus'
import ArticleBody from './ArticleBody.vue'
import '../styles/blog.css'

const props = defineProps({ modelValue: Boolean, working: { type: Object, required: true }, publishedAt: { type: String, default: '' }, updatedAt: { type: String, default: '' }, categories: { type: Array, default: () => [] }, tags: { type: Array, default: () => [] } })
defineEmits(['update:modelValue', 'closed'])
const category = computed(() => props.categories.find(item => item.id === props.working?.categoryId))
const selectedTags = computed(() => props.tags.filter(item => props.working?.tagIds?.includes(item.id)))
const hasUpdate = computed(() => props.updatedAt && props.publishedAt && props.updatedAt !== props.publishedAt)
function formatDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }) }
</script>
