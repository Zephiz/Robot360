// The robot's camera copies are made while the 360 video is still being stitched (process/cameras.mjs, workAhead).
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endBackground, probe, readJson } from '../workshop/lib/util.mjs'
import { workAhead } from '../workshop/process/cameras.mjs'
import { startRun } from '../workshop/process/run.mjs'

const root = mkdtempSync(join(tmpdir(), 'robot360-ahead-'))
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

const CLOCK = { fps: 24, fpsStr: '24/1', rfps: 24.0033 }
let visits = 0
function visit() {
  const sess = join(root, `Visit ${++visits}`)
  for (const d of ['frontcam', 'rearcam', 'robot']) mkdirSync(join(sess, d), { recursive: true })
  const [frontcam, rearcam] = ['frontcam/front.mkv', 'rearcam/rear.mkv'].map((f) => join(sess, f))
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15:duration=4'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', frontcam],
  ])
  copyFileSync(frontcam, rearcam)
  const camsJson = { files: [frontcam, rearcam].map((file) => ({ file, first_frame_epoch: 1000 })) }
  const inp = { frontcam, rearcam, camsJson, clips: [], previews: [] }
  return { sess, clocks: { inp, plog: { clock: 'robot' }, ...CLOCK } }
}
const begin = (sess, redo = '') =>
  startRun(sess, { flag: () => false, opt: (name) => (name === '--redo' ? redo : undefined) })
async function logged(work) {
  const lines = [],
    { log } = console
  console.log = (s) => lines.push(s)
  try {
    await work()
  } finally {
    console.log = log
  }
  return lines.join('\n')
}

test('copies made ahead are not made again in the same run, also not with --redo', async () => {
  const { sess, clocks } = visit(),
    copies = ['controller.mp4', 'rear.mp4'].map((f) => join(sess, 'viewer/media', f)),
    times = () => copies.map((f) => statSync(f).mtimeMs)
  let made
  for (const redo of ['', 'front', 'all']) {
    const run = begin(sess, redo),
      before = made
    await workAhead(run, clocks).cameras()
    made = times()
    assert.deepEqual(
      [...run.made].sort(),
      {
        '': ['front_video', 'motion_front', 'motion_rear', 'rear_video'],
        front: ['front_video', 'motion_front'],
        all: ['front_video', 'motion_front', 'motion_rear', 'rear_video'],
      }[redo],
    )
    if (redo === 'front') assert.ok(made[0] > before[0] && made[1] === before[1])
    const text = await logged(() => workAhead(run, clocks).cameras())
    assert.match(text, /controller\.mp4 was made during the stages before this one/)
    assert.deepEqual(times(), made)
  }
  for (const f of copies) assert.equal(probe(f).video.frames, 60)
  assert.equal(readJson(join(sess, 'work/motion_front.json')).length, 96)
})

test('a camera that cannot be copied ahead is named and left to its own stage', async () => {
  const { sess, clocks } = visit()
  writeFileSync(clocks.inp.rearcam, 'no video')
  const run = begin(sess),
    text = await logged(() => workAhead(run, clocks).cameras())
  assert.match(text, /not made ahead of time: Could not read .*rear\.mkv/)
  assert.deepEqual([...run.made].sort(), ['front_video', 'motion_front'])
})

test('work ahead ends with the run', async () => {
  const { sess, clocks } = visit(),
    run = begin(sess),
    ahead = workAhead(run, clocks)
  endBackground()
  const text = await logged(() => ahead.cameras())
  assert.match(text, /not made ahead of time/)
  assert.deepEqual([...run.made], [])
})
