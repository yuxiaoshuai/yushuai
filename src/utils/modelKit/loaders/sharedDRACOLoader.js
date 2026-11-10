import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'

const sharedDecoders = new Map()

// three 0.176.0 keeps a rejected decoderPending forever. Keep successful
// initialization shared, but allow a later load to retry failed library requests.
// This small override must be checked when upgrading Three.js.
class RetryableDRACOLoader extends DRACOLoader {
  _initDecoder() {
    if (this.decoderPending) return this.decoderPending

    const pending = super._initDecoder().catch((error) => {
      if (this.decoderPending === pending) this.decoderPending = null
      throw error
    })
    this.decoderPending = pending
    return pending
  }

  preload() {
    // Like the upstream API, this returns the loader, not a readiness Promise.
    // A speculative preload failure is handled; a model load still sees errors.
    this._initDecoder().catch(() => {})
    return this
  }
}

export function getSharedDRACOLoader(decoderPath = `${import.meta.env.BASE_URL}draco/`) {
  const path = decoderPath.endsWith('/') ? decoderPath : `${decoderPath}/`
  if (!sharedDecoders.has(path)) {
    const loader = new RetryableDRACOLoader()
    loader.setDecoderPath(path)
    loader.setWorkerLimit(2)
    sharedDecoders.set(path, loader)
  }

  // Application-owned: scenes must not dispose this bounded, shared worker pool.
  return sharedDecoders.get(path)
}
