// Pure analysis of sampled final poses. n is the rendered frame index (n=0 is
// the actual starting pose). Raw and fixed-grid derivatives are both retained.
import { Quaternion } from 'three'

const peak = (values) => values.length ? Math.max(...values) : null
const sum = (a) => a.reduce((total, x) => total + x, 0)
const ratio = (a, b) => b ? a / b : null
const unique = (items) => [...new Set(items)]
const norm = (v, i) => Math.hypot(v[i], v[i + 1], v[i + 2])
const difference = (a, b, hz) => b.map((v, i) => (v - a[i]) * hz)
const family = (id) => id.replace(/_(heel|toe)$/, '_foot')

export function stats(values) {
  const s = values.toSorted((a, b) => a - b)
  const at = (p) => s[Math.ceil(s.length * p) - 1] ?? null
  return { n: s.length, median: at(0.5), p95: at(0.95), peak: at(1) }
}

// In each bone's parent space use log(q_now * inverse(q_prev)), including
// the direction. Differencing scalar speeds would lose constant-speed turns.
export function angularVelocity(a, b, hz) {
  const q = new Quaternion(), inverse = new Quaternion()
  const out = new Float64Array(3 * a.length / 4)
  for (let i = 0, j = 0; i < a.length; i += 4, j += 3) {
    q.fromArray(b, i).multiply(inverse.fromArray(a, i).conjugate())
    const s = Math.hypot(q.x, q.y, q.z)
    const k = s ? (q.w < 0 ? -1 : 1) * Math.atan2(s, Math.abs(q.w)) * hz * 360 / (s * Math.PI) : 0
    out[j] = q.x * k
    out[j + 1] = q.y * k
    out[j + 2] = q.z * k
  }
  return out
}

function largest(v, names) {
  let value = -1, joint
  for (let i = 0; i < names.length; i++) {
    const m = norm(v, i * 3)
    if (m > value) {
      value = m
      joint = names[i]
    }
  }
  return { value, joint }
}

function intervals(frames, model, fps, hz) {
  const out = []
  const stride = fps / hz
  for (let i = stride; i < frames.length; i += stride) {
    const a = frames[i - stride], b = frames[i]
    // Never differentiate through an intentional wait, even if it starts
    // between two samples on the coarser grid.
    if (frames.slice(i - stride + 1, i + 1).some((f) => f.still)) {
      out.push(null)
      continue
    }
    const v = angularVelocity(a.q, b.q, hz)
    const prev = out.at(-1)
    const acc = prev ? difference(prev.v, v, hz) : null
    const jerk = prev?.acc ? difference(prev.acc, acc, hz) : null
    const step = largest(difference(a.p, b.p, 1), model.endpoints)
    out.push({
      i, v, acc,
      key: b.index,
      speed: largest(v, model.bones),
      acceleration: acc && largest(acc, model.bones),
      jerk: jerk && largest(jerk, model.bones),
      step,
    })
  }
  return out
}

// Compare signed motion before/after a seam over a fixed physical window.
// This is a classification, not an exemption from the inclusive peak/P95.
function flow(rows, first, last, hz) {
  const reach = Math.max(1, Math.round(0.12 * hz))
  let ab = 0, aa = 0, bb = 0, before = 0, after = 0
  for (let j = 0; j < reach; j++) {
    const l = rows[first - j - 1], r = rows[last + j]
    if (!l || !r) break
    before = Math.max(before, l.speed.value)
    after = Math.max(after, r.speed.value)
    for (let k = 0; k < l.v.length; k++) {
      ab += l.v[k] * r.v[k]
      aa += l.v[k] ** 2
      bb += r.v[k] ** 2
    }
  }
  return { cosine: ratio(ab, Math.sqrt(aa * bb)), before, after }
}

function classify(rows, frames, keys, fps, hz, bones) {
  const events = [], boundaries = [], pauses = []
  const reversal = (i) => {
    if (!events.some((e) => e.type === 'reversal' && Math.abs(e.i - i) <= fps / 15))
      events.push({ i, type: 'reversal' })
  }
  for (let i = 1; i < frames.length; i++) {
    const a = frames[i - 1], b = frames[i]
    if (b.still) continue
    const previous = a.observed.map(family)
    const added = unique(b.observed.map(family)).filter((id) => !previous.includes(id))
    if (b.air !== a.air) events.push({ i, type: b.air ? 'takeoff' : 'landing' })
    else if (!b.air && added.length) events.push({ i, type: 'contact', parts: added })
    if (a.index !== b.index || i === frames.length - 1) {
      const k = keys.find((key) => key.index === (i === frames.length - 1 ? b.index : a.index))
      const parts = k?.action.contacts?.filter((c) =>
        c.mode === 'touch' && k.errors.some((e) => e.effector === c.effector && e.satisfied),
      ).map((c) => c.effector)
      if (parts?.length) events.push({ i: i === frames.length - 1 ? i : i - 1, type: 'contact', parts })
    }
  }
  const speed95 = stats(rows.filter(Boolean).map((s) => s.speed.value)).p95
  const low = Math.max(1, speed95 * 0.05)
  for (let n = 0; n < rows.length; n++) {
    const l = rows[n - 1], r = rows[n]
    if (!r || !l) continue
    if (r.key !== l.key) {
      const cos = flow(rows, n, n, hz).cosine
      if (cos < -0.2) reversal(l.i)
      const next = rows[n + 1]
      const velocity = largest(difference(l.v, r.v, 1), bones)
      // Adjacent one-sided acceleration stencils never cross each other.
      const acceleration = l.acc && next?.acc && next.key === r.key
        ? largest(difference(l.acc, next.acc, 1), bones) : null
      boundaries.push({ i: l.i, from: l.key, to: r.key, velocity, acceleration, cosine: cos })
    }
    if (l.speed.value <= low || r.speed.value > low) continue
    let end = n + 1
    while (rows[end] && rows[end].speed.value <= low) end++
    if (!rows[end]) continue
    const { cosine, before, after } = flow(rows, n, end, hz)
    if (Math.min(before, after) < low * 2) continue
    if (cosine < -0.2) reversal(rows[Math.floor((n + end) / 2)].i)
    else if ((end - n) / hz >= 1 / 15) {
      pauses.push({ startS: l.i / fps, durationS: (end - n) / hz, cosine })
    }
  }
  const nearby = (i) => unique(events.filter((e) => Math.abs(e.i - i) <= fps / 30).map((e) => e.type))
  for (const r of rows) if (r) r.events = nearby(r.i)
  for (const b of boundaries) b.events = nearby(b.i)
  // Report every low-speed interval. A short compression/unloading phase
  // flanking flight is a separate class, not a presumed in-between stall.
  for (const pause of pauses) {
    pause.events = unique(events.filter((e) => {
      const pad = e.type === 'takeoff' || e.type === 'landing' ? 0.1 : 1 / 30
      return e.i / fps >= pause.startS - pad && e.i / fps <= pause.startS + pause.durationS + pad
    }).map((e) => e.type))
  }
  const unexpected = pauses.filter((p) => !p.events.length)
  return {
    events: events.sort((a, b) => a.i - b.i),
    boundaries,
    boundaryVelocityDegS: stats(boundaries.map((b) => b.velocity.value)),
    boundaryAccelerationDegS2: stats(boundaries.flatMap((b) => b.acceleration ? [b.acceleration.value] : [])),
    pauses: unexpected,
    eventPauses: pauses.filter((p) => p.events.length),
    pauseCount: unexpected.length,
    pauseS: sum(unexpected.map((p) => p.durationS)),
    lowSpeedDegS: low,
  }
}

const trunk = ['pelvis', 'spine', 'chest']
const chains = [
  [...trunk, 'neck', 'head'],
  ...['L', 'R'].flatMap((s) => [
    ['chest', 'clavicle' + s, 'upper_arm' + s, 'forearm' + s, 'forearm_roll' + s, 'hand' + s],
    ['pelvis', 'thigh' + s, 'shin' + s, 'foot' + s, 'toe' + s],
  ]),
]
const majorNames = new Set(chains.flat())

function coordination(valid, bones, fps, hz) {
  const joints = {}
  const active = new Map()
  let angularPath = 0, trunkPath = 0, effective = 0
  for (const [j, name] of bones.entries()) {
    const speeds = valid.map((r) => norm(r.v, j * 3))
    const pathDeg = sum(speeds) / hz
    if (pathDeg < 1) continue
    effective++
    const peakDegS = peak(speeds)
    const threshold = Math.max(1, 0.05 * peakDegS)
    const moving = speeds.map((s) => s >= threshold)
    const onset = moving.indexOf(true)
    const when = (n) => valid[n].i / fps - 0.5 / hz
    joints[name] = {
      pathDeg, peakDegS,
      onsetS: onset < 0 ? null : when(onset),
      peakS: when(speeds.indexOf(peakDegS)),
    }
    if (!majorNames.has(name)) continue
    active.set(name, moving)
    angularPath += pathDeg
    if (trunk.includes(name)) trunkPath += pathDeg
  }
  const moving = valid.map((_, i) => [...active.values()].filter((mask) => mask[i]).length)
  // Sum all pairwise active intersections and unions without materializing
  // per-pair bitsets. Unlike "at least two", this resolves partial overlap.
  const pairs = (n) => n * (n - 1) / 2
  const concurrent = sum(moving.map(pairs))
  const any = sum(moving.map((n) => pairs(active.size) - pairs(active.size - n)))
  const chainLags = []
  for (const chain of chains) {
    const involved = chain.filter((name) => joints[name]?.onsetS != null)
    for (let j = 1; j < involved.length; j++) {
      const from = involved[j - 1], to = involved[j]
      chainLags.push({
        from, to,
        onsetLagS: joints[to].onsetS - joints[from].onsetS,
        peakLagS: joints[to].peakS - joints[from].peakS,
      })
    }
  }
  return {
    effectiveJoints: effective,
    participation: ratio(effective, bones.length),
    activeMajor: active.size,
    majorParticipation: ratio(active.size, bones.filter((name) => majorNames.has(name)).length),
    trunkPathDeg: trunkPath,
    trunkPathShare: ratio(trunkPath, angularPath),
    trunkActiveShare: ratio(valid.filter((_, i) => trunk.some((name) => active.get(name)?.[i])).length, valid.length),
    overlap: ratio(moving.filter((n) => n >= 2).length, moving.filter((n) => n).length),
    pairOverlap: ratio(concurrent, any),
    meanSimultaneous: ratio(sum(moving), moving.length),
    joints, chainLags,
  }
}

function distribution(rows, key) {
  const samples = rows.filter((r) => r[key])
  const top = samples.reduce((best, r) => !best || r[key].value > best[key].value ? r : best, null)
  return {
    ...stats(samples.map((r) => r[key].value)),
    at: top && { frame: top.i, joint: top[key].joint, key: top.key, events: top.events },
  }
}

function derivatives(rows) {
  return {
    speedDegS: distribution(rows, 'speed'),
    accelerationDegS2: distribution(rows, 'acceleration'),
    jerkDegS3: distribution(rows, 'jerk'),
  }
}

export function motionProfile(run, model, fps, hz = fps) {
  if (fps % hz) throw new Error('Grid must be an integer divisor of native fps')
  const rows = intervals(run.frames, model, fps, hz)
  const classification = classify(rows, run.frames, run.keys, fps, hz, model.bones)
  const valid = rows.filter(Boolean)
  const durationS = valid.length / hz
  const angularEnvelopeDeg = sum(valid.map((r) => r.speed.value)) / hz
  const jerk = valid.filter((r) => r.jerk)
  const rms = Math.sqrt(ratio(sum(jerk.map((r) => r.jerk.value ** 2)), jerk.length) ?? 0)
  const disp = distribution(valid, 'step')
  const groups = {}
  for (const type of ['ordinary', 'takeoff', 'landing', 'contact', 'reversal']) {
    const group = valid.filter((r) => type === 'ordinary' ? !r.events.length : r.events.includes(type))
    if (group.length) groups[type] = derivatives(group)
  }
  return {
    hz, durationS, angularEnvelopeDeg,
    tailS: ((run.frames.length - 1) % (fps / hz)) / fps,
    maxStepDeg: peak(valid.map((r) => r.speed.value / hz)),
    maxEndStepM: disp.peak,
    maxEndAt: disp.at,
    maxEndHeightsS: disp.peak === null ? null : disp.peak * hz / model.heightM,
    normalizedJerk: jerk.length ? ratio(rms * durationS ** 3, angularEnvelopeDeg) : null,
    ...derivatives(valid), groups, ...classification,
    ...coordination(valid, model.bones, fps, hz),
  }
}

function supportPatch(bone) {
  if (bone === 'pelvis') return 'seat'
  const side = bone.endsWith('L') ? 'left_' : 'right_'
  if (/^(toe|foot)[LR]$/.test(bone)) return side + 'foot'
  if (/^shin[LR]$/.test(bone)) return side + 'knee'
  if (/^(hand|thumb|index|middle|ring|pinky)/.test(bone)) return side + 'palm'
  return null
}

// Distinguish an unplanned but valid load from an invalid shell touching the
// floor. Do not infer an intended bearing schedule from the destination key.
export function supportProfile(frames, model, fps) {
  const issues = { plannedMissing: [], unsupported: [], unexpected: [], incidental: [], otherShell: [] }
  const secondsByPart = {}
  const segments = [], paths = { left: 0, right: 0 }
  const loadedPaths = { left: 0, right: 0 }
  let maxAnchor = null, maxFootStep = 0, airFrames = 0, lockedFrames = 0
  let maxLockError = null, signature
  for (let i = 1; i < frames.length; i++) {
    const f = frames[i], a = frames[i - 1]
    const missing = f.air ? [] : unique([
      ...f.planned.filter((id) => !f.observed.includes(id)),
      ...(f.reportedMissing ?? []),
    ])
    const expected = f.planned.map(family)
    const actual = unique(f.observed.map(family))
    const unexpected = !f.air && expected.length ? actual.filter((id) => !expected.includes(id)) : []
    const incidental = f.floor.filter((bone) => {
      const patch = supportPatch(bone)
      return !f.air && (!patch || (expected.length && !expected.includes(patch)))
    })
    const other = f.floor.filter((bone) => f.air || !actual.includes(supportPatch(bone)))
    if (f.air) airFrames++
    if (missing.length) issues.plannedMissing.push(i)
    if (!f.air && !actual.length) issues.unsupported.push(i)
    if (unexpected.length) issues.unexpected.push(i)
    if (incidental.length) issues.incidental.push(i)
    if (other.length) issues.otherShell.push(i)
    for (const [type, ids] of Object.entries({ missing, unexpected, incidental, other })) {
      for (const id of ids) {
        const key = type + '.' + id
        secondsByPart[key] = (secondsByPart[key] ?? 0) + 1 / fps
      }
    }
    const locked = f.locked.map((c) => c.effector)
    const snapshot = {
      requested: f.requested, planned: f.planned, locked,
      observed: f.air ? [] : f.observed,
      missing, unexpected, incidental, other, airborne: f.air,
    }
    const next = JSON.stringify(snapshot)
    if (next !== signature) segments.push({ firstFrame: i, ...snapshot })
    signature = next
    segments.at(-1).lastFrame = i

    if (locked.length) lockedFrames++
    for (const e of f.errors) {
      if (locked.includes(e.effector) || f.planned.includes(e.effector))
        maxLockError = Math.max(maxLockError ?? 0, e.position)
    }
    if (f.air) continue
    for (const { effector, target } of f.locked) {
      if (!/_(foot|toe|heel)$/.test(effector) || !Array.isArray(target)) continue
      const j = model.endpoints.indexOf(effector) * 3
      const drift = Math.hypot(f.p[j] - target[0], f.p[j + 2] - target[2])
      maxAnchor = Math.max(maxAnchor ?? 0, drift)
    }
    if (a.air) continue
    for (const side of Object.keys(paths)) {
      // At most one sample per foot per interval. A rolling sole may
      // transition to its toe, but never compare one landmark to another.
      const id = ['foot', 'toe', 'heel'].map((part) => side + '_' + part)
        .find((id) => f.observed.includes(id) && a.observed.includes(id))
      if (!id) continue
      const j = model.endpoints.indexOf(id) * 3
      const dist = Math.hypot(f.p[j] - a.p[j], f.p[j + 2] - a.p[j + 2])
      paths[side] += dist
      maxFootStep = Math.max(maxFootStep, dist)
      const patch = f.planned.find((p) => family(p) === side + '_foot' && a.planned.includes(p))
      if (patch && a.observed.includes(patch) && f.observed.includes(patch)) {
        const k = model.endpoints.indexOf(patch) * 3
        loadedPaths[side] += Math.hypot(f.p[k] - a.p[k], f.p[k + 2] - a.p[k + 2])
      }
    }
  }
  return {
    ...Object.fromEntries(Object.entries(issues).map(([key, list]) => [key + 'S', list.length / fps])),
    flightS: airFrames / fps, lockedS: lockedFrames / fps, secondsByPart,
    maxLockErrorM: maxLockError, maxFootAnchorDriftM: maxAnchor,
    footPathM: paths, maxFootPathM: Math.max(paths.left, paths.right), maxFootStepM: maxFootStep,
    loadedFootPathM: loadedPaths, maxLoadedFootPathM: Math.max(loadedPaths.left, loadedPaths.right),
    segments,
  }
}

function geometry({ keys, frames }) {
  const errors = keys.flatMap((k) => k.errors.map((e) => ({
    ...e, index: k.index,
    targetGoal: !!k.action.targets?.some((c) => c.effector === e.effector),
    contactGoal: !!k.action.contacts?.some((c) => c.effector === e.effector),
    supportGoal: !!k.action.support?.includes(e.effector),
  })))
  const positions = (filter) => stats(errors.filter(filter).map((e) => e.position))
  return {
    keyErrorM: positions(() => true),
    keyAngleDeg: stats(errors.map((e) => e.angle)),
    targetErrorM: positions((e) => e.targetGoal),
    contactErrorM: positions((e) => e.contactGoal),
    supportErrorM: positions((e) => e.supportGoal),
    maxPenetrationM: peak(frames.slice(1).map((f) => f.penetrationM)),
    unmet: unique(keys.flatMap((k) => k.unmet)),
    errors,
  }
}

function kind(keys) {
  const actions = keys.map((k) => k.action)
  if (actions.every((a) => a.type === 'wait')) return 'still'
  if (actions.some((a) => a.joints?.['root:ty'] > 0)) return 'flight'
  if (actions.some((a) => a.support?.some((id) => !id.endsWith('_foot')))) return 'support-change'
  if (actions.some((a) => Object.keys(a.joints ?? {}).some((id) => /^(root|thigh|shin|foot)/.test(id))))
    return 'whole-body'
  if (actions.some((a) => a.targets || a.contacts)) return 'reach'
  return 'articulation'
}

function aggregate(results, grid) {
  const moving = results.map((r) => r[grid]).filter((r) => r.durationS)
  const metrics = {}
  for (const key of ['speedDegS', 'accelerationDegS2', 'jerkDegS3']) {
    metrics[key] = {
      casePeaks: stats(moving.map((r) => r[key].peak).filter((n) => n != null)),
      caseP95s: stats(moving.map((r) => r[key].p95).filter((n) => n != null)),
    }
  }
  for (const key of ['boundaryVelocityDegS', 'boundaryAccelerationDegS2'])
    metrics[key] = stats(moving.flatMap((r) => r.boundaries
      .map((b) => (key === 'boundaryVelocityDegS' ? b.velocity : b.acceleration)?.value)
      .filter((n) => n != null)))
  for (const key of ['maxStepDeg', 'maxEndStepM', 'maxEndHeightsS', 'normalizedJerk', 'effectiveJoints',
    'activeMajor', 'trunkPathShare', 'trunkActiveShare', 'overlap', 'pairOverlap', 'meanSimultaneous'])
    metrics[key] = stats(moving.map((r) => r[key]).filter((x) => x != null))
  return {
    moving: moving.length,
    pauseCount: sum(moving.map((r) => r.pauseCount)),
    pauseS: sum(moving.map((r) => r.pauseS)),
    ...metrics,
  }
}

export function analyse({ fps, model, runs, files, inputSha256 }) {
  const results = runs.map((run) => ({
    label: run.label, kind: kind(run.keys), samples: run.frames.length - 1,
    excludedStillS: run.frames.slice(1).filter((f) => f.still).length / fps,
    native: motionProfile(run, model, fps),
    common: motionProfile(run, model, fps, 30),
    geometry: geometry(run),
    support: supportProfile(run.frames, model, fps),
    firstTickMs: run.solveMs[0], playbackMs: stats(run.solveMs.slice(1)), solveMs: run.solveMs,
  }))
  const support = {}
  for (const key of ['plannedMissingS', 'unsupportedS', 'unexpectedS', 'incidentalS', 'otherShellS']) {
    const affected = results.filter((r) => r.support[key] > 0)
    support[key] = {
      total: sum(affected.map((r) => r.support[key])),
      cases: affected.map((r) => r.label),
    }
  }
  const summary = {
    fps, count: results.length,
    native: aggregate(results, 'native'), common: aggregate(results, 'common'),
    maxKeyErrorM: peak(results.map((r) => r.geometry.keyErrorM.peak).filter((x) => x !== null)),
    maxPenetrationM: peak(results.map((r) => r.geometry.maxPenetrationM)),
    maxFootPathM: peak(results.map((r) => r.support.maxFootPathM)),
    maxLoadedFootPathM: peak(results.map((r) => r.support.maxLoadedFootPathM)),
    maxFootAnchorDriftM: peak(results.map((r) => r.support.maxFootAnchorDriftM).filter((x) => x !== null)),
    unmetAtKeys: results.filter((r) => r.geometry.unmet.length).map((r) => r.label),
    support,
    firstTickMs: stats(results.map((r) => r.firstTickMs)),
    playbackMs: stats(runs.flatMap((r) => r.solveMs.slice(1))),
  }
  return { summary, inputSha256, model, files, results }
}
