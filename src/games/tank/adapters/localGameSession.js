import { createWorld, stepWorld, getHud } from '../simulation/world.js'
import { TANK_RULES } from '../simulation/rules.js'
import { createTankInput } from '../input/tankInput.js'
import { createTankRenderer } from '../renderer/canvasRenderer.js'

// The route owns one local game. HMR must also release it when only this lazy module changes.
let hotSession = null
if (import.meta.hot) import.meta.hot.dispose(() => { hotSession?.dispose(); hotSession = null })

/** Owns one practice world. No online leases or network authority are touched. */
export function createLocalGameSession({
  canvas, focusElement, controls = null, botCount = 1, seed = 1, onHud = () => {},
  eventTarget = globalThis.window, visibilityTarget = globalThis.document,
  ResizeObserverClass = globalThis.ResizeObserver,
  requestFrame = callback => globalThis.requestAnimationFrame(callback),
  cancelFrame = id => globalThis.cancelAnimationFrame(id),
  now = () => globalThis.performance.now(),
  engine = { createWorld, stepWorld, getHud },
  rendererFactory = createTankRenderer, inputFactory = createTankInput,
}) {
  const stepMs = 1000 / TANK_RULES.simulationHz
  let options = { botCount, seed }
  let world = engine.createWorld(options)
  let disposed = false
  let started = false
  let paused = true
  let pauseReason = null
  let generation = 0
  let frameId = null
  let lastTime = null
  let accumulator = 0
  let lastHudAt = -Infinity
  let lastHud = null
  let renderer = null
  const hidden = () => Boolean(visibilityTarget?.hidden || visibilityTarget?.visibilityState === 'hidden')
  const active = () => !disposed && started && !paused && world.status === 'playing'
  const input = inputFactory({ focusElement, controls, eventTarget, visibilityTarget, isEnabled: active, onPause: pause })
  try {
    renderer = rendererFactory({ canvas, worldWidth: world.width, worldHeight: world.height, eventTarget, ResizeObserverClass, onResize: () => { if (!disposed) renderer?.draw(world) } })
  } catch (error) { input.dispose(); throw error }

  function emitHud(force = false, time = now()) {
    if (disposed || (!force && time - lastHudAt < 200)) return
    const hud = { ...engine.getHud(world), paused, pauseReason }
    const signature = JSON.stringify(hud)
    if (!force && signature === lastHud) return
    lastHudAt = time
    lastHud = signature
    onHud(hud)
  }
  function stopFrame() {
    generation += 1
    if (frameId !== null) cancelFrame(frameId)
    frameId = null
    lastTime = null
    accumulator = 0
  }
  function schedule() {
    if (!active() || frameId !== null) return
    const current = generation
    frameId = requestFrame(time => {
      // Cancelled RAF callbacks can still be delivered by hosts/test clocks.
      if (disposed || current !== generation || !active()) return
      frameId = null
      const frameTime = Number.isFinite(time) ? time : now()
      if (lastTime === null) lastTime = frameTime
      const elapsed = Math.max(0, frameTime - lastTime)
      lastTime = frameTime
      // Cap both elapsed time and steps: returning from a stall cannot fast-forward a match.
      accumulator += Math.min(elapsed, stepMs * 5)
      let steps = 0
      while (accumulator + 1e-7 >= stepMs && steps < 5 && world.status === 'playing') {
        engine.stepWorld(world, input.getIntent())
        accumulator = Math.max(0, accumulator - stepMs)
        steps += 1
      }
      renderer.draw(world)
      if (world.status === 'finished') {
        input.clear()
        stopFrame()
        emitHud(true, frameTime)
      } else { emitHud(false, frameTime); schedule() }
    })
  }
  function focusGame() { focusElement.focus?.({ preventScroll: true }) }
  function pause(reason = 'manual') {
    if (disposed || !started || world.status === 'finished') return false
    input.clear()
    if (paused) return false
    paused = true
    pauseReason = reason
    stopFrame()
    renderer.draw(world)
    emitHud(true)
    return true
  }
  function begin() {
    paused = hidden()
    pauseReason = paused ? 'hidden' : null
    input.clear()
    renderer.draw(world)
    emitHud(true)
    if (!paused) { focusGame(); schedule() }
  }
  const session = Object.freeze({
    start() {
      if (disposed || started) return false
      started = true
      begin()
      return true
    },
    pause,
    resume() {
      if (disposed || !started || !paused || hidden() || world.status === 'finished') return false
      input.clear()
      paused = false
      pauseReason = null
      stopFrame()
      focusGame()
      emitHud(true)
      schedule()
      return true
    },
    restart(next = {}) {
      if (disposed) return false
      const nextOptions = { botCount: next.botCount ?? options.botCount, seed: next.seed ?? options.seed }
      const nextWorld = engine.createWorld(nextOptions)
      stopFrame()
      input.clear()
      options = nextOptions
      world = nextWorld
      started = true
      begin()
      return true
    },
    submitInput(intent) { return input.submitInput(intent) },
    dispose() {
      if (disposed) return
      disposed = true
      stopFrame()
      input.dispose()
      renderer.dispose()
      world = null
      if (hotSession === session) hotSession = null
    },
  })
  if (import.meta.hot) { hotSession?.dispose(); hotSession = session }
  return session
}
