// A route that was stopped and continued is one run. Each part has its own robot recording, X5 recording and camera
// files, with time lost in between. Here every part is matched to the robot on its own, and the lost time is taken out of
// the robot's clock. After that the rest of Process sees one recording and one path.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { findBags, readBagPoses } from '../lib/bag.mjs'
import { activity, gyroBias, yawRate } from '../lib/insv.mjs'
import { keyframesFromLog, videoWindow } from '../lib/poselog.mjs'
import { fitRobot } from '../lib/sync.mjs'
import { log } from '../lib/util.mjs'
import { readRecordingImu, startsOf } from '../lib/x5-recording.mjs'

const wrap = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180
export const spell = (seconds) => {
  const s = Math.round(seconds)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

// The parts Collect wrote down (session.json run.parts and run.x5Files) that have both a path and a video here, or null
// for a run without a stop. `missing` names the parts that cannot be shown.
export function routeParts(sess, { run, inputs = {} }) {
  if (!(run?.parts?.length > 1) || inputs.insv || inputs.bag || inputs.export) return null
  const all = run.parts.map(({ part, bag, cams = [] }) => ({
    part,
    bag: bag ? findBags(join(sess, 'robot', bag))[0] : undefined,
    x5: (run.x5Files || [])
      .filter((f) => f.part === part)
      .map((f) => join(sess, 'x5', f.name))
      .filter((f) => existsSync(f)),
    cams: Object.fromEntries(
      ['front', 'rear'].map((cam) => [
        cam,
        cams
          .filter((f) => f.startsWith(cam))
          .map((f) => join(sess, cam + 'cam', f))
          .filter((f) => existsSync(f)),
      ]),
    ),
  }))
  const parts = all.filter((p) => p.bag && p.x5.length)
  // Choosing files by size here could put one part's video on another part's path
  if (!parts.length)
    throw new Error(
      'No part of this route has both its robot path and its X5 video. Collect them and process again.',
    )
  return { parts, missing: all.filter((p) => !parts.includes(p)).map((p) => p.part) }
}

// Where a part's first picture is on the robot's clock, and how sure that is.
async function matchPart({ part, bag, clips }) {
  const path = await readBagPoses(bag)
  let poses = keyframesFromLog(path.samples)
  if (poses.length < 5) return { part, path, clips, fit: null }
  const imu = readRecordingImu(clips),
    W = yawRate(imu, gyroBias(imu, activity(imu)).bias)
  let fit = fitRobot(imu, W, poses)
  // the robot's recording starts before the video and ends after it: match again on what both have
  const { kept } = videoWindow(poses, fit.D, imu.T[imu.n - 1])
  if (kept.length >= 5 && kept.length < poses.length) {
    poses = kept
    fit = fitRobot(imu, W, poses)
  }
  return {
    ...{ part, path, clips, fit, lag: imu.lag ?? 0.19 },
    ...{ at: poses[0].t + fit.D + (imu.lag ?? 0.19), seconds: imu.T[imu.n - 1] },
    sure: fit.rms <= 3 && fit.runnerUp.rms >= 1.4 * fit.rms,
  }
}

// The X5's clock runs on while the camera stays on, so it says how long after the surest part each other one started.
function placeUnsure(found) {
  // with one part there is nothing to place it against, and the turn match is checked later as for any run
  if (found.length === 1 && found[0].fit) found[0].sure = true
  const best = found.filter((p) => p.sure).sort((a, b) => a.fit.rms - b.fit.rms)[0],
    clock = (p) => p.clips[0].firstFrame
  for (const [i, p] of found.entries()) {
    if (p.sure) continue
    const after = best && clock(p) !== null && clock(best) !== null ? clock(p) - clock(best) : NaN
    if (!(best && (after > 0 ? found.indexOf(best) < i : found.indexOf(best) > i)))
      throw new Error(
        `Part ${p.part} of the route cannot be matched to the robot: it turned too little in that part.`,
      )
    p.at = best.at + after
    p.byCamera = true
  }
}

// One path for all parts on a clock without the stops: { ...path, joins, files }. joins: { frame (first of the part), from, to (s
// after the first picture, between the two parts' poses), lost (s), turn (deg the robot was turned meanwhile), moved (m), part }.
export async function continuousPath({ parts, clips }, imuFps) {
  const found = []
  for (const p of parts) found.push(await matchPart(p))
  placeUnsure(found)
  const starts = startsOf(clips, imuFps),
    startOf = (p) => starts[clips.indexOf(p.clips[0])],
    base = found[0].at,
    joins = [],
    samples = []
  for (const [i, p] of found.entries()) {
    // robot clock minus the time lost so far
    p.shift = p.at - base - startOf(p)
    const from = i ? base + startOf(p) : -Infinity,
      to = found[i + 1] ? base + startOf(found[i + 1]) : Infinity,
      own = p.path.samples
        .map((s) => ({ ...s, t: s.t - p.shift }))
        .filter((s) => s.t >= from && s.t < to)
    if (!own.length)
      throw new Error(`Part ${p.part} of the route has no robot path during its video.`)
    if (i) {
      const a = samples.at(-1),
        b = own[0]
      a.edge = b.edge = true // both stay in the thinned path, so nothing is drawn in between
      joins.push({
        part: p.part,
        frame: clips.slice(0, clips.indexOf(p.clips[0])).reduce((n, c) => n + c.frames, 0),
        ...{ from: a.t - base, to: b.t - base },
        lost: p.shift - found[i - 1].shift,
        turn: wrap(b.yaw - a.yaw),
        moved: Math.hypot(b.x - a.x, b.y - a.y),
      })
      if (joins.at(-1).lost < -1)
        throw new Error(`Part ${p.part} of the route starts before the part before it ends.`)
    }
    samples.push(...own)
    log(
      `  part ${p.part}: ${own.length} poses, ${p.byCamera ? 'placed by the X5 clock' : `turn match ${p.fit.rms.toFixed(2)} deg`}${i ? `, ${spell(joins.at(-1).lost)} after the part before it` : ''}`,
    )
  }
  const plans = found.filter((p) => p.path.planner),
    planner = plans.length
      ? {
          start: plans[0].path.planner.start - plans[0].shift,
          end: plans.at(-1).path.planner.end - plans.at(-1).shift,
          n: plans.reduce((n, p) => n + p.path.planner.n, 0),
        }
      : null
  return {
    ...{ samples, planner, joins, nav: [], headers: [], footers: [], skipped: [] },
    files: found.flatMap((p) => p.path.files),
    bad: found.reduce((n, p) => n + p.path.bad, 0),
    source: found[0].path.source,
    ...{ onboard: true, clock: 'robot', label: `on-board recordings (${found.length} parts)` },
    k: found.find((p) => p.sure).fit.k,
    // s to take off a part's robot clock, and where on the clock without stops it starts
    clocks: found.map((p, i) => ({
      part: p.part,
      shift: p.shift,
      from: i ? base + startOf(p) : 0,
    })),
  }
}

// The files of one robot camera on the clock without the stops: [{ file, shift, from, to }], each shown from..to.
export function cameraFiles({ parts }, clocks, cam) {
  return parts.flatMap((p, i) =>
    p.cams[cam].map((file) => ({ file, ...clocks[i], to: clocks[i + 1]?.from ?? Infinity })),
  )
}

// The gyro did not see the robot being turned while everything was off. It gets that turn at the join, so the heading
// carries on from the right side of it. lag: s, gyro clock ahead of the video.
export function bridgeTurns(imu, seen, { joins, k }) {
  const W = seen.slice()
  for (const { from, to, turn } of joins) {
    const lag = imu.lag ?? 0.19
    let a = imu.T.findIndex((v) => v > from + lag)
    if (a < 1) continue
    let b = a + 1
    while (b < imu.n && imu.T[b] <= to + lag) b++
    const seconds = imu.T[b - 1] - imu.T[a - 1]
    for (; a < b; a++) W[a] = -turn / k / seconds
  }
  return W
}
