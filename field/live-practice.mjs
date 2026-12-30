// A made-up LiDAR for practice: a robot walks through two rooms, and somebody walks in front of it. No robot is asked.
import { deflateSync } from 'node:zlib'
import { source } from './live.mjs'

const HIGH = 2.8
// x from, y from, x to, y to, height from, height to
const BOXES = [
  [-4.2, -6.2, 16.2, -6, 0, HIGH],
  [-4.2, 6, 16.2, 6.2, 0, HIGH],
  [-4.2, -6.2, -4, 6.2, 0, HIGH],
  [16, -6.2, 16.2, 6.2, 0, HIGH],
  [6, -6, 6.2, -1.2, 0, HIGH],
  [6, 1.2, 6.2, 6, 0, HIGH],
  [6, -1.2, 6.2, 1.2, 2.1, HIGH],
  [11, -1, 12, 1, 0, HIGH],
  [0.8, 1.6, 2.2, 2.6, 0, 0.75],
  [12.5, 3.5, 14.5, 4.3, 0, 1.1],
]
const WAY = [
  [0, 0],
  [4, 0],
  [9, 0],
  [9, 4],
  [14, 2.6],
  [14, -4],
  [9, -4],
  [9, 0],
  [4, 0],
]
const SPEED = 0.7 // metres per second
const EYE = 0.5
const LINES = 40
const TURN = 400

function placeAt(seconds) {
  const legs = WAY.map((a, i) => {
    const b = WAY[(i + 1) % WAY.length]
    return { a, b, long: Math.hypot(b[0] - a[0], b[1] - a[1]) }
  })
  let left = (seconds * SPEED) % legs.reduce((sum, l) => sum + l.long, 0)
  const at = legs.findIndex((l) => (left -= l.long) < 0)
  const { a, b, long } = legs[at]
  const next = legs[(at + 1) % legs.length]
  const k = 1 + left / long
  const heading = ({ a: p, b: q }) => Math.atan2(q[1] - p[1], q[0] - p[0])
  // It turns within the last half metre of a leg
  const turn = Math.max(0, 1 + left / 0.5)
  const change = heading(next) - heading(legs[at])
  const yaw = heading(legs[at]) + Math.atan2(Math.sin(change), Math.cos(change)) * turn
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, yaw]
}

// How far a ray goes until it meets something
function reach(o, d, boxes) {
  let best = d[2] < 0 ? -o[2] / d[2] : (HIGH - o[2]) / d[2]
  for (const [x0, y0, x1, y1, z0, z1] of boxes) {
    let near = 0
    let far = best
    const sides = [
      [x0, x1],
      [y0, y1],
      [z0, z1],
    ]
    for (let i = 0; i < 3 && near < far; i++) {
      const [a, b] = sides[i].map((side) => (side - o[i]) / (d[i] || 1e-9))
      near = Math.max(near, Math.min(a, b))
      far = Math.min(far, Math.max(a, b))
    }
    if (near < far && near > 0.05) best = near
  }
  return best
}

export function practicePicture(seconds, step = 0) {
  const [x, y, yaw] = placeAt(seconds)
  const walker = 3 + 2.5 * Math.sin(seconds / 2)
  const boxes = [...BOXES, [walker, 2.9, walker + 0.4, 3.3, 0, 1.75]]
  const count = LINES * TURN
  const points = new Int16Array(count * 3)
  const last = [0, 0, 0]
  let n = 0
  for (let line = 0; line < LINES; line++) {
    // Both LiDARs of the robot together see nearly everything around it
    const up = ((line + (step % 3) / 3) / LINES - 0.5) * 2.4
    for (let i = 0; i < TURN; i++) {
      const round = ((i + (step % 5) / 5) / TURN) * 2 * Math.PI
      const d = [Math.cos(up) * Math.cos(round), Math.cos(up) * Math.sin(round), Math.sin(up)]
      const [c, s] = [Math.cos(yaw), Math.sin(yaw)]
      const world = [c * d[0] - s * d[1], s * d[0] + c * d[1], d[2]]
      const far = reach([x, y, EYE], world, boxes) + 0.01 * Math.sin(i * 12.9 + line * 78.2)
      d.forEach((v, axis) => {
        const whole = Math.round(v * far * 100)
        points[axis * count + n] = whole - last[axis]
        last[axis] = whole
      })
      n++
    }
  }
  return {
    about: {
      points: count,
      unit: 0.01,
      grid: 0.05,
      frame: 'practice',
      pose: [x, y, EYE, 0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)],
    },
    data: deflateSync(new Uint8Array(points.buffer), { level: 1 }),
    type: 'points',
  }
}

export function practiceLidar() {
  const began = Date.now()
  return source((put, ended) => {
    let step = 0
    const timer = setInterval(() => put(practicePicture((Date.now() - began) / 1000, step++)), 200)
    return () => {
      clearInterval(timer)
      ended()
    }
  })
}
