// The X5 closes its file every 29 min 59 s and goes on in a new one within a millisecond. This finds the files that
// belong together and reads them as one recording. Nothing in the originals is changed.
import { basename } from 'node:path'
import { readImu, readTrailer } from './insv.mjs'

const NAME = /^VID_(\d{8})_(\d{6})_\d\d_(\d+)\./i
const numberOf = (file) => Number(NAME.exec(basename(file))?.[3] ?? NaN)

// The camera's own settings record (trailer record 1, protobuf). Field 24: time of video frame 0 on the camera's clock,
// the clock of the motion samples. Field 26: { 2: place in the recording, 3: name of the recording }.
export function readX5Info(file) {
  const info = { firstFrame: null, index: null, group: null }
  let b
  try {
    b = readTrailer(file, [1]).get(1)
  } catch {}
  if (!b) return info
  let p = 0
  const varint = () => {
    let value = 0n
    for (let shift = 0n; p < b.length; shift += 7n) {
      const c = b[p++]
      value |= BigInt(c & 127) << shift
      if (!(c & 128)) break
    }
    return Number(value)
  }
  const walk = (end, take) => {
    while (p < end) {
      const key = varint(),
        id = Math.floor(key / 8),
        type = key & 7
      if (type === 0) take(id, varint())
      else if (type === 1) p += 8
      else if (type === 5) p += 4
      else if (type === 2) {
        const length = varint(),
          from = p
        take(id, null, from, from + length)
        p = from + length
      } else return
    }
  }
  walk(b.length, (id, value, from, to) => {
    if (id === 24 && value) info.firstFrame = value / 1e6
    if (id === 26 && from !== undefined && to <= b.length) {
      p = from
      info.index = 0
      walk(to, (part, v, a, z) => {
        if (part === 2 && v !== null) info.index = v
        if (part === 3 && a !== undefined) info.group = b.toString('utf8', a, z)
      })
    }
  })
  return info
}

// Two files follow each other when the second starts, on the camera's clock, where the first one ends. Without a usable
// clock the camera's own group name and place decide. File numbers must follow each other in both cases.
const JOIN_S = 0.5
export function follows(a, b) {
  if (numberOf(b.file) !== numberOf(a.file) + 1) return null
  if (Math.abs(a.fps - b.fps) > 0.01 || a.width !== b.width || a.height !== b.height) return null
  if (a.firstFrame !== null && b.firstFrame !== null) {
    const gap = b.firstFrame - (a.firstFrame + a.frames / a.fps)
    if (Math.abs(gap) <= JOIN_S) return { by: 'clock', gap }
  }
  if (a.group && a.group === b.group && b.index === a.index + 1) return { by: 'group', gap: null }
  return null
}

// clips: [{ file, frames, fps, width, height, firstFrame, index, group }] in any order.
// Returns { clips (in recording order), joins, others } for the recording that holds `seed`.
export function recordingOf(clips, seed) {
  const start = clips.find((c) => c.file === seed)
  const used = [start],
    joins = []
  for (let more = true; more;) {
    more = false
    for (const c of clips) {
      if (used.includes(c)) continue
      const after = follows(used.at(-1), c),
        before = !after && follows(c, used[0])
      if (after) {
        used.push(c)
        joins.push(after)
      } else if (before) {
        used.unshift(c)
        joins.unshift(before)
      } else continue
      more = true
    }
  }
  return { clips: used, joins, others: clips.filter((c) => !used.includes(c)) }
}

// Seconds from the first file's frame 0 to each file's frame 0. The camera drops no frame, so frame counts decide.
// fps: the camera's real frame rate, which is not quite what the files say (insv.mjs)
export function startsOf(clips, fps = 0) {
  let t = 0
  return clips.map((c) => {
    const at = t
    t += c.frames / (Math.abs(fps / c.fps - 1) < 0.001 ? fps : c.fps)
    return at
  })
}

// Motion samples of all files on the first file's clock (readImu's T: 0 at its first logged frame time).
// fps: frames per second of that clock. lag: its time at video frame 0, or null when the camera did not write it.
export function readRecordingImu(clips) {
  const parts = clips.map((c) => readImu(c.file))
  const first = parts[0].t0,
    lag = clips[0].firstFrame === null ? null : clips[0].firstFrame - first,
    fps = parts.reduce((sum, imu) => sum + imu.fps, 0) / parts.length,
    starts = startsOf(clips, fps)
  let shift = 0
  const shifts = clips.map((c, i) => {
    // on one running clock nothing has to be moved; after a stop, or when the clock starts again, the frame counts
    // place the file. (`part`: which part of a continued route it belongs to)
    const wanted = (clips[0].firstFrame ?? first) + starts[i]
    const off = wanted - (c.firstFrame ?? parts[i].t0)
    const sameClock = c.part === clips[i - 1]?.part || !i
    if (!sameClock || Math.abs(off - shift) > JOIN_S) shift = off
    return shift
  })
  let n = 0
  const ranges = []
  let last = -Infinity
  for (const [i, imu] of parts.entries()) {
    const at = (k) => imu.T[k] + imu.t0 + shifts[i] - first
    let from = 0
    while (from < imu.n && at(from) <= last) from++ // samples written into both files
    if (from < imu.n) last = at(imu.n - 1)
    ranges.push(from)
    n += imu.n - from
  }
  const T = new Float64Array(n),
    A = new Float32Array(3 * n),
    G = new Float32Array(3 * n)
  let o = 0
  for (const [i, imu] of parts.entries()) {
    const from = ranges[i]
    for (let k = from; k < imu.n; k++) T[o + k - from] = imu.T[k] + imu.t0 + shifts[i] - first
    A.set(imu.A.subarray(3 * from), 3 * o)
    G.set(imu.G.subarray(3 * from), 3 * o)
    o += imu.n - from
  }
  return { n, T, A, G, t0: first, fps, lag, rate: (n - 1) / (T[n - 1] - T[0]) }
}

// Each file is stitched on its own and starts facing its own way, so the picture jumps sideways where two files meet.
// a, b: gray W x H pictures just before and just after. Returns how far b has to be read further right to match a
// (0..1 of the width) and how clear the match is (typical difference over the best one).
export function turnBetween(a, b, W, H) {
  const rows = []
  for (let y = Math.floor(H * 0.2); y < H * 0.7; y += Math.max(1, Math.round(H / 240)))
    rows.push(y * W)
  const K = 8,
    w = W / K,
    small = (g) => {
      const o = new Float32Array(rows.length * w)
      rows.forEach((r, i) => {
        for (let x = 0; x < W; x++) o[i * w + ((x / K) | 0)] += g[r + x] / K
      })
      return o
    }
  const A = small(a),
    B = small(b),
    cost = new Float64Array(w)
  for (let s = 0; s < w; s++)
    for (let i = 0; i < rows.length; i++)
      for (let x = 0; x < w; x++) cost[s] += Math.abs(A[i * w + x] - B[i * w + ((x + s) % w)])
  let coarse = 0
  for (let s = 1; s < w; s++) if (cost[s] < cost[coarse]) coarse = s
  const typical = Float64Array.from(cost).sort()[w >> 1]
  let best = { s: 0, c: Infinity }
  for (let s = coarse * K - 2 * K; s <= coarse * K + 2 * K; s++) {
    let c = 0
    for (const r of rows)
      for (let x = 0; x < W; x += 2) c += Math.abs(a[r + x] - b[r + ((x + s + W) % W)])
    if (c < best.c) best = { s, c }
  }
  return { turn: ((best.s + W) % W) / W, clear: typical / Math.max(1e-9, cost[coarse]) }
}
