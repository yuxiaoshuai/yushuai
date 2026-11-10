import * as THREE from 'three';
import { communityAsset } from './ZThree.js';

export async function loaderModel(app, onProgress) {
  const gltf = await app.loaderModel({
    type: 'glb',
    url: communityAsset('model/model.glb'),
    onProgress,
  });
  if (app.disposed) {
    app.disposeObject(gltf.scene);
    throw new DOMException('场景已关闭', 'AbortError');
  }
  app.controlGroup = new THREE.Group();
  app.controlGroup.name = 'community-controls';
  app.scene.add(app.controlGroup);
  app.model = gltf.scene;
  app.scene.add(app.model);
  app.model.traverse((object) => {
    if (object.material) {
      const original = { material: object.material };
      app.modelMaterials[object.uuid] = original;
      app.modelMaterials[object.name] = original;
      app.originalMaterials.add(object.material);
    }
    object.position_tmp = { x: object.position.x, y: object.position.y, z: object.position.z };
    object.userData.communityInitialState = {
      position: object.position.clone(),
      scale: object.scale.clone(),
      quaternion: object.quaternion.clone(),
      visible: object.visible,
    };
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = false;
    }
  });
  app.model.updateMatrixWorld(true);
  return app.model;
}

export function destroyControlsGroupText(app, className) {
  app.instance?.removeAll(app.controlGroup, className);
}

export function setModelDefaultMaterial(app) {
  app.model?.traverse((object) => {
    const original = app.modelMaterials[object.uuid];
    if (original) object.material = original.material;
  });
}

export function resetModelState(app) {
  setModelDefaultMaterial(app);
  app.model?.traverse((object) => {
    const state = object.userData.communityInitialState;
    if (!state) return;
    object.position.copy(state.position);
    object.scale.copy(state.scale);
    object.quaternion.copy(state.quaternion);
    object.visible = state.visible;
  });
  app.model?.updateMatrixWorld(true);
}

export function destroyControlsGroup(app) {
  if (!app.controlGroup) return;
  app.instance?.removeAll(app.controlGroup);
  for (const child of [...app.controlGroup.children]) {
    app.disposeObject(child);
    app.controlGroup.remove(child);
  }
}
