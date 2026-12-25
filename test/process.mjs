// The real Process on a made-up visit (process-fixture.mjs): the answers it must find, a video that is cut short,
// a visit without a path, and a run that is stopped halfway. Takes a few minutes: npm run test:process
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { processFixture } from './process-fixture.mjs'
import { sessionExtras } from '../workshop/lib/freshguard.mjs'

const root = mkdtempSync(join(tmpdir(), 'robot360-process-'))
const sessions = join(root, 'sessions')
const parts = join(root, 'tmp/r360_part')
const env = {
  ...process.env,
  TZ: 'UTC',
  R360_PROJECT: root,
  R360_HOME: join(root, 'home'),
  R360_TEMP: join(root, 'tmp'),
  R360_OFFLINE: '1',
}

function start(visit, options = []) {
  const args = ['workshop/process-session.mjs', visit, '--no-wait', ...options]
  const child = spawn(process.execPath, args, {
    env,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const run = { child, log: '', closed: once(child, 'close') }
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk) => (run.log += chunk))
  return run
}
async function processed(visit, ...options) {
  const run = start(visit, options)
  const [code] = await run.closed
  return { code, log: run.log }
}
// Ends the run and the ffmpeg under it, as Stop in the Wizard does.
async function stop({ child, closed }) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
  else process.kill(-child.pid, 'SIGKILL')
  await closed
}
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const tourOf = (visit) =>
  JSON.parse(
    /window\.TOUR = (.*);/.exec(readFileSync(join(visit, 'viewer/data/track.js'), 'utf8'))[1],
  )
const near = (value, expected, room, what) =>
  assert.ok(Math.abs(value - expected) <= room, `${what}: ${value}, expected ${expected} ± ${room}`)

try {
  const visit = await processFixture(sessions, 'visit', { kind: 'route', cameras: 'robot' })
  const before = json(join(visit, 'session.json'))

  const broken = join(sessions, 'broken')
  cpSync(visit, broken, { recursive: true })
  const cutShort = join(broken, 'export/visit_360.mp4')
  truncateSync(cutShort, Math.floor(statSync(cutShort).size / 2))
  const lost = join(sessions, 'lost')
  cpSync(visit, lost, { recursive: true })
  rmSync(join(lost, 'robot'), { recursive: true })
  for (const [folder, reason] of [
    [broken, /360 export|video|moov|Invalid data/i],
    [lost, /map/i],
  ]) {
    const { code, log } = await processed(folder)
    assert.equal(code, 1, log)
    assert.match(/^ERROR: .*/m.exec(log)?.[0] || '', reason)
    assert.equal(
      existsSync(join(folder, 'viewer/data/track.js')),
      false,
      'nothing half-made to open',
    )
    assert.deepEqual(json(join(folder, 'session.json')), before)
  }
  console.log('A cut-short video and a missing map stop with a reason')

  let { code, log } = await processed(visit)
  assert.equal(code, 0, log)
  const tour = tourOf(visit)
  // The route is walked from 8 to 35.5 s; the picture starts 0.25 s after the recorded clock.
  near(tour.cut.from, 7.75, 0.1, 'route start in the export')
  near(tour.duration, 27.5, 0.15, 'route length')
  // The walls of this room lie exactly on pixel borders, so 0.62 and 0.65 m score almost the same.
  near(tour.camera.cz, 0.6, 0.06, 'camera height above the lidar')
  near(tour.camera.floorZ, -0.6, 0.05, 'floor height')
  assert.equal(tour.rows.length, tour.frames * 4)
  assert.deepEqual(tour.rows.slice(0, 2), [-400, -300], 'starts at the first stop')
  near(tour.rows.at(-4), -400, 3, 'end x')
  near(tour.rows.at(-3), -260, 8, 'end y')
  assert.deepEqual(readdirSync(parts), [], 'the temp folder is empty afterwards')
  assert.deepEqual(
    (await sessionExtras(visit)).only,
    [],
    'Start today fresh can still clear this visit',
  )
  console.log('Route, timing, camera height and floor match the made-up visit')

  // The X5 starts a new file every 30 minutes. The same visit in two files must give the same answers.
  const split = await processFixture(sessions, 'split', {
    kind: 'route',
    cameras: 'robot',
    split: 20,
  })
  ;({ code, log } = await processed(split))
  assert.equal(code, 0, log)
  assert.equal(json(join(split, 'session.json')).processed.inputs.insvFiles.length, 2)
  const joined = tourOf(split)
  assert.equal(joined.frames, tour.frames)
  near(joined.cut.from, tour.cut.from, 0.001, 'route start of the split recording')
  near(joined.ctrlOffset, tour.ctrlOffset, 0.03, 'front camera of the split recording')
  for (let i = 0; i < tour.rows.length; i += 40) {
    near(joined.rows[i], tour.rows[i], 3, 'x of frame ' + i / 4)
    near(joined.rows[i + 1], tour.rows[i + 1], 3, 'y of frame ' + i / 4)
  }
  console.log('A recording split over two files gives the same route')

  // Stopped at 20 s and continued five minutes later with new recordings: still one run, with the stop on its timeline.
  const paused = await processFixture(sessions, 'stopped', { split: 20, stop: 300 })
  ;({ code, log } = await processed(paused))
  assert.equal(code, 0, log)
  const whole = tourOf(paused),
    first = Math.round((whole.cut?.from || 0) * whole.fps),
    same = Math.round(tour.cut.from * tour.fps) - first
  const mark = whole.events.find((e) => /^Stopped for 5 min 0 s/.test(e.label))
  assert.ok(mark, JSON.stringify(whole.events))
  near(mark.t + first / whole.fps, 20, 0.05, 'time of the stop')
  for (let i = 0; i < tour.frames; i += 10) {
    if (!whole.rows[4 * (i + same)] || i + same < 0) continue
    near(whole.rows[4 * (i + same)], tour.rows[4 * i], 4, 'x after a stop, frame ' + i)
    near(whole.rows[4 * (i + same) + 1], tour.rows[4 * i + 1], 4, 'y after a stop, frame ' + i)
  }
  near(whole.ctrlOffset - first / whole.fps, tour.ctrlOffset - tour.cut.from, 0.05, 'front camera')
  console.log('A stopped and continued route is one run')

  // Stopped while the playback copy is made again: the finished one stays, and the next run clears up and completes.
  const video = join(visit, 'viewer/media/pano_4k.mp4')
  const kept = [hash(video), hash(join(visit, 'viewer/data/track.js'))]
  const stepsFile = join(visit, 'work/steps.json')
  const steps = json(stepsFile)
  delete steps.transcode
  writeFileSync(stepsFile, JSON.stringify(steps))
  const stopped = start(visit)
  const unfinished = join(parts, String(stopped.child.pid))
  for (let n = 0; ; n++) {
    if (existsSync(unfinished) && readdirSync(unfinished).some((f) => /pano_4k/.test(f))) break
    assert.ok(n < 600 && stopped.child.exitCode === null, stopped.log)
    await sleep(100)
  }
  await sleep(500)
  await stop(stopped)
  assert.deepEqual(
    [hash(video), hash(join(visit, 'viewer/data/track.js'))],
    kept,
    'old result kept',
  )
  assert.ok(readdirSync(unfinished).length)
  for (const f of readdirSync(unfinished))
    utimesSync(join(unfinished, f), 0, Date.now() / 1000 - 600)
  writeFileSync(stepsFile, '{ "transcode": {')
  ;({ code, log } = await processed(visit))
  assert.equal(code, 0, log)
  assert.match(log, /steps\.json is damaged/)
  assert.match(log, /removed what a stopped run left/)
  assert.deepEqual(readdirSync(parts), [])
  const again = tourOf(visit)
  assert.equal(again.frames, tour.frames)
  near(again.camera.cz, tour.camera.cz, 0.03, 'camera height the second time')
  console.log('A stopped run keeps the old result, and the next run clears up and completes')

  // session.json names files that are gone: Process stops, or goes on with what is here when it is told to.
  const cfg = json(join(visit, 'session.json')),
    typed = { frontcam: 'gone/front.mkv', export: 'gone/360.mp4' }
  writeFileSync(join(visit, 'session.json'), JSON.stringify({ ...cfg, inputs: typed }))
  ;({ code, log } = await processed(visit))
  assert.equal(code, 1, log)
  assert.match(
    log,
    /ERROR: session\.json inputs\.frontcam not found: .*front\.mkv\n.*--skip-missing/,
  )
  ;({ code, log } = await processed(visit, '--skip-missing'))
  assert.equal(code, 0, log)
  const left = json(join(visit, 'session.json'))
  assert.deepEqual(left.inputs, typed, 'the typed paths stay for the day the files are back')
  assert.match(left.processed.inputs.frontcam, /frontcam/)
  assert.match(left.processed.inputs.export, /visit_360\.mp4$/)
  assert.match(
    readFileSync(join(visit, 'qa/report.html'), 'utf8'),
    /Missing files[\s\S]*?front\.mkv \(frontcam\)/,
  )
  assert.equal(tourOf(visit).frames, tour.frames)
  console.log('Files that are gone stop Process until it is told to go on without them')
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
