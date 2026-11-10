<template>
  <ElDrawer :model-value="modelValue" title="文章设置" size="min(420px, 100vw)" :append-to-body="false" @update:model-value="$emit('update:modelValue', $event)">
    <ElForm label-position="top">
      <ElFormItem label="摘要"><ElInput v-model="working.summary" type="textarea" :rows="4" maxlength="300" show-word-limit placeholder="留空时从正文提取"/></ElFormItem>
      <ElFormItem label="分类"><ElSelect :model-value="working.categoryId" filterable allow-create default-first-option clearable placeholder="选择或输入新分类" @change="selectCategory"><ElOption v-for="term in terms.categories" :key="term.id" :label="term.name" :value="term.id"/></ElSelect></ElFormItem>
      <ElFormItem label="标签"><ElSelect :model-value="working.tagIds" multiple filterable allow-create default-first-option placeholder="选择或输入新标签" @change="selectTags"><ElOption v-for="term in terms.tags" :key="term.id" :label="term.name" :value="term.id"/></ElSelect></ElFormItem>
      <ElButton text @click="$emit('manage-terms')">管理分类与标签</ElButton>
      <ElFormItem label="访问标识（slug）"><ElInput :model-value="working.slug" maxlength="120" @update:model-value="v => { working.slug = v; $emit('slug-edited') }"/><small>使用中文、字母、数字和短横线；发布时校验唯一性。</small></ElFormItem>
      <ElFormItem label="封面（可选）">
        <div class="cover-settings"><MediaFigure v-if="working.cover" :attrs="working.cover" :compact="true"/><input ref="picker" type="file" hidden :accept="MEDIA_LIMITS.accept" @change="coverSelected"/><ElButton :loading="coverBusy" @click="picker.click()">{{ working.cover ? '更换封面' : '选择封面' }}</ElButton><ElButton v-if="working.cover" text :disabled="coverBusy" @click="working.cover = null">移除</ElButton></div>
      </ElFormItem>
      <p v-if="error" role="alert">{{ error }}</p>
    </ElForm>
  </ElDrawer>
</template>
<script setup>
import { onBeforeUnmount, ref } from 'vue'
import { ElDrawer, ElForm, ElFormItem, ElInput, ElSelect, ElOption, ElButton } from 'element-plus'
import { blogRepository } from '../data/repository.js'
import { MEDIA_LIMITS, mediaAdapter } from '../data/media.js'
import MediaFigure from './MediaFigure.vue'
const props = defineProps({ modelValue: Boolean, working: { type: Object, required: true }, terms: { type: Object, required: true } })
const emit = defineEmits(['update:modelValue', 'terms-changed', 'manage-terms', 'slug-edited', 'processing'])
const picker = ref(), coverBusy = ref(false), error = ref('')
let active = true, categoryRequest = 0, tagsRequest = 0
onBeforeUnmount(() => { active = false; categoryRequest++; tagsRequest++ })
async function selectCategory(value) {
  const request = ++categoryRequest
  try {
    const id = !value || props.terms.categories.some(t => t.id === value) ? value : (await blogRepository.createTerm('categories', value)).id
    if (!active || request !== categoryRequest) return
    props.working.categoryId = id; emit('terms-changed')
  } catch(e) { if (active && request === categoryRequest) error.value = e.message }
}
async function selectTags(values) {
  const request = ++tagsRequest
  try {
    const ids = []; for (const value of values) ids.push(props.terms.tags.some(t => t.id === value) ? value : (await blogRepository.createTerm('tags', value)).id)
    if (!active || request !== tagsRequest) return
    props.working.tagIds = ids; emit('terms-changed')
  } catch(e) { if (active && request === tagsRequest) error.value = e.message }
}
async function coverSelected(event) {
  const file = event.target.files?.[0]; event.target.value = ''; if (!file || coverBusy.value) return
  coverBusy.value = true; emit('processing', true); error.value = ''
  try { const saved = await mediaAdapter.save(file); if (active) props.working.cover = { ...saved, alt: file.name } } catch(e) { if (active) error.value = e.message } finally { if (active) { coverBusy.value = false; emit('processing', false) } }
}
</script>
<style scoped>.el-select,.cover-settings{width:100%}small{color:var(--site-muted);line-height:1.7;margin-top:8px}</style>
