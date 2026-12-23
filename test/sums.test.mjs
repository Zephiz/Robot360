// The faster sums in Process give the same numbers as the plain way of writing them, which is spelled out here.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EDGE, hyp, near2, turn360 } from '../workshop/lib/angles.mjs'
import { matcher } from '../workshop/lib/bodyshift.mjs'
import { packForViewer, voxel } from '../workshop/lib/calib.mjs'
import { fitRobot } from '../workshop/lib/sync.mjs'

const dice = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647

test('angles and distances match the built-in ones', () => {
  const random = dice(3)
  for (let i = 0; i < 200000; i++) {
    const x = (random() - 0.5) * 30,
      y = i % 9 ? (random() - 0.5) * 30 : 0,
      a = (random() - 0.5) * 2000
    assert.equal(hyp(x, y), Math.hypot(x, y))
    assert.equal(turn360(a), ((a % 360) + 360) % 360)
    assert.ok(
      Math.abs(near2(y, x) - (Math.atan2(y, x) * 180) / Math.PI) < EDGE / 1000,
      `${y}, ${x}`,
    )
  }
  for (let a = -1080; a <= 1080; a += 90)
    assert.equal(turn360(a) + 0, (((a % 360) + 360) % 360) + 0)
})

test('the body sums are exact for every turn, with and without a mask', () => {
  const random = dice(7)
  for (const W of [33, 240]) {
    const H = 60,
      R0 = Math.round((H * 22) / 120),
      R1 = H - 2
    const T = Float32Array.from({ length: W * H }, () => Math.floor(random() * 256))
    const f = Uint8Array.from({ length: W * H }, () => 200 + random() * 56)
    for (const mask of [null, Uint8Array.from({ length: W * H }, () => (random() < 0.4 ? 1 : 0))]) {
      const { read, sums, n } = matcher(W, H, T, mask)
      read(f)
      for (let shift = 0; shift < W; shift += 7) {
        const want = { stf: 0, sf: 0, sff: 0 }
        let count = 0
        for (let y = R0; y < R1; y++)
          for (let x = 0; x < W; x++) {
            if (mask && !mask[y * W + x]) continue
            const v = f[y * W + ((x + shift) % W)]
            count++
            want.sf += v
            want.sff += v * v
            want.stf += v * T[y * W + x]
          }
        assert.equal(n, count)
        assert.deepEqual(sums(shift), want)
      }
    }
  }
  // more than the four 32-bit parts of a sum can hold
  assert.throws(() => matcher(1920, 240, new Float32Array(1920 * 240), null), /too large/)
})

const cellOf = (V, ...p) => p.map((v) => Math.floor(v / V)).join()
function plainVoxel(xyz, V) {
  const seen = new Set(),
    keep = []
  for (let i = 0; i < xyz.length; i += 3) {
    const p = [xyz[i], xyz[i + 1], xyz[i + 2]],
      key = cellOf(V, ...p)
    if (!seen.has(key)) keep.push(...p)
    seen.add(key)
  }
  return Float32Array.from(keep)
}
function plainPack(xyz, path, radius, V) {
  const near = new Set(),
    seen = new Set(),
    keep = [],
    rc = Math.ceil(radius)
  let clipped = 0,
    far = 0
  for (const [x, y] of path)
    for (let i = -rc; i <= rc; i++)
      for (let j = -rc; j <= rc; j++)
        if (i * i + j * j <= rc * rc) near.add(`${Math.floor(x) + i},${Math.floor(y) + j}`)
  for (let i = 0; i < xyz.length; i += 3) {
    const p = [xyz[i], xyz[i + 1], xyz[i + 2]],
      key = cellOf(V, ...p)
    if (!near.has(cellOf(1, p[0], p[1]))) far++
    else if (!seen.has(key)) {
      seen.add(key)
      if (p.some((v) => Math.abs(v) > 327)) clipped++
      else keep.push(...p.map((v) => Math.round(v * 100)))
    }
  }
  return { data: Int16Array.from(keep), clipped, far }
}

test('thinning a lidar cloud keeps the same points, also with a stray point kilometres away', () => {
  const random = dice(11)
  const room = Array.from({ length: 30000 }, (_, i) => (random() - 0.5) * (i % 3 === 2 ? 3 : 12))
  const path = [
    [0, 0],
    [1.5, -2],
    [1.6, -2.1],
  ]
  for (const stray of [
    [],
    [400, 0, 1],
    [7000, 7000, 7000],
    [1e10, 0, 0],
    [1, 2 ** 26 + 1, 1],
    [0, -(2 ** 27), 0],
  ]) {
    const cloud = Float32Array.from([...room, ...stray, 0, 0, 400])
    assert.deepEqual(voxel(cloud, 0.04), plainVoxel(cloud, 0.04), `stray point ${stray}`)
    assert.deepEqual(
      packForViewer(cloud, path, 5, 0.03),
      plainPack(cloud, path, 5, 0.03),
      `stray point ${stray}`,
    )
  }
})

test('the gyro match finds the best offset and the next best one of all', () => {
  const RATE = 100,
    seconds = 120,
    random = dice(5)
  const turns = Array.from({ length: 14 }, (_, i) => [
    8 + i * 9,
    10 + i * 9,
    (random() - 0.5) * 300,
  ])
  const heading = (t) =>
    turns.reduce((s, [a, b, deg]) => s + deg * Math.min(1, Math.max(0, (t - a) / (b - a))), 0)
  const T = Float64Array.from({ length: seconds * RATE }, (_, i) => i / RATE)
  const W = Float64Array.from(
    T,
    (t) =>
      (heading(t + 6.3 - 0.5 / RATE) - heading(t + 6.3 + 0.5 / RATE)) * RATE * 16 +
      (random() - 0.5) * 40,
  )
  const poses = Array.from({ length: 281 }, (_, i) => ({
    t: 50 + i / 2,
    x: 0,
    y: 0,
    yaw: heading(i / 2),
  }))
  const fit = fitRobot({ T, n: T.length }, W, poses)
  // every offset the plain way: the camera's turning between two keyframes against the robot's
  const C = new Float64Array(T.length)
  for (let i = 1; i < T.length; i++) C[i] = C[i - 1] - W[i] * (T[i] - T[i - 1])
  const at = (t) => {
    const p = Math.min(T.length - 1, Math.max(0, t * RATE)),
      i = Math.min(T.length - 2, Math.floor(p))
    return C[i] + (C[i + 1] - C[i]) * (p - i)
  }
  const rms = (D) => {
    let sxy = 0,
      sxx = 0,
      sdd = 0
    for (let i = 1; i < poses.length; i++) {
      const d = ((poses[i].yaw - poses[i - 1].yaw + 540) % 360) - 180
      const x = at(i / 2 - D) - at((i - 1) / 2 - D)
      sxy += x * d
      sxx += x * x
      sdd += d * d
    }
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0
    return Math.sqrt((sdd - 2 * k * sxy + k * k * sxx) / (poses.length - 1))
  }
  let best = Infinity,
    next = Infinity
  for (let D = -T.at(-1) - 2; D <= 142; D += 0.05) {
    const r = rms(D)
    if (Math.abs(D - fit.D) > 2) next = Math.min(next, r)
    else best = Math.min(best, r)
  }
  assert.ok(Math.abs(fit.D - 6.3) < 0.05, `offset ${fit.D}`)
  assert.ok(fit.rms <= best + 1e-9 && best < next)
  assert.ok(
    Math.abs(fit.runnerUp.rms - next) < 1e-3,
    `next best ${fit.runnerUp.rms}, by hand ${next}`,
  )
  // an answer that is no number must not turn into a good match
  assert.ok(Number.isNaN(fitRobot({ T, n: T.length }, W.with(5000, Infinity), poses).rms))
})
