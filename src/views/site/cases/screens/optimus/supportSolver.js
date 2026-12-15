import { Vector3 } from 'three'
import { centerOfMass } from './physics.js'
import { joints } from './skeleton.js'

const candidates = [
  'seat',
  ...['left_', 'right_'].flatMap((side) =>
    ['foot', 'heel', 'toe', 'knee', 'palm'].map((name) => side + name),
  ),
]
const cross = (a, b, c) => (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)

function hull(points) {
  points.sort((a, b) => a.x - b.x || a.z - b.z)
  function half(list) {
    const out = []
    for (const p of list) {
      while (out.length >= 2 && cross(out.at(-2), out.at(-1), p) <= 0) out.pop()
      out.push(p)
    }
    out.pop()
    return out
  }
  return half(points).concat(half(points.reverse()))
}

export function project(center, polygon) {
  let inside = true,
    min = Infinity
  const delta = new Vector3()
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length]
    if (cross(a, b, center) < 0) inside = false
    const x = b.x - a.x,
      z = b.z - a.z
    const u = Math.max(
      0,
      Math.min(1, ((center.x - a.x) * x + (center.z - a.z) * z) / (x * x + z * z || 1)),
    )
    const dx = a.x + u * x - center.x,
      dz = a.z + u * z - center.z
    const d = dx * dx + dz * dz
    if (d < min) {
      min = d
      delta.set(dx, 0, dz)
    }
  }
  return inside ? delta.setScalar(0) : delta
}

// Only infer landing positions for free feet with no specified target.
// In a rolled pose the vertical projection of an elevated foot may lie
// beyond the root's travel, or across its stance partner after recovery.
// Reserve the bind hip width in the commanded heading before creating a
// world anchor. Existing locks and explicitly adducted legs are untouched.
export function placeFreeFoot(k, name, pose, point, previousSupport, fixed) {
  const left = name === 'left_foot'
  const side = left ? 1 : -1
  const yaw = (pose['root:y'] * Math.PI) / 180
  const lateral = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
  const width = k.proportions.hips * k.height
  const opposite = left ? 'right_foot' : 'left_foot'
  const anchor = fixed.find((c) => c.effector === opposite && c.load)
  if (!anchor && previousSupport?.length && !previousSupport.some((s) => s.endsWith('_foot'))) {
    point.addScaledVector(lateral, (-side * width) / 2)
    for (const axis of ['x', 'z']) {
      const { min, max } = joints.get('root:t' + axis)
      point[axis] = Math.max(min, Math.min(max, point[axis]))
    }
    point.addScaledVector(lateral, (side * width) / 2)
  }
  if (anchor && Array.isArray(anchor.target) && pose[left ? 'thighL:z' : 'thighR:z'] >= 0) {
    const span =
      point
        .clone()
        .sub(new Vector3(...anchor.target))
        .dot(lateral) * side
    if (span < width) point.addScaledVector(lateral, side * (width - span))
  }
}

// A mesh minimum is a non-penetration bound, not evidence for load bearing.
// Only a geometrically present, permitted patch contributes to the support hull.
export function measureSupport(rig, requested, seat, airborne = false) {
  const k = rig.kinematics
  const active = [],
    missing = [],
    patches = []
  const center = centerOfMass(rig)
  const normal = new Vector3()
  for (const name of airborne ? [] : (requested ?? candidates)) {
    const part = name.split('_').at(-1)
    const point = k.contact(name)
    const seated = part === 'seat' && seat
    const distance = seated
      ? point.distanceTo(new Vector3(...seat))
      : Math.abs(point.y - k.ground)
    const facing = k.normal(name, normal).y
    const present =
      distance < (part === 'knee' ? 0.04 : 0.018) &&
      (part === 'toe' || part === 'heel' || part === 'knee' || facing < -0.55)
    if (!present) {
      if (requested) missing.push(name)
      continue
    }
    if (
      !requested &&
      (part === 'heel' || part === 'toe') &&
      active.includes(name.split('_')[0] + '_foot')
    )
      continue
    active.push(name)
    // Only include the far ends of a sole if they also touch the ground.
    const radius = part === 'seat' ? 0.085 : part === 'foot' ? 0.038 : 0.026
    if (part === 'seat') k.patchCenter(name, point)
    const points = [point]
    if (part === 'foot') {
      for (const end of ['heel', 'toe']) {
        const edge = k.point(name.replace('foot', end))
        if (Math.abs(edge.y - k.ground) < 0.012) points.push(edge)
      }
    }
    for (const p of points)
      for (const sign of [-1, 1]) {
        patches.push({ x: p.x + radius * sign, z: p.z }, { x: p.x, z: p.z + radius * sign })
      }
  }
  const polygon = hull(patches)
  const shift = project(center, polygon)
  return {
    center: center.toArray(),
    polygon,
    shift,
    error: shift.length(),
    active,
    missing,
    airborne,
    unsupported: !airborne && !active.length,
  }
}

// A requested arrival is not yet a lock. Check only the patches required
// at this instant, independently of which other shells happen to be low.
export function auditSupport(rig, state, airborne, arrival) {
  const planned = airborne
    ? []
    : (arrival ??
      state?.support ??
      state?.holds?.filter((c) => c.load).map((c) => c.effector) ??
      [])
  const seat = state?.seat
  const area = measureSupport(rig, arrival ?? state?.support, seat, airborne)
  const observed =
    arrival || state?.support
      ? measureSupport(rig, undefined, seat, airborne).active
      : area.active
  // A heel and toe can both be part of a loaded sole. Check a requested
  // subpatch by name even if the inferred hull collapsed it into the foot.
  const required =
    planned.length && !arrival && !state?.support
      ? measureSupport(rig, planned, seat, airborne)
      : area
  const allowed = new Set(planned)
  for (const part of planned) {
    if (/_(toe|heel|foot)$/.test(part)) allowed.add(part.split('_')[0] + '_foot')
  }
  const shells = airborne ? [] : rig.kinematics.floorParts()
  const unexpected = planned.length ? observed.filter((name) => !allowed.has(name)) : []
  const incidental = shells.filter((id) => {
    const side = id.endsWith('L') ? 'left_' : 'right_'
    const patch = /^(toe|foot)/.test(id)
      ? side + 'foot'
      : /^(hand|thumb|index|middle|ring|pinky)/.test(id)
        ? side + 'palm'
        : id.startsWith('shin')
          ? side + 'knee'
          : id === 'pelvis'
            ? 'seat'
            : null
    return !patch || (planned.length > 0 && !allowed.has(patch))
  })
  return {
    ...area,
    planned,
    observed,
    unexpected,
    shells,
    incidental,
    missing: [...new Set([...required.missing, ...(state?.dropped ?? [])])],
    unsupported: !airborne && !observed.length,
  }
}
