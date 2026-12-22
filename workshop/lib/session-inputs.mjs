import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, basename, isAbsolute } from 'node:path'
import { spawnSync } from 'node:child_process'
import { FFPROBE, log, readJson } from './util.mjs'
import { findMapDir } from './map.mjs'
import { findPoseLogs, readPoseLogs } from './poselog.mjs'
import { findBags, readBagPoses } from './bag.mjs'

function listFiles(dir, re) {
  if (!existsSync(dir)) return []
  const out = [],
    walk = (q, depth) => {
      for (const e of readdirSync(q, { withFileTypes: true })) {
        const p = join(q, e.name)
        if (e.isDirectory() && depth < 1) walk(p, depth + 1)
        else if (e.isFile() && re.test(e.name)) out.push(p)
      }
    }
  walk(dir, 0)
  return out.sort((a, b) => statSync(b).size - statSync(a).size)
}
// Inputs come from the session's own folders, or from paths in session.json "inputs" (absolute or relative to the session).
function findInputs(sess, cfg) {
  const I = cfg.inputs || {},
    abs = (p) => p && (isAbsolute(p) ? p : join(sess, p))
  for (const [k, value] of Object.entries(I))
    for (const p of [value].flat())
      if (p && !existsSync(abs(p))) throw new Error(`session.json inputs.${k} not found: ${abs(p)}`)
  const map = findMapDir(abs(I.map) || join(sess, 'robot'))
  // an X5 recording started over Wi-Fi (lib/x5osc.mjs) is VID_..._00_NNN.mp4: the same two lens streams and the same
  // motion trailer as an .insv (9536 gyro samples read from the 9 s test clip)
  const insv =
    abs(I.insv) ||
    listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.insv$/i)[0] ||
    listFiles(join(sess, 'x5'), /\.insv$/i)[0] ||
    listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.mp4$/i)[0] ||
    null
  let lrv = abs(I.lrv) || null
  if (!lrv && insv) {
    const stem = basename(insv)
      .replace(/\.(insv|mp4)$/i, '')
      .replace(/^VID_/i, 'LRV_')
      .replace(/_00_/, '_01_')
      .toUpperCase()
    lrv =
      [...listFiles(join(sess, 'x5'), /\.lrv$/i), ...listFiles(dirname(insv), /\.lrv$/i)].find(
        (f) => basename(f).toUpperCase().startsWith(stem),
      ) || null
  }
  const frontcam =
    abs(I.frontcam) || listFiles(join(sess, 'frontcam'), /\.(mp4|mov|mkv)$/i)[0] || null
  // rear camera: only recorded on the robot (lib/frontcam.mjs), so it is always a .mkv with robot-clock times
  const rearcam = abs(I.rearcam) || listFiles(join(sess, 'rearcam'), /\.mkv$/i)[0] || null
  // robot\cams.json (lib/frontcam.mjs copy): first-frame time of each robot-camera file on the robot clock
  const camsJson = existsSync(join(sess, 'robot', 'cams.json'))
    ? readJson(join(sess, 'robot', 'cams.json'))
    : null
  const exp = abs(I.export) || listFiles(join(sess, 'export'), /\.mp4$/i)[0] || null
  // Older sessions can refer to one or more laptop pose logs through inputs.poselog.
  const poselog = I.poselog ? [I.poselog].flat().map(abs) : findPoseLogs(join(sess, 'robot'))
  // the robot's own recording (ros2 bag from the capture wizard, robot\<session>\*.db3); session.json inputs.bag may name one
  const bags = I.bag ? [I.bag].flat().map(abs) : findBags(join(sess, 'robot'))
  return { map, insv, lrv, frontcam, rearcam, camsJson, export: exp, poselog, bags }
}

// The cams.json entry for a robot-camera file, matched by file name. Its robot-clock time of the first frame (UTC epoch s)
// plus the file's own start_time gives: robot clock = epoch0 + t, with t the time inside the file as players count it.
function robotCamClock(inp, file) {
  if (!file || !inp.camsJson) return null
  const e = (inp.camsJson.files || []).find((f) => f.file && basename(f.file) === basename(file))
  if (!e || !Number.isFinite(e.first_frame_epoch)) return null
  const st =
    Number(
      spawnSync(
        FFPROBE,
        ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'csv=p=0', file],
        { encoding: 'utf8' },
      ).stdout.trim(),
    ) || 0
  // a player counts from the first frame, so t = pts - start_time; robot clock = first_frame_epoch + pts
  return { epoch0: e.first_frame_epoch + st, entry: e }
}

// Where the robot path of a route run comes from. A session can hold leftovers of an earlier attempt (the laptop
// log of a 10:40 try that was stopped, next to the 11:12 run's video), so a source is only used if its time span
// overlaps the X5 recording (10 min slack for clock differences between the robot, the laptop and the X5).
// The on-board recording wins over laptop logs: it has no Wi-Fi gaps and the two use different clocks, so they are never mixed.
async function choosePath(inp, x5Start, x5Dur) {
  const cands = []
  for (const f of inp.bags) {
    const l = await readBagPoses(f)
    if (l.samples.length)
      cands.push({ ...l, onboard: true, label: `on-board recording (${l.source})`, clock: 'robot' })
    else log(`  on-board recording ${f}: no poses in it, not used`)
  }
  for (const f of inp.poselog) {
    const l = readPoseLogs([f])
    if (l.samples.length)
      cands.push({ ...l, onboard: false, label: 'pose log (laptop)', clock: 'laptop' })
    else log(`  pose log ${f}: no poses in it, not used`)
  }
  if (!cands.length) return null
  const when = (t) => new Date(t * 1000).toLocaleTimeString('en-GB', { hour12: false })
  const near = (c) =>
    !x5Start || (c.samples.at(-1).t >= x5Start - 600 && c.samples[0].t <= x5Start + x5Dur + 600)
  const pick = cands
    .filter((c) => c.onboard && near(c))
    .sort((a, b) => b.samples.length - a.samples.length)
    .slice(0, 1)
  if (!pick.length) pick.push(...cands.filter((c) => !c.onboard && near(c)))
  if (!pick.length) {
    pick.push(...cands.filter((c) => !c.onboard))
    if (!pick.length) pick.push(cands[0])
    log(
      '  no path source overlaps the X5 recording in time; using what there is (check the clocks)',
    )
  }
  const skipped = cands.filter((c) => !pick.includes(c))
  for (const c of skipped)
    log(
      `  not used: ${c.files[0]} (${c.label}, ${when(c.samples[0].t)}-${when(c.samples.at(-1).t)}${near(c) ? '' : ', not during the X5 recording'})`,
    )
  const merged =
    pick.length === 1
      ? pick[0]
      : {
          ...readPoseLogs(pick.flatMap((c) => c.files)),
          onboard: false,
          label: pick[0].label,
          clock: 'laptop',
        }
  log(
    `  robot path from: ${merged.files.join(', ')} (${merged.label}, ${when(merged.samples[0].t)}-${when(merged.samples.at(-1).t)})`,
  )
  return { ...merged, skipped: skipped.flatMap((c) => c.files) }
}

export { listFiles, findInputs, robotCamClock, choosePath }
