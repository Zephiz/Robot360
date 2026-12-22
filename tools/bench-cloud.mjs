// The point cloud viewer and the ruler on a made-up building whose sizes are known (test/building.mjs): how much of the
// map the viewer keeps, what loading, drawing and pointing cost, and how far the ruler is off.
//   node tools/bench-cloud.mjs [copies of the building, default 1 5] [--cost: leave out the ruler]
// It measures the viewer only. A real site adds the error of the robot's map and of the camera's position, which only a
// tape measure on site can show (docs/measuring-check.md). Drawing times are for this computer.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { LENGTHS, lidar, random, visit } from '../test/building.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..'),
  ruler = !process.argv.includes('--cost'),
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
const freePort = async () => {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  return port
}
async function serve(id, run) {
  const port = await freePort(),
    child = spawn(
      process.execPath,
      ['workshop/viewer-template/serve.mjs', '--session', join(root, id), '--port', String(port)],
      {
        cwd: repo,
        env: {
          ...process.env,
          R360_HOME: root,
          R360_PROJECT: root,
          R360_FEEDBACK: join(root, 'feedback'),
          R360_OFFLINE: '1',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    ),
    exited = once(child, 'exit')
  try {
    for await (const b of child.stdout.iterator({ destroyOnReturn: false }))
      if (b.toString().includes(String(port))) break
    child.stdout.resume()
    return await run('http://127.0.0.1:' + port)
  } finally {
    child.kill()
    await exited
  }
}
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
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH })
try {
  const report = []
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
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } }),
        problems = []
      page.on('pageerror', (e) => problems.push(e.message))
      const t = Date.now()
      await page.goto(url)
      await page.waitForFunction(() => window.__scene?.cloud && window.__measure && window.__edges)
      const row = {
        copies: tiles,
        raw: raw.length / 3,
        megabytes: +(run.packed.data.byteLength / 1e6).toFixed(1),
        openMs: Date.now() - t,
      }
      Object.assign(row, await page.evaluate(cost))
      report.push(row)
      console.log(JSON.stringify(row))
      if (!ruler || (tiles !== 1 && sizes.length !== 1)) return void (await page.close())
      const next = random(7),
        jitter = () => Math.round((next() * 2 - 1) * 3)
      for (const [view, edges] of [
        ['360', true],
        ['360', false],
        ['cloud', true],
        ['cloud', false],
      ]) {
        const all = [],
          lines = []
        for (const l of LENGTHS) {
          const at = stops.findIndex((s) => s.join() === l.from.join()),
            up = (p) => [p[0], p[1], p[2] + frame.dz],
            clicks = Array.from({ length: 12 }, () => [jitter(), jitter(), jitter(), jitter()])
          const got = await page.evaluate(read, {
            a: up(l.a),
            b: up(l.b),
            frame: at * hold + 5,
            view,
            edges,
            clicks,
          })
          const off = got.filter(Boolean).map(([d, e]) => ({
            off: Math.abs(d - l.length),
            signed: d - l.length,
            held: Math.abs(d - l.length) <= e,
            e,
          }))
          all.push(...off)
          lines.push(
            `    ${l.name.padEnd(26)} ${l.length.toFixed(2)} m  typical ${(
              quantile(
                off.map((o) => o.off),
                0.5,
              ) * 100
            ).toFixed(
              1,
            )} cm, worst ${(Math.max(...off.map((o) => o.off)) * 100).toFixed(1)} cm, inside its ± ${off.filter((o) => o.held).length}/${got.length}, shown ±${(
              quantile(
                off.map((o) => o.e),
                0.5,
              ) * 100
            ).toFixed(1)}`,
          )
        }
        const v = all.map((o) => o.off)
        console.log(
          `${view}, snap to edges ${edges ? 'on' : 'off'}: typical ${(quantile(v, 0.5) * 100).toFixed(1)} cm, 9 in 10 within ${(quantile(v, 0.9) * 100).toFixed(1)} cm, worst ${(Math.max(...v) * 100).toFixed(1)} cm, inside the shown ± ${all.filter((o) => o.held).length}/${all.length}`,
        )
        console.log(lines.join('\n'))
      }
      if (problems.length) throw new Error(problems.join('\n'))
      await page.close()
    })
  }
} finally {
  await browser.close()
  await rm(root, { recursive: true, force: true })
}
