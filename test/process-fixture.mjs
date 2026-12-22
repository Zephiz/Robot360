// A made-up room, robot walk and X5 recording, complete enough for the real Process to run on it.
// The camera, gyro, path and lidar all describe the same walk, so timing and fitting have a right answer.
import { mkdirSync, writeFileSync, appendFileSync, openSync, writeSync, closeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { x5Settings, x5Trailer } from './x5-trailer.mjs'

const FPS = 15
const WIDTH = 640
const HEIGHT = 320
const GYRO_LAG = 0.25 // s, X5 gyro clock ahead of its picture
const FLOOR = -0.6
const CEILING = 2.4
const CAMERA = 0.6 // lidar height of the X5
const ROOM = [-7, -5, FLOOR, 7, 5, CEILING]
const BOXES = [
  [-1.2, -0.8, FLOOR, 1.0, 0.7, CEILING],
  [-6.9, 2.2, FLOOR, -6.2, 3.8, 1.2],
  [5.6, -4.9, FLOOR, 6.9, -3.4, 0.9],
  [2.0, 4.3, FLOOR, 3.1, 4.95, 1.6],
]
export const START = Date.UTC(2026, 0, 5, 10, 0, 0) / 1000

// [seconds, x, y, heading in degrees]. Straight lines in between.
const WALK = [
  [0, -4, -3, 0],
  [3, -4, -3, 0],
  [5, -4, -3, 100],
  [7, -4, -3, 0],
  [8, -4, -3, 0],
  [15, 4, -3, 0],
  [16.5, 4, -3, 90],
  [21, 4, 3, 90],
  [22.5, 4, 3, 180],
  [29, -4, 3, 180],
  [30.5, -4, 3, 270],
  [35, -4, -2.6, 270],
  [36.5, -4, -2.6, 270],
  [38.5, -4, -2.6, 370],
  [40.5, -4, -2.6, 270],
  [44, -4, -2.6, 270],
]
export const LENGTH = WALK.at(-1)[0]
const STOPS = [8, 21, 35.5]

export function poseAt(time) {
  const t = Math.max(0, Math.min(LENGTH, time))
  const i = Math.max(
    1,
    WALK.findIndex((p) => p[0] >= t),
  )
  const a = WALK[i - 1]
  const b = WALK[i]
  const u = (t - a[0]) / (b[0] - a[0])
  return {
    x: a[1] + (b[1] - a[1]) * u,
    y: a[2] + (b[2] - a[2]) * u,
    yaw: a[3] + (b[3] - a[3]) * u,
    rate: (b[3] - a[3]) / (b[0] - a[0]),
    walking: a[1] !== b[1] || a[2] !== b[2],
  }
}

function noise(seed) {
  let s = seed
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff
    return s / 0x7fffffff - 0.5
  }
}

// Shade for a wall point: a different grey for each face with a coarse pattern, so edges and movement are visible.
function shade(box, axis, x, y, z) {
  const u = axis === 0 ? y : x
  const v = axis === 2 ? y : z
  const tile = (Math.floor(u * 1.3 + 50) + Math.floor(v * 1.3 + 50)) & 1
  return 60 + box * 31 + axis * 22 + tile * 18
}

function ray(px, py, dx, dy, dz) {
  let best = Infinity
  let value = 0
  for (let k = 0; k <= BOXES.length; k++) {
    const b = k ? BOXES[k - 1] : ROOM
    let near = -Infinity
    let far = Infinity
    let nearAxis = 0
    let farAxis = 0
    for (let axis = 0; axis < 3; axis++) {
      const o = axis === 0 ? px : axis === 1 ? py : CAMERA
      const d = (axis === 0 ? dx : axis === 1 ? dy : dz) || 1e-9
      let t0 = (b[axis] - o) / d
      let t1 = (b[axis + 3] - o) / d
      if (t0 > t1) [t0, t1] = [t1, t0]
      if (t0 > near) {
        near = t0
        nearAxis = axis
      }
      if (t1 < far) {
        far = t1
        farAxis = axis
      }
    }
    const inside = k === 0
    const t = inside ? far : near
    if (t < best && (inside || (near <= far && near > 0))) {
      best = t
      value = shade(k, inside ? farAxis : nearAxis, px + dx * t, py + dy * t, CAMERA + dz * t)
    }
  }
  return value
}

// The picture holds still in the building, as the Insta360 stitch does. The robot body turns at the bottom.
async function panorama(file, sound) {
  const child = spawn(
    'ffmpeg',
    [
      ...['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'gray'],
      ...['-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', '-', '-i', sound],
      ...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-threads', '1'],
      ...['-pix_fmt', 'yuv420p', '-color_range', 'tv', '-c:a', 'aac', '-shortest'],
      ...['-fflags', '+bitexact', '-flags', '+bitexact', file],
    ],
    { stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true },
  )
  const done = once(child, 'close')
  const rays = new Float64Array(WIDTH * HEIGHT * 3)
  for (let v = 0, o = 0; v < HEIGHT; v++) {
    const el = (0.5 - (v + 0.5) / HEIGHT) * Math.PI
    for (let u = 0; u < WIDTH; u++) {
      const az = -((u + 0.5) / WIDTH - 0.5) * 2 * Math.PI
      rays[o++] = Math.cos(el) * Math.cos(az)
      rays[o++] = Math.cos(el) * Math.sin(az)
      rays[o++] = Math.sin(el)
    }
  }
  const bodyTop = Math.round(HEIGHT * 0.8)
  let still
  for (let n = 0; n < Math.round((LENGTH - 1) * FPS); n++) {
    const p = poseAt(n / FPS + GYRO_LAG)
    const key = `${p.x},${p.y}`
    let frame
    if (still?.key === key) frame = Buffer.from(still.frame)
    else {
      frame = Buffer.alloc(WIDTH * HEIGHT)
      for (let i = 0; i < bodyTop * WIDTH; i++)
        frame[i] = ray(p.x, p.y, rays[3 * i], rays[3 * i + 1], rays[3 * i + 2])
      still = { key, frame: Buffer.from(frame) }
    }
    for (let v = bodyTop; v < HEIGHT; v++)
      for (let u = 0; u < WIDTH; u++) {
        // Longitude from the robot's own forward direction. An uneven body has one best rotation.
        const lon = (u / WIDTH) * 360 - 180 + p.yaw
        const a = (lon * Math.PI) / 180
        frame[v * WIDTH + u] =
          120 + 45 * Math.sin(a) + 30 * Math.sin(3 * a + 1) + (((v - bodyTop) >> 3) & 1) * 20
      }
    if (!child.stdin.write(frame)) await once(child.stdin, 'drain')
  }
  child.stdin.end()
  const [code] = await done
  if (code) throw new Error('Could not make the synthetic 360 video')
}

// 1 kHz motion samples and frame times, in the trailer an X5 writes after the video.
// later: seconds added to the clock, for a part that was recorded after a stop.
function motionTrailer(file, { from = 0, to = 0, index, later = 0 } = {}) {
  const random = noise(7)
  const count = LENGTH * 1000
  const motion = Buffer.alloc(count * 20)
  const zero = 5_000_000 + later * 1e6
  for (let i = 0; i < count; i++) {
    const p = poseAt(i / 1000)
    const o = i * 20
    motion.writeBigUInt64LE(BigInt(zero + i * 1000), o)
    const shake = p.walking || p.rate ? 900 * random() : 6 * random()
    const accel = [0, 0, -8192 + shake]
    const gyro = [0, 0, -p.rate * 16.4 + 4 * random()]
    for (let k = 0; k < 3; k++) {
      motion.writeUInt16LE(Math.round(accel[k]) + 0x8000, o + 8 + 2 * k)
      motion.writeUInt16LE(Math.round(gyro[k]) + 0x8000, o + 14 + 2 * k)
    }
  }
  const frames = Buffer.alloc((LENGTH - 1) * FPS * 16)
  for (let i = 0; i < frames.length / 16; i++)
    frames.writeBigUInt64LE(BigInt(zero + Math.round((i * 1e6) / FPS)), i * 16)
  // Of a recording split into files, this one holds video frames from..to. Its times start with its first picture.
  const time = (n) => Math.round((n / FPS + GYRO_LAG) * FPS),
    f0 = from ? time(from) : 0,
    f1 = Math.min(frames.length / 16, to ? time(to) : Infinity),
    m0 = Math.round((f0 / FPS) * 1000),
    m1 = to ? Math.round((f1 / FPS) * 1000) : count
  const records = [
    [4, frames.subarray(f0 * 16, f1 * 16)],
    [3, motion.subarray(m0 * 20, m1 * 20)],
  ]
  if (index !== undefined)
    records.push([
      1,
      x5Settings({
        first: zero + (from / FPS + GYRO_LAG) * 1e6,
        index,
        ...(later ? { group: 'later' } : {}),
      }),
    ])
  appendFileSync(file, x5Trailer(records))
}

function lidar(file) {
  const points = []
  const random = noise(11)
  const step = 0.05
  const surface = (b, axis, side) => {
    const [u, v] = [0, 1, 2].filter((k) => k !== axis)
    for (let p = b[u]; p <= b[u + 3]; p += step)
      for (let q = b[v]; q <= b[v + 3]; q += step) {
        const at = [0, 0, 0]
        at[axis] = b[axis + side * 3] + random() * 0.01
        at[u] = p + random() * 0.02
        at[v] = q + random() * 0.02
        points.push(...at, 80)
      }
  }
  for (const box of [ROOM, ...BOXES])
    for (const axis of [0, 1, 2]) for (const side of [0, 1]) surface(box, axis, side)
  const n = points.length / 4
  const header = `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH ${n}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${n}\nDATA binary\n`
  writeFileSync(
    file,
    Buffer.concat([Buffer.from(header), Buffer.from(Float32Array.from(points).buffer)]),
  )
}

function floorPlan(dir) {
  const res = 0.05
  const w = Math.round(15 / res)
  const h = Math.round(11 / res)
  const cells = Buffer.alloc(w * h, 205)
  for (let v = 0; v < h; v++)
    for (let u = 0; u < w; u++) {
      const x = -7.5 + (u + 0.5) * res
      const y = -5.5 + (h - v - 0.5) * res
      const within = (b, pad) =>
        x > b[0] - pad && x < b[3] + pad && y > b[1] - pad && y < b[4] + pad
      if (within(ROOM, 0.05)) cells[v * w + u] = within(ROOM, 0) ? 254 : 0
      if (BOXES.some((b) => within(b, 0))) cells[v * w + u] = 0
    }
  writeFileSync(
    join(dir, 'occ_grid.pgm'),
    Buffer.concat([Buffer.from(`P5\n${w} ${h}\n255\n`), cells]),
  )
  writeFileSync(
    join(dir, 'occ_grid.yaml'),
    `image: occ_grid.pgm\nresolution: ${res}\norigin: [-7.5, -5.5, 0.0]\n`,
  )
}

function mapFolder(dir) {
  mkdirSync(join(dir, '.sessions/session_0'), { recursive: true })
  floorPlan(dir)
  lidar(join(dir, 'full_cloud.pcd'))
  const rows = []
  for (let t = 0.5; t < LENGTH - 1.5; t += 0.7) {
    const p = poseAt(t)
    const half = (p.yaw * Math.PI) / 360
    rows.push(
      [START + t, p.x, p.y, 0, 0, 0, Math.sin(half), Math.cos(half)]
        .map((v) => v.toFixed(6))
        .join(' '),
    )
  }
  writeFileSync(join(dir, '.sessions/session_0/poses.txt'), rows.join('\n') + '\n')
}

// ros2 bag with the localised pose at 10 Hz, as recorded on the robot. from..to: s; later: added to its clock.
async function robotRecording(file, { from = 0, to = LENGTH, later = 0 } = {}) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE topics(id INTEGER, name TEXT)')
  db.exec('CREATE TABLE messages(id INTEGER, topic_id INTEGER, timestamp INTEGER, data BLOB)')
  db.exec("INSERT INTO topics VALUES (1, '/ODOM')")
  const insert = db.prepare('INSERT INTO messages VALUES (?, 1, ?, ?)')
  db.exec('BEGIN')
  for (let i = Math.round(from * 10); i < Math.round(to * 10); i++) {
    const p = poseAt(i / 10)
    const half = (p.yaw * Math.PI) / 360
    const text = (b, o, s) => {
      b.writeUInt32LE(s.length + 1, o)
      b.write(s, o + 4)
    }
    const b = Buffer.alloc(4 + 88)
    b.writeInt32LE(START + later + Math.floor(i / 10), 4)
    b.writeUInt32LE((i % 10) * 1e8, 8)
    text(b, 12, 'map') // body offsets 8 to 16
    text(b, 20, 'base_link') // body offsets 16 to 30, then padding to 32
    for (const [k, v] of [p.x, p.y, 0, 0, 0, Math.sin(half), Math.cos(half)].entries())
      b.writeDoubleLE(v, 36 + 8 * k)
    insert.run(i, i, b)
  }
  db.exec('COMMIT')
  db.close()
}

function navigationLog(file) {
  const at = (t) => new Date((START + t) * 1000).toISOString().replace('T', ' ').slice(0, 23)
  const line = (t, point, status, error = null) =>
    JSON.stringify({ ev: 'nav', t: START + t, rt: at(t), point, status, error, errorName: error })
  writeFileSync(
    file,
    [
      line(1, 0, 0),
      line(3, 1, 3),
      line(STOPS[0], 2, 3),
      line(STOPS[1], 3, 3),
      line(STOPS[2], 3, 4, '0x2300'),
    ].join('\n') + '\n',
  )
}

// A crop of the 360 picture. It moves when the 360 picture moves, starting `early` seconds before it.
function robotCamera(source, file, early, from = 0, to = LENGTH) {
  const args = ['-v', 'error', '-y', ...(from ? ['-ss', String(from)] : []), '-i', source]
  args.push(...(to < LENGTH ? ['-t', String(to - from + early)] : []), '-an', '-vf')
  args.push(
    `crop=${WIDTH / 2}:${HEIGHT / 2}:80:80,scale=160:120,tpad=start_duration=${early}:start_mode=clone`,
  )
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-threads', '1', '-fflags', '+bitexact', file)
  execFileSync('ffmpeg', args, { windowsHide: true })
}

/**
 * kind 'mapping': the path comes from the map. kind 'route': from the robot's recording, cut to the route.
 * split: the time (s) at which the X5 went on in a second file, or 0 for one file.
 * stop: the route was stopped at `split` and continued this many seconds later, with new recordings.
 * cameras: 'none', 'app' (phone recording, matched by picture) or 'robot' (front and rear with robot times).
 */
export async function processFixture(
  root,
  name,
  { kind = 'mapping', cameras = 'none', split = 0, stop = 0 } = {},
) {
  const dir = join(root, name)
  const clip = '20260105_100000'
  let run
  for (const sub of ['robot', 'x5', 'export', 'frontcam', 'rearcam'])
    mkdirSync(join(dir, sub), { recursive: true })
  mapFolder(join(dir, 'robot/map-20260105-095000'))
  const sound = join(root, name + '.wav')
  const random = noise(3)
  const rate = 8000
  const samples = new Int16Array(rate * LENGTH)
  for (let i = 0; i < samples.length; i++)
    samples[i] = 9000 * random() * (0.3 + Math.abs(Math.sin(((i / rate) * (i / rate)) / 3)))
  const wav = openSync(sound, 'w')
  const head = Buffer.alloc(44)
  head.write('RIFF', 0)
  head.writeUInt32LE(36 + samples.byteLength, 4)
  head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16)
  head.writeUInt16LE(1, 20)
  head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24)
  head.writeUInt32LE(rate * 2, 28)
  head.writeUInt16LE(2, 32)
  head.writeUInt16LE(16, 34)
  head.write('data', 36)
  head.writeUInt32LE(samples.byteLength, 40)
  writeSync(wav, head)
  writeSync(wav, Buffer.from(samples.buffer))
  closeSync(wav)
  const pano = join(dir, 'export', name + '_360.mp4')
  await panorama(pano, sound)
  const x5File = (n, preview) =>
    join(dir, 'x5', preview ? `LRV_${clip}_01_00${n}.lrv` : `VID_${clip}_00_00${n}.insv`)
  const small = (file, from = 0, to = LENGTH) =>
    execFileSync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        ...(from ? ['-ss', String(from)] : []),
        '-i',
        pano,
        ...(to < LENGTH ? ['-t', String(to - from)] : []),
        '-vf',
        'scale=320:160',
        '-threads',
        '1',
        '-c:a',
        'copy',
        '-f',
        'mp4',
        file,
      ],
      { windowsHide: true },
    )
  if (split) {
    const at = split * FPS
    for (const preview of [false, true]) {
      small(x5File(1, preview), 0, split)
      small(x5File(2, preview), split)
    }
    motionTrailer(x5File(1), { to: at, index: 0 })
    motionTrailer(x5File(2), { from: at, index: stop ? 0 : 1, later: stop })
  } else {
    small(x5File(1))
    small(x5File(1, true))
    motionTrailer(x5File(1))
  }
  if (stop) {
    // the robot's recordings start a little before the video of their part and end a little after it
    const at = split + GYRO_LAG,
      parts = [
        { part: 1, from: 0, to: at + 1, later: 0 },
        { part: 2, from: at - 1, to: LENGTH, later: stop },
      ],
      files = []
    for (const p of parts) {
      p.bag = `run_part${p.part}`
      p.cams = []
      mkdirSync(join(dir, 'robot', p.bag))
      await robotRecording(join(dir, 'robot', p.bag, p.bag + '_0.db3'), p)
      for (const [camera, early] of [
        ['front', 2],
        ['rear', 1],
      ]) {
        const file = `${camera}_part${p.part}.mkv`,
          from = p.part === 1 ? 0 : p.from - GYRO_LAG,
          to = p.part === 1 ? p.to - GYRO_LAG : LENGTH
        robotCamera(pano, join(dir, camera + 'cam', file), p.part === 1 ? early : 0, from, to)
        files.push({
          file,
          first_frame_epoch: START + stop * (p.part - 1) + GYRO_LAG + from - (from ? 0 : early),
        })
        p.cams.push(file)
      }
    }
    writeFileSync(join(dir, 'robot/cams.json'), JSON.stringify({ files }))
    run = {
      parts: parts.map(({ part, bag, cams }) => ({ part, bag, cams })),
      x5Files: [1, 2].map((part) => ({ name: basename(x5File(part)), part, complete: true })),
    }
  } else if (kind === 'route') {
    mkdirSync(join(dir, 'robot/run'))
    await robotRecording(join(dir, 'robot/run/run_0.db3'))
    navigationLog(join(dir, 'robot/navstate.jsonl'))
  }
  if (cameras === 'app') robotCamera(pano, join(dir, 'frontcam/2026-01-05-09-59-56.mp4'), 4)
  if (cameras === 'robot' && !stop) {
    robotCamera(pano, join(dir, 'frontcam/front.mkv'), 2)
    robotCamera(pano, join(dir, 'rearcam/rear.mkv'), 1)
    // Picture frame 0 is robot time START + GYRO_LAG.
    writeFileSync(
      join(dir, 'robot/cams.json'),
      JSON.stringify({
        files: [
          { file: 'front.mkv', first_frame_epoch: START + GYRO_LAG - 2 },
          { file: 'rear.mkv', first_frame_epoch: START + GYRO_LAG - 1 },
        ],
      }),
    )
  }
  writeFileSync(
    join(dir, 'session.json'),
    JSON.stringify({
      name,
      site: 'training',
      floor: 'L1',
      route: 'loop',
      start: '2026-01-05T10:00:00',
      ...(run ? { run } : {}),
    }),
  )
  return dir
}
