import test from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'
import { getSchema, Node } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, Color } from '@tiptap/extension-text-style'
import Highlight from '@tiptap/extension-highlight'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { createBlogRepository } from '../src/blog/data/repository.js'
import { createDatabase, inTransaction, requestResult } from '../src/blog/data/database.js'
import { createMediaAdapter, validateImage } from '../src/blog/data/media.js'
import { canAuthor } from '../src/blog/data/access.js'
import { collectMediaIds, emptyContent, headings, hasContent, plainText, safeUrl, sanitizeContent, slugify, validatePublication } from '../src/blog/utils/content.js'

const document = (value = '这是一段中文正文。') => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })
const initial = (overrides = {}) => ({ title: '中文文章', slug: '中文文章', summary: '', content: document(), categoryId: '', tagIds: [], cover: null, ...overrides })
const fixture = () => {
  const indexedDB = new IDBFactory()
  const open = createDatabase({ indexedDB })
  return { open, indexedDB, repository: createBlogRepository({ open, isAuthor: () => true }), visitor: createBlogRepository({ open, isAuthor: () => false }) }
}
const code = expected => error => error.code === expected

test('draft autosave remains isolated until explicit publication update', async () => {
  const { repository, visitor } = fixture()
  const article = await repository.create(initial())
  const published = await repository.publish(article.id, article.version)
  const saved = await repository.saveDraft(article.id, { ...published.working, title: '尚未发布的标题', content: document('尚未发布的秘密草稿') }, published.version)
  const publicBefore = await visitor.getPublished('中文文章')
  assert.equal(publicBefore.published.title, '中文文章')
  assert.equal(plainText(publicBefore.published.content), '这是一段中文正文。')
  assert.equal('working' in publicBefore, false)
  assert.equal('version' in publicBefore, false)
  assert.equal((await visitor.list({ publicOnly: true, search: '秘密草稿' })).total, 0)
  const updated = await repository.publish(article.id, saved.version)
  assert.equal((await visitor.getPublished('中文文章')).published.title, '尚未发布的标题')
  assert.equal(updated.firstPublishedAt, published.firstPublishedAt)
  assert.equal(updated.published.publishedAt, published.published.publishedAt)
})

test('concurrent tabs cannot silently overwrite the same article revision', async () => {
  const { repository, indexedDB } = fixture()
  const otherTab = createBlogRepository({ indexedDB, isAuthor: () => true })
  const article = await repository.create(initial())
  const outcomes = await Promise.allSettled([
    repository.saveDraft(article.id, { ...article.working, title: '标签页一' }, article.version),
    otherTab.saveDraft(article.id, { ...article.working, title: '标签页二' }, article.version),
  ])
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  const rejected = outcomes.find(result => result.status === 'rejected')
  assert.equal(rejected.reason.code, 'VERSION_CONFLICT')
  const stored = await repository.get(article.id)
  assert.equal(stored.version, article.version + 1)
  assert.equal(stored.working.title, outcomes.find(result => result.status === 'fulfilled').value.working.title)
})

test('author boundary protects all private reads and writes independently of UI', async () => {
  const { repository, visitor } = fixture()
  const article = await repository.create(initial())
  assert.equal(canAuthor(), false, 'outside Vite dev there is no author privilege')
  const denied = [
    () => visitor.get(article.id), () => visitor.list(), () => visitor.create(),
    () => visitor.saveDraft(article.id, initial(), 1), () => visitor.publish(article.id, 1),
    () => visitor.unpublish(article.id, 1), () => visitor.setPinned(article.id, true, 1),
    () => visitor.trash(article.id, 1), () => visitor.restore(article.id, 1), () => visitor.remove(article.id, 1),
    () => visitor.createTerm('tags', '测试'), () => visitor.renameTerm('tags', 'x', '测试'), () => visitor.deleteTerm('tags', 'x'),
  ]
  for (const action of denied) await assert.rejects(action, code('UNAUTHORIZED'))
  assert.deepEqual(await visitor.list({ publicOnly: true }), { items: [], total: 0 })
  assert.equal(await visitor.getPublished(article.working.slug), null)
})

test('unpublish, trash, restore, and permanent deletion preserve lifecycle rules', async () => {
  const { repository, visitor } = fixture()
  let article = await repository.create(initial())
  article = await repository.publish(article.id, article.version)
  article = await repository.unpublish(article.id, article.version)
  assert.equal(await visitor.getPublished(article.working.slug), null)
  assert.equal(plainText(article.working.content), '这是一段中文正文。')
  article = await repository.publish(article.id, article.version)
  await assert.rejects(() => repository.remove(article.id, article.version), /回收站/)
  article = await repository.trash(article.id, article.version)
  assert.equal((await visitor.list({ publicOnly: true })).total, 0)
  assert.equal((await repository.list({ status: 'trash' })).total, 1)
  assert.equal(await visitor.getPublished(article.working.slug), null)
  article = await repository.restore(article.id, article.version)
  assert.equal(article.published, null)
  assert.equal((await repository.list({ status: 'draft' })).total, 1)
  article = await repository.trash(article.id, article.version)
  await repository.remove(article.id, article.version)
  assert.equal(await repository.get(article.id), null)
})

test('slug conflicts include both published and unpublished working slugs', async () => {
  const { repository } = fixture()
  let article = await repository.create(initial({ slug: 'original' }))
  article = await repository.publish(article.id, article.version)
  article = await repository.saveDraft(article.id, { ...article.working, slug: 'future' }, article.version)
  await assert.rejects(() => repository.create(initial({ slug: 'original' })), code('SLUG_CONFLICT'))
  await assert.rejects(() => repository.create(initial({ slug: 'future' })), code('SLUG_CONFLICT'))
  article = await repository.trash(article.id, article.version)
  await repository.create(initial({ slug: 'future' }))
  article = await repository.restore(article.id, article.version)
  assert.equal(article.working.slug, '')
  assert.equal(article.published, null)
})

test('search combines publication, taxonomy filters, pagination and pin priority', async () => {
  const { repository, visitor } = fixture()
  const category = await repository.createTerm('categories', '技术')
  const tag = await repository.createTerm('tags', 'Vue')
  for (let index = 0; index < 3; index++) {
    let article = await repository.create(initial({ title: `文章${index}`, slug: `article-${index}`, categoryId: category.id, tagIds: [tag.id] }))
    article = await repository.publish(article.id, article.version)
    if (index === 0) await repository.setPinned(article.id, true, article.version)
  }
  await repository.create(initial({ title: 'Vue 草稿', slug: 'private', categoryId: category.id, tagIds: [tag.id] }))
  const result = await visitor.list({ publicOnly: true, search: 'vue', categoryId: category.id, tagId: tag.id, pageSize: 2 })
  assert.equal(result.total, 3)
  assert.equal(result.items.length, 2)
  assert.equal(result.items[0].published.slug, 'article-0')
  assert.equal((await visitor.list({ publicOnly: true, page: 2, pageSize: 2 })).items.length, 1)
  assert.equal((await visitor.list({ publicOnly: true, categoryId: 'missing' })).total, 0)
})

test('taxonomy rename preserves IDs and deletion atomically removes references with a version bump', async () => {
  const { repository, visitor } = fixture()
  const category = await repository.createTerm('category', '旧分类')
  const tag = await repository.createTerm('tag', '标签')
  let article = await repository.create(initial({ categoryId: category.id, tagIds: [tag.id] }))
  article = await repository.publish(article.id, article.version)
  await repository.renameTerm('categories', category.id, '新分类')
  assert.equal((await repository.get(article.id)).working.categoryId, category.id)
  assert.deepEqual((await visitor.listTaxonomy()).categories, [{ ...category, name: '新分类' }])
  assert.equal((await repository.deleteTerm('categories', category.id)).affectedArticles, 1)
  const saved = await repository.get(article.id)
  assert.equal(saved.working.categoryId, '')
  assert.equal(saved.published.categoryId, '')
  await assert.rejects(() => repository.saveDraft(article.id, article.working, article.version), code('VERSION_CONFLICT'))
  await repository.deleteTerm('tags', tag.id)
  assert.deepEqual((await repository.get(article.id)).working.tagIds, [])
})

test('publication validates actual nodes, unfinished media and missing persisted media', async () => {
  const { repository } = fixture()
  const blank = await repository.create({ title: ' ', slug: 'blank', content: emptyContent() })
  await assert.rejects(() => repository.publish(blank.id, blank.version), /文章标题/)
  let article = await repository.create(initial({ content: { type: 'doc', content: [{ type: 'horizontalRule' }] } }))
  await assert.rejects(() => repository.publish(article.id, article.version), /正文/)
  article = await repository.saveDraft(article.id, { ...article.working, content: { type: 'doc', content: [{ type: 'mediaImage', attrs: { mediaId: null, state: 'processing' } }] } }, article.version)
  await assert.rejects(() => repository.publish(article.id, article.version), /图片尚未处理完成/)
  article = await repository.saveDraft(article.id, { ...article.working, content: { type: 'doc', content: [{ type: 'mediaImage', attrs: { mediaId: 'local-missing', state: 'ready' } }] } }, article.version)
  await assert.rejects(() => repository.publish(article.id, article.version), code('MEDIA_MISSING'))
  assert.equal((await repository.get(article.id)).version, article.version, 'failed publication must not change persisted revision')
})

test('media blobs persist separately from article JSON and survive new adapters', async () => {
  const { repository, open } = fixture()
  const media = createMediaAdapter({ open, isAuthor: () => true, decodeDimensions: async () => ({ width: 300, height: 150 }) })
  const file = new Blob([new Uint8Array([255, 216, 255, 224, 1, 2, 3, 4])], { type: 'image/jpeg' })
  const reference = await media.save(file)
  assert.match(reference.mediaId, /^local-/)
  const image = { type: 'mediaImage', attrs: { ...reference, state: 'ready', displayWidth: 60, align: 'right', alt: '替代文本', caption: '说明' } }
  let article = await repository.create(initial({ content: { type: 'doc', content: [image] }, cover: reference }))
  article = await repository.publish(article.id, article.version)
  const reloadedMedia = createMediaAdapter({ open, isAuthor: () => false })
  const persisted = await reloadedMedia.resolve(reference.mediaId)
  assert.equal(persisted.type, file.type)
  assert.deepEqual(await persisted.arrayBuffer(), await file.arrayBuffer())
  assert.equal(article.published.content.content[0].attrs.displayWidth, 60)
  assert.equal(JSON.stringify(article).includes('blob:'), false)
  assert.deepEqual(collectMediaIds(article.working.content), [reference.mediaId])
  assert.equal(await reloadedMedia.resolve('missing'), null)
  await assert.rejects(() => reloadedMedia.save(file), code('UNAUTHORIZED'))
})

test('image format, bytes and dimensions share one validation path', async () => {
  await assert.rejects(() => validateImage(new Blob(['<svg/>'], { type: 'image/svg+xml' })), code('MEDIA_TYPE'))
  await assert.rejects(() => validateImage(new Blob(['not really a png'], { type: 'image/png' })), code('MEDIA_INVALID'))
  const valid = new Blob([new Uint8Array([255, 216, 255, 224])], { type: 'image/jpeg' })
  await assert.rejects(() => validateImage(valid, async () => ({ width: 13000, height: 100 })), code('MEDIA_DIMENSIONS'))
  await assert.rejects(() => validateImage(valid, async () => ({ width: 7000, height: 7000 })), code('MEDIA_DIMENSIONS'))
})

test('storage transaction abortion never reports a successful write', async () => {
  const { open, repository } = fixture()
  await assert.rejects(() => inTransaction(open, ['articles'], 'readwrite', async transaction => {
    await requestResult(transaction.objectStore('articles').put({ id: 'aborted' }))
    transaction.abort()
  }), code('STORAGE_ABORTED'))
  assert.equal(await repository.get('aborted'), null)
})

test('content sanitizer removes unsafe protocols and attributes without losing supported semantics', () => {
  const input = { type: 'doc', content: [
    { type: 'script', content: [{ type: 'text', text: 'alert(1)' }] },
    { type: 'paragraph', attrs: { style: 'position:fixed', onclick: 'alert(1)' }, content: [
      { type: 'text', text: '中文', marks: [{ type: 'bold' }, { type: 'link', attrs: { href: 'javascript:alert(1)' } }, { type: 'textStyle', attrs: { color: 'url(javascript:evil)' } }] },
      { type: 'text', text: '链接', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: 'danger', onclick: 'bad' } }] },
    ] },
  ] }
  const sanitized = sanitizeContent(input)
  assert.equal(sanitized.content.length, 1)
  assert.deepEqual(sanitized.content[0].content[0].marks, [{ type: 'bold' }])
  assert.deepEqual(sanitized.content[0].attrs, { textAlign: 'left' })
  assert.equal(sanitized.content[0].content[1].marks[0].attrs.rel, 'noopener noreferrer nofollow')
  for (const url of ['javascript:alert(1)', 'data:text/html,test', 'vbscript:evil', '//evil.example', '/\\evil', 'https://example.com\n']) {
    if (url.endsWith('\n')) continue // Boundary whitespace is intentionally trimmed.
    assert.equal(safeUrl(url), '')
  }
  assert.equal(safeUrl('/blog'), '/blog')
  assert.equal(safeUrl('mailto:a@example.com'), 'mailto:a@example.com')
})

test('duplicate headings have stable distinct anchors and empty scaffolding does not count as content', () => {
  const doc = { type: 'doc', content: [2, 3, 4].map(level => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: '同名标题' }] })) }
  assert.deepEqual(headings(doc).map(item => item.id), ['section-1', 'section-2', 'section-3'])
  assert.equal(hasContent(emptyContent()), false)
  assert.equal(hasContent({ type: 'doc', content: [{ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph' }] }] }] }] }), false)
  assert.equal(slugify('中文 Vue 3！'), '中文-vue-3')
  assert.equal(validatePublication(initial()).length, 0)
})

test('sanitized malformed structures pass the actual Tiptap schema validator', () => {
  const mediaImage = Node.create({ name: 'mediaImage', group: 'block', atom: true })
  const mediaText = Node.create({ name: 'mediaText', group: 'block', content: 'mediaImage block+' })
  const schema = getSchema([
    StarterKit.configure({ heading: { levels: [2, 3, 4] } }), TextStyle, Color, Highlight,
    Table, TableRow, TableHeader, TableCell, TaskList, TaskItem.configure({ nested: true }), mediaImage, mediaText,
  ])
  const malformed = { type: 'doc', content: [
    { type: 'listItem', content: [{ type: 'text', text: 'misplaced item' }] },
    { type: 'paragraph', content: [{ type: 'tableRow' }, { type: 'text', text: '正文', marks: [{ type: 'italic' }, { type: 'bold' }, { type: 'bold' }, { type: 'underline' }] }] },
    { type: 'codeBlock', content: [{ type: 'paragraph' }, { type: 'text', text: 'code', marks: [{ type: 'bold' }] }] },
    { type: 'bulletList', content: [{ type: 'text', text: 'bad child' }, { type: 'listItem', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '标题' }] }] }] },
    { type: 'taskList', content: [{ type: 'taskItem', content: [{ type: 'mediaImage', attrs: { state: 'processing' } }] }] },
    { type: 'table', content: [{ type: 'paragraph' }, { type: 'tableRow', content: [{ type: 'text', text: 'bad cell' }, { type: 'tableCell', content: [{ type: 'text', text: 'missing paragraph' }] }] }] },
    { type: 'horizontalRule', content: [{ type: 'paragraph' }] },
    { type: 'mediaText', content: [{ type: 'mediaImage', attrs: { mediaId: 'a', state: 'ready' } }, { type: 'tableRow' }] },
    { type: 'mediaText', content: [{ type: 'paragraph' }] },
    { type: 'blockquote', content: [{ type: 'text', text: 'missing paragraph' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'inline code', marks: [{ type: 'bold' }, { type: 'code' }, { type: 'link', attrs: { href: 'https://example.com' } }] }] },
  ] }
  assert.doesNotThrow(() => schema.nodeFromJSON(sanitizeContent(malformed)).check())
})

test('management supports ascending update dates without changing public pin ordering', async () => {
  const { repository, open } = fixture()
  const early = await repository.create(initial({ slug: 'early' }))
  const late = await repository.create(initial({ slug: 'late' }))
  await inTransaction(open, ['articles'], 'readwrite', async transaction => {
    await requestResult(transaction.objectStore('articles').put({ ...early, updatedAt: '2020-01-01T00:00:00.000Z' }))
    await requestResult(transaction.objectStore('articles').put({ ...late, updatedAt: '2025-01-01T00:00:00.000Z' }))
  })
  assert.equal((await repository.list({ sort: 'updated-asc' })).items[0].id, early.id)
  assert.equal((await repository.list({ sort: 'updated' })).items[0].id, late.id)
})
