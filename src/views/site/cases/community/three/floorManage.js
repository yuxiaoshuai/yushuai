import { CSS3DSprite } from 'three/examples/jsm/renderers/CSS3DRenderer.js'
import { getMaterials } from './material.js'
import { destroyControlsGroupText, setModelDefaultMaterial } from './loaderModel.js'
import { roomTexts, getRoomDetails } from '../data/mock.js'

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char])
}

function localPointer(app, event) {
  const rect = app.el.getBoundingClientRect()
  return { x: event.clientX - rect.left, y: event.clientY - rect.top }
}

export function loaderFloorManage(app) {
  if (!app.model) return
  app.flyTo({
    position: [18.31, 41.48, 32.01],
    controls: [17.38, -3.54, 1.71],
    done: () => createFloorText(app),
  })
}

export function createFloorText(app) {
  if (!app.model) return
  destroyControlsGroupText(app, 'floorText-3d')
  const buildings = new Set()
  app.model.traverse((roof) => {
    if (!roof.name.includes('楼顶') || buildings.has(roof.parent)) return
    const building = roof.parent
    buildings.add(building)
    const label = app.instance.add({
      element: `<button type="button" class="community-floor-label floorText-3d"><span class="text">${escapeHtml(building.name)}</span></button>`,
      position: app.getModelWorldPosition(roof).toArray(),
      cssObject: CSS3DSprite,
      name: `community-building-${building.uuid}`,
      scale: [0.025, 0.025, 0.025],
      parent: app.controlGroup,
    })
    label.element.onclick = (event) => {
      event.stopPropagation()
      setModelDefaultMaterial(app)
      app.model.children.forEach((sibling) => {
        if (sibling === building) return
        sibling.traverse((object) => {
          if (object.isMesh) object.material = getMaterials(app).floorBaseMaterial
        })
      })
      app.events.emit('changeFloorUI', { isShowFloorBack: true, model: building })
      const center = app.getModelWorldPosition(building).toArray()
      app.flyTo({
        position: [center[0] + 10, center[1] + 20, center[2] + 10],
        controls: center,
      })
      destroyControlsGroupText(app, 'floorText-3d')
    }
  })
}

export function createRoomText(app, model) {
  destroyControlsGroupText(app, 'room-3d')
  model.traverse((object) => {
    if (!object.isMesh) return
    const room = roomTexts.find((item) => object.name.includes(item.name))
    if (!room) return
    const label = app.instance.add({
      element: `<button type="button" class="community-room-label room-3d"><span class="text">${escapeHtml(object.name)}</span><span class="${room.class}"></span></button>`,
      position: app.getModelWorldPosition(object).toArray(),
      cssObject: CSS3DSprite,
      name: `community-room-${object.uuid}`,
      scale: [0.007, 0.007, 0.007],
      parent: app.controlGroup,
    })
    label.element.onclick = (event) => {
      event.stopPropagation()
      app.events.emit('changeRoomTooltip', {
        ...getRoomDetails(object, room.type),
        ...localPointer(app, event),
        show: true,
      })
    }
  })
}

export function setModelLayer(app, model, layerName, layerData, callback) {
  if (!model) return
  destroyControlsGroupText(app, 'room-3d')
  app.events.emit('changeTooltip', { show: false })
  const selectedFloor = Number.parseInt(layerName, 10)
  const floorCount = layerData.filter((name) => /^\d+F/.test(name)).length
  const movingObjects = [...model.children]
  let remaining = movingObjects.length
  if (!remaining) {
    callback?.()
    return
  }

  const complete = () => {
    remaining -= 1
    if (remaining !== 0) return
    if (callback) {
      callback()
      return
    }
    const selected = layerName === '全楼' ? model : model.children.find((object) => object.name === layerName)
    if (!selected) return
    const center = app.getModelWorldPosition(selected).toArray()
    app.flyTo({
      position: layerName === '全楼'
        ? [center[0] + 20, center[1] + 10, center[2] + 20]
        : [center[0] + 5, center[1] + 10, center[2] + 5],
      controls: center,
      done: () => {
        if (layerName !== '全楼') createRoomText(app, selected)
      },
    })
  }

  movingObjects.forEach((object) => {
    const original = object.position_tmp || object.position
    const floor = object.name.includes('楼顶') ? floorCount + 1 : Number.parseInt(object.name.match(/^\d+F/)?.[0], 10)
    const separation = layerName !== '全楼' && floor > selectedFloor ? (floor - selectedFloor) * 20 : 0
    app.modelMove({
      fromPosition: object.position.toArray(),
      toPosition: [original.x, original.y + separation, original.z],
      duration: 300,
      done: complete,
    }, object)
  })
}
