import { MathUtils, Vector3 } from 'three'
import { centerOfMass } from './physics.js'
import { joints, sides } from './skeleton.js'

const { clamp, smoothstep } = MathUtils
const radial = 180 / Math.PI

// Work in the moving root frame. Global travel, winding and a vertical
// grounding correction must not be mistaken for a swing of the arms.
function measure(rig, pose, lift) {
  rig.applyFrame(pose, lift)
  const k = rig.kinematics
  const local = (name) => k.fromWorld(k.point(name), 'robot')
  const data = { mass: k.fromWorld(centerOfMass(rig), 'robot') }
  for (const [s] of sides) {
    const side = s === 'L' ? 'left_' : 'right_'
    const foot = k.point(side + 'foot')
    data[s] = {
      hand: local(side + 'palm').sub(local(side + 'shoulder')),
      height: foot.y - k.ground,
    }
  }
  return data
}

// A lag is measured in seconds and capped as a fraction of the movement.
// Fast short strokes have less time to propagate down a chain. Only a
// moving chain is phased, and loaded or explicitly timed axes take priority.
export function coordinate(rig, from, to, duration) {
  const { phase, action, actual: end } = to
  const start = from.actual
  const strength = action.coordination ?? 1
  if (
    !strength ||
    action.type !== 'pose' ||
    ['linear', 'mechanical'].includes(action.easing) ||
    start['root:ty'] ||
    end['root:ty'] ||
    phase?.paths.length ||
    phase?.delays.size ||
    phase?.seat ||
    phase?.startSeat ||
    phase?.support?.some((n) => !n.endsWith('_foot')) ||
    phase?.locks.some((g) => !g.spec.load) ||
    action.timing
  )
    return
  const authored = action.joints ?? {}
  const delta = (key) => end[key] - start[key]
  if (
    ['x', 'y', 'z'].some(
      (axis) =>
        Math.abs(delta('root:' + axis)) > 20 ||
        (axis !== 'y' && Math.abs(start['root:' + axis]) > 20),
    )
  )
    return
  const size = (bone) => Math.hypot(...['x', 'y', 'z'].map((a) => delta(bone + ':' + a) || 0))
  if (
    !sides.some(
      ([s]) =>
        size('upper_arm' + s) + size('forearm' + s) + size('thigh' + s) + size('shin' + s) > 12,
    )
  )
    return
  const a = measure(rig, start, from.lift),
    b = measure(rig, end, to.lift)
  const { height, proportions } = rig.kinematics
  const armLength = height * proportions.arm
  const drift = b.mass.sub(a.mass).divideScalar(height)
  const windows = new Map(),
    offsets = []
  function add(key, value, lead, inertia = 0) {
    if (Object.hasOwn(authored, key) || Math.abs(value) < 0.06) return
    const row = joints.get(key)
    // Scale by available headroom before playback to avoid clipping a
    // smooth lobe into a flat region at a mechanical stop.
    const headroom = Math.min(
      row.max - Math.max(start[key], end[key]),
      Math.min(start[key], end[key]) - row.min,
    )
    const scale = Math.min(1, headroom / Math.abs(value))
    if (scale > 0) offsets.push({ row, value: value * scale * strength, lead, inertia })
  }
  const reach = new Vector3()
  let twist = 0,
    weightShift = 0,
    weight = 0,
    flex = 0
  for (const [s, , sign] of sides) {
    const travel = b[s].hand.sub(a[s].hand).divideScalar(armLength)
    const proximal = size('upper_arm' + s),
      distal = size('forearm' + s)
    const sweep = travel.length()
    const rate = (proximal + 0.55 * distal) / duration
    const drive = smoothstep(sweep, 0.12, 1.7) * smoothstep(proximal + distal, 10, 65)
    const speed = smoothstep(rate, 25, 320)
    if (drive > 0) {
      const power = drive * (0.55 + 0.45 * speed)
      reach.addScaledVector(travel, power)
      weight += power
      twist += power * (travel.x * 0.7 - sign * (travel.z * 0.65 + travel.y * 0.55))
      // The observed shoulder/elbow offset is of order one 30 Hz sample,
      // occasionally two to three for the wrist. Shorten it for elbow-led motion.
      const lag =
        (Math.min(0.055, (0.016 + 0.022 * speed) / duration) * strength * proximal) /
        (proximal + distal)
      windows.set('upper_arm' + s, [0.4 * lag, 1 - 1.25 * lag])
      windows.set('forearm' + s, [lag, 1 - 0.7 * lag])
      windows.set('hand' + s, [1.65 * lag, 1])
      windows.set('digits' + s, [2 * lag, 1])
      add('clavicle' + s + ':x', clamp(travel.y * 3.5, -5, 5) * power, 0.64)
      add('clavicle' + s + ':z', clamp(travel.z * 3, -3, 3) * power, 0.4)
      const swing = delta('upper_arm' + s + ':x') + delta('forearm' + s + ':x')
      add('hand' + s + ':x', clamp(swing * 0.045, -6, 6) * speed * power, -0.65, 1.8)
      add(
        'hand' + s + ':z',
        clamp(delta('upper_arm' + s + ':z') * 0.04, -4, 4) * speed * power,
        -0.55,
        1.8,
      )
    }
    const rise = b[s].height - a[s].height
    const swing = smoothstep(Math.abs(rise) / height, 0.015, 0.16)
    if (swing && Math.min(a[s].height, b[s].height) < 0.025) {
      const loaded = phase?.support?.includes(s === 'L' ? 'left_foot' : 'right_foot')
      weightShift += sign * swing * Math.sign(rise)
      if (!loaded && rise > 0) {
        const lag = Math.min(0.065, 0.045 / duration) * swing * strength
        windows.set('thigh' + s, [lag, 1 - lag])
        windows.set('shin' + s, [1.35 * lag, 1 - 0.5 * lag])
        windows.set('foot' + s, [1.8 * lag, 1])
        add('foot' + s + ':x', -swing * clamp(delta('shin' + s + ':x') * 0.04, -4, 4), -0.4)
      }
    }
    flex += delta('shin' + s + ':x') / 2
  }
  if (!weight && !weightShift && Math.abs(flex) < 12) return
  reach.divideScalar(Math.max(weight, 1))
  const gain = (1 - (action.constraints?.upright ?? 0)) * (action.constraints?.balance ?? 1)
  const yaw = clamp(twist * 4.2, -5, 5) * gain
  const lean = clamp(drift.x * radial * 2.5 + weightShift * 2.5, -4, 4) * gain
  const pitch = clamp(-drift.z * radial * 1.4 + flex * 0.032, -4, 4) * gain
  // The hip shifts first. Counter-rotate the girdles and damp head roll
  // rather than feeding the entire impulse into a single spine link.
  const pelvisYaw = -0.24 * yaw
  add('pelvis:y', pelvisYaw, 0.75)
  add('pelvis:z', lean * 0.26, 0.8)
  add('spine:z', lean * 0.46, 0.55)
  add('chest:z', lean * 0.28, 0.25)
  add('spine:x', pitch * 0.62, 0.48)
  add('chest:x', pitch * 0.38, 0.1)
  add('spine:y', yaw * 0.44, 0.42)
  add('chest:y', yaw * 0.8, 0.13)
  add('neck:z', -lean * 0.34, -0.1)
  add('head:z', -lean * 0.38, -0.25)
  const gaze = clamp(6 * reach.x, -6, 6)
  const tilt = delta('pelvis:x') + delta('spine:x') + delta('chest:x')
  const elevation = clamp(-3.2 * reach.y - 0.23 * tilt, -9, 9)
  add('head:y', 0.65 * gaze - 0.4 * yaw, 0.85)
  add('neck:y', 0.35 * gaze - 0.2 * yaw, 0.5)
  add('head:x', 0.6 * elevation - 0.42 * pitch, 0.75)
  add('neck:x', 0.4 * elevation - 0.28 * pitch, 0.45)
  if (!offsets.length && !windows.size) return
  return {
    windows,
    apply(pose, u) {
      // Phase warp and its endpoint slopes stay finite. The sixth degree
      // envelope and its first two derivatives vanish at every authored key.
      for (const { row, value, lead, inertia } of offsets) {
        const t = u + lead * u * (1 - u)
        const pulse = (4 * t * (1 - t)) ** 3
        const response = 1 + inertia * (1 - 2 * t)
        pose[row.key] = clamp(pose[row.key] + value * pulse * response, row.min, row.max)
      }
    },
  }
}

// Where consecutive keys hand motion from one chain to another, a free
// proximal link can wind up without changing the through pose. A short
// zero-displacement quintic ends with the next segment's initial velocity.
export function anticipate(steps) {
  const allowed = ({ frame: f }) =>
    f.action.type === 'pose' &&
    f.action.coordination !== 0 &&
    !f.action.timing &&
    !['linear', 'mechanical'].includes(f.action.easing) &&
    !f.phase?.paths.length &&
    !f.phase?.delays.size &&
    !f.phase?.seat &&
    !f.phase?.startSeat &&
    !f.pose['root:ty'] &&
    !f.phase?.support?.some((n) => !n.endsWith('_foot')) &&
    !f.phase?.locks.some((g) => !g.spec.load)
  for (let i = 1; i < steps.length; i++) {
    const prev = steps[i - 1],
      next = steps[i]
    if (!allowed(prev) || !allowed(next) || !prev.curves.size || prev.air || next.air) continue
    const a = prev.frame.action,
      b = next.frame.action
    if (a.targets?.length || a.contacts?.length) {
      const constrained = [...(a.targets ?? []), ...(a.contacts ?? [])]
      if (constrained.some((g) => !g.effector.endsWith('_foot'))) continue
    }
    const gain = Math.min(a.coordination ?? 1, b.coordination ?? 1)
    for (const [key, c] of next.curves) {
      if (
        prev.curves.has(key) ||
        Object.hasOwn(a.joints ?? {}, key) ||
        !Object.hasOwn(b.joints ?? {}, key) ||
        !/^(upper_arm[LR]|spine|chest):/.test(key) ||
        Math.abs(c.change) < 15 ||
        !Number.isFinite(c.start)
      )
        continue
      const { min, max } = joints.get(key)
      const span = Math.min(0.24, prev.nominal * 0.38)
      const speed = gain * clamp((c.change / next.nominal) * 0.4, -60, 60)
      const available = speed > 0 ? c.start - min : max - c.start
      if (available < Math.abs(speed) * span * 0.25 || Math.abs(speed) < 6) continue
      const delay = 1 - span / prev.nominal
      prev.curves.set(key, {
        key,
        start: c.start,
        change: 0,
        delay,
        end: 1,
        anticipation: speed,
      })
    }
  }
}
