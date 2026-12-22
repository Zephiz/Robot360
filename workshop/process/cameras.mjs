// Stage 8: the robot's front and rear cameras, placed on the time of the 360 video.
import { basename, join } from 'node:path'
import { robotCamClock } from '../lib/session-inputs.mjs'
import { xcorrMotion } from '../lib/sync.mjs'
import { ffmpeg, fileSig, log, probe, warn } from '../lib/util.mjs'
import { VERSION, fmtT, part } from './run.mjs'
import { cachedMotion } from './timing.mjs'

// Returns front_t = video_t + ctrlOffset when hasFront, and rear_t = video_t + rearOffset unless that is null.
export async function syncCameras(
  run,
  { inp, map, plog, fit, cut, fps, fpsStr, rfps, x5Start, Ef, Eg, expMotion, lrvMotion },
) {
  const { viewer, check, sections, head, videoStep } = run,
    c0 = cut ? cut.c0 : 0
  head('Syncing the front camera')
  let ctrlOffset = 0,
    hasFront = false,
    fr = null
  // Robot cameras recorded on the robot (lib/frontcam.mjs) carry robot-clock times, the clock of the on-board pose
  // recording. Then robot clock at video_t = R0 + robotOffset + video_t (R0 = first keyframe), so
  // cam_t = video_t + R0 + D + E + G - epoch0, with no picture matching needed. Picture motion is still compared near that
  // offset, as a check only.
  const R0 = map.poses[0].t,
    onRobotClock = !!(plog && plog.clock === 'robot')
  // Seconds on the robot's clock to seconds of the 360 video, whose frames are 0.014% closer together than it says.
  const toVideo = rfps / fps,
    exact = toVideo === 1 ? '' : `|clock ${toVideo.toFixed(7)}`
  const robotCam = async (name, file, outName) => {
    const clk = robotCamClock(inp, file)
    if (!clk) return null
    if (!onRobotClock) {
      warn(
        `${name} camera: ${basename(file)} has robot-clock times, but the robot path is not from the on-board recording - matched by picture instead`,
      )
      return null
    }
    const off = R0 + fit.D + Eg - clk.epoch0,
      pf = probe(file)
    const m = await cachedMotion(run, name, file, 80, 60, exact ? rfps.toFixed(6) : fpsStr),
      ref = lrvMotion || expMotion,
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
    const out = join(viewer, 'media', outName),
      key = `${VERSION}|${fileSig(file)}|vfr-ms${exact}`
    // frames keep their own times (passthrough): the rear camera runs at ~13 fps with gaps, and the robot-clock offset
    // only holds if no frame is added or dropped
    await videoStep(`${name}_video`, key, [out], () =>
      ffmpeg(
        [
          '-y',
          '-i',
          file,
          '-map',
          '0:v:0',
          '-an',
          ...(exact ? ['-vf', `setpts=PTS*${toVideo.toFixed(9)}`] : []),
          '-fps_mode',
          'passthrough',
          '-enc_time_base',
          '1/1000',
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
          '-video_track_timescale',
          '1000',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          part(out),
        ],
        { total: pf.duration, label: `${name}-camera copy` },
      ),
    )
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
