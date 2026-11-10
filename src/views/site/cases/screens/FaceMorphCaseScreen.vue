<template>
  <section class="face-morph-case" aria-label="面部表情动画演示">
    <header class="face-heading">
      <h1>{{ caseItem?.title || '面部表情动画' }}</h1>
    </header>

    <div class="face-stage">
      <div ref="sceneHost" class="face-canvas" />
      <div ref="guiHost" class="face-parameters" :hidden="!ready" />

      <div v-if="loading || errorMessage" class="face-status" role="status" aria-live="polite">
        <template v-if="errorMessage">
          <p>{{ errorMessage }}</p>
          <button type="button" @click="initialize">重新加载</button>
          <details v-if="errorDetails" class="face-error-details">
            <summary>查看错误详情</summary>
            <pre>{{ errorDetails }}</pre>
          </details>
        </template>
        <template v-else>
          <p>{{ progress < 95 ? '正在加载面部模型' : '正在准备表情动画' }} · {{ progress }}%</p>
          <progress :value="progress" max="100" aria-label="面部模型加载进度" />
        </template>
      </div>

      <div v-if="ready" class="face-playback" aria-label="动画控制">
        <button type="button" :aria-pressed="playing" @click="togglePlayback">
          {{ playing ? '暂停动画' : '播放动画' }}
        </button>
        <button type="button" @click="resetDemo">重置</button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  ACESFilmicToneMapping,
  AnimationMixer,
  Clock,
  Color,
  PerspectiveCamera,
  PMREMGenerator,
  Scene,
  WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { GUI } from 'three/addons/libs/lil-gui.module.min.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import { createFaceAnimationLoop, createFaceRenderer, describeFaceFailure, observeFaceSize } from '@/utils/modelKit/scene/faceStartup'

defineProps({
  caseItem: { type: Object, required: true },
  lightOn: { type: Boolean, default: true },
})

const sceneHost = ref(null)
const guiHost = ref(null)
const loading = ref(true)
const ready = ref(false)
const playing = ref(true)
const progress = ref(0)
const errorMessage = ref('')
const errorDetails = ref('')
const baseUrl = import.meta.env.BASE_URL
const modelUrl = `${baseUrl}models/gltf/facecap.glb`
// The bundled model's size also supplies progress when a server omits Content-Length.
const modelByteLength = 332808
let activeSession = null
let unmounted = false

function disposeModel(root) {
  const geometries = new Set()
  const materials = new Set()
  const textures = new Set()
  const skeletons = new Set()

  root.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry)
    if (object.skeleton) skeletons.add(object.skeleton)
    const objectMaterials = Array.isArray(object.material) ? object.material : [object.material]
    for (const material of objectMaterials) {
      if (!material) continue
      materials.add(material)
      for (const value of Object.values(material)) {
        if (value?.isTexture) textures.add(value)
      }
    }
  })

  for (const geometry of geometries) geometry.dispose()
  for (const material of materials) material.dispose()
  for (const texture of textures) {
    texture.dispose()
    texture.source?.data?.close?.()
  }
  for (const skeleton of skeletons) skeleton.dispose()
}

function destroySession(session) {
  if (!session || session.destroyed) return
  session.destroyed = true
  session.abortController.abort()
  session.stopResize?.()
  session.renderer?.domElement.removeEventListener('webglcontextlost', session.onContextLost)
  session.renderer?.setAnimationLoop(null)
  session.controls?.dispose()
  session.gui?.destroy()
  if (session.model) {
    session.mixer?.stopAllAction()
    session.mixer?.uncacheRoot(session.model)
    disposeModel(session.model)
  }
  session.environmentTarget?.dispose()
  session.scene?.clear()
  session.renderer?.dispose()
  session.renderer?.forceContextLoss()
  session.renderer?.domElement.remove()
  // A decoder in flight is released in loadModel's finally block, after its
  // pending work settles. Terminating workers earlier would strand that work.
}

function isCurrent(session) {
  return !unmounted && !session.destroyed && activeSession === session
}

function failSession(session, error, phase) {
  if (!isCurrent(session)) return
  console.error(`Face morph demo failed during ${phase}:`, error)
  const failure = describeFaceFailure(error, phase)
  errorMessage.value = failure.message
  errorDetails.value = failure.details
  loading.value = false
  ready.value = false
  destroySession(session)
}

async function downloadModel(session) {
  const response = await fetch(modelUrl, { signal: session.abortController.signal })
  if (!response.ok) throw new Error(`Model request failed: ${response.status}`)
  if (!response.body) return response.arrayBuffer()

  const reader = response.body.getReader()
  const total = response.headers.has('content-encoding')
    ? modelByteLength
    : Number(response.headers.get('content-length')) || modelByteLength
  const chunks = []
  let loaded = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      loaded += value.byteLength
      if (isCurrent(session)) progress.value = Math.min(94, Math.round((loaded / total) * 94))
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes.buffer
}

function createMorphControls(session) {
  const face = session.model.getObjectByName('mesh_2')
  if (!face?.morphTargetDictionary || !face.morphTargetInfluences) return

  session.gui = new GUI({ container: guiHost.value, title: '表情参数', width: 260 })
  for (const [name, index] of Object.entries(face.morphTargetDictionary)) {
    session.gui
      .add(face.morphTargetInfluences, String(index), 0, 1, 0.01)
      .name(name.replace('blendShape1.', ''))
      .listen()
      .onChange(() => { playing.value = false })
  }
  session.gui.close()
}

async function loadModel(session) {
  let decoder = null
  let phase = 'download'
  try {
    const bytes = await downloadModel(session)
    if (!isCurrent(session)) return
    progress.value = 95

    phase = 'decode'
    decoder = new KTX2Loader()
      .setTranscoderPath(`${baseUrl}basis/`)
      .detectSupport(session.renderer)
    await decoder.init()
    if (!isCurrent(session)) return

    const loader = new GLTFLoader()
      .setKTX2Loader(decoder)
      .setMeshoptDecoder(MeshoptDecoder)
    const gltf = await loader.parseAsync(bytes, `${baseUrl}models/gltf/`)
    if (!isCurrent(session)) {
      disposeModel(gltf.scene)
      return
    }

    phase = 'model'
    session.model = gltf.scene
    session.scene.add(session.model)
    session.mixer = new AnimationMixer(session.model)
    if (gltf.animations[0]) {
      session.action = session.mixer.clipAction(gltf.animations[0])
      session.action.play()
      session.mixer.update(0)
    }
    createMorphControls(session)
    session.clock.start()
    playing.value = true
    progress.value = 100
    loading.value = false
    ready.value = true
  } catch (error) {
    failSession(session, error, phase)
  } finally {
    // r176 counts initialized KTX2 loaders; dispose only after init was called.
    if (decoder?.transcoderPending) decoder.dispose()
  }
}

function initialize() {
  if (unmounted || !sceneHost.value || !guiHost.value) return
  destroySession(activeSession)
  loading.value = true
  ready.value = false
  playing.value = true
  progress.value = 0
  errorMessage.value = ''
  errorDetails.value = ''

  const session = {
    destroyed: false,
    abortController: new AbortController(),
    clock: new Clock(),
  }
  activeSession = session

  let phase = 'renderer'
  try {
    const renderer = createFaceRenderer((options) => new WebGLRenderer(options))
    session.renderer = renderer
    session.onContextLost = (event) => {
      event.preventDefault()
      const error = new Error('WebGL context lost')
      error.code = 'FACE_CONTEXT_LOST'
      failSession(session, error, 'render')
    }
    renderer.domElement.addEventListener('webglcontextlost', session.onContextLost)
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.toneMapping = ACESFilmicToneMapping
    renderer.domElement.setAttribute('role', 'img')
    renderer.domElement.setAttribute('aria-label', '面部表情三维模型，可拖动旋转、双指或滚轮缩放')
    sceneHost.value.appendChild(renderer.domElement)

    session.scene = new Scene()
    session.scene.background = new Color(0x666666)
    session.camera = new PerspectiveCamera(45, 1, 1, 20)
    session.camera.position.set(-1.8, 0.8, 3)

    phase = 'environment'
    let environment
    let pmremGenerator
    try {
      environment = new RoomEnvironment()
      pmremGenerator = new PMREMGenerator(renderer)
      session.environmentTarget = pmremGenerator.fromScene(environment)
      session.scene.environment = session.environmentTarget.texture
    } finally {
      environment?.dispose()
      pmremGenerator?.dispose()
    }

    phase = 'controls'
    session.controls = new OrbitControls(session.camera, renderer.domElement)
    session.controls.enableDamping = true
    session.controls.minDistance = 2.5
    session.controls.maxDistance = 5
    session.controls.minAzimuthAngle = -Math.PI / 2
    session.controls.maxAzimuthAngle = Math.PI / 2
    session.controls.maxPolarAngle = Math.PI / 1.8
    session.controls.target.set(0, 0.15, -0.2)
    session.controls.update()

    const resize = () => {
      if (!isCurrent(session) || !sceneHost.value) return
      const { width, height } = sceneHost.value.getBoundingClientRect()
      if (!width || !height) return
      session.camera.aspect = width / height
      // Preserve the desktop framing and keep the whole face visible in portrait.
      session.camera.fov = (2 * Math.atan(Math.tan(Math.PI / 8) / Math.min(1, width / height)) * 180) / Math.PI
      session.camera.updateProjectionMatrix()
      renderer.setSize(width, height, false)
    }
    phase = 'resize'
    session.stopResize = observeFaceSize(sceneHost.value, resize)
    resize()
    phase = 'render'
    renderer.setAnimationLoop(createFaceAnimationLoop(
      () => {
        const delta = Math.min(session.clock.getDelta(), 0.05)
        if (playing.value) session.mixer?.update(delta)
        session.controls.update()
        renderer.render(session.scene, session.camera)
      },
      () => isCurrent(session),
      (error) => failSession(session, error, 'render'),
    ))
    void loadModel(session)
  } catch (error) {
    failSession(session, error, phase)
  }
}

function togglePlayback() {
  if (ready.value) playing.value = !playing.value
}

function resetDemo() {
  const session = activeSession
  if (!session || !isCurrent(session) || !ready.value) return
  session.action?.stop().reset().play()
  session.mixer?.setTime(0)
  session.camera.position.set(-1.8, 0.8, 3)
  session.controls.target.set(0, 0.15, -0.2)
  session.controls.update()
  playing.value = true
}

onMounted(initialize)
onBeforeUnmount(() => {
  unmounted = true
  destroySession(activeSession)
  activeSession = null
})
</script>

<style scoped>
.face-morph-case {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr) auto;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #666;
  color: #fff;
}

.face-heading {
  position: absolute;
  z-index: 2;
  top: 16px;
  left: 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  height: 30px;
  padding: 0;
  pointer-events: none;
}

.face-heading p {
  margin: 0 0 4px;
  color: #e0e0e0;
  font-size: 10px;
  letter-spacing: 0.1em;
}

.face-heading h1 {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  line-height: 1.4;
}

.face-back {
  flex-shrink: 0;
  color: #fff;
  font-size: 13px;
  text-decoration: none;
}

.face-stage,
.face-canvas {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.face-canvas :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.face-parameters {
  position: absolute;
  z-index: 2;
  top: 16px;
  right: 24px;
  bottom: 64px;
  width: min(260px, calc(100% - 32px));
  pointer-events: none;
}

.face-parameters :deep(.lil-gui.root) {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 100%;
  border-radius: 6px;
  overflow: hidden;
  pointer-events: auto;
  --font-family: inherit;
  --font-size: 11px;
  --widget-height: 25px;
}

.face-parameters :deep(.lil-gui.root > .children) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.face-parameters :deep(.lil-gui.root > .title) {
  --title-height: 30px;
  flex-shrink: 0;
  line-height: 30px;
}

.face-status {
  position: absolute;
  z-index: 3;
  top: 50%;
  left: 50%;
  width: min(320px, calc(100% - 48px));
  padding: 22px;
  box-sizing: border-box;
  transform: translate(-50%, -50%);
  border: 1px solid #ffffff30;
  border-radius: 10px;
  background: #343434e8;
  text-align: center;
}

.face-status p {
  margin: 0 0 14px;
  font-size: 14px;
  line-height: 1.6;
}

.face-status progress {
  display: block;
  width: 100%;
  height: 6px;
  accent-color: #b4dfdd;
}

.face-error-details {
  margin-top: 14px;
  text-align: left;
  font-size: 12px;
}

.face-error-details summary {
  cursor: pointer;
}

.face-error-details pre {
  max-height: 180px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
}

.face-playback {
  position: absolute;
  bottom: 14px;
  left: 24px;
  display: flex;
  gap: 8px;
}

.face-playback button,
.face-status button {
  padding: 8px 13px;
  border: 1px solid #ffffff42;
  border-radius: 6px;
  background: #373737df;
  color: #fff;
  font: inherit;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
}

.face-playback button:hover,
.face-status button:hover {
  background: #242424;
}

.face-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 8px 24px 16px;
  color: #e1e1e1;
  font-size: 11px;
  line-height: 1.5;
}

.face-credits {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.face-credits a {
  color: inherit;
  text-underline-offset: 3px;
}

.face-back:hover,
.face-credits a:hover {
  color: #fff;
  text-decoration: underline;
}

.face-morph-case :is(a, button):focus-visible {
  outline: 2px solid #c4efed;
  outline-offset: 4px;
}

@media (max-width: 600px) {
  .face-heading {
    top: 12px;
    left: 16px;
    gap: 10px;
  }

  .face-heading h1 {
    font-size: 17px;
  }

  .face-parameters {
    top: 12px;
    right: 16px;
    width: min(220px, calc(100% - 160px));
  }

  .face-playback {
    left: 16px;
  }

  .face-footer {
    padding: 8px 16px 12px;
    font-size: 10px;
  }

  .face-credits {
    gap: 14px;
  }
}
</style>
