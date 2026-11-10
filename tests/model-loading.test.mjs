import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// Bundle using the installed Vite dependency, including the current Three.js
// implementation. No browser, downloaded package or generated file is needed.
const { outputFiles } = await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), contents: `
    export * as THREE from 'three';
    export { getSharedDRACOLoader } from './src/utils/modelKit/loaders/sharedDRACOLoader.js';
    export { createGLTFLoader } from './src/utils/modelKit/loaders/createGLTFLoader.js';
    export * from './src/utils/modelKit/loaders/modelCache.js';
    export { disposeModel } from './src/utils/modelKit/performance/disposeModel.js';
  ` },
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  define: { 'import.meta.env.BASE_URL': '"/portfolio/"' },
})
const {
  THREE, getSharedDRACOLoader, createGLTFLoader, setModelCache,
  getModelFromCache, removeModelCache, clearModelCache, cloneCachedModel, disposeModel,
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`)

function fakeLibraries(loader) {
  let calls = 0
  loader._loadLibrary = async (url) => {
    calls += 1
    return url.endsWith('.wasm') ? new ArrayBuffer(0) : 'var DracoDecoderModule = function () {};'
  }
  return () => calls
}

test('Draco instances reuse the deployment base path and have a bounded worker pool', () => {
  const loader = getSharedDRACOLoader()
  assert.equal(loader.decoderPath, '/portfolio/draco/')
  assert.equal(loader.workerLimit, 2)
  assert.equal(loader, getSharedDRACOLoader('/portfolio/draco'))
  assert.equal(loader.decoderPending, null, 'getting a loader must not download before a 3D load')
})

test('concurrent preloads use one initialization and preload returns the loader', async () => {
  const loader = getSharedDRACOLoader('/tests/concurrent/')
  const callCount = fakeLibraries(loader)
  assert.equal(loader.preload(), loader)
  const pending = loader._initDecoder()
  assert.equal(loader.preload(), loader)
  assert.equal(loader._initDecoder(), pending)
  await pending
  assert.equal(callCount(), 2, 'one wrapper and one WASM request')
  assert.equal(loader.workerPool.length, 0, 'preload prepares libraries; decoding creates workers later')
  loader.dispose()
})

test('failed preload can retry on the same shared instance without caching rejection', async () => {
  const loader = getSharedDRACOLoader('/tests/retry/')
  loader._loadLibrary = async () => { throw new Error('offline') }
  assert.equal(loader.preload(), loader)
  const firstAttempt = loader._initDecoder()
  assert.equal(loader._initDecoder(), firstAttempt)
  await assert.rejects(firstAttempt, /offline/)
  assert.equal(loader.decoderPending, null)
  assert.equal(getSharedDRACOLoader('/tests/retry/'), loader)
  const callCount = fakeLibraries(loader)
  const retry = loader._initDecoder()
  assert.notEqual(retry, firstAttempt)
  await retry
  assert.equal(callCount(), 2)
  assert.equal(loader._initDecoder(), retry)
  loader.dispose()
})

test('independent GLTF loaders preserve managers and options while reusing Draco', async () => {
  const draco = getSharedDRACOLoader('/tests/gltf/')
  const callCount = fakeLibraries(draco)
  const decoder = { supported: true }
  const manager = new THREE.LoadingManager()
  const first = createGLTFLoader({ dracoDecoderPath: '/tests/gltf/', meshoptDecoder: decoder })
  const second = createGLTFLoader({ dracoDecoderPath: '/tests/gltf/', manager, meshoptDecoder: null })
  assert.notEqual(first, second)
  assert.equal(first.meshoptDecoder, decoder)
  assert.equal(second.meshoptDecoder, null)
  assert.equal(second.manager, manager)
  assert.equal(first.dracoLoader, second.dracoLoader)
  await draco._initDecoder()
  assert.equal(callCount(), 2)
  draco.dispose()
})

function modelFixture() {
  const geometry = new THREE.BufferGeometry()
  const material = new THREE.MeshStandardMaterial()
  const bone = new THREE.Bone()
  const mesh = new THREE.SkinnedMesh(geometry, material)
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  const scene = new THREE.Group()
  scene.add(mesh)
  let geometryDisposals = 0
  let materialDisposals = 0
  geometry.addEventListener('dispose', () => { geometryDisposals += 1 })
  material.addEventListener('dispose', () => { materialDisposals += 1 })
  return { gltf: { scene, animations: [] }, mesh, count: () => [geometryDisposals, materialDisposals] }
}

test('evicting a cached model preserves resources until its last displayed clone closes', () => {
  const fixture = modelFixture()
  setModelCache('shared.glb', fixture.gltf)
  const first = cloneCachedModel(getModelFromCache('shared.glb'))
  const second = cloneCachedModel(getModelFromCache('shared.glb'))
  assert.equal(first.scene.children[0].geometry, fixture.mesh.geometry)
  assert.notEqual(first.scene.children[0].skeleton, fixture.mesh.skeleton)
  const firstSkeleton = first.scene.children[0].skeleton
  firstSkeleton.computeBoneTexture()
  let boneTextureDisposals = 0
  firstSkeleton.boneTexture.addEventListener('dispose', () => { boneTextureDisposals += 1 })
  removeModelCache('shared.glb')
  assert.equal(getModelFromCache('shared.glb'), undefined)
  assert.deepEqual(fixture.count(), [0, 0])
  first.dispose()
  first.dispose()
  assert.equal(boneTextureDisposals, 1)
  assert.deepEqual(fixture.count(), [0, 0])
  second.dispose()
  assert.deepEqual(fixture.count(), [1, 1])
})

test('cache replacement and aliases retain ownership until all cache entries are released', () => {
  const old = modelFixture()
  const replacement = modelFixture()
  setModelCache('replace.glb', old.gltf)
  const displayed = cloneCachedModel(old.gltf)
  setModelCache('replace.glb', replacement.gltf)
  assert.deepEqual(old.count(), [0, 0])
  displayed.dispose()
  assert.deepEqual(old.count(), [1, 1])
  setModelCache('alias.glb', replacement.gltf)
  removeModelCache('replace.glb')
  assert.deepEqual(replacement.count(), [0, 0])
  clearModelCache()
  assert.deepEqual(replacement.count(), [1, 1])
})

test('scene disposal releases shared resources once and closes owned bitmap data', () => {
  const fixture = modelFixture()
  let closes = 0
  const texture = new THREE.Texture({ close() { closes += 1 } })
  fixture.mesh.material.map = texture
  fixture.mesh.material.emissiveMap = texture
  fixture.gltf.scene.add(new THREE.Mesh(fixture.mesh.geometry, fixture.mesh.material))
  disposeModel(fixture.gltf.scene)
  assert.deepEqual(fixture.count(), [1, 1])
  assert.equal(closes, 1)
})
