import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Explicit local acceptance only. No production origin, persisted browser profile,
// HAR/trace, cookie dump or ticket logging is permitted in this runner.
const base = new URL(process.env.ONLINE_TEST_URL || 'http://localhost:5173')
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname), 'Use a loopback test server')
const modulePath = process.env.PLAYWRIGHT_MODULE
const { chromium } = await import(modulePath ? pathToFileURL(modulePath).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/online-browser')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
const contexts = []
const checks = []
const counters = new WeakMap()

async function context() {
  const ctx = await browser.newContext({ baseURL: base.href, viewport: { width: 1280, height: 900 } })
  contexts.push(ctx)
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)
      ? route.continue() : route.abort()
  })
  return ctx
}
async function page(ctx, route = '/demo') {
  const p = await ctx.newPage()
  counters.set(p, { sockets: 0 })
  p.on('websocket', socket => {
    const url = new URL(socket.url())
    if (url.pathname === '/ws/online') {
      assert.ok(!url.search, 'Online credentials must never be placed in the URL')
      counters.get(p).sockets++
    }
  })
  await p.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' })
  return p
}
async function waitFor(p, fn, timeout = 15000) {
  await p.waitForFunction(fn, null, { timeout })
}
async function count(p, expected) {
  await p.waitForFunction(number => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === String(number), expected, { timeout: 20000 })
}
async function entries(p) {
  const toggle = p.getByTestId('online-toggle')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  return p.locator('[data-testid="online-panel"] [data-player-id]').evaluateAll(nodes => nodes.map(node => ({
    playerId: node.getAttribute('data-player-id'), self: node.getAttribute('data-self') === 'true',
    name: node.querySelector('.online-name')?.textContent,
  })))
}
async function routeInApp(p, target) {
  // Vite serves the actual application router singleton: push exercises an SPA
  // route transition without reloading the page or mocking the online provider.
  await p.evaluate(async next => { const { default: router } = await import('/src/router/index.js'); await router.push(next) }, target)
  await p.waitForURL(url => url.pathname === target)
}
function passed(name) { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }

try {
  const a = await context()
  const b = await context()
  const pa = await page(a)
  const pb = await page(b)
  await count(pa, 2)
  await count(pb, 2)
  const aRows = await entries(pa)
  const bRows = await entries(pb)
  const aSelf = aRows.find(row => row.self)
  const bSelf = bRows.find(row => row.self)
  assert.ok(aSelf && bSelf && aSelf.playerId !== bSelf.playerId)
  assert.ok(aSelf.name.startsWith('访客') && bSelf.name.startsWith('访客'))
  assert.deepEqual(aRows.map(row => row.playerId).sort(), bRows.map(row => row.playerId).sort())
  assert.equal(await pa.evaluate(() => document.cookie.includes('ONLINE_VISITOR=')), false)
  passed('independent browser contexts see each other; anonymous names and HttpOnly cookie')

  const pa2 = await page(a)
  await count(pa2, 2)
  await count(pb, 2)
  assert.equal((await entries(pa2)).find(row => row.self).playerId, aSelf.playerId)
  passed('same visitor in two tabs is counted once')

  const beforeRoutes = counters.get(pa).sockets
  for (const route of ['/demo/tank-battle', '/login', '/', '/demo']) {
    await routeInApp(pa, route)
    await count(pa, 2)
  }
  assert.equal(counters.get(pa).sockets, beforeRoutes)
  passed('home, case, game entry and login SPA routes retain one online connection')

  await pa.reload({ waitUntil: 'domcontentloaded' })
  await count(pa, 2)
  assert.equal((await entries(pa)).find(row => row.self).playerId, aSelf.playerId)
  await pa2.close()
  await count(pa, 2)
  await count(pb, 2)
  passed('refresh preserves visitor identity; closing one tab preserves presence')

  await pa.evaluate(victim => {
    localStorage.setItem('playerId', victim)
    localStorage.setItem('yushuai_online_playerId', victim)
    localStorage.setItem('yushuai_me', JSON.stringify({ id: victim, nickName: 'pretend-user' }))
    sessionStorage.setItem('yushuai_online_tab', victim)
  }, bSelf.playerId)
  await pa.reload({ waitUntil: 'domcontentloaded' })
  await count(pa, 2)
  assert.equal((await entries(pa)).find(row => row.self).playerId, aSelf.playerId)
  passed('edited local profile IDs and tabId cannot impersonate the other visitor')

  await a.setOffline(true)
  await waitFor(pa, () => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === '未连接')
  assert.notEqual(await pa.getByTestId('online-status').textContent(), '0')
  await count(pb, 1)
  await a.setOffline(false)
  await count(pa, 2)
  await count(pb, 2)
  assert.equal((await entries(pa)).find(row => row.self).playerId, aSelf.playerId)
  passed('offline is not shown as zero; fresh-ticket reconnect restores the correct snapshot')

  const authTab = await page(a)
  await count(authTab, 2)
  await pa.evaluate(async () => { const auth = await import('/src/utils/auth.js'); auth.setToken('intentionally-invalid-test-token') })
  await waitFor(pa, () => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === '未连接')
  await waitFor(authTab, () => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === '未连接')
  await count(pb, 1)
  assert.equal(new URL(pa.url()).pathname, '/demo')
  await pa.evaluate(async () => { const auth = await import('/src/utils/auth.js'); auth.logoutLocal() })
  await count(pa, 2)
  await count(pb, 2)
  await count(authTab, 2)
  assert.equal((await entries(authTab)).find(row => row.self).playerId, aSelf.playerId)
  await authTab.close()
  passed('account token changes invalidate both tabs without redirect; cross-tab logout revalidates as guest')

  await pa.setViewportSize({ width: 390, height: 844 })
  await entries(pa)
  const panel = await pa.getByTestId('online-panel').boundingBox()
  assert.ok(panel && panel.x >= 0 && panel.x + panel.width <= 391 && panel.y >= 0)
  if (await pa.locator('.site-layout.is-daytime').count()) {
    assert.equal(await pa.getByTestId('online-panel').evaluate(node => getComputedStyle(node).backgroundColor), 'rgb(255, 255, 255)')
  }
  await pa.screenshot({ path: path.join(output, 'online-mobile.png') })
  await pb.getByTestId('online-toggle').click()
  await entries(pb)
  await pb.screenshot({ path: path.join(output, 'online-desktop.png') })
  passed('compact list remains within mobile viewport and follows the existing daytime theme')

  await a.close()
  await count(pb, 1)
  passed('closing the last tab removes only that player')
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ checks, passed: checks.length }, null, 2) + '\n')
} finally {
  await Promise.allSettled(contexts.map(ctx => ctx.close()))
  await browser.close()
}
