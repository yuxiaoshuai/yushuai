import assert from 'node:assert/strict'
import { writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Local, disposable contexts only. Do not save credentials, HARs or traces.
const base = new URL(process.env.ONLINE_TEST_URL || 'http://localhost:5173')
assert.ok(['localhost', '127.0.0.1'].includes(base.hostname))
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/online-lobby-browser')
await mkdir(output, { recursive: true })
const browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
const contexts = []
const checks = []
const pageErrors = []
const sockets = new WeakMap()
const wireStates = new WeakMap()
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
function passed(name) { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }
async function context() {
  const ctx = await browser.newContext({ baseURL: base.href, viewport: { width: 1280, height: 900 } })
  contexts.push(ctx)
  await ctx.route('**/*', route => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
  })
  return ctx
}
async function page(ctx, route = '/demo') {
  const p = await ctx.newPage()
  sockets.set(p, 0)
  wireStates.set(p, { room: null, incoming: new Map(), playerId: null })
  p.on('pageerror', error => pageErrors.push(error.message))
  p.on('websocket', socket => {
    const url = new URL(socket.url())
    if (url.pathname === '/ws/online') {
      assert.equal(url.search, ''); sockets.set(p, sockets.get(p) + 1)
      socket.on('framereceived', frame => {
        const message = JSON.parse(String(frame.payload))
        const value = wireStates.get(p)
        if (message.type === 'connection.welcome') value.playerId = message.payload.player.playerId
        if (message.type === 'room.snapshot') value.room = { ...message.payload, roomId: message.roomId }
        if (message.type === 'room.absent' || (message.type === 'room.left' && value.room?.roomId === message.roomId)) value.room = null
        if (message.type === 'invite.updated' && message.payload.invite.targetPlayerId === value.playerId) value.incoming.set(message.payload.invite.inviteId, message.payload.invite)
        if (message.type === 'invite.snapshot') value.incoming = new Map(message.payload.invites.filter(i => i.targetPlayerId === value.playerId).map(i => [i.inviteId, i]))
      })
    }
  })
  await p.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' })
  await count(p, 3)
  return p
}
async function count(p, expected) {
  await p.waitForFunction(n => document.querySelector('[data-testid="online-status"]')?.textContent.trim() === String(n), expected, { timeout: 20000 })
}
async function panel(p) {
  const toggle = p.getByTestId('online-toggle')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
}
async function self(p) {
  await panel(p)
  const row = p.locator('[data-testid="online-panel"] [data-self="true"]')
  const value = { id: await row.getAttribute('data-player-id'), name: await row.locator('.online-name').textContent() }
  await p.getByTestId('online-toggle').click()
  return value
}
async function state(p) {
  // Observe actual frames without importing a second Vite module instance.
  const value = wireStates.get(p)
  return { room: value.room, incoming: [...value.incoming.values()] }
}
async function until(check, label, timeout = 15000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return; await pause(100) }
  throw new Error(`Timed out: ${label}`)
}
async function members(p, number) {
  await until(async () => (await state(p)).room?.members.length === number, `${number} room members`)
}
async function invite(p, id) {
  const toggle = p.getByTestId('room-invite')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await p.locator(`[data-testid="invite-player"][data-player-id="${id}"]`).click()
}
async function visibleNotice(p) { await p.getByTestId('invite-notification').waitFor({ state: 'visible', timeout: 15000 }) }
async function noNotice(p) { await p.getByTestId('invite-notification').waitFor({ state: 'hidden', timeout: 15000 }) }

try {
  const a = await context(), b = await context(), c = await context()
  // Open together because each page waits for three distinct authenticated guests.
  const [pa, pb, pc] = await Promise.all([page(a, '/demo/tank-battle'), page(b), page(c)])
  const [sa, sb, sc] = await Promise.all([self(pa), self(pb), self(pc)])
  assert.equal(new Set([sa.id, sb.id, sc.id]).size, 3)
  const pb2 = await page(b)
  assert.equal((await self(pb2)).id, sb.id)
  await pa.getByTestId('mode-online').click()
  await pa.getByTestId('room-create').click()
  await members(pa, 1)
  assert.equal((await state(pa)).room.ownerPlayerId, sa.id)
  passed('anonymous host creates a real waiting room; same identity tabs are counted once')

  await pb2.bringToFront()
  await panel(pb2)
  await pause(300)
  await invite(pa, sb.id)
  await visibleNotice(pb2)
  assert.equal(await pb.getByTestId('invite-notification').count(), 0)
  assert.equal(new URL(pb2.url()).pathname, '/demo')
  assert.equal((await state(pb2)).room, null)
  assert.equal((await state(pb)).incoming.filter(i => i.state === 'pending').length, 1)
  assert.ok((await pb2.getByTestId('invite-notification').textContent()).includes(`${sa.name}用户邀请您玩坦克大战游戏。`))
  await pb2.locator('.el-notification__closeBtn').click()
  await noNotice(pb2)
  await panel(pb2)
  await pb2.getByTestId('pending-invite').click()
  await visibleNotice(pb2)
  await pb2.getByTestId('invite-decline').click()
  await noNotice(pb2)
  await until(async () => (await state(pb)).incoming.every(i => i.state !== 'pending'), 'decline synchronized to other tab')
  assert.equal((await state(pb2)).room, null)
  passed('one active tab notifies; closing only hides; pending panel reopens and decline synchronizes')

  await pause(2100)
  await invite(pa, sb.id)
  await visibleNotice(pb2)
  await pb2.getByTestId('invite-accept').click()
  await pb2.waitForURL(url => url.pathname === '/demo/tank-battle')
  await noNotice(pb2)
  await members(pb2, 2)
  await members(pa, 2)
  assert.equal((await state(pa)).room.roomId, (await state(pb2)).room.roomId)
  assert.equal(new URL(pb.url()).pathname, '/demo')
  assert.equal(sockets.get(pb2), 1)
  assert.equal(sockets.get(pa), 1)
  passed('accept confirms membership before navigation; route and RoomLobby leases reuse one WebSocket')

  await pb2.reload({ waitUntil: 'domcontentloaded' })
  await count(pb2, 3)
  await members(pb2, 2)
  await until(() => pb2.getByTestId('room-ready').isEnabled(), 'control recovered after refresh')
  await pb.close()
  await count(pa, 3)
  assert.equal((await state(pa)).room.members.find(m => m.playerId === sb.id).connected, true)
  await b.setOffline(true)
  await count(pa, 2)
  await until(async () => (await state(pa)).room.members.some(m => m.playerId === sb.id && !m.connected), 'room retains disconnected seat')
  await b.setOffline(false)
  await count(pb2, 3)
  await members(pb2, 2)
  await until(() => pb2.getByTestId('room-ready').isEnabled(), 'control recovered after network loss')
  passed('refresh, partial tab closure and network recovery preserve the same room within grace period')

  await pa.getByTestId('room-leave').click()
  await until(async () => !(await state(pa)).room, 'owner leaves immediately')
  await until(async () => (await state(pb2)).room?.ownerPlayerId === sb.id, 'host transfer')
  await members(pb2, 1)
  await invite(pb2, sc.id)
  await visibleNotice(pc)
  await pb2.getByTestId('invite-cancel').click()
  await noNotice(pc)
  assert.equal((await state(pc)).room, null)
  passed('waiting owner departure transfers ownership; new host can invite and cancel')

  await pause(2100)
  await invite(pb2, sc.id)
  await visibleNotice(pc)
  await pause(5500)
  assert.equal(await pc.getByTestId('invite-notification').isVisible(), true)
  await pc.setViewportSize({ width: 390, height: 844 })
  const bounds = await pc.locator('.online-invite-notification').boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391)
  await pc.screenshot({ path: path.join(output, 'invite-mobile.png') })
  await pc.getByTestId('invite-notification').waitFor({ state: 'hidden', timeout: 31000 })
  await panel(pc)
  await until(async () => await pc.getByTestId('pending-invite').count() === 0, 'expired invitation leaves panel')
  await until(async () => (await state(pc)).incoming.every(i => i.state !== 'pending'), 'server expiry delivered')
  assert.equal((await state(pc)).room, null)
  passed('duration zero stays visible; real 30-second server expiry removes actions and pending entry')

  await invite(pb2, sc.id)
  await visibleNotice(pc)
  await pc.getByTestId('invite-accept').click()
  await pc.waitForURL(url => url.pathname === '/demo/tank-battle')
  await noNotice(pc)
  await members(pc, 2)
  await members(pb2, 2)
  await pc.screenshot({ path: path.join(output, 'room-mobile.png') })
  await pb2.screenshot({ path: path.join(output, 'room-desktop.png') })
  await pb2.getByTestId('room-ready').click()
  await pc.getByTestId('room-ready').click()
  await until(() => pb2.getByTestId('room-start').isEnabled(), 'all members ready')
  await pb2.getByTestId('room-start').click()
  await until(async () => (await state(pb2)).room?.state === 'loading', 'authoritative loading')
  await until(async () => (await state(pc)).room?.state === 'loading', 'loading synchronized')
  assert.ok((await pb2.getByTestId('room-lobby').textContent()).includes('对局暂未开放'))
  assert.equal(await pb2.locator('canvas').count(), 0)
  await pc.getByTestId('room-leave').click()
  await until(async () => !(await state(pc)).room && !(await state(pb2)).room, 'loading cancelled on explicit leave')
  passed('ready/start enters real loading only; no fake tank game; leaving loading closes the pending match')
  assert.deepEqual(pageErrors, [])
  passed('no uncaught page errors; mobile notification fits viewport')
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: true, checks }, null, 2))
} catch (error) {
  for (const [index, ctx] of contexts.entries()) {
    for (const [tab, p] of ctx.pages().entries()) {
      const lobby = p.getByTestId('room-lobby')
      console.log(`FAIL context ${index} tab ${tab}: ${await lobby.count() ? await lobby.textContent() : 'no room UI'}`)
      await p.screenshot({ path: path.join(output, `failure-${index}-${tab}.png`) }).catch(() => {})
    }
  }
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: false, checks, error: error.message }, null, 2))
  throw error
} finally {
  await Promise.all(contexts.map(ctx => ctx.close()))
  await browser.close()
}
