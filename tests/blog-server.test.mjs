import test from 'node:test'
import assert from 'node:assert/strict'
import { createBlogApi } from '../src/blog/data/server.js'
import { createServerBlogRepository } from '../src/blog/data/serverRepository.js'
import { createServerMediaAdapter } from '../src/blog/data/media.js'
import { authorDestination, authorUnlockUrl, createAuthorAccess } from '../src/blog/data/access.js'

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
const doc = text => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
const pending = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

test('HTTP requests preserve server versions and send session cookies without account tokens', async () => {
  let received
  const request = createBlogApi({ baseUrl: 'https://example.test/', fetchImpl: async (url, options) => {
    received = { url: new URL(url), options }
    return json({ code: 200, data: { id: 'saved', version: 4 } })
  } })
  const result = await request('/articles/a/draft', { method: 'PUT', query: { publicOnly: false, page: 2, ignored: '' }, body: { expectedVersion: 3 } })
  assert.equal(result.version, 4)
  assert.equal(received.url.pathname, '/api/blog/articles/a/draft')
  assert.equal(received.url.searchParams.get('publicOnly'), 'false')
  assert.equal(received.url.searchParams.has('ignored'), false)
  assert.equal(received.options.credentials, 'include')
  assert.equal(received.options.headers.Authorization, undefined)
  assert.deepEqual(JSON.parse(received.options.body), { expectedVersion: 3 })
})

test('HTTP conflicts expose code and currentVersion; expired authentication never navigates away', async () => {
  const conflict = createBlogApi({ fetchImpl: async () => json({ message: '版本已更新', code: 'VERSION_CONFLICT', currentVersion: 8 }, 409) })
  await assert.rejects(conflict('/articles/a/draft'), error => error.status === 409 && error.code === 'VERSION_CONFLICT' && error.currentVersion === 8)
  const expired = createBlogApi({ fetchImpl: async () => json({ message: '请重新验证管理密码', code: 'UNAUTHORIZED' }, 401) })
  await assert.rejects(expired('/articles'), error => error.status === 401 && error.code === 'UNAUTHORIZED')
  const broken = createBlogApi({ fetchImpl: async () => { throw new TypeError('Failed to fetch') } })
  await assert.rejects(broken('/articles'), /当前输入仍保留/)
})

test('article adapter passes distinct draft and publication operations and every lifecycle revision', async () => {
  const calls = []
  const repository = createServerBlogRepository({ isAuthor: () => true, request: async (path, options) => { calls.push({ path, options }); return { id: 'a', version: 2 } } })
  const working = { title: '中文标题', content: doc('正文'), slug: '中文标题', tagIds: [], categoryId: '', summary: '', cover: null }
  await repository.create(working)
  await repository.saveDraft('a/b', working, 2)
  for (const operation of ['publish', 'unpublish', 'trash', 'restore']) await repository[operation]('a', 3)
  await repository.setPinned('a', true, 4)
  await repository.remove('a', 5)
  assert.equal(calls[0].path, '/articles')
  assert.deepEqual(calls[0].options.body.working.content.content[0].content, working.content.content[0].content)
  assert.equal(calls[1].path, '/articles/a%2Fb/draft')
  assert.equal(calls[1].options.body.expectedVersion, 2)
  assert.deepEqual(calls.slice(2, 6).map(call => call.path), ['/articles/a/publish', '/articles/a/unpublish', '/articles/a/trash', '/articles/a/restore'])
  assert.ok(calls.slice(2, 6).every(call => call.options.body.expectedVersion === 3))
  assert.deepEqual(calls[6].options.body, { pinned: true, expectedVersion: 4 })
  assert.deepEqual(calls[7].options, { method: 'DELETE', query: { expectedVersion: 5 } })
})

test('anonymous readers can fetch publications and taxonomy but cannot request private records or mutate', async () => {
  const calls = []
  const repository = createServerBlogRepository({ isAuthor: () => false, request: async (path, options) => { calls.push({ path, options }); return {} } })
  await repository.list({ publicOnly: true, search: '中文', page: 2 })
  await repository.getPublished('中文/文章')
  await repository.listTaxonomy()
  assert.deepEqual(calls.map(call => call.path), ['/articles', '/published/%E4%B8%AD%E6%96%87%2F%E6%96%87%E7%AB%A0', '/taxonomy'])
  for (const operation of [() => repository.list(), () => repository.get('a'), () => repository.create({}), () => repository.createTerm('tags', 'x')]) {
    await assert.rejects(async () => operation(), error => error.status === 401 && error.code === 'UNAUTHORIZED')
  }
  assert.equal(calls.length, 3)
})

test('missing publications become empty states while server and permission errors remain visible', async () => {
  const repository = createServerBlogRepository({ isAuthor: () => true, request: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } })
  assert.equal(await repository.getPublished('missing'), null)
  assert.equal(await repository.get('missing'), null)
  const denied = createServerBlogRepository({ isAuthor: () => true, request: async () => { throw Object.assign(new Error('denied'), { status: 403 }) } })
  await assert.rejects(denied.get('private'), /denied/)
})

test('media uploads use multipart without overriding its boundary and resolve actual server bytes', async () => {
  const image = new Blob([Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0])], { type: 'image/png' })
  const calls = []
  const request = createBlogApi({ fetchImpl: async (url, options) => {
    calls.push({ url, options })
    return options.method === 'POST' ? json({ mediaId: 'remote-image', width: 10, height: 20 }) : new Response(image, { headers: { 'Content-Type': 'image/png' } })
  } })
  const media = createServerMediaAdapter({ request, isAuthor: () => true, decodeDimensions: async () => ({ width: 10, height: 20 }) })
  const saved = await media.save(image)
  assert.equal(saved.mediaId, 'remote-image')
  assert.ok(calls[0].options.body instanceof FormData)
  assert.equal(calls[0].options.headers['Content-Type'], undefined)
  assert.equal(calls[0].options.credentials, 'include')
  assert.equal(calls[0].options.headers.Authorization, undefined)
  assert.equal((await calls[0].options.body.get('file').arrayBuffer()).byteLength, image.size)
  assert.deepEqual(await (await media.resolve(saved.mediaId)).arrayBuffer(), await image.arrayBuffer())
  await assert.rejects(media.resolve('local-old'), error => error.code === 'MEDIA_LOCAL')
})

test('only the server session grants author access, independently of website account state', async () => {
  let allowed = true, calls = 0
  const access = createAuthorAccess({ request: async path => { assert.equal(path, '/access'); calls++; return { canAuthor: allowed, passwordConfigured: true } } })
  assert.equal(access.canAuthor(), false)
  assert.equal(await access.refresh(), true)
  assert.equal(access.canAuthor(), true)
  assert.equal(await access.refresh(), true)
  assert.equal(calls, 1)
  allowed = false
  assert.equal(await access.refresh({ force: true }), false)
  assert.equal(access.canAuthor(), false)
  assert.equal(calls, 2)
})

test('late permissions responses cannot restore invalidated management access', async () => {
  const delayed = pending()
  const access = createAuthorAccess({ request: () => delayed.promise })
  const refreshing = access.refresh()
  access.invalidate()
  delayed.resolve({ canAuthor: true })
  assert.equal(await refreshing, false)
  assert.equal(access.canAuthor(), false)
})

test('password verification and logout use backend sessions; rejected passwords grant no access', async () => {
  const calls = []
  const access = createAuthorAccess({ request: async (path, options) => {
    calls.push({ path, options })
    if (options?.method === 'POST' && options.body.password !== 'correct-password') throw Object.assign(new Error('密码错误'), { code: 'PASSWORD_INVALID', status: 401 })
    return { canAuthor: options?.method === 'POST', passwordConfigured: true }
  } })
  await assert.rejects(access.unlock('wrong-password'), error => error.code === 'PASSWORD_INVALID')
  assert.equal(access.canAuthor(), false)
  assert.equal(await access.unlock('correct-password'), true)
  assert.equal(access.canAuthor(), true)
  await access.lock()
  assert.equal(access.canAuthor(), false)
  assert.deepEqual(calls.map(call => [call.path, call.options.method]), [['/session', 'POST'], ['/session', 'POST'], ['/session', 'DELETE']])
})

test('configuration and service errors are exposed without allowing management', async () => {
  const unconfigured = createAuthorAccess({ request: async () => ({ canAuthor: false, passwordConfigured: false }) })
  assert.equal(await unconfigured.refresh(), false)
  assert.equal(unconfigured.state.value.passwordConfigured, false)
  const unavailable = createAuthorAccess({ request: async () => { throw new Error('文章服务暂不可用') } })
  assert.equal(await unavailable.refresh(), false)
  assert.equal(unavailable.state.value.error, '文章服务暂不可用')
})

test('unlock destinations accept only management routes, with no external or encoded redirects', () => {
  for (const route of ['/blog/manage', '/blog/write', '/blog/edit/article-123']) assert.equal(authorDestination(route), route)
  for (const value of ['https://example.test', '//example.test', '/login', '/blog/manage?redirect=//example.test', '/blog/edit/../article', '/blog/edit/%2F%2Fevil', '/blog/edit/a#other', ['/blog/write'], null]) {
    assert.equal(authorDestination(value), '/blog/manage')
  }
  assert.equal(authorUnlockUrl('/blog/edit/article-123'), '/blog/unlock?redirect=%2Fblog%2Fedit%2Farticle-123')
})
