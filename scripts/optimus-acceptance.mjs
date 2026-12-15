// Offline acceptance probes, never imported by the application.
// node scripts/optimus-acceptance.mjs [--fps=60] [--json]
// Structured stand-ins for hypothetical model responses. The labels are for
// reporting only. Geometry witnesses are measurements, not intent judgements.
import { readFile } from 'node:fs/promises'
import { Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createMotion } from '../src/views/site/cases/screens/optimus/motion.js'
import { channels, rootAxes } from '../src/views/site/cases/screens/optimus/skeleton.js'
import { createTimeline } from '../src/views/site/cases/screens/optimus/timeline.js'
import { validatePlan } from '../src/views/site/cases/screens/optimus/motionValidator.js'
import { cases, conversation, palms } from './optimus-cases.mjs'

const fps = Number(process.argv.find((arg) => arg.startsWith('--fps='))?.slice(6) ?? 60)
if (!Number.isInteger(fps) || fps < 15 || fps > 240) throw new RangeError('fps 应为 15–240 的整数')
const json = process.argv.includes('--json')
const timing = { planning: [], playback: [] }
function quantiles(samples) {
  const sorted = samples.toSorted((a, b) => a - b)
  return {
    count: sorted.length,
    median: sorted[Math.floor(sorted.length / 2)],
    p95: sorted[Math.floor(sorted.length * 0.95)],
    peak: sorted.at(-1),
  }
}

const bytes = await readFile(new URL('../public/models/gltf/optimus-motion.glb', import.meta.url))
const { scene, animations } = await new GLTFLoader()
  .setMeshoptDecoder(MeshoptDecoder)
  .parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
const rig = createMotion(scene, animations[0])
const k = rig.kinematics
const snapshot = () =>
  Object.fromEntries(Array.from(k.landmarks.keys(), (name) => [name, k.point(name)]))
const max = (list, project) => (list.length ? Math.max(...list.map(project)) : null)
const round = (_, v) => (typeof v === 'number' ? Math.round(v * 100000) / 100000 : v)

function measure(line, [label, actions, observe]) {
  const decoded = validatePlan({ reply: '离线结构化输入', actions })
  line.clear()
  k.update()
  const start = snapshot()
  const ctx = {
    k,
    start,
    p: snapshot(),
    final: rig.currentFrame(),
    peak: 0,
    rotation: Object.fromEntries(rootAxes.map((axis) => [axis, 0])),
    headLow: Infinity,
    rightDrift: 0,
    maxStepM: 0,
    waveX: [],
    handFrames: 0,
  }
  const outOfRange = new Set()
  const atLimit = new Set()
  const missing = new Set()
  let samples = 0,
    maxStepDeg = 0,
    maxStepChannel = '',
    penetrationM = 0
  let supportGapM = 0,
    unsupported = 0,
    headFloor = 0,
    slipM = 0,
    valid = true
  const next = new Vector3()
  for (const action of decoded.actions) line.enqueue(action)
  while (line.busy) {
    if (++samples > 180 * fps) throw new Error(label + ' 超时')
    const then = performance.now()
    line.tick(1 / fps)
    timing[samples === 1 ? 'planning' : 'playback'].push(performance.now() - then)
    const d = line.diagnostics.current
    const current = rig.currentFrame()
    for (const { key, min, max, unit } of channels) {
      const v = current[key]
      valid &&= Number.isFinite(v)
      if (v < min - 1e-6 || v > max + 1e-6) outOfRange.add(key)
      if (unit !== '°') continue
      let delta = v - ctx.final[key]
      if (rootAxes.includes(key)) {
        delta -= 360 * Math.round(delta / 360)
        ctx.rotation[key] += delta
      }
      if (Math.abs(delta) > maxStepDeg) {
        maxStepDeg = Math.abs(delta)
        maxStepChannel = key
      }
    }
    ctx.final = current
    for (const [name, last] of Object.entries(ctx.p)) {
      k.point(name, next)
      valid &&= Number.isFinite(next.lengthSq())
      ctx.maxStepM = Math.max(ctx.maxStepM, next.distanceTo(last))
      last.copy(next)
    }
    const { right_palm: right, head_top: top } = ctx.p
    ctx.rightDrift = Math.max(ctx.rightDrift, right.distanceTo(start.right_palm))
    if (right.y > 1.43) ctx.waveX.push(right.x)
    ctx.headLow = Math.min(ctx.headLow, top.y)
    ctx.peak = Math.max(ctx.peak, current['root:ty'])
    if (k.bottom('head_top') <= k.ground + 0.002) headFloor++
    penetrationM = Math.max(penetrationM, d.penetration)
    supportGapM = Math.max(supportGapM, d.support.error)
    if (d.support.unsupported) unsupported++
    if (d.support.active.some((id) => palms.includes(id))) ctx.handFrames++
    for (const name of d.support.missing) missing.add(name)
    for (const key of d.limits) atLimit.add(key)
    for (const e of d.errors) {
      valid &&= [e.position, e.angle, e.slip].every(Number.isFinite)
      slipM = Math.max(slipM, e.slip)
    }
  }

  const stages = line.diagnostics.keys.filter(Boolean)
  if (!stages.length) throw new Error(label + ' 缺少关键帧诊断')
  const errors = stages.flatMap((d) => d.errors)
  ctx.chest = stages.map((d) => d.points.chest[1])
  valid &&= [maxStepDeg, ctx.maxStepM, penetrationM, supportGapM, slipM].every(Number.isFinite)
  valid &&= errors.every((e) => [e.position, e.angle, e.slip].every(Number.isFinite))
  const measurements = {
    label,
    samples,
    finite: valid,
    outOfRange: [...outOfRange],
    atLimit: [...atLimit],
    maxStepDeg,
    maxStepChannel,
    maxLandmarkStepM: ctx.maxStepM,
    maxPenetrationM: penetrationM,
    maxKeyTargetM: max(errors, (e) => e.position),
    maxKeyAngleDeg: max(errors, (e) => e.angle),
    maxSlipM: slipM,
    maxSupportGapM: supportGapM,
    unsupportedFrames: unsupported,
    headFloorFrames: headFloor,
    missing: [...missing],
    unmet: [...new Set(stages.flatMap((d) => d.unmet))],
    geometry: observe(ctx),
    stages: stages.map(({ index, support, unmet, errors }) => ({
      index,
      active: support.active,
      missing: support.missing,
      unmet,
      errors,
    })),
  }
  return measurements
}

const results = cases.map((entry) => {
  rig.neutral()
  return measure(createTimeline(rig), entry)
})
rig.neutral()
const line = createTimeline(rig)
for (const entry of conversation) results.push(measure(line, entry))

// Report approximations explicitly. Non-finite transforms and mechanical
// violations are structural failures. Residuals need geometric interpretation.
const structural = results.filter((r) => !r.finite || r.outOfRange.length)
if (structural.length) process.exitCode = 1
const summary = {
  firstTickMs: quantiles(timing.planning),
  playbackMs: quantiles(timing.playback),
  fps,
  count: results.length,
  structuralFailures: structural.map((r) => r.label),
  unmetAtKeys: results.filter((r) => r.unmet.length).length,
  unsupportedDuringPlayback: results.filter((r) => r.unsupportedFrames).length,
  headFloorDuringPlayback: results.filter((r) => r.headFloorFrames).length,
  penetrationOver1mm: results.filter((r) => r.maxPenetrationM > 0.001).length,
}
if (json) console.log(JSON.stringify({ summary, results }, round))
else {
  console.log('离线结构化输入。距离单位为米，角度为度。null 表示没有目标。')
  for (const { stages, ...row } of results) console.log(JSON.stringify(row, round))
  console.log(JSON.stringify(summary))
}
