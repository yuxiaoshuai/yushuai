import { MathUtils, Vector3 } from 'three'
import { joints } from './skeleton.js'
import { worldAxis, radians } from './jointAxes.js'
import { measureSupport } from './supportSolver.js'

const { clamp } = MathUtils
const down = new Vector3(0, -1, 0)
const up = new Vector3(0, 1, 0)
const segments = ['thigh', 'shin', 'foot', 'toe'].flatMap((name) => [name + 'L', name + 'R'])
const lower = new Set(['pelvis', ...segments])
const rows = [...joints.values()].filter((r) => lower.has(r.bone))
const absolute = (g) =>
  Array.isArray(g.spec.target) && (!g.spec.space || g.spec.space === 'world')

// A trunk correction can put an unoccupied hand below the seat. Yield at
// the free shoulder/elbow using the actual offending vertex's height gradient.
function clearHands(rig, pose, seat, authored, apply) {
  const k = rig.kinematics
  const vertex = new Vector3(),
    arm = new Vector3(),
    axis = new Vector3()
  for (let pass = 0; pass < 8; pass++) {
    apply()
    const gap = k.bottom('seat') - seat.y
    if (gap < 0.001) break
    const { bone, local } = k.lowest
    vertex.copy(local).applyMatrix4(bone.matrixWorld)
    const terms = []
    let norm = 0.001
    for (let b = bone; b?.isBone; b = b.parent) {
      const name = b.name.replaceAll('.', '')
      if (!/^(upper_arm|forearm)[LR]$/.test(name)) continue
      for (const id of ['x', 'z']) {
        const row = joints.get(name + ':' + id)
        if (!row || Object.hasOwn(authored, row.key)) continue
        worldAxis(row, b, pose, axis)
        const gradient = arm.setFromMatrixPosition(b.matrixWorld).sub(vertex).cross(axis).y
        terms.push({ row, gradient })
        norm += gradient ** 2
      }
    }
    if (!terms.length) break
    for (const { row, gradient } of terms) {
      const step = clamp(((gap + 0.005) * gradient) / norm, -0.28, 0.28)
      pose[row.key] = clamp(pose[row.key] + step / radians, row.min, row.max)
    }
  }
}

function rebalance(rig, pose, seat, options) {
  const { authored = {}, upright, balance = 1, apply } = options
  if (!upright && !balance) return
  const chest = rig.bones.get('chest').bone.matrixWorld
  const y = new Vector3().setFromMatrixColumn(chest, 1).normalize()
  const rotation = new Vector3().crossVectors(y, up).normalize()
  // As the pelvis rolls to clear the floor, share more of its tilt with
  // the free trunk. Leave slack at the spine limits for the reach solve.
  const tilt = y.angleTo(up)
  const correction = MathUtils.lerp(0.7, 0.88, MathUtils.smoothstep(tilt, 0.15, 0.6))
  rotation.multiplyScalar(tilt * (upright ?? correction * balance))
  const axis = new Vector3()
  for (const key of ['spine:x', 'spine:z', 'chest:x', 'chest:z']) {
    if (Object.hasOwn(authored, key)) continue
    const row = joints.get(key)
    worldAxis(row, rig.bones.get(row.bone).bone, pose, axis)
    pose[key] = clamp(pose[key] + (0.5 * rotation.dot(axis)) / radians, row.min, row.max)
  }
  clearHands(rig, pose, seat, authored, apply)
}

// Bounded keyframe fallback. Express each world target relative to the
// weight-bearing seat, eliminating root translation from the normal system.
// Treat every lower shell as a separate floor inequality. This avoids
// alternating between competing "lowest" vertices on the two legs.
export function refineLowerBody(rig, pose, goals, options, collision) {
  const k = rig.kinematics
  const seatGoal = goals.find((g) => g.effector === 'seat' && g.spec.load && absolute(g))
  const legs = goals.filter(
    (g) => absolute(g) && segments.includes(k.landmarks.get(g.effector).bone),
  )
  if (!seatGoal || !legs.length || legs.every((g) => g.error().satisfied)) return null
  const others = goals.filter((g) => g !== seatGoal && !legs.includes(g))
  const protectedGoals = others.filter((g) => g.error().satisfied)
  const seat = seatGoal.resolve().position.clone()
  const original = { ...pose }
  const authored = options.authored ?? {}
  const vars = rows.map((row, i) => ({
    row,
    i,
    bone: rig.bones.get(row.bone).bone,
    axis: new Vector3(),
    pivot: new Vector3(),
    anchorRate: new Vector3(),
    keep: Object.hasOwn(authored, row.key) ? 0.0004 : 0.0001,
  }))
  const active = new Map(vars.map((v) => [v.row.key, v]))
  function chain(bone) {
    const path = new Set()
    for (let id = bone; id && id !== 'root'; id = rig.parents[id]) path.add(id)
    return vars.filter((v) => path.has(v.row.bone))
  }
  const tasks = legs.map((g) => ({ g, axes: chain(k.landmarks.get(g.effector).bone) }))
  const patches = segments.map((bone) => ({ bone, axes: chain(bone) }))
  const pelvis = chain('pelvis')
  const n = vars.length
  const matrix = new Float64Array(n * n),
    rhs = new Float64Array(n),
    gradient = new Float64Array(n),
    delta = new Float64Array(n)
  const anchor = new Vector3(),
    surface = new Vector3(),
    tmp = new Vector3(),
    point = new Vector3(),
    error = new Vector3()
  let score,
    damping = 0.02
  function add(residual, weight) {
    score += residual ** 2 * weight
    for (let i = 0; i < n; i++) {
      if (!gradient[i]) continue
      const w = weight * gradient[i]
      rhs[i] += w * residual
      for (let j = 0; j < n; j++) matrix[i * n + j] += w * gradient[j]
    }
  }
  function avoid(terms, p, normal, depth) {
    gradient.fill(0)
    for (const term of terms) {
      const v = active.get(term.v.row.key)
      if (v) gradient[v.i] = term.sign * tmp.subVectors(p, v.pivot).cross(normal).dot(v.axis)
    }
    add(depth, 16)
  }
  function orient(axes, direction, weight) {
    for (const a of ['x', 'y', 'z']) {
      gradient.fill(0)
      for (const v of axes) gradient[v.i] = tmp.crossVectors(v.axis, point)[a]
      add(direction[a] - point[a], weight)
    }
  }
  function evaluate() {
    score = 0
    matrix.fill(0)
    rhs.fill(0)
    rig.articulate(pose)
    k.supportPoint('pelvis', down, surface)
    k.point('seat', anchor)
    for (const v of vars) {
      const { row, bone, pivot, axis, anchorRate, i, keep } = v
      const value = pose[row.key]
      pivot.setFromMatrixPosition(bone.matrixWorld)
      worldAxis(row, bone, pose, axis)
      if (row.bone === 'pelvis') {
        anchorRate.subVectors(anchor, pivot).crossVectors(axis, anchorRate)
        anchorRate.y = tmp.subVectors(surface, pivot).crossVectors(axis, tmp).y
      }
      v.lo = Math.max((row.min - value) * radians, -0.22)
      v.hi = Math.min((row.max - value) * radians, 0.22)
      const change = (original[row.key] - value) * radians
      matrix[i * n + i] = damping ** 2 + keep
      rhs[i] = keep * change
      score += keep * change ** 2
    }
    // X/Z are anchored to a marker. Only Y follows the lowest shell vertex.
    anchor.y = surface.y
    k.normal('seat', point)
    orient(pelvis, down, 0.03 * (options.balance ?? 1))
    for (const { g, axes } of tasks) {
      const { effector, position, weight, direction } = g.resolve()
      k.point(effector, point)
      error.subVectors(position, point).add(anchor).sub(seat)
      // Huber loss limits leverage from a distant, unreachable target.
      const length = error.length()
      const limit = k.height * 0.1
      const influence = length > limit ? limit / length : 1
      if (length > limit) score += weight * limit * (length - limit)
      for (const a of ['x', 'y', 'z']) {
        gradient.fill(0)
        for (const v of axes)
          gradient[v.i] =
            tmp.subVectors(point, v.pivot).crossVectors(v.axis, tmp)[a] - v.anchorRate[a]
        add(error[a], weight * influence)
      }
      if (direction) {
        k.normal(effector, point)
        orient(axes, direction, 0.025 * weight)
      }
    }
    for (const { bone, axes } of patches) {
      k.supportPoint(bone, down, point)
      const gap = k.ground + anchor.y - seat.y - point.y
      if (gap <= 0) continue
      gradient.fill(0)
      for (const v of axes)
        gradient[v.i] =
          tmp.subVectors(point, v.pivot).crossVectors(v.axis, tmp).y - v.anchorRate.y
      add(gap, 3 * seatGoal.weight)
    }
    collision.constraints(avoid)
    return score
  }
  function cost(depth) {
    let total = depth ** 2 * 1000
    for (const goal of goals) {
      const e = goal.error()
      total += goal.weight * (e.position ** 2 + (e.angle * 0.0027) ** 2)
    }
    return total
  }
  const before = cost(collision.constraints(() => {}))
  const selected = { ...pose }
  let iterations = 0
  let best = evaluate()
  // Projected Gauss-Seidel respects the box bounds inside each coupled
  // update. Backtrack across contact changes without changing the anchors.
  while (iterations < 22 && best > 1e-6 && damping < 0.6) {
    iterations++
    delta.fill(0)
    for (let pass = 0; pass < 16; pass++) {
      for (const { i, lo, hi } of vars) {
        let residual = rhs[i]
        for (let j = 0; j < n; j++) residual -= matrix[i * n + j] * delta[j]
        delta[i] = clamp(delta[i] + residual / matrix[i * n + i], lo, hi)
      }
    }
    let accepted = false
    for (let scale = 1; scale > 0.055; scale *= 0.4) {
      for (const { row, i } of vars)
        pose[row.key] = clamp(
          selected[row.key] + (delta[i] * scale) / radians,
          row.min,
          row.max,
        )
      if (evaluate() < best) {
        best = score
        Object.assign(selected, pose)
        damping = Math.max(0.01, damping * 0.8)
        accepted = true
        break
      }
    }
    if (!accepted) {
      Object.assign(pose, selected)
      damping *= 2
      evaluate()
    }
  }
  options.apply()
  tmp.subVectors(seat, k.contact('seat', anchor))
  for (const axis of ['x', 'z']) {
    const row = joints.get('root:t' + axis)
    pose[row.key] = clamp(pose[row.key] + tmp[axis], row.min, row.max)
  }
  options.apply()
  rebalance(rig, pose, seat, options)
  // Moving the pelvis may shift hand targets. Re-project the arms alone
  // while keeping solved lower-body angles and the original lock weights.
  const arms = others.filter((g) => {
    for (let id = k.landmarks.get(g.effector).bone; id; id = rig.parents[id])
      if (id.startsWith('upper_arm')) return true
    return false
  })
  let depth
  for (let pass = 0; pass < 2; pass++) {
    if (pass) clearHands(rig, pose, seat, authored, options.apply)
    if (arms.length)
      iterations += options.ik.solve(pose, arms, {
        localOnly: true,
        apply: options.apply,
        authored,
        iterations: pass ? 8 : 12,
      })
    depth = collision.solve(pose)
    options.apply()
    if (!arms.length || seatGoal.error().satisfied) break
  }
  const contact = measureSupport(rig, ['seat'], seat.toArray())
  if (
    depth <= 0.001 &&
    seatGoal.error().satisfied &&
    !contact.unsupported &&
    protectedGoals.every((g) => g.error().satisfied) &&
    cost(depth) < before
  )
    return { depth, iterations }
  Object.assign(pose, original)
  options.apply()
  return null
}
