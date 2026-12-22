// One walk over several X5 files, the X5's real frame rate, and clocks that run at different rates.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  follows,
  readRecordingImu,
  readX5Info,
  recordingOf,
  turnBetween,
} from '../workshop/lib/x5-recording.mjs'
import { smoothShift } from '../workshop/lib/bodyshift.mjs'
import { spreadOut } from '../workshop/lib/calib.mjs'
import { routeParts, spell } from '../workshop/process/parts.mjs'
import { clockDrift, fitRobot } from '../workshop/lib/sync.mjs'
import { turnPart } from '../workshop/viewer-template/preview.mjs'
import { x5Settings, x5Trailer } from './x5-trailer.mjs'

const FPS = 24.00326

// The end of an X5 file: frame times from `start` (23 of them before the video), motion samples and settings.
function x5File(file, { start, frames, index = 0, group = 'VID_1.insv', settings = true }) {
  const times = Buffer.alloc((frames + 26) * 16)
  for (let i = 0; i < frames + 26; i++)
    times.writeBigUInt64LE(BigInt(Math.round(((start - 23 + i) / FPS) * 1e6)), i * 16)
  const from = Math.ceil(((start - 23) / FPS) * 1000),
    to = Math.floor(((start + frames) / FPS) * 1000),
    motion = Buffer.alloc((to - from) * 20)
  for (let i = 0; i < to - from; i++) {
    motion.writeBigUInt64LE(BigInt((from + i) * 1000), i * 20)
    for (let k = 0; k < 6; k++) motion.writeUInt16LE((from + i + k) & 0xffff, i * 20 + 8 + 2 * k)
  }
  const records = [
    [4, times],
    [3, motion],
  ]
  if (settings) records.push([1, x5Settings({ first: (start / FPS) * 1e6, index, group })])
  writeFileSync(file, Buffer.concat([Buffer.from('video'), x5Trailer(records)]))
}

function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-x5-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}
const video = { fps: 24, width: 1920, height: 1920 }

test('the files of one recording are found in order and read as one', (t) => {
  const dir = folder(t),
    name = (n) => join(dir, `VID_20261217_10${n}000_00_0${30 + n}.insv`)
  x5File(name(1), { start: 1000, frames: 720 })
  x5File(name(2), { start: 1720, frames: 720, index: 1 })
  x5File(name(3), { start: 2440, frames: 240, index: 2 })
  x5File(name(4), { start: 9000, frames: 900, group: 'VID_2.insv' }) // a new recording, minutes later
  x5File(join(dir, 'whole.insv'), { start: 1000, frames: 1680 })
  const clip = (n, frames) => ({ file: name(n), frames, ...video, ...readX5Info(name(n)) })
  const clips = [clip(4, 900), clip(3, 240), clip(1, 720), clip(2, 720)]
  assert.deepEqual([clips[1].index, clips[1].group], [2, 'VID_1.insv'])
  // the largest file is where the search starts, wherever it is in the recording
  for (const seed of [1, 2, 3]) {
    const rec = recordingOf(clips, name(seed))
    assert.deepEqual(
      rec.clips.map((c) => c.file),
      [name(1), name(2), name(3)],
    )
    assert.deepEqual(
      rec.joins.map((j) => j.by),
      ['clock', 'clock'],
    )
    assert.deepEqual(
      rec.others.map((c) => c.file),
      [name(4)],
    )
  }
  assert.equal(recordingOf(clips, name(4)).clips.length, 1)

  const joined = readRecordingImu(recordingOf(clips, name(2)).clips),
    whole = readRecordingImu([
      {
        file: join(dir, 'whole.insv'),
        frames: 1680,
        ...video,
        ...readX5Info(join(dir, 'whole.insv')),
      },
    ])
  assert.ok(Math.abs(joined.n - whole.n) <= 2, 'samples written into two files count once')
  assert.ok(joined.T.every((v, i) => !i || v > joined.T[i - 1]))
  for (let i = 0; i < whole.n - 2; i += 997) {
    assert.ok(Math.abs(joined.T[i] - whole.T[i]) < 1e-6)
    assert.equal(joined.G[3 * i], whole.G[3 * i])
  }
  assert.ok(Math.abs(joined.fps - FPS) < 1e-3)
  assert.ok(Math.abs(joined.lag - 23 / FPS) < 1e-5)
})

test('files join only when the next number starts where the last one ended', () => {
  const a = {
    file: 'VID_20261217_100000_00_009.insv',
    frames: 240,
    ...video,
    firstFrame: 50,
    group: 'g',
    index: 0,
  }
  const b = { ...a, file: 'VID_20261217_103000_00_010.insv', firstFrame: 60, index: 1 }
  assert.equal(follows(a, b).by, 'clock')
  assert.equal(follows(b, a), null)
  assert.equal(
    follows(a, { ...b, file: 'VID_20261217_103000_00_011.insv' }),
    null,
    'one is missing',
  )
  assert.equal(follows(a, { ...b, firstFrame: 63, group: 'other' }), null, 'stopped and started')
  assert.equal(follows(a, { ...b, firstFrame: 2 }).by, 'group', 'the clock started again')
  assert.equal(follows(a, { ...b, firstFrame: null, group: null }), null)
  assert.equal(follows(a, { ...b, width: 3840 }), null)
})

test('a clock that starts again is placed by the frames before it', (t) => {
  const dir = folder(t),
    a = join(dir, 'VID_20261217_100000_00_001.insv'),
    b = join(dir, 'VID_20261217_103000_00_002.insv')
  x5File(a, { start: 1000, frames: 480 })
  x5File(b, { start: 40, frames: 480, index: 1 })
  const imu = readRecordingImu(
    [a, b].map((file) => ({ file, frames: 480, ...video, ...readX5Info(file) })),
  )
  assert.ok(imu.T.every((v, i) => !i || v > imu.T[i - 1]))
  assert.ok(Math.abs(imu.T.at(-1) - (23 + 960) / FPS) < 0.02)
})

test('the turn between two files is measured and undone', () => {
  const W = 960,
    H = 480,
    a = Buffer.alloc(W * H),
    b = Buffer.alloc(W * H)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++)
      a[y * W + x] =
        120 + 60 * Math.sin((x * 6.283) / W + 1) + 40 * Math.sin((x * 31.4) / W + y / 90)
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b[y * W + ((x + 724) % W)] = a[y * W + x]
  const { turn, clear } = turnBetween(a, b, W, H)
  assert.equal(Math.round(turn * W), 724)
  assert.ok(clear > 1.3)
  const parts = [
    { frame: 0, turn: 0 },
    { frame: 100, turn },
  ]
  assert.equal(turnPart(parts, 99, W), '')
  assert.match(turnPart(parts, 100, W), /^scroll=hpos=0\.24583/)
  assert.equal(turnPart(undefined, 5, W), '')
})

test('a robot clock that runs faster is found on a long walk', () => {
  const rate = 8e-5,
    hour = 1500,
    heading = (t) => 70 * Math.sin(t / 9) + 40 * Math.sin(t / 23),
    n = hour * 50,
    imu = { T: Float64Array.from({ length: n }, (_, i) => i / 50) },
    W = Float64Array.from(imu.T, (t) => -16.4 * (heading(t + 0.01) - heading(t - 0.01)) * 50)
  // robot time = X5 time * (1 + rate) + 12
  const poses = Array.from({ length: hour - 40 }, (_, i) => ({
    t: 1000 + i,
    yaw: heading((i + 10) / (1 + rate)),
  }))
  const fit = fitRobot(imu, W, poses),
    drift = clockDrift(imu, W, poses, fit)
  assert.ok(Math.abs(drift.rate - rate) < 1e-5, `${drift.rate}`)
  assert.ok(drift.spread < 0.03)
  for (let i = 0; i < n; i++) imu.T[i] *= 1 + drift.rate
  assert.ok(fitRobot(imu, W, poses).rms < fit.rms / 3)
  assert.equal(clockDrift(imu, W, poses.slice(0, 600), fit), null)
})

test('a stopped route keeps the parts that have both a path and a video', (t) => {
  const dir = folder(t),
    put = (...at) => {
      mkdirSync(join(dir, ...at.slice(0, -1)), { recursive: true })
      writeFileSync(join(dir, ...at), 'x')
    }
  for (const n of [1, 2, 3]) put('robot', 'run' + n, `run${n}_0.db3`)
  for (const n of [1, 3]) put('x5', `VID_${n}.insv`)
  put('frontcam', 'front_1.mkv')
  const run = {
    parts: [1, 2, 3].map((part) => ({ part, bag: 'run' + part, cams: [`front_${part}.mkv`] })),
    x5Files: [1, 2, 3].map((part) => ({ name: `VID_${part}.insv`, part })),
  }
  const route = routeParts(dir, { run })
  assert.deepEqual([route.parts.map((p) => p.part), route.missing], [[1, 3], [2]])
  assert.deepEqual(
    route.parts.map((p) => [p.cams.front.length, p.cams.rear.length]),
    [
      [1, 0],
      [0, 0],
    ],
  )
  // with one part left it still uses that part's own files, and with none it stops
  const less = { ...run, x5Files: run.x5Files.slice(0, 2) }
  assert.deepEqual(
    routeParts(dir, { run: less }).parts.map((p) => p.part),
    [1],
  )
  assert.deepEqual(routeParts(dir, { run: less }).missing, [2, 3])
  assert.throws(() => routeParts(dir, { run: { ...run, x5Files: [] } }), /No part of this route/)
  // one part, or files chosen by hand: processed as before
  assert.equal(routeParts(dir, { run: { ...run, parts: run.parts.slice(0, 1) } }), null)
  assert.equal(routeParts(dir, { run, inputs: { insv: 'x' } }), null)
  assert.deepEqual([spell(299.996), spell(42.2)], ['5 min 0 s', '42 s'])
})

test('a turn made while the camera was off stays sudden in the tracked direction', () => {
  const deg = Array(20).fill(1),
    out = smoothShift({ deg, ncc: Array(20).fill(1), jumps: [{ f: 8, deg: 167 }] })
  assert.deepEqual([out[7], out[8], out[19]], [1, 168, 168])
})

test('the camera is measured all over a long walk, not where the robot waited', () => {
  // half an hour in one spot, then a short loop
  const views = Array.from({ length: 1000 }, (_, i) => {
    const a = i < 900 ? 0 : ((i - 900) / 100) * 2 * Math.PI
    return { f: i * 48, x: 5 * Math.cos(a), y: 5 * Math.sin(a), h: (a * 180) / Math.PI }
  })
  const picks = spreadOut(views, 24)
  assert.equal(new Set(picks.map((p) => p.f)).size, 24)
  assert.ok(picks.filter((p) => p.f < 900 * 48).length <= 1)
  assert.deepEqual(
    picks,
    [...picks].sort((a, b) => a.f - b.f),
  )
  assert.equal(spreadOut(views.slice(0, 5), 24).length, 5)
})
