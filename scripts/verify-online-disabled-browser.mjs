import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const base = new URL(process.env.ONLINE_TEST_URL || 'http://127.0.0.1:5175')
assert(['127.0.0.1', 'localhost'].includes(base.hostname) && !base.username && !base.password && !base.search && !base.hash)
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/online-disabled-browser')
await mkdir(output, { recursive: true })
const checks = [], errors = []
let browser, context, attempts = 0, sockets = 0
try {
  browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
  context = await browser.newContext({ viewport: { width: 1000, height: 850 } })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.pathname === '/api/online/session') { attempts++; return route.abort() }
    if (url.origin !== base.origin || /^\/(api|sys)\//.test(url.pathname)) return route.abort()
    return route.continue()
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.on('websocket', socket => { if (new URL(socket.url()).pathname === '/ws/online') sockets++ })
  for (const route of ['/', '/login', '/demo', '/demo/tank-battle?mode=online']) {
    await page.goto(new URL(route, base).href)
    await page.getByTestId('online-status').filter({ hasText: '未开放' }).waitFor()
  }
  assert.equal(await page.getByTestId('room-create').isEnabled(), false)
  await page.getByTestId('mode-back').click()
  await page.getByTestId('mode-local').click()
  await page.getByTestId('local-start').click()
  await page.getByTestId('tank-canvas').waitFor()
  await page.getByTestId('tank-play-area').focus()
  await page.keyboard.down('ArrowRight'); await page.waitForTimeout(250); await page.keyboard.up('ArrowRight')
  await page.getByTestId('tank-exit').click()
  await page.getByTestId('mode-local').waitFor()
  assert.equal(attempts, 0); assert.equal(sockets, 0); assert.deepEqual(errors, [])
  checks.push('online disabled across home/login/cases/manual game URL without HTTP/WS; local session still starts and exits')
  console.log(`PASS ${checks[0]}`)
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: true, checks, attempts, sockets }, null, 2))
} catch (error) {
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: false, checks, error: error.message, attempts, sockets, pageErrors: errors }, null, 2))
  throw error
} finally { await context?.close(); await browser?.close() }
