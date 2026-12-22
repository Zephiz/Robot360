// cloud-index.js - finds the part of the lidar cloud near a line of sight or a spot, so that pointing at a surface does
// not have to look at every point of the map. No page needed: scene.js uses it in the viewer, the tests run it in Node.
//   R360CloudIndex.build(data) -> index    data: Int16Array x, y, z in cm (data/cloud.bin)
//   index.points: Float32Array x, y, z in metres, ordered by 0.5 m floor cells
//   index.alongRay / around / inView -> [from, to, from, to ...]: the stretches of index.points to look at. They hold
//     every point asked for and some more, so the caller still tests each point.
;(function (root) {
  'use strict'
  const CELL = 50 // cm
  // rest: awaited now and then, so that a page stays responsive while a large cloud is ordered
  async function build(data, rest = null) {
    const n = Math.floor(data.length / 3)
    let x0 = Infinity,
      y0 = Infinity,
      x1 = -Infinity,
      y1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity
    for (let i = 0; i < n * 3; i += 3) {
      if (data[i] < x0) x0 = data[i]
      if (data[i] > x1) x1 = data[i]
      if (data[i + 1] < y0) y0 = data[i + 1]
      if (data[i + 1] > y1) y1 = data[i + 1]
      if (data[i + 2] < z0) z0 = data[i + 2]
      if (data[i + 2] > z1) z1 = data[i + 2]
    }
    const w = n ? Math.floor((x1 - x0) / CELL) + 1 : 0,
      h = n ? Math.floor((y1 - y0) / CELL) + 1 : 0
    const start = new Uint32Array(w * h + 1),
      cellOf = (i) => Math.floor((data[i + 1] - y0) / CELL) * w + Math.floor((data[i] - x0) / CELL)
    for (let i = 0; i < n * 3; i += 3) start[cellOf(i) + 1]++
    for (let c = 0; c < w * h; c++) start[c + 1] += start[c]
    if (rest) await rest()
    const points = new Float32Array(n * 3),
      next = start.slice(0, w * h)
    for (let i = 0; i < n * 3; i += 3) {
      const at = next[cellOf(i)]++ * 3
      points[at] = data[i] / 100
      points[at + 1] = data[i + 1] / 100
      points[at + 2] = data[i + 2] / 100
      if (rest && i % 1500000 === 1499997) await rest()
    }
    return index(points, start, { x0: x0 / 100, y0: y0 / 100, z0: z0 / 100, z1: z1 / 100, w, h })
  }
  function index(points, start, { x0, y0, z0, z1, w, h }) {
    const size = CELL / 100,
      half = size / 2,
      reach = half * Math.SQRT2 + 0.01 // from a cell's middle to its corner
    // the cells that pass, with neighbours in the same row joined
    const collect = (test, fromX = 0, toX = w - 1, fromY = 0, toY = h - 1) => {
      const out = []
      for (let y = Math.max(0, fromY); y <= Math.min(h - 1, toY); y++)
        for (let x = Math.max(0, fromX); x <= Math.min(w - 1, toX); x++) {
          const c = y * w + x
          if (start[c] === start[c + 1] || (test && !test(x0 + x * size + half, y0 + y * size + half))) continue
          if (out[out.length - 1] === start[c] * 3) out[out.length - 1] = start[c + 1] * 3
          else out.push(start[c] * 3, start[c + 1] * 3)
        }
      return out
    }
    return {
      points,
      // points at a distance t along the ray (unit direction u) of 0 to far, and within max(r0, t * ang) of it
      alongRay([ox, oy], [ux, uy], ang, r0, far = Infinity) {
        const flat = Math.hypot(ux, uy),
          widest = (t) => Math.max(r0, t * ang)
        return collect((cx, cy) => {
          const dx = cx - ox,
            dy = cy - oy,
            d = Math.hypot(dx, dy)
          if (flat < 0.05) return d <= reach + widest(Math.min(far, 1e3)) + flat * Math.min(far, 1e3)
          const along = (dx * ux + dy * uy) / flat,
            across = Math.abs(dx * uy - dy * ux) / flat
          // the furthest t a point of this cell can have: s = t * flat, less what the cone reaches forward
          const t = Math.min(far, (Math.max(0, along) + reach + r0) / Math.max(1e-6, flat - ang))
          return along >= -reach - widest(t) && along <= far * flat + reach + widest(t) && across <= reach + widest(t)
        })
      },
      around(x, y, r) {
        const at = (v, o) => Math.floor((v - o) / size)
        return collect(null, at(x - r - 0.01, x0), at(x + r + 0.01, x0), at(y - r - 0.01, y0), at(y + r + 0.01, y0))
      },
      // cells that can show in a view (m: column-major projection), as few stretches as is worth a draw call each
      inView(m) {
        const seen = collect((cx, cy) => {
          let left = 0,
            right = 0,
            above = 0,
            below = 0,
            behind = 0
          for (let k = 0; k < 8; k++) {
            const x = cx + (k & 1 ? reach : -reach),
              y = cy + (k & 2 ? reach : -reach),
              z = k & 4 ? z1 : z0
            const X = m[0] * x + m[4] * y + m[8] * z + m[12],
              Y = m[1] * x + m[5] * y + m[9] * z + m[13],
              W = m[3] * x + m[7] * y + m[11] * z + m[15]
            if (X < -W) left++
            if (X > W) right++
            if (Y < -W) below++
            if (Y > W) above++
            if (W < 0) behind++
          }
          return left < 8 && right < 8 && above < 8 && below < 8 && behind < 8
        })
        const out = []
        for (let k = 0; k < seen.length; k += 2)
          if (out.length && seen[k] - out[out.length - 1] < 6000) out[out.length - 1] = seen[k + 1]
          else out.push(seen[k], seen[k + 1])
        return out
      },
    }
  }
  root.R360CloudIndex = { build }
})(typeof window !== 'undefined' ? window : globalThis)
