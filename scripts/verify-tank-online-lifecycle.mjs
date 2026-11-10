import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Manual local acceptance against a real Vite + online harness. No session/WS
// mocking, clock installation, persisted profile, trace or credential logging.
// Env: ONLINE_TEST_URL, ONLINE_TEST_OUTPUT, PLAYWRIGHT_MODULE, CHROME_PATH.
const base = new URL(process.env.ONLINE_TEST_URL || 'http://localhost:5173')
assert.ok(['http:', 'https:'].includes(base.protocol)
  && ['localhost', '127.0.0.1'].includes(base.hostname)
  && !base.username && !base.password && !base.search && !base.hash, 'Use a plain loopback test origin')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/tank-online-lifecycle')
await mkdir(output, { recursive: true })
const checks = []
const probes = []
const deadline = Date.now() + 55000
let browser
let stage = 'launch'
let failure = null
const remaining = () => Math.max(1, deadline - Date.now())
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
function pass(name) { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }

async function bounded(promise, ms, label) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), ms) })]) }
  finally { clearTimeout(timer) }
}
async function createPage() {
  const context = await browser.newContext({ baseURL: base.href, viewport: { width: 1280, height: 960 } })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)
      ? route.continue() : route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  page.setDefaultNavigationTimeout(12000)
  const probe = { page, sockets: [], pageErrors: 0, policyErrors: 0, pongs: 0 }
  probes.push(probe)
  page.on('pageerror', () => { probe.pageErrors++ })
  page.on('websocket', socket => {
    const url = new URL(socket.url())
    if (!['localhost', '127.0.0.1'].includes(url.hostname)) probe.policyErrors++
    if (url.pathname !== '/ws/online') return // Vite HMR has its own socket.
    if (url.search || url.hash || url.username || url.password) probe.policyErrors++
    probe.sockets.push(socket)
    socket.on('framereceived', ({ payload }) => {
      // Inspect only the message type; never retain frames, ticket or identity data.
      try { if (JSON.parse(String(payload)).type === 'connection.pong') probe.pongs++ } catch { /* Non-JSON frames are not logged. */ }
    })
  })
  await page.goto(new URL('/demo', base).href, { waitUntil: 'domcontentloaded' })
  return probe
}
async function count(page) {
  await page.waitForFunction(() => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === '2', null, { timeout: Math.min(12000, remaining()) })
}
async function rows(page) {
  const toggle = page.getByTestId('online-toggle')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  return page.locator('[data-testid="online-panel"] [data-player-id]').evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute('data-player-id'), self: node.getAttribute('data-self') === 'true',
    name: node.querySelector('.online-name')?.textContent || '',
  })))
}
function healthy(probe) {
  assert.equal(probe.sockets.length, 1, 'Exactly one online socket per page throughout the lifecycle')
  assert.equal(probe.sockets[0].isClosed(), false, 'The original online socket remains open')
  assert.equal(probe.policyErrors, 0, 'Only loopback sockets and query-free online URLs')
  assert.equal(probe.pageErrors, 0, 'No uncaught page errors')
}
async function unchanged(a, b, identity, expectedIds) {
  await count(a.page)
  await count(b.page)
  assert.equal((await rows(a.page)).find(row => row.self)?.id, identity, 'Visitor identity is unchanged')
  assert.deepEqual((await rows(b.page)).map(row => row.id).sort(), expectedIds, 'Other visitor retains the same two players')
  assert.equal(await b.page.evaluate(() => window.__tankOnlineWatch.invalid), false, 'Other visitor never observes a changed count or connection status')
  healthy(a); healthy(b)
}
async function routeInApp(page, target) {
  // Use the real router singleton so provider ownership is exercised across SPA routes.
  await page.evaluate(async next => { const { default: router } = await import('/src/router/index.js'); await router.push(next) }, target)
  await page.waitForURL(url => url.pathname === target)
}
async function pauseLabel(page, value) {
  await page.waitForFunction(label => document.querySelector('[data-testid="tank-pause"]')?.textContent.trim() === label, value, { timeout: Math.min(8000, remaining()) })
}

async function run() {
  browser = await chromium.launch({ headless: true, timeout: 10000, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
  stage = 'two anonymous contexts see each other'
  const a = await createPage()
  const b = await createPage()
  await count(a.page); await count(b.page)
  const aRows = await rows(a.page), bRows = await rows(b.page)
  const self = aRows.find(row => row.self), other = bRows.find(row => row.self)
  assert.ok(self && other && self.id !== other.id)
  assert.ok(self.name.startsWith('访客') && other.name.startsWith('访客'))
  const expectedIds = aRows.map(row => row.id).sort()
  assert.deepEqual(bRows.map(row => row.id).sort(), expectedIds)
  healthy(a); healthy(b)
  await b.page.evaluate(() => {
    const state = { invalid: false }
    const check = () => {
      if (document.querySelector('[data-testid="online-status"]')?.textContent.trim() !== '2'
        || document.querySelector('.online-provider')?.dataset.status !== 'open') state.invalid = true
    }
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-status'] })
    check()
    window.__tankOnlineWatch = state
  })
  pass(stage)

  stage = 'SPA tank route retains identity and the original online socket'
  await a.page.bringToFront()
  await routeInApp(a.page, '/demo/tank-battle')
  await a.page.getByTestId('mode-local').waitFor({ state: 'visible' })
  await unchanged(a, b, self.id, expectedIds)
  pass(stage)

  stage = 'local play and manual pause preserve presence'
  await a.page.getByTestId('mode-local').click()
  await a.page.getByTestId('bots-1').check()
  await a.page.getByTestId('local-start').click()
  await a.page.getByTestId('tank-canvas').waitFor({ state: 'visible' })
  await pauseLabel(a.page, '暂停')
  await a.page.waitForFunction(() => document.querySelector('[data-testid="tank-time"]')?.textContent.trim() !== '3:00', null, { timeout: 4000 })
  await a.page.getByTestId('tank-pause').click()
  await pauseLabel(a.page, '继续')
  const pausedTime = await a.page.getByTestId('tank-time').textContent()
  await wait(1100)
  assert.equal(await a.page.getByTestId('tank-time').textContent(), pausedTime, 'Manual pause stops simulation time')
  await unchanged(a, b, self.id, expectedIds)
  pass(stage)

  stage = 'help summary retains native Space expand and collapse behavior'
  await a.page.getByTestId('tank-pause').click()
  await pauseLabel(a.page, '暂停')
  const help = a.page.locator('.tank-help')
  const summary = help.locator('summary')
  await summary.focus()
  await summary.press('Space')
  assert.equal(await help.evaluate(node => node.open), true, 'Space opens the focused help details')
  await summary.press('Space')
  assert.equal(await help.evaluate(node => node.open), false, 'Space closes the focused help details')
  healthy(a); healthy(b)
  pass(stage)

  stage = 'visibility signal pauses only the game while real online heartbeat continues'
  await pauseLabel(a.page, '暂停')
  await a.page.evaluate(() => {
    // A controlled visibility event, not OS backgrounding or a frozen browser clock.
    // Restore descriptors immediately after synchronous listeners have observed hidden.
    const hidden = Object.getOwnPropertyDescriptor(document, 'hidden')
    const visibility = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    try {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true })
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    } finally {
      if (hidden) Object.defineProperty(document, 'hidden', hidden); else delete document.hidden
      if (visibility) Object.defineProperty(document, 'visibilityState', visibility); else delete document.visibilityState
      document.dispatchEvent(new Event('visibilitychange'))
    }
  })
  await pauseLabel(a.page, '继续')
  const hiddenTime = await a.page.getByTestId('tank-time').textContent()
  const priorPongs = a.pongs
  const heartbeatDeadline = Date.now() + 12000
  while (a.pongs === priorPongs && Date.now() < heartbeatDeadline) { healthy(a); await wait(100) }
  assert.ok(a.pongs > priorPongs, 'A real text heartbeat completes after the visibility pause')
  assert.equal(await a.page.getByTestId('tank-time').textContent(), hiddenTime, 'Visibility pause stops simulation without advancing clocks')
  await unchanged(a, b, self.id, expectedIds)
  pass(stage)

  stage = 'exit local play and return to cases retain one online socket and no page errors'
  await a.page.getByTestId('tank-exit').click()
  await a.page.getByTestId('mode-local').waitFor({ state: 'visible' })
  assert.equal(await a.page.getByTestId('tank-canvas').count(), 0)
  await unchanged(a, b, self.id, expectedIds)
  await a.page.getByRole('link', { name: '返回案例', exact: true }).click()
  await a.page.waitForURL(url => url.pathname === '/demo')
  await unchanged(a, b, self.id, expectedIds)
  pass(stage)
}

try { await bounded(run(), remaining(), 'Lifecycle run exceeded its 55 second budget') }
catch (error) {
  // Stage and error class are sufficient diagnostics without logging browser messages,
  // which could contain request credentials. No screenshots, frames, cookies or headers.
  failure = { stage, kind: error?.name || 'Error' }
  console.error(`FAIL ${stage}`)
  process.exitCode = 1
} finally {
  await writeFile(path.join(output, 'results.json'), JSON.stringify({
    passed: failure === null, checks, ...(failure ? { failure } : {}),
    pages: probes.map(probe => ({ onlineSockets: probe.sockets.length, pageErrors: probe.pageErrors, policyErrors: probe.policyErrors, heartbeatReplies: probe.pongs })),
  }, null, 2) + '\n')
  if (browser) await bounded(browser.close(), 4000, 'Browser cleanup timeout').catch(() => { process.exitCode = 1 })
}
