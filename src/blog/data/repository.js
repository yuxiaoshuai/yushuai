import { canAuthor, requireAuthor } from './access.js'
import { createDatabase, inTransaction, openDatabase, requestResult, userError } from './database.js'
import { collectMediaIds, emptyContent, excerpt, sanitizeContent, slugify, validatePublication } from '../utils/content.js'
import { createServerBlogRepository } from './serverRepository.js'

function clone(value) { return structuredClone(value) }
function timestamp() { return new Date().toISOString() }
function id() { return globalThis.crypto.randomUUID() }
function text(value, limit = 1000) { return typeof value === 'string' ? value.slice(0, limit) : '' }

function normalizeWorking(working = {}) {
  const cover = working.cover && typeof working.cover === 'object' ? {
    mediaId: text(working.cover.mediaId, 150),
    width: Math.max(1, Math.min(20000, Number(working.cover.width) || 640)),
    height: Math.max(1, Math.min(20000, Number(working.cover.height) || 400)),
    alt: text(working.cover.alt, 1000),
  } : null
  return {
    title: text(working.title, 300),
    slug: text(working.slug, 120).trim(),
    summary: text(working.summary, 1000),
    content: sanitizeContent(working.content || emptyContent()),
    categoryId: text(working.categoryId, 150),
    tagIds: Array.isArray(working.tagIds) ? [...new Set(working.tagIds.filter(item => typeof item === 'string'))].slice(0, 50) : [],
    cover,
  }
}

function publicRecord(record) {
  // Public consumers receive only the immutable published snapshot, never the
  // working copy or its save timestamps (including on production builds).
  return clone({
    id: record.id, published: record.published, pinned: record.pinned,
    firstPublishedAt: record.firstPublishedAt, createdAt: record.published.publishedAt,
    updatedAt: record.published.updatedAt, deletedAt: null,
  })
}

function assertVersion(record, expectedVersion) {
  if (!record) throw userError('文章不存在，可能已被其他标签页删除。', 'NOT_FOUND')
  if (!Number.isInteger(expectedVersion) || record.version !== expectedVersion) {
    const error = userError('文章已在其他标签页中更新。请保留当前内容，重新加载后再继续，避免覆盖新版本。', 'VERSION_CONFLICT')
    error.currentVersion = record.version
    throw error
  }
}

function assertActive(record) {
  if (record.deletedAt) throw userError('文章已在回收站，请先恢复。', 'IN_TRASH')
}

async function assertUniqueSlug(store, slug, currentId) {
  if (!slug) return
  const articles = await requestResult(store.getAll())
  const conflict = articles.some(article => article.id !== currentId && !article.deletedAt && (
    article.working.slug === slug || article.published?.slug === slug
  ))
  if (conflict) throw userError('此文章标识已被使用，请换一个。', 'SLUG_CONFLICT')
}

async function assertTaxonomy(transaction, working) {
  const store = transaction.objectStore('terms')
  if (working.categoryId) {
    const category = await requestResult(store.get(working.categoryId))
    if (category?.kind !== 'categories') throw userError('所选分类已不存在，请重新选择。', 'TERM_NOT_FOUND')
  }
  for (const tagId of working.tagIds) {
    const tag = await requestResult(store.get(tagId))
    if (tag?.kind !== 'tags') throw userError('所选标签已不存在，请重新选择。', 'TERM_NOT_FOUND')
  }
}

function termKind(value) {
  if (['category', 'categories'].includes(value)) return 'categories'
  if (['tag', 'tags'].includes(value)) return 'tags'
  throw userError('分类或标签类型不正确。')
}

function termName(value) {
  const name = text(value, 80).trim()
  if (!name) throw userError('请填写名称。')
  return name
}

export function createBlogRepository({ isAuthor = canAuthor, indexedDB, databaseName, open } = {}) {
  const database = open || (indexedDB || databaseName ? createDatabase({ indexedDB, name: databaseName }) : openDatabase)
  const read = (stores, work) => inTransaction(database, stores, 'readonly', work)
  const write = (stores, work) => { requireAuthor(isAuthor); return inTransaction(database, stores, 'readwrite', work) }

  async function mutate(articleId, expectedVersion, transform, stores = ['articles']) {
    return write(stores, async transaction => {
      const store = transaction.objectStore('articles')
      const record = await requestResult(store.get(articleId))
      // Read, compare and write share a readwrite transaction. IndexedDB
      // serializes overlapping transactions across tabs, so a stale writer
      // cannot overwrite a newer revision between the check and commit.
      assertVersion(record, expectedVersion)
      await transform(record, transaction)
      record.version += 1
      record.updatedAt = timestamp()
      await requestResult(store.put(record))
      return clone(record)
    })
  }

  return {
    mode: 'local',
    async list({ publicOnly = false, status = 'all', search = '', categoryId = '', tagId = '', page = 1, pageSize = 10, sort = 'updated' } = {}) {
      if (!publicOnly) requireAuthor(isAuthor)
      return read(['articles', 'terms'], async transaction => {
        const records = await requestResult(transaction.objectStore('articles').getAll())
        const terms = await requestResult(transaction.objectStore('terms').getAll())
        const names = new Map(terms.map(term => [term.id, term.name]))
        const query = String(search).trim().toLocaleLowerCase()
        const items = records.filter(record => {
          if (publicOnly && (!record.published || record.deletedAt)) return false
          if (!publicOnly && status === 'trash' && !record.deletedAt) return false
          if (!publicOnly && status !== 'trash' && record.deletedAt) return false
          if (!publicOnly && status === 'draft' && record.published) return false
          if (!publicOnly && status === 'published' && !record.published) return false
          const content = publicOnly ? record.published : record.working
          if (categoryId && content.categoryId !== categoryId) return false
          if (tagId && !content.tagIds.includes(tagId)) return false
          if (query) {
            const searchable = publicOnly
              ? [content.title, content.summary || excerpt(content.content), ...content.tagIds.map(termId => names.get(termId) || '')].join(' ')
              : content.title
            if (!searchable.toLocaleLowerCase().includes(query)) return false
          }
          return true
        })
        items.sort((left, right) => {
          if (publicOnly && left.pinned !== right.pinned) return left.pinned ? -1 : 1
          const leftDate = publicOnly || sort === 'published' ? (left.published?.publishedAt || left.updatedAt) : left.updatedAt
          const rightDate = publicOnly || sort === 'published' ? (right.published?.publishedAt || right.updatedAt) : right.updatedAt
          const comparison = !publicOnly && sort === 'updated-asc' ? leftDate.localeCompare(rightDate) : rightDate.localeCompare(leftDate)
          return comparison || right.id.localeCompare(left.id)
        })
        const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
        const start = (Math.max(1, Number(page) || 1) - 1) * size
        return { items: items.slice(start, start + size).map(record => publicOnly ? publicRecord(record) : clone(record)), total: items.length }
      })
    },

    async get(articleId) {
      requireAuthor(isAuthor)
      return read(['articles'], async transaction => (await requestResult(transaction.objectStore('articles').get(articleId))) || null)
    },

    async getPublished(slug) {
      return read(['articles'], async transaction => {
        const records = await requestResult(transaction.objectStore('articles').getAll())
        const record = records.find(item => !item.deletedAt && item.published?.slug === slug)
        return record ? publicRecord(record) : null
      })
    },

    async create(initialWorking = {}) {
      return write(['articles', 'terms'], async transaction => {
        const now = timestamp()
        const working = normalizeWorking(initialWorking)
        if (!working.slug && working.title.trim()) working.slug = slugify(working.title)
        const record = { id: id(), working, published: null, version: 1, createdAt: now, updatedAt: now, firstPublishedAt: null, deletedAt: null, pinned: false }
        const store = transaction.objectStore('articles')
        await assertUniqueSlug(store, working.slug, record.id)
        await assertTaxonomy(transaction, working)
        await requestResult(store.add(record))
        return clone(record)
      })
    },

    async saveDraft(articleId, working, expectedVersion) {
      return mutate(articleId, expectedVersion, async (record, transaction) => {
        assertActive(record)
        const next = normalizeWorking(working)
        await assertUniqueSlug(transaction.objectStore('articles'), next.slug, articleId)
        await assertTaxonomy(transaction, next)
        // Do not touch published: autosave must never change the visitor view.
        record.working = next
      }, ['articles', 'terms'])
    },

    async publish(articleId, expectedVersion) {
      return mutate(articleId, expectedVersion, async (record, transaction) => {
        assertActive(record)
        const errors = validatePublication(record.working)
        if (errors.length) throw userError(errors.join('\n'))
        await assertUniqueSlug(transaction.objectStore('articles'), record.working.slug, articleId)
        await assertTaxonomy(transaction, record.working)
        const mediaIds = collectMediaIds(record.working.content)
        if (record.working.cover?.mediaId) mediaIds.push(record.working.cover.mediaId)
        for (const mediaId of new Set(mediaIds)) {
          const media = await requestResult(transaction.objectStore('media').get(mediaId))
          if (!media?.blob) throw userError('文章中的本地图片已缺失，请重新选择或移除后再发布。', 'MEDIA_MISSING')
        }
        const now = timestamp()
        record.firstPublishedAt ||= now
        record.published = { ...clone(record.working), publishedAt: record.firstPublishedAt, updatedAt: now }
      }, ['articles', 'terms', 'media'])
    },

    async unpublish(articleId, expectedVersion) {
      return mutate(articleId, expectedVersion, record => { assertActive(record); record.published = null; record.pinned = false })
    },

    async setPinned(articleId, pinned, expectedVersion) {
      return mutate(articleId, expectedVersion, record => {
        assertActive(record)
        if (!record.published) throw userError('只能置顶已发布的文章。')
        record.pinned = Boolean(pinned)
      })
    },

    async trash(articleId, expectedVersion) {
      return mutate(articleId, expectedVersion, record => { assertActive(record); record.deletedAt = timestamp(); record.pinned = false })
    },

    async restore(articleId, expectedVersion) {
      return mutate(articleId, expectedVersion, async (record, transaction) => {
        if (!record.deletedAt) throw userError('文章不在回收站。')
        // Another article may have acquired the released slug while this one
        // was in the trash. Restore content as a draft and request a new slug.
        try { await assertUniqueSlug(transaction.objectStore('articles'), record.working.slug, articleId) }
        catch (error) { if (error.code === 'SLUG_CONFLICT') record.working.slug = ''; else throw error }
        record.deletedAt = null
        record.published = null
        record.pinned = false
      })
    },

    async remove(articleId, expectedVersion) {
      return write(['articles'], async transaction => {
        const store = transaction.objectStore('articles')
        const record = await requestResult(store.get(articleId))
        assertVersion(record, expectedVersion)
        if (!record.deletedAt) throw userError('请先将文章移入回收站，再永久删除。')
        await requestResult(store.delete(articleId))
        return { id: articleId }
      })
    },

    async listTaxonomy() {
      return read(['terms'], async transaction => {
        const terms = await requestResult(transaction.objectStore('terms').getAll())
        const list = kind => terms.filter(term => term.kind === kind).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).map(({ id, name }) => ({ id, name }))
        return { categories: list('categories'), tags: list('tags') }
      })
    },

    async createTerm(kind, name) {
      const normalizedKind = termKind(kind)
      const normalizedName = termName(name)
      return write(['terms'], async transaction => {
        const store = transaction.objectStore('terms')
        const terms = await requestResult(store.getAll())
        if (terms.some(term => term.kind === normalizedKind && term.name.toLocaleLowerCase() === normalizedName.toLocaleLowerCase())) throw userError('该名称已存在。', 'TERM_CONFLICT')
        const term = { id: id(), kind: normalizedKind, name: normalizedName }
        await requestResult(store.add(term))
        return { id: term.id, name: term.name }
      })
    },

    async renameTerm(kind, termId, name) {
      const normalizedKind = termKind(kind)
      const normalizedName = termName(name)
      return write(['terms'], async transaction => {
        const store = transaction.objectStore('terms')
        const term = await requestResult(store.get(termId))
        if (!term || term.kind !== normalizedKind) throw userError('分类或标签不存在。', 'TERM_NOT_FOUND')
        const terms = await requestResult(store.getAll())
        if (terms.some(item => item.id !== termId && item.kind === normalizedKind && item.name.toLocaleLowerCase() === normalizedName.toLocaleLowerCase())) throw userError('该名称已存在。', 'TERM_CONFLICT')
        term.name = normalizedName
        await requestResult(store.put(term))
        return { id: term.id, name: term.name }
      })
    },

    async deleteTerm(kind, termId) {
      const normalizedKind = termKind(kind)
      return write(['terms', 'articles'], async transaction => {
        const terms = transaction.objectStore('terms')
        const term = await requestResult(terms.get(termId))
        if (!term || term.kind !== normalizedKind) throw userError('分类或标签不存在。', 'TERM_NOT_FOUND')
        const articles = transaction.objectStore('articles')
        const records = await requestResult(articles.getAll())
        let affectedArticles = 0
        for (const record of records) {
          let changed = false
          for (const content of [record.working, record.published].filter(Boolean)) {
            if (normalizedKind === 'categories' && content.categoryId === termId) { content.categoryId = ''; changed = true }
            if (normalizedKind === 'tags' && content.tagIds.includes(termId)) { content.tagIds = content.tagIds.filter(item => item !== termId); changed = true }
          }
          if (changed) {
            record.version += 1
            record.updatedAt = timestamp()
            await requestResult(articles.put(record))
            affectedArticles += 1
          }
        }
        await requestResult(terms.delete(termId))
        return { affectedArticles }
      })
    },
  }
}

// Keep the local factory for isolated tests and access to existing browser data.
// Application reads and writes always use the persistent server API.
export const blogRepository = createServerBlogRepository()
