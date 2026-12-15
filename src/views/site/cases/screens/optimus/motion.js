import { Euler, MathUtils, Quaternion } from 'three'
import { fingerAngles, fingerPose } from './fingers.js'
import { createGrounding } from './grounding.js'
import { createKinematics } from './kinematics.js'
import { byBone, channels, digits, groups, sides, skeletonTree } from './skeleton.js'
export { groups }

const rad = Math.PI / 180
const clean = (name) => name.replaceAll('.', '')
export const motions = [
  { id: 'all', name: '组合演示', duration: 6 },
  { id: 'wave', name: '挥手', duration: 3.85 },
  { id: 'squat', name: '下蹲', duration: 2.5 },
  { id: 'grip', name: '握拳', duration: 3.6 },
  { id: 'march', name: '原地踏步', duration: 1.7 },
]

// Expand hand percentages into individual joint angles before interpolation.
// Explicit finger joints win over single-finger and whole-hand controls in that frame.
export function targets(previous, changes) {
  const next = { ...previous }
  for (const [side] of sides) {
    const grip = changes['grip' + side],
      spread = changes['spread' + side]
    if (
      spread === undefined &&
      grip === undefined &&
      !digits.some(([d]) => changes[d + side] !== undefined)
    )
      continue
    const vals = { spread: (spread ?? previous['spread' + side]) / 100 }
    for (const [digit] of digits) {
      const key = digit + side
      next[key] = changes[key] ?? grip ?? previous[key]
      vals[digit] = next[key] / 100
    }
    next['spread' + side] = vals.spread * 100
    const angles = fingerAngles(side, vals)
    for (const [key, xyz] of Object.entries(angles)) {
      const [digit, segment] = key.split('.')
      const curl = grip !== undefined || changes[digit + side] !== undefined
      if (!curl && segment !== '01') continue
      for (const r of byBone.get(clean(key))) {
        if (!curl && r.axis !== 'z' && digit !== 'thumb') continue
        next[r.key] = xyz['xyz'.indexOf(r.axis)] * r.sign
      }
    }
  }
  Object.assign(next, changes)
  for (const [side] of sides) {
    next['grip' + side] = digits.reduce((sum, [d]) => sum + next[d + side], 0) / digits.length
  }
  return next
}
const smooth = (x) => {
  const k = MathUtils.clamp(x, 0, 1)
  return k * k * (3 - 2 * k)
}
const ease = (x, start, end) => smooth((x - start) / (end - start))

export function createMotion(root, clip) {
  const bones = new Map()
  root.traverse((b) => {
    if (!b.isBone) return
    bones.set(clean(b.name), { bone: b, rest: b.quaternion.clone(), pos: b.position.clone() })
  })
  if (bones.size !== 54 || !clip || clip.duration < 5.98)
    throw new Error('机器人骨架或动作数据不完整')
  const all = [...bones.values()]
  const tracks = clip.tracks.flatMap((track) => {
    // The exported tracks are local quaternion keys plus pelvis translation.
    const split = track.name.lastIndexOf('.')
    const part = bones.get(clean(track.name.slice(0, split)))
    const prop = track.name.slice(split + 1)
    if (!part || (prop !== 'quaternion' && !(prop === 'position' && part.bone.name === 'pelvis')))
      return []
    return [{ out: part.bone[prop], at: track.createInterpolant() }]
  })
  if (tracks.length < 45) throw new Error('动画通道与机器人骨架不匹配')
  const euler = new Euler(),
    q = new Quaternion()
  const handValues = { L: {}, R: {} }
  const ankleOffset = (side, rest) => {
    const shin = bones.get('shin' + side),
      thigh = bones.get('thigh' + side)
    return bones
      .get('foot' + side)
      .pos.clone()
      .applyQuaternion(rest ? shin.rest : shin.bone.quaternion)
      .add(shin.pos)
      .applyQuaternion(rest ? thigh.rest : thigh.bone.quaternion)
      .add(thigh.pos)
  }
  const stance = { L: ankleOffset('L', true), R: ankleOffset('R', true) }
  const place = createGrounding(root, bones)
  const parents = skeletonTree(bones)
  const kinematics = createKinematics(bones, parents, place)
  let elevation = 0
  let generatedPose = null
  function neutral() {
    elevation = 0
    generatedPose = null
    for (const { bone, rest, pos } of all) {
      bone.quaternion.copy(rest)
      bone.position.copy(pos)
    }
    for (const side of ['L', 'R'])
      handValues[side] = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0, spread: 0 }
  }
  function bend(key, x = 0, y = 0, z = 0, order = 'ZYX') {
    const { bone, rest } = bones.get(clean(key))
    bone.quaternion.copy(rest).multiply(q.setFromEuler(euler.set(x, y, z, order)))
  }
  function hand(side, amounts) {
    handValues[side] = { ...amounts }
    for (const [key, angles] of Object.entries(fingerPose(side, amounts)))
      bend(key, ...angles, 'XYZ')
  }
  function grip(side, value, spread = 0) {
    hand(side, { thumb: value, index: value, middle: value, ring: value, pinky: value, spread })
  }
  function sampleClip(t, weight = 1) {
    for (const { out, at } of tracks) out.fromArray(at.evaluate(t))
    if (weight < 1)
      for (const { bone, pos, rest } of all) {
        bone.quaternion.slerp(rest, 1 - weight)
        bone.position.lerp(pos, 1 - weight)
      }
    for (const [side] of sides) {
      const values = handValues[side]
      for (const [digit] of digits) {
        const part = bones.get(digit + '02' + side)
        euler.setFromQuaternion(q.copy(part.rest).invert().multiply(part.bone.quaternion), 'ZYX')
        const factor = euler.x / [30, 92, 94, 94, 90][digits.findIndex((d) => d[0] === digit)] / rad
        values[digit] = digit === 'thumb' ? Math.cbrt(Math.max(0, factor)) : factor
      }
    }
  }
  function sample(id, time) {
    neutral()
    if (id === 'all') sampleClip(time)
    if (id === 'wave') sampleClip(Math.min(time, 89 / 24), 1 - ease(time, 3.41, 3.84))
    if (id === 'squat') sampleClip(89 / 24 + Math.max(0, time - 0.2), ease(time, 0, 0.21))
    if (id === 'grip') {
      const up = ease(time, 0, 0.86) * (1 - ease(time, 2.74, 3.6))
      const close = ease(time, 0.91, 1.63) * (1 - ease(time, 2.02, 2.74))
      for (const [side, , s] of sides) {
        bend('upper_arm' + side, -up * 0.32, 0, -s * 0.21 * up)
        bend('forearm' + side, -up * 1.64)
        bend('forearm_roll' + side, 0, -s * up * 0.78)
        grip(side, close, 0.53 * up)
      }
      bend('head', up * 0.14)
    }
    if (id === 'march') {
      const phase = (2 * Math.PI * time) / 1.7
      const pelvis = bones.get('pelvis').bone
      // Compensate for lateral weight transfer so the stance foot stays planted.
      const support = Math.sin(phase) > 0 ? 'R' : 'L'

      bend('chest', 0, 0.087 * Math.sin(phase))
      for (const [side, , s] of sides) {
        const a = s * Math.sin(phase),
          lift = Math.max(a, 0) ** 2
        bend('thigh' + side, -0.6 * lift, 0, -0.041 * Math.sin(phase))
        bend('shin' + side, 0.96 * lift)
        const foot = bones.get('foot' + side),
          thigh = bones.get('thigh' + side),
          shin = bones.get('shin' + side)
        const level = q.copy(thigh.rest).multiply(shin.rest).multiply(foot.rest)
        foot.bone.quaternion
          .copy(thigh.bone.quaternion)
          .multiply(shin.bone.quaternion)
          .invert()
          .multiply(level)
        bend('upper_arm' + side, 0.34 * a, 0, -s * 0.038)
        bend('forearm' + side, -0.18 + 0.15 * a)
        grip(side, 0.22)
        if (side === support) pelvis.position.add(stance[side]).sub(ankleOffset(side, false))
      }
    }
  }
  // Model frames are absolute in the rig's joint convention. Compose all
  // three axes together so even a full turn never passes through an Euler readback.
  const articulations = [...byBone].map(([key, rows]) => [
    key,
    rows.filter((r) => r.axis.length === 1),
  ])
  function setAngles(frame) {
    bones.get('pelvis').bone.position.copy(bones.get('pelvis').pos)
    for (const [key, axes] of articulations) {
      euler.set(0, 0, 0, 'ZYX')
      for (const row of axes) euler[row.axis] = frame[row.key] * row.sign * rad
      const { bone, rest } = bones.get(key)
      bone.quaternion.copy(rest).multiply(q.setFromEuler(euler))
    }
  }
  function articulate(frame) {
    setAngles(frame)
    const rootBone = bones.get('root').bone
    rootBone.position.set(0, 0, 0)
    rootBone.updateWorldMatrix(true, true)
  }
  function applyFrame(frame, lift = 0) {
    elevation = Math.max(0, lift)
    generatedPose = frame
    setAngles(frame)
    for (const [side] of sides)
      for (const key of Object.keys(handValues[side]))
        handValues[side][key] = frame[key + side] / 100
    place(frame['root:tx'], frame['root:ty'] + elevation, frame['root:tz'])
  }
  function currentFrame() {
    if (generatedPose) return { ...generatedPose }
    return Object.fromEntries(channels.map((r) => [r.key, read(r)]))
  }
  function read(row) {
    if (generatedPose)
      return (
        Math.round(generatedPose[row.key] * (row.unit === 'm' ? 1000 : 1)) /
        (row.unit === 'm' ? 1000 : 1)
      )
    if (row.axis?.length > 1) return 0
    if (row.digit) {
      const v = handValues[row.side]
      const value =
        row.digit === 'grip'
          ? digits.reduce((total, [k]) => total + (v[k] || 0), 0) / 5
          : v[row.digit] || 0
      return Math.round(value * 100)
    }
    const part = bones.get(row.bone)
    euler.setFromQuaternion(q.copy(part.rest).invert().multiply(part.bone.quaternion), 'ZYX')
    return Math.round((euler[row.axis] / rad) * row.sign)
  }
  function adjust(row, value) {
    const v = MathUtils.clamp(Number(value), row.min, row.max)
    if (!Number.isFinite(v)) return
    if (generatedPose) return applyFrame(targets(generatedPose, { [row.key]: v }), elevation)
    if (row.digit === 'grip') grip(row.side, v / 100, handValues[row.side].spread)
    else if (row.digit) hand(row.side, { ...handValues[row.side], [row.digit]: v / 100 })
    else {
      const { bone, rest } = bones.get(row.bone)
      euler.setFromQuaternion(q.copy(rest).invert().multiply(bone.quaternion), 'ZYX')
      euler[row.axis] = v * row.sign * rad
      bone.quaternion.copy(rest).multiply(q.setFromEuler(euler))
    }
  }
  function snapshot() {
    return {
      frame: generatedPose,
      elevation,
      q: all.map((p) => p.bone.quaternion.clone()),
      p: bones.get('pelvis').bone.position.clone(),
      hands: JSON.parse(JSON.stringify(handValues)),
    }
  }
  // These are animation data only. Loading never evaluates file contents as code.
  function serialize(poses) {
    return JSON.stringify(poses.map((p) => [p.p.toArray(), p.q.map((q) => q.toArray()), p.hands]))
  }
  function restore(text) {
    const frames = JSON.parse(text)
    const valid = (v, n) =>
      Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x) && Math.abs(x) < 3)
    if (!Array.isArray(frames) || frames.length > 12) return []
    return frames.map(([pos, rot, hands]) => {
      if (
        !valid(pos, 3) ||
        !Array.isArray(rot) ||
        rot.length !== all.length ||
        rot.some((q) => !valid(q, 4))
      )
        throw new Error('无效姿势')
      for (const side of ['L', 'R'])
        for (const k of ['thumb', 'index', 'middle', 'ring', 'pinky', 'spread']) {
          if (!Number.isFinite(hands[side][k])) throw new Error('无效手势')
        }
      return {
        p: bones.get('pelvis').pos.clone().fromArray(pos),
        q: rot.map((v) => new Quaternion().fromArray(v).normalize()),
        hands,
      }
    })
  }
  function blend(a, b, t) {
    if (a.frame && a === b) return applyFrame(a.frame, a.elevation)
    elevation = 0
    generatedPose = null
    bones.get('root').bone.position.copy(bones.get('root').pos)
    const w = smooth(t)
    all.forEach(({ bone }, i) => bone.quaternion.slerpQuaternions(a.q[i], b.q[i], w))
    bones.get('pelvis').bone.position.lerpVectors(a.p, b.p, w)
    for (const [side] of sides) {
      const values = {}
      for (const k of ['thumb', 'index', 'middle', 'ring', 'pinky', 'spread'])
        values[k] = MathUtils.lerp(a.hands[side][k] || 0, b.hands[side][k] || 0, w)
      hand(side, values)
    }
  }
  return {
    sample,
    kinematics,
    get elevation() {
      return elevation
    },
    parents,
    currentFrame,
    applyFrame,
    articulate,
    read,
    adjust,
    neutral,
    snapshot,
    blend,
    bones,
    serialize,
    restore,
    get generated() {
      return generatedPose !== null
    },
  }
}
