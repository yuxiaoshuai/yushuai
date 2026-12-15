// Offline rig audit. Run with --mesh for the slower adjacent-shell triangle tests.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { Box3, MathUtils, Ray, Vector3 } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createCollisionSolver } from '../src/views/site/cases/screens/optimus/collision.js'
import { createMotion } from '../src/views/site/cases/screens/optimus/motion.js'
import { channels, zeroPose } from '../src/views/site/cases/screens/optimus/skeleton.js'

const bytes = await readFile(new URL('../public/models/gltf/optimus-motion.glb', import.meta.url))
const { scene, animations } = await new GLTFLoader()
  .setMeshoptDecoder(MeshoptDecoder)
  .parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
const rig = createMotion(scene, animations[0])
const collision = createCollisionSolver(rig)
const matrix = (name) => rig.bones.get(name).bone.matrixWorld
const position = (name) => new Vector3().setFromMatrixPosition(matrix(name))
const round = (v) => Math.round(v * 1000) / 1000
const mm = (v) => Math.round(v * 1000)
const rotations = channels.filter((r) => r.unit === '°' && r.bone !== 'root')
console.log({ bones: rig.bones.size, channels: channels.length, rotations: rotations.length })

// Sample the authored animation for comparison, never as a mechanical limit.
const clip = new Map(rotations.map((r) => [r.key, { low: Infinity, high: -Infinity }]))
for (let n = 0; n <= Math.ceil(animations[0].duration * 24); n++) {
  rig.sample('all', Math.min(animations[0].duration, n / 24))
  for (const r of rotations) {
    const range = clip.get(r.key)
    const value = rig.read(r)
    range.low = Math.min(range.low, value)
    range.high = Math.max(range.high, value)
  }
}
rig.neutral()
function axis(row) {
  return new Vector3()
    .setFromMatrixColumn(matrix(row.bone), 'xyz'.indexOf(row.axis))
    .normalize()
    .multiplyScalar(row.sign)
}

// Isolate each axis. A collision in this sweep can still be avoided by coordinating
// the other axes. The runtime capsules intentionally omit neighbouring hinge shells.
let samples = 0
const sweep = rotations.map((row) => {
  const { key, min, max } = row
  rig.articulate(zeroPose)
  const worldAxis = axis(row).toArray().map(round).join(' ')
  let raw = 0,
    corrected = 0
  const steps = Math.ceil((max - min) / 5)
  for (let i = 0; i <= steps; i++) {
    samples++
    const angle = min + ((max - min) * i) / steps
    const pose = { ...zeroPose, [key]: angle }
    const depth = collision.penetration(pose)
    assert.ok(Number.isFinite(depth), key)
    raw = Math.max(raw, depth)
    if (depth > 0) {
      collision.solve(pose)
      corrected = Math.max(corrected, collision.penetration(pose))
    }
    for (const r of rotations) assert.ok(pose[r.key] >= r.min && pose[r.key] <= r.max, r.key)
  }
  const { low, high } = clip.get(key)
  return {
    key,
    min,
    max,
    clipDeg: [low, high].join('…'),
    worldAxis,
    rawMm: round(raw * 1000),
    correctedMm: round(corrected * 1000),
  }
})
console.table(sweep)
console.log({
  samples,
  clipOutsideLimits: sweep
    .filter(({ key, min, max }) => {
      const { low, high } = clip.get(key)
      return low < min || high > max
    })
    .map(({ key }) => key),
  peakRawMm: Math.max(...sweep.map((r) => r.rawMm)),
  peakCorrectedMm: Math.max(...sweep.map((r) => r.correctedMm)),
})

// Project out the lateral offset of the mechanical links before testing whether
// a negative control value really reverses the direction of a hinge.
function flexion(row, angle) {
  rig.articulate({ ...zeroPose, [row.key]: angle })
  const side = row.bone.at(-1)
  const elbow = row.bone.startsWith('forearm')
  const hinge = position(row.bone)
  const normal = axis(row)
  const a = hinge
    .clone()
    .sub(position((elbow ? 'upper_arm' : 'thigh') + side))
    .projectOnPlane(normal)
  const b = position((elbow ? 'hand' : 'foot') + side)
    .sub(hinge)
    .projectOnPlane(normal)
  return round(Math.atan2(a.clone().cross(b).dot(normal), a.dot(b)) * MathUtils.RAD2DEG)
}
console.table(
  rotations
    .filter((r) => /^(forearm|shin)[LR]$/.test(r.bone))
    .map((r) => {
      const minDeg = flexion(r, r.min),
        bindDeg = flexion(r, 0),
        maxDeg = flexion(r, r.max)
      assert.ok(0 <= minDeg && minDeg < bindDeg && bindDeg < maxDeg && maxDeg < 180, r.key)
      return { key: r.key, minDeg, bindDeg, maxDeg }
    }),
)

if (process.argv.includes('--mesh')) {
  const shells = extractShells()
  const rows = []
  for (const r of rotations) {
    if (/\d/.test(r.bone)) continue
    const parent = rig.parents[r.bone]
    if (!shells.has(parent)) continue
    // The elbow pivot housing and the long forearm sleeve are separate meshes.
    const parts = [r.bone]
    if (/^forearm[LR]$/.test(r.bone)) parts.push('forearm_roll' + r.bone.at(-1))
    for (const child of parts) {
      const measure = (angle) => {
        rig.articulate({ ...zeroPose, [r.key]: angle })
        return intersectionRadius(shells.get(parent), shells.get(child), position(r.bone))
      }
      rows.push({
        key: r.key,
        parent,
        child,
        bindMm: measure(0),
        minMm: measure(r.min),
        maxMm: measure(r.max),
      })
    }
  }
  console.log(
    'Distance from joint pivot to farthest triangle crossing in mm (not penetration depth)',
  )
  console.table(rows)
}

// Convert fully rigid triangles into local coordinates once. Adjacent shells
// may already touch in bind pose, so compare each endpoint to its own baseline.
function extractShells() {
  const shells = new Map()
  scene.traverse((mesh) => {
    if (!mesh.isSkinnedMesh) return
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes
    const { bones, boneInverses } = mesh.skeleton
    const vertices = []
    for (let i = 0; i < position.count; i++) {
      assert.equal(skinWeight.getX(i), 1)
      const id = skinIndex.getX(i)
      const name = bones[id].name.replaceAll('.', '')
      if (!shells.has(name)) shells.set(name, { name, points: [], triangles: [] })
      const local = new Vector3()
        .fromBufferAttribute(position, i)
        .applyMatrix4(mesh.bindMatrix)
        .applyMatrix4(boneInverses[id])
      const world = new Vector3()
      shells.get(name).points.push({ local, world })
      vertices.push({ name, world })
    }
    const index = mesh.geometry.index
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => vertices[index.getX(i + j)])
      assert.ok(a.name === b.name && b.name === c.name)
      shells.get(a.name).triangles.push([a.world, b.world, c.world])
    }
  })
  return shells
}

function intersectionRadius(a, b, pivot) {
  for (const shell of [a, b]) {
    const transform = matrix(shell.name)
    for (const { local, world } of shell.points) world.copy(local).applyMatrix4(transform)
  }
  const cells = new Map(),
    box = new Box3()
  const ray = new Ray(),
    hit = new Vector3()
  let farthest = 0
  // Hash triangle bounds into 1/64 m cells before intersecting finite edges.
  function visit(triangle, run) {
    const { min, max } = box.setFromPoints(triangle)
    min.multiplyScalar(64).floor()
    max.multiplyScalar(64).floor()
    for (let x = min.x; x <= max.x; x++)
      for (let y = min.y; y <= max.y; y++)
        for (let z = min.z; z <= max.z; z++) run([x, y, z].join(','))
  }
  function edges(t, other) {
    for (let i = 0; i < 3; i++) {
      const from = t[i],
        to = t[(i + 1) % 3]
      ray.origin.copy(from)
      ray.direction.subVectors(to, from).normalize()
      if (
        ray.intersectTriangle(other[0], other[1], other[2], false, hit) &&
        from.distanceToSquared(hit) <= from.distanceToSquared(to)
      )
        farthest = Math.max(farthest, hit.distanceToSquared(pivot))
    }
  }
  for (const t of a.triangles)
    visit(t, (key) => {
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key).push(t)
    })
  for (const t of b.triangles) {
    const checked = new Set()
    visit(t, (key) => {
      for (const other of cells.get(key) ?? []) {
        if (checked.has(other)) continue
        checked.add(other)
        edges(t, other)
        edges(other, t)
      }
    })
  }
  return mm(Math.sqrt(farthest))
}
