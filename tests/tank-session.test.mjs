import assert from 'node:assert/strict'
import test from 'node:test'
import { createTankInput } from '../src/games/tank/input/tankInput.js'
import { createTankRenderer } from '../src/games/tank/renderer/canvasRenderer.js'
import { createLocalGameSession } from '../src/games/tank/adapters/localGameSession.js'

class Events {
  listeners = new Map()
  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set())
    this.listeners.get(name).add(listener)
  }
  removeEventListener(name, listener) { this.listeners.get(name)?.delete(listener) }
  emit(name, props = {}) {
    const event = { target: this, cancelable: true, prevented: false, preventDefault() { this.prevented = true }, ...props }
    for (const callback of [...(this.listeners.get(name) || [])]) callback(event)
    return event
  }
  count() { return [...this.listeners.values()].reduce((total, set) => total + set.size, 0) }
}
class Element extends Events {
  constructor(parent = null, tag = 'div', data = {}) { super(); this.parent = parent; this.tag = tag; this.dataset = data; this.captures = new Set(); this.focusCount = 0 }
  contains(target) { for (let current = target; current; current = current.parent) if (current === this) return true; return false }
  closest(selector) {
    for (let current = this; current; current = current.parent) {
      if (selector === '[data-direction], [data-fire]') {
        if (current.dataset.direction || current.hasAttribute('data-fire')) return current
      } else if (selector.split(',').some(part => part.trim() === current.tag) || (current.editable && selector.includes('[contenteditable]'))) return current
    }
    return null
  }
  hasAttribute(name) { return name === 'data-fire' && Object.hasOwn(this.dataset, 'fire') }
  focus() { this.focusCount += 1 }
  setPointerCapture(id) { this.captures.add(id) }
  hasPointerCapture(id) { return this.captures.has(id) }
  releasePointerCapture(id) { this.captures.delete(id) }
}
function inputFixture(onChange = () => {}) {
  const window = new Events(), document = new Events()
  document.hidden = false; document.visibilityState = 'visible'
  const focus = new Element(), canvas = new Element(focus, 'canvas'), controls = new Element(focus)
  const up = new Element(controls, 'button', { direction: 'up' })
  const left = new Element(controls, 'button', { direction: 'left' })
  const fire = new Element(controls, 'button', { fire: '' })
  const pauses = []
  let enabled = true
  const input = createTankInput({ focusElement: focus, controls, eventTarget: window, visibilityTarget: document, isEnabled: () => enabled, onPause: reason => pauses.push(reason), onChange })
  return { window, document, focus, canvas, controls, up, left, fire, input, pauses, disable() { enabled = false } }
}
function sessionFixture({ finishAt = Infinity, rendererFailure = false } = {}) {
  const window = new Events(), document = new Events()
  document.hidden = false; document.visibilityState = 'visible'
  const focus = new Element(), controls = new Element(focus)
  let time = 0, nextFrame = 0
  const queued = new Map(), history = [], worlds = [], steps = [], hud = [], drawTicks = []
  let rendererDisposals = 0
  const engine = {
    createWorld(options) {
      const world = { tick: 0, status: 'playing', width: 960000, height: 640000, ...options }
      worlds.push(world); return world
    },
    stepWorld(world, intent) { world.tick += 1; steps.push({ tick: world.tick, ...intent }); if (world.tick >= finishAt) world.status = 'finished' },
    getHud(world) { return { tick: world.tick, hp: 3, remainingSeconds: 180 - Math.floor(world.tick / 30), status: world.status, botCount: world.botCount } },
  }
  const session = createLocalGameSession({
    canvas: {}, focusElement: focus, controls, botCount: 1, eventTarget: window, visibilityTarget: document, engine,
    now: () => time,
    requestFrame(callback) { const id = nextFrame++; queued.set(id, callback); history.push(callback); return id },
    cancelFrame(id) { queued.delete(id) },
    onHud(value) { hud.push({ at: time, ...value }) },
    rendererFactory() {
      if (rendererFailure) throw new Error('renderer failed')
      return { draw(world) { drawTicks.push(world.tick) }, dispose() { rendererDisposals += 1 } }
    },
  })
  function advance(ms) {
    time += ms
    const current = [...queued.values()]
    queued.clear()
    current.forEach(callback => callback(time))
  }
  return { session, window, document, focus, controls, worlds, steps, hud, history, queued, drawTicks, advance, get rendererDisposals() { return rendererDisposals } }
}

test('intent changes notify immediately without key-repeat spam, and blur emits neutral', () => {
  const changes = [], f = inputFixture(intent => changes.push(intent))
  f.window.emit('keydown', { target: f.canvas, code: 'KeyW' })
  f.window.emit('keydown', { target: f.canvas, code: 'KeyW', repeat: true })
  f.window.emit('keydown', { target: f.canvas, code: 'Space' })
  f.window.emit('blur')
  assert.deepEqual(changes, [{ direction: 'up', fire: false }, { direction: 'up', fire: true }, { direction: 'none', fire: false }])
  f.input.dispose()
})

test('keyboard is scoped to the game; fields, buttons, external pages and browser shortcuts keep default behavior', () => {
  const f = inputFixture()
  try {
    for (const target of [new Element(), new Element(f.focus, 'button'), new Element(f.focus, 'input'), new Element(f.focus, 'textarea'), new Element(f.focus, 'select'), new Element(f.focus, 'a')]) {
      assert.equal(f.window.emit('keydown', { target, code: 'Space' }).prevented, false)
      assert.deepEqual(f.input.getIntent(), { direction: 'none', fire: false })
    }
    assert.equal(f.window.emit('keydown', { target: f.canvas, code: 'KeyW', ctrlKey: true }).prevented, false)
    assert.equal(f.window.emit('keydown', { target: f.canvas, code: 'KeyW' }).prevented, true)
    assert.equal(f.input.getIntent().direction, 'up')
    f.window.emit('keyup', { target: new Element(), code: 'KeyW' })
    assert.equal(f.input.getIntent().direction, 'none')
  } finally { f.input.dispose() }
})

test('opposite held keys resolve to latest press, repeats do not steal direction and keyup restores previous key', () => {
  const f = inputFixture()
  try {
    f.window.emit('keydown', { target: f.canvas, code: 'KeyW' })
    f.window.emit('keydown', { target: f.canvas, code: 'ArrowDown' })
    f.window.emit('keydown', { target: f.canvas, code: 'KeyW', repeat: true })
    f.window.emit('keydown', { target: f.canvas, code: 'Space' })
    assert.deepEqual(f.input.getIntent(), { direction: 'down', fire: true })
    f.window.emit('keyup', { target: f.canvas, code: 'ArrowDown' })
    assert.equal(f.input.getIntent().direction, 'up')
    f.window.emit('keyup', { target: f.canvas, code: 'Space' })
    assert.equal(f.input.getIntent().fire, false)
  } finally { f.input.dispose() }
})

test('game help summary keeps native Space activation and pointer focus without firing', () => {
  const f = inputFixture()
  try {
    const summary = new Element(f.focus, 'summary')
    const label = new Element(summary, 'span')
    assert.equal(f.window.emit('keydown', { target: summary, code: 'Space' }).prevented, false)
    assert.equal(f.window.emit('keyup', { target: summary, code: 'Space' }).prevented, false)
    assert.deepEqual(f.input.getIntent(), { direction: 'none', fire: false })
    f.focus.emit('pointerdown', { target: label })
    assert.equal(f.focus.focusCount, 0)
  } finally { f.input.dispose() }
})

test('touch supports direction and fire on separate pointers; cancellation and lost capture clear only their pointer', () => {
  const f = inputFixture()
  try {
    assert.equal(f.controls.emit('pointerdown', { target: f.up, pointerId: 10, button: 0 }).prevented, true)
    f.controls.emit('pointerdown', { target: f.fire, pointerId: 11, button: 0 })
    assert.deepEqual(f.input.getIntent(), { direction: 'up', fire: true })
    f.controls.emit('pointerdown', { target: f.left, pointerId: 12, button: 0 })
    assert.deepEqual(f.input.getIntent(), { direction: 'left', fire: true })
    f.controls.emit('pointercancel', { target: f.left, pointerId: 12 })
    assert.deepEqual(f.input.getIntent(), { direction: 'up', fire: true })
    f.controls.emit('lostpointercapture', { target: f.fire, pointerId: 11 })
    assert.deepEqual(f.input.getIntent(), { direction: 'up', fire: false })
    f.input.clear()
    assert.equal(f.up.captures.size, 0)
    assert.deepEqual(f.input.getIntent(), { direction: 'none', fire: false })
  } finally { f.input.dispose() }
})

test('blur, hidden document and focus leaving the game clear input; internal controls do not pause', () => {
  const f = inputFixture()
  try {
    f.input.submitInput({ direction: 'right', fire: true })
    f.focus.emit('focusout', { relatedTarget: f.fire })
    assert.equal(f.pauses.length, 0)
    f.window.emit('blur')
    assert.deepEqual(f.input.getIntent(), { direction: 'none', fire: false })
    f.document.hidden = true
    f.document.emit('visibilitychange')
    f.focus.emit('focusout', { relatedTarget: new Element() })
    assert.deepEqual(f.pauses, ['blur', 'hidden', 'blur'])
    f.disable()
    assert.equal(f.window.emit('keydown', { target: f.canvas, code: 'Space' }).prevented, false)
    assert.equal(f.input.submitInput({ direction: 'left', fire: true }), false)
  } finally { f.input.dispose() }
})

test('input disposal removes listeners and captures and late event callbacks cannot revive intent', () => {
  const f = inputFixture()
  const lateKey = [...f.window.listeners.get('keydown')][0]
  f.controls.emit('pointerdown', { target: f.fire, pointerId: 4 })
  f.input.dispose(); f.input.dispose()
  assert.equal(f.fire.captures.size, 0)
  for (const target of [f.window, f.document, f.focus, f.controls]) assert.equal(target.count(), 0)
  lateKey({ target: f.canvas, code: 'Space', preventDefault() { throw new Error('late listener ran') } })
  assert.deepEqual(f.input.getIntent(), { direction: 'none', fire: false })
})

test('session advances fixed 30Hz ticks, carries fractions and caps each delayed frame at five steps', () => {
  const f = sessionFixture()
  try {
    f.session.start(); f.advance(0)
    f.session.submitInput({ direction: 'right', fire: true })
    f.advance(10); f.advance(23)
    assert.equal(f.steps.length, 0)
    f.advance(1)
    assert.equal(f.steps.length, 1)
    assert.deepEqual(f.steps[0], { tick: 1, direction: 'right', fire: true })
    f.advance(5000)
    assert.equal(f.steps.length, 6)
    f.advance(0)
    assert.equal(f.steps.length, 6)
    assert.equal(f.queued.size, 1)
  } finally { f.session.dispose() }
})

test('pause and hidden lifecycle stop simulation, clear held input and require an explicit visible resume', () => {
  const f = sessionFixture()
  try {
    f.session.start(); f.advance(0)
    f.session.submitInput({ direction: 'up', fire: true })
    f.advance(34)
    f.document.hidden = true; f.document.emit('visibilitychange')
    assert.equal(f.hud.at(-1).paused, true)
    assert.equal(f.hud.at(-1).pauseReason, 'hidden')
    assert.equal(f.queued.size, 0)
    assert.equal(f.session.resume(), false)
    f.document.hidden = false; f.document.emit('visibilitychange')
    assert.equal(f.queued.size, 0)
    f.advance(10000)
    assert.equal(f.steps.length, 1)
    assert.equal(f.session.resume(), true)
    f.advance(0); f.advance(34)
    assert.deepEqual(f.steps.at(-1), { tick: 2, direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('HUD updates at most five times per second while running and pause/finish are immediate', () => {
  const f = sessionFixture()
  try {
    f.session.start(); f.advance(0)
    for (let i = 0; i < 60; i += 1) f.advance(1000 / 60)
    assert.ok(f.hud.length <= 6)
    for (let i = 1; i < f.hud.length; i += 1) assert.ok(f.hud[i].at - f.hud[i - 1].at >= 200 - 1e-7)
    const before = f.hud.length
    f.session.pause()
    assert.equal(f.hud.length, before + 1)
    assert.equal(f.hud.at(-1).paused, true)
  } finally { f.session.dispose() }
  const finished = sessionFixture({ finishAt: 2 })
  try {
    finished.session.start(); finished.advance(0); finished.advance(67)
    assert.equal(finished.hud.at(-1).status, 'finished')
    assert.equal(finished.queued.size, 0)
    assert.equal(finished.session.resume(), false)
    finished.advance(1000)
    assert.equal(finished.steps.length, 2)
  } finally { finished.session.dispose() }
})

test('restart replaces the world, clears input and ignores callbacks from the old generation', () => {
  const f = sessionFixture()
  try {
    f.session.start(); f.advance(0)
    f.session.submitInput({ direction: 'left', fire: true })
    const late = f.history.at(-1)
    f.session.restart({ botCount: 3, seed: 55 })
    assert.equal(f.worlds.length, 2)
    assert.equal(f.worlds[1].botCount, 3)
    assert.equal(f.worlds[1].seed, 55)
    late(9000)
    assert.equal(f.steps.length, 0)
    assert.equal(f.queued.size, 1)
    f.advance(0); f.advance(34)
    assert.deepEqual(f.steps[0], { tick: 1, direction: 'none', fire: false })
  } finally { f.session.dispose() }
})

test('session disposal is idempotent and late RAF callbacks never draw, step or schedule again', () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const f = sessionFixture()
    f.session.start()
    const late = f.history[0]
    const draws = f.drawTicks.length
    f.session.dispose(); f.session.dispose(); late(5000)
    assert.equal(f.queued.size, 0)
    assert.equal(f.rendererDisposals, 1)
    assert.equal(f.steps.length, 0)
    assert.equal(f.drawTicks.length, draws)
    assert.equal(f.session.start(), false)
    assert.equal(f.session.restart(), false)
    for (const target of [f.window, f.document, f.focus, f.controls]) assert.equal(target.count(), 0)
  }
})

test('renderer initialization failure releases input listeners installed during session setup', () => {
  const window = new Events(), document = new Events(), focus = new Element(), controls = new Element(focus)
  assert.throws(() => createLocalGameSession({
    canvas: {}, focusElement: focus, controls, eventTarget: window, visibilityTarget: document,
    engine: { createWorld: () => ({ width: 960000, height: 640000, status: 'playing' }) },
    rendererFactory() { throw new Error('Canvas 2D is unavailable') },
  }), /Canvas 2D is unavailable/)
  for (const target of [window, document, focus, controls]) assert.equal(target.count(), 0)
})

test('renderer scales by bounded pixel ratio and disconnects resize callbacks without mutating world', () => {
  const events = new Events(); events.devicePixelRatio = 4
  const calls = []
  const ctx = new Proxy({}, { get(target, key) { return target[key] ?? ((...args) => calls.push([key, ...args])) }, set(target, key, value) { target[key] = value; return true } })
  const canvas = { width: 0, height: 0, getContext: () => ctx, getBoundingClientRect: () => ({ width: 480, height: 320 }) }
  let callback, disconnects = 0, redraws = 0
  class Observer { constructor(listener) { callback = listener } observe() {} disconnect() { disconnects += 1 } }
  const renderer = createTankRenderer({ canvas, eventTarget: events, ResizeObserverClass: Observer, onResize() { redraws += 1 } })
  const world = { tick: 2, walls: [{ type: 'brick', x: 32000, y: 32000, width: 32000, height: 32000 }], tanks: [{ alive: true, hp: 2, seat: 0, x: 64000, y: 64000, width: 28000, height: 28000, direction: 'right' }], bullets: [{ x: 90000, y: 78000, width: 4000, height: 4000 }], effects: [{ id: 1, type: 'impact', x: 80000, y: 80000, bornTick: 1, expiresTick: 8 }] }
  const original = JSON.stringify(world)
  renderer.draw(world)
  assert.equal(canvas.width, 960); assert.equal(canvas.height, 640)
  assert.equal(JSON.stringify(world), original)
  assert.ok(calls.some(call => call[0] === 'rotate' && call[1] === Math.PI / 2))
  renderer.dispose(); renderer.dispose()
  const before = calls.length, beforeResize = redraws
  callback(); renderer.draw(world)
  assert.equal(calls.length, before)
  assert.equal(redraws, beforeResize)
  assert.equal(disconnects, 1)
  assert.equal(events.count(), 0)
})

test('renderer does not draw expired or future effects', () => {
  const calls = []
  const ctx = new Proxy({}, { get(target, key) { return target[key] ?? ((...args) => calls.push([key, ...args])) }, set(target, key, value) { target[key] = value; return true } })
  const canvas = { getContext: () => ctx, getBoundingClientRect: () => ({ width: 960, height: 640 }) }
  const renderer = createTankRenderer({ canvas, eventTarget: new Events(), ResizeObserverClass: null })
  try {
    renderer.draw({ tick: 10, walls: [], tanks: [], bullets: [], effects: [
      { type: 'eliminated', x: 0, y: 0, bornTick: 0, expiresTick: 10 },
      { type: 'impact', x: 0, y: 0, bornTick: 11, expiresTick: 20 },
    ] })
    assert.equal(calls.filter(call => call[0] === 'arc').length, 0)
  } finally { renderer.dispose() }
})

test('real local engine, renderer and input run together and restart with the selected bot count', () => {
  const window = new Events(), document = new Events(), focus = new Element()
  const ctx = new Proxy({}, { get(target, key) { return target[key] ?? (() => {}) }, set(target, key, value) { target[key] = value; return true } })
  const canvas = { width: 960, height: 640, getContext: () => ctx, getBoundingClientRect: () => ({ width: 480, height: 320 }) }
  let time = 0, frame = null
  const hud = []
  const session = createLocalGameSession({
    canvas, focusElement: focus, botCount: 1, eventTarget: window, visibilityTarget: document, ResizeObserverClass: null,
    now: () => time, requestFrame(callback) { frame = callback; return 0 }, cancelFrame() { frame = null }, onHud: value => hud.push(value),
  })
  try {
    session.start()
    session.submitInput({ direction: 'right', fire: true })
    for (let index = 0; index < 20; index += 1) { const callback = frame; frame = null; time += 34; callback(time) }
    assert.equal(hud[0].humanPlayerId, 'player-human')
    assert.ok(hud.at(-1).tick >= 12)
    assert.equal(hud.at(-1).botCount, 1)
    session.restart({ botCount: 3 })
    assert.equal(hud.at(-1).tick, 0)
    assert.equal(hud.at(-1).botCount, 3)
    assert.equal(hud.at(-1).aliveCount, 4)
  } finally { session.dispose() }
  assert.equal(frame, null)
  assert.equal(window.count(), 0)
})
