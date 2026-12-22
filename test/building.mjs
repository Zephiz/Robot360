// A made-up building with known sizes, seen the way Robot360 sees a real one: a robot map (floor plan and lidar cloud)
// in its own frame, and 360 visits rendered from the same walls. For checks and benchmarks. Nothing here is a real site.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packForViewer } from '../workshop/lib/calib.mjs'
import { edgesDoc, findEdges } from '../workshop/lib/edges.mjs'
import { movePoint } from '../workshop/lib/mapframe.mjs'
import { saveImage } from '../workshop/lib/util.mjs'

export const CEILING = 2.6
export const CRACK = [5.5, 6, 1.5] // on the north wall of the first room
// upright walls [x0, y0, x1, y1, colour, bottom, top] and flat faces, in building metres
const WALLS = [
  [0, 0, 24, 0, [196, 188, 170]],
  [24, 0, 24, 12, [150, 170, 190]],
  [0, 0, 0, 12, [170, 190, 160]],
  [0, 12, 24, 12, [186, 172, 190]],
  // the partition at x = 8, with a 0.90 m door (head 2.10 m)
  [8, 0, 8, 2.55, [205, 160, 120]],
  [8, 3.45, 8, 12, [205, 160, 120]],
  [8, 2.55, 8, 3.45, [120, 90, 70], 2.1, CEILING],
  // the first room's north wall, then a 1.80 m opening up to the ceiling at x = 14
  [0, 6, 8, 6, [214, 205, 188]],
  [14, 0, 14, 2.1, [140, 180, 175]],
  [14, 3.9, 14, 12, [140, 180, 175]],
  // a crate 1.2 x 0.8 x 0.9 m
  [18, 4.5, 19.2, 4.5, [225, 150, 60], 0, 0.9],
  [18, 5.3, 19.2, 5.3, [225, 150, 60], 0, 0.9],
  [18, 4.5, 18, 5.3, [200, 130, 50], 0, 0.9],
  [19.2, 4.5, 19.2, 5.3, [200, 130, 50], 0, 0.9],
].map(([x0, y0, x1, y1, colour, bottom = 0, top = CEILING]) => ({
  x0,
  y0,
  x1,
  y1,
  colour,
  bottom,
  top,
}))
const FLATS = [
  { x0: 0, y0: 0, x1: 24, y1: 12, z: 0, colour: [120, 122, 126] },
  { x0: 0, y0: 0, x1: 24, y1: 12, z: CEILING, colour: [235, 235, 230] },
  { x0: 18, y0: 4.5, x1: 19.2, y1: 5.3, z: 0.9, colour: [240, 175, 90] },
]
// Lengths a person could tape, with the two ends of each.
export const LENGTHS = [
  { name: 'Door width', length: 0.9, a: [8, 2.55, 1.2], b: [8, 3.45, 1.2], from: [5.6, 3] },
  { name: 'Door height', length: 2.1, a: [8, 2.55, 0], b: [8, 2.55, 2.1], from: [5.6, 3] },
  {
    name: 'First room, wall to wall',
    length: 6,
    a: [4.5, 0, 1.2],
    b: [4.5, 6, 1.2],
    from: [4.5, 3],
  },
  { name: 'Floor to ceiling', length: 2.6, a: [3, 6, 0], b: [3, 6, 2.6], from: [4.5, 3] },
  { name: 'Partition to opening', length: 6, a: [8, 4.5, 1.4], b: [14, 4.5, 1.4], from: [11, 3] },
  { name: 'Opening width', length: 1.8, a: [14, 2.1, 1.2], b: [14, 3.9, 1.2], from: [11, 3] },
  { name: 'Crate length', length: 1.2, a: [18, 4.5, 0.9], b: [19.2, 4.5, 0.9], from: [18, 3] },
  { name: 'Crate height', length: 0.9, a: [18, 4.5, 0], b: [18, 4.5, 0.9], from: [18, 3] },
  {
    name: 'Long wall',
    length: 10,
    a: [14, 12, 1.5],
    b: [24, 12, 1.5],
    from: [18, 3],
    hidden: true,
  },
]

export function random(seed = 1) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
// Lidar points over every surface: `spacing` m apart, with range noise of `noise` m. tiles: copies side by side, to
// make a larger site.
export function lidar({ spacing = 0.02, noise = 0.01, tiles = 1, seed = 1 } = {}) {
  const next = random(seed),
    normal = () => Math.sqrt(-2 * Math.log(next() || 1e-12)) * Math.cos(2 * Math.PI * next())
  const faces = [
    ...WALLS.map((w) => {
      const L = Math.hypot(w.x1 - w.x0, w.y1 - w.y0)
      return {
        o: [w.x0, w.y0, w.bottom],
        u: [(w.x1 - w.x0) / L, (w.y1 - w.y0) / L, 0],
        v: [0, 0, 1],
        L,
        H: w.top - w.bottom,
      }
    }),
    ...FLATS.map((f) => ({
      o: [f.x0, f.y0, f.z],
      u: [1, 0, 0],
      v: [0, 1, 0],
      L: f.x1 - f.x0,
      H: f.y1 - f.y0,
    })),
  ]
  const counts = faces.map((f) => Math.round((f.L * f.H) / spacing ** 2)),
    xyz = new Float32Array(counts.reduce((a, b) => a + b, 0) * tiles * 3)
  let k = 0
  for (let tile = 0; tile < tiles; tile++)
    faces.forEach((f, i) => {
      const n = [
        f.u[1] * f.v[2] - f.u[2] * f.v[1],
        f.u[2] * f.v[0] - f.u[0] * f.v[2],
        f.u[0] * f.v[1] - f.u[1] * f.v[0],
      ]
      for (let j = 0; j < counts[i]; j++) {
        const a = next() * f.L,
          b = next() * f.H,
          e = noise * normal()
        for (let d = 0; d < 3; d++)
          xyz[k++] = f.o[d] + a * f.u[d] + b * f.v[d] + e * n[d] + (d === 1 ? tile * 12 : 0)
      }
    })
  return xyz
}
function movedCloud(xyz, frame) {
  const out = new Float32Array(xyz.length)
  for (let i = 0; i < xyz.length; i += 3)
    out.set(movePoint(frame, [xyz[i], xyz[i + 1], xyz[i + 2]]), i)
  return out
}
// The robot's floor plan of the building in a map's frame: black walls, white floor, grey outside.
export function plan(frame, res = 0.05) {
  const corners = [
    [0, 0],
    [24, 0],
    [24, 12],
    [0, 12],
  ].map((p) => movePoint(frame, p))
  const x0 = Math.floor(Math.min(...corners.map((p) => p[0]))) - 1,
    y0 = Math.floor(Math.min(...corners.map((p) => p[1]))) - 1,
    w = Math.ceil((Math.max(...corners.map((p) => p[0])) + 1 - x0) / res),
    h = Math.ceil((Math.max(...corners.map((p) => p[1])) + 1 - y0) / res)
  const px = Buffer.alloc(w * h, 205),
    set = (p, v) => {
      const [x, y] = movePoint(frame, p)
      px[(h - 1 - Math.floor((y - y0) / res)) * w + Math.floor((x - x0) / res)] = v
    }
  for (let x = 0; x < 24; x += res / 2) for (let y = 0; y < 12; y += res / 2) set([x, y], 254)
  for (const wall of WALLS) {
    if (wall.bottom > 1) continue
    const L = Math.hypot(wall.x1 - wall.x0, wall.y1 - wall.y0)
    for (let s = 0; s <= L; s += res / 3)
      set([wall.x0 + ((wall.x1 - wall.x0) * s) / L, wall.y0 + ((wall.y1 - wall.y0) * s) / L], 0)
  }
  return { w, h, res, origin: [x0, y0], px }
}
// The first surface from `eye` along the unit direction: its distance, colour and place on that surface.
export function firstHit(eye, [ux, uy, uz], cracked) {
  let best = Infinity,
    colour = null,
    a = 0,
    b = 0
  for (const w of WALLS) {
    const across = w.x0 === w.x1,
      t = across ? (w.x0 - eye[0]) / ux : (w.y0 - eye[1]) / uy
    if (!(t > 0.01 && t < best)) continue
    const s = across ? eye[1] + t * uy : eye[0] + t * ux,
      z = eye[2] + t * uz
    if (s < (across ? w.y0 : w.x0) || s > (across ? w.y1 : w.x1) || z < w.bottom || z > w.top)
      continue
    ;[best, colour, a, b] = [t, w.colour, s, z]
    const crack =
      cracked &&
      w.y0 === 6 &&
      w.y1 === 6 &&
      Math.abs(z - CRACK[2]) < 0.3 &&
      Math.abs(s - CRACK[0] - 0.05 * Math.sin(z * 25)) < 0.03
    if (crack) colour = [150, 20, 20]
  }
  for (const f of FLATS) {
    const t = (f.z - eye[2]) / uz
    if (!(t > 0.01 && t < best)) continue
    const x = eye[0] + t * ux,
      y = eye[1] + t * uy
    if (x < f.x0 || x > f.x1 || y < f.y0 || y > f.y1) continue
    ;[best, colour, a, b] = [t, f.colour, x, y]
  }
  return { best, colour, a, b }
}
// What a camera at `eye` (building) sees all round. K: building direction in the middle of the picture, in degrees.
function render(eye, K, W, H, cracked) {
  const out = Buffer.alloc(W * H * 3),
    D = Math.PI / 180
  for (let v = 0; v < H; v++) {
    const lat = (0.5 - (v + 0.5) / H) * Math.PI,
      uz = Math.sin(lat),
      flat = Math.cos(lat)
    for (let u = 0; u < W; u++) {
      const az = K * D - ((u + 0.5) / W - 0.5) * 2 * Math.PI,
        ux = Math.cos(az) * flat,
        uy = Math.sin(az) * flat
      const { best, colour, a, b } = firstHit(eye, [ux, uy, uz], cracked)
      const joint = (a * 2) % 1 < 0.02 || (b * 2) % 1 < 0.02,
        shade = (joint ? 0.82 : 1) * Math.max(0.55, 1 - best / 40),
        i = (v * W + u) * 3
      for (let k = 0; k < 3; k++) out[i + k] = colour ? colour[k] * shade : 0
    }
  }
  return out
}
export const CAMERA = 1.2 // m above the floor
// A processed visit on a map: stands still at every stop (building x, y), so each stop is one picture.
export async function visit(
  dir,
  { id, frame, map, stops, cloud, day, W = 1024, H = 512, hold = 25, cracked = true },
) {
  const viewer = join(dir, id, 'viewer'),
    data = join(viewer, 'data')
  mkdirSync(data, { recursive: true })
  mkdirSync(join(viewer, 'media'), { recursive: true })
  const ff = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      `${W}x${H}`,
      '-r',
      '10',
      '-i',
      '-',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-g',
      '10',
      '-pix_fmt',
      'yuv420p',
      join(viewer, 'media', 'pano_4k.mp4'),
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  )
  const closed = once(ff, 'close'),
    rows = []
  for (const [x, y] of stops) {
    const picture = render([x, y, CAMERA], 0, W, H, cracked),
      p = movePoint(frame, [x, y])
    for (let i = 0; i < hold; i++) {
      rows.push(Math.round(p[0] * 100), Math.round(p[1] * 100), Math.round(frame.theta * 10), 0)
      if (!ff.stdin.write(picture)) await once(ff.stdin, 'drain')
    }
  }
  ff.stdin.end()
  const [code] = await closed
  if (code) throw new Error('ffmpeg failed')
  const g = plan(frame),
    frames = stops.length * hold
  saveImage(join(data, 'occ_grid.png'), g.w, g.h, g.px, 1)
  const packed = packForViewer(
    movedCloud(cloud, frame),
    stops.map((p) => movePoint(frame, p)),
    45,
    0.03,
  )
  writeFileSync(join(data, 'cloud.bin'), Buffer.from(packed.data.buffer))
  // the edges the ruler snaps to, as processing writes them
  const heights = { floorZ: frame.dz, ceilZ: CEILING + frame.dz }
  writeFileSync(
    join(data, 'edges.json'),
    JSON.stringify(edgesDoc(findEdges(packed.data, heights), heights)),
  )
  const tour = {
    ...{
      id,
      title: id,
      kind: 'Route',
      fps: 10,
      frames,
      duration: frames / 10,
      video: 'media/pano_4k.mp4',
      controller: null,
      rear: null,
    },
    map: { png: 'data/occ_grid.png', res: g.res, origin: g.origin, w: g.w, h: g.h },
    ...{
      rows,
      keyframes: [{ k: 0, t: 0, x: rows[0] / 100, y: rows[1] / 100, yaw: frame.theta }],
      thumbs: null,
      robotOffset: 0,
      cloud: 'data/cloud.bin',
      edges: 'data/edges.json',
      notes: { synthetic: true },
    },
    events: stops.map((_, i) => ({
      t: (i + 0.4) * (hold / 10),
      label: `Task point ${i + 1} reached`,
    })),
    camera: {
      cz: CAMERA + frame.dz,
      dfwd: 0,
      dleft: 0,
      dyaw: 0,
      floorZ: frame.dz,
      ceilZ: CEILING + frame.dz,
    },
    cloudInfo: { map, grid: 0.03, points: packed.data.length / 3 },
  }
  writeFileSync(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify(tour) + ';\n')
  writeFileSync(
    join(data, 'viewer.json'),
    JSON.stringify({ id, title: id, width: W, height: H, fps: 10 }),
  )
  writeFileSync(
    join(dir, id, 'session.json'),
    JSON.stringify({
      name: id,
      site: 'demo',
      floor: 'L1',
      route: 'loop',
      start: day + 'T10:00:00',
      inputs: {}, // as the Wizard writes it. Process names the map under "processed"
      processed: { viewer: 'viewer', inputs: { map: '/maps/' + map } },
    }),
  )
  return { viewer, data, tour, packed }
}
