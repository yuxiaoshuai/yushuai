const KEY_INTENTS = Object.freeze({
  KeyW: 'up', ArrowUp: 'up', KeyD: 'right', ArrowRight: 'right',
  KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', Space: 'fire',
})
const DIRECTIONS = new Set(['none', 'up', 'right', 'down', 'left'])
const NO_INPUT = Object.freeze({ direction: 'none', fire: false })

/** Inputs are intent only. Most recently pressed direction wins; there is no diagonal. */
export function createTankInput({
  focusElement, controls = null, eventTarget = globalThis.window,
  visibilityTarget = globalThis.document, isEnabled = () => true, onPause = () => {}, onChange = () => {},
}) {
  if (!focusElement) throw new TypeError('A game focus element is required')
  let disposed = false
  let sequence = 0
  let submitted = NO_INPUT
  let lastNotified = NO_INPUT
  const keys = new Map()
  const pointers = new Map()
  const listeners = []
  const listen = (target, name, listener, options) => {
    target?.addEventListener(name, listener, options)
    listeners.push(() => target?.removeEventListener(name, listener, options))
  }
  const within = target => Boolean(target && (focusElement.contains(target) || controls?.contains(target)))
  const editable = target => Boolean(target?.closest?.('input, textarea, select, button, a, summary, [contenteditable], [role="textbox"]'))
  const gameKeyTarget = event => within(event.target || visibilityTarget?.activeElement) && !editable(event.target || visibilityTarget?.activeElement)

  function getIntent() {
    if (disposed || !isEnabled()) return { ...NO_INPUT }
    let direction = submitted.direction
    let fire = submitted.fire
    let latest = -1
    for (const item of [...keys.values(), ...pointers.values()]) {
      if (item.action === 'fire') fire = true
      else if (item.sequence > latest) { direction = item.action; latest = item.sequence }
    }
    return { direction, fire }
  }
  function changed() {
    const intent = getIntent()
    if (intent.direction === lastNotified.direction && intent.fire === lastNotified.fire) return
    lastNotified = intent
    onChange({ ...intent })
  }

  function clear() {
    keys.clear()
    submitted = NO_INPUT
    // Capture can outlive a pressed button. Release it before a route detaches DOM.
    const held = [...pointers.entries()]
    pointers.clear()
    for (const [pointerId, item] of held) {
      try { if (item.target.hasPointerCapture?.(pointerId)) item.target.releasePointerCapture(pointerId) } catch { /* Already detached. */ }
    }
    changed()
  }
  function pause(reason) { clear(); if (!disposed) onPause(reason) }
  function keydown(event) {
    const action = KEY_INTENTS[event.code]
    if (disposed || !isEnabled() || !action || event.altKey || event.ctrlKey || event.metaKey || event.isComposing || !gameKeyTarget(event)) return
    event.preventDefault()
    // Browser repeats must not steal priority from a newer held direction.
    if (!keys.has(event.code)) keys.set(event.code, { action, sequence: ++sequence })
    changed()
  }
  function keyup(event) {
    const held = keys.delete(event.code)
    if (held && gameKeyTarget(event)) event.preventDefault()
    changed()
  }
  function pointerdown(event) {
    const target = event.target?.closest?.('[data-direction], [data-fire]')
    if (disposed || !isEnabled() || !target || !controls?.contains(target) || target.disabled || (event.button !== undefined && event.button !== 0)) return
    const action = target.hasAttribute('data-fire') ? 'fire' : target.dataset.direction
    if (action !== 'fire' && (!DIRECTIONS.has(action) || action === 'none')) return
    event.preventDefault()
    focusElement.focus?.({ preventScroll: true })
    pointers.set(event.pointerId, { action, sequence: ++sequence, target })
    try { target.setPointerCapture?.(event.pointerId) } catch { /* Browser may cancel a pointer first. */ }
    changed()
  }
  function pointerend(event) {
    const held = pointers.get(event.pointerId)
    if (!held) return
    pointers.delete(event.pointerId)
    if (event.cancelable) event.preventDefault()
    try { if (held.target.hasPointerCapture?.(event.pointerId)) held.target.releasePointerCapture(event.pointerId) } catch { /* Already released. */ }
    changed()
  }
  listen(eventTarget, 'keydown', keydown)
  listen(eventTarget, 'keyup', keyup)
  listen(eventTarget, 'blur', () => pause('blur'))
  listen(visibilityTarget, 'visibilitychange', () => { if (visibilityTarget.hidden || visibilityTarget.visibilityState === 'hidden') pause('hidden') })
  listen(focusElement, 'focusout', event => { if (!within(event.relatedTarget)) pause('blur') })
  listen(focusElement, 'pointerdown', event => {
    if (!disposed && !editable(event.target) && !controls?.contains(event.target)) focusElement.focus?.({ preventScroll: true })
  })
  listen(controls, 'pointerdown', pointerdown, { passive: false })
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(controls, name, pointerend, { passive: false })

  return Object.freeze({
    getIntent,
    submitInput(intent) {
      if (!intent || !DIRECTIONS.has(intent.direction) || typeof intent.fire !== 'boolean') throw new TypeError('Invalid tank intent')
      if (disposed || !isEnabled()) return false
      submitted = { direction: intent.direction, fire: intent.fire }
      changed()
      return true
    },
    clear,
    dispose() {
      if (disposed) return
      disposed = true
      clear()
      listeners.forEach(remove => remove())
    },
  })
}
