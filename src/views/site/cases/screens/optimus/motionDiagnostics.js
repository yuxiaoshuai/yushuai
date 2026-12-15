import { channels } from './skeleton.js'

const round = (n) => Math.round(n * 1000) / 1000

// Keep local, full precision evidence separate from the small dialogue payload.
// Store one result per key, plus the current rendered sample, never a frame log.
export function createDiagnostics(rig) {
  const keys = []
  let sample = null
  function record(
    index,
    action,
    stages,
    support,
    errors,
    depth,
    iterations,
    complete,
    contacts = [],
  ) {
    const final = rig.currentFrame()
    const limits = channels
      .filter(
        ({ key, min, max, unit }) =>
          unit === '°' &&
          final[key] !== 0 &&
          (Math.abs(final[key] - min) < 1e-5 || Math.abs(final[key] - max) < 1e-5),
      )
      .map(({ key }) => key)
    const unmet = errors.filter((e) => !e.satisfied).map((e) => e.effector)
    if (depth > 0.001) unmet.push('collision')
    if (support.missing.length) unmet.push(...support.missing)
    if (support.unsupported) unmet.push('no_support')
    if (support.error > 0.02) unmet.push('balance')
    const chestUp = rig.bones.get('chest').bone.matrixWorld.elements[5]
    const tilt = (Math.acos(Math.min(1, Math.max(-1, chestUp))) * 180) / Math.PI
    if (complete && action.constraints?.upright && tilt > 5) unmet.push('upright')
    sample = {
      index,
      action,
      ...stages,
      final,
      support,
      tilt,
      errors,
      contacts,
      penetration: depth,
      iterations,
      limits,
      unmet: [...new Set(unmet)],
    }
    if (complete) {
      sample.points = positions()
      keys[index] = sample
    }
    return sample
  }
  function positions() {
    return Object.fromEntries(
      [...rig.kinematics.landmarks.keys()].map((name) => [
        name,
        rig.kinematics.point(name).toArray(),
      ]),
    )
  }
  return {
    record,
    commit() {
      if (sample) sample.final = rig.currentFrame()
    },
    reset() {
      keys.length = 0
      sample = null
    },
    get keys() {
      return keys.slice()
    },
    get current() {
      if (!sample) return null
      return sample.points ? sample : { ...sample, points: positions() }
    },
    feedback() {
      const state = rig.kinematics.summary()
      if (!sample || !rig.generated) return state
      state.support = sample.support.active
      if (state.support.includes('seat'))
        state.seatContact = rig.kinematics.contact('seat').toArray().map(round)
      state.contacts = sample.contacts.map(({ effector, mode, remaining }) => [
        effector,
        mode,
        ...(Number.isFinite(remaining) ? [round(remaining)] : []),
      ])
      state.unmet = sample.unmet
      state.limits = sample.limits
      state.errors = sample.errors
        .filter((e) => !e.satisfied)
        .map((e) => ({
          effector: e.effector,
          m: round(e.position),
          deg: round(e.angle),
          slip: round(e.slip),
        }))
      return state
    },
  }
}
