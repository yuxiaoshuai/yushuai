import { connectSegments, segment, travelTime } from './trajectory.js'
import { createDynamics } from './dynamics.js'
import { anticipate, coordinate } from './secondaryMotion.js'
import { targets } from './motion.js'
import { channels, rootAxes, zeroPose } from './skeleton.js'

export function readJoints(rig) {
  const pose = rig.currentFrame()
  return Object.fromEntries(
    channels.map(({ key }) => [key, Math.round(pose[key] * 1000) / 1000]),
  )
}

// Preserve signed turns within a sequence. Reset only the reference angle
// after playback so a full rotation doesn't unwind on the way back to rest.
function wrap(angle) {
  if (angle >= -180 && angle < 180) return angle
  return angle - 360 * Math.round(angle / 360)
}
function nextFrame(start, action) {
  if (action.type === 'wait') return { ...start }
  if (action.type === 'stand') {
    const end = { ...zeroPose }
    for (const axis of rootAxes) end[axis] = start[axis] - wrap(start[axis])
    return end
  }
  return targets(start, action.joints ?? {})
}

const committed = new WeakMap()
export function createTimeline(rig) {
  const dynamics = createDynamics(rig)
  const queue = []
  let active = null,
    elapsed = 0
  function prepare() {
    dynamics.diagnostics.reset()
    const actual = rig.currentFrame()
    const cached = committed.get(rig)
    const resume =
      rig.generated && cached && channels.every(({ key }) => actual[key] === cached.actual[key])
    const frames = [
      {
        ...(resume ? cached : {}),
        pose: { ...(resume ? cached.pose : actual) },
        actual,
        lift: rig.elevation,
        time: 0,
      },
    ]
    const actions = queue.flatMap((step) =>
      step.hold ? [step, { type: 'wait', duration: step.hold }] : [step],
    )
    for (const step of actions) {
      const prev = frames.at(-1)
      const spatial =
        step.targets || step.contacts || step.constraints || step.support || prev.state
      const launch = step.joints?.['root:ty'] > 0
      const input = nextFrame(spatial && !launch ? prev.actual : prev.pose, step)
      const frame = dynamics.key(prev, input, step)
      const { pose } = frame
      for (const axis of rootAxes) {
        if (pose[axis] === 0 && prev.pose[axis] !== 0 && wrap(prev.pose[axis]) === 0) {
          const shift = prev.pose[axis]
          for (const earlier of frames) {
            earlier.pose = { ...earlier.pose, [axis]: earlier.pose[axis] - shift }
            earlier.actual = { ...earlier.actual, [axis]: earlier.actual[axis] - shift }
          }
        }
      }
      let time = prev.time
      // Reversing vertical momentum takes finite contact time. If a new
      // launch starts at touchdown, keep the shared support pose long
      // enough for the contact solver to compress and unload the legs.
      if (pose['root:ty'] > 0 && !prev.pose['root:ty'] && frames.at(-2)?.pose['root:ty'] > 0) {
        time += 0.3
        frames.push({ ...prev, time, action: { type: 'wait', duration: 0.3 } })
      }
      frame.coordination = coordinate(rig, prev, frame, step.duration)
      const dt = travelTime(frame.phase ? prev.actual : prev.pose, frame)
      frames.push({ ...frame, time: time + dt })
    }
    // Search for support bridges with first derivatives only. Curvature
    // depends on the distances between the final constrained knots.
    const steps = frames.slice(1).map((end, i) => segment(frames[i], end))
    anticipate(steps)
    connectSegments(steps, true)
    const result = dynamics.plan(frames, steps)
    result.end = frames.at(-1)
    result.stand = queue.at(-1).type === 'stand'
    queue.length = 0
    return result
  }
  return {
    diagnostics: dynamics.diagnostics,
    enqueue(action) {
      queue.push(action)
    },
    clear() {
      if (active && rig.generated) {
        const actual = rig.currentFrame()
        // An interrupted interpolation is now a new measured initial pose.
        // Preserve only contacts that were already active at the interruption.
        const snapshot = dynamics.diagnostics.current
        const holds = snapshot?.contacts ?? []
        const support = holds.filter((c) => c.load).map((c) => c.effector)
        const seat = support.includes('seat')
          ? rig.kinematics.contact('seat').toArray()
          : undefined
        committed.set(rig, {
          actual,
          pose: { ...actual },
          state: { holds, support: support.length ? support : undefined, seat },
        })
      }
      queue.length = 0
      active = null
      elapsed = 0
    },
    get busy() {
      return !!active || queue.length > 0
    },
    tick(dt) {
      if (dt <= 0 || !(active || queue.length)) return false
      elapsed += dt
      do {
        active ??= prepare()
        if (elapsed + 1e-9 < active.duration) {
          active.render(elapsed)
          break
        }
        const pose = active.render(active.duration)
        if (active.stand) {
          rig.neutral()
          committed.delete(rig)
        } else {
          const raw = { ...active.end.pose }
          for (const key of rootAxes) {
            pose[key] = wrap(pose[key])
            raw[key] = wrap(raw[key])
          }
          committed.set(rig, {
            pose: raw,
            actual: { ...pose },
            state: active.end.state,
            result: active.end.result,
            goals: active.end.goals,
          })
        }
        dynamics.diagnostics.commit()
        elapsed = Math.max(0, elapsed - active.duration)
        active = null
      } while (queue.length)
      return true
    },
  }
}
