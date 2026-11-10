import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { readFile, stat, mkdir, writeFile } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'

// Uses real production build files with an explicitly LOCAL HTTP policy fixture.
// This does not prove any production server configuration has been deployed.
const root = resolve(process.argv[2] || '')
assert.ok(process.argv[2], 'Pass an audited production build directory')
const output = resolve(root, `browser-${Date.now()}`)
await mkdir(output, { recursive: true })
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const audit = JSON.parse(await readFile(resolve(root, '3d-bundle-audit.json')))
const coreFiles = audit.chunks.filter((chunk) => chunk.modules.some((module) => /three\/build\/three\.(core|module)\.js$/.test(module.id))).map((chunk) => `/${chunk.file}`)
const mime = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.html': 'text/html', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.woff2': 'font/woff2' }
let failPath = null
let delayPath = null
const serverRequests = []
const server = createServer(async (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://local').pathname)
  try {
    if (Array.isArray(failPath) ? failPath.includes(pathname) : pathname === failPath) {
      res.writeHead(503, { 'Cache-Control': 'no-store' }).end('Injected test failure')
      return
    }
    if (pathname === delayPath) await new Promise((done) => setTimeout(done, 700))
    let file = resolve(root, `.${pathname}`)
    if (!file.startsWith(`${root}${sep}`)) file = resolve(root, 'index.html')
    let info = await stat(file).catch(() => null)
    if (!info?.isFile()) {
      if (extname(pathname)) { res.writeHead(404, { 'Cache-Control': 'no-cache' }).end('Missing static file'); return }
      file = resolve(root, 'index.html')
      info = await stat(file)
    }
    const type = mime[extname(file)] || 'application/octet-stream'
    const etag = `W/"${info.size}-${Math.round(info.mtimeMs)}"`
    const compressed = /(?:javascript|text\/css|application\/wasm)/.test(type) && /gzip/.test(req.headers['accept-encoding'] || '')
    const headers = { 'Content-Type': type, ETag: etag, 'Last-Modified': info.mtime.toUTCString(), 'Cache-Control': /^\/assets\/.+-[\w-]{8}\.(js|css)$/.test(pathname) ? 'public, max-age=31536000, immutable' : 'public, no-cache' }
    if (/(?:javascript|text\/css|application\/wasm)/.test(type)) headers.Vary = 'Accept-Encoding'
    if (req.headers['if-none-match'] === etag) {
      serverRequests.push({ pathname, status: 304, bytes: 0 })
      res.writeHead(304, headers).end(); return
    }
    const raw = await readFile(file)
    const body = compressed ? gzipSync(raw) : raw
    if (compressed) headers['Content-Encoding'] = 'gzip'
    headers['Content-Length'] = body.length
    serverRequests.push({ pathname, status: 200, bytes: body.length, rawBytes: raw.length, encoding: compressed ? 'gzip' : 'identity' })
    res.writeHead(200, headers).end(body)
  } catch (error) {
    res.writeHead(500).end(error.message)
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const report = { note: 'LOCAL production-build verification, Edge headless/SwiftShader; gzip/cache from test fixture, not deployed Nginx. CDP encodedDataLength includes protocol headers. Performance render marks are CPU submission, not GPU presentation.', coreFiles, scenarios: [], errors: [] }
let browser
try {
  browser = await chromium.launch({ headless: true, channel: process.env.BROWSER_CHANNEL || 'msedge', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] })
  const blockSW = process.argv.includes('--block-sw')
  report.serviceWorkersBlocked = blockSW
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: blockSW ? 'block' : 'allow' })
  const page = await context.newPage()
  page.setDefaultTimeout(45000)
  page.on('pageerror', (error) => report.errors.push(error.message))
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.clearBrowserCache')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
  const requests = []
  const active = new Map()
  let phase = 'A-cold-direct-home'
  cdp.on('Network.requestWillBeSent', (event) => {
    const entry = { phase, requestId: event.requestId, url: event.request.url, documentURL: event.documentURL, frameId: event.frameId, type: event.type, initiator: event.initiator, startedAt: event.timestamp }
    requests.push(entry); active.set(event.requestId, entry)
  })
  cdp.on('Network.requestServedFromCache', ({ requestId }) => { if (active.has(requestId)) active.get(requestId).servedFromCache = true })
  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    if (active.has(requestId)) Object.assign(active.get(requestId), { status: response.status, headers: response.headers, fromDiskCache: response.fromDiskCache, fromServiceWorker: response.fromServiceWorker, timing: response.timing, protocol: response.protocol })
  })
  cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength, timestamp }) => {
    if (active.has(requestId)) Object.assign(active.get(requestId), { encodedDataLength, endedAt: timestamp })
  })
  const snapshot = async (name) => {
    report.scenarios.push({ name, workerCount: page.workers().length, ...await page.evaluate(() => ({ url: location.href, observedAtMs: performance.now(), timeOrigin: performance.timeOrigin, canvasCount: document.querySelectorAll('canvas').length, measures: performance.getEntriesByType('measure').map(({ name, startTime, duration }) => ({ name, startTime, duration })), resources: performance.getEntriesByType('resource').map(({ name, initiatorType, startTime, responseStart, responseEnd, transferSize, encodedBodySize, decodedBodySize, workerStart, deliveryType, responseStatus }) => ({ name, initiatorType, startTime, responseStart, responseEnd, transferSize, encodedBodySize, decodedBodySize, workerStart, deliveryType, responseStatus })) })) })
    console.log(`PASS: ${name}`)
  }
  const readyHome = async (target = page) => {
    await target.locator('.case-card').first().waitFor()
    assert.equal(await target.locator('.site-layout').count(), 1)
    assert.equal(await target.locator('canvas').count(), 0)
    assert.equal(await target.locator('.yubot-stream-overlay').count(), 0)
    assert.equal(await target.evaluate(() => performance.getEntriesByType('resource').filter(({ name }) => new URL(name).pathname.includes('/models/yubot/stream/')).length), 0)
  }
  const readyDancer = async () => {
    await page.locator('.model-viewer canvas').waitFor()
    await page.waitForFunction(() => !document.querySelector('.model-loading'))
  }
  const clickCases = () => page.locator('.site-nav-link[href="/demo"]').click()
  const openDancer = () => page.locator('.case-card[href="/demo/3d-model-viewer"]').click()

  if (process.argv.includes('--baseline')) {
    // Record Network and case-list readiness without requiring render marks;
    // these timings do not measure the first visible pixel.
    await page.goto(`${origin}/`)
    await readyHome()
    await page.screenshot({ path: resolve(output, 'home.png') })
    await snapshot('baseline-cold')
    const before = await page.evaluate(() => performance.timeOrigin)
    phase = 'baseline-home-to-case'
    await openDancer()
    await readyDancer()
    report.baselineNavigationCreatesNewDocument = await page.evaluate(() => performance.timeOrigin) !== before
    await snapshot(phase)
    const fresh = await browser.newContext({ serviceWorkers: blockSW ? 'block' : 'allow' })
    const slowPage = await fresh.newPage()
    const slowCDP = await fresh.newCDPSession(slowPage)
    await slowCDP.send('Network.enable')
    await slowCDP.send('Network.clearBrowserCache')
    await slowCDP.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: 3_000_000 / 8, uploadThroughput: 3_000_000 / 8, connectionType: 'cellular3g' })
    await slowPage.goto(`${origin}/`)
    await readyHome(slowPage)
    report.baseline3Mbps = await slowPage.evaluate(() => ({ caseListObservedAtMs: performance.now(), resources: performance.getEntriesByType('resource').map(({ name, startTime, responseEnd, transferSize, encodedBodySize, decodedBodySize, workerStart }) => ({ name, startTime, responseEnd, transferSize, encodedBodySize, decodedBodySize, workerStart })) }))
    await fresh.close()
  } else {
  await page.goto(`${origin}/?modelPerf=1`)
  await readyHome()
  assert.equal(new URL(page.url()).pathname, '/')
  assert.equal(requests.filter((request) => coreFiles.includes(new URL(request.url).pathname) || /\.(glb|wasm)$/.test(new URL(request.url).pathname)).length, 0, 'homepage must not load 3D resources')
  await page.screenshot({ path: resolve(output, 'home.png') })
  await snapshot(phase)

  phase = 'A-cold-direct-model'
  await page.goto(`${origin}/demo/3d-model-viewer?modelPerf=1`)
  await readyDancer()
  await snapshot(phase)
  phase = 'B-warm-model-new-document'
  await page.goto(`${origin}/demo/3d-model-viewer?modelPerf=1&visit=2`)
  await readyDancer()
  await snapshot(phase)
  const warmCore = requests.filter((request) => request.phase === phase && coreFiles.includes(new URL(request.url).pathname))
  assert.ok(warmCore.length > 0)
  assert.ok(warmCore.every((request) => request.fromDiskCache || request.servedFromCache || request.status === 304), 'warm core must come from HTTP cache or validation')

  phase = 'C-home-to-case'
  const documentIdentity = await page.evaluate(() => performance.timeOrigin)
  await page.locator('.site-brand').click()
  await page.waitForURL(`${origin}/`)
  await readyHome()
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentIdentity, 'returning home must retain SPA document')
  const openStarted = await page.evaluate(() => performance.now())
  await openDancer()
  await readyDancer()
  report.dancerClickToReadyDOMMs = await page.evaluate((start) => performance.now() - start, openStarted)
  await snapshot(phase)
  phase = 'D-close-and-reopen-case'
  await clickCases()
  assert.equal(await page.locator('.model-viewer canvas').count(), 0)
  await openDancer()
  await readyDancer()
  await snapshot(phase)
  phase = 'E-other-page-and-back'
  await page.locator('.site-nav-link[href="/about"]').click()
  await page.waitForURL('**/about')
  await page.goBack()
  await readyDancer()
  await snapshot(phase)
  phase = 'F-history-forward-back'
  await page.goForward()
  await page.waitForURL('**/about')
  await page.goBack()
  await readyDancer()
  assert.equal(await page.evaluate(() => performance.timeOrigin), documentIdentity)
  assert.equal(requests.filter((request) => /^[C-F]-/.test(request.phase) && coreFiles.includes(new URL(request.url).pathname)).length, 0, 'same-document module must not be requested again')
  await snapshot(phase)

  phase = 'shared-decoder-across-robot-reopens'
  let firstDecoderRequestCount
  for (let count = 0; count < 2; count++) {
    await clickCases()
    await page.locator('.case-card[href="/demo/robot-scroll"]').click()
    await page.locator('.robot-canvas').waitFor()
    await page.waitForFunction(() => !document.querySelector('.robot-status'))
    assert.ok(page.workers().length <= 2, 'Draco worker pool must stay bounded across scenes')
    assert.equal(await page.locator('.robot-canvas').count(), 1)
    const decoderRequestCount = requests.filter((request) => request.phase === phase && /\/draco\//.test(request.url)).length
    if (count === 0) firstDecoderRequestCount = decoderRequestCount
    else assert.equal(decoderRequestCount, firstDecoderRequestCount, 'reopening the robot must reuse the shared decoder')
  }
  await page.screenshot({ path: resolve(output, 'robot.png') })
  await snapshot(phase)
  assert.ok(firstDecoderRequestCount <= 2, 'robot visits load at most one decoder wrapper and one WASM resource')
  await page.goto(`${origin}/demo/3d-model-viewer?modelPerf=1`)
  await readyDancer()
  await page.screenshot({ path: resolve(output, 'dancer.png') })
  await snapshot('F-direct-model-subroute')

  phase = 'case-model-failure-retry'
  await cdp.send('Network.clearBrowserCache')
  failPath = '/models/gltf/dancer.glb'
  await page.goto(`${origin}/demo/3d-model-viewer?modelPerf=1`)
  await page.locator('.model-loading button').waitFor()
  failPath = null
  await page.locator('.model-loading button').click()
  await readyDancer()
  assert.equal(await page.locator('.model-viewer canvas').count(), 1)
  await snapshot(phase)

  phase = 'robot-model-failure-retry'
  await cdp.send('Network.clearBrowserCache')
  failPath = ['/gltf/robot.glb', '/models/gltf/robot.glb']
  await page.goto(`${origin}/demo/robot-scroll?modelPerf=1`)
  await page.locator('.robot-retry').waitFor()
  failPath = null
  await page.locator('.robot-retry').click()
  await page.waitForFunction(() => !document.querySelector('.robot-status'))
  assert.equal(await page.locator('.robot-canvas').count(), 1)
  await snapshot(phase)

  phase = 'case-module-failure-recovery'
  await cdp.send('Network.clearBrowserCache')
  failPath = `/${audit.chunks.find((chunk) => chunk.entry?.endsWith('/ModelViewerCaseScreen.vue')).file}`
  await page.goto(`${origin}/demo/3d-model-viewer`)
  await page.getByRole('button', { name: '重新加载页面', exact: true }).waitFor()
  failPath = null
  await page.getByRole('button', { name: '重新加载页面', exact: true }).click()
  await readyDancer()
  await snapshot(phase)

  phase = 'non-3d-list-cold'
  await cdp.send('Network.clearBrowserCache')
  await page.goto(`${origin}/demo`)
  await page.locator('.case-card').first().waitFor()
  await page.waitForTimeout(500)
  assert.equal(requests.filter((request) => request.phase === phase && (coreFiles.includes(new URL(request.url).pathname) || /\.(glb|wasm)$/.test(new URL(request.url).pathname))).length, 0)
  assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0)
  await snapshot(phase)

  // Failure injection is at the local server, never Playwright routing: browser
  // routing would disable HTTP cache and invalidate the cache scenarios above.
  phase = 'decoder-failure-retry'
  await cdp.send('Network.clearBrowserCache')
  failPath = '/draco/draco_decoder.wasm'
  await page.goto(`${origin}/demo/robot-scroll?modelPerf=1`)
  await page.locator('.robot-retry').waitFor()
  failPath = null
  await page.locator('.robot-retry').click()
  await page.waitForFunction(() => !document.querySelector('.robot-status'))
  assert.equal(await page.locator('.robot-canvas').count(), 1)
  await snapshot(phase)

  phase = 'exit-during-case-load'
  await cdp.send('Network.clearBrowserCache')
  delayPath = '/models/gltf/dancer.glb'
  await page.goto(`${origin}/demo/3d-model-viewer?modelPerf=1`)
  await page.locator('.model-loading').waitFor()
  await page.locator('.site-brand').click()
  await page.waitForURL(`${origin}/`)
  await readyHome()
  await page.waitForTimeout(1200)
  assert.equal(await page.locator('canvas').count(), 0)
  delayPath = null
  await snapshot(phase)

  phase = '3Mbps-cold-simulation'
  await cdp.send('Network.clearBrowserCache')
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: 3_000_000 / 8, uploadThroughput: 3_000_000 / 8, connectionType: 'cellular3g' })
  await page.goto(`${origin}/?modelPerf=1`)
  await readyHome()
  await snapshot(phase)
  assert.equal(requests.filter((request) => new URL(request.url).pathname.includes('/models/yubot/stream/')).length, 0, 'hidden welcome page must never request its model stages')
  assert.deepEqual(report.errors, [])
  for (const path of ['/assets/missing.js', '/draco/missing.wasm', '/models/missing.glb']) {
    const response = await fetch(`${origin}${path}`)
    assert.equal(response.status, 404)
    assert.ok(!(await response.text()).includes('<html'))
  }
  }
  report.requests = requests
  report.serverRequests = serverRequests
  await context.close()
} finally {
  await writeFile(resolve(output, 'verification.json'), JSON.stringify(report, null, 2))
  if (browser) await browser.close()
  await new Promise((done) => server.close(done))
  console.log(`Browser evidence: ${output}`)
}
