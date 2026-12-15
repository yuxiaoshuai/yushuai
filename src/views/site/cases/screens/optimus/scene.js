import {
  ACESFilmicToneMapping,
  CanvasTexture,
  Clock,
  Color,
  DirectionalLight,
  DoubleSide,
  HemisphereLight,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Quaternion,
  Scene,
  SkeletonHelper,
  Vector3,
  WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { createMotion } from './motion.js'

// A few large softboxes give the black visor and brushed metal legible reflections.
function studio(renderer) {
  const lights = new Scene()
  lights.background = new Color(0x414753)
  const sheet = new PlaneGeometry()
  function softbox(x, y, z, w, h, power, color = 0xffffff) {
    const m = new MeshBasicMaterial({ color, side: DoubleSide })
    m.color.multiplyScalar(power)
    const o = new Mesh(sheet, m)
    o.position.set(x, y, z)
    o.scale.set(w, h, 1)
    o.lookAt(0, 0, 0)
    lights.add(o)
  }
  softbox(-3, 1.6, 4, 2, 7, 5.5, 0xfff8ee)
  softbox(3.8, 1.2, 2, 1.2, 6, 4.4, 0xd5e8ff)
  softbox(0, 4.8, -1, 5, 4, 3.8)
  softbox(-3, 1, -3, 2, 6, 6, 0xc8dfff)
  softbox(0.3, 0.9, -4, 1.1, 5, 2.7)
  softbox(1, -3, 1, 4, 3, 0.5)
  const generator = new PMREMGenerator(renderer)
  try {
    return generator.fromScene(lights, 0.025, 0.1, 50)
  } finally {
    generator.dispose()
    sheet.dispose()
    lights.children.forEach((o) => o.material.dispose())
  }
}

function makeFloor() {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1024
  const ctx = canvas.getContext('2d')
  ctx.translate(512, 512)
  const radial = (x, y, w, h, intensity) => {
    ctx.save()
    ctx.translate(x, y)
    ctx.scale(w, h)
    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
    gradient.addColorStop(0, 'rgba(4,9,17,' + intensity + ')')
    gradient.addColorStop(0.56, 'rgba(5,9,18,' + intensity * 0.38 + ')')
    gradient.addColorStop(1, 'rgba(5,9,18,0)')
    ctx.fillStyle = gradient
    ctx.fillRect(-1, -1, 2, 2)
    ctx.restore()
  }
  radial(12, 0, 471, 443, 0.34)
  ctx.strokeStyle = 'rgba(202,227,248,0.34)'
  ctx.lineWidth = 1.4
  ctx.beginPath()
  ctx.arc(0, 0, 338, 0, 2 * Math.PI)
  ctx.stroke()
  for (let i = 0; i < 72; i++) {
    ctx.rotate(Math.PI / 36)
    ctx.fillStyle = i % 9 === 0 ? 'rgba(230,244,255,.6)' : 'rgba(214,238,255,.26)'
    ctx.fillRect(-1, -351, 2, i % 9 === 0 ? -15 : -5)
  }
  const map = new CanvasTexture(canvas)
  const floor = new Mesh(
    new PlaneGeometry(2, 2),
    new MeshBasicMaterial({ transparent: true, map, depthWrite: false, toneMapped: false }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -0.003
  return floor
}

// Soft contact patches track the actual supporting body parts. A fixed
// footprint would make a lifted or travelling foot appear stuck to the ground.
function contactShadows(scene, rig) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const ctx = canvas.getContext('2d')
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgba(4,9,17,1)')
  g.addColorStop(0.55, 'rgba(5,9,18,.38)')
  g.addColorStop(1, 'rgba(5,9,18,0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 128, 128)
  const map = new CanvasTexture(canvas),
    geometry = new PlaneGeometry(1, 1)
  const objects = []
  const patch = (from, to, clearance, width, length, intensity, fade) => {
    const material = new MeshBasicMaterial({
      map,
      transparent: true,
      depthWrite: false,
      toneMapped: false,
    })
    const mesh = new Mesh(geometry, material)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.x = -Math.PI / 2
    scene.add(mesh)
    objects.push({
      mesh,
      a: rig.bones.get(from).bone.matrixWorld.elements,
      b: rig.bones.get(to).bone.matrixWorld.elements,
      clearance,
      width,
      length,
      intensity,
      fade,
    })
  }
  for (const side of ['L', 'R']) {
    patch('foot' + side, 'toe' + side, 0.079, 0.22, 0.44, 0.83, 8.8)
    patch('hand' + side, 'middle03' + side, 0.047, 0.16, 0.26, 0.6, 10)
  }
  patch('pelvis', 'pelvis', 0.9, 1.16, 0.77, 0.4, 1.45)
  return {
    update() {
      rig.bones.get('root').bone.updateWorldMatrix(true, true)
      for (const { mesh, a, b, clearance, width, length, intensity, fade } of objects) {
        const height = Math.max(0, (a[13] + b[13]) / 2 - clearance)
        mesh.material.opacity = intensity * Math.exp(-fade * height)
        mesh.visible = mesh.material.opacity > 0.012
        if (!mesh.visible) continue
        mesh.position.set((a[12] + b[12]) / 2, -0.002, (a[14] + b[14]) / 2)
        mesh.rotation.y = Math.atan2(b[12] - a[12], b[14] - a[14])
        mesh.scale.set(width + height * 0.6, length + height * 0.55, 1)
      }
    },
    dispose() {
      for (const { mesh } of objects) mesh.material.dispose()
      map.dispose()
      geometry.dispose()
    },
  }
}

function cleanModel(model) {
  const resources = new Set()
  model?.traverse((o) => {
    if (o.geometry) resources.add(o.geometry)
    if (o.skeleton) resources.add(o.skeleton)
    for (const m of [o.material].flat()) if (m) resources.add(m)
  })
  resources.forEach((r) => r.dispose())
}

// Frame joint envelopes in the user's camera basis, never writing to OrbitControls.
// The underlying zoom and pan are preserved, including deliberate close-ups.
function createFraming(camera) {
  const shot = camera.clone()
  const inverse = new Quaternion()
  const travel = new Vector3()
  const center = new Vector3()
  const point = new Vector3()
  const pan = new Vector3()
  const goal = new Vector3()
  let scale = 1

  return function frame(rig, home, distance, width, dt, orbitTarget) {
    if (!distance || (!rig.generated && scale === 1 && pan.lengthSq() === 0))
      return { camera, moving: false }
    const follow = 1 - Math.exp(-16 * dt)
    let required = 1
    travel.set(0, 0, 0)
    goal.set(0, 0, 0)
    if (rig.generated) {
      rig.bones.get('root').bone.updateWorldMatrix(true, true)
      travel.setFromMatrixPosition(rig.bones.get('pelvis').bone.matrixWorld).setY(0)
      center.copy(home).add(travel)
      inverse.copy(camera.quaternion).invert()
      const slope = Math.tan((camera.fov * Math.PI) / 360)
      const kx = slope * camera.aspect * width
      const ky = slope * 0.91
      // Each frustum plane imposes a minimum camera distance. Include the
      // floor beneath the pelvis to keep a stable reference while airborne.
      let left = 0,
        right = 0,
        top = 0,
        bottom = home.y / ky
      for (const [name, { bone }] of rig.bones) {
        if (name === 'root') continue
        const r = name === 'head' ? 0.21 : /0[123][LR]$/.test(name) ? 0.05 : 0.12
        const { x, y, z } = point
          .setFromMatrixPosition(bone.matrixWorld)
          .sub(center)
          .applyQuaternion(inverse)
        left = Math.max(left, z + r + (r - x) / kx)
        right = Math.max(right, z + r + (r + x) / kx)
        top = Math.max(top, z + r + (r + y) / ky)
        bottom = Math.max(bottom, z + r + (r - y) / ky)
      }
      // Only recenter when the standing frame is too small for the new pose.
      const fit = Math.max(distance, (left + right) / 2, (top + bottom) / 2)
      goal.x = kx * (Math.max(0, right - fit) - Math.max(0, left - fit))
      goal.y = ky * (Math.max(0, top - fit) - Math.max(0, bottom - fit))
      pan.lerp(goal, follow)
      const dx = pan.x / kx,
        dy = pan.y / ky
      required = Math.max(
        1,
        (left + dx) / distance,
        (right - dx) / distance,
        (top - dy) / distance,
        (bottom + dy) / distance,
      )
    } else pan.lerp(goal, follow)

    // Widen immediately to avoid clipping, then ease back. Stop requesting
    // frames once the shot has settled, even if the pose is held indefinitely.
    scale = required + Math.max(0, scale - required) * Math.exp(-6 * dt)
    if (scale - required < 0.0002) scale = required
    if (pan.distanceToSquared(goal) < 1e-8) pan.copy(goal)
    shot.copy(camera, false)
    shot.position.add(travel).add(
      point
        .copy(pan)
        .setZ((scale - 1) * camera.position.distanceTo(orbitTarget))
        .applyQuaternion(camera.quaternion),
    )
    return { camera: shot, moving: scale !== required || !pan.equals(goal) }
  }
}

export function createStage(host, { tick, onError }) {
  let renderer,
    env,
    orbit,
    observer,
    floor,
    shadows,
    helper,
    model,
    rig,
    disposed = false,
    dirty = true
  const signal = new AbortController()
  const camera = new PerspectiveCamera(32, 1, 0.02, 60)
  const frame = createFraming(camera)
  const home = new Vector3()
  let frameWidth = 1
  const clock = new Clock()
  const scene = new Scene()
  const invalidate = () => {
    dirty = true
  }
  const lost = (e) => {
    e.preventDefault()
    if (!disposed) onError(new Error('WebGL 上下文已丢失'))
  }
  let lastDistance = 0
  function fit(front = false, keepAngle = false) {
    const mobile = host.clientWidth < 740
    const height = mobile ? (host.offsetTop > 0 ? 2.21 : 2.71) : 2.2
    const w = mobile ? 1.14 : 1.61
    const distance = Math.max(height, w / camera.aspect) / (2 * Math.tan((camera.fov * Math.PI) / 360))
    const delta = new Vector3(0.34, 0.136, 1)
    if (front) delta.set(0, 0.055, 1)
    if (keepAngle) delta.copy(camera.position).sub(orbit.target)
    const zoom = keepAngle && lastDistance ? delta.length() / lastDistance : 1
    lastDistance = distance
    // The panels sit outside the stage on phones, but overlap its edges on desktop.
    frameWidth = host.offsetTop ? 0.9 : host.clientWidth >= 1080 ? 0.42 : 0.58
    home.set(-0.025, mobile && !host.offsetTop ? 0.806 : 0.86, 0)
    orbit.target.copy(home)
    camera.position.copy(delta.normalize().multiplyScalar(distance * zoom)).add(orbit.target)
    orbit.maxDistance = Math.max(8, distance * 2)
    orbit.update()
    invalidate()
  }
  function dispose() {
    if (disposed) return
    disposed = true
    signal.abort()
    observer?.disconnect()
    renderer?.setAnimationLoop(null)
    orbit?.dispose()
    shadows?.dispose()
    helper?.dispose()
    cleanModel(model)
    floor?.material.map.dispose()
    floor?.material.dispose()
    floor?.geometry.dispose()
    env?.dispose()
    if (renderer) {
      renderer.domElement.removeEventListener('webglcontextlost', lost)
      renderer.dispose()
      renderer.domElement.remove()
    }
  }
  function resize() {
    if (!host.clientWidth || !host.clientHeight) return
    renderer.setSize(host.clientWidth, host.clientHeight, false)
    camera.aspect = host.clientWidth / host.clientHeight
    camera.updateProjectionMatrix()
    fit(false, !!lastDistance)
  }
  async function load(url, onProgress) {
    const response = await fetch(url, { signal: signal.signal })
    if (!response.ok) throw new Error('模型下载失败 · HTTP ' + response.status)
    let bytes
    if (response.body) {
      const reader = response.body.getReader()
      const size = Number(response.headers.get('Content-Length')) || 3139536
      let count = 0
      const parts = []
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        parts.push(value)
        count += value.byteLength
        onProgress(Math.min(94, Math.round((count * 94) / size)))
      }
      bytes = await new Blob(parts).arrayBuffer()
    } else bytes = await response.arrayBuffer()
    if (disposed) return
    const gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(bytes, '')
    if (disposed) {
      cleanModel(gltf.scene)
      return
    }
    model = gltf.scene
    model.traverse((o) => {
      if (o.isSkinnedMesh) o.frustumCulled = false
      if (o.material?.name.includes('Satin champagne')) {
        o.material.roughness = 0.35
        o.material.envMapIntensity = 1.16
      }
    })
    scene.add(model)
    rig = createMotion(model, gltf.animations[0])
    helper = new SkeletonHelper(model)
    helper.visible = false
    helper.material.depthTest = false
    helper.material.depthWrite = false
    helper.material.transparent = true
    helper.renderOrder = 12
    const colors = helper.geometry.getAttribute('color')
    const ink = [new Color(0x50d4ff), new Color(0xb1fff2)]
    for (let i = 0; i < colors.count; i++) colors.setXYZ(i, ...ink[i % 2].toArray())
    scene.add(helper)
    rig.neutral()
    shadows = contactShadows(scene, rig)
    shadows.update()
    renderer.render(scene, camera)
    onProgress(100)
    clock.start()
    renderer.setAnimationLoop(() => {
      if (disposed) return
      try {
        const dt = Math.min(clock.getDelta(), 0.25)
        if (tick(dt)) dirty = true
        orbit.update()
        if (dirty) {
          shadows.update()
          const shot = frame(rig, home, lastDistance, frameWidth, dt, orbit.target)
          renderer.render(scene, shot.camera)
          dirty = shot.moving
        }
      } catch (e) {
        onError(e)
      }
    })
    return rig
  }
  try {
    renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1))
    renderer.toneMapping = ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.04
    const canvas = renderer.domElement
    canvas.addEventListener('webglcontextlost', lost)
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', '人形机器人三维模型，可拖动旋转、双指或滚轮缩放')
    host.appendChild(canvas)
    env = studio(renderer)
    scene.environment = env.texture
    scene.environmentIntensity = 1.08
    const rim = new DirectionalLight(0xc6ddff, 2.2)
    rim.position.set(2, 3, -3)
    const key = new DirectionalLight(0xfff4dd, 1.6)
    key.position.set(-2.5, 2.9, 3.1)
    floor = makeFloor()
    scene.add(key, rim, new HemisphereLight(0xf3f7ff, 0x9098b4, 0.82), floor)
    orbit = new OrbitControls(camera, canvas)
    orbit.minDistance = 0.41
    orbit.maxPolarAngle = Math.PI * 0.53
    orbit.enableDamping = true
    orbit.dampingFactor = 0.095
    orbit.addEventListener('change', invalidate)
    observer = new ResizeObserver(resize)
    observer.observe(host)
    resize()
    return {
      load,
      dispose,
      fit,
      invalidate,
      showBones(show) {
        helper.visible = show
        invalidate()
      },
    }
  } catch (error) {
    dispose()
    throw error
  }
}
