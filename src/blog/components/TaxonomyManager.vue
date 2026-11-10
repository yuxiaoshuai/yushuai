<template>
  <ElDialog :model-value="modelValue" title="分类与标签" width="min(520px, 94vw)" :append-to-body="false" @update:model-value="$emit('update:modelValue', $event)">
    <ElTabs v-model="kind"><ElTabPane label="分类" name="categories"/><ElTabPane label="标签" name="tags"/></ElTabs>
    <div class="taxonomy-add"><ElInput v-model="name" placeholder="新名称" maxlength="30" @keyup.enter="create"/><ElButton :loading="busy" @click="create">添加</ElButton></div>
    <p v-if="error" role="alert">{{ error }}</p>
    <ul class="taxonomy-terms"><li v-for="term in terms[kind]" :key="term.id"><span>{{ term.name }}</span><ElButton text :disabled="busy" @click="rename(term)">重命名</ElButton><ElButton text type="danger" :disabled="busy" @click="remove(term)">删除</ElButton></li></ul>
    <ElEmpty v-if="!terms[kind]?.length" description="暂无内容" :image-size="60"/>
  </ElDialog>
</template>
<script setup>
import { ref } from 'vue'
import { ElDialog, ElTabs, ElTabPane, ElInput, ElButton, ElEmpty, ElMessageBox } from 'element-plus'
import { blogRepository } from '../data/repository.js'
const props = defineProps({ modelValue: Boolean, terms: { type: Object, required: true } })
const emit = defineEmits(['update:modelValue', 'changed'])
const kind = ref('categories'), name = ref(''), busy = ref(false), error = ref('')
async function run(fn) {
  if (busy.value) return
  busy.value = true; error.value = ''
  try { await fn(); emit('changed') } catch (e) { if (e !== 'cancel' && e !== 'close') error.value = e.message || '操作失败。' } finally { busy.value = false }
}
function create() { if (name.value.trim()) run(async () => { await blogRepository.createTerm(kind.value, name.value.trim()); name.value = '' }) }
function rename(term) { run(async () => { const { value } = await ElMessageBox.prompt('引用将保留，所有文章中的名称会同步更新。', '重命名', { inputValue: term.name, inputValidator: v => Boolean(v?.trim()) || '请输入名称' }); await blogRepository.renameTerm(kind.value, term.id, value.trim()) }) }
function remove(term) { run(async () => { await ElMessageBox.confirm(`删除“${term.name}”会移除所有工作副本和已发布版本中的关联，正文会保留。`, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }); await blogRepository.deleteTerm(kind.value, term.id) }) }
</script>
<style scoped>.taxonomy-add{display:flex;gap:8px}.taxonomy-terms{padding:0;list-style:none}.taxonomy-terms li{display:flex;align-items:center;padding:8px 0;border-bottom:1px solid var(--site-border)}.taxonomy-terms span{flex:1;overflow-wrap:anywhere}</style>
