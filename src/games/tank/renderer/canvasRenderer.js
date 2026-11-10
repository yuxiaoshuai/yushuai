import { TANK_RULES } from '../simulation/rules.js'

const UNIT = TANK_RULES.coordinates.unitsPerPixel
const GRID = TANK_RULES.world.tileUnits / UNIT
const ANGLES = { up: 0, right: Math.PI / 2, down: Math.PI, left: -Math.PI / 2 }
const COLORS = ['#65c7eb', '#e3ad60', '#dc8076', '#b1a0de']

/** Canvas consumes world state. It never writes positions, collisions, HP or results. */
export function createTankRenderer({
  canvas, worldWidth = TANK_RULES.world.widthUnits, worldHeight = TANK_RULES.world.heightUnits,
  eventTarget = globalThis.window, ResizeObserverClass = globalThis.ResizeObserver, onResize = () => {},
}) {
  const ctx = canvas?.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D is unavailable')
  let disposed = false
  let cssWidth = 1
  let cssHeight = 1
  let ratio = 1
  let scale = 1
  let offsetX = 0
  let offsetY = 0
  const width = worldWidth / UNIT
  const height = worldHeight / UNIT

  function resize() {
    if (disposed) return
    const rect = canvas.getBoundingClientRect()
    cssWidth = Math.max(1, rect.width || canvas.clientWidth || width)
    cssHeight = Math.max(1, rect.height || canvas.clientHeight || cssWidth * height / width)
    ratio = Math.min(2, Math.max(1, Number(eventTarget?.devicePixelRatio) || 1))
    const backingWidth = Math.round(cssWidth * ratio)
    const backingHeight = Math.round(cssHeight * ratio)
    if (canvas.width !== backingWidth) canvas.width = backingWidth
    if (canvas.height !== backingHeight) canvas.height = backingHeight
    scale = Math.min(cssWidth / width, cssHeight / height)
    offsetX = (cssWidth - width * scale) / 2
    offsetY = (cssHeight - height * scale) / 2
    onResize()
  }
  const observer = ResizeObserverClass ? new ResizeObserverClass(resize) : null
  observer?.observe(canvas)
  eventTarget?.addEventListener('resize', resize)
  resize()

  function wall(item) {
    const x = item.x / UNIT, y = item.y / UNIT, w = item.width / UNIT, h = item.height / UNIT
    ctx.fillStyle = item.type === 'steel' ? '#677584' : '#9b654f'
    ctx.fillRect(x, y, w, h)
    ctx.strokeStyle = item.type === 'steel' ? '#a2adb5' : '#c08b6d'
    ctx.lineWidth = 1
    ctx.strokeRect(x + 1.5, y + 1.5, w - 3, h - 3)
    if (item.type === 'steel') {
      ctx.fillStyle = '#344350'
      for (const dx of [5, w - 7]) for (const dy of [5, h - 7]) ctx.fillRect(x + dx, y + dy, 2, 2)
      ctx.strokeStyle = '#81909d'
      ctx.beginPath(); ctx.moveTo(x + 9, y + 9); ctx.lineTo(x + w - 9, y + h - 9); ctx.stroke()
    } else {
      ctx.strokeStyle = '#5b4037'
      ctx.beginPath()
      for (let row = 1; row < 4; row += 1) { ctx.moveTo(x, y + row * h / 4); ctx.lineTo(x + w, y + row * h / 4) }
      for (let row = 0; row < 4; row += 1) {
        for (const col of row % 2 ? [0.25, 0.75] : [0.5]) {
          ctx.moveTo(x + w * col, y + row * h / 4); ctx.lineTo(x + w * col, y + (row + 1) * h / 4)
        }
      }
      ctx.stroke()
    }
  }
  function tank(item) {
    if (!item.alive) return
    const cx = (item.x + item.width / 2) / UNIT, cy = (item.y + item.height / 2) / UNIT
    const color = COLORS[item.seat % COLORS.length]
    ctx.save(); ctx.translate(cx, cy); ctx.rotate(ANGLES[item.direction] || 0)
    ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(-13, -11, 28, 28)
    ctx.fillStyle = '#17222a'
    ctx.fillRect(-14, -14, 6, 28); ctx.fillRect(8, -14, 6, 28)
    ctx.fillStyle = '#63727a'
    for (let y = -12; y <= 10; y += 5) { ctx.fillRect(-13, y, 4, 2); ctx.fillRect(9, y, 4, 2) }
    ctx.fillStyle = color; ctx.fillRect(-8, -11, 16, 23)
    ctx.fillStyle = '#344853'; ctx.fillRect(-6, 6, 12, 4)
    ctx.fillStyle = color; ctx.strokeStyle = '#20323c'; ctx.lineWidth = 1.5
    ctx.beginPath(); ctx.arc(0, -1, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    ctx.fillStyle = '#d9e1df'; ctx.fillRect(-2, -19, 4, 15)
    ctx.fillStyle = '#20323c'; ctx.fillRect(-2, -20, 4, 3)
    ctx.restore()
    if (item.isSelf) {
      ctx.strokeStyle = '#e6edf3'; ctx.lineWidth = 1.5
      ctx.strokeRect(cx - 17, cy - 17, 34, 34)
    }
    // Small HP pips remain legible without adding floating player labels.
    for (let hp = 0; hp < TANK_RULES.tank.maxHp; hp += 1) {
      ctx.fillStyle = hp < item.hp ? color : '#33424b'
      ctx.fillRect(cx - (TANK_RULES.tank.maxHp * 6 - 2) / 2 + hp * 6, cy + 18, 4, 2)
    }
  }
  function effect(item, tick) {
    if (tick < item.bornTick || tick >= item.expiresTick) return
    const progress = (tick - item.bornTick) / Math.max(1, item.expiresTick - item.bornTick)
    const x = item.x / UNIT, y = item.y / UNIT
    const big = item.type === 'eliminated'
    const radius = (big ? 8 : 2) + progress * (big ? 28 : 12)
    ctx.save()
    ctx.globalAlpha = 1 - progress
    ctx.strokeStyle = item.type === 'shot' ? '#f9e2ae' : '#ecb76b'
    ctx.lineWidth = big ? 3 : 1.5
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke()
    if (item.type !== 'shot') {
      ctx.fillStyle = item.type === 'destroyed' ? '#b78265' : '#ffd48d'
      for (let part = 0; part < 8; part += 1) {
        const angle = part * Math.PI / 4 + (item.bornTick % 5) * 0.2
        ctx.fillRect(x + Math.cos(angle) * radius - 1.5, y + Math.sin(angle) * radius - 1.5, big ? 4 : 3, big ? 4 : 3)
      }
    }
    ctx.restore()
  }
  return Object.freeze({
    draw(world) {
      if (disposed) return
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.fillStyle = '#101920'; ctx.fillRect(0, 0, cssWidth, cssHeight)
      ctx.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * offsetX, ratio * offsetY)
      ctx.fillStyle = '#202e34'; ctx.fillRect(0, 0, width, height)
      ctx.strokeStyle = '#2b3a40'; ctx.lineWidth = 0.6
      ctx.beginPath()
      for (let x = GRID; x < width; x += GRID) { ctx.moveTo(x, 0); ctx.lineTo(x, height) }
      for (let y = GRID; y < height; y += GRID) { ctx.moveTo(0, y); ctx.lineTo(width, y) }
      ctx.stroke()
      for (const item of world.walls) wall(item)
      for (const item of world.tanks) tank(item)
      for (const item of world.bullets) {
        const x = item.x / UNIT, y = item.y / UNIT
        ctx.fillStyle = '#f9d787'; ctx.fillRect(x - 1, y - 1, item.width / UNIT + 2, item.height / UNIT + 2)
        ctx.fillStyle = '#fff3cf'; ctx.fillRect(x, y, item.width / UNIT, item.height / UNIT)
      }
      for (const item of world.effects) effect(item, world.tick)
      ctx.strokeStyle = '#84918c'; ctx.lineWidth = 2; ctx.strokeRect(1, 1, width - 2, height - 2)
    },
    resize,
    dispose() {
      if (disposed) return
      disposed = true
      observer?.disconnect()
      eventTarget?.removeEventListener('resize', resize)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    },
  })
}
