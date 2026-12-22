// The cloud index only leaves out points that a search would not use: every search through it gives what looking at the
// whole cloud gives.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import '../workshop/viewer-template/cloud-index.js'
import { packForViewer } from '../workshop/lib/calib.mjs'
import { findEdges } from '../workshop/lib/edges.mjs'
import { lidar, random } from './building.mjs'

const raw = lidar({ spacing: 0.08, tiles: 2 }),
  data = Int16Array.from(raw, (v) => Math.round((v - 7.3) * 100)),
  index = await globalThis.R360CloudIndex.build(data),
  P = index.points,
  next = random(3),
  within = (a, b) => a + next() * (b - a)
const all = [0, P.length]
const found = (ranges, test) => {
  const out = []
  for (let k = 0; k < ranges.length; k += 2)
    for (let i = ranges[k]; i < ranges[k + 1]; i += 3)
      if (test(P[i], P[i + 1], P[i + 2])) out.push(i)
  return out
}
const looked = (ranges) => ranges.reduce((s, v, k) => s + (k % 2 ? v : -v), 0) / P.length

test('the index holds every point once', () => {
  const key = (a, scale) => {
    const out = []
    for (let i = 0; i < a.length; i += 3)
      out.push([a[i], a[i + 1], a[i + 2]].map((v) => Math.round(v * scale)).join())
    return out.sort()
  }
  assert.deepEqual(key(P, 100), key(data, 1))
})
test('a ray meets the same points as in the whole cloud', () => {
  let share = 0
  for (let n = 0; n < 300; n++) {
    const o = [within(-9, 18), within(-9, 18), within(-7, -5)],
      up = n % 10 === 0 ? (n % 20 ? 1.5707 : -1.5707) : within(-1.5, 1.5),
      az = within(-4, 4),
      u = [Math.cos(az) * Math.cos(up), Math.sin(az) * Math.cos(up), Math.sin(up)],
      [ang, r0, far] = [
        [0.0065, 0.035, 45],
        [0.0195, 0.105, 45],
        [0.012, 0, Infinity],
      ][n % 3]
    const hit = (x, y, z) => {
      const v = [x - o[0], y - o[1], z - o[2]],
        t = v[0] * u[0] + v[1] * u[1] + v[2] * u[2],
        r = Math.max(r0, t * ang)
      return t >= 0 && t <= far && v[0] ** 2 + v[1] ** 2 + v[2] ** 2 - t * t < r * r
    }
    const near = index.alongRay(o, u, ang, r0, far)
    assert.deepEqual(found(near, hit), found(all, hit), `ray ${n}`)
    share += looked(near) / 300
  }
  assert.ok(share < 0.1, `a ray looks at ${(share * 100).toFixed(1)} % of the cloud`)
})
test('a spot has the same points around it as in the whole cloud', () => {
  for (let n = 0; n < 200; n++) {
    const [x, y, r] = [within(-10, 20), within(-10, 20), within(0.05, 1.2)],
      hit = (px, py) => Math.hypot(px - x, py - y) < r
    assert.deepEqual(found(index.around(x, y, r), hit), found(all, hit))
  }
})
test('a view draws every point that shows in it', () => {
  for (let n = 0; n < 60; n++) {
    const eye = [within(-6, 15), within(-6, 15), -6],
      yaw = within(-3, 3),
      pitch = within(-1.2, 1.2),
      f = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)],
      r = [Math.sin(yaw), -Math.cos(yaw), 0],
      u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]],
      dot = (a) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2]
    const m = [0, 1, 2]
      .flatMap((k) => [r[k] * 0.9, u[k] * 1.4, 0, f[k]])
      .concat([-dot(r) * 0.9, -dot(u) * 1.4, 0, -dot(f)])
    const shows = (x, y, z) => {
      const at = (k) => m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]
      return at(3) > 0 && Math.abs(at(0)) <= at(3) && Math.abs(at(1)) <= at(3)
    }
    assert.deepEqual(found(index.inView(m), shows), found(all, shows))
  }
})
test('an empty cloud has nothing near anything', async () => {
  const none = await globalThis.R360CloudIndex.build(new Int16Array(0))
  assert.deepEqual(
    [none.points.length, none.around(0, 0, 5), none.alongRay([0, 0], [1, 0, 0], 0.01, 0)],
    [0, [], []],
  )
})
// The wall over a door is in the map too. A door side is where the wall stops down here, not somewhere over the door.
test('door sides are found at the frame, whatever the lidar noise', () => {
  for (const [noise, seed] of [
    [0.01, 2],
    [0.005, 3],
    [0.015, 4],
  ]) {
    const cloud = packForViewer(lidar({ noise, seed }), [[11, 3]], 45, 0.03).data,
      { openings } = findEdges(cloud, { floorZ: 0, ceilZ: 2.6 })
    assert.equal(openings.length, 2)
    assert.ok(
      Math.abs(openings[0].width - 0.9) < 0.03,
      `door ${openings[0].width.toFixed(3)} m wide, 0.90 m in truth`,
    )
    assert.ok(
      Math.abs(openings[1].width - 1.8) < 0.03,
      `opening ${openings[1].width.toFixed(3)} m wide, 1.80 m in truth`,
    )
  }
})
