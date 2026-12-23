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
import { findInputs, listFiles, matchingPreview } from './lib/session-inputs.mjs'
import { FFMPEG, FFPROBE, endBackground, log, probe, warn } from './lib/util.mjs'
import { readX5Info, recordingOf } from './lib/x5-recording.mjs'
import { alignToEdges, fitCamera } from './process/camera-fit.mjs'
import { camerasAhead, syncCameras } from './process/cameras.mjs'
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
import { routeParts } from './process/parts.mjs'
import { gb, startRun } from './process/run.mjs'
import { cameraRate, measureClocks, previewMotion, readPath, robotTrack, syncGyro } from './process/timing.mjs'
import { makePlaybackCopy, movementWhileChecking } from './process/video.mjs'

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

// The X5 files this run uses, in recording order. The camera starts a new file every 30 minutes, so the files that go
// on from the chosen one belong to the same recording. Files named in session.json are used as they are.
function readRecording(run, inp) {
  const { check, sess } = run
  const route = routeParts(sess, run.cfg)
  if (route) return readParts(run, inp, route)
  if (!inp.insv) return
  const chosen = inp.insvFiles,
    stem = (file) =>
      basename(file)
        .replace(/\.\w+$/, '')
        .toUpperCase(),
    near = chosen ? [] : listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.(insv|mp4)$/i),
    // one clip can be there twice, as .insv and as the .mp4 that came over Wi-Fi
    files = [...(chosen || [inp.insv]), ...near.filter((file) => stem(file) !== stem(inp.insv))]
  const clips = files.flatMap((file) => {
    try {
      const { video, duration, size } = probe(file)
      return [{ file, ...video, duration, size, ...readX5Info(file) }]
    } catch (e) {
      if (chosen || file === inp.insv) throw e
      warn(`${basename(file)} cannot be read and is not used: ${e.message.split('\n')[0]}`)
      return []
    }
  })
  const rec = chosen ? { clips, joins: [], others: [] } : recordingOf(clips, inp.insv)
  inp.clips = rec.clips
  if (!chosen && inp.insv !== rec.clips[0].file)
    inp.lrv = matchingPreview(rec.clips[0].file, join(sess, 'x5'))
  inp.previews = rec.clips.map((c, i) => (i ? matchingPreview(c.file, join(sess, 'x5')) : inp.lrv))
  inp.insv = rec.clips[0].file
  if (rec.clips.length > 1)
    check(
      'X5 files',
      rec.joins.some((j) => j.by !== 'clock') ? 'warn' : 'ok',
      `${rec.clips.length} files make one recording: ${rec.clips.map((c) => basename(c.file)).join(', ')}`,
      rec.joins.some((j) => j.by !== 'clock')
        ? "The camera names them as one recording, but its clock does not run on between them. Check the picture and the robot's position after each join."
        : 'Each file starts, on the camera clock, where the one before it ends.',
    )
  if (rec.clips[0].index > 0)
    check(
      'Start of the X5 recording',
      'warn',
      `${basename(rec.clips[0].file)} is file ${rec.clips[0].index + 1} of its recording`,
      'The files before it are not in this visit. Copy them from the camera into the x5 folder and process again.',
    )
  if (rec.others.length)
    check(
      'Other X5 recordings',
      'warn',
      `not used: ${rec.others.map((c) => basename(c.file)).join(', ')}`,
      'They do not go on from the recording that was used. Process shows one recording for each visit.',
    )
}

// A route that was stopped and continued: the X5 files of every part, one after the other.
function readParts({ check, sess }, inp, { parts, missing }) {
  inp.parts = parts.map((p) => {
    const clips = p.x5.map((file) => ({
        file,
        ...probe(file),
        ...probe(file).video,
        ...readX5Info(file),
      })),
      rec = recordingOf(clips, p.x5[0])
    return { ...p, clips: rec.clips.map((c) => ({ ...c, part: p.part })) }
  })
  inp.clips = inp.parts.flatMap((p) => p.clips)
  inp.previews = inp.clips.map((c) => matchingPreview(c.file, join(sess, 'x5')))
  inp.lrv = inp.previews[0]
  inp.insv = inp.clips[0].file
  inp.bags = parts.map((p) => p.bag)
  for (const cam of ['front', 'rear'])
    inp[cam + 'cam'] = parts.flatMap((p) => p.cams[cam])[0] || null
  check(
    'Stopped and continued',
    missing.length ? 'warn' : 'ok',
    `one run in ${parts.length + missing.length} parts${missing.length ? `; not shown: part ${missing.join(', ')}` : ''}`,
    missing.length
      ? 'A part needs its robot path and its X5 video. Collect them and process again.'
      : 'The timeline marks each stop and how long it was.',
  )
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
  const first = probe(inp.insv),
    pi = {
      ...first,
      duration: inp.clips.reduce((s, c) => s + c.duration, 0),
      size: inp.clips.reduce((s, c) => s + c.size, 0),
    }
  log(`  map:          ${inp.map}`)
  log(`  pose log:     ${inp.poselog.length ? inp.poselog.join(', ') : 'none'}`)
  log(
    `  on-board rec: ${inp.bags.length ? inp.bags.join(', ') : 'none (a mapping run needs neither; a route run on an existing map needs one of the two)'}`,
  )
  log(
    `  X5 original:  ${inp.clips.map((c) => c.file).join(', ')} (${pi.duration.toFixed(1)} s, ${gb(pi.size)})`,
  )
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
  readRecording(run, inp)
  if (opt('--only') === 'stitch') {
    run.audit.stage('Stitch and verify')
    return stitchOnly(run, inp)
  }
  const { pi, x5Start, title } = describeInputs(run, inp)

  const path = await readPath(run, inp, { x5Start, duration: pi.duration })
  const { map, plog, KIND } = path
  const gyro = syncGyro(run, { inp, map, plog })

  // While the graphics card stitches and encodes, the processor makes what does not need the export: the copies of the
  // robot's cameras and the movement in the X5's preview. A failure here is not the end: the stage itself tries again.
  const rate = { fps: pi.video.fps, fpsStr: pi.video.rate, rfps: cameraRate(gyro.imu, pi, pi.video.fps) }
  const ahead = Promise.all([
    camerasAhead(run, { inp, plog, ...rate }),
    previewMotion(run, inp, rate.fpsStr, true),
  ]).catch((e) => log(`  made ahead of time: not done (${e.message.split('\n')[0]})`))
  run.movement = movementWhileChecking(run)

  const exported = await getExport(run, inp, pi)
  if (!exported) return
  const { pe, fps, fpsStr, stitchedBy, turns } = exported
  // Everything below reads the same clocks.
  const clocks = {
    x5Start,
    ...(await measureClocks(run, { ...gyro, inp, pi, pe, turns, map, plog, fps, fpsStr })),
  }
  run.movement.drop()
  const { cut, fit, N, body } = clocks
  const video = await makePlaybackCopy(run, { inp, pe, fps, cut, turns, N })
  const { pano } = video

  await ahead
  const cameras = await syncCameras(run, { ...clocks, inp, map, plog })
  const robot = robotTrack(run, { ...gyro, ...clocks, map, plog, KIND })
  const placed = await fitCamera(run, { ...clocks, ...video, ...robot, map })
  const cloud = writeCloud(run, { map, fit, track: robot.track, pcd: placed.pcd, fc: placed.fc, N })
  await alignToEdges(run, { ...clocks, ...robot, ...placed, ...cloud, pano, N })
  const cloudInfo = describeCloud({ map, pcd: placed.pcd, ...cloud, KIND })
  const thumbs = await video.previews.ensure(N)

  const result = {
    turns,
    ...{ title, inp, pi, pe, map, plog, KIND, span: path.span, cut, stitchedBy, pano, N },
    ...{ body, cloudInfo, thumbs, edgesOut: cloud.edgesOut },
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
    endBackground()
    run?.movement?.drop()
    run?.finish('failed')
    log(`\nERROR: ${e.message}`)
    if (process.env.R360_DEBUG) console.error(e)
    process.exitCode = 1
  })
