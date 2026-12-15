import { Box3, Matrix4, Vector3 } from 'three'
import { digits, sides } from './skeleton.js'

// Anatomical regions are fractions of the individual shell's measured bind box
// (left/up/forward). Pick the nearest skin vertex there, never the box corner.
// The direction is a functional outward normal, e.g. the finger's pointing axis,
// rather than the shading normal of a bevel or screw on the selected vertex.
const front = [0, 0, 1]
const down = [0, -1, 0]
const regions = [
  ['head_top', 'head', [0, 1, 0], [0.5, 1, 0.45]],
  ['forehead', 'head', front, [0.5, 0.71, 1]],
  ['brow', 'head', front, [0.5, 0.54, 1]],
  ['chin', 'head', [0, -0.5, 1], [0.5, 0.035, 1]],
  ['neck', 'neck', front, [0.5, 0.42, 1]],
  ['chest', 'chest', front, [0.5, 0.62, 1]],
  ['abdomen', 'spine', front, [0.5, 0.6, 1]],
  ['waist', 'pelvis', front, [0.5, 0.75, 1]],
  ['pelvis', 'pelvis', front],
  ['seat', 'pelvis', down, 'seat'],
]
for (const [s, , sign] of sides) {
  const side = s === 'L' ? 'left_' : 'right_'
  const outside = [sign, 0, 0]
  const palm = [-sign, 0, 0]
  const lateral = (sign + 1) / 2
  regions.push(
    [side + 'temple', 'head', [sign, 0, 0.4], [lateral, 0.57, 0.72]],
    [side + 'brow', 'head', front, [0.5 + sign * 0.2, 0.54, 1]],
    [side + 'face', 'head', [sign, 0, 0.7], [lateral, 0.33, 0.84]],
    [side + 'waist', 'pelvis', outside, [lateral, 0.75, 0.57]],
    [side + 'shoulder', 'upper_arm' + s, [0, 1, 0.5], [0.5, 1, 0.8]],
    [side + 'elbow', 'forearm' + s, [0, 0, -1], [0.5, 0.5, 0]],
    [side + 'wrist', 'hand' + s, palm],
    [side + 'palm', 'hand' + s, palm, [1 - lateral, 0.38, 0.5]],
    [side + 'hand_back', 'hand' + s, outside, [lateral, 0.38, 0.5]],
    ...digits.map(([digit]) => [side + digit + '_tip', digit + '03' + s, null, 'tip']),
    [side + 'hip', 'thigh' + s, outside],
    [side + 'thigh', 'thigh' + s, front, [0.5, 0.5, 1]],
    [side + 'knee', 'shin' + s, front, [0.5, 0.88, 1]],
    [side + 'ankle', 'foot' + s, down],
    [side + 'foot', 'foot' + s, down, 'sole'],
    [side + 'toe', 'toe' + s, down, 'toe'],
    [side + 'heel', 'foot' + s, down, 'heel'],
  )
}
export const landmarkNames = Object.freeze(regions.map(([name]) => name))

export function calibrateLandmarks(bones, parts) {
  const inverse = new Matrix4()
  const point = new Vector3()
  const target = new Vector3()
  const patches = new Map()
  // Measure the load-bearing footprint, excluding the rounded edges above it.
  function patch(id) {
    if (patches.has(id)) return patches.get(id)
    const { bone } = bones.get(id)
    const { points, bindBox } = parts.get(bone)
    const box = new Box3()
    for (let i = 0; i < points.length; i += 3) {
      point.fromArray(points, i).applyMatrix4(bone.matrixWorld)
      if (point.y - bindBox.min.y < 0.001) box.expandByPoint(point)
    }
    patches.set(id, box)
    return box
  }
  const markers = new Map()
  for (const [name, id, direction, region] of regions) {
    const { bone } = bones.get(id)
    const { box, bindBox, points } = parts.get(bone)
    inverse.copy(bone.matrixWorld).invert()
    const local = new Vector3()
    const normal = direction
      ? new Vector3(...direction).transformDirection(inverse)
      : new Vector3(0, 1, 0)
    if (Array.isArray(region) || region === 'tip') {
      if (region === 'tip') target.set(0, box.max.y, 0)
      else {
        bindBox.getSize(target).multiply(point.fromArray(region)).add(bindBox.min)
        target.applyMatrix4(inverse)
      }
      let nearest = Infinity
      for (let i = 0; i < points.length; i += 3) {
        const distance = point.fromArray(points, i).distanceToSquared(target)
        if (distance < nearest) {
          nearest = distance
          local.copy(point)
        }
      }
    } else if (region) {
      const area = patch(id)
      area.getCenter(local).setY(bindBox.min.y)
      if (region === 'heel') local.z = area.min.z
      if (region === 'toe') local.z = area.max.z
      if (region === 'sole') local.z = (area.min.z + patch('toe' + id.at(-1)).max.z) / 2
      local.applyMatrix4(inverse)
    }
    // With no region the landmark is the actual joint pivot.
    markers.set(name, { bone: id, local, normal })
  }
  return markers
}
