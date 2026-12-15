// node scripts/optimus-browser-report.mjs BEFORE AFTER NEW_DIR [--video --ffmpeg=PATH --font=PATH]
// Aggregate actual browser traces. Optionally compare fixed-step WebGL movies
// without retiming either side, padding only after a clip has finished.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const [before, after, target] = process.argv.slice(2)
assert.ok(before && after && target, 'Provide BEFORE, AFTER and an unused output directory')
const option = (key) => process.argv.find((s) => s.startsWith('--' + key + '='))?.slice(key.length + 3)
const video = process.argv.includes('--video')
const ffmpeg = option('ffmpeg') ?? 'ffmpeg'
const font = resolve(option('font') ?? 'C:/Windows/Fonts/msyh.ttc').replaceAll('\\', '/').replace(':', '\\:')
const output = resolve(target)
const load = async (dir, name) => JSON.parse(await readFile(join(dir, name + '.json'), 'utf8'))
const a = await load(before, 'environment')
const b = await load(after, 'environment')
for (const key of ['chrome', 'renderer', 'model', 'inputs', 'viewport', 'clipFps'])
  assert.deepEqual(a[key], b[key], key + ' mismatch')
assert.equal(a.sources['scene.js'], b.sources['scene.js'], 'Camera or lighting code changed')
const inputs = await load(before, 'inputs')
assert.deepEqual(inputs, await load(after, 'inputs'))
for (const dir of [before, after]) {
  const network = await load(dir, 'network')
  assert.equal(network.loads, 1)
  assert.deepEqual(network.errors, [])
  assert.ok(network.requests >= inputs.length * (video ? 4 : 2))
}
await mkdir(output)

function quantiles(samples) {
  const sorted = samples.toSorted((x, y) => x - y)
  const q = (p) => sorted[Math.ceil(p * sorted.length) - 1] ?? null
  return { count: sorted.length, median: q(0.5), p95: q(0.95), max: q(1) }
}
async function stats(dir, runs) {
  const first = [], solve = [], intervals = [], tasks = [], stalls = []
  for (const run of runs) {
    const { frames, raf, longTasks } = await load(dir, run.name)
    assert.equal(raf.length, frames.length, run.name + ' timeline/RAF mismatch')
    first.push(frames[0].cost)
    solve.push(...frames.slice(1).map((f) => f.cost))
    tasks.push(...longTasks.map((t) => t.duration))
    for (let i = 1; i < raf.length; i++) {
      const ms = raf[i] - raf[i - 1]
      intervals.push(ms)
      if (ms > 50) {
        stalls.push({
          name: run.name, label: run.label, rate: run.rate, frame: i, ms,
          precedingTickMs: frames[i - 1].cost, followingTickMs: frames[i].cost,
        })
      }
    }
  }
  return {
    firstMs: quantiles(first), solveMs: quantiles(solve), rafMs: quantiles(intervals),
    longTasksMs: quantiles(tasks), stalls,
  }
}
const results = await load(before, 'results')
const updated = await load(after, 'results')
assert.equal(results.length, inputs.length * 2)
assert.deepEqual(results.map((r) => r.name), updated.map((r) => r.name))
const report = []
const line = (left, right, digits = 1) =>
  [left, right].map((v) => v === null ? '—' : v.toFixed(digits)).join(' → ')
const markdown = [
  '# Optimus 浏览器实测',
  '',
  'Chrome ' + a.chrome + ' · ' + a.renderer + ' · ' + a.viewport.width + ' × ' + a.viewport.height + ' · DPR 1。',
  '同一组输入经本地模型响应、对话校验、时间线到真实 GLB 绘制。0.5× 缩放场景时钟，保留动作定义和求解参数。每个动作每种速度各执行一次，左值为改前，右值为改后。',
  '',
  '首帧为首次 timeline.tick，含规划和首个采样。求解耗时为后续 tick，排除渲染。RAF 取实际播放相邻回调时间戳之差。长任务由 Chrome PerformanceObserver 记录。间隔超过 50 ms 记作一次可见卡顿线索。长间隔与长任务可能重叠。',
  '',
  '|动作|速率|首帧 ms|求解 P95 ms|求解峰值 ms|RAF P95 ms|RAF 峰值 ms|间隔 >50 ms|长任务数|最长任务 ms|',
  '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
]
for (const rate of [1, 0.5]) {
  const select = (data) => data.filter((r) => r.rate === rate)
  const prior = await stats(before, select(results))
  const current = await stats(after, select(updated))
  report.push({ rate, before: prior, after: current })
  const show = (name, x, y, gaps, next) => markdown.push([
    '', name, rate + '×', line(x.firstTickMs, y.firstTickMs),
    line(x.solveMs.p95, y.solveMs.p95), line(x.solveMs.max, y.solveMs.max),
    line(x.rafMs.p95, y.rafMs.p95), line(x.rafMs.max, y.rafMs.max), line(gaps, next, 0),
    line(x.longTasksMs.count, y.longTasksMs.count, 0), line(x.longTasksMs.max, y.longTasksMs.max, 0), '',
  ].join('|'))
  for (const row of select(results)) {
    const other = updated.find((r) => r.name === row.name)
    const title = video ? '[' + row.label + '](' + row.name + '.mp4)' : row.label
    show(title, row, other, row.over50ms, other.over50ms)
  }
  show('**合计，首帧取中位数**',
    { ...prior, firstTickMs: prior.firstMs.median }, { ...current, firstTickMs: current.firstMs.median },
    prior.stalls.length, current.stalls.length)
}
await writeFile(join(output, 'summary.json'), JSON.stringify(report, null, 2))

function run(args) {
  const result = spawnSync(ffmpeg, ['-v', 'error', '-n', ...args], { windowsHide: true, cwd: output })
  assert.equal(result.status, 0, String(result.stderr))
}
if (video) {
  const oldMovies = await load(before, 'movies')
  const newMovies = await load(after, 'movies')
  assert.equal(oldMovies.length, results.length)
  assert.equal(newMovies.length, results.length)
  const playlist = []
  const label = (text, x, y, size, color) =>
    "drawtext=fontfile='" + font + "':text='" + text + "':fontsize=" + size + ':x=' + x + ':y=' + y + ':fontcolor=' + color
  const codec = ['-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16']
  for (const row of oldMovies) {
    const other = newMovies.find((r) => r.name === row.name)
    assert.match(row.name, /^\d+-(1|0\.5)x$/)
    assert.equal(other.label, row.label)
    assert.equal(other.rate, row.rate)
    const fps = a.clipFps
    const length = Math.max(row.frames, other.frames)
    const time = (clip) => (clip.frames / fps).toFixed(2) + ' s'
    const title = row.label + '   ' + row.rate + '×'
    const filter = [
      'hstack=inputs=2', 'pad=1320:764:0:64:color=0x141f2e',
      'drawbox=x=659:y=64:w=2:h=660:color=0x263545:t=fill',
      label('优化前   ' + time(row), 26, 18, 22, '0xc9d6e4'),
      label(title, '(w-text_w)/2', 14, 26, 'white'),
      label('优化后   ' + time(other), 'w-text_w-26', 18, 22, '0x95f2d5'),
      label('Chrome WebGL   ·   固定时钟逐帧录制   ·   短片段结束后保持末帧', '(w-text_w)/2', 731, 16, '0xb7c4d5'),
      'tpad=stop_mode=clone:stop_duration=0.5',
    ].join(',')
    const file = row.name + '.mp4'
    run(['-i', resolve(before, file), '-i', resolve(after, file), '-filter_complex', filter, ...codec, file])
    playlist.push("file '" + file + "'")
    const selection = Array.from({ length: 6 }, (_, i) => 'eq(n,' + Math.floor((length - 1) * (i + 1) / 6) + ')').join('+')
    run(['-i', file, '-vf', "select='" + selection + "',scale=600:-2,tile=2x3",
      '-frames:v', '1', '-q:v', '2', row.name + '.jpg'])
  }
  await writeFile(join(output, 'clips.txt'), playlist.join('\n') + '\n')
  run(['-f', 'concat', '-i', 'clips.txt', '-c', 'copy', '-movflags', '+faststart', 'comparison.mp4'])
  markdown.push('', '[查看对比视频](comparison.mp4)',
    '', '视频独立录制。页面以固定时步推进，每秒输出 ' + a.clipFps + ' 帧，0.5× 每帧只推进一半时间。截取 WebGL 画布中央，透明区域合成统一背景。保留同一镜头与灯光，时间短的一侧结束后保持末帧。视频用于观察轨迹差异，实际掉帧请查上表。')
}
await writeFile(join(output, 'report.md'), markdown.join('\n') + '\n')
console.log({ output, runs: results.length, video })
