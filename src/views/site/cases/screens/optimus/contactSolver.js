import { Vector3 } from 'three'
import { createGoal } from './constraints.js'
import { createIKSolver } from './ikSolver.js'
import { measureSupport, placeFreeFoot } from './supportSolver.js'
import { buildPath } from './trajectory.js'
import { levelDigits } from './fingers.js'
import { refineLoadedPose } from './handSupport.js'
import { refineReach } from './reachSolver.js'
import { refineLowerBody } from './lowerBodyIK.js'

const down = [0, -1, 0]

// Contact lifetimes are measured from arrival, not from the start of the reach.
// Persist world anchors, never re-sample them at the start of each rendered frame.
export function advanceContacts(state, dt) {
  if (!state) return null
  const holds = state.holds.flatMap((c) =>
    c.remaining <= dt ? [] : [{ ...c, remaining: c.remaining - dt }],
  )
  const support = state.support?.filter(
    (name) => !state.holds.some((c) => c.effector === name && c.remaining <= dt),
  )
  return { ...state, holds, support }
}

export function createContactSolver(rig, balance, collision) {
  const k = rig.kinematics
  const ik = createIKSolver(rig, collision)
  const position = new Vector3()
  function lock(effector, spec = {}) {
    return {
      ...spec,
      effector,
      mode: 'lock',
      space: 'world',
      target: (spec.load ? k.contact(effector) : k.point(effector)).toArray(),
      orientation: k.normal(effector).toArray(),
      offset: undefined,
      distance: undefined,
      trajectory: undefined,
      duration: undefined,
      remaining: spec.duration ?? Infinity,
    }
  }
  function prepare(action, start, pose, prior) {
    const { contacts = [], targets = [], constraints = {} } = action
    const air = pose['root:ty'] > 0
    const startSeat = prior?.seat
    if (air || action.type === 'stand') prior = null
    const changes = [...targets, ...contacts].map((spec) => {
      if (
        !spec.orientation &&
        !spec.normal &&
        spec.effector.endsWith('_foot') &&
        (!spec.space || spec.space === 'world') &&
        Array.isArray(spec.target) &&
        spec.target[1] < 0.01
      )
        return { ...spec, orientation: down }
      if (spec.mode === 'release' && spec.effector === 'pelvis')
        return { ...spec, effector: 'seat' }
      return spec
    })
    let support = action.support?.map((s) => (s === 'pelvis' ? 'seat' : s)) ?? prior?.support
    if (
      !support &&
      changes.some(
        (s) =>
          s.effector.endsWith('_foot') &&
          Array.isArray(s.target) &&
          s.target[1] < 0.01 &&
          (!s.space || s.space === 'world'),
      )
    )
      support = ['left_foot', 'right_foot']
    if (support)
      support = support.filter(
        (name) => !changes.some((c) => c.mode === 'release' && c.effector === name),
      )
    const seat = constraints.seat ?? (support?.includes('seat') ? prior?.seat : null)
    if (seat && !support?.includes('seat')) support = [...(support ?? []), 'seat']
    const inherited = (prior?.holds ?? []).filter(
      (c) =>
        (!action.support || support.includes(c.effector) || !c.load) &&
        !(seat && constraints.seat && c.effector === 'seat') &&
        !changes.some(
          (d) => c.effector === d.effector && (d.mode !== 'allow' || c.mode === 'allow'),
        ),
    )
    const fixed = [...inherited]
    const incoming = []
    rig.applyFrame(start.pose, start.lift)
    const paths = [],
      delays = new Map()
    for (const c of changes) {
      if (c.mode === 'release') continue
      if (c.trajectory) paths.push(buildPath(rig, c, action.easing))
      if (c.delay) {
        for (
          let id = k.landmarks.get(c.effector).bone;
          id && id !== 'pelvis' && id !== 'chest';
          id = rig.parents[id]
        )
          delays.set(id, Math.min(delays.get(id) ?? 1, c.delay))
      }
      if (c.mode === 'lock' && !c.target) {
        const current = lock(c.effector, c)
        current.remaining += action.duration
        if (c.orientation || c.normal) current.orientation = c.orientation
        fixed.push(current)
      } else incoming.push(c)
    }
    const newSupports = []
    for (const c of inherited) {
      if (c.mode === 'allow' || !(c.remaining < action.duration)) continue
      const delay = Math.min(0.9, c.remaining / action.duration)
      for (
        let id = k.landmarks.get(c.effector).bone;
        id && id !== 'pelvis' && id !== 'chest';
        id = rig.parents[id]
      )
        delays.set(id, Math.max(delays.get(id) ?? 0, delay))
    }
    for (const name of support ?? []) {
      const exists = [...fixed, ...incoming].some(
        (c) => c.effector === name && c.mode !== 'allow',
      )
      if (exists) continue
      if (name === 'seat' && seat) {
        incoming.push({ effector: name, target: seat, mode: 'lock', load: true })
      } else if (Math.abs(k.contact(name, position).y - k.ground) < 0.018) {
        fixed.push(lock(name, { load: true }))
      } else newSupports.push(name)
    }
    rig.applyFrame(pose)
    for (const name of newSupports) {
      const point = k.point(name).setY(k.ground)
      if (!seat && !air && name.endsWith('_foot'))
        placeFreeFoot(k, name, pose, point, prior?.support, fixed)
      const target = point.toArray()
      const orientation = /_(foot|palm)$/.test(name) ? down : undefined
      incoming.push({ effector: name, target, mode: 'lock', orientation, load: true })
    }
    const carrying = (spec) =>
      support?.includes(spec.effector) ? { ...spec, load: true, hard: spec.hard ?? true } : spec
    // A new conversation may bring anchors not present in this plan's
    // validation budget. Protect the current requests and load-bearing locks,
    // then keep the highest priority inherited constraints within budget.
    const dropped = []
    if (fixed.length + incoming.length > 16) {
      fixed.sort(
        (a, b) => Number(!!b.load) - Number(!!a.load) || (b.priority ?? 2) - (a.priority ?? 2),
      )
      dropped.push(...fixed.splice(Math.max(0, 16 - incoming.length)).map((s) => s.effector))
    }
    const specs = [...fixed, ...incoming].map(carrying)
    const goals = specs
      .filter((s) => s.mode !== 'allow' && !(s.remaining <= action.duration))
      .map((s) => createGoal(rig, s))
    const locks = fixed
      .filter((s) => s.mode !== 'allow')
      .map((s) => createGoal(rig, carrying(s)))
    const phase = {
      specs,
      support,
      seat,
      goals,
      locks,
      align: [],
      action,
      start,
      paths,
      delays,
      startSeat,
    }
    collision.configure(specs)
    const stages = { interpolated: { ...pose } }
    // Infer standing corrections only when there is no requested non-foot support.
    const standing =
      !air &&
      !seat &&
      (!support || (support.length && support.every((s) => /_(foot|toe|heel)$/.test(s)))) &&
      !goals.some((g) => g.spec.load && /_(palm|knee)$/.test(g.effector))
    const strength = constraints.balance ?? 1
    const changesStance = Object.keys(action.joints ?? {}).some(
      (key) =>
        /^(root|thigh|shin|foot|toe|pelvis|spine|chest)/.test(key) &&
        start.pose[key] !== pose[key],
    )
    if (standing && changesStance) balance.solve(pose, strength)
    rig.applyFrame(pose)
    for (const name of support ?? [])
      if (name.endsWith('_palm')) levelDigits(rig, pose, name, action.joints)
    const apply = () => {
      rig.applyFrame(pose)
      if (seat) {
        const lift = seat[1] - k.bottom('seat')
        if (lift > 0) rig.applyFrame(pose, lift)
      }
    }
    const options = {
      upright: constraints.upright,
      authored: action.joints,
      apply,
      grounded: support?.some((s) => !s.endsWith('_foot')),
      preserveLegs: seat && !constraints.seat && !changesStance ? start.pose : null,
    }
    const initial = { ...pose }
    // Approach body surfaces from outside. A straight, unseeded Jacobian can
    // fold through the torso or choose the opposite elbow branch.
    const approach = []
    for (const goal of goals) {
      const { spec, effector } = goal
      const target = goal.resolve().position
      if (
        target &&
        typeof spec.target === 'string' &&
        spec.space !== 'bone' &&
        k.point(effector, position).distanceTo(target) > 0.18
      ) {
        const normal = k.normal(spec.target)
        const p = target.clone().addScaledVector(normal, 0.13)
        approach.push(createGoal(rig, { effector, target: p.toArray(), pole: spec.pole }))
      } else approach.push(goal)
    }
    let iterations = 0
    if (approach.some((g, i) => g !== goals[i]))
      iterations += ik.solve(pose, approach, { ...options, iterations: 14 })
    iterations += ik.solve(pose, goals, { ...options, iterations: 26 })
    stages.ik = { ...pose }
    apply()
    // Move COM towards the convex support hull while the original anchors
    // remain in the system. Do not incline a seated or inverted body as if standing.
    const area = measureSupport(rig, support, seat, air)
    if (strength && area.error > 0.003 && goals.some((g) => g.spec.load) && !seat) {
      const desired = k.point('pelvis').add(area.shift.clampLength(0, 0.16))
      const shift = createGoal(rig, {
        effector: 'pelvis',
        target: desired.toArray(),
        weight: strength,
      })
      iterations += ik.solve(pose, goals.concat(shift), { ...options, apply, iterations: 8 })
    }
    stages.balance = { ...pose }
    let depth = collision.solve(pose)
    apply()
    // Recheck against the moving target after each collision projection.
    // Retain the lowest weighted feasible residual, including shell separation.
    function cost(d) {
      let value = d * d * 1000
      for (const goal of goals) {
        const e = goal.error()
        value += goal.weight * (e.position ** 2 + (e.angle * 0.0027) ** 2)
      }
      return value
    }
    let best = cost(depth)
    const surfaces = goals.map((g) => {
      const { spec, effector } = g
      if (
        !effector.endsWith('_palm') ||
        typeof spec.target !== 'string' ||
        spec.space === 'bone' ||
        spec.normal ||
        spec.orientation
      )
        return g
      return createGoal(rig, { ...spec, normal: k.normal(spec.target).toArray() })
    })
    const attempts = surfaces.some((g, i) => g !== goals[i]) ? 3 : 2
    // Before recruiting the whole spine for a nearby world-space reach,
    // try approaching from in front of the chest. This can escape an elbow
    // branch trapped against the ribs without leaning the entire torso.
    if (
      standing &&
      goals.some((g) => !g.error().satisfied) &&
      goals.every((g) => {
        if (g.spec.load || g.spec.mode === 'lock' || !Array.isArray(g.spec.target)) return false
        let id = k.landmarks.get(g.effector).bone
        while (id && !id.startsWith('upper_arm')) id = rig.parents[id]
        return !!id
      })
    ) {
      const saved = { ...pose }
      Object.assign(pose, initial)
      apply()
      const forward = k.normal('chest').multiplyScalar(0.35 * k.proportions.arm * k.height)
      const way = goals.map((g) =>
        createGoal(rig, {
          ...g.spec,
          space: 'world',
          offset: undefined,
          target: g.resolve().position.clone().add(forward).toArray(),
        }),
      )
      iterations += ik.solve(pose, way, { ...options, iterations: 16, poleWeight: 0 })
      iterations += ik.solve(pose, goals, { ...options, iterations: 26, poleWeight: 0 })
      const d = collision.solve(pose)
      apply()
      const next = cost(d)
      if (d <= 0.0005 && next < best && goals.every((g) => g.error().satisfied)) {
        depth = d
        best = next
      } else {
        Object.assign(pose, saved)
        apply()
      }
    }
    for (let i = 0; i < attempts && goals.some((g) => !g.error().satisfied); i++) {
      const candidate = { ...pose }
      const oldDepth = depth
      if (i > 0) {
        Object.assign(pose, initial)
        apply()
        ik.seed(pose, goals, action.joints)
      }
      iterations += ik.solve(pose, i === 2 ? surfaces : goals, {
        ...options,
        reach: i > 0,
        poleWeight: i ? 0 : 0.0001,
        iterations: i ? 24 : 12,
      })
      depth = collision.solve(pose)
      apply()
      const next = cost(depth)
      if (next >= best) {
        Object.assign(pose, candidate)
        depth = oldDepth
        apply()
        continue
      }
      best = next
    }
    // On returning to a two-foot stance, allow an uncommanded lean to
    // unwind. A specified torso attitude or balance policy takes priority.
    const recover =
      strength &&
      prior?.support?.length === 1 &&
      support?.length === 2 &&
      support.every((s) => s.endsWith('_foot')) &&
      constraints.upright === undefined &&
      !Object.keys(action.joints ?? {}).some((key) => /^(pelvis|spine|chest):/.test(key)) &&
      rig.bones.get('root').bone.matrixWorld.elements[5] > 0.99
    if (
      !air &&
      !seat &&
      support?.length &&
      (recover ||
        support.some((s) => s.endsWith('_palm')) ||
        (strength && measureSupport(rig, support).error > 0.003))
    ) {
      const refined = refineLoadedPose(rig, pose, {
        recover,
        seed: stages.ik,
        goals,
        support,
        strength,
        options,
        collision,
        depth,
      })
      depth = refined.depth
      iterations += refined.iterations
    }
    if (
      options.preserveLegs &&
      support.length === 1 &&
      goals.some((g) => typeof g.spec.target === 'string' && !g.error().satisfied)
    ) {
      const refined = refineReach(rig, pose, {
        initial,
        options,
        goals,
        collision,
        support,
        seat,
        depth,
        strength,
      })
      depth = refined.depth
      iterations += refined.iterations
    }
    if (seat && goals.some((g) => !g.error().satisfied)) {
      const refined = refineLowerBody(
        rig,
        pose,
        goals,
        { ...options, balance: strength, ik },
        collision,
      )
      if (refined) {
        depth = refined.depth
        iterations += refined.iterations
      }
    }
    stages.collision = { ...pose }
    const holds = advanceContacts({ holds: fixed.map(carrying) }, action.duration).holds
    for (const s of incoming) {
      if (s.mode === 'lock' || (s.mode !== 'allow' && support?.includes(s.effector)))
        holds.push(lock(s.effector, carrying(s)))
      else if (s.duration) holds.push({ ...s, remaining: s.duration })
    }
    // Repeating an existing world target must not unload the chain for
    // the entire segment. Retain its measured anchor when both the new
    // request and its solved endpoint agree with it to contact tolerance.
    for (const g of goals) {
      if (
        !g.spec.load ||
        g.effector === 'seat' ||
        !Array.isArray(g.spec.target) ||
        (g.spec.space && g.spec.space !== 'world') ||
        g.spec.trajectory ||
        locks.some((other) => other.effector === g.effector)
      )
        continue
      const old = prior?.holds?.find((c) => c.load && c.effector === g.effector)
      if (!old || !Array.isArray(old.target) || !old.orientation) continue
      const anchor = position.fromArray(old.target)
      if (
        g.resolve().position.distanceTo(anchor) <= g.tolerance &&
        k.contact(g.effector).distanceTo(anchor) <= g.tolerance
      ) {
        const direction = k.normal(g.effector)
        const normal = new Vector3(...old.orientation)
        if (normal.dot(direction) < 0.99) continue
        const spec = { ...old, orientation: [...old.orientation] }
        locks.push(createGoal(rig, spec))
        // Same point, slightly different solved normal. Distribute the
        // rotation over the load interval instead of snapping at finish().
        phase.align.push((t) =>
          position.lerpVectors(normal, direction, t).normalize().toArray(spec.orientation),
        )
      }
    }
    const remaining = support?.filter((name) =>
      holds.some((c) => c.effector === name && c.load),
    )
    phase.state =
      air || action.type === 'stand'
        ? null
        : {
            holds,
            support: remaining,
            seat: remaining?.includes('seat') ? seat : null,
            dropped,
          }
    phase.lift = rig.elevation
    phase.end = { pose, stages, depth, iterations }
    return phase
  }
  function render(phase, pose, u, dt, previous) {
    const { locks, action } = phase
    const progress = u * u * (3 - 2 * u)
    const lift = phase.start.lift + (phase.lift - phase.start.lift) * progress
    const surface =
      phase.startSeat && phase.seat && phase.startSeat !== phase.seat
        ? phase.startSeat.map((start, i) => start + (phase.seat[i] - start) * progress)
        : (phase.seat ?? phase.startSeat)
    const seated = phase.seat && phase.startSeat
    const apply = () => {
      rig.applyFrame(pose, surface ? 0 : lift)
      if (surface) {
        // A virtual seat only exerts a reaction on contact. Interpolating the
        // final root height would lift both feet long before the seat is reached.
        const distance = surface[1] - k.bottom('seat')
        if (distance > 0) rig.applyFrame(pose, distance)
      }
    }
    const goals = locks.filter((g) => !(g.spec.remaining <= dt))
    // A new seat replaces the old lock at the key. Keep the intermediate
    // bearing surface in the same solve as any persistent world anchors.
    if (seated && !goals.some((g) => g.effector === 'seat'))
      goals.push(
        createGoal(rig, { effector: 'seat', target: surface, mode: 'lock', load: true }),
      )
    for (const align of phase.align) align(progress)
    for (const path of phase.paths) goals.push(path(u))
    const stages = { interpolated: { ...pose } }
    const options = {
      iterations: 6,
      authored: action.joints,
      apply,
      avoid: false,
      grounded: !!seated,
      previous,
      lastInput: phase.lastInput,
      warmth: Math.min(0.7, (1 - u) * 5),
      minimumDamping: 0.065,
      precision: 0.00035,
    }
    phase.lastInput = stages.interpolated
    let iterations = ik.solve(pose, goals, options)
    stages.ik = { ...pose }
    stages.balance = stages.ik
    let depth = collision.solve(pose, previous)
    apply()
    // A separating leg can lift a previously locked contact. Reproject the
    // coupled lock only if its error actually grew after collision response.
    if (seated && goals.some((g) => g.spec.load && g.error().position > 0.002)) {
      const before = { ...pose }
      const penalty = () =>
        goals.reduce((s, g) => {
          const err = g.error()
          return s + g.weight * (err.position ** 2 + (err.angle * 0.0027) ** 2)
        }, 0)
      const old = penalty()
      iterations += ik.solve(pose, goals, {
        apply,
        grounded: true,
        iterations: 4,
        authored: action.joints,
      })
      const nextDepth = collision.solve(pose)
      apply()
      if (nextDepth <= Math.max(depth, 0.0005) && penalty() < old) depth = nextDepth
      else {
        Object.assign(pose, before)
        apply()
      }
    }
    stages.collision = { ...pose }
    return { stages, depth, iterations, goals, surface }
  }
  return { prepare, render }
}
