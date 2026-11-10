import { createMonitoring, resetMonitoring } from './monitoring.js'

export function loaderParkElectricity(app) {
  if (!app.model) return
  app.flyTo({
    position: [17.05, 5.51, 19.18],
    controls: [5.68, 1.39, 4.69],
    done: () => createParkElectricity(app),
  })
}

export function createParkElectricity(app) {
  createMonitoring(app, { type: '电', name: '电表', threshold: 460, unit: '度' })
}

export function destroyParkElectricity(app) {
  resetMonitoring(app)
}
