import { Vector3 } from 'three'
import { byBone, channels, digits } from './skeleton.js'
import { worldAxis, radians as rad } from './jointAxes.js'

const tolerance = 0.0005 // m
const unit = (t) => Math.max(0, Math.min(1, t))

// Capsule centre lines are local to the bones, in metres, fitted inside the
// rigid shells of optimus-motion.glb. Neighbouring hinge shells share space.
function shells(rig) {
  const parts = []
  function add(group, name, r, from, to, tip = name) {
    const start = rig.bones.get(name).bone
    const end = rig.bones.get(tip).bone
    const a = new Vector3(),
      b = new Vector3(),
      d = new Vector3()
    const p = new Vector3(...from),
      q = new Vector3(...to)
    parts.push({
      group,
      name,
      r,
      a,
      b,
      d,
      start,
      update() {
        a.copy(p).applyMatrix4(start.matrixWorld)
        b.copy(q).applyMatrix4(end.matrixWorld)
        d.subVectors(b, a)
      },
    })
  }
  add('body', 'pelvis', 0.094, [-0.04, 0, 0], [0.04, 0, 0])
  add('body', 'spine', 0.093, [0, 0.025, 0], [0, 0.069, 0])
  add('body', 'chest', 0.114, [0, 0.075, 0], [0, 0.22, 0])
  add('body', 'chest', 0.088, [-0.042, 0.19, 0], [0.042, 0.19, 0])
  add('body', 'neck', 0.06, [0, 0.01, 0], [0, 0.088, 0])
  add('body', 'head', 0.097, [0, 0.052, 0.006], [0, 0.103, 0.006])
  for (const s of ['L', 'R']) {
    const arm = 'arm' + s,
      leg = 'leg' + s
    add(arm, 'upper_arm' + s, 0.051, [0, 0.1, 0], [0, 0.273, 0])
    add(arm, 'forearm_roll' + s, 0.046, [0, 0, 0], [0, 0.212, 0])
    add(arm, 'hand' + s, 0.034, [0, 0.01, 0], [0, 0.085, 0])
    // Fold the proxy along with the digit. Collisions move the arm, not the
    // individual finger controls, so a grip and intentional fingertip contacts survive.
    for (const [digit] of digits)
      add(arm, digit + '01' + s, 0.011, [0, 0, 0], [0, 0.016, 0], digit + '03' + s)
    add(leg, 'thigh' + s, 0.08, [0, 0.074, 0], [0, 0.266, 0])
    add(leg, 'thigh' + s, 0.065, [0, 0.268, 0], [0, 0.413, 0])
    add(leg, 'shin' + s, 0.06, [0, 0, 0], [0, 0.315, 0])
    add(leg, 'foot' + s, 0.047, [0, 0.009, -0.067], [0, 0.133, -0.013])
    add(leg, 'toe' + s, 0.037, [0, 0, 0], [0, 0.059, 0])
  }
  return parts
}

function adjacent(a, b) {
  if (a.group === b.group) {
    if (a.name.startsWith('upper_arm')) return b.name.startsWith('forearm')
    if (a.name.startsWith('thigh')) return /^(thigh|shin)/.test(b.name)
    if (b.name === 'head') return a.name === 'neck'
    return true
  }
  if (
    a.group === 'body' &&
    (a.name === 'pelvis' || a.name === 'spine') &&
    b.name.startsWith('thigh')
  )
    return true
  return false
}

// Closest pair on two finite segments, including parallel or folded segments.
function closest(a, b, p, q) {
  const u = a.d,
    v = b.d,
    r = p.subVectors(a.a, b.a)
  const aa = u.lengthSq(),
    bb = v.lengthSq(),
    ab = u.dot(v)
  const ar = u.dot(r),
    br = v.dot(r)
  const denom = aa * bb - ab * ab
  let s = denom > 1e-14 ? unit((ab * br - bb * ar) / denom) : 0
  const t = unit((ab * s + br) / Math.max(bb, 1e-14))
  s = unit((ab * t - ar) / Math.max(aa, 1e-14))
  p.copy(a.a).addScaledVector(u, s)
  q.copy(b.a).addScaledVector(v, t)
  return p.distanceToSquared(q)
}

export function createCollisionSolver(rig) {
  const parts = shells(rig)
  const variables = new Map()
  // Shared ancestors rigidly move both points and cannot resolve penetration.
  // Prefer yielding with the arms over moving a load-bearing hip or the spine.
  function chain(part) {
    const result = []
    for (let b = part.start; b?.isBone; b = b.parent) {
      const name = b.name.replaceAll('.', '')
      if (name === 'pelvis') break
      if (/0[123][LR]$/.test(name)) continue
      for (const row of byBone.get(name)) {
        if (!variables.has(row.key)) {
          const weight = /^(spine|chest|clavicle)/.test(name)
            ? 0.09
            : /^(thigh|shin|foot|toe)/.test(name)
              ? 0.2
              : 1
          variables.set(row.key, {
            row,
            b,
            weight,
            axis: new Vector3(),
            pivot: new Vector3(),
            delta: 0,
          })
        }
        result.push(variables.get(row.key))
      }
    }
    return result
  }
  const pairs = []
  const chains = parts.map(chain)
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i],
        b = parts[j]
      if (adjacent(a, b)) continue
      const axes = []
      for (const v of chains[i]) if (!chains[j].includes(v)) axes.push({ v, sign: 1 })
      for (const v of chains[j]) if (!chains[i].includes(v)) axes.push({ v, sign: -1 })
      if (axes.length) pairs.push({ a, b, axes, r: a.r + b.r })
    }

  const p = new Vector3(),
    q = new Vector3(),
    normal = new Vector3(),
    arm = new Vector3()
  const dofs = [...variables.values()]
  // Infinitesimal world axes for ZYX increments in the rig's bind frame.
  function reset(pose) {
    for (const v of dofs) {
      const { axis, row, b } = v
      v.delta = 0
      v.active = false
      v.pivot.setFromMatrixPosition(b.matrixWorld)
      worldAxis(row, b, pose, axis)
    }
  }

  // Project the remaining normal separation onto the relative joint Jacobian.
  // Carry the deltas forward so overlapping capsules do not over-correct each other.
  function separate(pose, axes, depth) {
    let norm = 0.00015
    for (const term of axes) {
      const { v, sign } = term
      v.active = true
      const { key, min, max } = v.row
      const derivative = sign * arm.subVectors(p, v.pivot).cross(normal).dot(v.axis)
      depth -= derivative * v.delta
      const angle = pose[key] + v.delta / rad
      term.g = (derivative > 0 ? angle >= max : angle <= min) ? 0 : derivative
      norm += term.g * term.g * v.weight
    }
    if (depth <= 0) return
    for (const { v, g } of axes) {
      const { key, min, max } = v.row
      const step = v.delta / rad + (0.95 * g * v.weight * depth) / (norm * rad)
      v.delta = rad * Math.max(min - pose[key], -6, Math.min(max - pose[key], 6, step))
    }
  }

  // The palm and fingertip capsules enclose the thin shell with a safety
  // margin. Only reduce that margin for the expressly named surface pair.
  // All other pairs (including adjacent fingers against the target) stay live.
  function proxy(id) {
    return id.replace(/0[23]([LR])$/, '01$1')
  }
  let configured
  function configure(specs) {
    if (configured === specs || (!specs.length && configured?.length === 0)) return
    configured = specs
    for (const pair of pairs) pair.r = pair.a.r + pair.b.r
    for (const spec of specs) {
      if (typeof spec.target !== 'string' || spec.space === 'bone') continue
      const id = proxy(rig.kinematics.landmarks.get(spec.effector).bone)
      const other = proxy(rig.kinematics.landmarks.get(spec.target).bone)
      for (const pair of pairs) {
        const { a, b } = pair
        if ((a.name === id && b.name === other) || (b.name === id && a.name === other)) {
          const skin = (name) =>
            name.startsWith('hand') ? 0.015 : /01[LR]$/.test(name) ? 0.006 : 0.003
          const allowance = Math.min(spec.tolerance ?? 0.02, skin(id) + skin(other))
          pair.r = a.r + b.r - allowance
        }
      }
    }
    priorInput = null
  }
  function evaluate(pose, project, visit) {
    if (!visit) rig.articulate(pose)
    for (const part of parts) part.update()
    let worst = 0
    for (const { a, b, axes, r } of pairs) {
      if (
        Math.abs(a.a.y - b.a.y) > r + Math.abs(a.d.y) + Math.abs(b.d.y) ||
        Math.abs(a.a.x - b.a.x) > r + Math.abs(a.d.x) + Math.abs(b.d.x) ||
        Math.abs(a.a.z - b.a.z) > r + Math.abs(a.d.z) + Math.abs(b.d.z)
      )
        continue
      const dist2 = closest(a, b, p, q)
      if (dist2 >= r * r) continue
      const distance = Math.sqrt(dist2)
      if (project || visit) {
        if (!worst && project) reset(pose)
        normal.subVectors(p, q)
        if (distance < 1e-7) normal.crossVectors(a.d, b.d)
        if (normal.lengthSq() < 1e-14) normal.setFromMatrixColumn(a.start.matrixWorld, 0)
        normal.normalize()
        if (visit) visit(axes, p, normal, r - distance)
        else separate(pose, axes, r - distance)
      }
      worst = Math.max(worst, r - distance)
    }
    return worst
  }
  function project(pose, best) {
    const work = { ...pose }
    for (let i = 0; i < 20; i++) {
      // Small residuals in a closed chain need several more normal steps.
      // Only restart from a relaxed pose for a genuinely deep overlap.
      if ((i === 8 || i === 14) && best > 0.005) {
        // At a locked hinge the normal can point outside joint limits.
        // Relax only the affected chains, then project from that new seed.
        evaluate(pose, true)
        Object.assign(work, pose)
        for (const { row, active } of dofs) if (active) work[row.key] *= i === 8 ? 0.8 : 0.65
      } else {
        for (const { row, delta } of dofs)
          if (delta)
            work[row.key] = Math.min(row.max, Math.max(row.min, work[row.key] + delta / rad))
      }
      const depth = evaluate(work, true)
      if (depth < best) {
        Object.assign(pose, work)
        best = depth
        if (best < tolerance) return best
      }
    }
    rig.articulate(pose)
    return best
  }
  const relative = channels.filter((r) => r.bone && r.bone !== 'root' && r.bone !== 'pelvis')
  let priorInput, priorResult, priorDepth
  function solve(pose, previous) {
    const d = evaluate(pose, true)
    if (d < tolerance) {
      priorInput = null
      return d
    }
    // Warm start from a fraction of the previous correction. A large overlap
    // can have two valid exits, and switching between them causes popping.
    const input = { ...pose }
    if (previous && priorInput) {
      const work = { ...pose }
      let delta = 0
      for (const { key } of relative)
        delta = Math.max(
          delta,
          Math.abs(pose[key] - priorInput[key]),
          Math.abs(previous[key] - priorResult[key]),
        )
      if (delta === 0) {
        for (const { row } of dofs) pose[row.key] = priorResult[row.key]
        rig.articulate(pose)
        return priorDepth
      }
      if (delta < 10) {
        for (const { row } of dofs) {
          const { key, min, max } = row
          work[key] = Math.min(
            max,
            Math.max(min, work[key] + 0.87 * (priorResult[key] - priorInput[key])),
          )
        }
        let d2 = evaluate(work, true)
        if (d2 > tolerance) d2 = project(work, d2)
        if (d2 < d) {
          Object.assign(pose, work)
          priorInput = input
          priorResult = { ...pose }
          priorDepth = d2
          return d2
        }
        evaluate(pose, true)
      }
    }
    const result = project(pose, d)
    priorInput = input
    priorResult = { ...pose }
    priorDepth = result
    return result
  }
  // Look ahead before sweeping a straight joint path through a body shell.
  // Spread the deepest separating correction over a smooth neighbourhood.
  // This steers the approach onto one side of a capsule before the axes cross.
  function route(step, phase) {
    if (!phase || phase.action.easing === 'linear' || phase.action.easing === 'mechanical')
      return
    configure(phase.specs)
    const sample = step.sample
    const bends = []
    step.sample = (u) => {
      const pose = sample(u)
      if (u <= 0 || u >= 1) return pose
      for (const { center, changes } of bends) {
        const t = u < center ? u / center : (1 - u) / (1 - center)
        const strength = t * t * (3 - 2 * t)
        for (const [row, delta] of changes) {
          const value = pose[row.key] + delta * strength
          pose[row.key] = Math.min(row.max, Math.max(row.min, value))
        }
      }
      return pose
    }
    for (let pass = 0; pass < 3; pass++) {
      let center,
        worst = 0.0007,
        hit
      for (let i = 1; i < 10; i++) {
        const pose = step.sample(i / 10)
        const depth = evaluate(pose, false)
        if (depth > worst) {
          worst = depth
          center = i / 10
          hit = pose
        }
      }
      if (!hit) break
      const work = { ...hit }
      if (solve(work) >= worst) break
      const changes = []
      for (const { row } of dofs) {
        const delta = work[row.key] - hit[row.key]
        if (Math.abs(delta) > 0.01) changes.push([row, delta * 1.18])
      }
      // If two capsule axes cross, the nearest separating normal can
      // reverse from one sample to the next. Test an outward arc on the
      // involved free shoulder(s), keeping it only if the sweep improves.
      if (!pass && worst > 0.01) {
        const candidates = changes.filter(([row]) => {
          if (
            !/^upper_arm[LR]$/.test(row.bone) ||
            row.axis !== 'z' ||
            phase.action.timing?.[row.key]
          )
            return false
          const side = row.bone.endsWith('L') ? 'left_' : 'right_'
          return !phase.locks.some(
            (g) => g.effector.startsWith(side) && !/_(foot|knee|heel|toe)$/.test(g.effector),
          )
        })
        if (candidates.length) {
          const lever = rig.kinematics.height * rig.kinematics.proportions.arm
          const angle = Math.atan2(2 * worst, lever / 3) / rad
          const arc = { center, changes: candidates.map(([r]) => [r, angle]) }
          bends.push(arc)
          let swept = 0
          for (let i = 1; i < 12; i++)
            swept = Math.max(swept, evaluate(step.sample(i / 12), false))
          if (swept < worst * 0.6) continue
          bends.pop()
        }
      }
      bends.push({ center, changes })
    }
    priorInput = null
  }
  return {
    solve,
    configure,
    route,
    constraints: (visit) => evaluate(null, false, visit),
    penetration: (pose) => evaluate(pose, false),
  }
}
