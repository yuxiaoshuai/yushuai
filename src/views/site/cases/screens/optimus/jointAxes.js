import { joints } from './skeleton.js'

// For rest · Rz · Ry · Rx, remove the rotations to the right of the
// differentiated factor. This is also valid for mirrored joint conventions.
export const radians = Math.PI / 180
export function worldAxis(row, bone, pose, out) {
  if (row.unit === 'm') return out.set(0, 0, 0).setComponent('xyz'.indexOf(row.axis[1]), 1)
  if (row.axis === 'x') out.set(1, 0, 0)
  else {
    const x = (pose[row.bone + ':x'] || 0) * (joints.get(row.bone + ':x')?.sign ?? 1) * radians
    if (row.axis === 'y') out.set(0, Math.cos(x), -Math.sin(x))
    else {
      const y = (pose[row.bone + ':y'] || 0) * (joints.get(row.bone + ':y')?.sign ?? 1) * radians
      out.set(-Math.sin(y), Math.sin(x) * Math.cos(y), Math.cos(x) * Math.cos(y))
    }
  }
  return out.transformDirection(bone.matrixWorld).multiplyScalar(row.sign)
}
