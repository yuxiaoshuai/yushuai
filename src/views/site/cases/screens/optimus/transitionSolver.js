import { MathUtils, Vector3 } from 'three'
import { createGoal } from './constraints.js'
import { createIKSolver } from './ikSolver.js'
import { measureSupport } from './supportSolver.js'
import { channels } from './skeleton.js'
import { levelDigits } from './fingers.js'
import { segment, travelTime } from './trajectory.js'

// A transfer can have two perfectly grounded endpoints and no supporting
// surface anywhere between them. Search for an overlap of the departing and
// arriving patches, then follow each world anchor up to / away from that pose.
export function createTransitionSolver(rig, collision) {
  let ik
  const k = rig.kinematics
  const height = k.topology.pelvis.worldPosition[1] - k.ground

  function anchors(pose, requested) {
    rig.applyFrame(pose)
    return measureSupport(rig, requested).active.map((effector) =>
      createGoal(rig, {
        effector,
        mode: 'lock',
        load: true,
        target: k.contact(effector).toArray(),
        orientation: effector.endsWith('_knee') ? undefined : k.normal(effector).toArray(),
      }),
    )
  }

  function bridge(sample, first, last, action) {
    let lo = 0,
      hi = 1
    for (let i = 0; i < 9; i++) {
      const t = (lo + hi) / 2
      // The unknown vertical root translation cancels in the difference.
      // This bisection only needs FK, not a mesh scan to place the root.
      rig.articulate(sample(t))
      if (k.contact(first.effector).y < k.contact(last.effector).y) lo = t
      else hi = t
    }
    const u = MathUtils.clamp((lo + hi) / 2, 0.25, 0.75)
    const reference = sample(u)
    const pose = { ...reference }
    rig.applyFrame(pose)
    const goals = [first, last]
    for (const goal of goals) levelDigits(rig, pose, goal.effector, action.joints)
    // Aim the pelvis between the anchors before refining contact. Treat the
    // target as a soft bias: contact and collision must still be feasible.
    const a = first.resolve().position
    const b = last.resolve().position
    const center = a.clone().lerp(b, 0.5)
    const size = a.distanceToSquared(center)
    center.y = k.ground + Math.sqrt(Math.max((height * 0.6) ** 2, (height * 0.92) ** 2 - size))
    // Wider spans leave the loaded chains less freedom for COM correction.
    const gain = action.constraints?.balance ?? 1
    const weight = 0.15 * gain * MathUtils.clamp((height * 0.5) / a.distanceTo(b), 0.4, 1)
    const mass = createGoal(rig, { effector: 'pelvis', target: center.toArray(), weight })
    ik.solve(pose, gain ? [...goals, mass] : goals, { grounded: true, iterations: 18 })
    ik.solve(pose, goals, { grounded: true, iterations: 8 })
    if (collision.solve(pose) > 0.001) return
    rig.applyFrame(pose)
    const area = measureSupport(rig, [first.effector, last.effector])
    if (area.missing.length || !goals.every((goal) => goal.error().satisfied)) return
    let cost = area.error
    for (const { key, min, max } of channels)
      cost += ((pose[key] - reference[key]) / (max - min)) ** 2
    return { first, last, pose, cost }
  }

  // The unweighted limb can hit the floor early and lift the stance patch.
  // Give the free chain a clearance target as well as solving the anchor.
  // Use the same regularization on either side of load transfer. Otherwise
  // a second anchor can force a different wrist branch for a single frame.
  const playback = { minimumDamping: 0.12, precision: 0.0005 }
  function project(pose, lock, free, iterations, refinement) {
    let n = ik.solve(pose, [lock], { iterations, grounded: true, ...refinement })
    if (!free) return n
    const gap = k.contact(lock.effector).y - lock.spec.target[1]
    if (gap > 0.005) {
      const p = k.contact(free.effector)
      const swing = createGoal(rig, {
        effector: free.effector,
        target: p.setY(p.y + gap).toArray(),
        weight: 0.01,
        load: true,
      })
      n += ik.solve(pose, [lock, swing], { grounded: true, iterations: 7 })
    }
    return n
  }

  // Keep both contacts through the change of load when their span is large.
  // Give up the extra overlap before asking a joint to change branch.
  function overlap(pose, first, last, toward, gain) {
    const area = measureSupport(rig, [toward.effector])
    if (area.error < height * 0.2) return
    const trial = { ...pose }
    const offset = area.shift.multiplyScalar(0.4).clampLength(0, height * 0.145)
    const center = k.point('pelvis').add(offset.multiplyScalar(gain))
    const load = createGoal(rig, { effector: 'pelvis', target: center.toArray(), weight: 0.28 })
    ik.solve(trial, [first, last, load], { grounded: true, iterations: 10 })
    ik.solve(trial, [first, last], { grounded: true, iterations: 5 })
    if (collision.solve(trial) > 0.001) return
    rig.applyFrame(trial)
    if (!first.error().satisfied || !last.error().satisfied) return
    if (measureSupport(rig, [toward.effector]).error + 0.02 >= area.error) return
    for (const { key, min, max, unit } of channels) {
      const limit = Math.min((max - min) * 0.32, unit === '°' ? 32 : Infinity)
      if (Math.abs(pose[key] - trial[key]) > limit) return
    }
    return trial
  }

  function lean(pose, goal, v, gain) {
    const area = measureSupport(rig)
    if (area.unsupported || area.error < 0.05 * height) return
    const candidate = { ...pose }
    const offset = area.shift
      .clampLength(0, height * 0.16)
      .multiplyScalar(gain * 4 * v * (1 - v))
    const center = k.point('pelvis').add(offset)
    const load = createGoal(rig, { effector: 'pelvis', target: center.toArray(), weight: 0.08 })
    ik.solve(candidate, [goal, load], { grounded: true, iterations: 5 })
    if (!goal.error().satisfied || measureSupport(rig).error >= area.error) return
    for (const { key, unit } of channels)
      if (unit === '°' && Math.abs(candidate[key] - pose[key]) > 18) return
    Object.assign(pose, candidate)
  }

  function route(step, phase) {
    if (!phase?.support?.length || phase.seat || phase.startSeat || phase.paths.length) return
    const retained = phase.locks[0]
    if (
      retained &&
      (phase.locks.length > 1 ||
        !retained.spec.load ||
        phase.support.length < 2 ||
        retained.spec.mode !== 'lock' ||
        !Array.isArray(retained.spec.target) ||
        Number.isFinite(retained.spec.remaining))
    )
      return
    const { sample } = step
    const from = sample(0),
      to = sample(1)
    let gap = false
    for (const t of [0.5, 0.75, 0.25, 0.375, 0.625]) {
      rig.applyFrame(sample(t))
      if (retained ? retained.error().position > 0.06 : measureSupport(rig).unsupported) {
        gap = true
        break
      }
    }
    // A rolling sole can stay low while sliding a full leg length. If a
    // new patch can take load earlier, use it before moving the old one.
    const relocating = new Set()
    if (!gap && !retained) {
      rig.applyFrame(from)
      for (const goal of phase.goals) {
        if (!goal.spec.load || !Array.isArray(goal.spec.target)) continue
        const point = k.contact(goal.effector)
        if (
          Math.abs(point.y - k.ground) < 0.018 &&
          point.distanceTo(goal.resolve().position) > height * 0.5
        )
          relocating.add(goal.effector)
      }
    }
    if (!gap && !relocating.size) return
    ik ??= createIKSolver(rig, collision)
    collision.configure(phase.specs)
    let best
    if (retained) best = { first: retained, last: retained }
    else {
      const prior = anchors(from).filter(
        (g) =>
          !phase.action.contacts?.some(
            (c) => c.mode === 'release' && c.effector === g.effector,
          ),
      )
      const next = anchors(to, phase.support).filter((g) => !relocating.has(g.effector))
      let tries = 0
      for (const first of prior) {
        for (const last of next) {
          if (first.effector === last.effector || ++tries > 4) continue
          const candidate = bridge(sample, first, last, phase.action)
          if (candidate && (!best || best.cost > candidate.cost)) best = candidate
        }
      }
    }
    if (!best) return
    trace(step, phase, from, to, retained, best)
  }

  function trace(step, phase, from, to, retained, { first, last, pose: middle }) {
    const { sample } = step
    const balance = phase.action.constraints?.balance ?? 1
    const count = retained ? 12 : 14
    let arrival, release
    if (balance && middle && first.position.distanceTo(last.position) > height * 0.5) {
      // Re-evaluate the mass projection after each accepted increment.
      // Never extend the overlap at the expense of either anchor.
      const extend = (toward) => {
        rig.applyFrame(middle)
        const trial = overlap(middle, first, last, toward, balance)
        if (!trial) return
        rig.applyFrame(trial)
        return overlap(trial, first, last, toward, balance) ?? trial
      }
      arrival = extend(first)
      release = extend(last)
    }
    const lower = count / 2 - Number(!!arrival)
    const upper = count / 2 + Number(!!release)
    const frames = []
    let duration = 0
    const markers = [...k.landmarks.keys()]
    const previous = markers.map(() => new Vector3())
    const point = new Vector3()
    // Trace a bounded number of contact-constrained knots, then redistribute
    // their time by actual shell travel to slow down folded configurations.
    for (let i = 0; i <= count; i++) {
      const entering = i <= count / 2
      const v = Math.min(1, entering ? i / lower : (count - i) / (count - upper))
      const start = entering ? from : to
      const pose = retained ? { ...sample(i / count) } : { ...start }
      if (i && i < count) {
        if (retained) project(pose, retained, null, 8)
        else {
          const contact = (i < count / 2 ? arrival : i > count / 2 ? release : null) ?? middle
          for (const { key } of channels)
            pose[key] = MathUtils.lerp(start[key], contact[key], v)
          if (i < lower || i > upper) {
            project(pose, entering ? first : last, entering ? last : first, 7)
            if (balance) lean(pose, entering ? first : last, v, balance)
          }
        }
        collision.solve(pose)
      }
      rig.applyFrame(pose)
      let travel = 0
      for (let j = 0; j < markers.length; j++) {
        k.point(markers[j], point)
        travel = Math.max(travel, point.distanceTo(previous[j]))
        previous[j].copy(point)
      }
      if (i) {
        // Leave headroom for peak rates at reversals and IK refinement.
        const linear = travelTime(frames.at(-1).pose, {
          pose,
          action: { duration: 0, easing: 'linear' },
        })
        const dt = Math.max(2.65 * linear, travel / 3.6)
        duration += Math.max(dt, step.duration / (count * 2))
      }
      frames.push({ pose, time: duration, action: {}, knot: true })
    }
    // One simultaneous fairing pass on the constrained path. Read an
    // immutable neighbourhood so left-to-right and right-to-left transfers
    // have the same bias. Keep the original knot if projection fails.
    const source = frames.map((f) => f.pose)
    for (let i = 1; i < count; i++) {
      const frame = frames[i]
      const both = i >= lower && i <= upper && !retained
      const candidate = { ...frame.pose }
      const fraction =
        (frame.time - frames[i - 1].time) / (frames[i + 1].time - frames[i - 1].time)
      for (const { key } of channels) {
        const chord = MathUtils.lerp(source[i - 1][key], source[i + 1][key], fraction)
        candidate[key] = MathUtils.lerp(candidate[key], chord, 0.55)
      }
      const goals = both ? [first, last] : [i < lower ? first : last]
      ik.solve(candidate, goals, { iterations: 5, grounded: true, minimumDamping: 0.08 })
      if (collision.solve(candidate) > 0.0005) continue
      rig.applyFrame(candidate)
      if (goals.every((g) => g.error().satisfied)) frame.pose = candidate
    }
    // Give narrow intervals time to turn between two long arcs. Redistribute
    // within the same time budget. Reserve extra time for braking at arrival.
    const lengths = frames.slice(1).map((f, i) => f.time - frames[i].time)
    const filtered = lengths.map((span, i) => {
      const a = lengths[i - 1],
        b = lengths[i + 1]
      return (
        Math.max(span, 0.35 * (a ?? span) + 0.35 * (b ?? span) + 0.3 * span) *
        (!a ? 1.3 : !b ? 1.85 : 1)
      )
    })
    const scale = duration / filtered.reduce((a, b) => a + b)
    for (let i = 1; i <= count; i++)
      frames[i].time = frames[i - 1].time + filtered[i - 1] * scale
    const intervals = frames.slice(1).map((end, i) => segment(frames[i], end))
    step.knots = intervals
    step.duration = Math.max(step.duration, duration)
    step.sample = (progress) => {
      const t = progress * duration
      let i = 0
      while (i + 1 < intervals.length && t > frames[i + 1].time) i++
      const result = intervals[i].sample((t - frames[i].time) / intervals[i].duration)
      // Keep explicit channel windows independent of the retimed support path.
      if (!phase.action.timing && !phase.delays.size) return result
      const pose = { ...result }
      const original = sample(progress)
      for (const { key, bone } of channels)
        if (phase.action.timing?.[key] || phase.delays.has(bone)) pose[key] = original[key]
      return pose
    }
    if (retained) return
    step.transfer = (pose, progress) => {
      const entering = progress * duration <= frames[count / 2].time
      const goal = entering ? first : last
      if (
        progress * duration >= frames[lower].time &&
        progress * duration <= frames[upper].time
      ) {
        const iterations = ik.solve(pose, [first, last], {
          grounded: true,
          iterations: 5,
          ...playback,
        })
        return { goals: [first, last], iterations }
      }
      // Stay on the precomputed branch near folded wrist singularities.
      const iterations = project(pose, goal, entering ? last : first, 4, playback)
      return { goals: [goal], iterations }
    }
  }
  return { route }
}
