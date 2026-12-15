import { Vector3 } from 'three'

// Compile only validated data. A landmark on a moving target is read again
// after every FK pass, including after collision projection.
export function createGoal(rig, spec) {
  const k = rig.kinematics
  const { effector, target, offset, space = 'world', normal, orientation, pole } = spec
  const anchor = typeof target === 'string'
  const vector = new Vector3()
  const root = rig.bones.get('root').bone
  const position = target === undefined ? null : new Vector3()
  const direction = orientation || normal ? new Vector3() : null
  const bend = pole ? new Vector3() : null
  const axis = new Vector3()
  const weight =
    (spec.weight ?? 1) *
    2 ** ((spec.priority ?? 2) - 2) *
    ((spec.hard ?? spec.mode === 'lock') ? 16 : 1)
  const result = {
    spec,
    effector,
    position,
    direction,
    bend,
    weight,
    tolerance: spec.tolerance ?? 0.008,
    resolve() {
      if (position) {
        if (space === 'bone' || space === 'landmark') {
          k.toWorld(offset ?? [0, 0, 0], space, target, position)
        } else {
          if (anchor) k.point(target, position)
          else k.toWorld(target, space, undefined, position)
          if (offset) {
            vector.fromArray(offset)
            if (space === 'robot') vector.applyQuaternion(root.quaternion)
            position.add(vector)
          }
        }
        if (spec.distance) {
          if (normal) axis.fromArray(normal).normalize()
          else if (anchor && space !== 'bone') k.normal(target, axis)
          else axis.set(0, 1, 0)
          position.addScaledVector(axis, spec.distance)
        }
      }
      if (orientation) {
        direction.fromArray(orientation).normalize()
        if (space === 'robot') direction.applyQuaternion(root.quaternion)
      } else if (normal) direction.fromArray(normal).normalize().negate()
      if (bend) {
        bend.fromArray(pole).normalize()
        if (space === 'robot') bend.applyQuaternion(root.quaternion)
      }
      return result
    },
    error() {
      result.resolve()
      const read = spec.load ? k.contact : k.point
      const distance = position ? read(effector, vector).distanceTo(position) : 0
      const angle = direction ? (k.normal(effector, vector).angleTo(direction) * 180) / Math.PI : 0
      return {
        effector,
        target: position?.toArray(),
        position: distance,
        angle,
        slip: spec.mode === 'lock' ? distance : 0,
        satisfied: distance <= result.tolerance && angle < 5,
      }
    },
  }
  return result
}
