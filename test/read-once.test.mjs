// A new video is read once: the check of a stitched export also reads the movement, and the 4K copy is decoded while it
// is made. These tests run on small made-up videos and a script in the place of the Insta360 stitcher.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { decodeCheck, encodeAndDecode, holdsPackets, probe } from '../workshop/lib/util.mjs'
import { PART_DIR } from '../workshop/process/run.mjs'
import { movementWhileChecking, readMovement } from '../workshop/process/video.mjs'
import { x5Settings, x5Trailer } from './x5-trailer.mjs'

const FPS = 24
const folder = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-once-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}
const ff = (...args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args])
const H264 = '-c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 12'.split(' ')
// a moving picture: from: its first frame
const film = (file, from, frames) =>
  ff(
    ...['-f', 'lavfi', '-i', `testsrc2=size=1920x960:rate=${FPS}:duration=20`],
    ...['-vf', `trim=start_frame=${from}:end_frame=${from + frames},setpts=PTS-STARTPTS`],
    ...H264,
    file,
  )
// The end of a video is replaced by noise. Its index is still right, so only decoding shows it.
function spoil(file) {
  const b = readFileSync(file),
    at = b.indexOf('mdat') + 4
  for (let i = at + 20000; i < at + 60000; i++) b[i] = (i * 7919) & 255
  writeFileSync(file, b)
}

// A reserved bit in the headers: decoders ignore it, the comparison of a joined file does not.
function odd(file) {
  const b = readFileSync(file),
    at = b.indexOf('avcC') + 4
  for (const i of [at + 2, at + 10]) b[i] |= 1
  writeFileSync(file, b)
}

test('a video is decoded while it is made, in a folder with an awkward name', async (t) => {
  const bar = process.platform === 'win32' ? '' : ' | bar', // Windows has no such names
    dir = join(folder(t), `Hafiz's [test] folder, 1 of 2${bar}`)
  mkdirSync(dir)
  const from = join(dir, 'from.mp4'),
    copy = join(dir, 'a copy.mp4'),
    outDir = join(dir, 'previews')
  film(from, 0, 48)
  const encode = (previews) =>
    encodeAndDecode(['-y', '-i', from, '-map', '0:v', ...H264], copy, { previews })
  const made = await encode({ outDir })
  assert.ok(made.ok, made.first)
  assert.equal(probe(copy).video.frames, 48)
  assert.deepEqual(readdirSync(outDir), ['00000.jpg', '00001.jpg'])
  assert.ok((await decodeCheck(copy)).ok)
  assert.ok(await holdsPackets(copy, made.packets))
  assert.ok(!(await holdsPackets(from, made.packets)), 'another video')
  spoil(copy)
  assert.ok(!(await holdsPackets(copy, made.packets)), 'damaged on the disk')
  // The second ffmpeg cannot start here. The video is still made, and the answer says that it has to be checked.
  const alone = await encode({ outDir, fps: 'none' })
  assert.ok(!alone.ok && alone.first)
  assert.ok((await decodeCheck(copy)).ok)
  await assert.rejects(encodeAndDecode(['-y', '-i', join(dir, 'missing.mp4')], copy))
})

test('the movement read during the check is the movement read afterwards', async (t) => {
  const dir = folder(t),
    [a, b, long] = ['a.mp4', 'b.mp4', 'long.mp4'].map((n) => join(dir, n)),
    joined = join(dir, 'joined.mp4'),
    turns = [
      { frame: 0, turn: 0 },
      { frame: 40, turn: 0.25 },
    ]
  film(a, 0, 40)
  film(long, 0, 41) // the stitcher can add a frame
  film(b, 40, 30)
  writeFileSync(join(dir, 'list.txt'), `file '${a}'\nfile '${b}'\n`)
  ff('-f', 'concat', '-safe', '0', '-i', join(dir, 'list.txt'), '-c', 'copy', joined)
  const pe = probe(joined),
    logged = []
  assert.equal(pe.video.frames, 70)
  const read = async (movement, span) => {
    const work = mkdtempSync(join(dir, 'work-')),
      audit = { reuse() {}, time: (name, f) => (logged.push(name), f()) }
    return readMovement(
      { work, audit, steps: { mark() {} }, done: () => false, movement },
      { inp: { export: joined }, pe, fps: FPS, turns, span, refOf: () => 20 },
    )
  }
  const checked = async (...files) => {
    const m = movementWhileChecking({ work: dir })
    for (const [file, frames, turn] of files)
      assert.ok((await m.check(file, { width: 1920, frames, turn })).ok)
    return m
  }
  for (const span of [null, { c0: 24, c1: 60, from: 1, to: 2.5 }]) {
    const after = await read(null, span)
    assert.equal(after.motion.length, span ? 36 : 70)
    logged.length = 0
    const m = await checked([long, 40, 0], [b, 30, 0.25])
    assert.deepEqual(await read(m, span), after)
    assert.deepEqual(await read(m, span), after) // a second look with other clocks
    assert.ok(!logged.includes('movement decode'))
    m.drop()
    // too few frames: it is read again
    assert.deepEqual(await read(await checked([a, 45, 0], [b, 30, 0.25]), span), after)
    assert.ok(logged.includes('movement decode'))
  }
  spoil(b)
  const m = movementWhileChecking({ work: dir })
  assert.ok((await m.check(a, { width: 1920, frames: 40 })).ok)
  assert.ok(!(await m.check(b, { width: 1920, frames: 30 })).ok)
  assert.deepEqual(readdirSync(PART_DIR), [], 'the streams are useless now and go at once')
  assert.equal(m.take(null), null)
  // A route is cut by time, so the frames of a video that starts late cannot be counted.
  for (const span of [null, { c0: 24, c1: 40 }]) {
    const late = movementWhileChecking({ work: dir })
    assert.ok((await late.check(a, { width: 1920, frames: 40, start: 0.041 })).ok)
    assert.equal(!!late.take(span), !span)
    late.drop()
  }
})

// The script stands in for MediaSDKTest.exe, so it needs a system that starts scripts.
test(
  'a damaged file stops the next stitch, and a good one is kept',
  { skip: process.platform === 'win32' },
  (t) => {
    const root = folder(t),
      sess = join(root, 'sessions', 'Visit'),
      sdk = join(root, 'sdk'),
      names = [1, 2].map((n) => `VID_20260105_100000_00_00${n}.insv`)
    for (const d of [join(sess, 'x5'), sdk, join(root, 'temp')]) mkdirSync(d, { recursive: true })
    writeFileSync(
      join(sdk, 'MediaSDKTest.exe'),
      `#!/bin/sh
name=$(basename "$2")
echo "$name" >> "${root}/started"
case "$name" in *2.insv) sleep "$SLOW" & trap "kill $!" TERM; wait $!; [ "$FAILS" ] && { echo "error: no graphics card"; exit 0; };; esac
cp "${sdk}/$name.mp4" "$4" && echo "process = 100%"
`,
    )
    chmodSync(join(sdk, 'MediaSDKTest.exe'), 0o755)
    for (const [index, name] of names.entries()) {
      const file = join(sdk, name + '.mp4'),
        start = 1000 + 48 * index,
        times = Buffer.alloc(74 * 16)
      film(file, 48 * index, 48)
      for (let i = 0; i < 74; i++)
        times.writeBigUInt64LE(BigInt(Math.round(((start - 23 + i) / FPS) * 1e6)), i * 16)
      const settings = x5Settings({ first: (start / FPS) * 1e6, index })
      writeFileSync(
        join(sess, 'x5', name),
        Buffer.concat([
          readFileSync(file),
          x5Trailer([
            [4, times],
            [1, settings],
          ]),
        ]),
      )
    }
    const first = join(sdk, names[0] + '.mp4'),
      good = join(root, 'good.mp4')
    copyFileSync(first, good)
    const run = (env) => {
      rmSync(join(root, 'started'), { force: true })
      const from = Date.now(),
        r = spawnSync(
          process.execPath,
          ['workshop/process-session.mjs', sess, '--only', 'stitch'],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              ...{
                R360_HOME: join(root, 'home'),
                R360_PROJECT: root,
                R360_TEMP: join(root, 'temp'),
              },
              ...{ INSTA360_MEDIASDK: sdk, SLOW: '0', FAILS: '', ...env },
            },
          },
        )
      return {
        ...r,
        text: r.stdout + r.stderr,
        seconds: (Date.now() - from) / 1000,
        started: readFileSync(join(root, 'started'), 'utf8').trim().split('\n'),
        waiting: readdirSync(join(root, 'temp'), { recursive: true })
          .filter((f) => /\.mp4$/.test(f))
          .map((f) => basename(f)),
      }
    }
    spoil(first)
    const damaged = run({ SLOW: '60' })
    assert.equal(damaged.status, 1)
    assert.match(
      damaged.text,
      /ERROR: VID_20260105_100000_00_001\.insv: its stitched file failed decoding/,
    )
    assert.ok(damaged.seconds < 40, `the second stitch went on for ${damaged.seconds} s`)
    assert.deepEqual(damaged.waiting, [])

    copyFileSync(good, first)
    const failed = run({ FAILS: 'yes' })
    assert.equal(failed.status, 1)
    assert.match(
      failed.text,
      /stitcher failed on VID_20260105_100000_00_002\.insv: error: no graphics card/,
    )
    assert.deepEqual(failed.waiting, ['1_4k.mp4'])

    const whole = run({})
    assert.equal(whole.status, 0, whole.text)
    assert.deepEqual(whole.started, [names[1]])
    assert.match(whole.text, /holds exactly the pictures that were checked/)
    assert.deepEqual(whole.waiting, [])
    const [made] = readdirSync(join(sess, 'export'))
    assert.equal(probe(join(sess, 'export', made)).video.frames, 96)
    assert.ok(existsSync(join(sess, 'work', 'stitch_parts.json')))

    rmSync(join(sess, 'export', made))
    for (const name of names) odd(join(sdk, name + '.mp4'))
    const strict = run({})
    assert.equal(strict.status, 0, strict.text)
    assert.match(strict.text, /cannot be compared with its parts, so all of it is decoded/)
  },
)
