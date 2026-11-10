import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const base = new URL(process.env.ONLINE_TEST_URL || 'http://localhost:5173')
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname), 'Local acceptance only')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/tank-local-browser')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, deviceScaleFactor: 3, hasTouch: true })
const checks = [], errors = [], requests = []
let sessionAttempts = 0
await context.route('**/*', route => {
  const url = new URL(route.request().url())
  if (!['localhost', '127.0.0.1'].includes(url.hostname) && !['data:', 'blob:'].includes(url.protocol)) return route.abort()
  if (url.pathname === '/api/online/session') {
    sessionAttempts++
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'SERVER_ERROR', message: 'Local acceptance: backend unavailable', retryable: true }) })
  }
  return route.continue()
})
const page = await context.newPage()
page.on('pageerror', error => errors.push(error.message))
page.on('request', request => requests.push(new URL(request.url()).pathname))
// Advancing the test clock still fires every RAF. Production fixed-step rules,
// collision, bots and 180-second limit remain unchanged.
await page.clock.install({ time: new Date('2026-09-16T07:00:00Z') })
await page.addInitScript(() => {
  const owned = () => /\/games\/tank\/(input|renderer|adapters)\//.test(new Error().stack || '')
  const frames = new Set(), listeners = [], observers = new Set()
  let maximumFrames = 0
  const raf = window.requestAnimationFrame.bind(window), cancel = window.cancelAnimationFrame.bind(window)
  window.requestAnimationFrame = callback => {
    if (!owned()) return raf(callback)
    const id = raf(time => { frames.delete(id); callback(time) })
    frames.add(id); maximumFrames = Math.max(maximumFrames, frames.size)
    return id
  }
  window.cancelAnimationFrame = id => { frames.delete(id); return cancel(id) }
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener
  EventTarget.prototype.addEventListener = function (type, fn, options) {
    if (owned()) listeners.push({ target: this, type, fn, capture: typeof options === 'boolean' ? options : Boolean(options?.capture) })
    return add.call(this, type, fn, options)
  }
  EventTarget.prototype.removeEventListener = function (type, fn, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture)
    const index = listeners.findIndex(item => item.target === this && item.type === type && item.fn === fn && item.capture === capture)
    if (index >= 0) listeners.splice(index, 1)
    return remove.call(this, type, fn, options)
  }
  const NativeObserver = window.ResizeObserver
  window.ResizeObserver = class extends NativeObserver {
    constructor(callback) { super(callback); if (owned()) observers.add(this) }
    disconnect() { observers.delete(this); super.disconnect() }
  }
  window.__tankProbe = () => ({ frames: frames.size, listeners: listeners.length, observers: observers.size, maximumFrames })
})
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
function pass(name) { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }
async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (await check()) return; await delay(50) }
  throw new Error(`Timed out: ${label}`)
}
async function click(testId) { await page.getByTestId(testId).click({ force: true }) }
async function probe() { return page.evaluate(() => window.__tankProbe()) }
async function begin(bots) {
  await click('mode-local')
  await page.getByTestId(`bots-${bots}`).check({ force: true })
  await click('local-start')
  await until(async () => (await probe()).frames === 1, 'local RAF starts')
  await page.clock.runFor(100)
}
async function exit() {
  await click('tank-exit')
  await until(async () => await page.getByTestId('mode-local').count() === 1, 'mode selector after exit')
  assert.deepEqual(await probe(), { frames: 0, listeners: 0, observers: 0, maximumFrames: 1 })
}
async function humanPosition() {
  // Read actual blue body pixels, never mutate or expose the private world.
  return page.getByTestId('tank-canvas').evaluate(canvas => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let count = 0, x = 0, y = 0
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset] === 101 && data[offset + 1] === 199 && data[offset + 2] === 235) {
        count++; x += (offset / 4) % canvas.width; y += Math.floor(offset / 4 / canvas.width)
      }
    }
    return count ? { x: x / count / canvas.width, y: y / count / canvas.height } : null
  })
}

try {
  await page.goto(new URL('/demo', base).href, { waitUntil: 'domcontentloaded' })
  await until(() => page.getByTestId('online-toggle').isVisible(), 'case list loaded')
  assert.equal(requests.some(url => /\/games\/tank\//.test(url)), false)
  await page.locator('a.case-card[href="/demo/tank-battle"]').click()
  await until(() => page.getByTestId('mode-local').isVisible(), 'lazy mode selector')
  assert.ok(requests.some(url => url.endsWith('/CaseScreenHost.vue')))
  assert.equal(requests.some(url => /\/games\/tank\/(simulation|adapters|renderer|input)\//.test(url)), false)
  assert.equal(await page.getByTestId('room-lobby').count(), 0)
  await page.clock.pauseAt(new Date('2026-09-16T08:00:00Z'))
  await click('mode-local')
  assert.equal(await page.getByTestId('bots-1').isChecked(), true)
  assert.equal(await page.locator('input[name="bot-count"]').count(), 3)
  pass('case entry uses CaseScreenHost; engine absent before local play; modes and default 1 bot')

  await begin(1)
  assert.ok(sessionAttempts > 0)
  assert.equal(await page.getByTestId('tank-hp').textContent(), '生命 3/3')
  const dimensions = await page.getByTestId('tank-canvas').evaluate(canvas => ({ width: canvas.width, cssWidth: canvas.getBoundingClientRect().width }))
  assert.ok(dimensions.width <= Math.ceil(dimensions.cssWidth * 2))
  const firstPosition = await humanPosition()
  await page.keyboard.down('ArrowRight')
  await page.keyboard.down('Space')
  await page.clock.runFor(900)
  await page.keyboard.up('ArrowRight')
  await page.keyboard.up('Space')
  const moved = await humanPosition()
  assert.ok(firstPosition && moved && moved.x > firstPosition.x + 0.05)
  const insidePrevented = await page.getByTestId('tank-play-area').evaluate(element => {
    const event = new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true, cancelable: true })
    element.dispatchEvent(event)
    element.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true, cancelable: true }))
    return event.defaultPrevented
  })
  assert.equal(insidePrevented, true)
  pass('backend 503 does not prevent local play; real keyboard movement/fire and DPR capped at 2')

  await page.keyboard.down('ArrowRight')
  await page.getByRole('link', { name: '返回案例', exact: true }).focus()
  await until(async () => (await page.getByTestId('tank-pause').textContent()) === '继续', 'blur pause')
  const pausedTime = await page.getByTestId('tank-time').textContent()
  await page.clock.runFor(5000)
  assert.equal(await page.getByTestId('tank-time').textContent(), pausedTime)
  assert.equal((await probe()).frames, 0)
  const outsidePrevented = await page.getByRole('link', { name: '返回案例', exact: true }).evaluate(element => {
    const event = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    element.dispatchEvent(event); return event.defaultPrevented
  })
  assert.equal(outsidePrevented, false)
  await click('tank-pause')
  await page.clock.runFor(300)
  const beforeClear = await humanPosition()
  await page.clock.runFor(500)
  const afterClear = await humanPosition()
  assert.ok(Math.abs(beforeClear.x - afterClear.x) < 0.001)
  await page.keyboard.up('ArrowRight')
  pass('leaving game focus pauses and clears held movement; website links retain keyboard behavior')

  const currentTime = await page.getByTestId('tank-time').textContent()
  await page.clock.fastForward(60000)
  const toSeconds = value => value.split(':').reduce((minutes, seconds) => minutes * 60 + Number(seconds), 0)
  const afterStall = await page.getByTestId('tank-time').textContent()
  assert.ok(toSeconds(currentTime) - toSeconds(afterStall) <= 1)
  assert.equal((await probe()).frames, 1)
  pass('a long browser stall is capped instead of simulating a minute of catch-up')
  await page.screenshot({ path: path.join(output, 'tank-desktop.png') })

  for (const bots of [1, 2, 3]) {
    if (bots !== 1) await begin(bots)
    for (let elapsed = 0; elapsed <= 180000 && !await page.getByTestId('tank-result').count(); elapsed += 10000) {
      await page.clock.runFor(10000)
    }
    await until(() => page.getByTestId('tank-result').isVisible(), `${bots} bot settlement`)
    const result = await page.getByTestId('tank-result').textContent()
    assert.ok(['你赢了', '本局结束', '平局'].includes(result))
    assert.equal((await probe()).frames, 0)
    if (bots === 3) await page.screenshot({ path: path.join(output, 'tank-result.png') })
    pass(`${bots} bot complete match reaches a real fixed-step settlement`)
    await click('tank-restart')
    await page.clock.runFor(100)
    assert.equal(await page.getByTestId('tank-hp').textContent(), '生命 3/3')
    assert.equal(await page.getByTestId('tank-result').count(), 0)
    assert.equal((await probe()).frames, 1)
    await exit()
  }

  await page.setViewportSize({ width: 390, height: 844 })
  await begin(1)
  await until(() => page.getByTestId('tank-controls').isVisible(), 'mobile controls')
  const p0 = await humanPosition()
  const right = page.locator('[data-direction="right"]')
  await right.dispatchEvent('pointerdown', { pointerId: 71, pointerType: 'touch', button: 0, bubbles: true, cancelable: true })
  await page.locator('[data-fire]').dispatchEvent('pointerdown', { pointerId: 72, pointerType: 'touch', button: 0, bubbles: true, cancelable: true })
  await page.clock.runFor(600)
  const p1 = await humanPosition()
  assert.ok(p0 && p1 && p1.x > p0.x + 0.03)
  await right.dispatchEvent('pointercancel', { pointerId: 71, pointerType: 'touch', bubbles: true, cancelable: true })
  await page.locator('[data-fire]').dispatchEvent('pointercancel', { pointerId: 72, pointerType: 'touch', bubbles: true, cancelable: true })
  // The short muzzle ring can cover blue pixels while a tank moves into it.
  // Sample after its 400ms lifetime, then verify another interval without input.
  await page.clock.runFor(500)
  const stopped = await humanPosition()
  await page.clock.runFor(300)
  const p2 = await humanPosition()
  assert.ok(Math.abs(stopped.x - p2.x) < 0.001, `Pointer cancellation pixel positions: ${JSON.stringify({ p0, p1, stopped, p2 })}`)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.screenshot({ path: path.join(output, 'tank-mobile.png') })
  await exit()
  pass('mobile direction plus fire works; pointercancel stops movement; controls fit viewport')

  for (let attempt = 0; attempt < 4; attempt++) { await begin(1 + attempt % 3); await exit() }
  assert.equal((await probe()).maximumFrames, 1)
  assert.deepEqual(errors, [])
  pass('repeated starts/restarts/exits release all game RAFs, input listeners and observers without page errors')
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: true, checks }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: false, checks, error: error.message, pageErrors: errors }, null, 2))
  throw error
} finally { await context.close(); await browser.close() }
