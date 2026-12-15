import { CatmullRomCurve3, MathUtils, Quaternion, Vector3 } from 'three'
import { channels } from './skeleton.js'
import { createGoal } from './constraints.js'

const unit = (x) => MathUtils.clamp(x, 0, 1)
const minimumJerk = (u) => u ** 3 * (10 - 15 * u + 6 * u * u)
const style = (u, easing) => {
  if (easing === 'linear') return u
  if (easing === 'mechanical') return u * u * (3 - 2 * u)
  return minimumJerk(u)
}

// Only stagger joints that actually participate in the same chain. Through
// keys retain a shared tangent. Isolated manual channels keep their timing.
function windowFor(row, from, to, frame) {
  const { action, phase } = frame
  const phalanx = row.bone?.match(/^(thumb|index|middle|ring|pinky)0[123]([LR])$/)
  const side = row.side ?? phalanx?.[2]
  const specified =
    action.timing?.[row.key] ??
    (phalanx && action.timing?.[phalanx[1] + side]) ??
    (side && action.timing?.['grip' + side]) ??
    (phalanx && action.timing?.['spread' + side])
  if (specified) return [specified.delay ?? 0, specified.end ?? 1, true]
  const bone = row.bone
  const delay = phase?.delays?.get(bone)
  if (delay) return [delay, 1, true]
  if (frame.knot) return [0, 1]
  if (action.coordination === 0) return [0, 1]
  const window = frame.coordination?.windows.get(phalanx ? 'digits' + side : bone)
  if (window) return window
  if (
    !bone ||
    (action.easing && action.easing !== 'natural') ||
    from['root:ty'] ||
    to['root:ty']
  )
    return [0, 1]
  const s = bone.at(-1)
  if (s !== 'L' && s !== 'R') return [0, 1]
  const arm = !/^(thigh|shin|foot|toe)/.test(bone)
  // Until take-off the hip and knee share a loaded linkage. Delaying only
  // one of them produces a false transfer to the swinging foot.
  if (!arm && !phase?.locks.length) return [0, 1]
  const base = (arm ? 'upper_arm' : 'thigh') + s
  if (from[base + ':x'] === to[base + ':x'] && from[base + ':z'] === to[base + ':z'])
    return [0, 1]
  if (/0[123][LR]$/.test(bone)) return [0.11, 1]
  if (/^(hand|foot|toe)/.test(bone)) return [0.075, 0.995]
  if (/^(forearm|shin)/.test(bone)) return [0.045, 0.975]
  if (base === bone) return [0.02, 0.95]
  return [0, 0.93]
}

function caps({ unit, bone }) {
  // Peak rates per second and per second squared. The ballistic integrator
  // sets its own timing from the requested clearance and angular momentum.
  if (unit === 'm') return [4, 20]
  if (unit === '%') return [800, 4500]
  if (bone === 'root') return [760, 3200]
  if (/^(head|neck|pelvis|spine|chest)$/.test(bone)) return [430, 2300]
  return [850, 4500]
}

export function travelTime(from, frame) {
  const { action, pose: to } = frame
  let duration = action.duration
  if (action.type === 'wait' || from['root:ty'] > 0 || to['root:ty'] > 0) return duration
  if (action.easing === 'fast') duration *= 0.78
  for (const row of channels) {
    const distance = Math.abs(to[row.key] - from[row.key])
    if (!distance) continue
    const [start, end] = windowFor(row, from, to, frame)
    const [velocity, acceleration] = caps(row)
    const speed = action.easing === 'linear' ? 1 : 1.875
    const ramp = action.easing === 'linear' ? 0 : 6
    const seconds = Math.max(
      (speed * distance) / velocity,
      Math.sqrt((ramp * distance) / acceleration),
    )
    duration = Math.max(duration, seconds / (end - start))
  }
  return duration
}

// Compile in physical seconds. A zero secant or an explicit window is a stop.
// Bounded harmonic tangents preserve monotone signed turns. Reversals
// share a stationary extremum, timed pauses are isolated on both sides.
export function connectSegments(steps, provisional = false) {
  const parts = []
  for (const step of steps) {
    const scale = step.duration / step.nominal
    step.compile(scale)
    if (step.knots) {
      const factor = step.duration / step.knots.reduce((sum, part) => sum + part.nominal, 0)
      for (const part of step.knots) {
        part.compile(factor)
        parts.push(part)
      }
    } else parts.push(step)
  }
  for (let i = 1; i < parts.length; i++) {
    const prev = parts[i - 1],
      next = parts[i]
    for (const [key, left] of prev.curves) {
      const right = next.curves.get(key)
      if (
        !right ||
        left.stop ||
        right.stop ||
        Math.abs(left.start + left.change - right.start) > 1e-7
      )
        continue
      if (left.anticipation) {
        left.n = right.m = left.anticipation
        right.lo = 0
        continue
      }
      const a = left.change / prev.seconds,
        b = right.change / next.seconds
      const speed = a * b > 0 ? (2 * a * b) / (a + b) : 0
      if (!speed) continue
      const limit = Math.min(Math.abs(a) / prev.seconds, Math.abs(b) / next.seconds) * 2
      const accel = provisional
        ? 0
        : MathUtils.clamp((b - a) / (prev.seconds + next.seconds), -limit, limit)
      left.hi = 1
      right.lo = 0
      left.n = right.m = speed
      left.endAccel = right.startAccel = accel
    }
  }
  for (const part of parts) {
    for (const c of part.curves.values()) {
      const span = part.seconds * (c.hi - c.lo)
      c.m *= span
      c.n *= span
      c.startAccel *= 0.5 * span * span
      c.endAccel *= 0.5 * span * span
    }
  }
  return steps
}

export function segment(from, to) {
  const curves = new Map()
  const duration = to.time - from.time
  const easing = to.action.easing
  const startPose = to.phase && !to.pose['root:ty'] ? from.actual : from.pose
  for (const row of channels) {
    const key = row.key,
      start = startPose[key],
      change = to.pose[key] - start
    if (!change) continue
    const [delay, end, explicit] = windowFor(row, startPose, to.pose, to)
    const stop = explicit || easing === 'mechanical' || easing === 'linear' || to.frozen
    curves.set(key, { key, start, change, delay, end, stop })
  }
  return {
    duration,
    nominal: duration,
    curves,
    frame: to,
    air: !!(startPose['root:ty'] || to.pose['root:ty']),
    compile(scale) {
      this.seconds = duration * scale
      for (const c of curves.values()) {
        c.lo = c.delay
        c.hi = c.end
        c.m = c.n = c.startAccel = c.endAccel = 0
      }
    },
    sample(progress) {
      if (progress >= 1) return to.pose
      const result = { ...startPose }
      for (const {
        key,
        start,
        change,
        lo,
        hi,
        m,
        n,
        startAccel,
        endAccel,
      } of curves.values()) {
        const u = unit((progress - lo) / (hi - lo))
        const v = 1 - u
        result[key] =
          start +
          style(u, easing) * change +
          u * v ** 3 * ((1 + 3 * u) * m + u * startAccel) +
          v * u ** 3 * (v * endAccel - (1 + 3 * v) * n)
      }
      if (progress > 0) to.coordination?.apply(result, progress)
      return result
    },
  }
}

// Waypoints are interpolated in the requested coordinate system. Cardinal
// time gives every intermediate point an exact, reproducible phase fraction.
export function buildPath(rig, spec, easing) {
  const k = rig.kinematics
  const space = spec.space ?? 'world'
  const start = k.fromWorld(k.point(spec.effector), space)
  const end = new Vector3(...spec.target).add(new Vector3(...(spec.offset ?? [0, 0, 0])))
  const curve = new CatmullRomCurve3([
    start,
    ...spec.trajectory.map((p) => new Vector3(...p)),
    end,
  ])
  const point = new Vector3()
  const data = { ...spec, offset: undefined, target: [0, 0, 0] }
  const direction = k.normal(spec.effector)
  if (space === 'robot')
    direction.applyQuaternion(rig.bones.get('root').bone.quaternion.clone().invert())
  const delta = spec.orientation
    ? new Quaternion().setFromUnitVectors(
        direction,
        new Vector3(...spec.orientation).normalize(),
      )
    : null
  const rotation = new Quaternion()
  if (delta) data.orientation = [...spec.orientation]
  const goal = createGoal(rig, data)
  const delay = spec.delay ?? 0
  return (u) => {
    const t = style(unit((u - delay) / (1 - delay)), easing)
    curve.getPoint(t, point).toArray(data.target)
    if (delta)
      point
        .copy(direction)
        .applyQuaternion(rotation.identity().slerp(delta, t))
        .toArray(data.orientation)
    return goal
  }
}
