import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { getSharedDRACOLoader } from '@/utils/modelKit/loaders/sharedDRACOLoader';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Easing, Group, Tween } from 'three/examples/jsm/libs/tween.module.js';
import { disposeMaterials, getMaterials } from './material.js';

export const communityAsset = (path) => `${import.meta.env.BASE_URL}demos/community/${path}`;

function createEventBus() {
  const listeners = new Map();
  return {
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(listener);
      return () => listeners.get(name)?.delete(listener);
    },
    emit(name, payload) {
      for (const listener of [...(listeners.get(name) || [])]) listener(payload);
    },
    clear() {
      listeners.clear();
    },
  };
}

export default class ZThree {
  constructor(element) {
    if (!element?.appendChild) throw new Error('园区场景容器不存在');
    this.el = element;
    this.events = createEventBus();
    this.disposed = false;
    this.tweenGroup = new Group();
    this.transitions = new Set();
    this.rayBindings = new Map();
    this.pendingLoads = new Set();
    this.cleanups = new Set();
    this.mixers = [];
    this.selectedObjects = [];
    this.rayModel = [];
    this.modelMaterials = Object.create(null);
    this.originalMaterials = new Set();
    this.disposedResources = new WeakSet();
    this.cameraPosition = [68, 27, 47];
    this.controlsTarget = [-9.94, 1.36, 3.18];
  }

  initThree() {
    this.scene = new THREE.Scene();
    this.textureLoader = new THREE.TextureLoader();
    this.camera = new THREE.PerspectiveCamera(45, 1, 1, 1000);
    this.camera.position.set(...this.cameraPosition);
    this.camera.lookAt(...this.controlsTarget);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    Object.assign(this.renderer.domElement.style, { display: 'block', width: '100%', height: '100%' });
    this.el.appendChild(this.renderer.domElement);
    this.resize = this.resize.bind(this);
    this.resize();
    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(this.el);
    window.addEventListener('resize', this.resize);
    return this;
  }

  resize() {
    if (this.disposed || !this.renderer) return;
    this.width = Math.max(1, this.el.clientWidth);
    this.height = Math.max(1, this.el.clientHeight);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.cssRenderer?.setSize(this.width, this.height);
    for (const composer of [this.bloomComposer, this.finalComposer]) {
      composer?.setPixelRatio(pixelRatio);
      composer?.setSize(this.width, this.height);
    }
  }

  initOrbitControls() {
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, {
      enableDamping: true, enableZoom: true, autoRotate: false, autoRotateSpeed: 0.5,
      enablePan: true, minDistance: 1, maxDistance: 100, minPolarAngle: 0,
      maxPolarAngle: Math.PI / 2,
    });
    this.controls.target.set(...this.controlsTarget);
    this.controls.update();
    return this.controls;
  }

  initLight() {
    this.scene.add(new THREE.AmbientLight('#6d78b0', 0.4));
    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.5);
    directionalLight.position.set(100, 100, -100);
    directionalLight.castShadow = true;
    directionalLight.shadow.mapSize.set(512, 512);
    Object.assign(directionalLight.shadow.camera, {
      near: 0.5, far: 500, top: 100, bottom: -100, left: -100, right: 100,
    });
    directionalLight.shadow.bias = 0.05;
    directionalLight.shadow.normalBias = 0.05;
    this.scene.add(directionalLight);
  }

  loaderModel(option) {
    if (this.disposed) return Promise.reject(new DOMException('场景已关闭', 'AbortError'));
    if (!['glb', 'gltf'].includes(option.type)) return Promise.reject(new Error(`不支持的模型类型：${option.type}`));
    if (!this.gltfLoader) {
      this.gltfLoader = new GLTFLoader().setDRACOLoader(getSharedDRACOLoader().preload());
    }
    return new Promise((resolve, reject) => {
      const cancel = () => reject(new DOMException('场景已关闭', 'AbortError'));
      this.pendingLoads.add(cancel);
      this.gltfLoader.load(option.url, (gltf) => {
        this.pendingLoads.delete(cancel);
        if (this.disposed) {
          for (const scene of gltf.scenes || [gltf.scene]) this.disposeObject(scene);
          return;
        }
        try {
          option.onLoad?.(gltf);
          resolve(gltf);
        } catch (error) {
          for (const scene of gltf.scenes || [gltf.scene]) this.disposeObject(scene);
          reject(error);
        }
      }, (event) => {
        if (!this.disposed) (option.onProgress || option.onProgre)?.(event);
      }, (error) => {
        this.pendingLoads.delete(cancel);
        if (!this.disposed) option.onError?.(error);
        reject(error instanceof Error ? error : new Error('园区模型加载失败，请检查资源后重试'));
      });
    });
  }

  async iterateLoad(files, onProgress, onAllLoad) {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      await this.loaderModel({
        ...file,
        onProgress: (event) => {
          file.onProgress?.(event, index);
          onProgress?.(event, index);
        },
      });
    }
    if (!this.disposed) onAllLoad?.();
  }

  initRaycaster(callback, models = this.scene.children, eventName = 'click') {
    this.destroyRaycaster(eventName);
    this.raycaster ||= new THREE.Raycaster();
    const listener = (event) => {
      if (this.disposed || !this.controls?.enabled) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const pointer = new THREE.Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.scene.updateMatrixWorld(true);
      callback(this.fireRaycaster(pointer, models), this, event, pointer);
    };
    this.renderer.domElement.addEventListener(eventName, listener);
    this.rayBindings.set(eventName, listener);
    return () => this.destroyRaycaster(eventName);
  }

  destroyRaycaster(eventName) {
    for (const [name, listener] of this.rayBindings) {
      if (!eventName || eventName === name) {
        this.renderer?.domElement.removeEventListener(name, listener);
        this.rayBindings.delete(name);
      }
    }
    if (!this.rayBindings.size) this.raycaster = null;
  }

  fireRaycaster(pointer, models) {
    this.raycaster ||= new THREE.Raycaster();
    this.raycaster.setFromCamera(pointer, this.camera);
    return this.raycaster.intersectObjects(models, true)[0] || false;
  }

  getModelWorldPosition(model) {
    this.scene.updateMatrixWorld(true);
    return model.getWorldPosition(new THREE.Vector3());
  }

  createTransition(state, destination, option, update) {
    if (this.disposed) return null;
    const tween = new Tween(state, this.tweenGroup)
      .to(destination, option.duration ?? 1000)
      .easing(option.easing || Easing.Linear.None);
    const finish = (callback) => {
      this.transitions.delete(tween);
      if (this.controls) this.controls.enabled = !this.disposed && !this.transitions.size;
      if (!this.disposed) callback?.();
    };
    tween.onStart(() => { if (!this.disposed) option.start?.(); });
    tween.onUpdate((value) => {
      if (this.disposed) return;
      update(value);
      option.update?.();
    });
    tween.onComplete(() => finish(option.done));
    tween.onStop(() => finish(option.stop));
    this.transitions.add(tween);
    if (this.controls) this.controls.enabled = false;
    return tween.start();
  }

  flyTo(option = {}) {
    this.cameraTween?.stop();
    const position = option.position || this.camera.position.toArray();
    const target = option.controls || this.controls.target.toArray();
    const camera = this.camera.position;
    const controls = this.controls.target;
    this.cameraTween = this.createTransition(
      { x: camera.x, y: camera.y, z: camera.z, tx: controls.x, ty: controls.y, tz: controls.z },
      { x: position[0], y: position[1], z: position[2], tx: target[0], ty: target[1], tz: target[2] },
      option,
      (state) => {
        this.camera.position.set(state.x, state.y, state.z);
        this.controls.target.set(state.tx, state.ty, state.tz);
      },
    );
    return this.cameraTween;
  }

  modelMove(option, object) {
    const from = option.fromPosition || object.position.toArray();
    const to = option.toPosition || from;
    return this.createTransition(
      { x: from[0], y: from[1], z: from[2] },
      { x: to[0], y: to[1], z: to[2] },
      option,
      (state) => object.position.set(state.x, state.y, state.z),
    );
  }

  stopTransitions() {
    for (const tween of [...this.transitions]) tween.stop();
    this.transitions.clear();
    this.tweenGroup.removeAll();
    this.cameraTween = null;
    if (this.controls) this.controls.enabled = !this.disposed;
  }

  render(callback = (delta) => this.renderFrame(delta)) {
    cancelAnimationFrame(this.frameId);
    let previousTime;
    const tick = (time) => {
      if (this.disposed) return;
      const delta = previousTime === undefined ? 0 : Math.min((time - previousTime) / 1000, 0.1);
      previousTime = time;
      this.tweenGroup.update(time);
      this.controls?.update(delta);
      for (const mixer of this.mixers) mixer.update(delta);
      callback(delta, time);
      if (!this.disposed) this.frameId = requestAnimationFrame(tick);
    };
    this.frameId = requestAnimationFrame(tick);
  }

  renderFrame(delta) {
    if (this.disposed) return;
    if (this.bloomComposer && this.finalComposer) {
      const originals = new Map();
      const { darkMaterial } = getMaterials(this);
      this.scene.traverse((object) => {
        if (object.isMesh && !this.bloomLayer.test(object.layers)) {
          originals.set(object, object.material);
          object.material = darkMaterial;
        }
      });
      try {
        this.bloomComposer.render(delta);
      } finally {
        for (const [object, material] of originals) object.material = material;
      }
      this.finalComposer.render(delta);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.cssRenderer?.render(this.scene, this.camera);
  }

  addCleanup(callback) {
    this.cleanups.add(callback);
    return () => this.cleanups.delete(callback);
  }

  disposeTexture(texture) {
    if (!texture?.isTexture || this.disposedResources.has(texture)) return;
    this.disposedResources.add(texture);
    texture.dispose();
    const images = Array.isArray(texture.source?.data) ? texture.source.data : [texture.source?.data];
    for (const image of images) {
      if (image?.close && !this.disposedResources.has(image)) {
        this.disposedResources.add(image);
        image.close();
      }
    }
  }

  disposeMaterial(material) {
    if (Array.isArray(material)) {
      material.forEach((entry) => this.disposeMaterial(entry));
      return;
    }
    if (!material || this.disposedResources.has(material)) return;
    this.disposedResources.add(material);
    Object.values(material).forEach((value) => this.disposeTexture(value));
    Object.values(material.uniforms || {}).forEach(({ value }) => {
      if (Array.isArray(value)) value.forEach((entry) => this.disposeTexture(entry));
      else this.disposeTexture(value);
    });
    material.dispose();
  }

  disposeObject(root) {
    root?.traverse((object) => {
      if (object.geometry && !this.disposedResources.has(object.geometry)) {
        this.disposedResources.add(object.geometry);
        object.geometry.dispose();
      }
      this.disposeMaterial(object.material);
      if (object.skeleton && !this.disposedResources.has(object.skeleton)) {
        this.disposedResources.add(object.skeleton);
        object.skeleton.dispose();
      }
      object.shadow?.dispose();
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.resize);
    this.stopTransitions();
    this.destroyRaycaster();
    for (const cancel of this.pendingLoads) cancel();
    this.pendingLoads.clear();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.clear();
    this.controls?.dispose();
    this.instance?.dispose();
    for (const mixer of this.mixers) {
      mixer.stopAllAction();
      mixer.uncacheRoot(mixer.getRoot());
    }
    this.mixers.length = 0;
    this.disposeObject(this.scene);
    this.originalMaterials.forEach((material) => this.disposeMaterial(material));
    this.originalMaterials.clear();
    this.disposeTexture(this.scene?.background);
    this.disposeTexture(this.scene?.environment);
    disposeMaterials(this);
    const passes = new Set();
    for (const composer of [this.bloomComposer, this.finalComposer]) {
      for (const pass of composer?.passes || []) passes.add(pass);
      composer?.dispose();
    }
    passes.forEach((pass) => pass.dispose?.());
    this.renderer?.renderLists.dispose();
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer?.domElement.remove();
    this.scene?.clear();
    this.modelMaterials = Object.create(null);
    this.rayModel = [];
    this.selectedObjects = [];
    if (this.outlinePass) this.outlinePass.selectedObjects = [];
    this.model = null;
    this.events.clear();
  }
}
