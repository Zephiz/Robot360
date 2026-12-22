// Robot360 - turn one recording session into a 360 viewer with a QA report.
// usage: node process-session.mjs [session folder] [--redo all|stitch,transcode,front,body,calib,cloud] [--stitch 4k|8k|studio] [--no-wait] [--only stitch]
//   --only stitch: only the stitched 360 export, decode-checked (the wizard's Stitch step).
//   With no export in export\, the Insta360 MediaSDK stitches one (4K unless --stitch 8k; --stitch studio waits for Studio).
//   Without a folder it lists the sessions in the data folder (see lib/paths.mjs) and asks which one.
//   Slow steps are remembered in work\steps.json and skipped next time unless their inputs changed (or --redo).
// The stages are in process\, in the order main() calls them.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { lock } from '../core/store.mjs'
import { sqliteSupport } from './lib/bag.mjs'
import { SESSIONS } from './lib/paths.mjs'
import { findInputs } from './lib/session-inputs.mjs'
import { FFMPEG, FFPROBE, log, probe } from './lib/util.mjs'
import { alignToEdges, fitCamera } from './process/camera-fit.mjs'
import { syncCameras } from './process/cameras.mjs'
import { writeCloud } from './process/cloud.mjs'
import { getExport, stitchOnly } from './process/export.mjs'
import { keepFindings } from './process/findings.mjs'
import {
  describeCloud,
  moveSavedFrames,
  rebuildSite,
  reportDone,
  writeResults,
  writeViewer,
} from './process/results.mjs'
import { gb, startRun } from './process/run.mjs'
import {
  bodyDirection,
  checkCutEnds,
  cutToRoute,
  exportStart,
  readPath,
  robotTrack,
  syncGyro,
} from './process/timing.mjs'
import { makePlaybackCopy } from './process/video.mjs'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(name)
const opt = (name) => {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}
const positional = argv.filter(
  (a, i) => !a.startsWith('--') && !['--redo', '--only', '--stitch'].includes(argv[i - 1]),
)

async function chooseSession() {
  if (positional[0]) {
    const path = resolve(positional[0])
    if (!existsSync(path)) throw new Error(`No such folder: ${path}`)
    return path
  }
  const list = existsSync(SESSIONS)
    ? readdirSync(SESSIONS, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.'))
        .map((d) => join(SESSIONS, d.name))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
    : []
  if (!list.length)
    throw new Error(`No sessions in ${SESSIONS}. Place a copy in the sessions folder first.`)
  if (list.length === 1) return list[0]
  if (!process.stdin.isTTY) throw new Error('Several sessions - give the folder to process.')
  console.log(`Sessions in ${SESSIONS} (newest first):`)
  list.forEach((path, i) => console.log(`  ${i + 1}. ${basename(path)}`))
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await prompt.question('Which one? Type the number and press Enter [1]: ')).trim()
  prompt.close()
  const k = answer ? Number(answer) : 1
  if (!(k >= 1 && k <= list.length)) throw new Error('No such number.')
  return list[k - 1]
}

// Stage 1: which files this run uses. Everything later reads them from here.
function describeInputs(run, inp) {
  const { sess, cfg, id } = run
  if (!inp.map)
    throw new Error(
      `No robot map found. Put the map folder from the robot (map-YYYYMMDD-HHMMSS) into ${join(sess, 'robot')}`,
    )
  if (!inp.insv)
    throw new Error(
      `No X5 video found. Put the VID_..._00_....insv file (and its LRV_ file) into ${join(sess, 'x5')}`,
    )
  const pi = probe(inp.insv)
  log(`  map:          ${inp.map}`)
  log(`  pose log:     ${inp.poselog.length ? inp.poselog.join(', ') : 'none'}`)
  log(
    `  on-board rec: ${inp.bags.length ? inp.bags.join(', ') : 'none (a mapping run needs neither; a route run on an existing map needs one of the two)'}`,
  )
  log(`  X5 original:  ${inp.insv} (${pi.duration.toFixed(1)} s, ${gb(pi.size)})`)
  log(`  X5 preview:   ${inp.lrv || 'none (optional - used to double-check timing)'}`)
  log(
    `  front camera: ${inp.frontcam || 'none (optional - the viewer then has no front-camera panel)'}`,
  )
  log(
    `  rear camera:  ${inp.rearcam || 'none (optional, recorded on the robot)'}${inp.camsJson ? ' (times from robot\\cams.json)' : ''}`,
  )
  log(`  360 export:   ${inp.export || 'not there yet'}`)
  const m = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})?/.exec(basename(inp.insv))
  // X5 clock, this PC's time zone
  const x5Start = m
    ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime() / 1000
    : null
  const recDate = m
    ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : ''
  const title = cfg.title || `${cfg.name || id}${recDate ? ' - ' + recDate : ''}`
  return { pi, x5Start, title }
}

// The same command again, now with the clocks this run measured. It keeps every option except --redo.
function cutAgain(sess) {
  const args = argv.filter(
    (a, i) => !positional.includes(a) && a !== '--redo' && argv[i - 1] !== '--redo',
  )
  const result = spawnSync(
    process.execPath,
    [...process.execArgv, process.argv[1], sess, ...args, '--recut'],
    { stdio: 'inherit', windowsHide: true },
  )
  process.exitCode = result.status ?? 1
}

let run = null
async function main() {
  if ((await sqliteSupport()) === 'flag' && !process.execArgv.includes('--experimental-sqlite')) {
    const result = spawnSync(
      process.execPath,
      ['--experimental-sqlite', '--no-warnings', ...process.execArgv, ...process.argv.slice(1)],
      { stdio: 'inherit', windowsHide: true },
    )
    process.exitCode = result.status ?? 1
    return
  }
  if (!FFMPEG || !FFPROBE)
    throw new Error(
      'ffmpeg / ffprobe not found. Install them with:  winget install Gyan.FFmpeg   (then open a new window)',
    )
  const sess = await chooseSession()
  if (dirname(realpathSync(sess)) !== realpathSync(SESSIONS))
    throw new Error('Process a copy inside the workshop sessions folder.')
  const release = await lock(sess)
  let released = false
  const unlock = () => {
    if (!released) {
      released = true
      release()
    }
  }
  process.once('exit', unlock)
  run = startRun(sess, { flag, opt })
  log(`Robot360 pipeline - session ${run.id}`)

  run.head('Finding the recordings')
  const inp = findInputs(sess, run.cfg)
  if (opt('--only') === 'stitch') {
    run.audit.stage('Stitch and verify')
    return stitchOnly(run, inp)
  }
  const { pi, x5Start, title } = describeInputs(run, inp)

  const path = await readPath(run, inp, { x5Start, duration: pi.duration })
  const { map, plog, KIND } = path
  const gyro = syncGyro(run, { inp, map, plog })

  const exported = await getExport(run, inp, pi)
  if (!exported) return
  const { pe, fps, fpsStr, stitchedBy } = exported
  const { cut, fit } = cutToRoute(run, { inp, map, plog, fit: gyro.fit, pe, fps })
  const video = await makePlaybackCopy(run, { inp, pe, fps, cut })
  const { pano, N } = video

  const start = await exportStart(run, { inp, pi, pe, fps, fpsStr, motRaw: video.motRaw, cut })
  const body = bodyDirection(run, { ...gyro, ...video, fit, fps, E: start.E })
  // Everything below reads the same clocks.
  const clocks = {
    fit,
    fps,
    fpsStr,
    x5Start,
    ...start,
    G: body.G,
    glOk: body.glOk,
    Eg: body.Eg,
    DV: body.DV,
  }
  if (cut && !checkCutEnds(run, { ...clocks, inp, map, cut, N })) {
    log(
      '  an end is off by more than a frame: cutting again with the measured clocks (the 4K copy is made once more)',
    )
    run.finish('recut')
    unlock()
    return cutAgain(sess)
  }

  const cameras = await syncCameras(run, { ...clocks, inp, map, plog, cut })
  const robot = robotTrack(run, { ...clocks, ...gyro, fit, map, plog, KIND, N })
  const placed = fitCamera(run, { ...clocks, ...video, ...body, ...robot, map })
  const cloud = writeCloud(run, { map, fit, track: robot.track, pcd: placed.pcd, fc: placed.fc, N })
  await alignToEdges(run, { ...clocks, ...robot, ...placed, ...cloud, pano, N })
  const cloudInfo = describeCloud({ map, pcd: placed.pcd, ...cloud, KIND })
  const thumbs = await video.previews.ensure(N)

  const result = {
    ...{ title, inp, pi, pe, map, plog, KIND, span: path.span, cut, stitchedBy, pano, N },
    ...{ body: body.body, refF: body.refF, cloudInfo, thumbs, edgesOut: cloud.edgesOut },
    ...clocks,
    ...cameras,
    ...robot,
    ...placed,
  }
  moveSavedFrames(run, result)
  const saveFindings = keepFindings(run, result)
  writeViewer(run, result)
  saveFindings()
  const verdict = writeResults(run, result)
  reportDone(run, verdict)
  await rebuildSite(run)
}

main()
  .then(() => run?.finish('complete'))
  .catch((e) => {
    run?.finish('failed')
    log(`\nERROR: ${e.message}`)
    if (process.env.R360_DEBUG) console.error(e)
    process.exitCode = 1
  })
