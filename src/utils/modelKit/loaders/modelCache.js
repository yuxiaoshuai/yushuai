import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { disposeModel } from '../performance/disposeModel'

const modelCache = new Map()
const resourceOwners = new WeakMap()

function getOwner(gltf) {
  if (!resourceOwners.has(gltf)) {
    resourceOwners.set(gltf, { cacheEntries: 0, instances: 0 })
  }
  return resourceOwners.get(gltf)
}

function disposeUnusedModel(gltf, owner) {
  if (owner.cacheEntries === 0 && owner.instances === 0) disposeModel(gltf.scene)
}

export function getModelFromCache(src) {
  return modelCache.get(src)
}

export function setModelCache(src, gltf) {
  if (!src || !gltf) return
  if (modelCache.get(src) === gltf) return
  removeModelCache(src)
  getOwner(gltf).cacheEntries += 1
  modelCache.set(src, gltf)
}

export function removeModelCache(src) {
  const cached = modelCache.get(src)
  modelCache.delete(src)
  if (!cached) return
  const owner = getOwner(cached)
  owner.cacheEntries -= 1
  disposeUnusedModel(cached, owner)
}

export function clearModelCache() {
  for (const src of modelCache.keys()) removeModelCache(src)
}

export function cloneCachedModel(gltf) {
  if (!gltf?.scene) return null

  const scene = cloneSkeleton(gltf.scene)
  const owner = getOwner(gltf)
  owner.instances += 1
  let disposed = false

  return {
    scene,
    animations: Array.isArray(gltf.animations) ? gltf.animations.slice() : [],
    rawGltf: gltf,
    dispose() {
      if (disposed) return
      disposed = true
      // Geometry/material/texture data belongs to the cached source, whereas
      // SkeletonUtils creates a skeleton owned by each displayed instance.
      disposeModel(scene, { disposeResources: false })
      owner.instances -= 1
      disposeUnusedModel(gltf, owner)
    },
  }
}
