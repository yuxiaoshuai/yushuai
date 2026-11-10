import { canAuthor, requireAuthor } from './access.js'
import { blogApi } from './server.js'
import { sanitizeContent } from '../utils/content.js'

const segment = value => encodeURIComponent(String(value))
const snapshot = working => ({ ...structuredClone(working), content: sanitizeContent(working?.content) })

export function createServerBlogRepository({ request = blogApi, isAuthor = canAuthor } = {}) {
  const author = (path, options) => { requireAuthor(isAuthor); return request(path, options) }
  const articlePath = id => `/articles/${segment(id)}`
  const mutate = (id, action, expectedVersion) => author(`${articlePath(id)}/${action}`, { method: 'POST', body: { expectedVersion } })
  async function nullable(path, privateRead = false) {
    try { return await (privateRead ? author(path) : request(path)) }
    catch (error) { if (error.status === 404) return null; throw error }
  }
  return {
    mode: 'server',
    list(query = {}) { return (query.publicOnly ? request : author)('/articles', { query }) },
    get(id) { return nullable(articlePath(id), true) },
    getPublished(slug) { return nullable(`/published/${segment(slug)}`) },
    create(working = {}) { return author('/articles', { method: 'POST', body: { working: snapshot(working) } }) },
    saveDraft(id, working, expectedVersion) { return author(`${articlePath(id)}/draft`, { method: 'PUT', body: { working: snapshot(working), expectedVersion } }) },
    publish(id, version) { return mutate(id, 'publish', version) },
    unpublish(id, version) { return mutate(id, 'unpublish', version) },
    trash(id, version) { return mutate(id, 'trash', version) },
    restore(id, version) { return mutate(id, 'restore', version) },
    setPinned(id, pinned, expectedVersion) { return author(`${articlePath(id)}/pin`, { method: 'PUT', body: { pinned, expectedVersion } }) },
    remove(id, expectedVersion) { return author(articlePath(id), { method: 'DELETE', query: { expectedVersion } }) },
    listTaxonomy() { return request('/taxonomy') },
    createTerm(kind, name) { return author(`/taxonomy/${segment(kind)}`, { method: 'POST', body: { name } }) },
    renameTerm(kind, id, name) { return author(`/taxonomy/${segment(kind)}/${segment(id)}`, { method: 'PUT', body: { name } }) },
    deleteTerm(kind, id) { return author(`/taxonomy/${segment(kind)}/${segment(id)}`, { method: 'DELETE' }) },
  }
}
