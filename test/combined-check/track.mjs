import { writeFileSync, mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
// node test/combined-check/track.mjs <bodyshift.mjs to test> [part of a case name]
const lib = resolve(process.argv[2])
const { trackFile, smoothShift } = await import(lib)
const dir = mkdtempSync('/tmp/trk-'), W = 480, H = 120
let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
// at(f): body position in degrees; light(f): [gain, base]; diff: how much front and back differ; cover(f)
function make(name, { N, at, light = () => [1, 0], diff = 12, cover = () => false, floorMoves = 1 }) {
  const b = Buffer.alloc(W * H * N), top = Math.round(H * 0.45), tex = Float32Array.from({ length: W * top }, () => 0)
  for (let y = 0; y < top; y++) for (let x = 0; x < W; x++) tex[y * W + x] = 100 + 60 * Math.sin(x / 7 + y / 5) + 40 * rnd()
  for (let f = 0, o = 0; f < N; f++) { const [g, z] = light(f), c = cover(f), p = at(f) / 360 * 2 * Math.PI, drift = Math.floor(f * 1.7 * floorMoves)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++, o++) {
      const a = x / W * 2 * Math.PI - p
      const v = c === 'black' ? 16 : c ? 200 * rnd() : y < top ? tex[y * W + (x + drift) % W] : 110 + 40 * Math.sin(2 * a) + 25 * Math.sin(6 * a + y / 9) + diff * Math.sin(a + 1) + 6 * rnd()
      b[o] = Math.max(0, Math.min(255, c === 'black' ? v : z + g * v)) } }
  const file = join(dir, name + '.gray'); writeFileSync(file, b); return file
}
const turnThen = (list) => (f) => { let d = 0, last = [0, 0]; for (const [ff, dd] of list) { if (f < ff) return last[1] + (dd - last[1]) * (f - last[0]) / (ff - last[0]); last = [ff, dd] } return last[1] }
const rooms = f => [[1, 0], [0.45, 60], [1.3, -20]][Math.floor(f / 170) % 3]
const cases = {
  'short, still light (200 f)': [{ N: 200, at: turnThen([[60, 0], [110, 100], [160, 0], [200, 0]]) }, 10],
  'short with fast turns 90 deg/s': [{ N: 400, at: turnThen([[60, 0], [84, 90], [150, 90], [174, 0], [260, 0], [308, 180], [400, 180]]) }, 10],
  'very fast 180 deg/s': [{ N: 400, at: turnThen([[100, 0], [124, 180], [250, 180], [262, 90], [400, 90]]) }, 10],
  'rooms, 1500 f': [{ N: 1500, at: f => 90 * Math.sin(f / 90) + f / 8, light: rooms }, 20],
  'rooms, nearly symmetric body (diff 4)': [{ N: 1500, at: f => 90 * Math.sin(f / 90) + f / 8, light: rooms, diff: 4 }, 20],
  'reference frame covered': [{ N: 600, at: f => 60 * Math.sin(f / 60), cover: f => f < 15 }, 5],

  'reference frame black': [{ N: 600, at: f => 60 * Math.sin(f / 60), cover: f => f < 15 && 'black' }, 5],
  'covered during a half turn': [{ N: 900, at: turnThen([[300, 0], [330, 180], [900, 180]]), cover: f => f > 295 && f < 335 }, 20],
  '29 frames': [{ N: 29, at: () => 0 }, 3], '31 frames': [{ N: 31, at: f => f }, 3], '1 frame': [{ N: 1, at: () => 0 }, 0],
  '301 frames': [{ N: 301, at: f => f / 2 }, 3],
}
for (const [name, [spec, ref]] of Object.entries(cases)) {
  if (process.argv[3] && !name.includes(process.argv[3])) continue
  const file = make('t', spec), t = Date.now()
  try {
    const r = await trackFile(file, W, H, ref), sm = smoothShift(r), off = []
    // the frame at which the two are compared: the reference may be covered itself, so the middle error is taken off
    const raw = Array.from(sm, (v, f) => (((v - spec.at(f)) % 360) + 540) % 360 - 180)
    const base = spec.cover?.(ref) ? [...raw].sort((a, b) => a - b)[raw.length >> 1] : raw[ref]
    for (let f = 0; f < spec.N; f++) if (!spec.cover?.(f)) off.push(Math.abs((((raw[f] - base) % 360) + 540) % 360 - 180))
    off.sort((a, b) => a - b)
    console.log(name.padEnd(40), `median ${off[off.length >> 1].toFixed(2)}  95% ${off[Math.floor(off.length * .95)].toFixed(2)}  worst ${off.at(-1).toFixed(1)}  match ${r.nccMean.toFixed(3)} low ${(100 * r.lowShare).toFixed(1)}% stable ${(100 * r.stablePixels / r.of).toFixed(0)}%  ${Date.now() - t} ms`)
  } catch (e) { console.log(name.padEnd(40), 'ERROR', e.message) }
}
process.exit(0)
