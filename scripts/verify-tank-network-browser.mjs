import assert from 'node:assert/strict'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Disposable loopback profiles only. Observed game frames guide real keyboard
// driving; this script never writes a world, submits hit claims, or saves auth.
const base = new URL(process.env.ONLINE_TEST_URL || 'http://127.0.0.1:5173')
assert(['localhost', '127.0.0.1'].includes(base.hostname) && ['http:', 'https:'].includes(base.protocol)
  && !base.username && !base.password && !base.search && !base.hash, 'Plain loopback origin required')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const output = path.resolve(process.env.ONLINE_TEST_OUTPUT || 'work/tank-network-browser')
const scenario = process.env.ONLINE_TEST_SCENARIOS || 'all'
assert(['core', 'all', 'restart', 'edge', 'edge-exit'].includes(scenario), 'Unknown scenario selection')
await mkdir(output, { recursive: true })
const checks = [], contexts = [], peers = [], pageErrors = []
let stage = 'launch', browser = null
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const keys = { up: 'ArrowUp', right: 'ArrowRight', down: 'ArrowDown', left: 'ArrowLeft' }
function pass(name) { checks.push({ name, passed: true }); console.log(`PASS ${name}`) }
async function until(check, label, timeout = 20000) {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return; await pause(50) }
  throw new Error(`Timed out: ${label}`)
}
async function newContext(latencyMs = 0) {
  const context = await browser.newContext({ baseURL: base.href, viewport: { width: 1280, height: 960 } })
  contexts.push(context)
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return ['localhost', '127.0.0.1'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
  })
  if (latencyMs) {
    assert.equal(typeof context.routeWebSocket, 'function', 'Playwright WebSocket routing is required for real frame delay')
    await context.routeWebSocket('**/ws/online', client => {
      const server = client.connectToServer(), timers = new Set()
      let closed = false
      const delayed = (target, message) => {
        if (closed) return
        assert(timers.size < 128, 'Latency proxy queue remains bounded')
        const timer = setTimeout(() => { timers.delete(timer); if (!closed) { try { target.send(message) } catch { /* Closed context. */ } } }, latencyMs)
        timers.add(timer)
      }
      const close = target => { closed = true; for (const timer of timers) clearTimeout(timer); timers.clear(); try { target.close() } catch { /* Already closed. */ } }
      client.onMessage(message => delayed(server, message))
      server.onMessage(message => delayed(client, message))
      client.onClose(() => close(server)); server.onClose(() => close(client))
    })
  }
  return context
}
async function open(context, route = '/demo/tank-battle') {
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.addInitScript(() => {
    const original = WebSocket.prototype.send
    const recent = []
    let maximum = 0
    WebSocket.prototype.send = function (data) {
      const value = original.call(this, data)
      // Observe only input timing, never retain auth, identities, or payloads.
      try {
        if (JSON.parse(String(data)).type === 'game.input') {
          const time = performance.now()
          while (recent.length && time - recent[0] >= 1000) recent.shift()
          recent.push(time); maximum = Math.max(maximum, recent.length)
          if (recent.length > 64) recent.shift()
        }
      } catch { /* Non-JSON frames are not observed. */ }
      return value
    }
    window.__tankNetworkTiming = () => maximum
  })
  const peer = { context, page, identity: null, room: null, latest: null, finished: null,
    online: false, sockets: 0, recoveryCount: 0, loadingCount: 0, inputs: 0, maxInputsPerSecond: 0,
    sessionHttpStatuses: [], hpHistory: new Map(), protocolErrors: [] }
  peers.push(peer)
  page.on('pageerror', error => pageErrors.push(error.message))
  page.on('response', response => {
    if (new URL(response.url()).pathname !== '/api/online/session') return
    peer.sessionHttpStatuses.push(response.status())
    if (peer.sessionHttpStatuses.length > 32) peer.sessionHttpStatuses.shift()
  })
  page.on('websocket', socket => {
    const url = new URL(socket.url())
    if (url.pathname !== '/ws/online') return
    assert.equal(url.search, '', 'No ticket/JWT in WebSocket query')
    peer.sockets++
    socket.on('framesent', frame => {
      try { if (JSON.parse(String(frame.payload)).type === 'game.input') peer.inputs++ } catch { /* No raw frame logging. */ }
    })
    socket.on('framereceived', frame => {
      let message
      try { message = JSON.parse(String(frame.payload)) } catch { return }
      if (message.type === 'connection.welcome') peer.identity = message.payload.player.playerId
      if (message.type === 'online.snapshot') peer.online = true
      if (message.type === 'room.snapshot') peer.room = { ...message.payload, roomId: message.roomId }
      if (message.type === 'control.changed' && peer.room?.roomId === message.roomId) peer.room.selfControl = message.payload.selfControl
      if (message.type === 'room.absent' || (message.type === 'room.left' && message.roomId === peer.room?.roomId)) peer.room = null
      if (message.type === 'game.loading') { peer.loadingCount++; peer.matchId = message.matchId }
      if (message.type === 'game.snapshot' || message.type === 'game.recovered') {
        const state = message.type === 'game.recovered' ? message.payload.snapshot : message.payload
        peer.latest = { ...state, tick: message.serverTick, matchId: message.matchId }
        if (message.type === 'game.recovered') { peer.recoveryCount++; if (message.payload.result) peer.finished = { matchId: message.matchId, tick: message.serverTick, result: message.payload.result } }
        for (const tank of state.tanks) {
          const key = `${message.matchId}:${tank.playerId}`
          if (!peer.hpHistory.has(key)) peer.hpHistory.set(key, new Set())
          peer.hpHistory.get(key).add(tank.hp)
        }
      }
      if (message.type === 'game.finished') peer.finished = { matchId: message.matchId, tick: message.serverTick, result: message.payload }
      if (message.type === 'error') peer.protocolErrors.push(message.payload.code)
    })
    socket.on('close', () => { peer.online = false })
  })
  await page.goto(new URL(route, base).href, { waitUntil: 'domcontentloaded' })
  await until(() => peer.online && peer.identity, 'anonymous online subscription')
  return peer
}
const ownTank = peer => peer.latest?.tanks.find(tank => tank.playerId === peer.identity)
async function captureTiming(peer) {
  if (!peer.page.isClosed()) peer.maxInputsPerSecond = Math.max(peer.maxInputsPerSecond,
    await peer.page.evaluate(() => window.__tankNetworkTiming?.() || 0))
  assert(peer.maxInputsPerSecond <= 20, 'Actual browser input sends must respect each rolling one-second 20-message limit')
}
async function onlineMode(peer) {
  if (await peer.page.getByTestId('mode-online').count()) await peer.page.getByTestId('mode-online').click()
  await peer.page.getByTestId('room-lobby').waitFor({ state: 'visible' })
}
async function create(peer, capacity) {
  await onlineMode(peer)
  await peer.page.getByRole('combobox', { name: '房间人数' }).selectOption(String(capacity))
  await peer.page.getByTestId('room-create').click()
  await until(() => peer.room?.state === 'waiting' && peer.room.members.length === 1, 'real waiting room')
}
async function invite(host, guest) {
  await until(() => guest.online, 'invite recipient online')
  const toggle = host.page.getByTestId('room-invite')
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
  await host.page.locator(`[data-testid="invite-player"][data-player-id="${guest.identity}"]`).click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'visible' })
  assert(!guest.room, 'Invitation alone must not create membership')
  await guest.page.getByTestId('invite-accept').click()
  await guest.page.waitForURL(url => url.pathname === '/demo/tank-battle' && url.searchParams.get('mode') === 'online')
  await until(() => guest.room?.roomId === host.room?.roomId && guest.room?.members.some(member => member.playerId === guest.identity), 'confirmed invited membership')
  await guest.page.getByTestId('room-ready').waitFor({ state: 'visible' })
}
async function start(players) {
  const previous = players[0].latest?.matchId
  for (const peer of players) { peer.finished = null; await peer.page.getByTestId('room-ready').click() }
  await until(() => players[0].page.getByTestId('room-start').isEnabled(), 'all members ready')
  await players[0].page.getByTestId('room-start').click()
  await until(() => players.every(peer => peer.room?.state === 'playing' && peer.latest?.matchId === peer.room.matchId
    && peer.latest.matchId !== previous && peer.latest.tanks.length === players.length), 'shared server-authorized playing', 20000)
  for (const peer of players) {
    await peer.page.getByTestId('tank-canvas').waitFor({ state: 'visible' })
    assert.equal(await peer.page.getByTestId('tank-pause').count(), 0, 'Network play cannot pause the room')
  }
  assert.equal(new Set(players.map(peer => peer.latest.matchId)).size, 1)
  return players[0].latest.matchId
}
async function moveUntil(peer, direction, condition, label, timeout = 15000) {
  await peer.page.getByTestId('tank-play-area').focus()
  await peer.page.keyboard.down(keys[direction])
  try { await until(() => condition(ownTank(peer)), label, timeout) }
  finally { await peer.page.keyboard.up(keys[direction]) }
  await pause(150)
}
async function positionAtTop(peer) {
  const seat = ownTank(peer).seat
  if (seat === 1) await moveUntil(peer, 'right', tank => tank?.x === 899000, 'seat 1 outer corridor')
  if (seat === 3) await moveUntil(peer, 'left', tank => tank?.x === 33000, 'seat 3 outer corridor')
  await moveUntil(peer, 'up', tank => tank?.y === 33000, `seat ${seat} top firing line`)
}
async function shootUntil(host, direction, targetIds) {
  await host.page.getByTestId('tank-play-area').focus()
  await host.page.keyboard.down(keys[direction]); await pause(120); await host.page.keyboard.up(keys[direction])
  await host.page.keyboard.down('Space')
  try { await until(() => targetIds.every(id => host.latest?.tanks.find(tank => tank.playerId === id)?.hp === 0), 'three real one-HP hits per opponent', 18000) }
  finally { await host.page.keyboard.up('Space') }
}
async function battle(players) {
  const host = players[0], matchId = host.latest.matchId
  // The published arena's exterior corridors are unobstructed. Read-only frames
  // tell the keyboard driver when normal collision has reached the boundary.
  for (const peer of players) await positionAtTop(peer)
  const right = players.slice(1).filter(peer => ownTank(peer).seat !== 3)
  if (right.length) await shootUntil(host, 'right', right.map(peer => peer.identity))
  const left = players.slice(1).filter(peer => ownTank(peer).seat === 3)
  if (left.length) await shootUntil(host, 'left', left.map(peer => peer.identity))
  await until(() => players.every(peer => peer.finished?.matchId === matchId), 'matching terminal result on every client')
  for (const peer of players) {
    assert.deepEqual(peer.finished, host.finished)
    await peer.page.getByTestId('tank-result').waitFor({ state: 'visible' })
    assert.doesNotMatch(await peer.page.locator('.tank-hud').textContent(), /已淘汰，等待本局结束/, 'Terminal UI must not still ask the player to wait')
  }
  assert.equal(host.finished.result.reason, 'last_alive')
  assert.equal(host.finished.result.winnerPlayerId, host.identity)
  for (const peer of players.slice(1)) assert.deepEqual([...host.hpHistory.get(`${matchId}:${peer.identity}`)].sort(), [0, 1, 2, 3])
  assert.equal(await host.page.getByTestId('tank-result').textContent(), '你赢了')
  for (const peer of players.slice(1)) assert.equal(await peer.page.getByTestId('tank-result').textContent(), '本局结束')
}
async function exitGame(peer) {
  await peer.page.getByTestId('tank-exit').click()
  await peer.page.getByTestId('mode-online').waitFor({ state: 'visible' })
  await until(() => !peer.room, 'normal exit removes only this room association')
  assert(peer.online, 'Global online remains connected after game exit')
}
async function restartHandshake(host, guest, previousMatch) {
  await host.page.getByTestId('tank-restart').click()
  await until(() => host.room?.state === 'waiting' && host.room.matchId === null, 'rematch creates waiting room')
  await host.page.getByTestId('room-ready').waitFor({ state: 'visible' })
  await exitGame(guest)
  await invite(host, guest)
  const nextMatch = await start([host, guest])
  assert.notEqual(nextMatch, previousMatch)
  pass('再玩一次 returns to real waiting/invite/ready and receives a new matchId')
}
async function recoveryAndTakeover(host, guest) {
  const matchId = host.latest.matchId, identity = guest.identity, epoch = guest.room.selfControl.controlEpoch
  const recoveryBefore = guest.recoveryCount
  await captureTiming(guest)
  await guest.page.reload({ waitUntil: 'domcontentloaded' })
  await until(() => guest.recoveryCount > recoveryBefore && guest.latest?.matchId === matchId && guest.room?.selfControl.canControl, 'refresh full-state recovery')
  assert.equal(guest.identity, identity)
  assert(guest.room.selfControl.controlEpoch > epoch)
  await guest.page.getByTestId('tank-canvas').waitFor({ state: 'visible' })
  const other = await open(guest.context, '/demo/tank-battle?mode=online')
  await until(() => other.recoveryCount > 0 && other.latest?.matchId === matchId, 'second-tab read-only full state')
  assert.equal(other.identity, identity)
  assert.equal(other.room.selfControl.canControl, false)
  await other.page.getByTestId('tank-claim').click()
  await until(() => other.room?.selfControl.canControl && guest.room?.selfControl.canControl === false, 'server transfers control and revokes old tab')
  const oldInputs = guest.inputs
  await guest.page.getByTestId('tank-play-area').focus()
  await guest.page.keyboard.down('ArrowRight'); await pause(350); await guest.page.keyboard.up('ArrowRight')
  assert.equal(guest.inputs, oldInputs, 'Read-only tab sends no game input')
  const oldX = ownTank(other).x
  await other.page.getByTestId('tank-play-area').focus()
  await other.page.keyboard.down('ArrowRight')
  await until(() => ownTank(other)?.x > oldX, 'new controller moves through normal input')
  await other.page.keyboard.up('ArrowRight')
  await captureTiming(guest)
  await guest.page.close()
  await pause(250)
  assert(other.room.members.find(member => member.playerId === identity).connected)
  pass('refresh restores identity/match with a new epoch; explicit multi-tab takeover revokes old input; partial close preserves seat')

  const before = other.latest.tick, hostIdentity = host.identity, beforeRecovery = host.recoveryCount
  await host.context.setOffline(true)
  try {
    await until(async () => (await host.page.getByTestId('tank-network-status').textContent())?.includes('重连'), 'offline read-only reconnect message', 12000)
    await until(() => other.latest.tick >= before + 15, 'host disconnect does not stop the server simulation')
    await pause(500)
    assert.equal(await host.page.getByTestId('tank-canvas').count(), 1)
  } finally { await host.context.setOffline(false) }
  await until(() => host.online && host.recoveryCount > beforeRecovery && host.room?.selfControl.canControl && host.latest?.matchId === matchId, 'original host recovers current match', 25000)
  assert.equal(host.identity, hostIdentity)
  pass('host network loss preserves a read-only board while the other player keeps receiving advancing ticks; original identity recovers')
  return other
}
async function restartServerScenario(host, guest) {
  stage = 'isolated server restart and vanished-room recovery'
  const signalDir = process.env.ONLINE_TEST_RESTART_SIGNAL_DIR
  assert(signalDir, 'Restart scenario needs ONLINE_TEST_RESTART_SIGNAL_DIR and an external isolated harness owner')
  const signal = path.resolve(signalDir)
  await mkdir(signal, { recursive: true })
  await writeFile(path.join(signal, 'browser-ready.json'), JSON.stringify({ stage: 'playing', ready: true }))
  console.log('READY isolated server restart; waiting for harness-restarted.json')
  await until(async () => {
    try { return JSON.parse(await readFile(path.join(signal, 'harness-restarted.json'), 'utf8')).complete === true } catch { return false }
  }, 'external isolated harness restart', 90000)
  await until(() => host.online && guest.online && !host.room && !guest.room, 'restart discards vanished rooms', 45000)
  for (const peer of [host, guest]) {
    await peer.page.getByTestId('room-create').waitFor({ state: 'visible' })
    assert(await peer.page.getByTestId('room-create').isEnabled())
    assert.equal(await peer.page.getByTestId('tank-canvas').count(), 0)
  }
  pass('isolated server restart clears missing room/match and returns both pages to an operable lobby without auto-creating a match')
}

/** Real loopback server frames only: bounded delay/duplication, never invented authority. */
async function edgeContext({ ackDelays = {}, duplicateLoading = false } = {}) {
  const context = await newContext()
  const stats = { delayedAcks: {}, duplicatedLoading: 0, uniqueLoadedRequests: 0 }
  const loadedIds = new Set()
  assert.equal(typeof context.routeWebSocket, 'function', 'WebSocket routing is required for edge fault injection')
  await context.routeWebSocket('**/ws/online', client => {
    const server = client.connectToServer(), timers = new Set()
    let closed = false, duplicated = false
    const forward = (target, message) => { if (!closed) { try { target.send(message) } catch { /* Context is closing. */ } } }
    const close = target => {
      if (closed) return
      closed = true; for (const timer of timers) clearTimeout(timer); timers.clear()
      try { target.close() } catch { /* Context is already closed. */ }
    }
    client.onMessage(message => {
      try {
        const frame = JSON.parse(String(message))
        if (frame.type === 'game.loaded' && !loadedIds.has(frame.requestId)) {
          assert(loadedIds.size < 32, 'No unbounded loading command registry')
          loadedIds.add(frame.requestId); stats.uniqueLoadedRequests++
        }
      } catch (error) { if (error instanceof assert.AssertionError) throw error }
      forward(server, message)
    })
    server.onMessage(message => {
      let frame
      try { frame = JSON.parse(String(message)) } catch { /* Forward non-JSON untouched. */ }
      const type = frame?.type === 'ack' ? frame.payload.acceptedType : null
      const delay = ackDelays[type] || 0
      if (delay) {
        assert(timers.size < 64, 'ACK delay queue must remain bounded')
        stats.delayedAcks[type] = (stats.delayedAcks[type] || 0) + 1
        const timer = setTimeout(() => { timers.delete(timer); forward(client, message) }, delay)
        timers.add(timer)
      } else forward(client, message)
      if (duplicateLoading && frame?.type === 'game.loading' && !duplicated) {
        duplicated = true; stats.duplicatedLoading++; forward(client, message)
      }
    })
    client.onClose(() => close(server)); server.onClose(() => close(client))
  })
  return { context, stats }
}

async function readyAndBeginLoading(host, guest) {
  for (const peer of [host, guest]) await peer.page.getByTestId('room-ready').click()
  await until(() => host.page.getByTestId('room-start').isEnabled(), 'edge members ready')
  const beganAt = Date.now()
  await host.page.getByTestId('room-start').click()
  await until(() => host.room?.state === 'loading' && guest.room?.state === 'loading', 'real loading barrier')
  return beganAt
}

async function failedResourceAndPendingTakeover() {
  stage = 'edge module failure and pending takeover at the real loading deadline'
  console.log('EDGE resource failure / loading timeout / pending control ACK')
  const hostProxy = await edgeContext({ ackDelays: { 'control.claim': 8000 } })
  const host = await open(hostProxy.context), guestContext = await newContext()
  let blockedModules = 0
  await guestContext.route('**/networkGameSession.js*', route => {
    blockedModules++; return route.abort('failed')
  })
  const guest = await open(guestContext, '/demo')
  await create(host, 2); await invite(host, guest)
  const secondTab = await open(hostProxy.context, '/demo/tank-battle?mode=online')
  await until(() => secondTab.room?.roomId === host.room?.roomId && secondTab.room?.selfControl.canControl === false,
    'same-identity waiting tab is read-only')
  const beganAt = await readyAndBeginLoading(host, guest)
  await until(() => blockedModules > 0, 'network adapter chunk actually aborted')
  await until(async () => /游戏资源未能就绪/.test(await guest.page.locator('.tank-error').textContent()), 'resource failure offers a usable lobby')
  assert.equal(await guest.page.getByTestId('tank-canvas').count(), 0)
  assert.equal(guest.latest, null, 'Failed resources cannot authorize playing')
  await secondTab.page.getByTestId('tank-claim').waitFor({ state: 'visible' })
  await until(() => Date.now() - beganAt >= 10000, 'close arrives while takeover ACK is deliberately pending')
  assert(Date.now() - beganAt < 14000, 'Takeover must precede the real 15s loading deadline')
  await secondTab.page.getByTestId('tank-claim').click()
  await until(() => hostProxy.stats.delayedAcks['control.claim'] > 0, 'real control ACK queued by the test proxy')
  await until(() => !host.room && !guest.room && !secondTab.room, 'server loading timeout releases every seat', 12000)
  assert.equal(await secondTab.page.getByTestId('tank-exit').isDisabled(), true, 'Control operation is still pending at room closure')
  await until(async () => await secondTab.page.getByTestId('tank-canvas').count() === 0
    && await secondTab.page.getByTestId('room-create').isEnabled(), 'pending takeover cannot swallow room closure', 13000)
  for (const peer of [host, guest]) {
    await peer.page.getByTestId('room-create').waitFor({ state: 'visible' })
    assert(await peer.page.getByTestId('room-create').isEnabled())
  }
  assert(host.online && guest.online && secondTab.online, 'Resource failure and room timeout preserve global online')
  assert.equal(host.sockets, 1); assert.equal(guest.sockets, 1); assert.equal(secondTab.sockets, 1)
  pass('aborted network module returns a usable lobby; real 15s loading timeout releases seats; pending takeover ACK cannot hide room closure')
  await secondTab.page.screenshot({ path: path.join(output, 'edge-loading-timeout.png') })
  for (const peer of [host, guest, secondTab]) await captureTiming(peer)
  await hostProxy.context.close(); await guestContext.close()
}

async function pendingResourceAfterRoomClosure() {
  stage = 'edge unresolved module import and late completion after room closure'
  console.log('EDGE pending module import / real loading timeout / ignored late module')
  const hostContext = await newContext(), guestProxy = await edgeContext()
  const pendingRoutes = new Map()
  let releasedModules = 0, successfulResponses = 0
  // Delay a real request, then continue it normally. This differs from the abort
  // scenario: the import promise remains pending while the server closes the room.
  await guestProxy.context.route('**/networkGameSession.js*', route => new Promise(resolve => {
    assert(pendingRoutes.size < 4, 'Delayed module requests must remain bounded')
    const release = async () => {
      if (!pendingRoutes.delete(timer)) return
      clearTimeout(timer)
      try { await route.continue(); releasedModules++ } catch { /* Closing test context. */ }
      finally { resolve() }
    }
    const timer = setTimeout(release, 20000)
    pendingRoutes.set(timer, release)
  }))
  try {
    const host = await open(hostContext), guest = await open(guestProxy.context, '/demo')
    guest.page.on('response', response => {
      if (new URL(response.url()).pathname.endsWith('/networkGameSession.js') && response.status() === 200) successfulResponses++
    })
    await guest.page.evaluate(() => {
      const original = window.requestAnimationFrame
      let networkFrames = 0
      window.requestAnimationFrame = function (callback) {
        if (new Error().stack?.includes('networkGameSession.js')) networkFrames++
        return original.call(window, callback)
      }
      window.__edgeNetworkFrameRequests = () => networkFrames
    })
    await create(host, 2); await invite(host, guest); await readyAndBeginLoading(host, guest)
    await until(() => pendingRoutes.size > 0 && guest.loadingCount > 0, 'actual dynamic import remains unresolved')
    assert.equal(await guest.page.getByTestId('tank-canvas').count(), 1, 'Resource placeholder was entered before the module finished')
    await until(() => !host.room && !guest.room, 'real loading deadline closes room with an unresolved import', 19000)
    await until(async () => await guest.page.getByTestId('tank-canvas').count() === 0
      && await guest.page.getByTestId('room-create').isEnabled(), 'pending import cannot retain a permanent loading screen', 3000)
    assert.equal(releasedModules, 0, 'The UI recovers before the delayed module is released')
    await until(() => releasedModules > 0 && successfulResponses > 0, 'late module response really arrives successfully', 10000)
    await pause(600)
    assert.equal(await guest.page.getByTestId('tank-canvas').count(), 0)
    assert(await guest.page.getByTestId('room-create').isEnabled())
    assert.equal(guest.room, null); assert.equal(guest.latest, null)
    assert.equal(guestProxy.stats.uniqueLoadedRequests, 0, 'Late import cannot acknowledge a closed match')
    assert.equal(guest.inputs, 0)
    assert.equal(await guest.page.evaluate(() => window.__edgeNetworkFrameRequests()), 0, 'Late import cannot start a detached game RAF loop')
    assert(host.online && guest.online, 'The shared online connection survives resource waiting and room closure')
    pass('unresolved module import leaves loading within a bounded wait; a real late 200 response cannot start RAF/input, recover a seat or create a match')
    await guest.page.screenshot({ path: path.join(output, 'edge-late-module.png') })
    await captureTiming(host); await captureTiming(guest)
  } finally {
    // Even an earlier assertion failure releases every held request and timer.
    await Promise.all([...pendingRoutes.values()].map(release => release()))
    await hostContext.close(); await guestProxy.context.close()
  }
}

async function normalExitDuringPendingResource() {
  stage = 'edge confirmed normal leave while module import remains pending'
  console.log('EDGE pending module / normal room.left before delayed ACK / mode selection')
  const hostContext = await newContext(), guestProxy = await edgeContext({ ackDelays: { 'room.leave': 3000 } })
  let heldRoute = null, routeTimer = null, resolveRoute = null
  async function releaseRoute() {
    if (!heldRoute) return
    const route = heldRoute, resolve = resolveRoute
    heldRoute = resolveRoute = null
    clearTimeout(routeTimer); routeTimer = null
    try { await route.continue() } catch { /* Closing test context. */ }
    finally { resolve() }
  }
  await guestProxy.context.route('**/networkGameSession.js*', route => new Promise(resolve => {
    assert.equal(heldRoute, null, 'Only one module request may be held')
    heldRoute = route; resolveRoute = resolve
    routeTimer = setTimeout(releaseRoute, 20000)
  }))
  try {
    const host = await open(hostContext), guest = await open(guestProxy.context, '/demo')
    await guest.page.evaluate(() => {
      const original = window.requestAnimationFrame
      let networkFrames = 0
      window.requestAnimationFrame = function (callback) {
        if (new Error().stack?.includes('networkGameSession.js')) networkFrames++
        return original.call(window, callback)
      }
      window.__edgeNetworkFrameRequests = () => networkFrames
    })
    await create(host, 2); await invite(host, guest); await readyAndBeginLoading(host, guest)
    await until(() => heldRoute && guest.loadingCount > 0, 'dynamic import is still pending when the user exits')
    await guest.page.getByTestId('tank-exit').click()
    await until(() => !guest.room && guestProxy.stats.delayedAcks['room.leave'] > 0, 'authoritative room.left precedes the delayed ACK')
    assert.equal(await guest.page.getByTestId('mode-online').count(), 0, 'room.left alone cannot confirm navigation before ACK')
    await guest.page.getByTestId('mode-online').waitFor({ state: 'visible', timeout: 10000 })
    assert(await guest.page.getByTestId('mode-local').isVisible(), 'Confirmed normal exit returns to both mode choices, not a stuck lobby')
    await guest.page.waitForURL(url => !url.searchParams.has('mode'))
    assert.equal(guest.room, null); assert(guest.online)
    assert(heldRoute, 'The module has not completed before normal exit succeeds')
    const lateResponse = guest.page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/networkGameSession.js')
      && response.status() === 200, { timeout: 10000 })
    await releaseRoute(); await lateResponse; await pause(600)
    assert(await guest.page.getByTestId('mode-online').isVisible())
    assert.equal(await guest.page.getByTestId('tank-canvas').count(), 0)
    assert.equal(guestProxy.stats.uniqueLoadedRequests, 0); assert.equal(guest.inputs, 0)
    assert.equal(await guest.page.evaluate(() => window.__edgeNetworkFrameRequests()), 0)
    await until(() => !host.room, 'loading leave closes the original room without a replacement')
    pass('normal exit during pending import still requires room.left plus ACK, returns to mode selection, and ignores the late successful module')
    await guest.page.screenshot({ path: path.join(output, 'edge-pending-module-normal-exit.png') })
    await captureTiming(host); await captureTiming(guest)
  } finally {
    await releaseRoute()
    if (routeTimer !== null) clearTimeout(routeTimer)
    await hostContext.close(); await guestProxy.context.close()
  }
}

async function delayedAcknowledgements() {
  stage = 'edge late loaded and leave ACKs'
  console.log('EDGE delayed loaded / leave ACKs with live authoritative frames')
  const hostProxy = await edgeContext({ ackDelays: { 'room.leave': 12000 } })
  const guestProxy = await edgeContext({ ackDelays: { 'game.loaded': 12000 }, duplicateLoading: true })
  const host = await open(hostProxy.context), guest = await open(guestProxy.context, '/demo')
  await create(host, 2); await invite(host, guest); await start([host, guest])
  await until(() => guestProxy.stats.delayedAcks['game.loaded'] > 0 && guestProxy.stats.duplicatedLoading > 0,
    'real loaded ACK delayed and loading frame duplicated')
  const firstTick = guest.latest.tick
  // The transport's ACK deadline is 11s. Playing snapshots remain live while
  // this deliberately late receipt proves it cannot roll the session back.
  await pause(12300)
  assert(guest.latest.tick > firstTick + 30, 'Server simulation continues during the delayed acknowledgement')
  assert.equal(await guest.page.getByTestId('tank-canvas').count(), 1)
  const note = guest.page.getByTestId('tank-network-status')
  assert.equal(await note.count(), 0, 'Expired loading receipt must not put confirmed play back into loading')
  assert.equal(guestProxy.stats.uniqueLoadedRequests, 1, 'Duplicate loading/retries retain one resource-confirmation command ID')
  await guest.page.getByTestId('tank-play-area').focus()
  const y = ownTank(guest).y
  await guest.page.keyboard.down('ArrowUp')
  try { await until(() => ownTank(guest)?.y < y, 'normal input remains usable after loaded ACK timeout') }
  finally { await guest.page.keyboard.up('ArrowUp') }
  pass('duplicate loading and ACK arriving beyond 11s cannot repeat startup or revoke a live playable match')

  await host.page.getByTestId('tank-exit').click()
  await until(() => !host.room && hostProxy.stats.delayedAcks['room.leave'] > 0, 'server removes seat while leave ACK is delayed')
  await until(async () => await host.page.getByTestId('tank-canvas').count() === 0
    && await host.page.getByTestId('room-create').isEnabled(), 'failed leave receipt still processes authoritative room loss', 16000)
  // Let the delayed ACK actually arrive after the page has returned to the lobby.
  await pause(1500)
  assert.equal(host.room, null); assert(host.online)
  assert.equal(new URL(host.page.url()).searchParams.get('mode'), 'online')
  assert.equal(await host.page.getByTestId('tank-canvas').count(), 0)
  assert(await host.page.getByTestId('room-create').isEnabled())
  assert(guest.finished?.result, 'Opponent receives a server decision for normal departure')
  pass('authoritative departure with missing/late leave ACK returns an operable lobby and cannot later navigate or recreate the match')
  await host.page.screenshot({ path: path.join(output, 'edge-late-leave-ack.png') })
  for (const peer of [host, guest]) await captureTiming(peer)
  await hostProxy.context.close(); await guestProxy.context.close()
}

async function invitationExpiry() {
  stage = 'edge real invitation expiry and panel reuse'
  console.log('EDGE real 30s invitation expiry / dismissed notification recovery')
  const hostContext = await newContext(), guestContext = await newContext()
  const host = await open(hostContext), guest = await open(guestContext, '/demo')
  await create(host, 2)
  await host.page.getByTestId('room-invite').click()
  const target = host.page.locator(`[data-testid="invite-player"][data-player-id="${guest.identity}"]`)
  await target.click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'visible' })
  const expiredInviteId = await guest.page.getByTestId('invite-notification').getAttribute('data-invite-id')
  assert.equal(guest.room, null)
  await guest.page.locator('.online-invite-notification .el-notification__closeBtn').click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'hidden' })
  await guest.page.getByTestId('online-toggle').click()
  await guest.page.getByTestId('pending-invite').click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'visible' })
  await pause(5500)
  assert(await guest.page.getByTestId('invite-notification').isVisible(), 'Duration zero remains under business ownership')
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'hidden', timeout: 32000 })
  if (await guest.page.getByTestId('online-toggle').getAttribute('aria-expanded') !== 'true') await guest.page.getByTestId('online-toggle').click()
  await until(async () => await guest.page.getByTestId('pending-invite').count() === 0, 'expired invitation is absent from the online panel')
  assert.equal(guest.room, null); assert.equal(new URL(guest.page.url()).pathname, '/demo')
  await until(() => target.isEnabled(), 'server expired invitation frees sender action')
  await target.click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'visible' })
  assert.notEqual(await guest.page.getByTestId('invite-notification').getAttribute('data-invite-id'), expiredInviteId,
    'Server must issue a fresh invitation instead of reviving the expired ID')
  await guest.page.getByTestId('invite-decline').click()
  await guest.page.getByTestId('invite-notification').waitFor({ state: 'hidden' })
  if (await guest.page.getByTestId('online-toggle').getAttribute('aria-expanded') !== 'true') await guest.page.getByTestId('online-toggle').click()
  await until(async () => await guest.page.getByTestId('pending-invite').count() === 0, 'new invitation decline updates the panel')
  assert.equal(guest.room, null); assert(guest.online && host.online)
  pass('dismissed pending invite can reopen from online; real 30s expiry removes stale actions; a fresh invite can still be declined without navigation')
  await guest.page.screenshot({ path: path.join(output, 'edge-expired-invite.png') })
  await host.page.getByTestId('room-leave').click()
  await until(() => !host.room, 'edge waiting room is released normally')
  await hostContext.close(); await guestContext.close()
}

async function edgeScenarios() {
  await failedResourceAndPendingTakeover()
  await pendingResourceAfterRoomClosure()
  await delayedAcknowledgements()
  await invitationExpiry()
}

try {
  browser = await chromium.launch({ headless: true, ...(existsSync(chrome) ? { executablePath: chrome } : {}) })
  if (scenario === 'edge-exit') await normalExitDuringPendingResource()
  else if (scenario === 'edge') await edgeScenarios()
  else {
  stage = 'two anonymous pages and untrusted URL'
  const host = await open(await newContext())
  let guest = await open(await newContext(), '/demo/tank-battle?mode=online&roomId=guessed&matchId=guessed')
  assert.notEqual(host.identity, guest.identity)
  assert.equal(guest.room, null)
  assert.equal(await guest.page.getByTestId('tank-canvas').count(), 0)
  pass('anonymous independent contexts connect; a manually edited URL grants no seat or battlefield state')
  stage = 'UI invitation, readiness and first battle'
  await create(host, 2); await invite(host, guest)
  const firstMatch = await start([host, guest])
  assert.equal(host.sockets, 1); assert.equal(guest.sockets, 1)
  if (scenario === 'restart') await restartServerScenario(host, guest)
  else {
    await battle([host, guest])
    await host.page.screenshot({ path: path.join(output, 'two-player-result.png') })
    await guest.page.screenshot({ path: path.join(output, 'two-player-guest-result.png') })
    pass('two independent browser UIs invite, accept, ready, load and fight with keyboard to identical authoritative three-hit settlement')
    stage = 'rematch, refresh, ownership and host recovery'
    await restartHandshake(host, guest, firstMatch)
    guest = await recoveryAndTakeover(host, guest)
    await battle([host, guest])
    pass('recovered second match remains playable to the same authoritative result')
    await exitGame(host); await exitGame(guest)
    if (scenario === 'all') {
      stage = 'four-player battle with bidirectional delayed frames'
      const third = await open(await newContext(), '/demo')
      const delayed = await open(await newContext(120), '/demo')
      await create(host, 4)
      for (const peer of [guest, third, delayed]) { await invite(host, peer); await pause(2100) }
      await start([host, guest, third, delayed])
      await battle([host, guest, third, delayed])
      await delayed.page.screenshot({ path: path.join(output, 'four-player-delayed-result.png') })
      pass('four browser players including one with 120ms delay in each WebSocket direction finish normal combat with identical results')
      for (const peer of [host, guest, third, delayed]) await exitGame(peer)
    }
  }
  }
  assert.deepEqual(pageErrors, [])
  for (const peer of peers) {
    await captureTiming(peer)
    // An input already in flight can reach the server after death but before
    // its snapshot reaches the browser. Accept that rejection only with an
    // authoritative eliminated tank, never as a blanket ignored error.
    if (peer.protocolErrors.includes('PLAYER_ELIMINATED')) {
      assert.equal(ownTank(peer)?.hp, 0, 'Elimination rejection must match the actual final authoritative state')
      assert.equal(ownTank(peer)?.alive, false)
    }
    assert(peer.protocolErrors.every(code => ['NOT_READY', 'STALE_INPUT', 'STALE_CONTROL', 'RATE_LIMITED', 'PLAYER_ELIMINATED', ...(scenario === 'restart' ? ['NOT_FOUND', 'STALE_MATCH'] : [])].includes(code)), 'No unrelated protocol errors')
  }
  pass(scenario === 'all' ? 'real keyboard input remains at most 20 sends in every rolling second, including the fixed-delay functional scenario'
    : 'actual game input sends remain at most 20 in every rolling second')
  pass(scenario === 'restart' ? 'no uncaught page errors after server restart recovery'
    : 'no uncaught page errors; normal game exit retains shared online connections')
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: true, scenario, checks,
    sessionHttpStatuses: peers.map(peer => peer.sessionHttpStatuses) }, null, 2))
} catch (error) {
  for (const [index, peer] of peers.entries()) if (!peer.page.isClosed()) {
    await peer.page.screenshot({ path: path.join(output, `failure-${index}.png`) }).catch(() => {})
  }
  const state = peers.map(peer => ({ pageClosed: peer.page.isClosed(), sockets: peer.sockets, online: peer.online,
    roomState: peer.room?.state ?? null, members: peer.room?.members.length ?? 0, hasControl: peer.room?.selfControl.canControl,
    tick: peer.latest?.tick ?? null, ownSeat: ownTank(peer)?.seat, ownX: ownTank(peer)?.x, ownY: ownTank(peer)?.y,
    ownHp: ownTank(peer)?.hp, recoveryCount: peer.recoveryCount, inputs: peer.inputs,
    sessionHttpStatuses: peer.sessionHttpStatuses, protocolErrors: peer.protocolErrors }))
  await writeFile(path.join(output, 'results.json'), JSON.stringify({ passed: false, scenario, stage, checks, error: error.message, state, pageErrors }, null, 2))
  console.log(`FAIL ${stage}: ${error.message}`)
  throw error
} finally {
  await Promise.all(contexts.map(context => context.close().catch(() => {})))
  await browser?.close()
}
