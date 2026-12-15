import { Box3, Vector3 } from 'three'

// The mechanical GLB is rigidly skinned. Convert its vertices to bone space once
// so the support point can be found for any orientation, including inversions.
export function createGrounding(model, bones) {
  const root = bones.get('root').bone
  const pivot = bones.get('pelvis').pos
  const parts = new Map()
  const point = new Vector3()
  model.traverse((mesh) => {
    if (!mesh.isSkinnedMesh) return
    const { position, skinIndex, skinWeight } = mesh.geometry.attributes
    const { bones: joints, boneInverses } = mesh.skeleton
    for (let i = 0; i < position.count; i++) {
      if (
        skinWeight.getX(i) !== 1 ||
        skinWeight.getY(i) ||
        skinWeight.getZ(i) ||
        skinWeight.getW(i)
      )
        throw new Error('接地计算需要单骨骼绑定的机器人网格')
      const index = skinIndex.getX(i)
      const bone = joints[index]
      if (!parts.has(bone))
        parts.set(bone, { bone, box: new Box3(), bindBox: new Box3(), points: [], bound: 0 })
      const part = parts.get(bone)
      point.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix)
      part.bindBox.expandByPoint(point)
      point.applyMatrix4(boneInverses[index])
      part.box.expandByPoint(point)
      part.points.push(point.x, point.y, point.z)
    }
  })
  const segments = [...parts.values()]
  if (!segments.length) throw new Error('未找到机器人蒙皮网格')
  for (const part of segments) part.points = Float32Array.from(part.points)

  const lowest = { bone: null, local: new Vector3() }
  function minimumY({ bone, points }, recordBelow = -Infinity) {
    const m = bone.matrixWorld.elements
    const a = m[1],
      b = m[5],
      c = m[9]
    let low = Infinity,
      index = 0
    for (let i = 0; i < points.length; i += 3) {
      const y = a * points[i] + b * points[i + 1] + c * points[i + 2]
      if (y < low) {
        low = y
        index = i
      }
    }
    if (low + m[13] < recordBelow) {
      lowest.bone = bone
      lowest.local.fromArray(points, index)
    }
    return low + m[13]
  }

  function support() {
    root.updateWorldMatrix(true, true)
    // Project local boxes onto the vertical. Only inspect vertices in parts
    // whose lower bound can actually beat the current contact point.
    let first = segments[0]
    for (const part of segments) {
      const { min, max } = part.box
      const m = part.bone.matrixWorld.elements
      part.bound =
        m[13] +
        m[1] * (m[1] < 0 ? max.x : min.x) +
        m[5] * (m[5] < 0 ? max.y : min.y) +
        m[9] * (m[9] < 0 ? max.z : min.z)
      if (part.bound < first.bound) first = part
    }
    let low = minimumY(first, Infinity)
    for (const part of segments)
      if (part !== first && part.bound < low) low = Math.min(low, minimumY(part, low))
    return low
  }

  // Calibrate against the compressed mesh in the bind pose, including its
  // sub-millimetre quantization error. The GLB's root parent is world-aligned.
  const ground = support()
  function place(x, y, z) {
    const p = root.position
    p.copy(pivot).applyQuaternion(root.quaternion).negate().add(pivot)
    p.x += x
    p.z += z
    p.y = 0
    p.y = ground + y - support()
    root.updateWorldMatrix(false, true)
  }
  // The bounds in support() were evaluated before vertical placement.
  // Test only shells whose translated bounds can intersect the floor band.
  function floorParts() {
    const hits = []
    for (const part of segments) {
      if (part.bound + root.position.y > ground + 0.001) continue
      if (minimumY(part) <= ground + 0.001) hits.push(part.bone.name.replaceAll('.', ''))
    }
    return hits
  }
  return Object.assign(place, { ground, parts, minimumY, lowest, floorParts })
}
