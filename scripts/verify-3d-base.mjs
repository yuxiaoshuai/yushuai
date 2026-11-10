import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { preview } from 'vite'

const root = resolve(process.argv[2] || '')
assert.ok(process.argv[2], 'Pass a production build made with BUILD_BASE=/portfolio/')
const base = process.env.BUILD_BASE || '/portfolio/'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const output = resolve(root, `base-browser-${Date.now()}`)
await mkdir(output, { recursive: true })
const server = await preview({
  configFile: false,
  base,
  build: { outDir: root },
  preview: { host: '127.0.0.1', port: 4191, strictPort: true, open: false },
})
const origin = 'http://127.0.0.1:4191'
const report = {
  note: 'Local Vite production preview with a non-root base; not deployed HTTP cache/compression validation.',
  base, requests: [], responses: [], errors: [], scenarios: [],
}
let browser
try {
  browser = await chromium.launch({
    headless: true, channel: process.env.BROWSER_CHANNEL || 'msedge',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  page.setDefaultTimeout(45000)
  page.on('request', (request) => report.requests.push(request.url()))
  page.on('response', (response) => report.responses.push({
    url: response.url(), status: response.status(), headers: response.headers(),
  }))
  page.on('pageerror', (error) => report.errors.push(error.message))

  await page.goto(`${origin}${base}?modelPerf=1`)
  await page.locator('.case-card').first().waitFor()
  assert.equal(new URL(page.url()).pathname, base)
  assert.equal(await page.locator('.site-layout').count(), 1)
  assert.equal(await page.locator('.site-nav-link.is-active').getAttribute('href'), `${base}demo`)
  assert.equal(await page.locator('canvas').count(), 0)
  assert.equal(await page.locator('.yubot-stream-overlay').count(), 0)
  assert.equal(report.requests.filter((url) => /\.(glb|wasm)$/.test(new URL(url).pathname) || new URL(url).pathname.includes('/models/yubot/stream/')).length, 0, 'homepage must not request 3D models or decoders')
  await page.screenshot({ path: resolve(output, 'home-base.png') })
  const timeOrigin = await page.evaluate(() => performance.timeOrigin)
  report.scenarios.push({ name: 'cold direct base homepage shows case list without welcome models', timeOrigin, url: page.url() })
  console.log('PASS: the base homepage opens the case list without a welcome canvas or model requests.')

  await page.locator(`.site-nav-link[href="${base}about"]`).click()
  await page.waitForURL(`${origin}${base}about`)
  await page.locator(`.site-nav-link[href="${base}demo"]`).click()
  await page.waitForURL(`${origin}${base}demo`)
  await page.locator('.case-card').first().waitFor()
  assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin)
  assert.equal(await page.locator('.yubot-stream-overlay canvas').count(), 0)
  report.scenarios.push({ name: 'home to about and cases preserves SPA document', url: page.url(), timeOrigin })
  console.log('PASS: navigating from the base homepage to about and cases preserves timeOrigin.')

  await page.goto(`${origin}${base}demo/3d-model-viewer?modelPerf=1`)
  await page.locator('.model-viewer canvas').waitFor()
  await page.waitForFunction(() => performance.getEntriesByType('mark').some(({ name }) => name.endsWith(':first-frame')))
  assert.equal(await page.locator('.model-loading').count(), 0)
  const dancer = report.responses.filter(({ url }) => new URL(url).pathname.endsWith('/models/gltf/dancer.glb'))
  assert.equal(dancer.length, 1)
  assert.equal(new URL(dancer[0].url).pathname, `${base}models/gltf/dancer.glb`)
  assert.equal(dancer[0].status, 200)
  await page.screenshot({ path: resolve(output, 'dancer-base.png') })
  report.scenarios.push({ name: 'direct case subroute renders dancer', url: page.url(), dancerResponse: dancer[0] })
  assert.equal(report.requests.filter((url) => new URL(url).pathname.includes('/models/yubot/stream/')).length, 0)
  assert.deepEqual(report.errors, [])
  console.log('PASS: direct /portfolio/demo/3d-model-viewer renders dancer from the base-prefixed URL without runtime errors.')
} finally {
  await writeFile(resolve(output, 'report.json'), JSON.stringify(report, null, 2))
  if (browser) await browser.close()
  await new Promise((done) => server.httpServer.close(done))
  console.log(`Base path browser report: ${output}`)
}
