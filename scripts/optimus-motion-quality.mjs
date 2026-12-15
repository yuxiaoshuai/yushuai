// Offline, real GLB only. No API calls. Run once per --fps=30,60,120.
// --engine=<absolute snapshot of optimus/> preserves the original module URLs.
// --raw=poses.json.gz saves final transforms for deterministic --replay=poses.json.gz.
// --out=report.json writes the per-action data. Default stdout is the summary.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { cases, conversation } from './optimus-cases.mjs'

const base = new URL('../src/views/site/cases/screens/optimus/', import.meta.url)
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function loadEngine(directory) {
  const files = {}
  if (directory) {
    if (!isAbsolute(directory)) throw new Error('--engine requires an absolute path')
    const { registerHooks } = await import('node:module')
    registerHooks({
      load(url, context, nextLoad) {
        if (!url.startsWith(base.href) || !url.endsWith('.js')) return nextLoad(url, context)
        const file = decodeURIComponent(url.slice(base.href.length))
        const source = readFileSync(join(directory, file))
        files[file] = hash(source)
        return { format: 'module', source, shortCircuit: true }
      },
    })
  }
  const modules = await Promise.all(
    ['motion', 'timeline', 'motionValidator', 'supportSolver'].map((name) =>
      import(new URL(name + '.js', base)),
    ),
  )
  if (directory && !files['motion.js']) throw new Error('Engine was loaded before --engine')
  return Object.assign({ files }, ...modules)
}

const candidates = [
  'seat',
  ...['left_', 'right_'].flatMap((side) =>
    ['foot', 'heel', 'toe', 'knee', 'palm'].map((part) => side + part),
  ),
]
const downward = new Vector3(0, -1, 0)

// A low shell is a witness of ground contact only, never proof of support.
// Scan the actual rigid skin for simultaneous touches, not just the global minimum.
function capture(rig, measureSupport, model, d) {
  const k = rig.kinematics
  k.update()
  const scratch = new Vector3()
  const q = [], p = [], floor = [], nearFloor = []
  for (const [name, { bone }] of rig.bones) {
    bone.quaternion.toArray(q, q.length)
    if (name === 'root') continue
    const y = k.supportPoint(name, downward, scratch).y - k.ground
    if (y <= 0.001) floor.push(name)
    if (y <= 0.002) nearFloor.push(name)
  }
  for (const name of model.endpoints) k.point(name, scratch).toArray(p, p.length)
  if (!q.every(Number.isFinite) || !p.every(Number.isFinite))
    throw new Error('Non-finite final transform')

  const contacts = d?.contacts ?? []
  const errors = d?.errors ?? []
  const locked = contacts.filter((c) => c.mode === 'lock')
  const load = contacts.filter((c) => c.load).map((c) => c.effector)
  const seatGoal = errors.find((e) => e.effector === 'seat')?.target
  const seat = seatGoal ?? locked.find((c) => c.effector === 'seat')?.target
    ?? d?.action.constraints?.seat
  // Old timelines expose a moving seated lock as a goal only. An approaching
  // support is not yet a scheduled load. Dropped terminal loads count as missing.
  const inferred = [...new Set([...load, ...(seatGoal ? ['seat'] : []), ...(d?.support.missing ?? [])])]
  const air = d?.support.airborne ?? false
  const planned = air ? [] : (d?.support.planned ?? inferred)
  // Test every patch explicitly. Auto-detection can collapse a grounded toe
  // and heel into the sole, which would misreport a planned toe as missing.
  const observed = measureSupport(rig, candidates, seat, false).active
  return {
    index: d?.index ?? -1,
    still: d?.action.type === 'wait' || d?.action.type === 'hold',
    q, p, air, floor, nearFloor, observed, planned, load,
    requested: d?.action.support ?? [],
    reportedMissing: d?.support.missing ?? [],
    locked: locked.map(({ effector, target }) => ({ effector, target })),
    penetrationM: d?.penetration ?? 0,
    errors,
  }
}

async function collect(fps, directory) {
  if (![30, 60, 120].includes(fps)) throw new Error('--fps must be 30, 60 or 120')
  const { createMotion, createTimeline, validatePlan, measureSupport, files } = await loadEngine(directory)
  const bytes = await readFile(new URL('../public/models/gltf/optimus-motion.glb', import.meta.url))
  const { scene, animations } = await new GLTFLoader()
    .setMeshoptDecoder(MeshoptDecoder)
    .parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
  const rig = createMotion(scene, animations[0])
  const model = {
    sha256: hash(bytes),
    heightM: rig.kinematics.height,
    bones: [...rig.bones.keys()],
    endpoints: [...rig.kinematics.landmarks.keys()].filter((id) =>
      /(^head_top|_palm|_tip|_toe|_foot|_heel)$/.test(id),
    ),
  }
  const inputs = [...cases, ...conversation].map(([label, actions]) => [label, actions])
  const runs = []
  let line
  for (const [i, [label, actions]] of inputs.entries()) {
    if (i <= cases.length) {
      rig.neutral()
      line = createTimeline(rig)
    }
    line.clear()
    const decoded = validatePlan({ reply: '离线结构化输入', actions })
    const frames = [capture(rig, measureSupport, model, line.diagnostics.current)]
    for (const action of decoded.actions) line.enqueue(action)
    const solveMs = []
    while (line.busy) {
      if (solveMs.length >= fps * 180) throw new Error(label + ' timed out')
      const start = performance.now()
      line.tick(1 / fps)
      solveMs.push(performance.now() - start)
      frames.push(capture(rig, measureSupport, model, line.diagnostics.current))
    }
    const keys = line.diagnostics.keys.filter(Boolean).map(({ index, action, errors, unmet }) =>
      ({ index, action, errors, unmet }),
    )
    if (!keys.length) throw new Error(label + ' has no key diagnostics')
    runs.push({ label, frames, keys, solveMs })
  }
  return { fps, model, files, inputSha256: hash(JSON.stringify(inputs)), runs }
}

function flag(name) {
  const prefix = '--' + name + '='
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length)
}

async function main() {
  const replay = flag('replay')
  if (replay && (flag('raw') || flag('engine'))) throw new Error('Choose capture or replay')
  const data = replay
    ? JSON.parse(gunzipSync(await readFile(replay)))
    : await collect(Number(flag('fps') ?? 60), flag('engine'))
  if (flag('raw')) await writeFile(flag('raw'), gzipSync(JSON.stringify(data), { level: 3 }))
  const { analyse } = await import('./optimus-quality-metrics.mjs')
  const report = analyse(data)
  const encode = (o) => JSON.stringify(o, (_, value) => {
    if (typeof value !== 'number') return value
    if (!Number.isFinite(value)) throw new Error('Non-finite quality metric')
    return Math.round(value * 1e8) / 1e8
  })
  if (flag('out')) await writeFile(flag('out'), encode(report) + '\n')
  console.log(encode(process.argv.includes('--json') ? report : report.summary))
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await main()
