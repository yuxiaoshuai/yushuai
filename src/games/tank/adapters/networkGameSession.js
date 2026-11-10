import { TANK_RULES } from '../simulation/rules.js'
import { createTankInput } from '../input/tankInput.js'
import { createTankRenderer } from '../renderer/canvasRenderer.js'
import { createNetworkPresentation } from './networkPresentation.js'

const NEUTRAL = Object.freeze({ direction: 'none', fire: false })
const MIN_INPUT_MS = 50
const INPUT_REFRESH_MS = 100
const RECOVERY_TIMEOUT_MS = 35000
const STALE_FRAME_MS = 2000
const SYNC_TIMEOUT_MS = 12000
let hotSession = null
if (import.meta.hot) import.meta.hot.dispose(() => { hotSession?.dispose(); hotSession = null })

function userMessage(code) {
  if (code === 'IDENTITY_CHANGED') return '身份已变化，请返回大厅重新加入。'
  if (['NOT_FOUND', 'RESUME_EXPIRED', 'STALE_MATCH', 'ROOM_CLOSED'].includes(code)) return '本局已结束或恢复时间已过，请返回大厅重新加入。'
  if (code === 'RULES_MISMATCH') return '游戏资源版本不一致，请刷新页面后重新加入。'
  if (code === 'RECOVERY_TIMEOUT') return '暂时无法恢复对局，请返回大厅检查连接。'
  if (code === 'STALE_CONTROL') return '本标签只读，需要操作时请点击接管。'
  return '暂时无法同步对局，请重试同步或返回大厅。'
}

/**
 * One route's presentation/input adapter. Authority comes from the shared room
 * store and authenticated connection; this adapter never owns an online lease.
 * All elapsed times are monotonic milliseconds. No local simulation/prediction
 * may change HP, walls or results; even the local tank renders server snapshots.
 */
export function createNetworkGameSession({
  canvas, focusElement, controls = null, connection, lobby, roomStore = lobby?.roomStore,
  onHud = () => {}, onUnavailable = () => {},
  eventTarget = globalThis.window, visibilityTarget = globalThis.document,
  ResizeObserverClass = globalThis.ResizeObserver,
  requestFrame = callback => globalThis.requestAnimationFrame(callback),
  cancelFrame = id => globalThis.cancelAnimationFrame(id),
  now = () => globalThis.performance.now(), setTimer = setTimeout, clearTimer = clearTimeout,
  inputFactory = createTankInput, rendererFactory = createTankRenderer,
  presentationFactory = createNetworkPresentation,
}) {
  const initialRoom = roomStore?.getState().room
  const playerId = connection?.store.getState().self?.playerId
  if (!playerId || !initialRoom?.matchId || initialRoom.gameId !== 'tank-battle'
    || !['loading', 'playing', 'finished'].includes(initialRoom.state)
    || !initialRoom.members.some(member => member.playerId === playerId)) throw new TypeError('Confirmed game membership is required')
  const { roomId, matchId } = initialRoom
  const presentation = presentationFactory({ roomId, matchId, playerId })
  let room = initialRoom
  let disposed = false, started = false, unavailable = false
  let connected = connection.store.getState().connectionStatus === 'open'
  let synchronized = false, mapReady = false, recovering = null, loadedKey = null
  let needsFullState = initialRoom.state !== 'loading'
  let generation = 0, frameGeneration = 0, frameId = null
  let inputTimer = null, monitorTimer = null, syncTimer = null, recoveryTimer = null
  let lastInput = null, inputSeq = 0, epoch = initialRoom.selfControl.controlEpoch
  let latest = null, result = null, lastSnapshotAt = -Infinity, lastRecoveryAt = -Infinity
  let lastHudAt = -Infinity, lastHudSignature = null, errorMessage = null
  let renderer = null
  const sentAt = []
  const removers = []
  const hidden = () => Boolean(visibilityTarget?.hidden || visibilityTarget?.visibilityState === 'hidden')
  const currentRoom = () => roomStore.getState().room
  const sameRoom = candidate => candidate?.roomId === roomId && candidate.matchId === matchId
  const selfTank = () => latest?.tanks.find(tank => tank.playerId === playerId)
  const ownsControl = () => Boolean(room?.selfControl.canControl && room.selfControl.controlEpoch === epoch)
  const maySend = () => started && !disposed && !unavailable && connected && synchronized
    && sameRoom(room) && room.state === 'playing' && ownsControl() && selfTank()?.alive === true && !result
  const input = inputFactory({ focusElement, controls, eventTarget, visibilityTarget,
    isEnabled: () => maySend() && !hidden(), onChange: () => queueInput(), onPause: () => neutralize(true) })

  function cancel(name) { if (name !== null) clearTimer(name) }
  function stopInput() { cancel(inputTimer); inputTimer = null }
  function clearInput() {
    // Disable the timer before clear(): input onChange can run synchronously.
    stopInput(); input.clear(); stopInput(); lastInput = null
  }
  function stopFrame() {
    frameGeneration += 1
    if (frameId !== null) cancelFrame(frameId)
    frameId = null
  }
  function draw() {
    if (disposed || !renderer) return
    const world = presentation.sample(now())
    if (world) renderer.draw(world)
  }
  function scheduleFrame() {
    if (!started || disposed || unavailable || hidden() || frameId !== null) return
    const current = frameGeneration
    frameId = requestFrame(() => {
      if (disposed || current !== frameGeneration) return
      frameId = null; draw(); emitHud()
      // Disconnected/finished frames are static. Public online stays alive.
      if (connected && !result) scheduleFrame()
    })
  }
  function getHud() {
    const tank = selfTank()
    const status = unavailable ? 'unavailable' : !connected ? 'reconnecting' : result ? 'finished'
      : room?.state === 'playing' && synchronized ? 'playing' : 'loading'
    return {
      status, hp: tank?.hp ?? null, remainingSeconds: latest ? Math.ceil(latest.remainingTicks / TANK_RULES.simulationHz) : null,
      aliveCount: latest?.tanks.filter(item => item.alive).length ?? 0, humanPlayerId: playerId,
      canControl: connected && ownsControl(), controlEpoch: epoch,
      reconnecting: !connected && !unavailable, synchronizing: connected && !synchronized && !unavailable,
      message: errorMessage || (!connected ? '正在重连' : !ownsControl() ? '本标签只读，可接管操作。'
        : !synchronized ? room?.state === 'loading' ? '正在等待成员就绪…' : '正在同步对局…' : null),
      result, tick: latest?.serverTick ?? 0, paused: false,
    }
  }
  function emitHud(force = false) {
    if (disposed || (!force && now() - lastHudAt < 200)) return
    const hud = getHud(), signature = JSON.stringify(hud)
    if (!force && signature === lastHudSignature) return
    lastHudAt = now(); lastHudSignature = signature; onHud(hud)
  }
  function noLongerAvailable(code) {
    if (disposed || unavailable) return
    unavailable = true; synchronized = false; generation += 1
    cancel(syncTimer); cancel(recoveryTimer); cancel(monitorTimer); syncTimer = recoveryTimer = monitorTimer = null
    clearInput(); stopFrame(); errorMessage = userMessage(code); emitHud(true)
    onUnavailable({ code, message: errorMessage })
  }
  function armRecoveryDeadline() {
    if (recoveryTimer !== null || disposed || unavailable) return
    recoveryTimer = setTimer(() => { recoveryTimer = null; noLongerAvailable('RECOVERY_TIMEOUT') }, RECOVERY_TIMEOUT_MS)
  }
  function neutralize(send = false) {
    input.clear()
    if (send && maySend()) queueInput()
    else stopInput()
  }
  function queueInput() {
    if (!maySend()) { stopInput(); return }
    cancel(inputTimer); inputTimer = null
    const time = now()
    while (sentAt.length && sentAt[0] <= time - 1000) sentAt.shift()
    const intent = hidden() ? NEUTRAL : input.getIntent()
    const changed = !lastInput || intent.direction !== lastInput.direction || intent.fire !== lastInput.fire
    let readyAt = sentAt.length ? sentAt[sentAt.length - 1] + (changed ? MIN_INPUT_MS : INPUT_REFRESH_MS) : time
    if (sentAt.length >= 20) readyAt = Math.max(readyAt, sentAt[0] + 1000)
    if (readyAt > time) { inputTimer = setTimer(() => { inputTimer = null; queueInput() }, readyAt - time); return }
    if (inputSeq >= 2147483647) { noLongerAvailable('STALE_INPUT'); return }
    // No pending request, resend queue or RAF involvement. On failure the next
    // connection must first recover server authority and starts with neutral input.
    const nextSequence = inputSeq + 1
    const sent = connection.send('game.input', { direction: intent.direction, fire: intent.fire }, {
      roomId, matchId, controlEpoch: epoch, inputSeq: nextSequence,
    })
    if (!sent) { synchronized = false; clearInput(); armRecoveryDeadline(); scheduleRecovery(); emitHud(true); return }
    inputSeq = nextSequence; lastInput = { ...intent }; sentAt.push(time)
    inputTimer = setTimer(() => { inputTimer = null; queueInput() }, INPUT_REFRESH_MS)
  }
  function syncFailure(error, current) {
    if (disposed || unavailable || current !== generation) return
    const code = error?.code || 'SYNC_TIMEOUT'
    synchronized = false; clearInput()
    if (['NOT_FOUND', 'RESUME_EXPIRED', 'STALE_MATCH', 'FORBIDDEN'].includes(code)) noLongerAvailable(code)
    else { errorMessage = userMessage(code); armRecoveryDeadline(); emitHud(true) }
  }
  function initialize(meta) {
    const outcome = presentation.initialize(meta, now())
    if (!outcome.ok) {
      synchronized = false; clearInput()
      errorMessage = userMessage('RULES_MISMATCH'); emitHud(true)
      return false
    }
    mapReady = true; return true
  }
  function resourcesLoaded(loading) {
    if (!started || disposed || unavailable || !connected || !sameRoom(room) || room.state !== 'loading' || !loading
      || loading.roomId !== roomId || loading.matchId !== matchId) return
    if (!initialize(loading)) { recover().catch(() => {}); return }
    if (!ownsControl()) { emitHud(true); return }
    const key = `${epoch}:${matchId}`
    if (loadedKey === key) return
    loadedKey = key
    // A complete loading frame establishes the map and the common start barrier;
    // a playing recovery instead requires game.recovered before accepting input.
    needsFullState = false
    const current = generation
    connection.request('game.loaded', { rulesVersion: TANK_RULES.rulesVersion, mapId: loading.mapId }, {
      roomId, matchId, controlEpoch: epoch,
    }).catch(error => {
      if (current !== generation || disposed) return
      // A lost ACK can time out after the server already sent playing and valid
      // snapshots. That older receipt must not roll confirmed authority back.
      if (synchronized && latest && ['playing', 'finished'].includes(room?.state)) return
      loadedKey = null; syncFailure(error, current)
    })
  }
  function acceptSnapshot(message) {
    if (!sameRoom(room) || !room.members.some(member => member.playerId === playerId) || !mapReady) return false
    const wasSynchronized = synchronized, previousHp = selfTank()?.hp
    const outcome = presentation.pushSnapshot(message, now())
    if (!outcome.ok) {
      if (outcome.recover) { synchronized = false; clearInput(); recover().catch(() => {}) }
      return false
    }
    latest = presentation.getLatestSnapshot()
    if (!latest?.tanks.some(tank => tank.playerId === playerId)) { noLongerAvailable('NOT_FOUND'); return false }
    lastSnapshotAt = now()
    // A snapshot can arrive after a control event. It cannot reinstate the old
    // controller or reset the input sequence for the newer epoch.
    const tank = selfTank()
    if (tank.controlEpoch !== epoch) { synchronized = false; clearInput(); recover().catch(() => {}); return false }
    inputSeq = Math.max(inputSeq, tank.lastInputSeq)
    if (message.type === 'game.recovered') needsFullState = false
    synchronized = true; errorMessage = null
    cancel(syncTimer); cancel(recoveryTimer); syncTimer = recoveryTimer = null
    if (!tank.alive) clearInput()
    else queueInput()
    draw(); scheduleFrame(); emitHud(!wasSynchronized || previousHp !== tank.hp)
    return true
  }
  function receive(message) {
    if (!started || disposed || unavailable) return
    const { type, payload } = message
    if (type === 'room.absent') { noLongerAvailable('NOT_FOUND'); return }
    if (type === 'room.left' && message.roomId === roomId) { noLongerAvailable('ROOM_CLOSED'); return }
    // Error envelopes intentionally carry no room/match fields. These codes
    // concern control/input authority; unrelated invite errors stay in the lobby.
    if (type === 'error' && ['STALE_CONTROL', 'STALE_INPUT', 'PLAYER_ELIMINATED', 'STALE_MATCH'].includes(payload.code)) {
      synchronized = false; clearInput(); recover().catch(() => {}); return
    }
    if (message.roomId !== roomId || (message.matchId && message.matchId !== matchId)) return
    if (type === 'game.loading') resourcesLoaded({ ...payload, roomId, matchId })
    else if (type === 'game.recovered') {
      if (!sameRoom(room) || payload.controlEpoch !== room.selfControl.controlEpoch
        || payload.selfControl.canControl !== room.selfControl.canControl) return
      if (!initialize({ ...payload, rulesVersion: payload.snapshot.rulesVersion })) {
        noLongerAvailable('RULES_MISMATCH'); return
      }
      if (acceptSnapshot(message) && payload.result) {
        result = payload.result; presentation.acceptResult({ ...message, type: 'game.finished', payload: result })
        clearInput(); draw(); emitHud(true)
      }
    } else if (type === 'game.snapshot') {
      // After reconnect only a recovered full state grants authority again.
      if (connected && !needsFullState && (synchronized || (room?.state === 'playing' && loadedKey !== null))) acceptSnapshot(message)
    } else if (type === 'game.finished') {
      if (!mapReady || !latest || message.serverTick < latest.serverTick) return
      const outcome = presentation.acceptResult(message)
      if (outcome?.ok === false) return
      result = payload; synchronized = true; clearInput(); stopFrame(); draw(); emitHud(true)
    }
  }
  function refreshRoom(state) {
    if (disposed || unavailable) return
    const candidate = state.room
    if (!candidate) { room = null; synchronized = false; clearInput(); return }
    if (!sameRoom(candidate)) { noLongerAvailable('STALE_MATCH'); return }
    if (candidate.state === 'closed' || !candidate.members.some(member => member.playerId === playerId)) { noLongerAvailable('ROOM_CLOSED'); return }
    const changedControl = epoch !== candidate.selfControl.controlEpoch || room?.selfControl.canControl !== candidate.selfControl.canControl
    room = candidate
    if (changedControl) {
      synchronized = false; needsFullState = true; epoch = candidate.selfControl.controlEpoch; inputSeq = 0; loadedKey = null
      generation += 1; recovering = null; clearInput()
    }
    if (started && connected) {
      if (room.state === 'loading') {
        if (state.loading) resourcesLoaded(state.loading)
        else scheduleRecovery()
      }
      else if (!synchronized) scheduleRecovery()
    }
    emitHud(true)
  }
  function reset() {
    if (disposed || unavailable) return
    generation += 1; connected = false; synchronized = false; needsFullState = true; recovering = null; loadedKey = null
    room = null; inputSeq = 0; clearInput(); stopFrame(); draw(); armRecoveryDeadline(); emitHud(true)
  }
  function connectionState(state) {
    if (disposed || unavailable) return
    if (state.self && state.self.playerId !== playerId) { noLongerAvailable('IDENTITY_CHANGED'); return }
    const open = state.connectionStatus === 'open' && state.hasSnapshot && state.self?.playerId === playerId
    if (!open) {
      if (connected) { connected = false; synchronized = false; clearInput(); armRecoveryDeadline(); emitHud(true) }
      return
    }
    connected = true
    if (started) { refreshRoom(roomStore.getState()); scheduleFrame() }
  }
  function scheduleRecovery() {
    if (syncTimer !== null || recovering || !connected || !sameRoom(room) || !started || disposed || unavailable) return
    // room.current is followed by game.recovered in the same server transaction.
    // Let that frame arrive before spending another ordinary-command allowance.
    syncTimer = setTimer(() => {
      syncTimer = null
      if (!synchronized && !disposed) recover().catch(() => {})
    }, 100)
  }
  function recover() {
    if (disposed || unavailable || !started || !connected || !sameRoom(currentRoom())) return Promise.resolve(false)
    // Rate-limiting the request must not postpone revoking local input authority.
    synchronized = false; needsFullState = true; clearInput(); armRecoveryDeadline()
    if (recovering) return recovering
    if (now() - lastRecoveryAt < 500) { scheduleRecovery(); return Promise.resolve(false) }
    lastRecoveryAt = now()
    const current = generation
    const promise = connection.request('game.recover', { lastServerTick: latest?.serverTick ?? 0 }, { roomId, matchId })
      .then(() => {
        if (disposed || current !== generation) return false
        // ACK alone is not recovery. A lost full frame leaves input disabled.
        if (!synchronized) {
          cancel(syncTimer)
          syncTimer = setTimer(() => { syncTimer = null; if (!synchronized) syncFailure({ code: 'SYNC_TIMEOUT' }, current) }, SYNC_TIMEOUT_MS)
        }
        return synchronized
      }, error => {
        // The full state itself confirms recovery. A delayed ACK timeout for
        // that same request cannot undo a newer, validated recovery frame.
        if (!disposed && current === generation && synchronized && !needsFullState && error?.code === 'ACK_TIMEOUT') return true
        syncFailure(error, current); return false
      })
      .finally(() => { if (current === generation) recovering = null })
    recovering = promise; emitHud(true)
    return promise
  }
  function foreground() {
    if (disposed || unavailable || !started || hidden()) return
    input.clear(); recover().catch(() => {}); scheduleFrame()
  }
  function visibilityChanged() {
    if (hidden()) { neutralize(true); stopFrame() }
    else foreground()
  }
  function monitor() {
    monitorTimer = null
    if (disposed || unavailable || !started) return
    if (connected && synchronized && room?.state === 'playing' && !result && now() - lastSnapshotAt > STALE_FRAME_MS) {
      synchronized = false; clearInput(); recover().catch(() => {})
    }
    emitHud(); monitorTimer = setTimer(monitor, 200)
  }

  const session = Object.freeze({
    start() {
      if (disposed || started) return false
      started = true
      // The server normally closes loading after 15s. A missing control frame
      // must still leave a usable page even while online heartbeats continue.
      armRecoveryDeadline()
      try {
        renderer = rendererFactory({ canvas, worldWidth: TANK_RULES.world.widthUnits, worldHeight: TANK_RULES.world.heightUnits,
          eventTarget, ResizeObserverClass, onResize: draw })
        removers.push(connection.subscribeMessages(receive), connection.subscribeConnectionReset(reset))
        removers.push(roomStore.subscribe(refreshRoom), connection.store.subscribe(connectionState))
        eventTarget?.addEventListener('focus', foreground)
        visibilityTarget?.addEventListener('visibilitychange', visibilityChanged)
        monitor(); scheduleFrame(); emitHud(true)
        return true
      } catch (error) { session.dispose(); throw error }
    },
    getHud,
    submitInput(intent) { return input.submitInput(intent) },
    recover,
    async claimControl() {
      if (disposed || unavailable || !started || !connected) return false
      await lobby.claimControl()
      if (disposed || unavailable || !connected || !sameRoom(currentRoom())) return false
      // The ACK cannot grant local control; room/control events and full recovery do.
      return recover()
    },
    dispose() {
      if (disposed) return
      // Best-effort neutral still observes the shared 20Hz budget; the server's
      // 250ms lease clears any intent when the final frame cannot be sent.
      neutralize(true)
      disposed = true; generation += 1; synchronized = false
      stopInput(); stopFrame(); cancel(monitorTimer); cancel(syncTimer); cancel(recoveryTimer)
      monitorTimer = syncTimer = recoveryTimer = null
      removers.splice(0).forEach(remove => remove())
      eventTarget?.removeEventListener('focus', foreground)
      visibilityTarget?.removeEventListener('visibilitychange', visibilityChanged)
      input.dispose(); renderer?.dispose(); presentation.clear(); latest = result = room = null
      if (hotSession === session) hotSession = null
    },
  })
  if (import.meta.hot) { hotSession?.dispose(); hotSession = session }
  return session
}
