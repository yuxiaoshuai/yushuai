import { createMonitoring, resetMonitoring } from './monitoring.js'

export function loaderParkWater(app) {
  if (!app.model) return
  app.flyTo({
    position: [5.14, 6.98, 1.84],
    controls: [11.71, -0.78, 12.35],
    done: () => createParkWater(app),
  })
}

export function createParkWater(app) {
  createMonitoring(app, { type: '水', name: '水管', threshold: 10, unit: '方' })
}

export function destroyParkWater(app) {
  resetMonitoring(app)
}
