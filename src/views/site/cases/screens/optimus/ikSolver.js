import { MathUtils, Vector3 } from 'three'
import { byBone, joints } from './skeleton.js'
import { worldAxis, radians } from './jointAxes.js'

const up = new Vector3(0, 1, 0)
const down = new Vector3(0, -1, 0)
const { clamp } = MathUtils

// Symmetric positive definite normal system. Solve in place using Cholesky.
// Damping keeps the diagonal positive even at a straight limb / coincident axes.
export function cholesky(a, b, n) {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i * n + j]
      for (let k = 0; k < j; k++) sum -= a[i * n + k] * a[j * n + k]
      a[i * n + j] = i === j ? Math.sqrt(sum) : sum / a[j * n + j]
    }
    for (let j = 0; j < i; j++) b[i] -= a[i * n + j] * b[j]
    b[i] /= a[i * n + i]
  }
  for (let i = n - 1; i >= 0; i--) {
    for (let j = i + 1; j < n; j++) b[i] -= a[j * n + i] * b[j]
    b[i] /= a[i * n + i]
  }
}

// Minimise all active Cartesian residuals together. The regulariser is in
// radians (metres for translations), with less freedom for authored channels,
// wrists, girdle and axial joints. Never decompose a solved pose back to Euler.
export function createIKSolver(rig, collision) {
  const k = rig.kinematics
  const variables = new Map()
  const chains = new Map()
  const matrix = new Float64Array(joints.size ** 2)
  const rhs = new Float64Array(joints.size)
  const pos = new Vector3(),
    dir = new Vector3(),
    error = new Vector3()
  const plane = new Vector3(),
    line = new Vector3(),
    origin = new Vector3()
  const floor = new Vector3(),
    arm = new Vector3()
  const head = new Vector3()
  const hinge = new Vector3(),
    desired = new Vector3()
  function variable(row) {
    if (!variables.has(row.key)) {
      const name = row.bone
      const penalty =
        name === 'root'
          ? 5
          : /^(pelvis|spine|chest)/.test(name)
            ? 22
            : /^(clavicle|hand|foot)/.test(name)
              ? 4
              : 1
      variables.set(row.key, {
        row,
        penalty,
        bone: rig.bones.get(name).bone,
        scale: row.unit === 'm' ? 1 : radians,
        axis: new Vector3(),
        pivot: new Vector3(),
        derivative: new Vector3(),
      })
    }
    return variables.get(row.key)
  }
  const translation = ['root:tx', 'root:tz'].map((key) => variable(joints.get(key)))
  function chain(name, whole) {
    const key = name + '/' + whole
    if (chains.has(key)) return chains.get(key)
    const list = []
    for (let id = name; id && id !== 'root'; id = rig.parents[id]) {
      // The phalanges retain their independently planned curl and spread.
      if (/0[123][LR]$/.test(id)) continue
      if (!whole && list.length && (id === 'chest' || id === 'pelvis')) break
      for (const row of byBone.get(id)) list.push(variable(row))
    }
    if (whole && name !== 'chest') list.push(...translation)
    chains.set(key, list)
    return list
  }
  function solve(pose, goals, options = {}) {
    const {
      iterations = 18,
      authored = {},
      upright = 0,
      apply = () => rig.applyFrame(pose),
    } = options
    const tasks = goals.map((goal) => {
      const name = k.landmarks.get(goal.effector).bone
      const whole =
        !options.localOnly && (goal.spec.mode === 'lock' || name === 'pelvis' || goal.spec.load)
      let axes = chain(name, whole)
      if (options.reach && !whole && axes.some((v) => v.row.bone.startsWith('upper_arm'))) {
        const reference = k.landmarks.get(goal.spec.target)?.bone
        let shared = false
        for (let id = reference; id; id = rig.parents[id])
          if (id === 'chest' || id === 'spine') shared = true
        if (!shared)
          axes = [...axes, ...chain('chest', true).filter((v) => v.row.bone !== 'pelvis')]
      }
      const mid = axes.find((v) => /^(forearm|shin)[LR]$/.test(v.row.bone))?.row.bone
      return { goal, axes, mid, midAxes: mid && chain(mid, whole) }
    })
    const torso = upright ? chain('chest', true) : []
    const grounded = options.grounded && goals.some((g) => g.spec.load)
    const legs =
      grounded && goals.some((g) => g.effector === 'seat')
        ? [...chain('footL', true), ...chain('footR', true)]
        : []
    const vars = [...new Set(tasks.flatMap((t) => t.axes).concat(torso, legs))]
    const n = vars.length
    if (!n) return 0
    const active = new Map(vars.map((v) => [v.row.key, v]))
    const handSupports = tasks.filter(
      ({ goal }) => goal.spec.load && goal.effector.endsWith('_palm'),
    )
    vars.forEach((v, i) => {
      v.index = i
    })
    // Transport the last IK correction along the interpolated trajectory,
    // not the last absolute pose. Fade out before the solved key so the
    // endpoint is deterministic across frame rates and seeks.
    if (options.previous && options.lastInput && options.warmth) {
      for (const {
        row: { key, min, max, unit },
      } of vars) {
        const limit = unit === 'm' ? 0.015 : 5
        const delta = options.previous[key] - options.lastInput[key]
        pose[key] = clamp(pose[key] + options.warmth * clamp(delta, -limit, limit), min, max)
      }
    }
    let score, done
    const separating = []
    function avoid(terms, point, normal, depth) {
      separating.length = 0
      for (const term of terms) {
        const v = active.get(term.v.row.key)
        if (!v) continue
        v.g = term.sign * v.derivative.subVectors(point, v.pivot).cross(normal).dot(v.axis)
        separating.push(v)
      }
      if (!separating.length) return
      const weight = 12
      if (depth > 0.0005) done = false
      score += weight * depth * depth
      for (const v of separating) {
        rhs[v.index] += weight * v.g * depth
        for (const w of separating)
          if (w.index <= v.index) matrix[v.index * n + w.index] += weight * v.g * w.g
      }
    }
    // Accumulate J'WJ and J'We in a shared buffer, one 3-vector constraint at a time.
    function add(axes, p, e, weight, angular = false, vertical = false, surface = null) {
      score += weight * e.lengthSq()
      if (vertical) for (const v of vars) v.derivative.setScalar(0)
      for (const v of axes) {
        const d = v.derivative
        if (v.scale === 1) {
          if (angular) d.setScalar(0)
          else d.copy(v.axis)
        } else {
          d.copy(p)
          if (!angular) d.sub(v.pivot)
          d.crossVectors(v.axis, d)
          if (surface) d.y = arm.subVectors(surface, v.pivot).crossVectors(v.axis, arm).y
        }
      }
      if (vertical) {
        axes = vars
        for (const v of axes) v.derivative.y -= v.floorRate
      }
      for (const v of axes) {
        const i = v.index
        rhs[i] += weight * v.derivative.dot(e)
        for (const w of axes)
          if (w.index <= i) matrix[i * n + w.index] += weight * v.derivative.dot(w.derivative)
      }
    }
    function orient(axes, current, target, weight) {
      error.subVectors(target, current)
      // At the antipode the chord has no tangent component.
      if (current.dot(target) < -0.995) {
        plane.crossVectors(current, up)
        if (plane.lengthSq() < 1e-6) plane.set(1, 0, 0)
        error.addScaledVector(plane.normalize(), 0.35)
      }
      if (error.lengthSq() > 0.0004) done = false
      add(axes, current, error, weight, true)
    }
    // A hand changing support must pass below the head shell, even between
    // planned contacts. Constrain the relative gap so root translation cannot
    // masquerade as a correction. Only arm joints can open this gap.
    function protectHead() {
      if (!handSupports.length) return
      k.supportPoint('head', down, head)
      if (head.y - k.ground > 0.09) return
      for (const { goal } of handSupports) {
        k.point(goal.effector, pos)
        const gap = 0.06 + pos.y - head.y
        if (gap <= 0) continue
        done = false
        const weight = 10
        score += weight * gap * gap
        const limb = chain(k.landmarks.get(goal.effector).bone, false)
        for (const v of limb) {
          v.g = arm.subVectors(pos, v.pivot).cross(v.axis).y
          rhs[v.index] += weight * v.g * gap
        }
        for (const v of limb)
          for (const w of limb)
            if (w.index <= v.index) matrix[v.index * n + w.index] += weight * v.g * w.g
      }
    }
    function evaluate() {
      score = 0
      done = true
      matrix.fill(0, 0, n * n)
      rhs.fill(0, 0, n)
      for (const v of vars) {
        v.pivot.setFromMatrixPosition(v.bone.matrixWorld)
        worldAxis(v.row, v.bone, pose, v.axis)
        v.floorRate = 0
      }
      // Root height follows the lowest mesh vertex. A grounded target's
      // vertical derivative is relative to that vertex, not an absolute arc.
      if (grounded && !rig.elevation) {
        const { bone, local } = k.lowest
        floor.copy(local).applyMatrix4(bone.matrixWorld)
        for (const v of chain(bone.name.replaceAll('.', ''), true)) {
          if (v.scale !== 1)
            v.floorRate = arm.subVectors(floor, v.pivot).crossVectors(v.axis, arm).y
        }
      }
      for (const { goal, axes, mid, midAxes } of tasks) {
        const { effector, position, direction, bend, weight, tolerance } = goal.resolve()
        k.point(effector, pos)
        if (position) {
          error.subVectors(position, pos)
          // X/Z follow the pelvis anchor. Height and its derivative follow
          // the actual vertex bearing on the seat, including when tilted.
          const surface =
            effector === 'seat' && goal.spec.load
              ? k.supportPoint('pelvis', down, origin)
              : null
          if (surface) error.y = position.y - surface.y
          if (error.lengthSq() > Math.min(options.precision ?? 0.002, tolerance * 0.6) ** 2)
            done = false
          add(axes, pos, error, weight, false, grounded && goal.spec.load, surface)
        }
        if (direction) orient(axes, k.normal(effector, dir), direction, 0.025 * weight)
        if (bend && mid) {
          origin.setFromMatrixPosition(rig.bones.get(rig.parents[mid]).bone.matrixWorld)
          hinge.setFromMatrixPosition(rig.bones.get(mid).bone.matrixWorld)
          line.subVectors(position ?? pos, origin).normalize()
          plane.copy(bend).addScaledVector(line, -bend.dot(line))
          if (plane.lengthSq() < 1e-6) continue
          const along = error.subVectors(hinge, origin).dot(line)
          desired.copy(origin).addScaledVector(line, along)
          const radius = Math.max(0.025, desired.distanceTo(hinge))
          desired.addScaledVector(plane.normalize(), radius)
          error.subVectors(desired, hinge)
          if (error.lengthSq() > 0.0001) done = false
          add(
            midAxes.filter((v) => axes.includes(v)),
            hinge,
            error,
            weight * (options.poleWeight ?? 0.04),
          )
        }
      }
      if (upright)
        orient(
          torso,
          dir.setFromMatrixColumn(rig.bones.get('chest').bone.matrixWorld, 1).normalize(),
          up,
          0.35 * upright,
        )
      protectHead()
      if (options.avoid !== false) collision?.constraints(avoid)
    }
    apply()
    const minimumDamping = options.minimumDamping ?? 0.012
    let damping = Math.max(0.035, minimumDamping)
    let best = Infinity
    const saved = new Float64Array(n)
    let count = 0
    for (; count <= iterations; count++) {
      evaluate()
      if (score < best) {
        best = score
        damping = Math.max(minimumDamping, damping * 0.8)
        for (const v of vars) saved[v.index] = pose[v.row.key]
        if (done) break
      } else {
        damping *= 2.5
        for (const v of vars) pose[v.row.key] = saved[v.index]
        apply()
        if (damping > 0.6) break
        evaluate()
      }
      if (count === iterations) break
      for (const { row, index, penalty } of vars) {
        const { key, min, max } = row
        const blocked =
          (pose[key] <= min && rhs[index] < 0) || (pose[key] >= max && rhs[index] > 0)
        const margin = Math.min(max - pose[key], pose[key] - min) / (max - min)
        const cost =
          penalty *
          (Object.hasOwn(authored, key) ? 8 : 1) *
          (1 + 4 * Math.max(0, 1 - margin * 10))
        matrix[index * n + index] += blocked ? 1e6 : damping ** 2 * cost
      }
      cholesky(matrix, rhs, n)
      let step = 0.92
      for (const v of vars)
        step = Math.min(step, (v.scale === 1 ? 0.075 : 0.28) / (Math.abs(rhs[v.index]) || 1e-9))
      for (const { row, scale, index } of vars) {
        const { key, min, max } = row
        let next = pose[key] + (step * rhs[index]) / scale
        if (options.preserveLegs && /^(thigh|shin|foot|toe)/.test(row.bone)) {
          const reference = options.preserveLegs[key]
          next = clamp(next, reference - 2, reference + 2)
        }
        pose[key] = clamp(next, min, max)
      }
      apply()
    }
    return count
  }
  // Alternative bend for a local minimum, using the current effective distal
  // link (including wrist / foot offsets). Never force an authored hinge.
  function seed(pose, goals, authored = {}) {
    let lean = 0
    for (const goal of goals) {
      const { effector, position } = goal.resolve()
      if (!position) continue
      const name = k.landmarks.get(effector).bone
      const mid = chain(name, false).find((v) => /^(forearm|shin)[LR]$/.test(v.row.bone))
      if (!mid) continue
      hinge.setFromMatrixPosition(mid.bone.matrixWorld)
      origin.setFromMatrixPosition(mid.bone.parent.matrixWorld)
      line.subVectors(hinge, origin)
      k.point(effector, dir).sub(hinge)
      const a = line.length(),
        b = dir.length()
      if (b < 0.05) continue
      // When shoulder-to-goal distance exceeds the link lengths, initialise
      // the torso from the missing horizontal reach, in the pelvis basis.
      if (mid.row.bone.startsWith('forearm') && origin.distanceTo(position) > a + b) {
        const pelvis = rig.bones.get('pelvis').bone.matrixWorld
        const forward = plane.setFromMatrixColumn(pelvis, 2)
        const height = arm.setFromMatrixPosition(pelvis).distanceTo(origin)
        error.subVectors(position, origin).normalize()
        const gain = error.dot(forward)
        if (Math.abs(gain) > 0.1) {
          const angle = Math.atan2(origin.distanceTo(position) - a - b, height * Math.abs(gain))
          if (angle > Math.abs(lean)) lean = Math.sign(gain) * angle
        }
      }
      if (Object.hasOwn(authored, mid.row.key)) continue
      const cos = (origin.distanceToSquared(position) - a * a - b * b) / (2 * a * b)
      const delta = (Math.acos(clamp(cos, -1, 1)) - line.angleTo(dir)) / radians
      const { key, min, max } = mid.row
      pose[key] = clamp(pose[key] + delta, min, max)
    }
    for (const key of ['spine:x', 'chest:x']) {
      if (!lean || Object.hasOwn(authored, key)) continue
      const { min, max } = joints.get(key)
      pose[key] = clamp(pose[key] + (0.6 * lean) / radians, min, max)
    }
  }
  return { solve, seed }
}
