import { Vector3 } from 'three'
import { joints } from './skeleton.js'

// Approximate segment mass distributed across the two endpoint joints.
// Weights sum to 100. The GLB contains no calibrated inertia or mass data.
const weights = [
  ['pelvis', 16],
  ['spine', 10],
  ['chest', 18],
  ['neck', 7],
  ['head', 7],
  ...['L', 'R'].flatMap((s) => [
    ['thigh' + s, 5.5],
    ['shin' + s, 6.5],
    ['foot' + s, 2.25],
    ['toe' + s, 0.75],
    ['upper_arm' + s, 1.6],
    ['forearm' + s, 2.6],
    ['hand' + s, 1.8],
  ]),
]
const points = new WeakMap()
export function massPoints(rig) {
  if (!points.has(rig))
    points.set(
      rig,
      weights.map(([id, w]) => ({
        id,
        m: rig.bones.get(id).bone.matrixWorld.elements,
        w: w / 100,
      })),
    )
  return points.get(rig)
}
export function centerOfMass(rig, out = new Vector3()) {
  out.set(0, 0, 0)
  for (const { m, w } of massPoints(rig)) {
    out.x += m[12] * w
    out.y += m[13] * w
    out.z += m[14] * w
  }
  return out
}

export const gravity = 9.81

// A discrete moment of inertia about the rotation axis through the COM.
// The small positive term approximates the finite thickness of each segment.
export function inertia(rig, axis) {
  const center = centerOfMass(rig)
  let result = 0.0036
  for (const { m, w } of massPoints(rig)) {
    const x = m[12] - center.x,
      y = m[13] - center.y,
      z = m[14] - center.z
    const parallel = axis.x * x + axis.y * y + axis.z * z
    result += w * (x * x + y * y + z * z - parallel * parallel)
  }
  return result
}

const radians = Math.PI / 180

// Integrate 1/I over normalized time. A single dominant axis with monotone
// angle keys can preserve the intended winding while L = I * omega stays
// approximately constant. Leave authored multi-axis and reversing turns alone.
export function spinCurve(rig, poses) {
  const first = poses[0],
    last = poses.at(-1)
  const axes = ['root:x', 'root:y', 'root:z']
  const key = axes.find((k) => Math.abs(last[k] - first[k]) >= 90)
  if (!key) return null
  const angle = last[key] - first[key]
  if (
    poses.some(
      (p, i) =>
        (i && (p[key] - poses[i - 1][key]) * angle < -1e-5) ||
        axes.some((k) => k !== key && Math.abs(p[k] - first[k]) > 18),
    )
  )
    return null
  const axis =
    key === 'root:x'
      ? new Vector3(1, 0, 0)
      : key === 'root:y'
        ? new Vector3(0, 1, 0)
        : new Vector3(0, 0, 1)
  if (key === 'root:x') axis.applyAxisAngle(new Vector3(0, 1, 0), radians * first['root:y'])
  if (key !== 'root:z') axis.applyAxisAngle(new Vector3(0, 0, 1), radians * first['root:z'])
  const integral = [0]
  let previous = 0
  for (const pose of poses) {
    rig.articulate(pose)
    const rate = 1 / inertia(rig, axis)
    if (previous) integral.push(integral.at(-1) + (rate + previous) * 0.5)
    previous = rate
  }
  return (pose, u) => {
    const p = u * (integral.length - 1),
      i = Math.min(integral.length - 2, Math.floor(p))
    const s = integral[i] + (integral[i + 1] - integral[i]) * (p - i)
    pose[key] = first[key] + (angle * s) / integral.at(-1)
  }
}

// Match a critically damped support-leg response to the vertical impulse.
// Invert the two-link chain for the extra bend; a flexed limb needs less
// assistance. No angle sequence or action name enters this calculation.
export function absorb(rig, pose, velocity, time) {
  const omega = 13
  if (time < 0 || time >= 0.4 || velocity <= 0) return
  // A fully extended two-link leg has a singular inverse derivative.
  // Feather the load across the time required to flex the joint.
  const u = Math.min(1, time / 0.16),
    tail = Math.min(1, (0.4 - time) / 0.16),
    loading = (u * u * (3 - 2 * u)) ** 2
  const compression =
    velocity * time * Math.exp(-omega * time) * (tail * tail * (3 - 2 * tail)) ** 2 * loading
  if (compression < 1e-6) return
  rig.articulate(pose)
  const pelvis = rig.bones.get('pelvis').bone.matrixWorld.elements
  if (pelvis[5] < 0.75) return
  const height = (s) => rig.bones.get('foot' + s).bone.matrixWorld.elements[13]
  const floor = Math.min(height('L'), height('R'))
  if (pelvis[13] - floor < 0.42) return
  for (const side of ['L', 'R']) {
    const load = Math.max(0, 1 - (height(side) - floor) / 0.085)
    if (!load) continue
    const knee = 'shin' + side + ':x',
      hip = 'thigh' + side + ':x'
    const a = rig.bones.get('shin' + side).pos.length(),
      b = rig.bones.get('foot' + side).pos.length()
    const angle = Math.max(0, pose[knee]) * radians
    const length = Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(angle))
    const yieldDistance = load * compression * Math.max(0, 1 - angle / 1.7) ** 2
    const target =
      Math.acos(
        Math.max(
          -1,
          Math.min(1, ((length - yieldDistance) ** 2 - a * a - b * b) / (2 * a * b)),
        ),
      ) / radians
    const delta = Math.max(
      0,
      Math.min(
        target - Math.max(0, pose[knee]),
        joints.get(knee).max - pose[knee],
        ((joints.get(hip).max - pose[hip]) * (a + b)) / b,
      ),
    )
    // The extra knee flexion is split across hip and ankle. Keep the
    // loaded sole level even before the standing balance gain ramps in.
    const ankle = 'foot' + side + ':x'
    pose[ankle] = Math.min(joints.get(ankle).max, pose[ankle] + (delta * a) / (a + b))
    pose[knee] += delta
    pose[hip] += (delta * b) / (a + b)
  }
}
