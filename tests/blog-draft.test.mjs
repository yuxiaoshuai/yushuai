import test from 'node:test'
import assert from 'node:assert/strict'
import { createRenderer, reactive } from 'vue'
import { useBlogDraft } from '../src/blog/composables/useBlogDraft.js'
import { blogRepository } from '../src/blog/data/repository.js'

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function fixture(options = {}) {
  globalThis.window = new EventTarget()
  const renderer = createRenderer({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    setText() {}, setElementText() {}, parentNode() {}, nextSibling() {}, patchProp() {}, insert() {}, remove() {},
  })
  const working = reactive({ title: '起始内容' })
  let draft
  const app = renderer.createApp({ setup() { draft = useBlogDraft({ working, getContent: () => ({ type: 'doc', content: [] }), isComposing: () => false, ...options }); return () => null } })
  app.mount({})
  return { draft, working, close: () => app.unmount() }
}

test('completed older save cannot mark later input saved', async () => {
  const original = blogRepository.saveDraft, pending = deferred()
  blogRepository.saveDraft = () => pending.promise
  const { draft, working, close } = fixture()
  try {
    draft.initialize({ id: 'one', version: 1 })
    draft.changed(); const saving = draft.save()
    working.title = '保存期间继续输入'; draft.changed()
    pending.resolve({ id: 'one', version: 2 })
    await saving
    assert.equal(draft.dirty.value, true)
    assert.equal(draft.status.value, 'dirty')
    assert.equal(working.title, '保存期间继续输入')
  } finally { close(); blogRepository.saveDraft = original }
})

test('switching article invalidates old flight and queued save continuation', async () => {
  const original = blogRepository.saveDraft, pending = deferred()
  let calls = 0
  blogRepository.saveDraft = () => { calls++; return pending.promise }
  const { draft, close } = fixture()
  try {
    draft.initialize({ id: 'old', version: 1 }); draft.changed()
    const first = draft.save(), duplicate = draft.save()
    draft.initialize({ id: 'new', version: 8 }); draft.changed()
    pending.resolve({ id: 'old', version: 2 })
    await Promise.all([first, duplicate])
    assert.equal(draft.record.value.id, 'new')
    assert.equal(draft.record.value.version, 8)
    assert.equal(draft.dirty.value, true)
    assert.equal(calls, 1)
  } finally { close(); blogRepository.saveDraft = original }
})

test('unmounted editor never navigates back when a delayed first save finishes', async () => {
  const original = blogRepository.create, pending = deferred()
  blogRepository.create = () => pending.promise
  let navigated = false
  const { draft, close } = fixture({ onCreated: () => { navigated = true } })
  try {
    draft.changed(); const saving = draft.save(); close()
    pending.resolve({ id: 'late', version: 1 }); await saving
    assert.equal(navigated, false)
  } finally { blogRepository.create = original }
})

test('quota failure keeps dirty input; retry is marked saved only after completion', async () => {
  const original = blogRepository.create
  blogRepository.create = async () => { throw new Error('空间不足') }
  const { draft, working, close } = fixture()
  try {
    working.title = '未丢失'; draft.changed()
    await assert.rejects(draft.save(), /空间不足/)
    assert.equal(draft.status.value, 'error'); assert.equal(draft.dirty.value, true)
    const pending = deferred(); blogRepository.create = () => pending.promise
    const retry = draft.save()
    assert.equal(draft.status.value, 'saving')
    pending.resolve({ id: 'saved', version: 1 }); await retry
    assert.equal(draft.status.value, 'saved'); assert.equal(working.title, '未丢失')
  } finally { close(); blogRepository.create = original }
})

test('refresh protection includes pending media even after placeholder was persisted', () => {
  const { draft, close } = fixture({ hasPending: () => true })
  try {
    draft.initialize({ id: 'one', version: 1 })
    const event = new Event('beforeunload', { cancelable: true })
    Object.defineProperty(event, 'returnValue', { value: true, writable: true })
    window.dispatchEvent(event)
    assert.equal(event.defaultPrevented, true)
  } finally { close() }
})

test('expired authentication preserves dirty input and offers reauthentication before retry', async () => {
  const original = blogRepository.create
  blogRepository.create = async () => { throw Object.assign(new Error('登录已失效'), { status: 401, code: 'UNAUTHORIZED' }) }
  const { draft, working, close } = fixture()
  try {
    working.title = '保留的输入'; draft.changed()
    await assert.rejects(draft.save(), /登录已失效/)
    assert.equal(draft.authRequired.value, true)
    assert.equal(draft.dirty.value, true)
    assert.equal(working.title, '保留的输入')
    blogRepository.create = async () => ({ id: 'saved', version: 1 })
    await draft.save()
    assert.equal(draft.authRequired.value, false)
    assert.equal(draft.dirty.value, false)
  } finally { close(); blogRepository.create = original }
})
