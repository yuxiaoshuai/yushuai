import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { caseGroups } from '../src/views/site/cases/caseData.js'

const base = new URL(process.env.ONLINE_TEST_URL || 'http://127.0.0.1:5173')
assert(['127.0.0.1', 'localhost'].includes(base.hostname) && !base.username && !base.password && !base.search && !base.hash)
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/online-site-browser')
await mkdir(output, { recursive: true })
const checks = [], errors = [], contexts = []
let browser, page, stage = 'launch'
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const pass = name => { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }
async function until(fn, label, duration = 15000) {
  const end = Date.now() + duration
  while (Date.now() < end) { if (await fn()) return; await pause(100) }
  throw new Error(`Timed out: ${label}`)
}
async function context(options = {}) {
  const item = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
  contexts.push(item)
  await item.route('**/*', route => {
    const url = new URL(route.request().url())
    // Exercise only the isolated online API, static local pages and assets.
    // Unrelated account/AI/model services are deliberately not contacted.
    if (['data:', 'blob:'].includes(url.protocol)) return route.continue()
    if (url.origin !== base.origin) return route.abort()
    if (/^\/(api|sys)\//.test(url.pathname) && url.pathname !== '/api/online/session') return route.abort()
    return route.continue()
  })
  return item
}
function observe(page) {
  const observed = { sockets: 0, identity: null, snapshot: null, tankModules: new Set(), welcomeModels: new Set(), inputs: 0 }
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname
    if (/src\/games\/tank\/(engine|adapters|input|renderer)\//.test(pathname)) observed.tankModules.add(pathname)
    if (pathname.includes('/models/yubot/stream/')) observed.welcomeModels.add(pathname)
  })
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws/online') return
    observed.sockets++
    socket.on('framereceived', frame => {
      let value
      try { value = JSON.parse(String(frame.payload)) } catch { return }
      if (value.type === 'connection.welcome') observed.identity = value.payload.player.playerId
      if (value.type === 'online.snapshot') observed.snapshot = value.payload.players
    })
    socket.on('framesent', frame => { try { if (JSON.parse(String(frame.payload)).type === 'game.input') observed.inputs++ } catch {} })
  })
  return observed
}
async function go(route) {
  await page.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' })
  await page.getByTestId('online-toggle').waitFor()
  await until(async () => /^\d+$/.test(await page.getByTestId('online-status').textContent()), 'real online snapshot')
}
try {
  browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
  const desktop = await context()
  page = await desktop.newPage()
  const observer = observe(page)
  stage = 'home / and login keyboard'
  await go('/')
  await page.locator('.case-card').first().waitFor()
  assert.equal(new URL(page.url()).pathname, '/')
  assert.equal(await page.locator('.site-layout').count(), 1, 'Homepage opens the main site layout')
  assert.equal(await page.locator('.site-nav-link.is-active').getAttribute('href'), '/demo')
  assert.equal(await page.locator('canvas').count(), 0)
  assert.equal(await page.locator('.yubot-stream-overlay').count(), 0)
  assert.equal(observer.welcomeModels.size, 0, 'Hidden welcome page must not load its model stages')
  assert.equal(observer.tankModules.size, 0)
  await page.screenshot({ path: path.join(output, 'home-online.png') })
  await go('/login')
  const password = page.getByPlaceholder('输入至少 8 位密码')
  await password.fill('wasd')
  await password.press('End'); await password.press('Space'); await password.press('ArrowLeft')
  assert.equal(await password.inputValue(), 'wasd ')
  assert.equal(observer.inputs, 0)
  assert.equal(await page.locator('.site-layout').count(), 0)
  assert.equal(observer.tankModules.size, 0)
  pass('homepage / opens the main case list without welcome models; login keeps its blank layout and form keyboard behavior; online stays connected and tank runtime remains unloaded')

  stage = 'SPA navigation, theme and legacy cases'
  await page.clock.setFixedTime(new Date(2026, 8, 17, 10, 0, 0))
  await go('/demo')
  await page.locator('.site-layout.is-daytime').waitFor()
  const before = observer.sockets
  await page.locator('.site-nav a[href="/about"]').click()
  await page.waitForURL('**/about')
  await page.locator('.site-nav a[href="/demo"]').click()
  await page.waitForURL('**/demo')
  assert.equal(observer.sockets, before, 'SPA routes retain one public connection')
  assert.equal(observer.tankModules.size, 0)
  await page.clock.setFixedTime(new Date(2026, 8, 17, 20, 0, 0))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await until(async () => !(await page.locator('.site-layout').getAttribute('class')).includes('is-daytime'), 'night theme')
  const background = await page.getByTestId('online-toggle').evaluate(node => getComputedStyle(node).backgroundColor)
  assert.notEqual(background, 'rgb(255, 255, 255)')
  await page.screenshot({ path: path.join(output, 'night-online.png') })
  const oldCases = caseGroups.filter(group => group.id !== 'online-linkage' && group.id !== 'online').flatMap(group => group.cases).filter(item => item.id !== 'tank-battle')
  for (const item of oldCases) {
    await go(item.routePath)
    // Large existing 3D assets remain on their own loading path. Verify the
    // real screen host/route remains present without claiming GPU/perf parity.
    await until(async () => (await page.locator('main').count()) > 0, `old case ${item.id}`)
    assert(!/案例不存在/.test(await page.locator('body').innerText()))
    assert.equal(observer.tankModules.size, 0)
  }
  pass(`SPA connection persistence, day/night online colors and ${oldCases.length} existing case routes smoke-tested`)

  stage = 'same-context tabs aggregate identity'
  await go('/demo')
  const identity = observer.identity
  const tab = await desktop.newPage(), second = observe(tab)
  await tab.goto(new URL('/login', base).href)
  await until(() => second.identity && second.snapshot, 'second tab snapshot')
  assert.equal(second.identity, identity)
  assert.equal(second.snapshot.filter(p => p.playerId === identity).length, 1)
  await tab.close()
  await page.getByTestId('online-toggle').click()
  await page.getByTestId('online-panel').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await page.getByTestId('online-panel').count(), 0)
  assert.equal(await page.getByTestId('online-toggle').evaluate(el => el === document.activeElement), true)
  pass('same-context tabs share one identity/count; partial close and Escape/focus restoration remain correct')

  stage = 'mobile invitation overlay'
  const phone = await context({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  const recipient = await phone.newPage(), mobile = observe(recipient)
  await recipient.goto(new URL('/login', base).href)
  await until(() => mobile.identity && mobile.snapshot, 'independent mobile guest')
  assert.notEqual(mobile.identity, identity)
  await go('/demo/tank-battle?mode=online')
  await page.getByTestId('room-create').click()
  await page.getByTestId('room-invite').click()
  await page.locator(`[data-testid="invite-player"][data-player-id="${mobile.identity}"]`).click()
  const notification = recipient.locator('.online-invite-notification')
  await notification.waitFor()
  // Visibility begins during Element Plus's slide-in transition. Measure the
  // settled notification, with half-pixel rounding tolerance, not its first frame.
  let bounds
  await until(async () => {
    bounds = await notification.boundingBox()
    return bounds && bounds.x >= -0.5 && bounds.x + bounds.width <= 390.5 && bounds.y >= 60 && bounds.y + bounds.height < 844
  }, 'notification settles within mobile viewport')
  assert.equal(new URL(recipient.url()).pathname, '/login', 'Invitation receipt does not navigate')
  const accept = recipient.getByTestId('invite-accept')
  assert(await accept.isEnabled())
  const toggleBounds = await recipient.getByTestId('online-toggle').boundingBox()
  assert(bounds.y + bounds.height <= toggleBounds.y, 'Invitation does not cover the online toggle')
  assert.equal(await notification.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(15, 15, 22)', 'Dark login needs a dark notification surface beneath its light text')
  await recipient.screenshot({ path: path.join(output, 'mobile-invitation.png') })
  await notification.locator('.el-notification__closeBtn').click()
  await notification.waitFor({ state: 'hidden' })
  await recipient.clock.setFixedTime(new Date(2026, 8, 17, 10, 0, 0))
  await recipient.goto(new URL('/demo', base).href)
  await recipient.locator('.site-layout.is-daytime').waitFor()
  await until(async () => /^\d+$/.test(await recipient.getByTestId('online-status').textContent()), 'mobile reconnect after full navigation')
  await recipient.getByTestId('online-toggle').tap()
  await recipient.getByTestId('pending-invite').tap()
  await notification.waitFor()
  assert.equal(await notification.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)', 'Day theme retains a light surface with its dark text')
  await recipient.getByTestId('invite-decline').tap()
  await notification.waitFor({ state: 'hidden' })
  await page.getByTestId('room-leave').click()
  await page.getByTestId('room-create').waitFor()
  pass('independent mobile guest sees a bounded invitation on login without navigation; touch decline and room cleanup work')
  assert.deepEqual(errors, [])
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: true, checks, limitations: ['Account/captcha/AI/model service calls blocked', 'Old cases route smoke only; physical devices and full 3D visual/performance parity not claimed'] }, null, 2))
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: false, stage, checks, error: error.message, pageErrors: errors }, null, 2))
  throw error
} finally {
  await Promise.all(contexts.map(item => item.close().catch(() => {})))
  await browser?.close()
}
