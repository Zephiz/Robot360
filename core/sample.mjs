// A metre-scale synthetic service bay. The world stays aligned to the panorama.
// Positive image longitude looks right, towards decreasing world azimuth.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFile, rm, mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'
import { ingest } from './store.mjs'
const w = 1280,
  h = w / 2,
  fps = 10
const steel = 0x294453,
  teal = 0x167f82,
  amber = 0xf5b339,
  white = 0xf0f3ef
function shade(x, y, z, plane, later) {
  const bay = x % 3,
    panel = y % 2
  if (plane === 0) {
    if (z > 1) {
      if (bay < 0.16 || panel < 0.08) return steel
      if (panel > 0.64 && panel < 1.34 && bay > 0.42 && bay < 2.57) return 0xfaffff
      return bay % 0.34 < 0.04 ? 0x8da7b2 : 0xc7d7d9
    }
    if (x % 0.99 < 0.013 || y % 0.99 < 0.013) return 0x74858c
    if ((Math.abs(y - 2.3) < 0.06 || Math.abs(y - 5.7) < 0.06) && x < 16) return amber
    if (y < 2.14 || y > 5.86) return bay < 0.1 ? white : 0x425966
    const a = Math.abs(y - 4)
    if (a < 0.45 && Math.abs(bay - 1.7 + a) < 0.13) return white
    return 0x97a8ad
  }
  if (plane === 1) {
    if (bay < 0.18 || z < 0.19) return steel
    if (z > 3.6) return z > 3.9 ? 0xa7bfc5 : steel
    if (y > 4) {
      if (z < 0.8) return teal
      if (z < 0.87 || bay % 1.5 < 0.07 || Math.abs(z - 2.85) < 0.04) return steel
      if (z < 1.1 + (((x * 17) | 0) % 5) * 0.14) return ((x * 17) | 0) % 2 ? 0x87adbe : 0x6c919d
      return z > 2.5 ? 0xbbe6f7 : 0xe2f2f7
    }
    if (z > 3.1) return amber
    if (z > 2.68) return steel
    if (z % 0.9 < 0.12 || bay < 0.28) return 0xdd6533
    if (bay > 0.43 && bay < 2.84 && z % 0.9 < 0.81) {
      if (bay % 0.8 < 0.036) return steel
      if (bay % 0.8 < 0.23 && z % 0.9 > 0.52) return white
      return ((x / 0.8) | 0) % 2 ? 0xb38152 : 0xd6a675
    }
    return 0x365365
  }
  const a = Math.abs(y - 4)
  if (a < 1.9 && z < 3.24) {
    if (a > 1.68 || z > 3) return Math.floor((a + z) * 5) % 2 ? amber : steel
    if (z > 0.7 && z < 1.9 && a % 1.1 < 0.82 && a % 1.1 > 0.18) return 0x9bcbd3
    return z % 0.22 < 0.024 ? steel : 0x517381
  }
  if (later && y > 6 && y < 7.5 && z < 2.6 && z > 0.42) return 0xca4a29
  if (z > 3.24 && z < 3.96 && a < 1.2) return z > 3.48 && z < 3.7 && a < 0.5 ? white : teal
  return z < 0.86 ? steel : z < 1.02 ? amber : 0xd2dadd
}
function render(px, py, later) {
  const buf = Buffer.allocUnsafe(w * h * 3)
  for (let i = 0; i < w; i++) {
    const angle = (0.5 - (i + 0.5) / w) * 2 * Math.PI,
      dx = Math.cos(angle),
      dy = Math.sin(angle)
    const tx = ((dx > 0 ? 18 : 0) - px) / dx,
      ty = ((dy > 0 ? 8 : 0) - py) / dy
    const side = Math.min(tx, ty)
    for (let j = 0; j < h; j++) {
      const dz = Math.tan((0.5 - (j + 0.5) / h) * Math.PI)
      const dist = Math.min(side, (dz > 0 ? 3 : -1.2) / dz)
      const x = Math.max(0, px + dx * dist),
        y = Math.max(0, py + dy * dist),
        z = 1.2 + dist * dz
      const plane = dist < side ? 0 : tx < ty ? 2 : 1
      const color = shade(x, y, z, plane, later)
      const light =
        plane === 0 && z < 1
          ? 0.76 + 0.18 * Math.cos(x * 2.095 + y * 0.43) + (0.15 * y) / 8
          : plane === 2
            ? 0.93
            : 1
      const k = (i + j * w) * 3
      buf[k] = Math.min(255, (color >> 16) * light)
      buf[k + 1] = Math.min(255, ((color >> 8) & 255) * light)
      buf[k + 2] = Math.min(255, (color & 255) * light)
    }
  }
  return buf
}
export async function sample(home, later = false, signal = undefined) {
  const root = await mkdtemp(join(home, '.sample-'))
  const poses = []
  const ff = spawn(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      '-s',
      w + 'x' + h,
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-g',
      '10',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      'faststart',
      join(root, 'pano.mp4'),
    ],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] },
  )
  const finished = once(ff, 'close')
  let closed = false
  finished.then(
    () => {
      closed = true
    },
    () => {
      closed = true
    },
  )
  ff.stdin.on('error', () => {})
  try {
    let frame, prev
    for (let i = 0; i < 180; i++) {
      signal?.throwIfAborted()
      const t = i / fps
      const x =
        2 +
        Math.min(t, 3) * 1.5 +
        Math.min(3, Math.max(0, t - 6.5)) * 1.5 +
        Math.min(2, Math.max(0, t - 13)) * 2
      const y = 4 + Math.sin(x * 0.88) * 0.76
      if (x !== prev) frame = render(x, y, later)
      prev = x
      poses.push([t, x, y, 0, 0])
      if (closed || ff.stdin.destroyed)
        throw new Error('Sample encoder stopped. Check FFmpeg and libx264.')
      await new Promise((resolve, reject) =>
        ff.stdin.write(frame, (err) => (err ? reject(err) : resolve(true))),
      )
    }
    ff.stdin.end()
    if ((await finished)[0] !== 0)
      throw new Error('Install FFmpeg with libx264 to build the sample.')
    await writeFile(join(root, 'poses.json'), JSON.stringify({ version: 1, poses }))
    await writeFile(
      join(root, 'session.json'),
      JSON.stringify({
        name: later ? 'Return visit' : 'Service bay',
        site: 'Training hall',
        floor: 'L1',
        route: 'West aisle',
        map: 'synthetic-bay',
        start: later ? '2026-02-07T09:20' : '2026-02-01T08:30',
        synthetic: true,
      }),
    )
    return await ingest(home, root, { signal })
  } finally {
    ff.kill()
    await finished.catch(() => {})
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}
