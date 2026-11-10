import assert from 'node:assert/strict'
import test from 'node:test'
import { createFaceAnimationLoop, createFaceRenderer, describeFaceFailure, observeFaceSize } from '../src/utils/modelKit/scene/faceStartup.js'
import { WebGLAnimation } from 'three/src/renderers/webgl/WebGLAnimation.js'

function canvasFactory() {
  const canvases = []
  const createCanvas = () => {
    const listeners = new Map()
    const canvas = {
      removed: false,
      released: false,
      listeners,
      addEventListener: (name, listener) => listeners.set(name, listener),
      removeEventListener: (name) => listeners.delete(name),
      remove() { this.removed = true },
      getContext(type) {
        assert.equal(type, 'webgl2', 'never try to pass WebGL1 to Three r176')
        return { getExtension: () => ({ loseContext: () => { this.released = true } }) }
      },
    }
    canvases.push(canvas)
    return canvas
  }
  return { createCanvas, canvases }
}

test('normal graphics initialization keeps antialiasing and creates only one canvas', () => {
  const { createCanvas, canvases } = canvasFactory()
  const renderer = createFaceRenderer((options) => options, createCanvas)
  assert.equal(renderer.antialias, true)
  assert.equal(canvases.length, 1)
  assert.equal(canvases[0].removed, false)
  assert.equal(canvases[0].listeners.size, 0)
})

test('only context creation errors retry once on a fresh canvas without multisampling', () => {
  const { createCanvas, canvases } = canvasFactory()
  const renderer = createFaceRenderer((options) => {
    if (options.antialias) throw new Error('Error creating WebGL context with your selected attributes.')
    return options
  }, createCanvas)
  assert.equal(renderer.antialias, false)
  assert.equal(canvases.length, 2)
  assert.notEqual(renderer.canvas, canvases[0])
  assert.equal(canvases[0].removed, true)
  assert.equal(canvases[0].released, true)
  assert.equal(canvases[1].removed, false)
})

test('unavailable WebGL2 reports context status and releases both failed attempts', () => {
  const { createCanvas, canvases } = canvasFactory()
  assert.throws(() => createFaceRenderer(({ canvas }) => {
    canvas.listeners.get('webglcontextcreationerror')({ statusMessage: 'Graphics context is unavailable' })
    throw new Error('Error creating WebGL context.')
  }, createCanvas), (error) => {
    assert.equal(error.code, 'FACE_WEBGL2_UNAVAILABLE')
    assert.match(describeFaceFailure(error, 'renderer').details, /Graphics context is unavailable/)
    assert.match(describeFaceFailure(error, 'renderer').message, /WebGL2/)
    return true
  })
  assert.ok(canvases.every((canvas) => canvas.removed && canvas.released && canvas.listeners.size === 0))
})

test('arbitrary renderer exceptions are preserved instead of blamed on WebGL2 support', () => {
  const { createCanvas, canvases } = canvasFactory()
  const original = new Error('Unexpected renderer initialization error')
  assert.throws(() => createFaceRenderer(() => { throw original }, createCanvas), (error) => error === original)
  assert.equal(canvases.length, 1)
  assert.match(describeFaceFailure(original, 'renderer').details, /FACE_SCENE_INIT_FAILED/)
})

test('missing ResizeObserver uses and removes the window resize listener', () => {
  const calls = []
  const callback = () => {}
  const stop = observeFaceSize({}, callback, {
    addEventListener: (...args) => calls.push(['add', ...args]),
    removeEventListener: (...args) => calls.push(['remove', ...args]),
  })
  stop()
  assert.deepEqual(calls, [['add', 'resize', callback], ['remove', 'resize', callback]])
})

test('supported ResizeObserver observes the element and disconnects on exit', () => {
  const element = {}
  let observed, disconnected = false
  const stop = observeFaceSize(element, () => {}, {
    ResizeObserver: class {
      observe(value) { observed = value }
      disconnect() { disconnected = true }
    },
  })
  assert.equal(observed, element)
  stop()
  assert.equal(disconnected, true)
})

test('environment, model transfer and context loss remain distinct failures', () => {
  const failure = new Error('test failure')
  const environment = describeFaceFailure(failure, 'environment')
  const download = describeFaceFailure(failure, 'download')
  const lost = describeFaceFailure({ code: 'FACE_CONTEXT_LOST', message: 'lost' }, 'render')
  assert.match(environment.details, /准备环境光/)
  assert.match(environment.details, /FACE_SCENE_INIT_FAILED/)
  assert.match(download.details, /FACE_MODEL_LOAD_FAILED/)
  assert.match(download.message, /网络/)
  assert.match(lost.message, /连接已中断/)
})

test('render failure stops the next frame scheduled by the actual Three r176 loop', async () => {
  const pending = new Map()
  let id = 0
  const animation = WebGLAnimation()
  animation.setContext({
    requestAnimationFrame(callback) { pending.set(++id, callback); return id },
    cancelAnimationFrame(frame) { pending.delete(frame) },
  })
  let reports = 0
  animation.setAnimationLoop(createFaceAnimationLoop(
    () => { throw new Error('render failed') },
    () => true,
    () => { reports += 1; animation.stop() },
  ))
  animation.start()
  const [frame, callback] = pending.entries().next().value
  pending.delete(frame)
  callback(0)
  assert.equal(pending.size, 1, 'Three schedules one more frame after its callback')
  await Promise.resolve()
  assert.equal(reports, 1)
  assert.equal(pending.size, 0, 'cleanup must cancel the newly scheduled frame')
})

test('render failures from a closed session never replace the new session error state', async () => {
  let current = true
  const frame = createFaceAnimationLoop(
    () => { throw new Error('old scene') },
    () => current,
    () => assert.fail('late failure must not update the UI'),
  )
  frame()
  current = false
  await Promise.resolve()
})
