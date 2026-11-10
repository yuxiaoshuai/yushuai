import { DISPOSABLE_TEXTURE_KEYS } from '../constants'

function disposeMaterial(material, disposedResources) {
  if (!material || disposedResources.has(material)) return
  disposedResources.add(material)

  DISPOSABLE_TEXTURE_KEYS.forEach((key) => {
    const texture = material[key]
    if (texture?.dispose && !disposedResources.has(texture)) {
      disposedResources.add(texture)
      texture.dispose()
      const images = Array.isArray(texture.source?.data) ? texture.source.data : [texture.source?.data]
      for (const image of images) {
        if (image?.close && !disposedResources.has(image)) {
          disposedResources.add(image)
          image.close()
        }
      }
    }
  })

  material.dispose?.()
}

export function disposeModel(target, options = {}) {
  const { disposeResources = true } = options

  if (!target) return

  const disposedResources = new Set()

  target.traverse?.((object) => {
    if (object.skeleton && !disposedResources.has(object.skeleton)) {
      disposedResources.add(object.skeleton)
      object.skeleton.dispose()
    }
    if (!disposeResources) return

    if (object.geometry?.dispose && !disposedResources.has(object.geometry)) {
      disposedResources.add(object.geometry)
      object.geometry.dispose()
    }

    if (Array.isArray(object.material)) {
      object.material.forEach((material) => disposeMaterial(material, disposedResources))
    } else {
      disposeMaterial(object.material, disposedResources)
    }
  })

  target.parent?.remove(target)
}
