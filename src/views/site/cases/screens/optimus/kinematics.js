import { Box3, Matrix4, Quaternion, Vector3 } from 'three'
import { calibrateLandmarks } from './landmarks.js'
import { byBone, digits } from './skeleton.js'

const round = (v) => Math.round(v * 1000) / 1000
const compactPoints = [
  'pelvis',
  'seat',
  'chest',
  'forehead',
  'head_top',
  ...['left_', 'right_'].flatMap((s) =>
    ['shoulder', 'elbow', 'palm', 'index_tip', 'knee', 'foot'].map((name) => s + name),
  ),
]

// Called in bind pose. No second skeleton, no repeated skinning, and no
// hierarchy walk in the hot path: the IK solver refreshes FK once per pass.
export function createKinematics(bones, parents, grounding) {
  const { ground, parts, minimumY } = grounding
  const landmarks = calibrateLandmarks(bones, parts)
  const matrix = (id) => bones.get(id).bone.matrixWorld
  const update = () => bones.get('root').bone.updateWorldMatrix(true, true)
  function point(name, out = new Vector3()) {
    const marker = landmarks.get(name)
    return out.copy(marker.local).applyMatrix4(matrix(marker.bone))
  }
  function normal(name, out = new Vector3()) {
    const marker = landmarks.get(name)
    return out.copy(marker.normal).transformDirection(matrix(marker.bone))
  }
  function bottom(name) {
    const marker = landmarks.get(name)
    const part = parts.get(bones.get(marker.bone).bone)
    return part ? minimumY(part) : point(name).y
  }
  // A seat fixes a horizontal location and a surface height. When the
  // pelvis rolls, its bind-pose marker can be centimetres above the shell.
  function contact(name, out = new Vector3()) {
    point(name, out)
    if (name === 'seat') out.y = bottom(name)
    return out
  }
  // Use the centre of the lowest 1 mm of the shell. Choosing a single
  // winning vertex would jump between edges on a nearly horizontal patch.
  const patch = new Box3()
  const vertex = new Vector3()
  function patchCenter(name, out) {
    const { bone } = bones.get(landmarks.get(name).bone)
    const { points } = parts.get(bone)
    const m = bone.matrixWorld.elements
    const ceiling = out.y + 0.001
    patch.makeEmpty()
    for (let i = 0; i < points.length; i += 3) {
      vertex.fromArray(points, i)
      if (m[1] * vertex.x + m[5] * vertex.y + m[9] * vertex.z + m[13] <= ceiling)
        patch.expandByPoint(vertex.applyMatrix4(bone.matrixWorld))
    }
    const height = out.y
    return patch.getCenter(out).setY(height)
  }
  // Support mapping for a single rigid shell. Project onto M^T n locally
  // and transform only the winning vertex back to the world frame.
  function supportPoint(id, direction, out = new Vector3()) {
    const { bone } = bones.get(id)
    const part = parts.get(bone)
    if (!part) return out.setFromMatrixPosition(bone.matrixWorld)
    const { points } = part
    const m = bone.matrixWorld.elements
    const { x, y, z } = direction
    const a = x * m[0] + y * m[1] + z * m[2]
    const b = x * m[4] + y * m[5] + z * m[6]
    const c = x * m[8] + y * m[9] + z * m[10]
    let best = -Infinity
    let index = 0
    for (let i = 0; i < points.length; i += 3) {
      const projection = a * points[i] + b * points[i + 1] + c * points[i + 2]
      if (projection > best) {
        index = i
        best = projection
      }
    }
    return out.fromArray(points, index).applyMatrix4(bone.matrixWorld)
  }

  // robot = root basis about the pelvis, bone = authored moving joint frame,
  // landmark = that same local basis translated to the calibrated surface.
  const transform = new Matrix4()
  const origin = new Vector3()
  function basis(space, reference) {
    if (space === 'world') return transform.identity()
    if (space === 'robot')
      return transform
        .copy(matrix('root'))
        .setPosition(origin.setFromMatrixPosition(matrix('pelvis')))
    if (space === 'bone') return transform.copy(matrix(reference))
    if (space === 'landmark')
      return transform
        .copy(matrix(landmarks.get(reference).bone))
        .setPosition(point(reference, origin))
    throw new RangeError('未知坐标系 ' + space)
  }
  const copy = (out, value) => (value.isVector3 ? out.copy(value) : out.fromArray(value))
  function toWorld(value, space = 'world', reference, out = new Vector3()) {
    return copy(out, value).applyMatrix4(basis(space, reference))
  }
  function fromWorld(value, space = 'world', reference, out = new Vector3()) {
    return copy(out, value).applyMatrix4(basis(space, reference).invert())
  }

  // GLTF stores pivots, not Blender tail lengths. Measure primary links between
  // pivots and terminal links to the shell along local +Y. A coaxial actuator
  // (e.g. forearm roll) really has a zero-length incoming edge.
  const topology = {}
  const orientation = new Quaternion()
  for (const [name, { bone, pos, rest }] of bones) {
    const children = bone.children
      .filter((b) => b.isBone)
      .map((b) => b.name.replaceAll('.', ''))
    const primary =
      children.find((id) => id === 'spine' || id === 'neck' || id.startsWith('middle')) ??
      children[0]
    const axes = byBone
      .get(name)
      .map(({ axis, key, sign, min, max, unit }) => ({ axis, key, sign, min, max, unit }))
    topology[name] = {
      parent: parents[name] ?? null,
      children,
      length: primary ? bones.get(primary).pos.length() : parts.get(bone).box.max.y,
      position: pos.toArray(),
      quaternion: rest.toArray(),
      worldPosition: origin.setFromMatrixPosition(bone.matrixWorld).toArray(),
      worldQuaternion: orientation
        .setFromRotationMatrix(bone.matrixWorld)
        .normalize()
        .toArray(),
      order: 'ZYX',
      dof: axes.length,
      axes,
    }
  }
  // Geometrical upper bounds, not a promise that joint limits permit every
  // point on the sphere. Measure each side independently before rounding.
  function chainLength(base, marker) {
    const { bone, local } = landmarks.get(marker)
    let distance = local.length()
    for (let id = bone; id !== base; id = parents[id]) distance += bones.get(id).pos.length()
    return distance
  }
  const reach = {}
  for (const [side, s] of [
    ['left_', 'L'],
    ['right_', 'R'],
  ]) {
    const arm = (id) => chainLength('upper_arm' + s, side + id)
    const leg = (id) => chainLength('thigh' + s, side + id)
    reach[s] = {
      arm: Math.max(...digits.map(([digit]) => arm(digit + '_tip'))),
      wrist: arm('wrist'),
      leg: leg('toe'),
      ankle: leg('ankle'),
    }
  }
  const height = Math.max(...Array.from(parts.values(), (p) => p.bindBox.max.y)) - ground
  const span = (id) =>
    new Vector3()
      .setFromMatrixPosition(matrix(id + 'L'))
      .distanceTo(origin.setFromMatrixPosition(matrix(id + 'R')))
  const proportions = {
    shoulders: span('upper_arm') / height,
    hips: span('thigh') / height,
    pelvisHeight: (point('pelvis').y - ground) / height,
    arm: reach.L.arm / height,
    leg: reach.L.leg / height,
  }
  function state() {
    update()
    const result = {}
    for (const [name, { bone }] of bones) {
      result[name] = {
        ...topology[name],
        current: {
          position: bone.position.toArray(),
          quaternion: bone.quaternion.toArray(),
          worldPosition: origin.setFromMatrixPosition(bone.matrixWorld).toArray(),
          worldQuaternion: orientation
            .setFromRotationMatrix(bone.matrixWorld)
            .normalize()
            .toArray(),
        },
      }
    }
    return result
  }
  function summary() {
    update()
    return {
      height: round(height),
      ground: round(ground),
      reach: Object.fromEntries(
        Object.keys(reach.L).map((key) => [key, round(Math.max(reach.L[key], reach.R[key]))]),
      ),
      points: Object.fromEntries(
        compactPoints.map((name) => [name, point(name, origin).toArray().map(round)]),
      ),
    }
  }
  return {
    landmarks,
    point,
    contact,
    patchCenter,
    normal,
    bottom,
    supportPoint,
    update,
    toWorld,
    fromWorld,
    ground,
    height,
    reach,
    proportions,
    topology,
    state,
    summary,
    lowest: grounding.lowest,
    floorParts: grounding.floorParts,
  }
}
