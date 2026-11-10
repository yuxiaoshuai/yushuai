import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const base = new URL(process.env.ONLINE_TEST_URL || 'http://127.0.0.1:5173')
assert(['127.0.0.1', 'localhost'].includes(base.hostname) && !base.username && !base.password && !base.search && !base.hash)
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/legacy-cases-browser')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
await mkdir(output, { recursive: true })
const cases = [
  { id: 'factory-ray-inspection', root: '.factory-ray-screen', canvas: '.canvas-container canvas' },
  { id: 'smart-community', root: '.community-case', canvas: '.community-scene canvas', status: '.community-status' },
  { id: 'robot-scroll', root: '.robot-scroll-screen', canvas: 'canvas', status: '.robot-status' },
  { id: 'face-morph-targets', root: '.face-morph-case', canvas: '.face-canvas canvas', status: '.face-status', ready: '.face-playback' },
  { id: '3d-model-viewer', root: '.model-viewer-screen', canvas: '.model-viewer__canvas canvas', status: '.model-loading' },
]
const checks = []
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe' })
const context = await browser.newContext({ viewport: { width: 1440, height: 960 } })
const safeMessage = value => String(value).replace(/([?&])[^\s)'"<>]+/g, '$1[omitted]').slice(0, 600)
try {
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (['data:', 'blob:'].includes(url.protocol)) return route.continue()
    if (url.origin !== base.origin) return route.abort()
    if (/^\/(api|sys)\//.test(url.pathname) && url.pathname !== '/api/online/session') return route.abort()
    return route.continue()
  })
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url())
    if (url.hostname === base.hostname && url.port === base.port) socket.connectToServer()
    else socket.close()
  })
  for (const spec of cases) {
    const page = await context.newPage()
    const pageErrors = [], failedRequests = [], badResponses = []
    const started = Date.now()
    page.on('pageerror', error => pageErrors.push(safeMessage(error.message)))
    page.on('requestfailed', request => failedRequests.push({ path: new URL(request.url()).pathname, failure: safeMessage(request.failure()?.errorText) }))
    page.on('response', response => { if (response.status() >= 400) badResponses.push({ path: new URL(response.url()).pathname, status: response.status() }) })
    let passed = false, error = null
    try {
      await page.goto(new URL(`/demo/${spec.id}`, base).href, { waitUntil: 'domcontentloaded', timeout: 15000 })
      await page.waitForFunction(spec => {
        const root = document.querySelector(spec.root)
        const canvas = root?.querySelector(spec.canvas)
        return root && canvas && canvas.width > 0 && canvas.height > 0
          && (!spec.status || !root.querySelector(spec.status))
          && (!spec.ready || root.querySelector(spec.ready))
      }, spec, { timeout: Math.max(1, 30000 - (Date.now() - started)) })
      assert.equal(pageErrors.length, 0, 'No uncaught error before ready')
      passed = true
    } catch (failure) { error = safeMessage(failure.message) }
    const state = await page.evaluate(spec => ({
      rootPresent: !!document.querySelector(spec.root),
      canvasCount: document.querySelector(spec.root)?.querySelectorAll(spec.canvas).length || 0,
      statusText: spec.status ? document.querySelector(spec.root)?.querySelector(spec.status)?.textContent?.trim().slice(0, 400) || null : null,
      readyControl: spec.ready ? !!document.querySelector(spec.root)?.querySelector(spec.ready) : null,
      hostError: document.querySelector('.missing-screen')?.textContent?.trim().slice(0, 400) || null,
      onlineStatus: document.querySelector('[data-testid="online-status"]')?.textContent?.trim() || null,
    }), spec).catch(() => null)
    await page.screenshot({ path: path.join(output, `${spec.id}-${passed ? 'ready' : 'not-ready'}.png`) }).catch(() => {})
    checks.push({ id: spec.id, passed, elapsedMs: Date.now() - started, error, state, pageErrors, failedRequests, badResponses })
    console.log(`${passed ? 'PASS' : 'FAIL'} ${spec.id}: ${state?.statusText || (passed ? 'ready' : error)}`)
    await page.close()
  }
} finally {
  await context.close()
  await browser.close()
  const passed = checks.length === cases.length && checks.every(check => check.passed)
  if (!passed) process.exitCode = 1
  await writeFile(path.join(output, 'results.json'), JSON.stringify({
    passed,
    checks, limitations: ['Local Chrome readiness only; no physical device or 3D visual/performance parity claim', 'External and unrelated business APIs blocked; only local static assets and isolated online accepted', 'Per-case readiness budget 30 seconds; no production requests or file modifications'],
  }, null, 2))
}
