import { MathUtils, Vector3 } from 'three'
import { joints } from './skeleton.js'
import { createBalanceSolver } from './balance.js'
import { createCollisionSolver } from './collision.js'
import { absorb, centerOfMass, gravity, spinCurve } from './physics.js'
import { createContactSolver, advanceContacts } from './contactSolver.js'
import { auditSupport } from './supportSolver.js'
import { createDiagnostics } from './motionDiagnostics.js'
import { createTransitionSolver } from './transitionSolver.js'
import { connectSegments } from './trajectory.js'

const { smoothstep, clamp, lerp } = MathUtils
const tx = 'root:tx',
  ty = 'root:ty',
  tz = 'root:tz'
const sides = ['L', 'R']
const up = new Vector3(0, 1, 0)
const tau = 2 * Math.PI

// A completed interval of positive ground clearance is a free flight,
// irrespective of which joints, directions or number of turns the model chose.
function flights(frames) {
  const windows = []
  let start = -1
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].pose[ty] > 0 && start < 0) start = i - 1
    if (!frames[i].pose[ty] && start >= 0) {
      windows.push({ start, end: i })
      start = -1
    }
  }
  return windows
}

export function createDynamics(rig) {
  const balance = createBalanceSolver(rig),
    contacts = createCollisionSolver(rig)
  const spatial = createContactSolver(rig, balance, contacts)
  const transitions = createTransitionSolver(rig, contacts)
  const diagnostics = createDiagnostics(rig)
  const ankle = (s) => rig.bones.get('foot' + s).bone
  const neutralFeet = {}
  // Bind offsets independent of the first rendered pose.
  for (const s of sides) {
    const shin = rig.bones.get('shin' + s),
      thigh = rig.bones.get('thigh' + s)
    neutralFeet[s] = rig.bones
      .get('foot' + s)
      .pos.clone()
      .applyQuaternion(shin.rest)
      .add(shin.pos)
      .applyQuaternion(thigh.rest)
      .add(thigh.pos)
      .setY(0)
  }
  const offset = new Vector3(),
    anchor = new Vector3(),
    foot = new Vector3()
  const root = rig.bones.get('root').bone
  function translate(delta) {
    root.position.add(delta)
    root.updateWorldMatrix(false, true)
  }
  // Project weighted ankle anchors onto the floor. Ease off if the legs
  // are not supporting the body, or the user specified a travel target.
  function plant(pose) {
    const pelvis = rig.bones.get('pelvis').bone.matrixWorld.elements
    const strength =
      smoothstep(pelvis[5], 0.45, 0.85) *
      (1 - smoothstep(Math.hypot(pose[tx], pose[tz]), 0.01, 0.18))
    if (!strength) return
    const yaw = (pose['root:y'] * tau) / 360
    offset.set(0, 0, 0)
    let total = 0
    const lower = Math.min(...sides.map((s) => ankle(s).matrixWorld.elements[13]))
    for (const side of sides) {
      foot.setFromMatrixPosition(ankle(side).matrixWorld)
      const weight = 1 - smoothstep(foot.y - lower, 0.0002, 0.007)
      if (!weight) continue
      anchor.copy(neutralFeet[side]).applyAxisAngle(up, yaw)
      offset.x += (anchor.x + pose[tx] - foot.x) * weight
      offset.z += (anchor.z + pose[tz] - foot.z) * weight
      total += weight
    }
    const contact = 1 - smoothstep(lower, 0.115, 0.165)
    if (total > 0 && contact) {
      offset.multiplyScalar((strength * contact) / total).clampLength(0, 0.34)
      pose[tx] += offset.x
      pose[tz] += offset.z
      translate(offset)
    }
  }
  function project(pose, weight, previous) {
    contacts.configure([])
    const stages = { interpolated: { ...pose } }
    stages.ik = stages.interpolated
    balance.solve(pose, weight)
    stages.balance = { ...pose }
    const left = pose['thighL:z'],
      right = pose['thighR:z']
    const depth = contacts.solve(pose, previous)
    // If contact resolution moved the stance legs, try a second projection
    // onto the sole plane. Keep it only when it preserves the separation.
    const displacement = Math.abs(pose['thighL:z'] - left) + Math.abs(pose['thighR:z'] - right)
    if (weight && displacement > 0.1) {
      const candidate = { ...pose }
      balance.solve(candidate, weight, smoothstep(displacement, 0.1, 4))
      if (contacts.penetration(candidate) <= Math.max(depth, 0.0005))
        Object.assign(pose, candidate)
    }
    rig.applyFrame(pose)
    if (weight === 1 && pose[ty] === 0) plant(pose)
    stages.collision = { ...pose }
    return { stages, depth, iterations: 0 }
  }
  // Keep the input of a projection distinct from the pose actually displayed.
  // Waiting, resuming, and planning across turns must never project the output
  // as a fresh instruction. This applies even if a tick skips a whole segment.
  function key(previous, input, action) {
    const start = { pose: previous.actual, lift: previous.lift }
    if (action.type === 'wait') {
      return {
        ...previous,
        action,
        state: advanceContacts(previous.state, action.duration),
        phase: null,
        frozen: true,
      }
    }
    if (
      (action.type === 'stand' && (previous.state || previous.lift)) ||
      (action.type === 'pose' &&
        (action.targets ||
          action.contacts ||
          action.constraints ||
          action.support ||
          previous.state))
    ) {
      const phase = spatial.prepare(action, start, { ...input }, previous.state)
      return {
        pose: phase.end.pose,
        actual: phase.end.pose,
        lift: phase.lift,
        goals: phase.goals,
        action,
        phase,
        state: phase.state,
        result: phase.end,
      }
    }
    const actual = { ...input }
    const result = project(actual, actual[ty] ? 0 : 1)
    return { action, pose: input, actual, lift: 0, state: null, result }
  }
  function boundary(frame) {
    if (frame.phase) {
      rig.applyFrame(frame.actual, frame.lift)
      return { center: centerOfMass(rig), changes: [] }
    }
    const { pose } = frame
    const result = { ...pose, [ty]: 0 }
    project(result, 1)
    const changes = []
    for (const key of Object.keys(result))
      if (Math.abs(result[key] - pose[key]) > 1e-5)
        changes.push([joints.get(key), result[key] - pose[key]])
    return { center: centerOfMass(rig), changes }
  }

  function fitFlight(start, end, frames, steps) {
    const from = frames[start],
      to = frames[end]
    const span = to.time - from.time
    const launch = boundary(from),
      landing = boundary(to)
    const a = launch.center,
      b = landing.center
    const count = Math.min(56, Math.max(20, 6 * (end - start)))
    const samples = []
    let i = start
    for (let j = 0; j <= count; j++) {
      const t = from.time + (span * j) / count
      while (i + 1 < end && t > frames[i + 1].time) i++
      samples.push({
        ...steps[i].sample(clamp((t - frames[i].time) / steps[i].duration, 0, 1)),
      })
    }
    const spin = spinCurve(rig, samples)
    // Infer the apex from the requested clearances and actual shape.
    // Fit one gravity arc to the COM, never bounce the root off individual toes.
    let peak = Math.max(a.y, b.y),
      minTime = 0
    for (let j = 1; j < count; j++) {
      const pose = samples[j],
        u = j / count
      spin?.(pose, u)
      rig.applyFrame(pose)
      const c = centerOfMass(rig)
      peak = Math.max(peak, c.y)
      const needed = c.y - pose[ty] - lerp(a.y, b.y, u)
      minTime = Math.max(
        minTime,
        Math.sqrt(Math.max(0, (2 * needed) / (gravity * u * (1 - u)))),
      )
    }
    // Weight the intent in height more strongly than slow model timings.
    const target =
      Math.sqrt((2 * (peak - a.y)) / gravity) + Math.sqrt((2 * (peak - b.y)) / gravity)
    const turns = Math.max(
      ...['root:x', 'root:y', 'root:z'].map((k) => Math.abs(to.pose[k] - from.pose[k]) / 360),
    )
    const duration = clamp(Math.max(minTime * 1.025, target, turns / 1.65), 0.16, 1.26)
    const vy = (b.y - a.y) / duration + 0.5 * gravity * duration
    return { a, b, spin, duration, vy, start, end, launch, landing }
  }

  function plan(frames, steps) {
    steps.forEach((step, i) => {
      if (!frames[i].pose[ty] && !frames[i + 1].pose[ty]) {
        const phase = frames[i + 1].phase
        contacts.route(step, phase)
        transitions.route(step, phase)
      }
    })
    const ranges = flights(frames)
    // Distribute a fraction of the available airtime by the distance the
    // joints must cover. Global spin already has its own momentum integral.
    for (const { start, end } of ranges) {
      const parts = steps.slice(start, end)
      if (
        frames
          .slice(start + 1, end + 1)
          .some((f) => f.action.timing || ['mechanical', 'linear'].includes(f.action.easing))
      )
        continue
      const distances = parts.map((step) => {
        let longest = 0
        for (const { key, change } of step.curves.values()) {
          const row = joints.get(key)
          if (row.unit === '°' && row.bone !== 'root')
            longest = Math.max(longest, Math.abs(change))
        }
        return longest
      })
      const total = distances.reduce((a, b) => a + b)
      if (!total) continue
      const span = frames[end].time - frames[start].time
      parts.forEach((step, i) => {
        step.duration = lerp(step.duration, (span * distances[i]) / total, 0.42)
        if (i + start + 1 < end)
          frames[i + start + 1].time = frames[i + start].time + step.duration
      })
    }
    if (ranges.length) connectSegments(steps)
    const arcs = ranges.map(({ start, end }) => fitFlight(start, end, frames, steps))
    for (const arc of arcs) {
      const span = frames[arc.end].time - frames[arc.start].time
      for (let i = arc.start; i < arc.end; i++) steps[i].duration *= arc.duration / span
    }
    // The flight fit and support paths can change more than one neighbouring duration.
    connectSegments(steps)
    let duration = 0
    const times = [0]
    for (const step of steps) {
      duration += step.duration
      times.push(duration)
    }
    for (const arc of arcs) {
      arc.takeoff = times[arc.start]
      arc.touchdown = times[arc.end]
    }
    // Leave time to build and dissipate an impulse even if the model
    // omitted the grounded motion before or after an airborne interval.
    const lead = arcs.length ? Math.max(0, 0.4 - arcs[0].takeoff) : 0
    const tail = arcs.length ? Math.max(0, 0.4 - (duration - arcs.at(-1).touchdown)) : 0
    let previous = null,
      last = -1
    function report(i, data, goals, state, air, complete) {
      const frame = frames[i + 1]
      const support = auditSupport(rig, state, air, complete ? frame.phase?.support : undefined)
      const errors = goals?.map((g) => g.error()) ?? []
      const { stages, depth, iterations } = data
      diagnostics.record(
        i,
        frame.action,
        stages,
        support,
        errors,
        depth,
        iterations,
        complete,
        state?.holds,
      )
    }
    function finish(i) {
      const frame = frames[i + 1]
      const pose = { ...frame.actual }
      rig.applyFrame(pose, frame.lift)
      const data = frame.result ?? {
        stages: { interpolated: pose, ik: pose, balance: pose, collision: pose },
        iterations: 0,
        depth: 0,
      }
      report(i, data, frame.goals, frame.state, pose[ty] > 0, true)
      last = i
      previous = pose
      return pose
    }
    function render(elapsed, exactIndex) {
      const t = exactIndex === undefined ? elapsed - lead : times[exactIndex + 1]
      let i = exactIndex ?? 0
      while (i + 1 < steps.length && times[i + 1] + 1e-9 < t) i++
      const u = clamp((t - times[i]) / steps[i].duration, 0, 1)
      const pose = { ...steps[i].sample(u) }
      const frame = frames[i + 1]
      const { phase } = frame
      // Capture crossed keys at their true physical time, including skipped
      // ballistic keys. Replaying a raw clearance here would falsify feedback.
      while (last < i - 1) {
        const next = last + 1
        if (arcs.some((arc) => next >= arc.start && next < arc.end))
          render(times[next + 1] + lead, next)
        else finish(next)
        last = next
      }
      const air = arcs.find((a) => t > a.takeoff && t < a.touchdown)
      let data
      if (air) {
        const dt = t - air.takeoff
        const s = dt / air.duration
        air.spin?.(pose, s)
        // Articulate first, then solve the root position for the COM trajectory.
        pose[ty] = 0
        const contact = 1 - smoothstep(Math.min(s, 1 - s), 0, 0.28)
        // Fade the boundary joint corrections, never apply a standing
        // balance solve to a body that's already rotating in free flight.
        if (contact)
          for (const [row, difference] of (s < 0.5 ? air.launch : air.landing).changes)
            pose[row.key] = clamp(pose[row.key] + contact * difference, row.min, row.max)
        data = project(pose, 0, previous)
        const target = new Vector3().lerpVectors(air.a, air.b, s)
        target.y += 0.5 * gravity * dt * (air.duration - dt)
        const delta = target.sub(centerOfMass(rig))
        for (const [axis, key] of [
          ['x', tx],
          ['y', ty],
          ['z', tz],
        ]) {
          const { min, max } = joints.get(key)
          const value = clamp(pose[key] + delta[axis], min, max)
          delta[axis] = value - pose[key]
          pose[key] = value
        }
        translate(delta)
      } else {
        const launch = arcs.find((a) => a.takeoff >= t)
        const landing = arcs[(launch ? arcs.indexOf(launch) : arcs.length) - 1]
        const before = launch ? launch.takeoff - t : Infinity
        const after = landing ? t - landing.touchdown : Infinity
        if (before >= 0.4 - 1e-8 && after >= 0.4 - 1e-8) {
          if (u >= 1 - 1e-9 || frame.frozen) return finish(i)
          if (phase) {
            contacts.configure(phase.specs)
            const interpolated = steps[i].transfer && { ...pose }
            const transfer = steps[i].transfer?.(pose, u)
            data = spatial.render(phase, pose, u, u * frame.action.duration, previous)
            if (transfer) {
              data.stages.interpolated = interpolated
              data.goals.push(...transfer.goals)
              data.iterations += transfer.iterations
            }
            const transition = advanceContacts(
              { seat: data.surface, holds: phase.locks.map((g) => g.spec) },
              u * frame.action.duration,
            )
            if (transfer) transition.holds.push(...transfer.goals.map((g) => g.spec))
            const movingSeat = data.goals.find((g) => g.effector === 'seat' && g.spec.load)
            if (movingSeat && !transition.holds.some((c) => c.effector === 'seat'))
              transition.holds.push({ ...movingSeat.spec, remaining: Infinity })
            report(i, data, data.goals, transition, false, false)
            previous = pose
            return pose
          }
        }
        if (launch) absorb(rig, pose, launch.vy * smoothstep(after, 0, 0.12), before)
        if (landing)
          absorb(
            rig,
            pose,
            (gravity * landing.duration - landing.vy) * smoothstep(before, 0, 0.12),
            after,
          )
        data = project(pose, 1, previous)
      }
      report(
        i,
        data,
        u >= 1 - 1e-9 ? frame.goals : null,
        air ? null : frame.state,
        !!air,
        u >= 1 - 1e-9,
      )
      if (u === 1) last = i
      previous = pose
      return pose
    }
    return { render, duration: duration + lead + tail }
  }
  return { plan, key, diagnostics }
}
