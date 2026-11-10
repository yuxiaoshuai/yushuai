import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { getSharedDRACOLoader } from './sharedDRACOLoader.js'
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'

function configureLoader(loader, options = {}) {
  const {
    dracoDecoderPath,
    ktx2TranscoderPath,
    renderer,
    meshoptDecoder = MeshoptDecoder,
  } = options

  if (dracoDecoderPath) {
    loader.setDRACOLoader(getSharedDRACOLoader(dracoDecoderPath).preload())
  }

  if (ktx2TranscoderPath && renderer) {
    const ktx2Loader = new KTX2Loader()
    ktx2Loader.setTranscoderPath(ktx2TranscoderPath)
    ktx2Loader.detectSupport(renderer)
    loader.setKTX2Loader(ktx2Loader)
  }

  if (meshoptDecoder) {
    loader.setMeshoptDecoder(meshoptDecoder)
  }

  return loader
}

export function createGLTFLoader(options = {}) {
  const { manager } = options
  // Managers, renderer capabilities and decoder options belong to this caller.
  return configureLoader(new GLTFLoader(manager), options)
}
