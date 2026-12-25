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
  if (out.length < 2) return out
  // Shared-drive metadata can be slow. Read each size once, outside the sort.
  return out
    .map((file) => ({ file, size: statSync(file).size }))
    .sort((a, b) => b.size - a.size)
    .map((entry) => entry.file)
}

export function previewName(file) {
  return (
    basename(file)
      .replace(/\.(insv|mp4)$/i, '')
      .replace(/^VID_/i, 'LRV_')
      .replace(/_00_/, '_01_')
      .toUpperCase() + '.lrv'
  )
}

export function matchingPreview(insv, x5) {
  if (!insv) return null
  const stem = previewName(insv).slice(0, -4)
  for (const dir of new Set([x5, dirname(insv)])) {
    const candidates = listFiles(dir, /\.lrv$/i)
    const exact = candidates.find((f) => basename(f).toUpperCase() === stem + '.LRV')
    if (exact) return exact
    // Keep suffixed copies, but never match clip 001 to 0010.
    const copy = candidates.find((f) => {
      const name = basename(f).toUpperCase()
      return name.startsWith(stem) && !/^[0-9]/.test(name.slice(stem.length))
    })
    if (copy) return copy
  }
  return null
}

// The Wizard can inspect an incomplete copy. Processing stops at any unresolved override, until the person decides to go
// on without it (skipMissing): then what the session folder has is used, as if that path was never typed.
// An explicit path always wins, even when a different file is available locally.
export function sessionSources(sess, cfg, { skipMissing = false } = {}) {
  const inputs = cfg.inputs || {}
  const issues = []
  const unresolved = []
  const explicit = Object.create(null)
  for (const [key, value] of Object.entries(inputs)) {
    const paths = [],
      before = issues.length
    for (const p of [value].flat()) {
      if (!p) continue
      const path = isAbsolute(p) ? p : join(sess, p)
      if (existsSync(path)) paths.push(path)
      else {
        issues.push(`session.json inputs.${key} not found: ${path}`)
        unresolved.push(key)
      }
    }
    if (value && !(skipMissing && !paths.length && issues.length > before)) explicit[key] = paths
  }
  const choose = (key, fallback) => (explicit[key] ? explicit[key][0] || null : fallback() || null)
  const robot = join(sess, 'robot')
  const x5 = join(sess, 'x5')
  let map = findMapDir(choose('map', () => robot))
  if (explicit.map?.length && !map) {
    issues.push('session.json inputs.map has no occ_grid.yaml: ' + explicit.map[0])
    unresolved.push('map')
    if (skipMissing) {
      delete explicit.map
      map = findMapDir(robot)
    }
  }
  const insv = choose('insv', () => {
    // A Wi-Fi original can be an MP4 containing the same two lens streams and motion trailer.
    const originals = listFiles(x5, /\.insv$|^VID_.*_00_.*\.mp4$/i)
    return (
      originals.find((f) => /^VID_.*_00_.*\.insv$/i.test(basename(f))) ||
      originals.find((f) => /\.insv$/i.test(f)) ||
      originals[0]
    )
  })
  return {
    issues,
    unresolved,
    typed: explicit,
    map,
    insv,
    insvFiles: explicit.insv || null,
    lrv: choose('lrv', () => matchingPreview(insv, x5)),
    frontcam: choose('frontcam', () => listFiles(join(sess, 'frontcam'), /\.(mp4|mov|mkv)$/i)[0]),
    rearcam: choose('rearcam', () => listFiles(join(sess, 'rearcam'), /\.mkv$/i)[0]),
    export: choose('export', () => listFiles(join(sess, 'export'), /\.mp4$/i)[0]),
    poselog: explicit.poselog || findPoseLogs(robot),
    bags: explicit.bag || findBags(robot),
  }
}

// Each typed path that leads nowhere, and what Process does when it goes on without it. `without` is null when there is
// nothing else to use for a file Process needs.
export function missingInputs(sess, cfg) {
  const { issues, unresolved, ...used } = sessionSources(sess, cfg, { skipMissing: true })
  if (!issues.length) return []
  const names = (files) => files.map((f) => basename(f)).join(', ')
  const other = (file, none = null) => (file ? `uses ${basename(file)}` : none)
  const path = used.bags.length
    ? `uses the path recording ${names([...new Set(used.bags.map((f) => dirname(f)))])}`
    : used.poselog.length
      ? `uses the pose log ${names(used.poselog)}`
      : /-mapping$/.test(cfg.route || '') && used.map
        ? 'uses the path saved with the map'
        : null
  const without = {
    map: other(used.map),
    insv: used.insvFiles ? `uses ${names(used.insvFiles)}` : other(used.insv),
    lrv: other(used.lrv, 'does not check the timing with the X5 preview'),
    frontcam: other(used.frontcam, 'makes a view with no front camera'),
    rearcam: other(used.rearcam, 'makes a view with no rear camera'),
    export: other(used.export, used.insv && 'stitches the X5 video again'),
    bag: path,
    poselog: path,
  }
  return issues.map((text, i) => ({
    key: unresolved[i],
    text,
    file: basename(text.slice(text.indexOf(': ') + 2)),
    without: unresolved[i] in without ? without[unresolved[i]] : 'does not use it',
  }))
}

// only 'stitch': the Stitch step needs the X5 video alone, so the other paths don't matter there.
function findInputs(sess, cfg, { skipMissing = false, only = undefined } = {}) {
  const { issues, unresolved, ...sources } = sessionSources(sess, cfg, { skipMissing })
  const stop = issues.find(
    (_, i) => only !== 'stitch' || ['insv', 'export'].includes(unresolved[i]),
  )
  if (stop && !skipMissing)
    throw new Error(
      `${stop}\nPut the file back or correct its path in session.json. To go on without it, add --skip-missing.`,
    )
  const cams = join(sess, 'robot', 'cams.json')
  // left: what Process goes on without
  const left = skipMissing ? missingInputs(sess, cfg) : []
  return { ...sources, left, camsJson: existsSync(cams) ? readJson(cams) : null }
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
