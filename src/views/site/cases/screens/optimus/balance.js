import { Euler, MathUtils, Quaternion, Vector3 } from 'three'
import { joints } from './skeleton.js'
import { centerOfMass } from './physics.js'

const Y = new Vector3(0, 1, 0)
const { smoothstep, clamp, RAD2DEG } = MathUtils

// Quasi-static balance in the horizontal plane. Measured at the GLB's standing
// sole: ankle height 111 mm, contact width ~80 mm, heel/toe offsets -60/+160 mm.
// Approximate the two soles by ellipses swept along the line joining the feet.
// In scaled coordinates the closest point is a projection onto a capsule.
function correction(x, z, a, b, width, length) {
  const u = a / width,
    v = b / length
  const t = clamp(((x / width) * u + (z / length) * v) / (u * u + v * v || 1), 0, 1)
  const dx = a * t - x,
    dz = b * t - z
  const d = Math.hypot(dx / width, dz / length)
  const k = d > 1 ? 1 - 1 / d : 0
  return [k * dx, k * dz]
}

export function createBalanceSolver(rig) {
  const part = (name) => rig.bones.get(name)
  const matrix = (name) => part(name).bone.matrixWorld.elements
  const pelvis = matrix('pelvis'),
    chest = matrix('chest')
  const com = new Vector3(),
    axis = new Vector3()
  const turn = new Quaternion(),
    orientation = new Quaternion(),
    local = new Quaternion(),
    euler = new Euler()
  const feet = ['L', 'R'].map((side) => {
    const id = 'foot' + side
    const rest = new Quaternion()
    for (const name of ['root', 'pelvis', 'thigh' + side, 'shin' + side, id])
      rest.multiply(part(name).rest)
    return { side, id, m: matrix(id), sole: Y.clone().applyQuaternion(rest.invert()) }
  })
  const fingers = ['middle03R', 'middle03L'].map(matrix)
  const knees = ['shinL', 'shinR'].map(matrix)
  const stanceKeys = [
    'pelvis:x',
    'pelvis:z',
    ...feet.flatMap(({ side }) => ['thigh' + side + ':x', 'thigh' + side + ':z', 'shin' + side + ':x']),
  ]

  function support() {
    centerOfMass(rig, com)
    const [left, right] = feet
    const [lo, hi] = left.m[13] <= right.m[13] ? feet : [right, left]
    const single = smoothstep(hi.m[13] - lo.m[13], 0.001, 0.039)
    // The ankle's local X axis points right on both feet. Blend headings
    // as one foot lifts so a turning free leg no longer steers the stance.
    const u = lo.m[2] + hi.m[2] * (1 - single),
      v = -lo.m[0] - hi.m[0] * (1 - single)
    const norm = Math.hypot(u, v)
    const fx = norm > 1e-3 ? u / norm : pelvis[8],
      fz = norm > 1e-3 ? v / norm : pelvis[10]
    const dx = com.x - lo.m[12],
      dz = com.z - lo.m[14]
    const ax = hi.m[12] - lo.m[12],
      az = hi.m[14] - lo.m[14]
    const x = fz * dx - fx * dz,
      z = fx * dx + fz * dz - 0.045
    const a = fz * ax - fx * az,
      b = fx * ax + fz * az
    return { lo, hi, single, fx, fz, x, z, a, b }
  }
  function shift(state, width, length) {
    const { single, x, z, a, b } = state
    const pair = correction(x, z, a, b, width, length)
    if (single === 0) return pair
    const foot = correction(x, z, 0, 0, width, length)
    return pair.map((v, i) => v + (foot[i] - v) * single)
  }
  function normal(foot) {
    return axis.copy(foot.sole).transformDirection(part(foot.id).bone.matrixWorld)
  }
  function measure(pose) {
    rig.articulate(pose)
    const s = support()
    return {
      error: Math.hypot(...shift(s, 0.04, 0.1)),
      tilt: Math.max(normal(s.lo).angleTo(Y), normal(s.hi).angleTo(Y) * (1 - s.single)) * RAD2DEG,
      support: s.single > 0.99 ? s.lo.side : 'both',
      center: com.clone(),
    }
  }

  // Apply a world-space correction, then map back to authored local signed angles.
  function rotate(pose, id, rotation, weight, limit) {
    const { bone, rest } = part(id)
    orientation.setFromRotationMatrix(bone.parent.matrixWorld).normalize()
    local
      .copy(orientation)
      .multiply(rest)
      .invert()
      .multiply(rotation)
      .multiply(orientation)
      .multiply(bone.quaternion)
      .normalize()
    euler.setFromQuaternion(local, 'ZYX')
    for (const k of ['x', 'y', 'z']) {
      const key = id + ':' + k
      const { min, max, sign } = joints.get(key)
      const delta = euler[k] * RAD2DEG * sign - pose[key]
      pose[key] = clamp(pose[key] + weight * clamp(delta, -limit, limit), min, max)
    }
  }
  function incline(pose, id, dx, dz, height, weight, limit) {
    const d = Math.hypot(dx, dz)
    if (d < 1e-7 || !weight) return
    turn.setFromAxisAngle(axis.set(dz, 0, -dx).normalize(), Math.atan2(d, height))
    rotate(pose, id, turn, weight, limit)
  }
  function solve(pose, weight = 1, contact = 0) {
    if (weight <= 0) return
    // Avoid fighting isolated, small requested edits. Hands, knees and inverted
    // poses use different contact constraints and bypass the standing solver.
    const effort = Math.hypot(...stanceKeys.map((k) => Math.abs(pose[k])))
    rig.articulate(pose)
    const s = support()
    const ankle = s.lo.m[13]
    const outside = Math.hypot(...shift(s, 0.04, 0.1))
    const gain =
      clamp(weight, 0, 1) *
      Math.max(
        contact,
        smoothstep(outside, 0.003, 0.025) *
          smoothstep(
            Math.hypot(pose['spine:x'], pose['spine:z'], pose['chest:x'], pose['chest:z']),
            10,
            22,
          ),
        smoothstep(Math.max(effort, Math.acos(clamp(pelvis[5], -1, 1)) * RAD2DEG), 10, 18),
      ) *
      smoothstep(chest[13] - pelvis[13], 0.06, 0.14) *
      smoothstep(pelvis[13] - ankle, 0.085, 0.21) *
      smoothstep(Math.min(fingers[0][13], fingers[1][13]) - ankle, -0.082, -0.022) *
      smoothstep(Math.min(knees[0][13], knees[1][13]) - ankle, -0.028, 0.025)
    if (!gain) return
    const { fx, fz, single, lo } = s
    // Leave a pressure margin inside the sole. World-space inclination of
    // the pelvis moves the projected mass relative to the planted ankle.
    // Share lateral weight transfer with the supporting hip in single stance.
    const [dx, dz] = shift(s, 0.021, 0.069)
    const leg = 0.5 * dx * single
    incline(
      pose,
      'pelvis',
      (dx - leg) * fz + dz * fx,
      dz * fz - (dx - leg) * fx,
      com.y - ankle,
      gain,
      20,
    )
    incline(pose, 'thigh' + lo.side, leg * fz, -leg * fx, 0.9 * (pelvis[13] - ankle), gain, 8)
    rig.articulate(pose)
    for (const foot of feet) {
      const planted = foot === lo ? 1 : 1 - single
      const up = normal(foot)
      // Avoid flipping a deliberately pointed, inverted or rolling foot.
      const flatten =
        gain *
        planted *
        smoothstep(up.y, -0.14, 0.36) *
        (1 - smoothstep(Math.abs(pose['toe' + foot.side + ':x']), 8, 28))
      if (flatten > 0 && up.y < 1 - 1e-10)
        rotate(pose, foot.id, turn.setFromUnitVectors(up, Y), flatten, 48)
    }
  }
  return { solve, measure }
}
