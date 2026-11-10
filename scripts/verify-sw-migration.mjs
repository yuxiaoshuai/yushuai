import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

// Real browser verification of only the legacy SW migration. Uses an isolated
// local origin and a new persistent profile, retained for inspection (no delete).
assert.ok(process.argv[2], 'Pass an output directory for the report and retained browser profile')
const repo = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(process.argv[2])
const runDirectory = resolve(output, `sw-migration-${Date.now()}`)
await mkdir(runDirectory, { recursive: true })
const profile = resolve(runDirectory, 'browser-profile')
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
const legacyRef = process.env.LEGACY_SW_REF || 'HEAD'
const legacyCommit = execFileSync('git', ['rev-parse', '--verify', legacyRef], { cwd: repo, encoding: 'utf8' }).trim()
const legacyWorker = execFileSync('git', ['show', `${legacyCommit}:public/yubot-cache-sw.js`], { cwd: repo, encoding: 'utf8' })
assert.match(legacyWorker, /cache\.addAll\(YUBOT_MODEL_URLS\)/, 'Set LEGACY_SW_REF to a commit containing the legacy precache worker')
const retiredWorker = await readFile(resolve(repo, 'public/yubot-cache-sw.js'), 'utf8')
const modelPrefix = '/models/yubot/stream/'
const modelPath = `${modelPrefix}stage-01-face-v3.glb`
let generation = 'legacy'
const requests = []
const server = createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://local').pathname
  requests.push({ pathname, generation, destination: req.headers['sec-fetch-dest'] })
  const headers = { 'Cache-Control': 'no-cache', 'X-Fixture-Generation': generation }
  try {
    if (pathname === '/yubot-cache-sw.js') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' }).end(generation === 'legacy' ? legacyWorker : retiredWorker)
    } else if (pathname === '/other-worker.js') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' }).end("self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));")
    } else if (pathname.startsWith(modelPrefix)) {
      const file = resolve(repo, 'public', `.${pathname}`)
      assert.ok(file.startsWith(`${resolve(repo, 'public', 'models', 'yubot', 'stream')}${sep}`))
      res.writeHead(200, { ...headers, 'Content-Type': 'model/gltf-binary' }).end(await readFile(file))
    } else if (pathname === '/' || pathname === '/next-document') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html' }).end('<!doctype html><html><head><meta charset="utf-8"><title>Local SW migration verification</title></head><body>Local SW migration verification</body></html>')
    } else {
      res.writeHead(404, headers).end('Not found')
    }
  } catch (error) {
    res.writeHead(500, headers).end(error.message)
  }
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`
const report = {
  note: 'Real local Edge browser, isolated profile/origin; legacy worker from the recorded Git commit and current retirement worker. This does not verify production deployment.',
  origin,
  profile,
  legacyCommit,
  checks: [],
  errors: [],
}
let context
const snapshot = async (page) => page.evaluate(async () => ({
  caches: await caches.keys(),
  registrations: (await navigator.serviceWorker.getRegistrations()).map((registration) => ({ scope: registration.scope, scriptURL: registration.active?.scriptURL })),
  controller: navigator.serviceWorker.controller?.scriptURL || null,
}))
try {
  context = await chromium.launchPersistentContext(profile, { headless: true, channel: process.env.BROWSER_CHANNEL || 'msedge' })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror', (error) => report.errors.push(error.message))
  await page.goto(origin)
  await page.evaluate(async () => {
    const unrelated = await caches.open('unrelated-cache-preserve-me')
    await unrelated.put('/sentinel', new Response('unrelated data'))
    await navigator.serviceWorker.register('/other-worker.js', { scope: '/unrelated/' })
    await navigator.serviceWorker.register('/yubot-cache-sw.js', { updateViaCache: 'none' })
    await navigator.serviceWorker.ready
  })
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/yubot-cache-sw.js'))
  report.before = await snapshot(page)
  assert.ok(report.before.caches.includes('yubot-model-cache-v3'))
  assert.ok(report.before.caches.includes('unrelated-cache-preserve-me'))
  assert.equal(report.before.registrations.length, 2)
  const initialModels = requests.filter(({ pathname }) => pathname.startsWith(modelPrefix))
  assert.equal(initialModels.length, 6, 'baseline install prefetches all six models')
  const legacyFetch = await page.evaluate(async (path) => (await fetch(path)).headers.get('X-Fixture-Generation'), modelPath)
  assert.equal(legacyFetch, 'legacy')
  assert.equal(requests.filter(({ pathname }) => pathname.startsWith(modelPrefix)).length, 6, 'baseline fetch uses the installed model cache')
  report.checks.push('Legacy worker installed, controlled the page, precached six GLBs, and served the cached first model.')

  generation = 'retired'
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration('/')
    if (!registration) throw new Error('Legacy registration missing before update')
    await registration.update()
  })
  // Registration.update() resolves before the new worker finishes activation.
  // Poll the async browser API explicitly, and retain a bounded failure deadline.
  await page.evaluate(async () => {
    const deadline = Date.now() + 30000
    while ((await navigator.serviceWorker.getRegistrations()).some(({ scope }) => scope === `${location.origin}/`)) {
      if (Date.now() > deadline) throw new Error('Retirement did not unregister within 30 seconds')
      await new Promise((done) => setTimeout(done, 50))
    }
  })
  report.after = await snapshot(page)
  assert.ok(report.after.caches.every((name) => !name.startsWith('yubot-model-cache-')))
  assert.ok(report.after.caches.includes('unrelated-cache-preserve-me'))
  assert.equal(report.after.registrations.length, 1)
  assert.equal(report.after.registrations[0].scope, `${origin}/unrelated/`)
  assert.equal(await page.evaluate(async () => (await (await caches.open('unrelated-cache-preserve-me')).match('/sentinel')).text()), 'unrelated data')
  assert.equal(requests.filter(({ pathname }) => pathname.startsWith(modelPrefix)).length, 6, 'retirement must not prefetch GLBs')
  report.checks.push('Retirement removed only the legacy model cache family and its own registration, preserving unrelated cache bytes and another SW registration; no new model prefetch.')

  const currentFetch = await page.evaluate(async (path) => (await fetch(path)).headers.get('X-Fixture-Generation'), modelPath)
  assert.equal(currentFetch, 'retired', 'already-open page must receive the current network response')
  assert.equal(requests.filter(({ pathname }) => pathname.startsWith(modelPrefix)).length, 7)
  report.checks.push('Already-open page fetched the current model response from the local server after retirement.')
  await page.goto(`${origin}/next-document`)
  report.nextDocument = await snapshot(page)
  assert.equal(report.nextDocument.controller, null)
  assert.equal(report.nextDocument.registrations.length, 1)
  assert.equal(report.errors.length, 0)
  report.checks.push('A new document has no legacy/retirement controller; unrelated SW remains registered; no page errors.')
  report.passed = true
  console.log(`PASS: ${report.checks.join('\nPASS: ')}`)
} catch (error) {
  report.passed = false
  report.failure = error.stack
  throw error
} finally {
  await context?.close()
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  report.requests = requests
  await writeFile(resolve(runDirectory, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.log(`Report and retained profile: ${runDirectory}`)
}
