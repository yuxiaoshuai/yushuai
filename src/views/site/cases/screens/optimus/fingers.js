import { Vector3 } from 'three'
import { byBone, digits } from './skeleton.js'
import { radians as rad, worldAxis } from './jointAxes.js'

// Optimus_Rig.glb 的局部骨骼增量。关节角与 Blender 工程的 Grip 驱动一致。
const clamp01 = (value) => Math.max(0, Math.min(1, Number(value) || 0))
// 指名、三节屈曲角、掌指关节张开角（度）。
const fingers = [
  ['index', 79, 92, 64, 9],
  ['middle', 82, 94, 62, 0],
  ['ring', 81, 94, 60, -5],
  ['pinky', 77, 90, 52, -12],
]

// Blender 的 XYZ 对应 Rz·Ry·Rx，Three.Euler('XYZ') 对应 Rx·Ry·Rz。
// 将复合旋转转成 Three.js 所需的 XYZ 弧度。这里的角度远离万向节锁。
function xyz(x, y, z) {
  if (!y && !z) return [x, 0, 0]
  const sx = Math.sin(x),
    cx = Math.cos(x)
  const sy = Math.sin(y),
    cy = Math.cos(y)
  const sz = Math.sin(z),
    cz = Math.cos(z)
  return [
    Math.atan2(cz * sx - sz * sy * cx, cy * cx),
    Math.asin(cz * sy * cx + sz * sx),
    Math.atan2(sz * cx - cz * sy * sx, cz * cy),
  ]
}

/**
 * side 为 'L' 或 'R'。thumb/index/middle/ring/pinky 各取 0–1，0 伸直，1 弯曲。
 * 可选 spread 控制张指。握拳时让五指共用同一个连续值，拇指会绕过食指。
 * 返回原始 GLB 骨名到 [x,y,z] 角度的映射，每帧由初始局部四元数右乘增量。
 */
export function fingerAngles(side, amounts = {}) {
  if (side !== 'L' && side !== 'R') throw new RangeError('side 必须是 L 或 R')
  const sign = side === 'L' ? 1 : -1
  const spread = clamp01(amounts.spread)
  const pose = {}
  for (const [name, base, mid, tip, fan] of fingers) {
    const t = clamp01(amounts[name])
    const angle = sign * fan * spread * (1 - t) ** 2
    pose[`${name}.01.${side}`] = [base * t, 0, angle]
    pose[`${name}.02.${side}`] = [mid * t, 0, 0]
    pose[`${name}.03.${side}`] = [tip * t, 0, 0]
  }
  const t = clamp01(amounts.thumb)
  const u = t ** 3
  const sweep = 4 * u * (1 - u)
  pose[`thumb.01.${side}`] = [
    20 * u - 10 * spread * (1 - t) ** 2,
    sign * (-14 * u - 3 * sweep),
    sign * (14 * u + 9 * sweep),
  ]
  pose[`thumb.02.${side}`] = [30 * u, 0, 0]
  pose[`thumb.03.${side}`] = [61 * u, 0, 0]
  return pose
}
export function fingerPose(side, amounts = {}) {
  const pose = fingerAngles(side, amounts)
  for (const [key, [x, y, z]] of Object.entries(pose)) pose[key] = xyz(x * rad, y * rad, z * rad)
  return pose
}

// Project the most protruding phalanx of each finger behind the supporting
// palm shell. The plane is attached to the hand, so this also works before
// wrist IK or for a surface other than the floor. Keep explicit edits intact.
export function levelDigits(rig, pose, effector, authored = {}, planeNormal = null) {
  const k = rig.kinematics
  if (!effector.endsWith('_palm')) return
  const hand = k.landmarks.get(effector).bone
  const side = hand.at(-1)
  if (Object.hasOwn(authored, 'grip' + side)) return
  const normal = planeNormal ?? k.normal(effector)
  const surface = k.supportPoint(hand, normal)
  const candidate = new Vector3()
  const contact = new Vector3()
  const axis = new Vector3()
  const lever = new Vector3()
  const gradients = []
  const free = digits.flatMap(([digit]) => {
    if (Object.hasOwn(authored, digit + side)) return []
    const links = [1, 2, 3].map((i) => digit + '0' + i + side)
    return [{ digit, links }]
  })
  for (let pass = 0; pass < 8; pass++) {
    let changed = false
    for (const { digit, links } of free) {
      let depth = 0.00025
      let last = -1
      for (let i = 0; i < links.length; i++) {
        k.supportPoint(links[i], normal, candidate)
        const d = candidate.dot(normal) - surface.dot(normal)
        if (d > depth) {
          depth = d
          last = i
          contact.copy(candidate)
        }
      }
      if (last < 0) continue
      // A fist can sit on the far side of the hinge singularity, where a
      // local gradient would tighten the grip. Start a new load-bearing
      // contact with protruding, unauthored curls relaxed towards bind pose.
      if (!pass) {
        let opened = false
        for (const id of links) {
          const key = id + ':x'
          if (pose[key] <= 0 || Object.hasOwn(authored, key)) continue
          pose[key] = 0
          opened = true
        }
        if (opened) {
          if (!Object.hasOwn(authored, links[1] + ':x')) pose[digit + side] = 0
          pose['grip' + side] = digits.reduce((sum, [d]) => sum + pose[d + side], 0) / digits.length
          changed = true
          continue
        }
      }
      gradients.length = 0
      let norm = 0.000025
      for (let i = 0; i <= last; i++) {
        const id = links[i]
        const { bone } = rig.bones.get(id)
        lever.setFromMatrixPosition(bone.matrixWorld).sub(contact).cross(normal)
        for (const row of byBone.get(id)) {
          const { key, min, max } = row
          if (Object.hasOwn(authored, key)) continue
          if (Object.hasOwn(authored, 'spread' + side) && row.axis === 'z') continue
          // Negative normal-distance derivative in metres per radian.
          const g = lever.dot(worldAxis(row, bone, pose, axis))
          if (g > 0 ? pose[key] >= max : pose[key] <= min) continue
          gradients.push({ row, g })
          norm += g * g
        }
      }
      for (const {
        row: { key, min, max },
        g,
      } of gradients) {
        const delta = Math.max(-15, Math.min(15, (depth * g) / (norm * rad)))
        const next = Math.min(max, Math.max(min, pose[key] + delta))
        if (Math.abs(next - pose[key]) < 1e-5) continue
        pose[key] = next
        changed = true
      }
    }
    if (!changed) break
    rig.applyFrame(pose, rig.elevation)
    k.supportPoint(hand, normal, surface)
  }
}
