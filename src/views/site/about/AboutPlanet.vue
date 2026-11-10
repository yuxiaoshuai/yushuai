<template>
  <div
    class="about-planet"
    aria-hidden="true"
    @pointermove="turnTowardPointer"
    @pointerleave="resetTilt"
    @pointercancel="resetTilt"
  >
    <div class="planet-art" :style="tiltStyle">
      <svg viewBox="0 0 420 420" fill="none" focusable="false">
        <defs>
          <linearGradient :id="lineId" x1="85" y1="310" x2="326" y2="115" gradientUnits="userSpaceOnUse">
            <stop class="planet-purple" />
            <stop offset=".48" class="planet-blue" />
            <stop offset="1" class="planet-cyan" />
          </linearGradient>
          <radialGradient :id="glowId" cx=".35" cy=".3" r=".75">
            <stop class="planet-blue" stop-opacity=".075" />
            <stop offset="1" class="planet-purple" stop-opacity=".012" />
          </radialGradient>
          <mask :id="backRingId" maskUnits="userSpaceOnUse" x="0" y="0" width="420" height="420">
            <rect width="420" height="420" fill="white" />
            <circle cx="210" cy="210" :r="radius + 1" fill="black" />
          </mask>
        </defs>

        <g class="planet-guides" stroke="currentColor" stroke-width=".8">
          <path d="M 210 41 V 49 M 210 371 V 379 M 41 210 H 49 M 371 210 H 379" />
          <circle cx="210" cy="210" r="162" stroke-dasharray="1 16" />
        </g>

        <g :stroke="`url(#${lineId})`" stroke-width="1.1">
          <path :d="backRing" :mask="`url(#${backRingId})`" class="planet-ring-back" />
          <circle cx="210" cy="210" :r="radius" :fill="`url(#${glowId})`" class="planet-outline" />
          <g class="planet-grid-back" stroke-width=".75">
            <path v-for="(path, index) in grid.back" :key="index" :d="path" />
          </g>
          <g class="planet-grid-front" stroke-width=".95">
            <path v-for="(path, index) in grid.front" :key="index" :d="path" />
          </g>
          <path :d="frontRing" class="planet-ring-front" />
        </g>

        <g :stroke="`url(#${lineId})`" :fill="`url(#${lineId})`">
          <circle :cx="orbitNode.x" :cy="orbitNode.y" r="4.1" stroke-width="0" />
          <circle :cx="orbitNode.x" :cy="orbitNode.y" r="8.8" fill="none" stroke-opacity=".22" />
          <circle cx="137" cy="140" r="2.1" stroke-width="0" opacity=".7" />
          <path d="M 333 109 V 117 M 329 113 H 337" fill="none" stroke-width="1" opacity=".5" />
          <circle cx="95" cy="333" r="1.6" stroke-width="0" opacity=".45" />
        </g>
      </svg>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue'

const uid = useId()
const lineId = `${uid}-planet-line`
const glowId = `${uid}-planet-glow`
const backRingId = `${uid}-planet-back-ring`
const radius = 120
const tilt = ref({ x: 0, y: 0 })
let motionQuery
let canTilt = false

const tiltStyle = computed(() => ({
  '--planet-tilt-x': `${tilt.value.x}deg`,
  '--planet-tilt-y': `${tilt.value.y}deg`,
}))

// Orthographic projection keeps both hemispheres visible with different weights.
function project(latitude, longitude) {
  const x = radius * Math.cos(latitude) * Math.cos(longitude)
  const y = radius * Math.sin(latitude)
  const z = radius * Math.cos(latitude) * Math.sin(longitude)
  const pitch = -.26
  const roll = -.32
  const pitchedY = y * Math.cos(pitch) - z * Math.sin(pitch)
  return {
    x: 210 + x * Math.cos(roll) - pitchedY * Math.sin(roll),
    y: 210 - (x * Math.sin(roll) + pitchedY * Math.cos(roll)),
    z: y * Math.sin(pitch) + z * Math.cos(pitch),
  }
}

function pointPath(points) {
  return points.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')
}

function splitHemisphere(points, result) {
  let section = [points[0]]
  let front = points[0].z >= 0
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index]
    const isFront = point.z >= 0
    if (front !== isFront) {
      const previous = points[index - 1]
      const ratio = previous.z / (previous.z - point.z)
      const edge = {
        x: previous.x + (point.x - previous.x) * ratio,
        y: previous.y + (point.y - previous.y) * ratio,
      }
      section.push(edge)
      result[front ? 'front' : 'back'].push(pointPath(section))
      section = [edge]
      front = isFront
    }
    section.push(point)
  }
  result[front ? 'front' : 'back'].push(pointPath(section))
}

function createGrid() {
  const result = { front: [], back: [] }
  for (let degrees = -60; degrees <= 60; degrees += 20) {
    const latitude = degrees * Math.PI / 180
    const points = Array.from({ length: 145 }, (_, index) => project(latitude, index * Math.PI / 72))
    splitHemisphere(points, result)
  }
  for (let degrees = 0; degrees < 360; degrees += 20) {
    const longitude = degrees * Math.PI / 180
    const points = Array.from({ length: 73 }, (_, index) => project(-Math.PI / 2 + index * Math.PI / 72, longitude))
    splitHemisphere(points, result)
  }
  return result
}

function ringPoint(angle) {
  const x = 188 * Math.cos(angle)
  const y = 58 * Math.sin(angle)
  const rotation = -.42
  return {
    x: 210 + x * Math.cos(rotation) - y * Math.sin(rotation),
    y: 210 + x * Math.sin(rotation) + y * Math.cos(rotation),
  }
}

const grid = createGrid()
const frontRing = pointPath(Array.from({ length: 97 }, (_, index) => ringPoint(index * Math.PI / 96)))
const backRing = pointPath(Array.from({ length: 97 }, (_, index) => ringPoint(Math.PI + index * Math.PI / 96)))
const orbitNode = ringPoint(.43)

function resetTilt() {
  tilt.value = { x: 0, y: 0 }
}

function turnTowardPointer(event) {
  if (!canTilt || event.pointerType === 'touch') return
  const bounds = event.currentTarget.getBoundingClientRect()
  const x = Math.max(-1, Math.min(1, (event.clientX - bounds.left) / bounds.width * 2 - 1))
  const y = Math.max(-1, Math.min(1, (event.clientY - bounds.top) / bounds.height * 2 - 1))
  tilt.value = { x: -y * 7, y: x * 9 }
}

function syncMotionPreference() {
  canTilt = motionQuery.matches
  if (!canTilt) resetTilt()
}

onMounted(() => {
  motionQuery = window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)')
  syncMotionPreference()
  motionQuery.addEventListener('change', syncMotionPreference)
})

onBeforeUnmount(() => {
  motionQuery?.removeEventListener('change', syncMotionPreference)
})
</script>

<style scoped>
.about-planet {
  --planet-blue: color-mix(in srgb, var(--site-accent, #40b4ff) 74%, #6e76f6);
  --planet-purple: #9774e5;
  --planet-cyan: color-mix(in srgb, var(--site-accent, #40b4ff) 75%, #77c7e9);
  width: 100%;
  max-width: 460px;
  aspect-ratio: 1;
  margin-inline: auto;
  perspective: 850px;
  user-select: none;
}

.planet-art {
  width: 100%;
  height: 100%;
  transform: rotateX(var(--planet-tilt-x, 0deg)) rotateY(var(--planet-tilt-y, 0deg));
  transition: transform 450ms cubic-bezier(.2, .7, .3, 1);
}

svg {
  display: block;
  width: 100%;
  height: 100%;
  overflow: visible;
}

.planet-blue { stop-color: var(--planet-blue); }
.planet-purple { stop-color: var(--planet-purple); }
.planet-cyan { stop-color: var(--planet-cyan); }
.planet-guides { color: var(--site-muted, #667085); opacity: .14; }
.planet-outline { stroke-opacity: .42; }
.planet-grid-back { opacity: .11; }
.planet-grid-front { opacity: .54; }
.planet-ring-back { opacity: .35; }
.planet-ring-front { opacity: .82; stroke-width: 1.5; }

@media (prefers-reduced-motion: reduce), (hover: none), (pointer: coarse) {
  .planet-art {
    transform: none;
    transition: none;
  }
}
</style>
