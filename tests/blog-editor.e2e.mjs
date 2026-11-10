import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

// Uses an isolated browser context: no fixtures are added to a real user's DB.
// Run against `npm run dev`: node tests/blog-editor.e2e.mjs
const origin = process.env.BLOG_TEST_URL || 'http://127.0.0.1:5173'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
const page = await context.newPage()
const failures = []
page.on('pageerror', error => failures.push(error.message))
page.on('dialog', dialog => dialog.accept())
const imageBytes = async (width, height, color) => Buffer.from(await page.evaluate(({ width, height, color }) => {
  const canvas = document.createElement('canvas')
  canvas.width = width; canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = color; ctx.fillRect(0, 0, width, height)
  return canvas.toDataURL('image/png').split(',')[1]
}, { width, height, color }), 'base64')
const waitImages = async count => {
  await page.waitForFunction(count => document.querySelectorAll('.blog-editable .blog-media img').length === count, count)
}
const snapshot = async () => page.evaluate(async () => {
  const { blogRepository } = await import('/src/blog/data/repository.js')
  const id = location.pathname.split('/').at(-1)
  return blogRepository.get(id)
})
const save = async () => {
  await page.getByRole('button', { name: '保存草稿', exact: true }).click()
  await page.waitForURL(/\/blog\/edit\//)
  await page.waitForFunction(() => document.querySelector('.save-status')?.textContent === '已保存')
}
try {
  await page.goto(`${origin}/blog/write`)
  const body = page.getByRole('textbox', { name: '文章正文', exact: true })
  await body.waitFor()
  await page.getByRole('textbox', { name: '文章标题', exact: true }).fill('编辑器验收')
  await body.fill('中文正文与格式\n第二段落')
  await body.press('Control+Home')
  await body.press('Shift+End')
  await page.getByRole('button', { name: '加粗 · Ctrl/Cmd+B', exact: true }).click()
  assert.equal(await body.locator('strong').first().textContent(), '中文正文与格式')

  // Modal formatting restores the original range rather than moving to doc end.
  await page.getByRole('button', { name: '插入或修改链接', exact: true }).click()
  await page.getByPlaceholder('https://', { exact: true }).fill('https://example.com/editor')
  await page.getByRole('dialog', { name: '链接', exact: true }).getByRole('button', { name: '应用', exact: true }).click()
  assert.equal(await body.locator('a').first().textContent(), '中文正文与格式')
  assert.equal(await body.locator('a').first().getAttribute('href'), 'https://example.com/editor')
  for (const level of [2, 3, 4]) {
    await page.getByRole('button', { name: '段落与标题', exact: true }).click()
    await page.getByRole('menuitem', { name: `H${level} 标题`, exact: true }).click()
    assert.equal(await body.locator(`h${level}`).first().textContent(), '中文正文与格式')
  }
  await page.getByRole('button', { name: '段落与标题', exact: true }).click()
  await page.getByRole('menuitem', { name: '正文', exact: true }).click()
  for (const [label, selector] of [['斜体 · Ctrl/Cmd+I', 'em'], ['下划线 · Ctrl/Cmd+U', 'u'], ['删除线', 's']]) {
    await page.getByRole('button', { name: label, exact: true }).click()
    assert.equal(await body.locator(selector).first().textContent(), '中文正文与格式')
  }
  await page.getByRole('button', { name: '文字颜色与高亮', exact: true }).click()
  await page.getByRole('button', { name: '文字颜色 #b91c1c', exact: true }).click()
  await page.getByRole('button', { name: '背景高亮 #fef08a', exact: true }).click()
  assert.equal(await body.locator('mark').first().textContent(), '中文正文与格式')
  await page.getByRole('button', { name: '文字颜色与高亮', exact: true }).click()
  await page.waitForTimeout(50)
  await body.press('Control+End')
  await body.press('Enter')

  const first = await imageBytes(24, 18, '#369')
  const second = await imageBytes(32, 20, '#693')
  const third = await imageBytes(40, 25, '#936')
  await page.getByRole('button', { name: '插入图片或图文块', exact: true }).click()
  const firstChooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '插入图片', exact: true }).click()
  await (await firstChooser).setFiles([{ name: 'first.png', mimeType: 'image/png', buffer: first }, { name: 'second.png', mimeType: 'image/png', buffer: second }])
  await waitImages(2)
  assert.deepEqual(await body.locator('.blog-media img').evaluateAll(images => images.map(image => Number(image.getAttribute('width')))), [24, 32])

  await body.press('Control+End')
  await body.press('ArrowDown')
  await body.press('Enter')
  await body.evaluate((element, bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], 'clipboard.png', { type: 'image/png' }))
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
  }, [...third])
  await waitImages(3)

  await body.evaluate((element, bytes) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([new Uint8Array(bytes)], 'drop.png', { type: 'image/png' }))
    const rect = element.getBoundingClientRect()
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 30, clientY: rect.top + 30 }))
  }, [...first])
  await waitImages(4)

  await body.locator('.blog-media').first().getByRole('button', { name: '图片设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '图片设置', exact: true })
  await settings.getByPlaceholder('简短描述图片内容').fill('测试图片替代文本')
  await settings.locator('input').nth(1).fill('测试图片说明')
  await settings.getByText('右对齐', { exact: true }).click()
  await settings.getByRole('button', { name: '应用', exact: true }).click()
  assert.equal(await body.locator('.blog-media').first().getAttribute('data-align'), 'right')
  assert.equal(await body.locator('.blog-media img').first().getAttribute('alt'), '测试图片替代文本')

  await body.press('Control+End')
  await body.press('ArrowDown')
  await body.press('Enter')
  await page.getByRole('button', { name: '插入图片或图文块', exact: true }).click()
  const layoutChooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '左图右文', exact: true }).click()
  await (await layoutChooser).setFiles({ name: 'layout.png', mimeType: 'image/png', buffer: second })
  await waitImages(5)
  await body.locator('.blog-media-text__content > p').last().fill('图文块中文说明')
  assert.equal(await body.locator('.blog-media-text').last().getAttribute('data-side'), 'left')
  await body.locator('.blog-media-text').last().getByRole('button', { name: '左图右文', exact: true }).click()
  assert.equal(await body.locator('.blog-media-text').last().getAttribute('data-side'), 'right')

  await save()
  const stored = await snapshot()
  assert.ok(stored.working.content.content.some(node => node.type === 'mediaText'))
  assert.ok(!JSON.stringify(stored.working.content).includes('blob:'))
  assert.ok(!JSON.stringify(stored.working.content).includes('data:image'))
  await page.reload()
  await waitImages(5)
  assert.equal(await body.locator('.blog-media-text__content > p').last().textContent(), '图文块中文说明')
  assert.equal(await body.locator('.blog-media img').first().getAttribute('alt'), '测试图片替代文本')

  await body.press('Control+End')
  await page.getByRole('button', { name: '表格', exact: true }).click()
  await page.getByRole('menuitem', { name: '插入 3 × 3 表格', exact: true }).click()
  assert.equal(await body.locator('table tr').count(), 3)
  await page.getByRole('button', { name: '表格', exact: true }).click()
  await page.getByRole('menuitem', { name: '下方插入行', exact: true }).click()
  assert.equal(await body.locator('table tr').count(), 4)
  await page.getByRole('button', { name: '表格', exact: true }).click()
  await page.getByRole('menuitem', { name: '右侧插入列', exact: true }).click()
  assert.equal(await body.locator('table tr').first().locator('th,td').count(), 4)
  await page.getByRole('button', { name: '表格', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除表格', exact: true }).click()
  assert.equal(await body.locator('table').count(), 0)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  assert.equal(await body.locator('table').count(), 1)
  await page.getByRole('button', { name: '重做', exact: true }).click()
  assert.equal(await body.locator('table').count(), 0)

  // If an image node is removed while IndexedDB work is pending, its completion
  // must not reinsert it. The adapter itself still persists the selected file.
  await page.evaluate(async () => {
    const { mediaAdapter } = await import('/src/blog/data/media.js')
    const original = mediaAdapter.save.bind(mediaAdapter)
    mediaAdapter.save = async file => { await new Promise(resolve => setTimeout(resolve, 1500)); return original(file) }
  })
  await body.press('Control+End')
  await page.getByRole('button', { name: '插入图片或图文块', exact: true }).click()
  const removedChooser = page.waitForEvent('filechooser')
  await page.getByRole('menuitem', { name: '插入图片', exact: true }).click()
  await (await removedChooser).setFiles({ name: 'removed.png', mimeType: 'image/png', buffer: first })
  await page.waitForTimeout(600)
  const pending = body.locator('.blog-media').filter({ hasText: '正在处理本地图片' }).last()
  await pending.getByRole('button', { name: '删除', exact: true }).click()
  await page.waitForTimeout(1100)
  assert.equal(await body.locator('.blog-media img').count(), 5)
  assert.equal(await body.locator('.blog-media').count(), 5)
  await page.getByRole('button', { name: '撤销', exact: true }).click()
  await body.getByText('图片处理已中断，请重新选择图片。', { exact: true }).waitFor()
  const interrupted = body.locator('.blog-media').filter({ hasText: '图片处理已中断' }).last()
  await interrupted.getByRole('button', { name: '删除', exact: true }).click()
  assert.equal(await body.locator('.blog-media').count(), 5)

  await page.setViewportSize({ width: 390, height: 844 })
  assert.equal(await body.locator('.blog-media-text__content').last().evaluate(element => getComputedStyle(element).display), 'flex')
  await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1, null, { timeout: 3000 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  await body.locator('.blog-media').first().getByRole('button', { name: '图片设置', exact: true }).click()
  assert.ok((await page.getByRole('dialog', { name: '图片设置', exact: true }).boundingBox()).width <= 390)
  await page.getByRole('dialog', { name: '图片设置', exact: true }).getByRole('button', { name: '取消', exact: true }).click()

  assert.deepEqual(failures, [])
  console.log('PASS: Chinese text, bold, link selection, image picker/order, paste, drop, settings, media text, persistence, deleted placeholder, mobile layout, no runtime errors')
} catch (error) {
  console.error('Editor HTML at failure:', await page.locator('.blog-editable').innerHTML().catch(() => '(editor unavailable)'))
  console.error('Overflow at failure:', await page.evaluate(() => [...document.querySelectorAll('body *')].map(element => ({ tag: element.tagName, class: element.className, rect: element.getBoundingClientRect().toJSON() })).filter(item => item.rect.width > 0 && (item.rect.right > innerWidth + 1 || item.rect.left < -1)).slice(0, 20)))
  console.error('Runtime errors:', failures)
  throw error
} finally {
  await context.close()
  await browser.close()
}
