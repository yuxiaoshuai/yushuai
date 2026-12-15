// Usage: node scripts/optimus-browser-quality.mjs --out=NEW_DIR [--engine=OPTIMUS_DIR]
//        [--video --ffmpeg=FFMPEG_PATH] [--port=4187] [--software]
// Isolated production build. No installed application, stored provider or key is used.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'
import { build, normalizePath, preview } from 'vite'
import { cases } from './optimus-cases.mjs'

const option = (key) => process.argv.find((s) => s.startsWith('--' + key + '='))?.slice(key.length + 3)
const root = fileURLToPath(new URL('../', import.meta.url))
const location = join(root, 'src/views/site/cases/screens/optimus')
const engine = resolve(option('engine') ?? location)
const output = resolve(option('out') ?? join(root, 'test-results', 'browser-' + Date.now()))
const outDir = join(output, 'dist')
const video = process.argv.includes('--video')
const ffmpeg = option('ffmpeg') ?? 'ffmpeg'
const model = 'models/gltf/optimus-motion.glb'
const clipFps = 24
const viewport = { width: 1200, height: 660 }
const motions = [
  '敬礼', '挥手', '摸头', '双手抱胸', '扎马步', '深蹲', '盘腿坐下', '跷二郎腿',
  '向左侧手翻', '先向我敬礼，然后挥手，最后自然站立',
].map((label) => {
  const index = cases.findIndex(([name]) => name === label)
  assert.notEqual(index, -1, label)
  return { index, label, actions: cases[index][1] }
})
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const save = (name, data) => writeFile(join(output, name + '.json'), JSON.stringify(data, null, 2))
await mkdir(dirname(output), { recursive: true })
await mkdir(output) // Refuse to overwrite a previous run.
await save('inputs', motions)
if (video) assert.equal(spawnSync(ffmpeg, ['-version'], { windowsHide: true }).status, 0, 'ffmpeg unavailable')

// Keep the normal Vite module IDs so dependencies resolve from this checkout
// even when the engine snapshot is outside the repository. Instrument only the
// test build, never the source tree. Both sides use exactly the same hooks.
const sources = {}
const probe = {
  name: 'optimus-playback-probe',
  enforce: 'pre',
  async load(id) {
    const [path, query] = id.split('?')
    const prefix = normalizePath(location) + '/'
    if (!path.startsWith(prefix) || (query && !path.endsWith('.css'))) return
    const name = path.slice(prefix.length)
    let code = await readFile(join(engine, name), 'utf8')
    sources[name] = hash(code)
    const inject = (text, replacement) => {
      assert.ok(code.includes(text), 'Missing instrumentation site in ' + name + ': ' + text)
      code = code.replace(text, replacement)
    }
    if (name === 'timeline.js') {
      inject('export function createTimeline(', 'function originalTimeline(')
      code += `
        export function createTimeline(rig) {
          const line = originalTimeline(rig)
          const run = line.tick.bind(line)
          line.tick = dt => window.motionTest.tick(line, run, dt)
          return line
        }`
    }
    if (name === 'scene.js') {
      inject('Math.min(clock.getDelta(), 0.25)', 'window.motionTest.delta(Math.min(clock.getDelta(), 0.25))')
      const render = 'renderer.render(scene, shot.camera)'
      inject(render, render + '\n          window.motionTest.paint(renderer.domElement)')
    }
    return code
  },
}
await build({
  root, configFile: false, logLevel: 'error', plugins: [probe, vue()],
  resolve: { alias: { '@': join(root, 'src') } },
  build: { outDir, copyPublicDir: false, emptyOutDir: false },
})
for (const name of ['scene.js', 'timeline.js', 'OptimusCaseScreen.vue', 'contactSolver.js'])
  assert.ok(sources[name], name)

// Executed in Chrome before Vue starts. RAF, long-task and timeline timings
// are captured in one clock domain. The movie pass uses the identical scene
// with a fixed clock and never contributes to the wall-clock measurements.
function monitor() {
  const tasks = []
  const observer = new PerformanceObserver((list) => {
    for (const { startTime, duration } of list.getEntries()) tasks.push({ startTime, duration })
  })
  observer.observe({ type: 'longtask' })
  const frames = [], raf = [], images = []
  let speed = 1, step = 0, done = false, pending = false
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 660
  const ctx = canvas.getContext('2d')
  const bg = ctx.createRadialGradient(330, 455, 0, 330, 455, 560)
  bg.addColorStop(0, '#86919e')
  bg.addColorStop(0.52, '#536174')
  bg.addColorStop(1, '#242e3e')
  function sample(t) {
    if (frames.length && t !== raf.at(-1) && (!done || raf.at(-1) < frames.at(-1).timestamp)) raf.push(t)
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
  window.motionTest = {
    start(rate, fps) {
      frames.length = raf.length = images.length = tasks.length = 0
      done = pending = false
      speed = rate
      step = fps ? 1 / fps : 0
    },
    delta(dt) {
      return (step || dt) * speed
    },
    tick(line, run, dt) {
      const start = performance.now()
      const dirty = run(dt)
      const cost = performance.now() - start
      const timestamp = document.timeline.currentTime
      if (!frames.length && !raf.length) raf.push(timestamp)
      frames.push({ start, cost, dt, timestamp })
      pending = !!step
      done = !line.busy
      return dirty
    },
    paint(source) {
      if (!pending) return
      pending = false
      // Capture immediately after the WebGL draw. Only the transparent CSS
      // background is replaced, keeping the same camera, lights and shadows.
      const side = source.height
      ctx.fillStyle = bg
      ctx.fillRect(0, 0, 660, 660)
      ctx.drawImage(source, (source.width - side) / 2, 0, side, side, 0, 0, 660, 660)
      images.push(canvas.toDataURL('image/jpeg', 0.94).split(',')[1])
    },
    get done() { return done && !pending },
    read() {
      const start = frames[0].start
      const end = frames.at(-1).start + frames.at(-1).cost
      return {
        frames, raf, images,
        longTasks: tasks.filter((e) => e.startTime <= end && e.startTime + e.duration >= start),
      }
    },
  }
}

function quantiles(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const q = (p) => sorted[Math.ceil(p * sorted.length) - 1] ?? null
  return { count: values.length, median: q(0.5), p95: q(0.95), max: q(1) }
}
function summarize({ frames, raf, longTasks }) {
  const intervals = raf.slice(1).map((t, i) => t - raf[i])
  const costs = frames.slice(1).map((f) => f.cost)
  return {
    ticks: frames.length,
    playbackMs: frames.at(-1).start + frames.at(-1).cost - frames[0].start,
    firstTickMs: frames[0].cost,
    solveMs: quantiles(costs),
    rafMs: quantiles(intervals),
    over33ms: intervals.filter((d) => d > 1000 / 30 + 0.25).length,
    over50ms: intervals.filter((d) => d > 50).length,
    longTasksMs: quantiles(longTasks.map((t) => t.duration)),
  }
}
function film(images, path) {
  const result = spawnSync(ffmpeg, [
    '-v', 'error', '-f', 'image2pipe', '-framerate', String(clipFps), '-vcodec', 'mjpeg',
    '-i', 'pipe:0', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '15', '-movflags', '+faststart', '-n', path,
  ], { input: Buffer.concat(images.map((s) => Buffer.from(s, 'base64'))), windowsHide: true })
  assert.equal(result.status, 0, String(result.stderr))
}
const server = await preview({
  root, configFile: false, build: { outDir },
  preview: { host: '127.0.0.1', port: Number(option('port') ?? 4187), open: false },
})
const origin = server.resolvedUrls.local[0]
const errors = [], blocked = [], results = [], movies = []
let browser, response, requests = 0, loads = 0
try {
  browser = await chromium.launch({
    headless: true, channel: process.env.BROWSER_CHANNEL || 'chrome',
    args: [
      '--disable-background-networking',
      ...(process.argv.includes('--software') ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
    ],
  })
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1, serviceWorkers: 'block' })
  await page.addInitScript(monitor)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.routeWebSocket('**/*', (socket) => socket.close())
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = request.url()
    if (url === origin + 'api/online/session') return route.fulfill({ json: {} })
    if (url === origin + 'mock/chat/completions' && response) {
      requests++
      return route.fulfill({ json: { choices: [{ message: { content: JSON.stringify(response) } }] } })
    }
    if (!url.startsWith(origin) || request.method() !== 'GET') {
      blocked.push(new URL(url).origin)
      return route.abort()
    }
    if (url === origin + model) {
      loads++
      return route.fulfill({ path: join(root, 'public', model), contentType: 'model/gltf-binary' })
    }
    return route.continue()
  })
  await page.goto(origin + 'demo/optimus-motion')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('配置大模型').click()
  await page.getByLabel('Base URL').fill(origin + 'mock')
  await page.getByLabel('模型名称').fill('offline')
  await button('应用设置').click()
  const input = page.getByLabel('对话输入')
  const renderer = await page.evaluate(() => {
    const gl = document.querySelector('.stage canvas').getContext('webgl2')
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)
  })
  const meta = {
    chrome: browser.version(), renderer, viewport, engine, sources,
    model: hash(await readFile(join(root, 'public', model))),
    inputs: hash(JSON.stringify(motions)), clipFps,
  }
  await save('environment', meta)
  assert.equal(loads, 1)
  await page.screenshot({ path: join(output, 'page.png') })
  for (const recording of video ? [false, true] : [false]) {
    for (const rate of [1, 0.5]) {
      for (const { index, label, actions } of motions) {
        const name = String(index).padStart(2, '0') + '-' + rate + 'x'
        await button('动画组合').click()
        await button('恢复站姿').click()
        await button('动画组合').click()
        await input.fill(label)
        await page.evaluate(([speed, fps]) => window.motionTest.start(speed, fps), [rate, recording ? clipFps : 0])
        const count = requests
        response = { reply: '执行。', actions }
        await input.press('Enter')
        await page.waitForFunction(() => window.motionTest.done || document.querySelector('[role="alert"]'),
          undefined, { timeout: recording ? 180000 : 30000 })
        await button('发送').waitFor()
        assert.equal(requests, count + 1)
        assert.deepEqual(await page.getByRole('alert').allTextContents(), [])
        assert.deepEqual(errors, [])
        // Let Chrome publish the last long-task entry before reading the trace.
        await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok()))))
        const trace = await page.evaluate(() => window.motionTest.read())
        const { images, ...timing } = trace
        if (recording) {
          assert.equal(images.length, timing.frames.length)
          film(images, join(output, name + '.mp4'))
          movies.push({ name, label, rate, frames: images.length })
          await save('movies', movies)
          console.log('movie', name, label, images.length)
        } else {
          const summary = summarize(timing)
          results.push({ name, label, rate, ...summary })
          await save(name, timing)
          await save('results', results)
          await page.screenshot({ path: join(output, name + '.png') })
          console.log('timing', name, label, summary.ticks, 'ticks', summary.over50ms, 'gaps >50ms')
        }
      }
    }
  }
  console.log({ output, requests, loads, errors, blocked })
} finally {
  await save('network', { requests, loads, errors, blocked })
  await browser?.close()
  await server.close()
}
