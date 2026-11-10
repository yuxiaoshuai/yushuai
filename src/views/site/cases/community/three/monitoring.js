import { getRoomDetails } from '../data/mock.js'
import { getMaterials } from './material.js'
import { setModelDefaultMaterial } from './loaderModel.js'

export function createMonitoring(app, { type, name, threshold, unit }) {
  if (!app.model) return
  resetMonitoring(app)
  app.monitorScales = new Map()
  const warnings = []
  app.model.traverse((object) => {
    if (!object.isMesh) return
    if (!object.name.includes(name)) {
      object.material = getMaterials(app).floorBaseMaterial2
      return
    }
    const details = getRoomDetails(object, type)
    if (details.度数 > threshold) {
      app.selectedObjects.push(object)
      warnings.push(details)
    }
    app.rayModel.push(object)
    if (type === '电') {
      app.monitorScales.set(object, object.scale.clone())
      object.scale.multiplyScalar(2.3)
    }
  })
  if (app.outlinePass) app.outlinePass.selectedObjects = app.selectedObjects
  // One warning keeps the monitoring controls and scene visible.
  if (warnings.length) {
    app.events.emit('notification', {
      title: `${type === '电' ? '用电' : '用水'}预警`,
      message: `${warnings.length} 个${type === '电' ? '电表' : '水表'}超过演示阈值 ${threshold} ${unit}，已在场景中标红。点击设备可查看详情。`,
      type: 'warning',
    })
  }
  app.initRaycaster((hit, instance, event) => {
    if (!hit?.object) {
      app.events.emit('changeTooltip', { show: false })
      return
    }
    const rect = app.el.getBoundingClientRect()
    app.events.emit('changeTooltip', {
      ...getRoomDetails(hit.object, type),
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
      show: true,
    })
  }, app.rayModel, 'click')
}

export function resetMonitoring(app) {
  app.destroyRaycaster('click')
  app.monitorScales?.forEach((scale, object) => object.scale.copy(scale))
  app.monitorScales?.clear()
  app.rayModel = []
  app.selectedObjects = []
  if (app.outlinePass) app.outlinePass.selectedObjects = app.selectedObjects
  if (app.model) setModelDefaultMaterial(app)
  app.events.emit('changeTooltip', { show: false })
}
