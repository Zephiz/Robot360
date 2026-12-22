// Checks a processed visit's timing against fixed landmarks: the corners, door frames and wall lines of the robot's
// lidar map. Read-only for the visit. Pictures and results go to a separate output folder.
//
// Process matches turns (X5 gyro against robot path). This check uses positions instead. For frames all along the
// route it asks: with the camera placed where the robot recording says it was dt seconds later, how well do the map's
// edges sit on the picture? The heading is left free, so gyro and robot-body tracking do not decide the answer.
// A correct visit peaks at dt = 0. A peak at +0.5 s means the pictures are shown 0.5 s too early on the route.
//
// Limit: at a steady speed a small timing error looks like a camera mounted further forward, so compare the fitted
// forward offset with other visits. Nothing here replaces a measured landmark on site.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { readTour } from '../workshop/lib/performance.mjs'
import { edgeYaw, edgeOverlay, gradients } from '../workshop/lib/edgealign.mjs'
import { ffBuffer, saveImage, wrap180 } from '../workshop/lib/util.mjs'

const W = 2048, H = 1024, D2R = Math.PI / 180

// Position and heading of the tour at a fractional frame. null outside the kept part.
export function poseAt(tour, frame) {
  if (frame < 0 || frame > tour.frames - 1) return null
  const a = Math.floor(frame), b = Math.min(tour.frames - 1, a + 1), u = frame - a
  const value = (i, k) => tour.rows[4 * i + k]
  const mix = k => value(a, k) + (value(b, k) - value(a, k)) * u
  const turn = wrap180((value(b, 2) - value(a, 2)) / 10) // the short way round
  return { x: mix(0) / 100, y: mix(1) / 100, heading: value(a, 2) / 10 + turn * u }
}

// Camera for the picture of `frame` if the robot had been where the track puts it dt seconds later.
export function cameraAt(tour, frame, dt = 0) {
  const p = poseAt(tour, frame + dt * tour.fps)
  if (!p) return null
  const c = tour.camera, h = p.heading * D2R
  return {
    x: p.x + c.dfwd * Math.cos(h) - c.dleft * Math.sin(h),
    y: p.y + c.dfwd * Math.sin(h) + c.dleft * Math.cos(h),
    z: c.cz,
    F: tour.rows[4 * frame + 3] / 10 + tour.rows[4 * frame + 2] / 10 + (c.dyaw || 0),
  }
}

// Offset with the best total score, refined between steps. curves: [{ dt, score }] in dt order.
export function peak(curve) {
  let b = 0
  for (let i = 1; i < curve.length; i++) if (curve[i].score > curve[b].score) b = i
  const atEdge = b === 0 || b === curve.length - 1
  let dt = curve[b].dt
  if (!atEdge) {
    const [p, q, r] = [curve[b - 1].score, curve[b].score, curve[b + 1].score], den = p - 2 * q + r
    if (den < 0) dt += (0.5 * (p - r) / den) * (curve[b + 1].dt - curve[b].dt)
  }
  const mean = curve.reduce((s, c) => s + c.score, 0) / curve.length
  return { dt: +dt.toFixed(3), sharp: +(curve[b].score / Math.max(1e-9, mean)).toFixed(4), atEdge }
}

// How far the robot travels within +-1 s of a frame. Positions say nothing about time while it stands still.
export function travel(tour, frame) {
  let sum = 0, last = null
  for (let f = Math.max(0, frame - tour.fps); f <= Math.min(tour.frames - 1, frame + tour.fps); f += 6) {
    const p = poseAt(tour, f)
    if (last) sum += Math.hypot(p.x - last.x, p.y - last.y)
    last = p
  }
  return sum
}

function seeded(n) {
  return () => {
    n = (n * 1664525 + 1013904223) % 4294967296
    return n / 4294967296
  }
}

function readCloud(file) {
  const raw = readFileSync(file)
  return Float32Array.from(new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2), v => v / 100)
}

function openVisit(session) {
  const data = join(session, 'viewer', 'data'), pano = join(session, 'viewer', 'media', 'pano_4k.mp4')
  const edges = join(data, 'edges.json')
  if (!existsSync(edges)) throw new Error('This visit has no edges.json. Process a copy of it first.')
  const tour = readTour(join(data, 'track.js')), lines = JSON.parse(readFileSync(edges, 'utf8')).lines
  const cloud = readCloud(join(data, 'cloud.bin'))
  // Seek to just before the frame: half a frame after it would skip the last one.
  const picture = f => {
    const gray = ffBuffer(['-ss', Math.max(0, (f - 0.3) / tour.fps).toFixed(4), '-i', pano, '-frames:v', '1',
      '-vf', `scale=${W}:${H}:flags=area,format=gray`, '-f', 'rawvideo'])
    if (gray.length !== W * H) throw new Error('Could not read frame ' + f + ' of ' + tour.id)
    return gray
  }
  return { tour, lines, cloud, picture }
}

const REACH = 13 // m, a little more than edgeYaw looks

// Score of every offset for some frames. Each frame needs only the cloud around it.
function curvesFor({ session, picks, offsets, maxDeg }) {
  const { tour, lines, cloud, picture } = openVisit(session)
  return picks.map(f => {
    const cams = offsets.map(dt => cameraAt(tour, f, dt)), near = []
    const pad = REACH + Math.max(...cams.map(c => Math.hypot(c.x - cams[0].x, c.y - cams[0].y)))
    for (let i = 0; i < cloud.length; i += 3)
      if (Math.hypot(cloud[i] - cams[0].x, cloud[i + 1] - cams[0].y) <= pad) near.push(cloud[i], cloud[i + 1], cloud[i + 2])
    const local = Float32Array.from(near), grad = gradients(picture(f), W, H)
    const curve = offsets.map((dt, i) => {
      const m = edgeYaw({ lines, cloud: local, frames: [{ f, grad, cam: cams[i] }], W, H, maxDeg })[0]
      return { dt, score: m.s1, edges: m.edges }
    })
    return { f, t: +(f / tour.fps).toFixed(2), ...peak(curve), curve }
  })
}

const inWorker = workerData => new Promise((done, fail) => {
  const w = new Worker(fileURLToPath(import.meta.url), { workerData })
  w.once('message', done)
  w.once('error', fail)
  w.once('exit', code => fail(new Error('Landmark worker stopped with code ' + code)))
})

export async function checkLandmarks(session, { out, range = 2, step = 0.1, count = 72, maxDeg = 6, workers = Math.max(2, Math.floor(availableParallelism() / 2)) } = {}) {
  const { tour, lines, cloud, picture } = openVisit(session)
  const margin = Math.ceil(range * tour.fps) + 1, offsets = []
  for (let k = -Math.round(range / step); k <= Math.round(range / step); k++) offsets.push(+(k * step).toFixed(3))
  const picks = []
  for (let i = 0; i < count; i++) {
    const f = Math.round(margin + (tour.frames - 1 - 2 * margin) * i / (count - 1))
    if (travel(tour, f) >= 0.5) picks.push(f)
  }
  const groups = Array.from({ length: Math.min(workers, picks.length) }, (_, k) => picks.filter((_, i) => i % workers === k))
  const found = await Promise.all(groups.map(g => inWorker({ session, picks: g, offsets, maxDeg })))
  const frames = found.flat().sort((a, b) => a.f - b.f).filter(r => r.curve.every(c => c.edges >= 150))
  // Single frames are noisy: a corridor looks alike from many places. The sum over many frames is what counts, and
  // drawing the frames again at random shows how far that sum can be trusted.
  const sum = list => peak(offsets.map((dt, i) => ({ dt, score: list.reduce((s, r) => s + r.curve[i].score, 0) / list.length })))
  const total = list => {
    if (list.length < 6) return null
    const random = seeded(1), again = []
    for (let k = 0; k < 400; k++) again.push(sum(list.map(() => list[Math.floor(random() * list.length)])).dt)
    again.sort((a, b) => a - b)
    return { frames: list.length, ...sum(list), low: again[20], high: again[379] }
  }
  const third = tour.frames / 3, part = k => total(frames.filter(r => Math.floor(r.f / third) === k))
  const result = { session: tour.id, frames: tour.frames, fps: tour.fps, camera: tour.camera, whole: total(frames),
    start: part(0), middle: part(1), end: part(2), perFrame: frames.map(({ f, t, dt, sharp, atEdge }) => ({ f, t, dt, sharp, atEdge })) }
  if (out) {
    mkdirSync(out, { recursive: true })
    const turn = biggestTurn(tour)
    for (const [name, f] of [['first', 0], ['turn', turn], ['last', tour.frames - 1]]) {
      const gray = picture(f)
      saveImage(join(out, `${name}_${f}.jpg`), W, H, edgeOverlay(gray, W, H, lines, cloud, cameraAt(tour, f), [40, 220, 40]), 3)
    }
    result.pictures = { first: 0, turn, last: tour.frames - 1 }
    writeFileSync(join(out, 'landmarks.json'), JSON.stringify(result, null, 1))
  }
  return result
}

// Middle of the largest turn within 3 s, away from both ends.
export function biggestTurn(tour) {
  const w = Math.round(1.5 * tour.fps), h = i => tour.rows[4 * i + 2] / 10
  let best = Math.floor(tour.frames / 2), most = -1
  for (let f = 3 * w; f < tour.frames - 3 * w; f++) {
    const d = Math.abs(wrap180(h(f + w) - h(f - w)))
    if (d > most) { most = d; best = f }
  }
  return best
}

if (!isMainThread) parentPort.postMessage(curvesFor(workerData))
else if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [session, out] = process.argv.slice(2)
    if (!session || !out) throw new Error('Usage: node tools/check-landmarks.mjs SESSION_COPY OUTPUT_FOLDER')
    const r = await checkLandmarks(resolve(session), { out: resolve(out) })
    const show = (name, p) => console.log(p ? `${name}: ${p.dt >= 0 ? '+' : ''}${p.dt.toFixed(2)} s (90% of resamples ${p.low.toFixed(2)} to ${p.high.toFixed(2)}), ${p.frames} frames${p.atEdge ? ' (at the search limit, not a result)' : ''}` : `${name}: no usable frames`)
    show('Whole route', r.whole); show('First third', r.start); show('Middle third', r.middle); show('Last third', r.end)
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
