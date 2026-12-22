// The point cloud viewer and the ruler on a made-up building whose sizes are known (test/building.mjs): how much of the
// map the viewer keeps, what loading, drawing and pointing cost, and how far the ruler is off.
//   node tools/bench-cloud.mjs [copies of the building, default 1 5] [--cost: leave out the ruler]
// It measures the viewer only. A real site adds the error of the robot's map and of the camera's position, which only a
// tape measure on site can show (docs/measuring-check.md). Drawing times are for this computer.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CAMERA, LENGTHS, firstHit, lidar, random, visit } from '../test/building.mjs'
import { launchBrowser, withServer } from '../test/launch.mjs'

const ruler = !process.argv.includes('--cost'),
  sizes = process.argv.slice(2).map(Number).filter(Boolean),
  root = await mkdtemp(join(tmpdir(), 'r360-cloud-')),
  frame = { theta: 0, tx: 0, ty: 0, dz: -0.58 },
  stops = [
    [4.5, 3],
    [5.6, 3],
    [11, 3],
    [18, 3],
  ],
  hold = 10
const quantile = (v, q) =>
  [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))]
const place = { root, home: join(root, 'home') }
const serve = (id, run) =>
  withServer(place, 'workshop/viewer-template/serve.mjs', ['--session', join(root, id)], run)
// Runs in the page: the cost of loading, drawing and pointing.
async function cost() {
  const S = window.__scene,
    M = window.__measure,
    C = window.__cloud,
    V = window.__viewer,
    ms = async (n, f) => {
      const all = []
      for (let i = 0; i < n; i++) {
        const t = performance.now()
        await f(i)
        all.push(performance.now() - t)
      }
      return +all.sort((a, b) => a - b)[n >> 1].toFixed(1)
    }
  const W = V.cv.clientWidth,
    H = V.cv.clientHeight,
    x = (i) => W * (0.2 + 0.06 * i),
    y = (i) => H * (0.45 + 0.01 * i)
  await window.__edges.load()
  const out = { points: S.cloud.length / 3 }
  out.raycast = await ms(9, (i) => M.hit360(x(i), y(i)))
  const first = M.hit360(x(2), y(2))
  out.point360 = await ms(9, (i) => M.pickPoint(x(i), y(i), '360', null, null))
  out.point360second = await ms(9, (i) => M.pickPoint(x(i), y(i), '360', null, first))
  C.show(true)
  await C.load()
  const gl = C.canvas.getContext('webgl2'),
    px = new Uint8Array(4),
    draw = () => {
      C.drawNow()
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px)
    }
  draw()
  out.drawRobot = await ms(5, draw)
  out.pointCloud = await ms(9, (i) => M.pickPoint(x(i), y(i), 'cloud', null, null))
  C.overview()
  draw()
  out.drawTop = await ms(5, draw)
  C.show(false)
  return out
}
// Runs in the page: clicks both ends of a known length, a few pixels off, and returns what the ruler reads.
async function read({ a, b, frame, view, edges, clicks }) {
  const V = window.__viewer,
    S = window.__scene,
    M = window.__measure,
    C = window.__cloud
  V.seekFrame(frame)
  M.opts.edges = edges
  const cam = S.camAt(frame),
    aim = (p) => {
      const [lon, lat] = S.cToDir(S.w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z))
      V.setView(lon, lat, 75)
      if (view === 'cloud') {
        C.setView('robot')
        C.drawNow()
      }
      return view === 'cloud' ? C.project(p) : S.project(p)
    }
  if (C.on !== (view === 'cloud')) C.show(view === 'cloud')
  const out = []
  for (const [dx, dy, ex, ey] of clicks) {
    // each end is brought to the middle of the view first, as a person does with a long wall
    const A = aim(a),
      p = M.pickPoint(A[0] + dx, A[1] + dy, view, null, null)
    const B = p && aim(b),
      q = p && M.pickPoint(B[0] + ex, B[1] + ey, view, null, p)
    out.push(p && q ? [M.rawParts(p.p, q.p).d, M.errOf({ ea: p.err, eb: q.err })] : null)
  }
  return out
}
const cm = (m) => (Number.isFinite(m) ? (m * 100).toFixed(1) + ' cm' : '-')
const summary = (all, asked) => {
  const off = all.map((o) => o.off)
  return `typical ${cm(quantile(off, 0.5))}, 9 in 10 within ${cm(quantile(off, 0.9))}, worst ${cm(quantile(off, 1))}, inside the shown ± ${all.filter((o) => o.held).length} of ${asked}`
}
const browser = await launchBrowser()
const problems = []
async function open(url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }),
    t = Date.now()
  page.on('pageerror', (e) => problems.push(e.message))
  await page.goto(url)
  await page.waitForFunction(() => window.__scene?.cloud && window.__measure && window.__edges)
  return { page, openMs: Date.now() - t }
}
// How far the ruler is off: every known length, clicked up to 3 pixels away from its true ends.
async function accuracy(page) {
  const next = random(7),
    jitter = () => Math.round((next() * 2 - 1) * 3),
    up = (p) => [p[0], p[1], p[2] + frame.dz]
  for (const view of ['360', 'cloud'])
    for (const edges of [true, false]) {
      const all = [],
        lines = [],
        n = 6
      for (const l of LENGTHS) {
        const at = stops.findIndex((s) => s.join() === l.from.join()),
          clicks = Array.from({ length: n }, () => [jitter(), jitter(), jitter(), jitter()]),
          got = await page.evaluate(read, {
            a: up(l.a),
            b: up(l.b),
            frame: at * hold + 5,
            view,
            edges,
            clicks,
          }),
          off = got
            .filter(Boolean)
            .map(([d, e]) => ({ off: Math.abs(d - l.length), held: Math.abs(d - l.length) <= e }))
        all.push(...off)
        lines.push(`    ${l.name.padEnd(26)} ${l.length.toFixed(2)} m  ${summary(off, n)}`)
      }
      console.log(
        `${view}, snap to edges ${edges ? 'on' : 'off'}: ${summary(all, LENGTHS.length * n)}`,
      )
      console.log(lines.join('\n'))
    }
}
// How dense the map must be for a click on a wall to stop at that wall: 400 clicks all round from each of two stops.
async function thin(page, spacing) {
  const next = random(11),
    rays = [0, 2].flatMap((at) =>
      Array.from({ length: 400 }, () => {
        const az = next() * 2 * Math.PI,
          up = (next() - 0.5) * 1.2,
          u = [Math.cos(az) * Math.cos(up), Math.sin(az) * Math.cos(up), Math.sin(up)]
        return { at: at * hold + 5, u, t: firstHit([...stops[at], CAMERA], u).best }
      }),
    )
  const got = await page.evaluate(
    (all) => all.map(({ at, u }) => window.__scene.raycast(window.__scene.camAt(at), u)?.t ?? null),
    rays,
  )
  const past = got.filter((t, i) => t === null || t > rays[i].t * 1.05 + 0.3).length
  console.log(
    `map points ${(spacing * 100).toFixed(0)} cm apart: ${((past / rays.length) * 100).toFixed(1)} % of clicks go past the surface`,
  )
}
try {
  for (const tiles of sizes.length ? sizes : [1, 5]) {
    const raw = lidar({ tiles }),
      id = 'x' + tiles,
      run = await visit(root, {
        id,
        frame,
        map: 'made-up',
        stops,
        hold,
        cloud: raw,
        day: '2026-01-02',
      })
    await serve(id, async (url) => {
      const { page, openMs } = await open(url)
      console.log(
        JSON.stringify({
          copies: tiles,
          raw: raw.length / 3,
          megabytes: +(run.packed.data.byteLength / 1e6).toFixed(1),
          openMs,
          ...(await page.evaluate(cost)),
        }),
      )
      if (ruler && tiles === 1) await accuracy(page)
      await page.close()
    })
  }
  if (ruler)
    for (const spacing of [0.02, 0.03, 0.04, 0.05, 0.07]) {
      const id = 'thin' + spacing
      await visit(root, {
        id,
        frame,
        map: 'made-up',
        stops,
        hold,
        cloud: lidar({ spacing }),
        day: '2026-01-02',
        W: 256,
        H: 128,
      })
      await serve(id, async (url) => {
        const { page } = await open(url)
        await thin(page, spacing)
        await page.close()
      })
    }
  if (problems.length) throw new Error(problems.join('\n'))
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true })
}
