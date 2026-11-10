let sequence = 0

// Opt in with ?modelPerf=1. Marks measure CPU render submission, not GPU
// presentation; loadAsync includes both transfer and parsing/decoding.
export function createModelDiagnostics(label) {
  const enabled = import.meta.env?.DEV || (typeof location !== 'undefined'
    && new URLSearchParams(location.search).get('modelPerf') === '1')
  const prefix = `model:${label}:${++sequence}`
  const marked = new Set()
  function mark(phase) {
    if (!enabled || marked.has(phase)) return
    marked.add(phase)
    performance.mark(`${prefix}:${phase}`)
    if (phase !== 'start') {
      performance.measure(`${prefix}:start-to-${phase}`, `${prefix}:start`, `${prefix}:${phase}`)
    }
  }
  mark('start')
  return { mark }
}
