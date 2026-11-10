import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from '@playwright/test'

const origin = process.env.BLOG_TEST_URL || 'http://127.0.0.1:5173'
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'Local browser acceptance only')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({ viewport: { width: 1360, height: 940 }, permissions: ['clipboard-read', 'clipboard-write'] })
const page = await context.newPage()
const errors = []
page.on('pageerror', error => errors.push(error.message))
await mkdir('test-results', { recursive: true })
try {
  await page.goto(`${origin}/blog`)
  await page.getByRole('heading', { name: '博客', exact: true }).waitFor()
  await page.evaluate(async () => {
    const { blogRepository } = await import('/src/blog/data/repository.js')
    const { mediaAdapter } = await import('/src/blog/data/media.js')
    const canvas = document.createElement('canvas')
    canvas.width = 720; canvas.height = 440
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#087dbb'; ctx.fillRect(0, 0, 720, 440)
    ctx.fillStyle = '#ffffff'; ctx.font = '44px sans-serif'; ctx.fillText('本地图片预览', 160, 240)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    const media = await mediaAdapter.save(blob)
    const text = (value, marks) => ({ type: 'text', text: value, ...(marks ? { marks } : {}) })
    const p = value => ({ type: 'paragraph', content: [text(value)] })
    const image = { type: 'mediaImage', attrs: { ...media, align: 'center', displayWidth: 80, alt: '本地测试图片', caption: '图片说明', state: 'ready' } }
    const content = { type: 'doc', content: [
      { type: 'heading', attrs: { level: 2 }, content: [text('中文阅读与格式')] },
      { type: 'paragraph', content: [text('加粗', [{ type: 'bold' }]), text('、'), text('斜体', [{ type: 'italic' }]), text('、'), text('下划线', [{ type: 'underline' }]), text('、'), text('删除线', [{ type: 'strike' }]), text('。'), text('安全外链', [{ type: 'link', attrs: { href: 'https://example.com' } }]), text('危险链接已清理', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])] },
      { type: 'blockquote', content: [p('引用保持清晰的层级，并沿用网站颜色。')] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [p('无序列表')] }] },
      { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p('有序列表')] }] },
      { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('任务已完成')] }] },
      { type: 'heading', attrs: { level: 3 }, content: [text('重复标题')] },
      { type: 'codeBlock', attrs: { language: 'javascript' }, content: [text(`const message = "中文代码";\nconsole.log(message);\n// ${'long-code-'.repeat(40)}`)] },
      { type: 'table', content: [{ type: 'tableRow', content: Array.from({ length: 8 }, (_, i) => ({ type: 'tableHeader', attrs: { colwidth: [180] }, content: [p(`列 ${i + 1}`)] })) }, { type: 'tableRow', content: Array.from({ length: 8 }, () => ({ type: 'tableCell', content: [p('宽表格内容')] })) }] },
      { type: 'heading', attrs: { level: 4 }, content: [text('重复标题')] },
      image,
      { type: 'mediaText', attrs: { side: 'right' }, content: [image, p('图文布局保持独立。文字与图片在桌面端并排，在移动端上下排列。'), p('图片右侧布局。')] },
      ...Array.from({ length: 8 }, () => p('中文正文保持舒适的字号和段落间距。'.repeat(8))),
    ] }
    const record = await blogRepository.create({ title: '阅读体验验收', slug: 'reading-acceptance', summary: '用于隔离浏览器验收的文章。', content })
    await blogRepository.publish(record.id, record.version)
  })
  await page.goto(`${origin}/blog/article/reading-acceptance`)
  await page.locator('.blog-prose .blog-media img').first().waitFor()
  assert.equal(await page.locator('.blog-prose strong').textContent(), '加粗')
  assert.equal(await page.locator('.blog-prose em').textContent(), '斜体')
  assert.equal(await page.locator('.blog-prose u').textContent(), '下划线')
  assert.equal(await page.locator('.blog-prose s').textContent(), '删除线')
  assert.equal(await page.locator('.blog-prose a[href^="javascript:"]').count(), 0)
  assert.match(await page.locator('.blog-prose a').getAttribute('rel'), /noopener/)
  assert.ok(await page.locator('.blog-code .hljs-keyword').count())
  assert.ok(await page.locator('.blog-code pre').evaluate(n => n.scrollWidth > n.clientWidth))
  assert.ok(await page.locator('.blog-table-scroll').evaluate(n => n.scrollWidth > n.clientWidth))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.getByRole('button', { name: '复制代码', exact: true }).click()
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /const message/)
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('test clipboard denied') } })
  await page.getByRole('button', { name: '复制代码', exact: true }).click()
  await page.getByText('复制失败，请选中代码后手动复制。', { exact: true }).waitFor()
  const ids = await page.locator('.blog-prose h2, .blog-prose h3, .blog-prose h4').evaluateAll(nodes => nodes.map(n => n.id))
  assert.equal(new Set(ids).size, ids.length)
  await page.locator(`.blog-toc a[href="#${ids[2]}"]`).first().click()
  await page.waitForTimeout(700)
  assert.ok(await page.locator(`#${ids[2]}`).evaluate(n => n.getBoundingClientRect().top >= 70))
  const imageButton = page.getByRole('button', { name: '放大图片：本地测试图片', exact: true }).first()
  await imageButton.scrollIntoViewIfNeeded()
  const scrollBefore = await page.evaluate(() => scrollY)
  await imageButton.click()
  await page.locator('.el-image-viewer__wrapper').waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.el-image-viewer__wrapper').waitFor({ state: 'detached' })
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - scrollBefore) <= 2)
  await page.locator('.el-message').first().waitFor({ state: 'detached' })
  await page.locator('.el-message').last().waitFor({ state: 'detached' })
  await page.evaluate(() => scrollTo(0, 0))
  await page.screenshot({ path: 'test-results/blog-reading-desktop.png', fullPage: true })
  await page.evaluate(() => document.querySelector('.site-layout').classList.remove('is-daytime'))
  await page.waitForTimeout(150)
  await page.screenshot({ path: 'test-results/blog-reading-dark.png', fullPage: true })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.evaluate(() => document.querySelector('.site-layout').classList.add('is-daytime'))
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const flow = await page.locator('.blog-media-text__content').evaluate(n => {
    const image = n.querySelector('figure').getBoundingClientRect()
    const paragraph = n.querySelector('p').getBoundingClientRect()
    return paragraph.top >= image.bottom
  })
  assert.ok(flow, 'Mobile media-text stacks text below image')
  await page.getByRole('button', { name: '打开文章目录', exact: true }).click()
  await page.getByRole('dialog', { name: '文章目录', exact: true }).waitFor()
  await page.locator('.blog-toc-links a').last().click()
  await page.waitForTimeout(700)
  assert.ok(await page.locator(`#${ids[2]}`).evaluate(n => n.getBoundingClientRect().top >= 70))
  await page.evaluate(() => scrollTo(0, 0))
  await page.screenshot({ path: 'test-results/blog-reading-mobile.png', fullPage: true })
  assert.deepEqual(errors, [])
  console.log('PASS semantic rich-text, safe links, syntax highlight, actual clipboard feedback, overflow containers, unique TOC anchors, image zoom scroll preservation, mobile media layout and drawer; no page errors')
} finally { await browser.close() }
