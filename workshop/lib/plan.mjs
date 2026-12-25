// The floor plan picture a visit keeps (viewer/data/map.png), read back as the robot's grid: walls are dark, free floor
// is light and what the robot never saw is grey between them. It is there for every visit, also when the map itself is
// not in the map library.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { movePoint } from './mapframe.mjs'

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }
// An 8-bit PNG without interlacing, as Process writes it. Returns its first channel.
export function readPng(file) {
  const buf = readFileSync(file)
  let W = 0,
    H = 0,
    n = 0
  const parts = []
  for (let at = 8; at + 8 <= buf.length;) {
    const size = buf.readUInt32BE(at),
      type = buf.toString('latin1', at + 4, at + 8),
      data = buf.subarray(at + 8, at + 8 + size)
    if (type === 'IHDR') {
      W = data.readUInt32BE(0)
      H = data.readUInt32BE(4)
      n = data[8] === 8 && !data[12] ? CHANNELS[data[9]] : 0
    }
    if (type === 'IDAT') parts.push(data)
    at += size + 12
  }
  if (!n) throw new Error(`${file}: expected an 8-bit grey or colour PNG`)
  const raw = inflateSync(Buffer.concat(parts)),
    line = W * n,
    px = Buffer.alloc(W * H)
  let above = Buffer.alloc(line)
  for (let y = 0; y < H; y++) {
    const start = y * (line + 1),
      filter = raw[start],
      row = Buffer.from(raw.subarray(start + 1, start + 1 + line))
    for (let i = 0; i < line; i++) {
      const left = i >= n ? row[i - n] : 0,
        up = above[i],
        corner = i >= n ? above[i - n] : 0
      if (filter === 1) row[i] += left
      else if (filter === 2) row[i] += up
      else if (filter === 3) row[i] += (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - corner,
          a = Math.abs(p - left),
          b = Math.abs(p - up),
          c = Math.abs(p - corner)
        row[i] += a <= b && a <= c ? left : b <= c ? up : corner
      }
    }
    for (let x = 0; x < W; x++) px[y * W + x] = row[x * n]
    above = row
  }
  return { W, H, px }
}

export const readPlan = (viewer, { png, res, origin }) => ({
  ...readPng(join(viewer, png)),
  res,
  origin,
})

// A site keeps the plan of every map its visits were on (sites/<site>/plans). The maps can then still be lined up after
// the visits were processed again on another map, without the map library.
export function keepPlan(dir, map, viewer, { png, res, origin, w, h }) {
  const file = join(dir, map + '.json')
  if (existsSync(file) || !existsSync(join(viewer, png))) return
  mkdirSync(dir, { recursive: true })
  copyFileSync(join(viewer, png), join(dir, map + '.png'))
  writeFileSync(file, JSON.stringify({ png: map + '.png', res, origin, w, h }))
}
export function keptPlan(dir, map) {
  const file = dir && join(dir, map + '.json')
  return file && existsSync(file) ? readPlan(dir, JSON.parse(readFileSync(file, 'utf8'))) : null
}

const UNKNOWN = (v) => v > 100 && v < 250
// Whether plan `next` shows the whole floor that plan `now` shows. link takes a point on `now` to `next`. walked: places
// the visits have been, on `next`. A little may be missing: rays through windows and doors reach a different spot on
// every mapping.
const FLOOR_SHARE = 0.85,
  WALKED_SHARE = 0.98
export function coversFloor(next, now, link, walked) {
  const seen = ([x, y]) => {
    const u = Math.floor((x - next.origin[0]) / next.res),
      v = next.H - 1 - Math.floor((y - next.origin[1]) / next.res)
    return u >= 0 && v >= 0 && u < next.W && v < next.H && !UNKNOWN(next.px[v * next.W + u])
  }
  const share = (points) => (points.length ? points.filter(seen).length / points.length : 1)
  const step = Math.max(1, Math.round(0.2 / now.res)),
    floor = []
  for (let v = 0; v < now.H; v += step)
    for (let u = 0; u < now.W; u += step)
      if (now.px[v * now.W + u] >= 250)
        floor.push(
          movePoint(link, [
            now.origin[0] + (u + 0.5) * now.res,
            now.origin[1] + (now.H - 1 - v + 0.5) * now.res,
          ]),
        )
  return share(floor) >= FLOOR_SHARE && share(walked) >= WALKED_SHARE
}
