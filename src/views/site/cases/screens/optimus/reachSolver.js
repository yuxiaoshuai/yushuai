import { Vector3, MathUtils } from 'three'
import { byBone } from './skeleton.js'
import { worldAxis, radians } from './jointAxes.js'
import { cholesky } from './ikSolver.js'
import { centerOfMass, massPoints } from './physics.js'
import { measureSupport, project } from './supportSolver.js'

const down = new Vector3(0, -1, 0)
const { clamp } = MathUtils

// When a seated reach stalls, moving only the effector may never close the
// gap. Optimise both branches of the relative constraint together. The seat
// frame stays fixed, with the previous pose as the minimum-motion reference.
// This runs once per unresolved key, never in the playback loop.
export function refineReach(
  rig,
  pose,
  { initial, options, goals, collision, support, seat, depth, strength },
) {
  const k = rig.kinematics
  const targets = goals.filter((g) => !g.spec.load)
  const base = { ...pose }

  const at = (id) => rig.bones.get(id).bone
  const chains = new Map(),
    vars = []
  const weight = (id) =>
    /^(thigh|shin|foot|toe)/.test(id)
      ? 32
      : /^(chest|spine)/.test(id)
        ? 5
        : /^(clavicle|hand)/.test(id)
          ? 2
          : 1
  function axes(id) {
    if (!id || id === 'pelvis' || id === 'root') return []
    if (chains.has(id)) return chains.get(id)
    const rows = /0[123][LR]$/.test(id) ? [] : byBone.get(id)
    const list = [...axes(rig.parents[id])]
    for (const row of rows) {
      const v = {
        row,
        bone: at(id),
        index: vars.length,
        axis: new Vector3(),
        pivot: new Vector3(),
        d: new Vector3(),
        m: new Vector3(),
        mass: 0,
        weight: weight(id),
      }
      vars.push(v)
      list.push(v)
    }
    chains.set(id, list)
    return list
  }
  const tasks = targets.map((g) => {
    const ref = g.spec.space === 'bone' ? g.spec.target : k.landmarks.get(g.spec.target)?.bone
    const id = k.landmarks.get(g.effector).bone
    return { g, limb: axes(id), ref: axes(ref), refName: ref }
  })
  const legs = ['L', 'R'].filter((s) => chains.has('thigh' + s))
  const ends = legs
    .flatMap((s) => ['foot' + s, 'toe' + s])
    .map((id) => ({ id, rows: axes(id) }))
  const n = vars.length
  if (!n) return { iterations: 0, depth }
  const dofs = new Map(vars.map((v) => [v.row.key, v]))
  const masses = massPoints(rig).map(({ m, w, id }) => {
    let part = id
    while (part && !chains.has(part)) part = rig.parents[part]
    const rows = chains.get(part) ?? []
    for (const v of rows) v.mass += w
    return { m, w, rows }
  })
  const matrix = new Float64Array(n * n),
    rhs = new Float64Array(n),
    system = new Float64Array(n * n),
    step = new Float64Array(n)
  const tmp = new Vector3(),
    pos = new Vector3(),
    e = new Vector3(),
    ref = new Vector3(),
    com = new Vector3()
  let score, done
  function clear() {
    for (const v of vars) v.d.setScalar(0)
  }
  function add(rows, p, sign = 1) {
    for (const v of rows)
      v.d.addScaledVector(tmp.subVectors(p, v.pivot).crossVectors(v.axis, tmp), sign)
  }
  // Accumulate the lower triangle of JᵀWJ and the corresponding residual.
  function row(error, w) {
    score += w * error.lengthSq()
    for (const v of vars) {
      const i = v.index
      if (v.d.lengthSq() < 1e-15) continue
      rhs[i] += w * v.d.dot(error)
      for (let j = 0; j <= i; j++) matrix[i * n + j] += w * v.d.dot(vars[j].d)
    }
  }
  function avoid(terms, p, normal, distance) {
    clear()
    for (const { v, sign } of terms) {
      const local = dofs.get(v.row.key)
      if (local) local.d.x = sign * tmp.subVectors(p, local.pivot).cross(normal).dot(local.axis)
    }
    if (distance > 0.00035) done = false
    row(e.set(distance + 0.0003, 0, 0), 15)
  }
  Object.assign(pose, initial)
  options.apply()
  const area = measureSupport(rig, support, seat, false)
  const sides = new Vector3(1, 0, 0).transformDirection(at('pelvis').matrixWorld)
  const span = tmp.subVectors(k.point('left_knee', pos), k.point('right_knee', ref)).dot(sides)

  const bias = new Float64Array(n)

  function evaluate(positionGain) {
    options.apply()
    score = 0
    done = true
    matrix.fill(0)
    rhs.fill(0)
    for (const v of vars) {
      v.pivot.setFromMatrixPosition(v.bone.matrixWorld)
      worldAxis(v.row, v.bone, pose, v.axis)
      v.m.setScalar(0)
      const i = v.index
      const err = (initial[v.row.key] - pose[v.row.key]) * radians
      matrix[i * n + i] += bias[i]
      rhs[i] += bias[i] * err
      score += bias[i] * err * err
    }
    for (const { g, limb, ref: targetAxes, refName } of tasks) {
      const { effector, position, direction, weight } = g.resolve()
      if (position) {
        k.point(effector, pos)
        e.subVectors(position, pos)
        if (e.length() > 0.003) done = false
        clear()
        add(limb, pos)
        // An offset in world space does not rotate with the target.
        // Local offsets do, so differentiate the displaced point instead.
        if (refName)
          add(
            targetAxes,
            g.spec.space === 'landmark' || g.spec.space === 'bone'
              ? position
              : k.point(g.spec.target, ref),
            -1,
          )
        row(e, positionGain * weight)
      }
      if (direction) {
        k.normal(effector, pos)
        e.subVectors(direction, pos)
        if (e.length() > 0.04) done = false
        clear()
        for (const v of limb) v.d.crossVectors(v.axis, pos)
        row(e, 0.025 * weight)
      }
    }
    if (options.upright && chains.has('chest')) {
      pos.setFromMatrixColumn(at('chest').matrixWorld, 1).normalize()
      clear()
      for (const v of chains.get('chest')) v.d.crossVectors(v.axis, pos)
      row(e.set(0, 1, 0).sub(pos), 0.35 * options.upright)
    }
    // A joint's contribution to the COM derivative is the first moment
    // of its descendants about the pivot, crossed with its world axis.
    if (area.polygon.length && strength) {
      centerOfMass(rig, com)
      const shift = project(com, area.polygon)
      if (shift.length() > 0.014) {
        const gap = shift.length()
        if (gap > 0.018) done = false
        for (const { m, w, rows } of masses) {
          pos.set(m[12], m[13], m[14])
          for (const v of rows) v.m.addScaledVector(pos, w)
        }
        shift.normalize()
        for (const v of vars)
          v.d.set(v.m.addScaledVector(v.pivot, -v.mass).cross(shift).dot(v.axis), 0, 0)
        row(e.set(gap - 0.014, 0, 0), 6 * strength)
      }
    }
    // If the feet would penetrate the floor after restoring the seat
    // height, raise their lowest vertices using independent inequalities.
    const h = k.bottom('seat') - seat[1]
    if (h > 0.0001) {
      done = false
      for (const { id, rows } of ends) {
        k.supportPoint(id, down, pos)
        const gap = h - pos.y + k.ground
        if (gap < 0) continue
        clear()
        add(rows, pos)
        for (const v of rows) v.d.set(v.d.y, 0, 0)
        row(e.set(gap + 0.0005, 0, 0), 20)
      }
    }
    // Keep the lateral ordering of the two limbs in the pelvis frame.
    // A reference limb may yield without undoing an existing stance.
    if (legs.length) {
      const d = tmp.subVectors(k.point('left_knee', pos), k.point('right_knee', ref)).dot(sides)
      const margin = Math.min(0.04, Math.abs(span) * 0.8)
      if (Math.sign(span) * d < margin) {
        clear()
        add(chains.get('shinL') ?? [], pos)
        add(chains.get('shinR') ?? [], ref, -1)
        for (const v of vars) v.d.set(v.d.dot(sides), 0, 0)
        row(e.set(Math.sign(span) * margin - d, 0, 0), 3)
      }
    }
    collision.constraints(avoid)
  }
  // When a joint is blocked, redistribute its step over the remaining
  // free axes instead of clipping a large update after the solve.
  function advance(damp) {
    const fixed = new Set()
    for (let round = 0; round < 5; round++) {
      system.set(matrix)
      step.set(rhs)
      for (const v of vars) {
        const i = v.index
        system[i * n + i] += fixed.has(i) ? 1e8 : damp * damp * v.weight
      }
      cholesky(system, step, n)
      const count = fixed.size
      for (const {
        index: i,
        row: { key, min, max },
      } of vars) {
        if ((pose[key] <= min && step[i] < 0) || (pose[key] >= max && step[i] > 0)) fixed.add(i)
      }
      if (fixed.size === count) break
    }
    let scale = 0.28
    for (const d of step) scale = Math.min(scale, 0.15 / (Math.abs(d) || 1e-9))
    for (const {
      index: i,
      row: { key, min, max },
    } of vars)
      pose[key] = clamp(pose[key] + (scale * step[i]) / radians, min, max)
  }
  let iterations = 0
  function cost(d) {
    let c = d * d * 2000
    if (options.upright) {
      const y = at('chest').matrixWorld.elements[5]
      c += 0.7 * options.upright * (1 - clamp(y, -1, 1))
    }
    for (const g of goals) {
      const err = g.error()
      c += g.weight * (err.position ** 2 + (err.angle * 0.0027) ** 2)
    }
    const a = measureSupport(rig, support, seat, false)
    return c + Math.max(0, a.error - 0.016) ** 2 * strength * 5 + (a.unsupported ? 1 : 0)
  }
  Object.assign(pose, base)
  options.apply()
  let minimum = cost(depth)
  const best = { ...base }
  const seed = { ...base }
  function search(release, refine = false) {
    Object.assign(pose, refine ? best : base)
    // If a wrist has folded around an obstacle, try the other approach
    // from the previous distal angles, letting the reference limb yield
    // with the same stiffness as the trunk. Never relax a joint limit.
    for (const v of vars) {
      if (release && /^(forearm|hand)/.test(v.row.bone)) pose[v.row.key] = initial[v.row.key]
      if (release) v.weight = Math.min(v.weight, 5)
      bias[v.index] =
        v.weight * 0.00002 * (Object.hasOwn(options.authored ?? {}, v.row.key) ? 8 : 1)
    }
    // A short final pass may refine an already feasible contact basin.
    // Candidate selection always uses the original objective and tolerances.
    const limit = refine ? 12 : 32
    const gain = refine ? 4 : 1
    let last = Infinity,
      damping = refine ? 0.02 : 0.08
    for (let i = 0; i <= limit; i++) {
      iterations++
      evaluate(gain)
      if (score < last) {
        last = score
        Object.assign(seed, pose)
        damping = Math.max(0.005, damping * 0.82)
        if (done) break
      } else {
        damping *= 2
        Object.assign(pose, seed)
        if (damping > 3) break
        evaluate(gain)
      }
      if (i < limit) advance(damping)
    }
    Object.assign(pose, seed)
    const d = collision.solve(pose)
    options.apply()
    const candidate = cost(d)
    if (d <= Math.max(depth, 0.0005) && candidate < minimum) {
      Object.assign(best, pose)
      minimum = candidate
      depth = d
    }
    Object.assign(pose, best)
    options.apply()
  }
  search(false)
  if (targets.some((g) => !g.error().satisfied)) search(true)
  if (targets.some((g) => !g.error().satisfied)) search(false, true)
  return { depth, iterations }
}
