import * as THREE from 'three'

// Keep materials owned by one demo instance so route changes can release them.
export function getMaterials(app) {
  if (!app.communityMaterials) {
    app.communityMaterials = {
      floorBaseMaterial: new THREE.MeshBasicMaterial({
        color: 0x00beff,
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
      }),
      floorBaseMaterial2: new THREE.MeshBasicMaterial({
        color: 0x00beff,
        transparent: true,
        opacity: 0.1,
        wireframe: true,
        depthWrite: false,
      }),
      darkMaterial: new THREE.MeshBasicMaterial({ color: '#000000' }),
    }
  }
  return app.communityMaterials
}

export function disposeMaterials(app) {
  Object.values(app.communityMaterials || {}).forEach((material) => material.dispose())
  app.communityMaterials = null
}
