// Local, isolated Chrome / SwiftShader. The provider route is intercepted in
// Playwright. No key, real provider, saved browser profile or external API.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { preview } from 'vite'

const [build, destination] = process.argv.slice(2)
assert.ok(build, 'Provide a Vite build directory')
const output = resolve(destination || 'test-results/optimus-' + Date.now())
await mkdir(output, { recursive: true })
const server = await preview({
  build: { outDir: resolve(build) },
  preview: { host: '127.0.0.1', port: 4186, open: false },
})
const origin = server.resolvedUrls.local[0]
const errors = [],
  requests = []
const plans = [
  {
    reply: '我会抬手。',
    actions: [
      {
        type: 'pose',
        duration: 0.8,
        targets: [
          {
            effector: 'right_index_tip',
            target: 'right_temple',
            space: 'landmark',
            offset: [0, 0.015, 0.02],
          },
        ],
        support: ['left_foot', 'right_foot'],
      },
    ],
  },
  { reply: '保持。', actions: [{ type: 'wait', duration: 0.25 }] },
  {
    reply: '我会坐下。',
    actions: [
      {
        type: 'pose',
        duration: 1.2,
        support: ['seat'],
        constraints: { seat: [0, 0.53, -0.18], upright: 1 },
        joints: { 'thighR:x': 90, 'thighL:x': 90, 'shinR:x': 90, 'shinL:x': 90 },
      },
    ],
  },
  { reply: '慢慢复位。', actions: [{ type: 'stand', duration: 4 }] },
]
let browser
try {
  browser = await chromium.launch({
    headless: true,
    channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  const page = await browser.newPage({
    viewport: { width: 1366, height: 850 },
    serviceWorkers: 'block',
  })
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    if (request.url() === origin + 'api/online/session') return route.fulfill({ json: {} })
    if (request.url() === origin + 'mock/chat/completions') {
      const answer = plans[requests.length]
      requests.push(request.postDataJSON())
      return route.fulfill({
        json: { choices: [{ message: { content: JSON.stringify(answer) } }] },
      })
    }
    if (!request.url().startsWith(origin)) return route.abort()
    return route.continue()
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const shot = (name) => page.screenshot({ path: join(output, name + '.png') })
  await page.goto(origin + 'demo/optimus-motion')
  await button('配置大模型').click()
  await page.getByLabel('Base URL').fill(origin + 'mock')
  await page.getByLabel('模型名称').fill('offline')
  await button('应用设置').click()
  const input = page.getByLabel('对话输入')
  async function send(text, complete = true) {
    await input.fill(text)
    await input.press('Enter')
    await button('停止回复和动作').waitFor()
    if (complete) {
      await button('发送').waitFor()
      assert.equal(await page.getByRole('alert').count(), 0)
    }
  }
  await send('抬手')
  await shot('contact')
  await send('保持')
  await send('坐下')
  await shot('seat')
  const system = (idx) => requests[idx].messages[0].content
  assert.ok(system(1).includes('"points"') && system(1).includes('"right_index_tip"'))
  assert.equal(system(1), system(2), 'wait preserves the actual state')
  await send('慢慢复位', false)
  await button('停止回复和动作').click()
  await page.getByText('已停止').waitFor()
  await button('动画组合').click()
  assert.equal(await page.locator('.animations .modes + .tools button').count(), 2)
  assert.equal(await page.locator('.joints .tools').count(), 0)
  await button('恢复站姿').click()
  const slider = page.getByRole('slider').first()
  await slider.focus()
  await slider.press('ArrowRight')
  assert.equal(await slider.inputValue(), '1')
  await button('显示骨架').click()
  await button('隐藏骨架').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await button('动画组合').click()
  await button('挥手').click()
  await page.waitForTimeout(950)
  await shot('mobile')
  await button('恢复站姿').click()
  assert.equal(await button('挥手').getAttribute('aria-pressed'), 'false')
  await button('关节参数').click()
  assert.equal(await button('恢复站姿').count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.equal(requests.length, plans.length)
  assert.deepEqual(errors, [])
  console.log({ browser: browser.version(), output, simulatedRequests: requests.length, errors })
} finally {
  await browser?.close()
  await server.close()
}
