import { computed, onBeforeUnmount, ref } from 'vue'
import { blogRepository } from '../data/repository.js'

// A monotonic edit sequence keeps a completed older save from marking newer input saved.
// The repository separately checks its persisted version inside the write transaction.
export function useBlogDraft({ working, getContent, isComposing, isPaused = () => false, hasPending = () => false, onCreated }) {
  const record = ref(null)
  const sequence = ref(0)
  const savedSequence = ref(0)
  const status = ref('saved')
  const error = ref('')
  const conflict = ref(false)
  const authRequired = ref(false)
  const saving = ref(false)
  let timer
  let flight
  let disposed = false
  let generation = 0
  const dirty = computed(() => sequence.value !== savedSequence.value)

  function schedule() {
    clearTimeout(timer)
    if (disposed || conflict.value || isComposing() || isPaused()) return
    timer = setTimeout(() => { if (dirty.value && !isPaused()) save().catch(() => {}) }, 1200)
  }
  function changed() {
    sequence.value += 1
    if (!saving.value) status.value = 'dirty'
    schedule()
  }
  function initialize(value) {
    clearTimeout(timer)
    generation += 1
    flight = null
    saving.value = false
    record.value = value
    sequence.value = 0
    savedSequence.value = 0
    conflict.value = false
    authRequired.value = false
    status.value = 'saved'
    error.value = ''
  }
  async function save() {
    clearTimeout(timer)
    const invokedIn = generation
    if (flight) {
      const result = await flight
      if (disposed || invokedIn !== generation) return result
      if (dirty.value) return save()
      return record.value
    }
    if (isComposing()) throw new Error('请完成当前输入后再保存。')
    if (conflict.value) throw new Error('另一标签页已修改这篇文章，请先处理版本冲突。')
    if (record.value && !dirty.value) return record.value
    const submitted = sequence.value
    const session = generation
    const snapshot = JSON.parse(JSON.stringify({ ...working, content: getContent() }))
    status.value = 'saving'
    saving.value = true
    error.value = ''
    authRequired.value = false
    flight = (async () => {
      try {
        const result = record.value
          ? await blogRepository.saveDraft(record.value.id, snapshot, record.value.version)
          : await blogRepository.create(snapshot)
        // A departed page or newly loaded article must ignore this old session's response.
        if (disposed || session !== generation) return result
        const created = !record.value
        record.value = result
        savedSequence.value = submitted
        status.value = dirty.value ? 'dirty' : 'saved'
        if (created) onCreated?.(result)
        return result
      } catch (cause) {
        if (disposed || session !== generation) throw cause
        status.value = 'error'
        error.value = cause.message || '保存失败，请重试。'
        conflict.value = cause.code === 'VERSION_CONFLICT'
        authRequired.value = cause.status === 401 || cause.code === 'UNAUTHORIZED'
        throw cause
      } finally {
        if (!disposed && session === generation) {
          saving.value = false
          flight = null
          if (dirty.value && status.value !== 'error') schedule()
        }
      }
    })()
    return flight
  }
  function unload(event) {
    if (dirty.value || saving.value || hasPending()) { event.preventDefault(); event.returnValue = '' }
  }
  window.addEventListener('beforeunload', unload)
  onBeforeUnmount(() => {
    disposed = true
    generation += 1
    clearTimeout(timer)
    window.removeEventListener('beforeunload', unload)
  })
  return { record, dirty, status, error, conflict, authRequired, saving, sequence, changed, schedule, initialize, save, cancelScheduled: () => clearTimeout(timer) }
}
