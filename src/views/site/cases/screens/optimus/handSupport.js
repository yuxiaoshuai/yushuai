import { MathUtils, Vector3 } from 'three'
import { levelDigits } from './fingers.js'
import { cholesky } from './ikSolver.js'
import { radians, worldAxis } from './jointAxes.js'
import { massPoints } from './physics.js'
import { byBone, joints } from './skeleton.js'
import { measureSupport } from './supportSolver.js'

// The wrist shell projects beyond the palm centre. Find the normal of a
// supporting plane which brings the palm closer while limiting the tilt.
// Minimise squared clearance + squared rim travel, using the measured wrist
// lever. Free digits must stay behind that plane as the hand rocks onto it.
function preparePlane(rig, pose, effector, authored) {
  const k = rig.kinematics
  const { bone, local } = k.landmarks.get(effector)
  const point = k.point(effector)
  const face = k.normal(effector)
  const plane = face.clone()
  const edge = new Vector3()
  for (let i = 0; i < 4; i++) {
    k.supportPoint(bone, plane, edge).sub(point)
    const depth = edge.dot(plane)
    edge.addScaledVector(plane, -depth)
    plane
      .copy(face)
      .addScaledVector(edge, -depth / local.lengthSq())
      .normalize()
  }
  levelDigits(rig, pose, effector, authored, plane)
}

const down = new Vector3(0, -1, 0)
// Prefer true shell contact over fitting a recessed landmark exactly.
const shellGain = 3

// Project all contacts and the horizontal mass residual together. Share
// the vertical reaction across the loaded shells in the linearisation.
// A single lowest-vertex derivative would switch sides on every iteration.
// The acceptance check still uses actual grounded FK and the full mesh.
export function refineLoadedPose(rig, pose, config) {
  const { seed, goals, support, strength, options, collision, recover } = config
  let { depth } = config
  const k = rig.kinematics
  const { apply, authored = {} } = options
  const variables = new Map()
  const origin = new Vector3()
  const arm = new Vector3()
  function add(row) {
    if (!variables.has(row.key))
      variables.set(row.key, {
        row,
        bone: rig.bones.get(row.bone).bone,
        scale: row.unit === 'm' ? 1 : radians,
        cost: Object.hasOwn(authored, row.key) ? 8 : 1,
        pivot: new Vector3(),
        axis: new Vector3(),
      })
  }
  function ancestors(id) {
    const chain = new Set()
    for (; id && id !== 'root'; id = rig.parents[id]) chain.add(id)
    return chain
  }
  add(joints.get('root:tx'))
  add(joints.get('root:tz'))
  if (recover) {
    for (const id of ['spine', 'chest']) for (const row of byBone.get(id)) add(row)
  }
  const tasks = goals.map((goal) => {
    const { bone, local } = k.landmarks.get(goal.effector)
    const chain = ancestors(bone)
    for (const id of chain) {
      if (/0[123][LR]$/.test(id)) continue
      for (const row of byBone.get(id)) add(row)
    }
    const palm = goal.spec.load && goal.effector.endsWith('_palm')
    return {
      goal,
      chain,
      bone,
      palm,
      gain: Math.sqrt(goal.weight),
      lever: palm ? Math.SQRT2 * local.length() : 0.16,
      point: new Vector3(),
      normal: new Vector3(),
      shell: new Vector3(),
    }
  })
  const loads = tasks.filter((task) => task.goal.spec.load)
  if (!loads.length) return { depth, iterations: 0 }
  const hasPalms = loads.some((task) => task.palm)
  if (!recover && !hasPalms && (!strength || measureSupport(rig, support).error < 0.003))
    return { depth, iterations: 0 }
  const mass = massPoints(rig).map(({ id, m, w }) => ({ chain: ancestors(id), m, w }))
  const vars = [...variables.values()]
  const n = vars.length
  // Three position residuals, three normal residuals and shell height per
  // contact, followed by horizontal COM error and optional torso direction.
  const m = 7 * tasks.length + 2 + (recover ? 3 : 0)
  const upright = new Vector3()
  const base = new Float64Array(m)
  const jac = new Float64Array(m * n)
  const a = new Float64Array(n * n)
  const b = new Float64Array(n)
  const comGain = Math.sqrt(strength) * Math.min(...loads.map((h) => h.gain)) * 0.5
  function score(penetration) {
    const area = measureSupport(rig, support)
    let j = 0
    for (const { goal, bone, lever, gain, point, normal, shell } of tasks) {
      const { position, direction, effector } = goal.resolve()
      k.point(effector, point)
      k.normal(effector, normal)
      if (position) arm.subVectors(point, position).multiplyScalar(gain).toArray(base, j)
      if (direction)
        arm
          .subVectors(normal, direction)
          .multiplyScalar(gain * lever)
          .toArray(base, j + 3)
      if (goal.spec.load) {
        k.supportPoint(bone, down, shell)
        base[j + 6] = (shell.y - k.ground) * gain * shellGain
      }
      j += 7
    }
    base[j] = -area.shift.x * comGain
    base[j + 1] = -area.shift.z * comGain
    if (recover) {
      upright.setFromMatrixColumn(rig.bones.get('chest').bone.matrixWorld, 1).normalize()
      arm.copy(upright)
      arm.y -= 1
      arm.multiplyScalar(0.3 * strength).toArray(base, j + 2)
    }
    let value = 1000 * penetration ** 2 + area.missing.length
    for (const e of base) value += e * e
    return value
  }
  function column({ row, bone, scale, pivot, axis }, j) {
    pivot.setFromMatrixPosition(bone.matrixWorld)
    worldAxis(row, bone, pose, axis)
    const translation = scale === 1
    const rate = (point) => arm.subVectors(point, pivot).crossVectors(axis, arm)
    let floor = 0
    if (!translation) {
      for (const { chain, shell } of loads) if (chain.has(row.bone)) floor += rate(shell).y
      floor /= loads.length
    }
    for (const { goal, chain, point, normal, shell, gain, lever } of tasks) {
      const active = chain.has(row.bone)
      if (goal.position) {
        if (translation) arm.copy(axis)
        else if (active) rate(point)
        else arm.setScalar(0)
        arm.y -= floor
        arm.multiplyScalar(gain).toArray(jac, j)
      }
      if (goal.direction && active)
        arm
          .crossVectors(axis, normal)
          .multiplyScalar(gain * lever)
          .toArray(jac, j + 3)
      if (goal.spec.load) jac[j + 6] = ((active ? rate(shell).y : 0) - floor) * gain * shellGain
      j += 7
    }
    // Only the masses below a pivot in the hierarchy move about its axis.
    if (translation) arm.copy(axis)
    else {
      arm.setScalar(0)
      for (const link of mass)
        if (link.chain.has(row.bone))
          arm.addScaledVector(origin.fromArray(link.m, 12).sub(pivot), link.w)
      arm.crossVectors(axis, arm)
    }
    jac[j] = arm.x * comGain
    jac[j + 1] = arm.z * comGain
    // Use only the free torso to correct roll/pitch without specifying yaw.
    if (recover && (row.bone === 'spine' || row.bone === 'chest'))
      arm
        .crossVectors(axis, upright)
        .multiplyScalar(0.3 * strength)
        .toArray(jac, j + 2)
  }
  const saved = { ...pose }
  let best = score(depth)
  for (const { goal, palm } of loads) {
    if (palm) preparePlane(rig, pose, goal.effector, authored)
  }
  if (hasPalms) score(depth)
  let damping = 0.04
  let iterations = 0
  while (iterations < (recover ? 14 : 9)) {
    iterations++
    for (let i = 0; i < n; i++) column(vars[i], i * m)
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let dot = 0
        for (let l = 0; l < m; l++) dot += jac[i * m + l] * jac[j * m + l]
        a[i * n + j] = dot
      }
      b[i] = 0
      for (let l = 0; l < m; l++) b[i] -= jac[i * m + l] * base[l]
      const {
        row: { key, min, max },
        cost,
      } = vars[i]
      const blocked = b[i] > 0 ? pose[key] >= max : pose[key] <= min
      a[i * n + i] += blocked ? 1e6 : cost * damping ** 2
    }
    cholesky(a, b, n)
    let fraction = 0.88
    for (let i = 0; i < n; i++) {
      const limit = vars[i].scale === 1 ? 0.06 : recover ? 0.055 : 0.12
      fraction = Math.min(fraction, limit / (Math.abs(b[i]) || 1e-12))
    }
    for (let i = 0; i < n; i++) {
      const {
        row: { key, min, max },
        scale,
      } = vars[i]
      pose[key] = MathUtils.clamp(pose[key] + (b[i] * fraction) / scale, min, max)
    }
    const nextDepth = collision.solve(pose)
    apply()
    const value = score(nextDepth)
    if (
      value < best &&
      nextDepth <= Math.max(depth, 0.0005) &&
      k.bottom('head_top') > k.ground + 0.002
    ) {
      Object.assign(saved, pose)
      const settled = best - value < 1e-7
      best = value
      depth = nextDepth
      if (settled) break
      damping = Math.max(0.012, damping * 0.65)
    } else {
      Object.assign(pose, saved)
      apply()
      score(depth)
      damping *= 2
    }
    if (damping > 0.5) break
  }
  // A prior position-only retry can push a hinge into its stop. Try the
  // pre-balance branch once when the coupled solve stalled. Both candidates
  // must use the same grounded objective and physical contact tolerances.
  if (
    seed &&
    (goals.some((g) => !g.error().satisfied) || measureSupport(rig, support).error > 0.003)
  ) {
    Object.assign(pose, seed)
    const seedDepth = collision.solve(pose)
    apply()
    const alternative = refineLoadedPose(rig, pose, { ...config, seed: null, depth: seedDepth })
    iterations += alternative.iterations
    if (
      alternative.depth <= Math.max(depth, 0.0005) &&
      k.bottom('head_top') > k.ground + 0.002 &&
      score(alternative.depth) < best
    ) {
      depth = alternative.depth
    } else {
      Object.assign(pose, saved)
      apply()
    }
  }
  return { depth, iterations }
}
