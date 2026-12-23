// Stage 8: the robot's front and rear cameras, placed on the time of the 360 video.
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { robotCamClock } from '../lib/session-inputs.mjs'
import { xcorrMotion } from '../lib/sync.mjs'
import { decodeCheck, ffmpeg, fileSig, log, probe, warn } from '../lib/util.mjs'
import { cameraFiles } from './parts.mjs'
import { VERSION, fmtT, part } from './run.mjs'
import { cachedMotion, previewMotion } from './timing.mjs'

// Several files after each other as one video that counts from the first one's first frame. at: s, a file's first frame.
function onePicture(files, zero, toVideo) {
  const chains = files.map(({ at, from, to }, i) => {
    const own = (t) => Math.max(0, t - zero - at).toFixed(4),
      kept = [i && `start=${own(from)}`, to < Infinity && `end=${own(to)}`]
        .filter(Boolean)
        .join(':')
    return `[${i}:v:0]trim=${kept},setpts=(PTS+${at.toFixed(4)}/TB)*${toVideo.toFixed(9)}[p${i}]`
  })
  return `${chains.join(';')};${files.map((_, i) => `[p${i}]`).join('')}interleave=nb_inputs=${files.length}[v]`
}

// What a robot camera's copy and motion are made of. Nothing here needs the 360 export, only its frame rate.
function cameraWork(run, { inp, plog, fps, fpsStr, rfps }, name, only, outName, back = false) {
  const { viewer, videoStep } = run,
    onRobotClock = !!(plog && plog.clock === 'robot'),
    // Seconds on the robot's clock to seconds of the 360 video, whose frames are 0.014% closer together than it says.
    toVideo = rfps / fps,
    exact = toVideo === 1 ? '' : `|clock ${toVideo.toFixed(7)}`,
    // a continued route has a file for each part, on a clock that was moved with the part
    [first, ...later] = plog?.joins
      ? cameraFiles(inp, plog.clocks, name)
      : [{ file: only, shift: 0 }],
    { file } = first,
    clk = robotCamClock(inp, file)
  if (!clk || !onRobotClock) return { file, clk, onRobotClock }
  const zero = clk.epoch0 - first.shift, // clock without stops at this file's first frame
    pf = probe(file),
    rest = later.flatMap((f) => {
      const c = robotCamClock(inp, f.file)
      return c ? [{ ...f, at: c.epoch0 - f.shift - zero }] : []
    }),
    motion = (f, as) => cachedMotion(run, as, f, 80, 60, exact ? rfps.toFixed(6) : fpsStr, back),
    readMotion = async () => {
      let m = await motion(file, name)
      for (const [i, f] of rest.entries()) {
        const own = await motion(f.file, `${name}_file${i + 2}`),
          at = Math.round(f.at * rfps),
          from = Math.max(at, Math.round((f.from - zero) * rfps)),
          all = new Float32Array(Math.max(from, at + own.length))
        all.set(m.slice(0, from))
        all.set(own.slice(from - at), from)
        m = all
      }
      return m
    }
  const out = join(viewer, 'media', outName),
    key = [
      ...[VERSION, fileSig(file), 'vfr-ms' + exact],
      ...rest.map((f) => `${fileSig(f.file)} ${f.at.toFixed(4)} ${(f.from - zero).toFixed(4)}`),
    ].join('|')
  // frames keep their own times (passthrough): the rear camera runs at ~13 fps with gaps, and the robot-clock offset
  // only holds if no frame is added or dropped
  const copy = () =>
    videoStep(
      `${name}_video`,
      key,
      [out],
      () =>
        ffmpeg(
          [
            ...['-y', '-i', file, ...rest.flatMap((f) => ['-i', f.file])],
            ...(rest.length
              ? [
                  '-filter_complex',
                  onePicture([{ ...first, at: 0 }, ...rest], zero, toVideo),
                  '-map',
                  '[v]',
                ]
              : ['-map', '0:v:0', ...(exact ? ['-vf', `setpts=PTS*${toVideo.toFixed(9)}`] : [])]),
            ...['-an', '-fps_mode', 'passthrough', '-enc_time_base', '1/1000'],
            ...[
              '-c:v',
              'libx264',
              '-preset',
              'medium',
              '-crf',
              '22',
              '-g',
              '15',
              '-keyint_min',
              '15',
            ],
            ...['-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '1000'],
            ...['-movflags', '+faststart', '-f', 'mp4', part(out)],
          ],
          { total: pf.duration, label: `${name}-camera copy`, back },
        ),
      (f) => decodeCheck(f, { back }),
    )
  return { file, clk, onRobotClock, zero, toVideo, readMotion, copy, out }
}

const robotCameras = (inp) =>
  [
    /\.mkv$/i.test(inp.frontcam || '') && ['front', inp.frontcam, 'controller.mp4'],
    inp.rearcam && ['rear', inp.rearcam, 'rear.mp4'],
  ].filter(Boolean)

// Camera copies and movement made while the stitcher or the graphics card has the slow work. They land in the step cache,
// where the stages that need them find them. Whatever could not be made ahead is made there, with its own message, so
// every stage waits here first: await previews() or cameras(). A copy that is already in the viewer stays until its own
// stage: the old viewer must keep working when this run fails.
export function workAhead(run, clocks, { previews = false } = {}) {
  const back = { quiet: true } // no percentages between those of the slow work
  const settled = (jobs) => {
    let busy = true
    const all = Promise.allSettled(jobs)
    all.then(() => (busy = false))
    return async (waiting) => {
      if (busy && waiting) {
        log(`  ${waiting}`)
        back.quiet = false
      }
      for (const r of await all)
        if (r.status === 'rejected')
          log(`  not made ahead of time: ${r.reason.message.split('\n')[0]}`)
    }
  }
  return {
    previews: settled(previews ? [previewMotion(run, clocks.inp, clocks.fpsStr, back)] : []),
    cameras: settled(
      robotCameras(clocks.inp).flatMap((cam) => {
        try {
          const work = cameraWork(run, clocks, ...cam, back)
          if (!work.copy) return []
          return [work.readMotion(), ...(existsSync(work.out) ? [] : [work.copy()])]
        } catch (e) {
          return [Promise.reject(e)]
        }
      }),
    ),
  }
}

// Returns front_t = video_t + ctrlOffset when hasFront, and rear_t = video_t + rearOffset unless that is null.
export async function syncCameras(
  run,
  { inp, map, plog, fit, cut, fps, fpsStr, rfps, x5Start, Ef, Eg, expMotion, lrvMotion, ahead },
) {
  const { viewer, check, sections, head, videoStep } = run,
    c0 = cut ? cut.c0 : 0
  head('Syncing the front camera')
  await ahead.cameras('finishing the copies that were started earlier')
  let ctrlOffset = 0,
    hasFront = false,
    fr = null
  // Robot cameras recorded on the robot (lib/frontcam.mjs) carry robot-clock times, the clock of the on-board pose
  // recording. Then robot clock at video_t = R0 + robotOffset + video_t (R0 = first keyframe), so
  // cam_t = video_t + R0 + D + E + G - epoch0, with no picture matching needed. Picture motion is still compared near that
  // offset, as a check only.
  const R0 = map.poses[0].t
  const robotCam = async (name, only, outName) => {
    const work = cameraWork(run, { inp, plog, fps, fpsStr, rfps }, name, only, outName),
      { file, clk, onRobotClock, zero, toVideo } = work
    if (!clk) return null
    if (!onRobotClock) {
      warn(
        `${name} camera: ${basename(file)} has robot-clock times, but the robot path is not from the on-board recording - matched by picture instead`,
      )
      return null
    }
    const off = R0 + fit.D + Eg - zero,
      m = await work.readMotion()
    const ref = lrvMotion || expMotion,
      refOff = lrvMotion ? Ef + c0 : 0
    const L0 = Math.round(off * rfps) - refOff,
      near = xcorrMotion(ref, m, { range: [L0 - Math.round(2 * fps), L0 + Math.round(2 * fps)] })
    const dm = (near.L - L0) / fps
    log(
      `  ${name} camera (${basename(file)}, robot clock): cam_t = video_t ${off >= 0 ? '+' : '-'} ${Math.abs(off).toFixed(3)} s; picture motion agrees within ${dm.toFixed(2)} s (match ${near.r.toFixed(2)})`,
    )
    check(
      `${name[0].toUpperCase() + name.slice(1)} camera timing`,
      Math.abs(dm) <= 0.2 && near.r >= 0.4
        ? 'ok'
        : Math.abs(dm) <= 0.5 || near.r < 0.4
          ? 'warn'
          : 'fail',
      `${off >= 0 ? '+' : '-'}${Math.abs(off).toFixed(3)} s from the robot clock; picture says ${dm >= 0 ? '+' : ''}${dm.toFixed(2)} s more (match ${near.r.toFixed(2)})`,
      'Recorded on the robot with the robot clock, the same clock as the on-board pose recording. The picture comparison is only a check; a still robot gives a weak match.',
    )
    await work.copy()
    return off * toVideo
  }
  const [frontOffset, rearOffset] = await Promise.all([
    /\.mkv$/i.test(inp.frontcam || '') ? robotCam('front', inp.frontcam, 'controller.mp4') : null,
    inp.rearcam ? robotCam('rear', inp.rearcam, 'rear.mp4') : null,
  ])
  if (frontOffset !== null) {
    ctrlOffset = frontOffset
    hasFront = true
  }
  if (inp.rearcam) {
    if (rearOffset === null)
      log(
        `  rear camera ${basename(inp.rearcam)}: no robot-clock time for it (robot\\cams.json) - not shown`,
      )
  }
  if (hasFront) {
    /* front camera already placed from the robot clock */
  } else if (!inp.frontcam) log('  no front-camera video - skipped')
  else {
    const pf = probe(inp.frontcam),
      fMotion = await cachedMotion(run, 'front', inp.frontcam, 80, 60, fpsStr)
    const ref = lrvMotion || expMotion,
      refOff = lrvMotion ? Ef + c0 : 0
    // Both file names carry their start time (X5 VID_YYYYMMDD_HHMMSS, robot app / ShareMe YYYY-MM-DD-HH-MM-SS). Search
    // near that first: on the robot stood still for a minute at the start and the free search latched onto
    // -137.7 s (match 0.93 vs 0.87) where the names say about +11 s. Clocks of the phone/robot and the X5 can differ,
    // so the window is +-45 s; outside it only if nothing inside matches.
    const fm = /(\d{4})-?(\d{2})-?(\d{2})[-_ T](\d{2})[-_:]?(\d{2})[-_:]?(\d{2})/.exec(
      basename(inp.frontcam),
    )
    const fStart = fm
      ? new Date(+fm[1], +fm[2] - 1, +fm[3], +fm[4], +fm[5], +fm[6]).getTime() / 1000
      : null
    const prior =
      x5Start && fStart && Math.abs(x5Start - fStart) < 600
        ? Math.round((x5Start - fStart) * fps) - (lrvMotion ? Ef : -c0)
        : null
    const free = xcorrMotion(ref, fMotion)
    fr = free
    if (prior !== null) {
      const near = xcorrMotion(ref, fMotion, {
        range: [prior - Math.round(45 * fps), prior + Math.round(45 * fps)],
      })
      log(
        `  file names: front camera started ${(x5Start - fStart).toFixed(0)} s before the X5; best match near that ${((near.L + refOff) / fps).toFixed(3)} s (${near.r.toFixed(2)}), anywhere ${((free.L + refOff) / fps).toFixed(3)} s (${free.r.toFixed(2)})`,
      )
      // the free answer on only overlapped the last third of the video (the other two parts had no overlap at all),
      // the one near the file times agreed in all three parts (499 / 499 / 498 frames): trust whichever agrees with itself
      const agrees = (x) => x.windows.every((w) => w.r > 0 && Math.abs(w.L - x.L) <= 3)
      if (near.r >= 0.4 && (agrees(near) || !agrees(free) || near.r >= free.r - 0.1))
        fr = {
          ...near,
          second: agrees(free) && Math.abs(free.L - near.L) > 90 ? free : near.second,
        }
    }
    ctrlOffset = (fr.L + refOff) / fps
    const drift = Math.max(...fr.windows.map((w) => Math.abs(w.L - fr.L)))
    log(
      `  front_t = video_t ${ctrlOffset >= 0 ? '+' : '-'} ${Math.abs(ctrlOffset).toFixed(3)} s (match ${fr.r.toFixed(2)}, next best ${fr.second.r.toFixed(2)}; parts differ by up to ${drift} frames)`,
    )
    const good = fr.r >= 0.6 && fr.second.r < fr.r * 0.75,
      ok2 = fr.r >= 0.4
    check(
      'Front camera timing',
      good ? 'ok' : ok2 ? 'warn' : 'fail',
      `${ctrlOffset >= 0 ? '+' : '-'}${Math.abs(ctrlOffset).toFixed(3)} s (match ${fr.r.toFixed(2)}, next ${fr.second.r.toFixed(2)})`,
      'Movement in the front camera compared with movement in the 360 video. Check the side-by-side pictures below.',
    )
    check(
      'Front camera keeps time',
      drift <= 2 ? 'ok' : 'warn',
      `start / middle / end agree within ${drift} frames`,
      'A growing difference means the front-camera recording drops frames.',
    )
    sections.push({
      title: 'Front camera match in three parts of the run',
      head: ['Part of the 360 video', 'Offset (frames)', 'Match'],
      rows: fr.windows.map((w) => [
        `${fmtT((w.i0 - refOff) / fps)} - ${fmtT((w.i1 - refOff) / fps)}`,
        String(w.L + refOff),
        w.r.toFixed(2),
      ]),
    })
    if (fr.r >= 0.4) {
      hasFront = true
      const ctrl = join(viewer, 'media', 'controller.mp4'),
        key = `${VERSION}|${fileSig(inp.frontcam)}`
      await videoStep('front_video', key, [ctrl], () =>
        ffmpeg(
          [
            '-y',
            '-i',
            inp.frontcam,
            '-map',
            '0:v:0',
            '-an',
            '-c:v',
            'libx264',
            '-preset',
            'medium',
            '-crf',
            '22',
            '-g',
            '15',
            '-keyint_min',
            '15',
            '-sc_threshold',
            '0',
            '-pix_fmt',
            'yuv420p',
            '-movflags',
            '+faststart',
            '-f',
            'mp4',
            part(ctrl),
          ],
          { total: pf.duration, label: 'front-camera copy' },
        ),
      )
    }
  }
  return { ctrlOffset, hasFront, rearOffset }
}
