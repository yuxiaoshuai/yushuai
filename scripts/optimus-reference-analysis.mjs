// Offline reference measurements only. No animation data is imported by the player.
// node scripts/optimus-reference-analysis.mjs [--summary=report.json] [--trajectories=tracks.json]
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Box3, InterpolateDiscrete, MeshBasicMaterial, Quaternion, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { centerOfMass } from '../src/views/site/cases/screens/optimus/physics.js'

const sides = ['L', 'R']
const toDegrees = 180 / Math.PI
const sum = (arr) => arr.reduce((a, b) => a + b, 0)
const rms = (arr) => Math.sqrt(sum(arr.map((x) => x * x)) / arr.length)
const norm = ([x, y, z]) => Math.hypot(x, y, z)
const horizontal = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2])
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const delta = (a, b) => b.map((x, i) => x - a[i])
const adjacent = (arr, fn) => arr.slice(1).map((v, i) => fn(arr[i], v, i))
const midpoints = (times) => adjacent(times, (a, b) => (a + b) / 2)
const quantile = (sorted, p) => sorted[Math.floor((sorted.length - 1) * p)] ?? null

function stats(arr) {
  if (!arr.length) return null
  const sorted = [...arr].sort((a, b) => a - b)
  return { rms: rms(arr), p50: quantile(sorted, 0.5), p95: quantile(sorted, 0.95), peak: sorted.at(-1) }
}

function travel(points, height) {
  const axes = [0, 1, 2].map((i) => points.map((p) => p[i]))
  const min = axes.map((a) => Math.min(...a))
  const max = axes.map((a) => Math.max(...a))
  return {
    min, max, spanHeights: delta(min, max).map((x) => x / height),
    path: sum(adjacent(points, (a, b) => norm(delta(a, b)))),
    horizontalPath: sum(adjacent(points, horizontal)),
  }
}

function vectorDerivative(arr, times) {
  return adjacent(arr, (a, b, i) => delta(a, b).map((x) => x / (times[i + 1] - times[i])))
}

// Spatial angular velocity in a common basis (the parent for local rotations).
// q2 * inverse(q1) acts on parent-frame vectors. Never subtract Euler angles or
// differentiate speed magnitudes, which would discard changes of direction.
export function angularKinematics(raw, times) {
  if (raw.length !== times.length) throw new RangeError('Mismatched samples')
  const rotation = []
  const velocity = []
  const previous = new Quaternion()
  const current = new Quaternion()
  const step = new Quaternion()
  for (let i = 0; i < raw.length; i++) {
    current.fromArray(raw[i]).normalize()
    if (i && current.dot(previous) < 0)
      current.set(-current.x, -current.y, -current.z, -current.w)
    rotation.push(current.toArray())
    if (i) {
      const dt = times[i] - times[i - 1]
      if (!(dt > 0)) throw new RangeError('Non-increasing timestamps')
      step.copy(current).multiply(previous.invert()).normalize()
      const s = Math.hypot(step.x, step.y, step.z)
      const k = (s ? 2 * Math.atan2(s, step.w) / s : 2) * toDegrees / dt
      velocity.push([step.x * k, step.y * k, step.z * k])
    }
    previous.copy(current)
  }
  const velocityTime = midpoints(times)
  const acceleration = vectorDerivative(velocity, velocityTime)
  const jerk = vectorDerivative(acceleration, midpoints(velocityTime))
  return { rotation, velocity, acceleration, jerk }
}

// Adjacent angular displacements that continue in nearly the same direction.
// Require motion in at least one interval so an isolated stop is still counted.
function throughKeys(series) {
  const retained = [], passing = [], reversing = []
  const aligned = Math.cos(Math.PI / 6)
  for (const { velocity, threshold } of series) {
    for (let i = 1; i < velocity.length; i++) {
      const a = velocity[i - 1], b = velocity[i]
      const u = norm(a), v = norm(b)
      if (Math.max(u, v) >= threshold && dot(a, b) >= aligned * u * v)
        retained.push(Math.min(u, v) / Math.max(u, v))
      // A symmetric stop can have a speed ratio near one. Compare both
      // adjacent intervals against the next moving intervals on either side.
      if (i < 2 || i + 1 >= velocity.length) continue
      const left = velocity[i - 2], right = velocity[i + 1]
      const p = norm(left), q = norm(right)
      if (Math.min(p, q) < threshold) continue
      const direction = dot(left, right) / (p * q)
      if (direction >= aligned) passing.push((u + v) / (p + q))
      if (direction <= -aligned) reversing.push((u + v) / (p + q))
    }
  }
  function ratios(arr) {
    arr.sort((a, b) => a - b)
    return {
      keys: arr.length, p10: quantile(arr, 0.1), median: quantile(arr, 0.5),
      below20pct: arr.filter((x) => x < 0.2).length,
    }
  }
  return { ...ratios(retained), passWindow: ratios(passing), reverseWindow: ratios(reversing) }
}

// Fully observed velocity pulses. Exclude events truncated at clip boundaries.
function pulses(speed, threshold, times) {
  const bursts = []
  for (let i = 0; i < speed.length;) {
    if (speed[i] < threshold) {
      i++
      continue
    }
    const first = i
    let peak = i
    while (i < speed.length && speed[i] >= threshold) {
      if (speed[i] > speed[peak]) peak = i
      i++
    }
    if (!first || i === speed.length || i - first < 3) continue
    bursts.push({ start: times[first], peak: (times[peak] + times[peak + 1]) / 2, end: times[i] })
  }
  return bursts
}

function pulseSummary(bursts) {
  return {
    count: bursts.length,
    rise: stats(bursts.map((b) => b.peak - b.start)),
    fall: stats(bursts.map((b) => b.end - b.peak)),
    peakFraction: stats(bursts.map((b) => (b.peak - b.start) / (b.end - b.start))),
  }
}

// Positive lag means B follows A. Correlate centered speed envelopes on the
// actual overlapping interval. A clip with a constant joint has no phase lag.
function phase(a, b, times) {
  if (times.length < 4) return null
  const hz = (times.length - 1) / (times.at(-1) - times[0])
  const radius = Math.min(Math.round(0.3 * hz), Math.floor(times.length / 3))
  let best = null
  for (let shift = -radius; shift <= radius; shift++) {
    const first = Math.max(0, -shift), last = Math.min(a.length, b.length - shift)
    let x = 0, y = 0, xx = 0, yy = 0, xy = 0
    for (let i = first; i < last; i++) {
      const u = a[i], v = b[i + shift]
      x += u
      y += v
      xx += u * u
      yy += v * v
      xy += u * v
    }
    const n = last - first
    const vx = xx - x * x / n, vy = yy - y * y / n
    if (vx < 1e-6 || vy < 1e-6) continue
    const r = (xy - x * y / n) / Math.sqrt(vx * vy)
    if (!best || r > best.r)
      best = { r, lag: (times[first + shift] - times[first]), atLimit: Math.abs(shift) === radius }
  }
  return best
}

function cooperation(a, b, times) {
  let active = 0, overlap = 0, counter = 0, moving = 0
  for (let i = 0; i < a.speed.length; i++) {
    const dt = times[i + 1] - times[i]
    const first = a.speed[i] >= a.threshold, second = b.speed[i] >= b.threshold
    if (first || second) active += dt
    if (first && second) overlap += dt
    const parent = a.worldVelocity[i], relative = delta(parent, b.worldVelocity[i])
    if (norm(parent) > 5 && norm(relative) > 5) {
      moving += dt
      if (dot(parent, relative) < 0) counter += dt
    }
  }
  // Mutual nearest neighbors for each kind of event. A long pulse can
  // overlap several short ones, so do not extrapolate a peak match into
  // a match between very distant starts or stops.
  function lag(key) {
    const nearest = (events, t) => events.reduce((prev, e) =>
      Math.abs(e[key] - t) < Math.abs((prev?.[key] ?? Infinity) - t) ? e : prev, null)
    const matched = []
    for (const event of a.bursts) {
      const next = nearest(b.bursts, event[key])
      if (!next || Math.abs(next[key] - event[key]) > 0.30001) continue
      if (nearest(a.bursts, next[key]) === event) matched.push(next[key] - event[key])
    }
    return { matches: matched.length, median: quantile(matched.sort((a, b) => a - b), 0.5) }
  }
  return {
    phase: phase(a.speed, b.speed, times),
    eventLag: { onset: lag('start'), peak: lag('peak'), release: lag('end') },
    overlap: active ? overlap / active : null,
    rmsRatio: rms(a.speed) > 1e-4 ? rms(b.speed) / rms(a.speed) : null,
    counterFraction: moving ? counter / moving : null,
  }
}

// Names only identify equivalent anatomical locations for measuring distances,
// timing and the shared mass proxy. There is no map between animation tracks.
function anatomy(human) {
  const parts = { pelvis: 'Hips', spine: 'Spine', chest: 'Spine2', neck: 'Neck', head: 'Head' }
  if (human) parts.midBack = 'Spine1'
  for (const side of sides) {
    for (const [robot, mixamo] of Object.entries({
      clavicle: 'Shoulder', upper_arm: 'Arm', forearm: 'ForeArm', hand: 'Hand',
      thigh: 'UpLeg', shin: 'Leg', foot: 'Foot', toe: 'ToeBase',
    })) parts[robot + side] = (side === 'L' ? 'Left' : 'Right') + mixamo
  }
  return Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, human ? 'mixamorig' + v : k]))
}

function chains(human) {
  return [
    ['pelvis', 'spine', ...(human ? ['midBack'] : []), 'chest', 'neck', 'head'],
    ['pelvis', 'chest', 'head'],
    ['upper_armL', 'upper_armR'], ['thighL', 'thighR'],
    ...sides.flatMap((s) => [
      ['chest', 'clavicle' + s, 'upper_arm' + s, 'forearm' + s, 'hand' + s],
      ['pelvis', 'thigh' + s, 'shin' + s, 'foot' + s],
      ['upper_arm' + s, 'thigh' + s],
    ]),
  ]
}

// Pick patches from actual skinned sole vertices, without assuming bone axes
// or using the ankle origin as a floor contact. Follow the SAME material points
// through the clip so foot rolling does not mix the toe and heel trajectories.
function shoePatches(scene, rig, floor, height) {
  const patches = {}
  const v = new Vector3()
  for (const side of sides) {
    const ankle = rig.bones.get('foot' + side).bone.getWorldPosition(new Vector3())
    const toe = rig.bones.get('toe' + side).bone.getWorldPosition(new Vector3())
    const other = rig.bones.get('foot' + (side === 'L' ? 'R' : 'L')).bone.getWorldPosition(new Vector3())
    const forward = toe.sub(ankle).setY(0).normalize()
    const vertices = []
    scene.traverse((mesh) => {
      if (!mesh.isSkinnedMesh) return
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
        if (v.y > floor + 0.008 * height || v.distanceToSquared(ankle) >= v.distanceToSquared(other)) continue
        vertices.push({ mesh, i, along: v.sub(ankle).dot(forward) })
      }
    })
    vertices.sort((a, b) => a.along - b.along)
    if (vertices.length < 2) throw new Error('No sole samples for ' + side)
    const n = Math.ceil(vertices.length / 4)
    patches[side] = { heel: vertices.slice(0, n), toe: vertices.slice(-n) }
  }
  return patches
}

function patchCenter(vertices) {
  const center = new Vector3(), v = new Vector3()
  for (const { mesh, i } of vertices)
    center.add(mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld))
  return center.divideScalar(vertices.length).toArray()
}

function footSummary(sole, times, floor, height, com) {
  const cutoff = floor + height * 0.015
  const state = times.map((_, i) => sides.filter((s) =>
    Math.min(sole[s].toe[i][1], sole[s].heel[i][1]) <= cutoff,
  ).join('') || 'none')
  const duration = { L: 0, R: 0, LR: 0, none: 0 }
  let changes = 0, switches = 0, lastSingle, closer = 0
  const feet = {}
  const quiet = times.slice(1).map(() => '')
  const quietLimit = 0.1 * height
  for (const s of sides) {
    const { heel, toe } = sole[s]
    let path = 0, observed = 0, plants = 0
    const speeds = []
    for (let i = 0; i < times.length; i++) {
      if (!state[i].includes(s)) continue
      if (!i || !state[i - 1].includes(s)) {
        plants++
        continue
      }
      const low = (p) => Math.max(p[i - 1][1], p[i][1])
      const patch = low(heel) <= low(toe) ? heel : toe
      if (low(patch) > cutoff) continue
      const step = horizontal(patch[i], patch[i - 1])
      const dt = times[i] - times[i - 1]
      path += step
      observed += dt
      speeds.push(step / dt)
      if (norm(delta(patch[i - 1], patch[i])) / dt <= quietLimit) quiet[i - 1] += s
    }
    feet[s] = { plants, path, observed, slipSpeed: stats(speeds) }
  }
  for (let i = 0; i < times.length; i++) {
    const s = state[i]
    if (i && s !== state[i - 1]) changes++
    // Give each sample the interval out to its neighboring midpoints.
    const dt = ((times[i + 1] ?? times[i]) - (times[i - 1] ?? times[i])) / 2
    duration[s] += dt
    if (s !== 'L' && s !== 'R') continue
    if (lastSingle && s !== lastSingle) switches++
    lastSingle = s
    const distance = (side) => horizontal(com[i],
      sole[side].toe[i].map((x, axis) => (x + sole[side].heel[i][axis]) / 2))
    if (distance(s) < distance(s === 'L' ? 'R' : 'L')) closer += dt
  }
  const single = duration.L + duration.R
  const stable = { L: 0, R: 0, LR: 0, none: 0 }
  let stableSwitches = 0, prior
  quiet.forEach((s, i) => {
    stable[s || 'none'] += times[i + 1] - times[i]
    if (s !== 'L' && s !== 'R') return
    if (prior && s !== prior) stableSwitches++
    prior = s
  })
  return {
    state, quiet: quiet.map((s) => s || 'none'),
    summary: {
      cutoff, duration, changes, switches, closerToSupport: single ? closer / single : null, feet,
      quietLimit, stable, stableSwitches,
    },
  }
}

function describeTracks(clip, reference) {
  const groups = {}
  const identical = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
  let shared = 0
  for (const track of clip.tracks) {
    const ref = reference?.tracks.find((t) => t.name === track.name)
    if (ref && ref.getInterpolation() === track.getInterpolation() &&
        identical(ref.times, track.times) && identical(ref.values, track.values)) shared++
    const mode = track.getInterpolation() === InterpolateDiscrete ? 'STEP' : 'LINEAR'
    const group = [track.name.split('.').at(-1), mode, track.times.length].join(' ')
    groups[group] = (groups[group] || 0) + 1
  }
  return { groups, ...(reference && { identicalToSamba: shared }) }
}

function sampleClip(model, clip) {
  const { scene, bones, rig, patches } = model
  const tracks = clip.tracks.map((t) => {
    const [name, prop] = t.name.split('.')
    return { object: scene.getObjectByName(name), prop, sampler: t.createInterpolant(), track: t }
  })
  const boneTracks = tracks.filter((t) => t.object.isBone)
  const times = Array.from(boneTracks.reduce((prev, { track }) =>
    track.times.length > prev.length ? track.times : prev, []))
  const grid = new Set(times)
  if (boneTracks.some(({ track }) => track.times.some((t) => !grid.has(t))))
    throw new Error('Bone samples do not share a common time grid')
  const rootTracks = tracks.filter((t) => !t.object.isBone).map(({ track }) => ({
    name: track.name, times: Array.from(track.times), values: Array.from(track.values),
  }))
  const original = tracks.map(({ object, prop }) => object[prop].clone())
  const curves = Object.fromEntries(bones.map(({ name }) => [name, {
    localPosition: [], localRotation: [], localScale: [], worldPosition: [], worldRotation: [],
  }]))
  const com = []
  const sole = { L: { toe: [], heel: [] }, R: { toe: [], heel: [] } }
  const q = new Quaternion(), p = new Vector3(), scale = new Vector3()
  for (const time of times) {
    for (const { object, prop, sampler } of tracks) {
      object[prop].fromArray(sampler.evaluate(time))
      if (prop === 'quaternion') object[prop].normalize()
    }
    scene.updateMatrixWorld(true)
    com.push(centerOfMass(rig, p).toArray())
    for (const bone of bones) {
      const curve = curves[bone.name]
      curve.localPosition.push(bone.position.toArray())
      curve.localRotation.push(bone.quaternion.toArray())
      curve.localScale.push(bone.scale.toArray())
      bone.matrixWorld.decompose(p, q, scale)
      curve.worldPosition.push(p.toArray())
      curve.worldRotation.push(q.toArray())
    }
    for (const s of sides) {
      sole[s].toe.push(patchCenter(patches[s].toe))
      sole[s].heel.push(patchCenter(patches[s].heel))
    }
  }
  tracks.forEach(({ object, prop }, i) => object[prop].copy(original[i]))
  scene.updateMatrixWorld(true)
  const velocityTime = midpoints(times), accelerationTime = midpoints(velocityTime)
  return { times, velocityTime, accelerationTime, jerkTime: midpoints(accelerationTime), curves, com, sole, rootTracks }
}

function analyzeClip(model, clip, reference) {
  const { human, parts, height, floor, bind } = model
  const samples = sampleClip(model, clip)
  const { curves, times, com, sole } = samples
  const all = {}, joints = {}
  for (const [name, curve] of Object.entries(curves)) {
    const local = angularKinematics(curve.localRotation, times)
    const world = angularKinematics(curve.worldRotation, times)
    const speed = local.velocity.map(norm)
    const angularSpeed = stats(speed)
    const threshold = Math.max(5, angularSpeed.p95 * 0.15)
    const bursts = pulses(speed, threshold, times)
    all[name] = { speed, velocity: local.velocity, worldVelocity: world.velocity, threshold, bursts }
    const first = new Quaternion().fromArray(local.rotation[0])
    joints[name] = {
      initialAngleFromBind: first.angleTo(new Quaternion().fromArray(bind[name].rotation).normalize()) * toDegrees,
      world: travel(curve.worldPosition, height),
      angularSpeed, angularAcceleration: stats(local.acceleration.map(norm)), angularJerk: stats(local.jerk.map(norm)),
      threshold, pulses: pulseSummary(bursts), through: throughKeys([all[name]]),
    }
    Object.assign(curve, {
      localRotation: local.rotation, worldRotation: world.rotation,
      velocity: local.velocity, acceleration: local.acceleration, jerk: local.jerk, bursts,
    })
  }
  const pairs = {}
  for (const chain of chains(human)) {
    for (let i = 1; i < chain.length; i++) {
      const a = chain[i - 1], b = chain[i]
      pairs[a + '>' + b] = cooperation(all[parts[a]], all[parts[b]], times)
    }
  }
  const main = Object.values(parts).map((name) => all[name])
  const contact = footSummary(sole, times, floor, height, com)
  samples.contact = contact.state
  samples.quietContact = contact.quiet
  const summary = {
    duration: clip.duration, first: times[0], last: times.at(-1), samples: times.length,
    sampleHz: (times.length - 1) / (times.at(-1) - times[0]),
    tracks: describeTracks(clip, reference),
    com: travel(com, height), pelvis: joints[parts.pelvis].world, feet: contact.summary,
    pairs, pulses: pulseSummary(main.flatMap((s) => s.bursts)), through: throughKeys(main),
    joints,
  }
  return { samples, summary }
}

async function readModel(id) {
  const bytes = await readFile(new URL('../public/models/gltf/' + id + '.glb', import.meta.url))
  // Rendering textures would require a DOM. Keep geometry, skin, hierarchy and
  // all animation tracks, substituting only the unused rendering material.
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).register(() => ({
    name: 'offlineMaterial', loadMaterial: async () => new MeshBasicMaterial(),
  }))
  const { scene, animations } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '')
  scene.updateMatrixWorld(true)
  const bones = []
  scene.traverse((obj) => { if (obj.isBone) bones.push(obj) })
  const human = id === 'dancer'
  const parts = anatomy(human)
  const rig = { bones: new Map(Object.entries(parts).map(([key, name]) => [key, { bone: scene.getObjectByName(name) }])) }
  const box = new Box3().setFromObject(scene, true)
  const height = box.max.y - box.min.y, floor = box.min.y
  const bind = Object.fromEntries(bones.map((b) => [b.name, {
    parent: b.parent.name, position: b.position.toArray(), rotation: b.quaternion.toArray(),
    worldPosition: b.getWorldPosition(new Vector3()).toArray(),
    worldRotation: b.getWorldQuaternion(new Quaternion()).normalize().toArray(),
  }]))
  const chainLength = (ids) => sum(adjacent(ids, (a, b) =>
    norm(delta(bind[parts[a]].worldPosition, bind[parts[b]].worldPosition))))
  const patches = shoePatches(scene, rig, floor, height)
  const model = { scene, bones, animations, human, parts, rig, patches, height, floor, bind }
  const summary = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    boneCount: bones.length, parts, height, floor, bind,
    pelvisParentScale: rig.bones.get('pelvis').bone.parent.getWorldScale(new Vector3()).toArray(),
    arm: chainLength(['upper_armL', 'forearmL', 'handL']),
    leg: chainLength(['thighL', 'shinL', 'footL']),
    solePointsPerPatch: sides.map((s) => patches[s].heel.length),
    clips: {},
  }
  return { model, summary }
}

export async function analyzeReferences(includeTrajectories = false) {
  const summary = {}, trajectories = {}
  for (const id of ['dancer', 'optimus-motion']) {
    const { model, summary: metadata } = await readModel(id)
    summary[id] = metadata
    const samba = model.animations.find((c) => c.name === 'SambaDance')
    if (includeTrajectories) trajectories[id] = {}
    for (const clip of model.animations) {
      const result = analyzeClip(model, clip, clip === samba ? undefined : samba)
      metadata.clips[clip.name] = result.summary
      if (includeTrajectories) trajectories[id][clip.name] = result.samples
    }
  }
  return { summary, trajectories }
}

async function main(args) {
  const options = {}
  for (const arg of args) {
    const match = arg.match(/^--(summary|trajectories)=(.+\.json)$/i)
    if (!match) throw new Error('Expected --summary=file.json or --trajectories=file.json')
    options[match[1].toLowerCase()] = resolve(match[2])
  }
  if (options.summary && options.summary === options.trajectories) throw new Error('Choose distinct output files')
  const { summary, trajectories } = await analyzeReferences(Boolean(options.trajectories))
  if (options.summary) await writeFile(options.summary, JSON.stringify(summary, null, 2))
  if (options.trajectories) await writeFile(options.trajectories, JSON.stringify(trajectories))
  for (const [id, model] of Object.entries(summary)) {
    console.log(id, model.boneCount, 'bones, height', model.height.toFixed(4), 'm')
    console.table(Object.entries(model.clips).map(([clip, x]) => ({
      clip, samples: x.samples, Hz: +x.sampleHz.toFixed(2), seconds: +x.duration.toFixed(3),
      comPathM: +x.com.path.toFixed(3), pulses: x.pulses.count, supportSwitches: x.feet.switches,
      retained: x.through.median?.toFixed(3) ?? 'n/a',
    })))
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main(process.argv.slice(2))
