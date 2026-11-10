import { createLoadingManager } from './createLoadingManager'
import { createGLTFLoader } from './createGLTFLoader'
import { cloneCachedModel, getModelFromCache, setModelCache } from './modelCache'
import { disposeModel } from '../performance/disposeModel'

function normalizeModelError(error, src) {
  const message = error?.message || 'Unknown loading error'
  return new Error(`Model load failed: ${src}. ${message}`)
}

function createModelResult(model) {
  const animations = Array.isArray(model.animations) ? model.animations : []
  const animationNames = animations.map((animation) => animation.name).filter(Boolean)

  return {
    scene: model.scene,
    animations,
    animationNames,
    rawGltf: model.rawGltf,
    dispose: model.dispose || (() => disposeModel(model.scene)),
  }
}

export async function loadGLTFModel(src, options = {}) {
  if (!src) {
    throw new Error('Model src is required.')
  }

  const useCache = options.cache !== false
  const cached = useCache ? getModelFromCache(src) : null

  if (cached) {
    const cloned = cloneCachedModel(cached)
    return createModelResult(cloned)
  }

  let loader
  try {
    const manager = createLoadingManager({
      onStart: options.onStart,
      onProgress: options.onProgress,
      onLoad: options.onLoad,
      onError: options.onError,
    })
    loader = createGLTFLoader({ ...options, manager })
    const rawGltf = await loader.loadAsync(src)

    if (useCache) {
      setModelCache(src, rawGltf)
      const cloned = cloneCachedModel(rawGltf)
      return createModelResult(cloned)
    }

    return createModelResult({
      scene: rawGltf.scene,
      animations: rawGltf.animations,
      rawGltf,
    })
  } catch (error) {
    throw normalizeModelError(error, src)
  } finally {
    // KTX2 is configured per renderer/load; Draco is application-owned.
    loader?.ktx2Loader?.dispose()
  }
}
