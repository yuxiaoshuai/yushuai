import { test as base, expect } from '@playwright/test'
import { IDBFactory } from 'fake-indexeddb'
import { createBlogRepository } from '../src/blog/data/repository.js'
import { createDatabase, inTransaction, requestResult } from '../src/blog/data/database.js'

// Exercise the real browser HTTP adapter while keeping browser regressions
// independent of a running backend, its database, and an administrator account.
export const test = base.extend({
  blogAuthorized: [true, { option: true }],
  blogPasswordConfigured: [true, { option: true }],
  context: async ({ context, baseURL, blogAuthorized, blogPasswordConfigured }, use) => {
    const open = createDatabase({ indexedDB: new IDBFactory() })
    const repository = createBlogRepository({ open, isAuthor: () => true })
    const origin = new URL(baseURL || 'http://127.0.0.1:5174').origin
    if (blogAuthorized) await context.addCookies([{ name: 'BLOG_TEST_SESSION', value: 'verified', domain: new URL(origin).hostname, path: '/api/blog', httpOnly: true, sameSite: 'Lax' }])
    await context.route('**/api/blog/**', async route => {
      const request = route.request(), url = new URL(request.url())
      const parts = url.pathname.replace('/api/blog/', '').split('/').map(decodeURIComponent)
      const method = request.method(), query = Object.fromEntries(url.searchParams)
      const authorized = /(?:^|;\s*)BLOG_TEST_SESSION=verified(?:;|$)/.test((await request.allHeaders()).cookie || '')
      const headers = { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS' }
      if (method === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return }
      const respond = data => route.fulfill({ status: 200, headers, body: JSON.stringify(data) })
      try {
        if (parts[0] === 'access') { await respond({ canAuthor: authorized, passwordConfigured: blogPasswordConfigured }); return }
        if (parts[0] === 'session') {
          if (method === 'DELETE') {
            await route.fulfill({ status: 200, headers: { ...headers, 'Set-Cookie': 'BLOG_TEST_SESSION=; Max-Age=0; Path=/api/blog; HttpOnly; SameSite=Lax' }, body: JSON.stringify({ canAuthor: false }) }); return
          }
          if (!blogPasswordConfigured) { await route.fulfill({ status: 503, headers, body: JSON.stringify({ message: '管理密码尚未配置', code: 'PASSWORD_NOT_CONFIGURED' }) }); return }
          if (request.postDataJSON().password !== '0427') { await route.fulfill({ status: 401, headers, body: JSON.stringify({ message: '管理密码不正确', code: 'PASSWORD_INVALID' }) }); return }
          await route.fulfill({ status: 200, headers: { ...headers, 'Set-Cookie': 'BLOG_TEST_SESSION=verified; Path=/api/blog; HttpOnly; SameSite=Lax' }, body: JSON.stringify({ canAuthor: true }) }); return
        }
        const publicRead = method === 'GET' && (parts[0] === 'published' || parts[0] === 'taxonomy' || (parts[0] === 'articles' && parts.length === 1 && query.publicOnly === 'true'))
        if (!authorized && !publicRead) { await route.fulfill({ status: 401, headers, body: JSON.stringify({ message: '管理验证已失效，请重新验证密码。', code: 'UNAUTHORIZED' }) }); return }
        const body = ['POST', 'PUT'].includes(method) && parts[0] !== 'media' ? request.postDataJSON() : null
        let result
        if (parts[0] === 'articles') {
          const id = parts[1], action = parts[2]
          if (!id && method === 'GET') result = await repository.list({ ...query, publicOnly: query.publicOnly === 'true' })
          else if (!id && method === 'POST') result = await repository.create(body.working)
          else if (method === 'GET') result = await repository.get(id)
          else if (method === 'DELETE') result = await repository.remove(id, Number(query.expectedVersion))
          else if (action === 'draft') result = await repository.saveDraft(id, body.working, body.expectedVersion)
          else if (action === 'pin') result = await repository.setPinned(id, body.pinned, body.expectedVersion)
          else if (['publish', 'unpublish', 'trash', 'restore'].includes(action)) result = await repository[action](id, body.expectedVersion)
          else throw new Error(`Unhandled article operation: ${method} ${url.pathname}`)
        } else if (parts[0] === 'published') result = await repository.getPublished(parts[1])
        else if (parts[0] === 'taxonomy') {
          if (method === 'GET') result = await repository.listTaxonomy()
          else if (method === 'POST') result = await repository.createTerm(parts[1], body.name)
          else if (method === 'PUT') result = await repository.renameTerm(parts[1], parts[2], body.name)
          else if (method === 'DELETE') result = await repository.deleteTerm(parts[1], parts[2])
        } else if (parts[0] === 'media' && method === 'POST') {
          const multipart = await new Request(url, { method, headers: request.headers(), body: request.postDataBuffer() }).formData()
          const blob = multipart.get('file'), mediaId = `server-${crypto.randomUUID()}`
          result = { mediaId, width: 1, height: 1 }
          await inTransaction(open, ['media'], 'readwrite', async transaction => {
            await requestResult(transaction.objectStore('media').add({ ...result, blob }))
          })
        } else if (parts[0] === 'media' && method === 'GET') {
          const media = await inTransaction(open, ['media'], 'readonly', transaction => requestResult(transaction.objectStore('media').get(parts[1])))
          await route.fulfill({ status: media ? 200 : 404, headers: { ...headers, 'Content-Type': media?.blob.type || 'application/json' }, body: media ? Buffer.from(await media.blob.arrayBuffer()) : '{}' })
          return
        } else throw new Error(`Unhandled blog operation: ${method} ${url.pathname}`)
        await respond(result)
      } catch (error) {
        await route.fulfill({ status: error.code?.includes('CONFLICT') ? 409 : 400, headers, body: JSON.stringify({ message: error.message, code: error.code || 'BAD_REQUEST', currentVersion: error.currentVersion }) })
      }
    })
    await use(context)
  },
})

export { expect }
