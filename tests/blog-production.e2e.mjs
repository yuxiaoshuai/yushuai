import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'

// Run against `vite preview --host 127.0.0.1 --port 5175` after production build.
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext()
try {
  const page = await context.newPage()
  const loaded = []
  page.on('request', request => loaded.push(request.url()))
  for (const path of ['/blog/write', '/blog/manage', '/blog/edit/unauthorized']) {
    await page.goto(`http://127.0.0.1:5175${path}`)
    await page.waitForURL('**/blog/unlock?**')
    await page.getByRole('heading', { name: '验证管理密码', exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: '写文章', exact: true }).count(), 0)
    assert.equal(await page.getByRole('textbox', { name: '文章正文', exact: true }).count(), 0)
  }
  assert.equal(loaded.some(url => /BlogWrite-[^/]+\.js/.test(url)), false)
  for (const path of ['/demo', '/about', '/utils']) {
    await page.goto(`http://127.0.0.1:5175${path}`)
    await page.locator('.site-header').waitFor()
    assert.equal(await page.locator('.site-nav-link').filter({ hasText: '博客' }).count(), 1)
  }
  console.log('Production author routes require password verification; editor bundle not loaded; existing page navigation passed.')
} finally { await context.close(); await browser.close() }
