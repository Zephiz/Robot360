// Lining up the robot, the X5 gyro and the pictures. Every clock offset in a processed visit is decided here.
//   robot_t = x5_t + D          (robot_t counted from the first kept keyframe)
//   x5_t = video_t + E          (video = the playback copy)
//   gyro time = x5_t + G
import { basename, join } from 'node:path'
import { POOR, bodyVerdict, smoothShift } from '../lib/bodyshift.mjs'
import { cutFrames, cutWindow, navSpan, plannerSpan } from '../lib/cut.mjs'
import { activity, gyroBias, yawRate } from '../lib/insv.mjs'
import { drawPath, pathOnMap, readMap } from '../lib/map.mjs'
import { keyframesFromLog, navEvents, poseLogStats, videoWindow } from '../lib/poselog.mjs'
import { choosePath } from '../lib/session-inputs.mjs'
import { audioLag, clockDrift, fitRobot, xcorrMotion } from '../lib/sync.mjs'
import { buildTrack, findEvents, gyroLag } from '../lib/track.mjs'
import { readRecordingImu } from '../lib/x5-recording.mjs'
import {
  audioClip,
  ffSync,
  fileSig,
  log,
  motionSignal,
  probe,
  readJson,
  warn,
  writeJson,
} from '../lib/util.mjs'
import { bridgeTurns, continuousPath, spell } from './parts.mjs'
import { VERSION, fmtT } from './run.mjs'
import { readMovement } from './video.mjs'

const CUT_NOTE =
  'The stitched export and the X5 originals stay whole; only the viewer copy is cut. --no-cut (or session.json "cut": false) keeps everything.'
// s, X5 gyro clock ahead of the video frames when it cannot be measured and the X5 did not write its first frame's time
// (test capture, fitted on a door). The time it writes was within 0.1 s of the measured one on 6 clips.
const GYRO_LAG_DEFAULT = 0.19
const AAC_DELAY = 0 // s - audio lag of an untrimmed Studio export against the .insv
const AAC_FRAME = 1024 / 48000 // s - one AAC frame of the X5's 48 kHz audio (the encoder delay, see step 6)

export async function readPath(run, inp, { x5Start, duration }) {
  const { viewer, qa, check, images, head } = run
  head('Reading the robot map and path')
  const plog = inp.parts
    ? await continuousPath(inp, readRecordingImu(inp.clips).fps)
    : await choosePath(inp, x5Start, duration)
  if (inp.parts) inp.joins = plog.joins
  const map = readMap(inp.map, { needPoses: !plog })
  const KIND = plog ? 'Route' : 'Mapping',
    mappingPoses = map.poses
  if (plog) {
    const kf = keyframesFromLog(plog.samples)
    if (kf.length < 5)
      throw new Error(
        `The ${plog.label} has only ${kf.length} localised poses (${plog.samples.length} in all) - was the robot localised on its map, and was robot360 log running during the run?`,
      )
    map.poses = kf
    map.posesFile = plog.files.join(', ')
    map.extraSessions = 0
    log(
      `  path from the ${plog.label}: ${plog.samples.length} poses -> ${kf.length} keyframes${plog.bad ? ` (${plog.bad} unreadable lines skipped)` : ''}`,
    )
    if (mappingPoses.length)
      log(
        `  (the map's own mapping path, ${mappingPoses.length} keyframes in poses.txt, is not used)`,
      )
  }
  if (!map.cloud)
    throw new Error(`${inp.map} has no full_cloud.pcd - copy the whole map folder from the robot.`)
  const onMap = pathOnMap(map),
    span = map.poses.at(-1).t - map.poses[0].t
  log(
    `  ${map.poses.length} keyframes over ${span.toFixed(1)} s, grid ${map.W} x ${map.H} at ${map.res} m`,
  )
  check(
    'Map and path line up',
    onMap.free >= 0.95 ? 'ok' : onMap.free >= 0.8 ? 'warn' : 'fail',
    `${(onMap.free * 100).toFixed(0)}% of keyframes on open floor`,
    'The robot path should run through open floor on its own map.',
  )
  if (map.extraSessions)
    check(
      'Map sessions',
      'warn',
      `${map.extraSessions + 1} sessions in the map`,
      'Only the first mapping session is used.',
    )
  if (x5Start) {
    // A route run on an existing map still carries the old mapping run's poses.txt: catch it being used by mistake.
    const dh = (map.poses[0].t - x5Start) / 3600,
      when = (t) =>
        new Date(t * 1000).toLocaleString('en-GB', {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        })
    if (Math.abs(dh) > 6)
      check(
        'Robot path is from this run',
        plog ? 'warn' : 'fail',
        `path starts ${when(map.poses[0].t)}, X5 recording ${when(x5Start)}`,
        plog
          ? `The ${plog.clock} clock (${plog.label}) and the X5 clock are far apart; check the X5 date and time.`
          : "This map's poses.txt is from another run. A route run on an existing map needs a pose log: robot360 log during the run (robot\\pose_log.jsonl).",
      )
    else
      check(
        'Robot path is from this run',
        'ok',
        `path starts ${(dh * 60).toFixed(0)} min from the X5 start`,
        plog
          ? `${plog.label} (${plog.clock} clock) against the X5 file name (X5 clock).`
          : 'Mapping path (robot clock) against the X5 file name (X5 clock).',
      )
  }
  drawPath(map, join(qa, 'path.png'))
  ffSync(['-i', map.pgm, join(viewer, 'data', 'occ_grid.png')])
  images.push({
    src: 'path.png',
    caption:
      'Robot path on its own floor plan (green = start, orange = end, blue ticks = heading at each keyframe).',
  })
  return { map, plog, KIND, span }
}

export function syncGyro(run, { inp, map, plog }) {
  const { check, sections, head } = run
  head('Syncing the X5 to the robot (gyro vs. robot turns)')
  const imu = readRecordingImu(inp.clips)
  let act = activity(imu)
  const gb_ = gyroBias(imu, act),
    seen = yawRate(imu, gb_.bias),
    W = plog?.joins ? bridgeTurns(imu, seen, plog) : seen
  log(`  ${imu.n} motion samples (${imu.rate.toFixed(0)} per s); gyro zero from ${gb_.from}`)
  let fit = fitRobot(imu, W, map.poses),
    routeCover = null
  if (plog) {
    // The logger usually runs longer than the X5. Measure how much of the robot's movement the video holds, then keep
    // only the keyframes inside the video and fit again (robot_t is counted from the first kept keyframe).
    const vw = videoWindow(map.poses, fit.D, imu.T[imu.n - 1]),
      kept = vw.kept
    routeCover = vw.cover
    if (kept.length >= 5 && kept.length < map.poses.length) {
      log(`  robot path trimmed to the video: ${kept.length} of ${map.poses.length} keyframes`)
      map.poses = kept
      fit = fitRobot(imu, W, map.poses)
    }
  }
  // A long walk also shows how much faster one clock runs than the other. The X5's times are put on the robot's rate,
  // so one offset holds from the first turn to the last.
  const drift = clockDrift(imu, W, map.poses, fit)
  if (drift) {
    const over = drift.rate * imu.T[imu.n - 1],
      sure = drift.spread <= 0.15 && Math.abs(drift.rate) < 3e-4
    if (sure) {
      for (let i = 0; i < imu.n; i++) imu.T[i] *= 1 + drift.rate
      imu.fps /= 1 + drift.rate
      act = activity(imu)
      fit = fitRobot(imu, W, map.poses)
    }
    check(
      'X5 and robot clocks keep time',
      sure ? 'ok' : 'warn',
      `${over >= 0 ? '+' : ''}${over.toFixed(2)} s over the recording${sure ? ', corrected' : ', not steady enough to correct'}`,
      `The offset measured in ${drift.parts.length} parts of the walk, within ${drift.spread.toFixed(2)} s of an even drift.`,
    )
  }
  log(
    `  robot_t = x5_t ${fit.D >= 0 ? '+' : '-'} ${Math.abs(fit.D).toFixed(3)} s; turn match ${fit.rms.toFixed(2)} deg per keyframe (next best offset ${fit.runnerUp.D.toFixed(1)} s: ${fit.runnerUp.rms.toFixed(2)} deg)`,
  )
  check(
    'X5 <-> robot timing',
    fit.rms <= 1.5 ? 'ok' : fit.rms <= 3 ? 'warn' : 'fail',
    `x5 gyro_t = robot_t ${-fit.D >= 0 ? '+' : '-'} ${Math.abs(fit.D).toFixed(3)} s (match ${fit.rms.toFixed(2)} deg/keyframe)`,
    'Every robot turn between keyframes compared with the X5 gyro over the same moment. Under 1.5 deg is good.',
  )
  const sep = fit.runnerUp.rms / Math.max(0.01, fit.rms)
  check(
    'Timing is unambiguous',
    sep >= 2 ? 'ok' : sep >= 1.4 ? 'warn' : 'fail',
    `next best offset fits ${sep.toFixed(1)}x worse`,
    'If another offset fits almost as well, do the sync turns more clearly next time.',
  )
  if (!plog)
    check(
      'X5 covered the whole mapping run',
      fit.inVideo >= 0.97 ? 'ok' : 'warn',
      `${(fit.inVideo * 100).toFixed(0)}% of the robot path is in the video`,
      'Start the X5 before mapping starts and stop it after.',
    )
  else {
    check(
      'X5 covered the whole route',
      routeCover >= 0.97 ? 'ok' : 'warn',
      `${(routeCover * 100).toFixed(0)}% of the robot's logged movement is in the video`,
      'Start the X5 before the robot sets off and stop it after the robot has stopped.',
    )
    const r0 = map.poses[0].t,
      st = poseLogStats(plog, r0 + fit.D, r0 + fit.D + imu.T[imu.n - 1])
    log(
      `  ${plog.label} during the video: ${st.n} poses, ${st.rate.toFixed(1)} per s, longest gap ${st.maxGap.toFixed(1)} s, ${st.locKnown ? `${st.lost} not localised` : 'localisation not reported'}${st.rttMedian !== null ? `, reply ${st.rttMedian} ms` : ''}`,
    )
    check(
      plog.onboard ? 'On-board recording' : 'Pose log',
      st.rate >= 8 && st.maxGap <= 2 ? 'ok' : st.rate >= 4 && st.maxGap <= 5 ? 'warn' : 'fail',
      `${st.rate.toFixed(1)} poses per s during the video, longest gap ${st.maxGap.toFixed(1)} s`,
      plog.onboard
        ? 'Recorded on the robot itself (ros2 bag), so Wi-Fi drops leave no gaps.'
        : 'From the laptop pose logger. Gaps mean the Wi-Fi dropped; the track is filled in across them from the X5 gyro.',
    )
    if (st.locKnown)
      check(
        'Robot localised',
        st.lostShare <= 0.01 && st.lostRun <= 2 ? 'ok' : st.lostShare <= 0.05 ? 'warn' : 'fail',
        `${((1 - st.lostShare) * 100).toFixed(1)}% of poses localised${st.confMedian !== null ? `, confidence median ${st.confMedian}` : ''}`,
        'The robot reports when it has lost its place on the map; those poses are left out.',
      )
  }
  check(
    'Gyro scale',
    Math.abs(fit.lsbPerDps / 16.4 - 1) <= 0.05 ? 'ok' : 'warn',
    `${fit.lsbPerDps.toFixed(2)} units per deg/s (nominal 16.4)`,
    'A far-off value means the match latched onto the wrong turns.',
  )
  sections.push({
    title: 'Biggest robot turns: robot map vs. X5 gyro',
    text: 'Each row is one turn between two robot keyframes. Both columns should agree within a degree or two.',
    head: [
      'Robot time (s)',
      'X5 video time (s)',
      'Robot turned (deg)',
      'X5 turned (deg)',
      'Difference',
    ],
    rows: fit.turns.map((t) => [
      `${t.a.toFixed(1)}-${t.b.toFixed(1)}`,
      `${(t.a - fit.D).toFixed(1)}-${(t.b - fit.D).toFixed(1)}`,
      t.robot.toFixed(1),
      t.camera.toFixed(1),
      (t.camera - t.robot).toFixed(1),
    ]),
  })
  return { imu, act, gb_, W, seen, fit }
}

// The viewer keeps only the route itself: from the moment the robot reaches point 1 to the moment it stops at the
// last point, with no margins (lib/cut.mjs; the export and the originals stay whole). Off with --no-cut or
// session.json "cut": false; mapping runs are never cut. Returns the route on the robot clock, or null.
function routeWindow({ sess, cfg, flag }, plog) {
  if (!plog || flag('--no-cut') || cfg.cut === false) return null
  // the wizard's navigation log first, else the planner path in the on-board recording (runs before 14:30)
  const nav =
    plog.clock === 'robot'
      ? (!plog.joins && navSpan(join(sess, 'robot', 'navstate.jsonl'))) || plannerSpan(plog.planner)
      : null
  const w = cutWindow({ samples: plog.samples, nav })
  if (!w) log('  could not tell where the route starts and ends: the whole video is kept')
  return w && { ...w, nav: !!nav }
}

// cut.c0 = the export frame that becomes the viewer's frame 0. R: robot clock at export frame 0.
// The fit moves with the first keyframe kept, so it is returned too.
function cutToRoute({ check }, { map, w, R, fit, pe, fps, frames }) {
  const { c0, c1 } = frames
  const cut = {
    ...{ c0, c1, from: +(c0 / fps).toFixed(3), to: +(c1 / fps).toFixed(3) },
    ...{ full: +pe.duration.toFixed(3), how: w.how, nav: w.nav, start: w.start, end: w.end },
  }
  // keyframes outside the kept part would draw the set-up and the walk back on the floor plan: keep 1 s around it.
  // robot_t is counted from the first keyframe, so the fit's offset moves with it.
  const kept = map.poses.filter((p) => p.t >= w.from - 1 && p.t <= w.to + 1)
  if (kept.length >= 5 && kept.length < map.poses.length) {
    fit = { ...fit, D: fit.D + map.poses[0].t - kept[0].t, robotT0: kept[0].t }
    map.poses = kept
    log(`  robot path cut to the route: ${kept.length} keyframes kept`)
  }
  log(
    `  kept ${fmtT(cut.from)} - ${fmtT(cut.to)} of the ${fmtT(pe.duration)} export (frames ${c0}-${c1 - 1}); start: ${w.how.start}, end: ${w.how.end}`,
  )
  check(
    'Cut to the route',
    'ok',
    `${fmtT(cut.to - cut.from)} kept of ${fmtT(pe.duration)}: ${fmtT(cut.from)} before the start and ${fmtT(pe.duration - cut.to)} after the end left out`,
    `Start: ${w.how.start}; end: ${w.how.end}. ${CUT_NOTE}`,
  )
  return { cut, fit }
}

// The export frames of one second of the camera's clock. The video says 24 but the X5 takes 24.003 (lib/insv.mjs), so
// everything that turns a frame into a time on the gyro or robot clock uses this, and the viewer's own times use fps.
export function cameraRate(imu, original, fps) {
  const rate = imu.fps / original.video.fps
  return Math.abs(rate - 1) < 0.001 ? fps * rate : fps
}

const MARGIN = 2 // s read on both sides of the expected route, for a clock that is measured a little differently

// Every clock, and the cut, measured from small streams of the export before the slow 4K copy is made. So the copy is
// made once, with the final cut. The first look uses the lag the X5 wrote; only when the measured route runs outside
// what was read (an export whose start was trimmed, without sound) is it read again.
export async function measureClocks(
  run,
  { inp, pi, pe, turns, map, plog, imu, seen, gb_, fit, fps, fpsStr },
) {
  const { head, check } = run,
    rfps = cameraRate(imu, pi, fps),
    w = routeWindow(run, plog),
    total = pe.video.frames || Math.round(pe.duration * fps),
    still = (gb_.still[0] + gb_.still[1]) / 2
  if (rfps !== fps)
    log(
      `  the X5 takes ${rfps.toFixed(4)} frames per second, not ${fps}: ${(((rfps / fps - 1) * 1800) / (rfps / fps)).toFixed(2)} s over 30 minutes, corrected`,
    )
  const at = ({ Ef, G }) => map.poses[0].t + fit.D + G + Ef / rfps,
    framesOf = (clock) => w && cutFrames(w, { R: at(clock), fps: rfps, frames: total }),
    contains = (span, c) => !span || (c && c.c0 >= span.c0 && c.c1 <= span.c1)
  head('Checking the export starts at the first recorded frame')
  const sound = await soundStart(inp, pi, pe, fps)
  let clock = { Ef: sound.frames ?? 0, G: imu.lag ?? GYRO_LAG_DEFAULT },
    moved,
    span,
    start,
    lag,
    frames
  head('Tracking which way the robot faces in every frame')
  for (let look = 0; look < 2; look++) {
    const guess = framesOf(clock),
      room = Math.round(MARGIN * fps)
    span = guess && { c0: Math.max(0, guess.c0 - room), c1: Math.min(total, guess.c1 + room) }
    // The picture the others are compared with: while the robot stood still, or the first one of the route. In the margin
    // before it the robot may be turning.
    const refOf = (c0) =>
      Math.max((guess?.c0 ?? 0) - c0, Math.round((still - clock.Ef / rfps) * rfps) - c0)
    moved = await readMovement(run, { inp, pe, fps, turns, span, refOf })
    const c0 = span?.c0 || 0
    start = await exportStart(run, { inp, fps, fpsStr, sound, expMotion: moved.motion, c0 })
    // neither the picture nor the gyro saw what happened while a route was stopped
    const sm = smoothShift({ ...moved.body, jumps: [] })
    lag = gyroLag({ imu, W: seen, sm, fps: rfps, E: (start.Ef + c0) / rfps })
    clock = { Ef: start.Ef, G: lagOf(lag, imu) }
    frames = framesOf(clock)
    if (contains(span, frames)) break
    if (look)
      throw new Error(
        'The route could not be found in the export: its start and the robot clock do not agree.',
      )
    log('  the route is outside the part that was read: reading again with the measured clocks')
  }
  let cut = null
  if (frames) ({ cut, fit } = cutToRoute(run, { map, w, R: at(clock), fit, pe, fps, frames }))
  else if (w) log('  the video already holds only the route: nothing to cut')
  const body = keepFrames(moved.body, cut, span),
    N = body.frames,
    from = (cut?.c0 || 0) - (span?.c0 || 0),
    E = (start.Ef + (cut?.c0 || 0)) / rfps, // x5_t = video_t + E (video = the 4K copy: export frame c0 is its frame 0)
    { G } = clock,
    glOk = lag.r >= 0.5 && !lag.edge,
    Eg = E + G,
    DV = fit.D + G // DV: robot_t = video x5_t + DV
  log(
    `  match ${body.nccMean.toFixed(3)} on average; ${(body.lowShare * 100).toFixed(1)}% of frames poor; ${body.stablePixels} robot pixels used`,
  )
  check(
    'Robot body tracking',
    bodyVerdict(body),
    `match ${body.nccMean.toFixed(2)}, ${(body.lowShare * 100).toFixed(1)}% poor frames, robot in ${Math.round((body.stablePixels / body.of) * 100)}% of the strip`,
    'The robot body at the bottom of the 360 picture shows which way the robot faces. Poor frames are filled in from their neighbours.',
  )
  log(
    `  X5 gyro clock ${G >= 0 ? 'ahead of' : 'behind'} the video frames by ${Math.abs(G).toFixed(3)} s (turning matches ${lag.r.toFixed(2)}; ${lag.r0.toFixed(2)} without the correction)`,
  )
  log(`  video vs. robot: robot_t = x5_t ${DV >= 0 ? '+' : '-'} ${Math.abs(DV).toFixed(3)} s`)
  check(
    'X5 gyro clock vs. video',
    glOk ? 'ok' : 'warn',
    glOk
      ? `gyro ${G.toFixed(2)} s ${G >= 0 ? 'ahead' : 'behind'}, corrected (turning match ${lag.r.toFixed(2)}, ${lag.r0.toFixed(2)} before)`
      : `could not be measured (match ${lag.r.toFixed(2)}): ${G} s assumed`,
    'The X5 counts its gyro time from frames the video does not keep. Measured from the robot body turning in the picture against the gyro; without it the floor path and the heading run late and swing at every turn.',
  )
  const clocks = { fit, fps, fpsStr, rfps, E, Ef: start.Ef, G, glOk, Eg, DV }
  if (cut) checkCutEnds(run, { ...clocks, map, cut, N })
  return {
    ...clocks,
    ...{ cut, N, body, sm: smoothShift(body), refF: body.ref, bodyKey: moved.key },
    lrvMotion: start.lrvMotion,
    expMotion: moved.motion.slice(from, from + N),
  }
}

const lagOf = (gl, imu) =>
  gl.r >= 0.5 && !gl.edge ? +gl.lag.toFixed(3) : +(imu.lag ?? GYRO_LAG_DEFAULT).toFixed(3)

// The tracked directions of the frames that are kept, counted from their own reference frame.
function keepFrames(body, cut, span) {
  if (!cut) return body
  const from = cut.c0 - (span?.c0 || 0),
    N = cut.c1 - cut.c0,
    ref = Math.max(0, Math.min(N - 1, body.ref - from)),
    ncc = body.ncc.slice(from, from + N),
    zero = body.deg[from + ref]
  return {
    ...{
      ...body,
      ref,
      ncc,
      frames: N,
      jumps: (body.jumps || []).map((j) => ({ ...j, f: j.f - from })),
    },
    deg: body.deg.slice(from, from + N).map((v) => +(v - zero).toFixed(3)),
    nccMean: ncc.reduce((s, v) => s + v, 0) / N,
    lowShare: ncc.filter((v) => v < POOR).length / N,
  }
}

export async function cachedMotion(run, name, file, w, h, fpsStr, back = false) {
  const { work, steps, done, audit } = run
  const out = join(work, `motion_${name}.json`),
    key = `${VERSION}|${fileSig(file)}|${fpsStr}`
  if (done('motion_' + name, key, [out])) {
    if (!run.made.has('motion_' + name)) audit.reuse('motion_' + name)
    return readJson(out)
  }
  const m = await motionSignal(file, w, h, {
    fps: fpsStr,
    total: back ? 0 : probe(file).duration,
    label: `motion of ${basename(file)}`,
    back,
  })
  writeJson(out, m)
  steps.mark('motion_' + name, key)
  run.made.add('motion_' + name)
  return m
}

// How much later the export's sound starts than the original's, in seconds and whole frames (null: no usable sound).
async function soundStart(inp, pi, pe, fps) {
  if (!pe.audio || !pi.audio) return { frames: null }
  let aE
  try {
    aE = audioLag(await audioClip(inp.insv, 0, 90), await audioClip(inp.export, 0, 40), 45)
    log(`  sound vs. X5 original: ${(aE.lag * 1000).toFixed(1)} ms (match ${aE.r.toFixed(2)})`)
  } catch (e) {
    warn('sound check skipped: ' + e.message.split('\n')[0])
  }
  // Sound decides (it is sample-accurate; on test capture the picture match said -1 frame where sound and a careful
  // hand check both said 0). Picture motion is used only without sound, and only for trims of 2 frames or more.
  // The sound reading is uncertain by one AAC frame (1024 samples, 21.3 ms = 0.64 video frames): the camera's AAC
  // encoder delay is not marked in the .insv while Studio's is marked in the export, and ffmpeg builds differ in what
  // they skip (test capture: -1.6 ms on the laptop, -23.0 ms with ffmpeg 9.1 on the gaming PC). An export can only start on
  // a whole frame, so of lag and lag +/- 1024 samples the reading that lands closest to a whole frame is used.
  if (!aE || aE.r <= 0.3) return { frames: null }
  const c = [0, AAC_FRAME, -AAC_FRAME]
    .map((d) => {
      const l = aE.lag + d,
        x = (l - AAC_DELAY) * fps
      return { l, f: Math.round(x), off: Math.abs(x - Math.round(x)) }
    })
    .reduce((p, q) => (q.off < p.off - 0.05 ? q : p)) // ties keep the reading as measured
  if (c.l !== aE.lag)
    log(
      `  sound, allowing for the 1024-sample AAC delay: ${(c.l * 1000).toFixed(1)} ms = ${c.f} frames`,
    )
  return { frames: c.f, lag: c.l }
}

// Movement in the X5's small preview files, one after the other; null unless every file of the recording has one.
export async function previewMotion(run, { clips, previews }, fpsStr, back = false) {
  const files = previews
  if (!files.every(Boolean)) return null
  let all = []
  for (const [i, file] of files.entries()) {
    const m = await cachedMotion(run, i ? `lrv_file${i + 1}` : 'lrv', file, 160, 80, fpsStr, back)
    // a preview can be a frame longer or shorter than its recording
    const last = i === files.length - 1
    all = all.concat(last ? m : Array.from({ length: clips[i].frames }, (_, k) => m[k] ?? m.at(-1)))
  }
  return all
}

// Was the start of the export trimmed? Ef = export frames missing at the start. c0: export frame of expMotion[0].
async function exportStart(run, { inp, fps, fpsStr, sound, expMotion, c0 }) {
  const { check } = run,
    { frames: aFrames, lag: aLag } = sound
  const lrvMotion = await previewMotion(run, inp, fpsStr)
  let Ef = 0,
    mE = null
  // with a cut, picture frame i is export frame i + c0, so the preview offset carries c0 (taken off again below)
  if (lrvMotion && c0 - 300 < lrvMotion.length - 600) {
    mE = xcorrMotion(expMotion, lrvMotion, {
      range: [c0 - 300, Math.min(lrvMotion.length - 600, c0 + Math.round(120 * fps))],
    })
    mE.L -= c0
    log(`  picture motion vs. X5 preview: offset ${mE.L} frames (match ${mE.r.toFixed(2)})`)
  }
  const mOk = !!(mE && mE.r > 0.5)
  if (aFrames !== null) Ef = aFrames
  else if (mOk) Ef = Math.abs(mE.L) >= 2 ? mE.L : 0
  else
    check(
      'Export start',
      'warn',
      'could not be checked',
      'No X5 preview (LRV) and no usable sound - assuming the start was not trimmed.',
    )
  if (mOk || aFrames !== null) {
    const agree = !(mOk && aFrames !== null) || Math.abs(mE.L - aFrames) <= 1
    check(
      'Export start',
      Ef === 0 && agree ? 'ok' : 'warn',
      Ef === 0
        ? 'starts at frame 0 of the recording'
        : `starts ${Ef} frames (${(Ef / fps).toFixed(2)} s) into the recording - corrected`,
      `${mE ? `picture: ${mE.L} frames` : ''}${mE && aFrames !== null ? ', ' : ''}${aFrames !== null ? `sound: ${(aLag * 1000).toFixed(0)} ms` : ''}${agree ? '' : ' - the two disagree; check the export settings'}`,
    )
  }
  return { Ef, lrvMotion }
}

// Exact cut (no margins): where the first and last frames really are on the robot clock, now that the export start and
// the gyro lag are measured. Each end should be within one frame before its event; this is the landmark test's number.
function checkCutEnds(run, { map, fit, cut, N, rfps, Eg }) {
  const { check } = run
  const first = map.poses[0].t + fit.D + Eg,
    last = first + (N - 1) / rfps,
    f1 = 1 / rfps + 0.02
  const dS = first - cut.start,
    dE = last - cut.end,
    sgn = (d) => `${d >= 0 ? '+' : '-'}${Math.abs(d).toFixed(2)} s`
  const okS = dS <= 0.02 && dS > -f1,
    okE = dE <= 0.02 && dE > -f1
  cut.ends = { firstMinusStart: +dS.toFixed(3), lastMinusEnd: +dE.toFixed(3) }
  log(
    `  cut ends on the measured clocks: first frame ${sgn(dS)} from the route start, last frame ${sgn(dE)} from the route end`,
  )
  check(
    'Cut ends',
    okS && okE ? 'ok' : 'warn',
    `first frame ${sgn(dS)} from the route start, last frame ${sgn(dE)} from the route end`,
    `Exact cut, no margins. A + start means the arrival at point 1 is cut off; a - end means the stop at the last point is cut off. Check both against a landmark; if both are off the same way, correct that offset (then --redo transcode) before adding margins.`,
  )
}

export function robotTrack(run, { imu, W, act, map, plog, KIND, fit, cut, N, fps, rfps, Ef, Eg }) {
  const { check, head } = run,
    toVideo = rfps / fps // seconds of the camera's clock to seconds of the video
  head('Building the robot track')
  const track = buildTrack({
    imu,
    W,
    k: fit.k,
    D: fit.D,
    act,
    poses: map.poses,
    frames: N,
    fps: rfps,
    E: Eg,
  })
  for (const k of track.keyframes) k.t *= toVideo
  const heading = track.rows.map((r) => r[2]),
    events = findEvents(track.rows, heading, track.keyframes, fps, KIND)
  if (plog) {
    // task points reached (navigation state 1007/1 -> "point reached"), in export time
    const r0 = map.poses[0].t
    for (const e of navEvents(plog)) {
      const t = (e.t - r0 - fit.D - Eg) * toVideo
      if (e.status === 4 && t >= 0 && t <= N / fps)
        events.push({ t: +t.toFixed(2), label: `Task point ${e.point} reached` })
    }
    for (const j of plog.joins || []) {
      const t = (j.frame - Ef - (cut?.c0 || 0)) / fps
      if (t > 0 && t < N / fps)
        events.push({
          t: +t.toFixed(2),
          label: `Stopped for ${spell(j.lost)}, then part ${j.part}`,
        })
    }
    events.sort((a, b) => a.t - b.t)
  }
  log(
    `  gyro drift corrected to the keyframes: ${track.driftRms.toFixed(2)} deg rms (max ${track.driftMax.toFixed(1)})`,
  )
  log(`  events: ${events.map((e) => `${e.label} ${fmtT(e.t)}`).join(', ')}`)
  const syncTurns = events.filter((e) => e.label.startsWith('Sync turn')).length
  check(
    'Sync turns found',
    syncTurns === 2 ? 'ok' : 'warn',
    `${syncTurns} of 2`,
    'Turning on the spot at the start and end makes the timing match reliable.',
  )
  check(
    'Gyro drift',
    track.driftMax <= 5 ? 'ok' : 'warn',
    `${track.driftRms.toFixed(2)} deg rms, max ${track.driftMax.toFixed(1)} deg`,
    'Difference between the X5 gyro heading and the robot keyframe heading, corrected between keyframes.',
  )
  return { track, heading, events }
}
