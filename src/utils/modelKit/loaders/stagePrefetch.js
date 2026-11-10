// One prepared stage ahead of the presentation. Ownership transfers on take();
// cancellation disposes only stages that the scene has not taken yet.
export function createStagePrefetch(stages, load, dispose) {
  const pending = new Map()
  let cancelled = false

  function prepare(index) {
    if (cancelled || index >= stages.length || pending.has(index)) return
    const entry = { value: null, promise: null }
    entry.promise = Promise.resolve().then(() => {
      if (!cancelled) return load(stages[index], index)
    }).then((value) => {
      if (cancelled) {
        if (value) dispose(value)
        return { cancelled: true }
      }
      entry.value = value
      return { value }
    }, (error) => ({ error }))
    pending.set(index, entry)
  }

  async function take(index) {
    prepare(index)
    const entry = pending.get(index)
    if (!entry) return null
    const result = await entry.promise
    pending.delete(index)
    if (cancelled || result.cancelled) return null
    if (result.error) throw result.error
    entry.value = null
    return result.value
  }

  function cancel() {
    cancelled = true
    for (const entry of pending.values()) {
      if (entry.value) dispose(entry.value)
      entry.value = null
    }
    pending.clear()
  }

  return { prepare, take, cancel }
}
