import { readFileSync, existsSync, readdirSync, statSync, statfsSync } from 'node:fs'
import { MAP_FILES } from './mapping.mjs'
import { missingInputs, sessionSources } from '../lib/session-inputs.mjs'
import { join, basename, dirname } from 'node:path'
import { workDir, onDriveStream } from '../lib/paths.mjs'
import { run } from '../lib/util.mjs'
import { spacePlan } from '../lib/space.mjs'
import { clipName, x5Visit } from '../lib/x5-visit.mjs'

const readJson = (f) => {
  try {
    return JSON.parse(readFileSync(f, 'utf8'))
  } catch {
    return null
  }
}

const safeList = (d) => {
  try {
    return readdirSync(d, { withFileTypes: true })
  } catch {
    return []
  }
}
const gb = (b) => `${(b / 1e9).toFixed(1)} GB`
const freeSync = (p) => {
  try {
    const s = statfsSync(p)
    return s.bavail * s.bsize
  } catch {
    return null
  }
}
// Free space where Process writes, each place on its own drive (lib/space.mjs; feedback 9 Dec: C: only was measured)
function spaceRows(dir, f) {
  const w = workDir()
  const cache = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Google', 'DriveFS')
    : null
  return spacePlan({
    tmp: w.dir,
    tmpSource: w.source,
    tmpWanted: w.wanted,
    dir,
    x5Bytes: f.x5.length ? f.x5.reduce((sum, file) => sum + statSync(file).size, 0) : null,
    x5Files: f.x5.length,
    exported: !!f.exportFile,
    cacheDir: cache && existsSync(cache) ? cache : null,
    freeOf: freeSync,
    stream: onDriveStream(dir),
  })
}
function folderStatus(dir, activeJob = null, { skipMissing = false } = {}) {
  const meta = readJson(join(dir, 'session.json')) || {}
  const runInfo = meta.run || {}
  const sources = sessionSources(dir, meta, { skipMissing })
  const {
    map,
    insv,
    lrv,
    frontcam,
    rearcam,
    export: exportFile,
    poselog,
    bags,
    issues,
    unresolved,
  } = sources
  const poseLogs = poselog.map((f) => basename(f))
  const bagDirs = [...new Set(bags.map((f) => basename(dirname(f))))]
  const row = (name, ok, detail, need = true, extra = null) =>
    extra ? { name, ok, detail, need, ...extra } : { name, ok, detail, need }
  const mapping = /-mapping$/.test(meta.route || '')
  const sessName = basename(dir)
  const hasMap = !!map,
    hasInsv = !!insv,
    hasLrv = !!lrv,
    hasFront = !!frontcam,
    hasRear = !!rearcam
  // session.json input names still to come from the robot
  const robotMissing = [
    !hasMap && 'map',
    !mapping && !bags.length && 'bag',
    !mapping && runInfo.cams && !hasFront && 'frontcam',
    !mapping && runInfo.cams && !hasRear && 'rearcam',
  ].filter(Boolean)
  const robotDone = !robotMissing.length
  const x5Active = !!(
    activeJob &&
    activeJob.state === 'copying' &&
    activeJob.what === 'x5' &&
    activeJob.session === sessName
  )
  // One file of a recording over 30 minutes is not all of it
  const x5Here = safeList(join(dir, 'x5')).map((e) => clipName(e.name))
  const x5 = mapping ? { files: [], more: null, bad: [] } : x5Files(dir, sources)
  // session.json can list the files itself (run.x5Files, a route that was stopped and continued)
  const x5More = runInfo.x5Files?.length ? null : x5.more
  const x5Coming =
    x5Active &&
    (x5More ||
      (activeJob.files || []).some((f) => /^VID_/i.test(f) && !x5Here.includes(clipName(f))))
  const x5Whole = hasInsv && !x5Coming && !x5More
  const x5Failed = !!(
    activeJob &&
    activeJob.state === 'failed' &&
    activeJob.what === 'x5' &&
    activeJob.session === sessName
  )
  const x5WaitingRobot = !x5Active && !x5Failed && !!runInfo.x5File && !robotDone
  const x5Pct =
    x5Active && activeJob.total > 0 ? Math.round((100 * activeJob.done) / activeJob.total) : null
  const x5Stage = x5Active ? activeJob.stage || 'Downloading over X5 Wi-Fi…' : ''
  const x5Progress = x5Pct !== null ? `${x5Stage} (${x5Pct}% of ${gb(activeJob.total)})` : x5Stage
  const x5InsvDetail = hasInsv
    ? x5.files.map((f) => basename(f)).join(', ') +
      (x5Coming
        ? ` · ${x5Progress}`
        : x5More
          ? x5.bad.length
            ? ` · ${unread(x5.bad)}`
            : ' · the recording has more files that are not here yet'
          : '')
    : x5Active
      ? x5Progress
      : x5WaitingRobot
        ? `waiting for robot files first: ${runInfo.x5File} will download over X5 Wi-Fi next (or copy from card)`
        : runInfo.x5File
          ? `missing: ${runInfo.x5File} downloads over the X5 Wi-Fi (or copy it from the card)`
          : 'missing: copy from the X5 card'
  const x5LrvDetail = hasLrv
    ? basename(lrv)
    : x5Active
      ? hasInsv
        ? x5Progress
        : `${x5Stage} (copied together with the 360 original)`
      : x5WaitingRobot
        ? 'waiting for robot files first: copied together with the 360 original'
        : 'missing: copied together with the 360 original'
  const frontActive = !!(
    activeJob &&
    activeJob.state === 'copying' &&
    activeJob.what === 'frontcam' &&
    activeJob.session === sessName
  )
  const frontDetail = hasFront
    ? basename(frontcam)
    : frontActive
      ? activeJob.stage || 'Copying front camera…'
      : runInfo.cams
        ? 'missing: copied from the robot'
        : 'missing: copy from the controller'
  const rows = mapping
    ? [
        row(
          'robot\\ map',
          hasMap,
          map ? basename(map) : 'missing: run Collect the map once mapping has stopped',
        ),
        row(
          'session.json site/floor/route',
          !!(meta.site && meta.floor && meta.route),
          [meta.site, meta.floor, meta.route].filter(Boolean).join(' / ') || 'missing',
          false,
        ),
      ]
    : [
        row('robot\\ map', hasMap, map ? basename(map) : 'missing: "Copy map into session"'),
        row(
          'robot\\ path (on-board recording)',
          poseLogs.length > 0 || bags.length > 0,
          [
            poseLogs.length ? `pose log: ${poseLogs.join(', ')}` : '',
            bags.length
              ? `on-board: ${bagDirs.join(', ')} (used first when it covers the video)`
              : '',
          ]
            .filter(Boolean)
            .join(' · ') || 'missing',
        ),
        row(
          'x5\\ 360 original',
          x5Whole,
          x5InsvDetail,
          true,
          (hasInsv ? x5Coming : x5Active)
            ? { active: true }
            : hasInsv && x5More
              ? { part: true } // Collect can go on with the files that are here
              : !hasInsv && x5WaitingRobot
                ? { waiting: true }
                : null,
        ),
        row(
          'x5\\ .lrv',
          hasLrv,
          x5LrvDetail,
          true, // Collect accounts for both files. Process can run without the preview.
          !hasLrv && x5Active
            ? { active: true }
            : !hasLrv && x5WaitingRobot
              ? { waiting: true }
              : null,
        ),
        row(
          'frontcam\\ front camera',
          hasFront,
          frontDetail,
          true,
          !hasFront && frontActive ? { active: true } : null,
        ),
        row(
          'rearcam\\ rear camera',
          hasRear,
          hasRear
            ? basename(rearcam)
            : runInfo.cams
              ? 'missing: copied from the robot'
              : 'not recorded',
          !!runInfo.cams,
        ),
        row(
          'export\\ stitched .mp4',
          !!exportFile,
          exportFile
            ? basename(exportFile)
            : 'none yet: Process stitches it (Insta360 MediaSDK, 4K)',
          false,
        ),
        row(
          'session.json site/floor/route',
          !!(meta.site && meta.floor && meta.route),
          [meta.site, meta.floor, meta.route].filter(Boolean).join(' / ') || 'missing',
          false,
        ),
      ]
  // Collect can go on without these when the operator chooses to. The preview follows a missing original.
  const inputOf = {
    'robot\\ map': 'map',
    'robot\\ path (on-board recording)': 'bag',
    'x5\\ 360 original': 'insv',
    'x5\\ .lrv': unresolved.includes('insv') ? 'insv' : 'lrv',
    'frontcam\\ front camera': 'frontcam',
    'rearcam\\ rear camera': 'rearcam',
  }
  for (const r of rows)
    if (!r.ok && unresolved.includes(inputOf[r.name]))
      Object.assign(r, { unresolved: true, detail: 'missing: check the path set for this session' })
  for (const issue of issues)
    rows.push(row('Session input', false, issue, true, { unresolved: true }))
  const has = mapping
    ? { map: rows[0].ok, bag: false, insv: false, front: false, rear: false, export: false }
    : {
        map: rows[0].ok,
        bag: bags.length > 0,
        insv: hasInsv,
        front: rows[4].ok,
        rear: hasRear,
        export: !!exportFile,
      }
  return {
    ok: rows.every((r) => r.ok || !r.need),
    rows,
    has,
    insvName: !mapping && insv ? basename(insv) : null,
    insvFile: mapping ? null : insv,
    x5: x5.files,
    x5More,
    x5Bad: x5.bad,
    issues,
    unresolved,
    robotMissing,
    exportFile: mapping ? null : exportFile,
    dir,
  }
}

// ---------- Check files (step 5, team): every file processing needs, opened and checked, not just listed ----------
// Videos: ffprobe for the length, and the last 3 s decoded (a file cut short by a copy or by Drive still syncing fails
// there). Path recording: its message count and length. Map: the grid and the point cloud. Each row says what is wrong
// in words the page's "Try this" list (fixes.js) recognises.
async function probeVideo(f) {
  const st = statSync(f)
  if (!st.size)
    return {
      ok: false,
      detail: 'empty file (0 bytes): Drive still downloading, or the copy failed',
    }
  const p = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-show_entries',
      'format=duration:stream=codec_type,width,height',
      '-of',
      'json',
      f,
    ],
    { timeoutMs: 60000 },
  )
  if (p.code !== 0)
    return {
      ok: false,
      detail: /ENOENT|not recognized/i.test(p.out)
        ? 'ffprobe not found: ffmpeg is not installed'
        : 'does not open as a video (damaged, or still copying): ' +
          p.out.trim().split('\n')[0].slice(0, 120),
    }
  let j = {}
  try {
    j = JSON.parse(p.out)
  } catch {}
  const dur = Number(j.format?.duration),
    v = (j.streams || []).find((s) => s.codec_type === 'video') || {}
  const d = await run(
    'ffmpeg',
    ['-v', 'error', '-sseof', '-3', '-i', f, '-map', '0:v:0', '-f', 'null', '-'],
    { timeoutMs: 120000 },
  )
  // robot-camera .mkv: frames that arrive in one burst share a timestamp, so the null muxer prints "non monotonically
  // increasing dts" (and "Last message repeated"). Not damage: every frame decodes (8 Dec route 2, both cameras), the
  // same lines lib/util.mjs decodeCheck and lib/frontcam.mjs ignore.
  const errs = d.out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/non monotonically increasing dts|^Last message repeated/.test(l))
  const bad = d.code !== 0 || errs.length > 0
  const size =
    st.size >= 1e9 ? (st.size / 1e9).toFixed(1) + ' GB' : Math.round(st.size / 1e6) + ' MB'
  return {
    ok: !bad,
    dur,
    detail:
      (bad
        ? 'the end does not decode (cut short or damaged): ' +
          (errs[0] || `ffmpeg exit code ${d.code}`).slice(0, 100) +
          ' · '
        : '') +
      basename(f) +
      ' · ' +
      size +
      ' · ' +
      (Number.isFinite(dur) ? fmtDur(dur) : '? min') +
      (v.width ? ' · ' + v.width + 'x' + v.height : ''),
  }
}
const unread = (bad) => `${bad.join(', ')} can't be read: cut short or damaged`
const restOf = ({ files, more, bad }) =>
  bad.length
    ? unread(bad)
    : 'some files of this X5 recording are missing: ' +
      [
        more.before && `${basename(files[0])} is not its first file`,
        more.after && `it goes on after ${basename(files.at(-1))}`,
      ]
        .filter(Boolean)
        .join(', and ')
// The visit's X5 files in recording order, and whether the recording has more of them. bad: files that are here but can't
// be opened. When that is the chosen one, nothing is known about others.
function x5Files(dir, sources) {
  const bad = []
  if (!sources.insv) return { files: [], more: null, bad }
  try {
    const { clips, more } = x5Visit(dir, sources, (file) => bad.push(basename(file)))
    return { files: clips.map((c) => c.file), more, bad }
  } catch {
    return { files: sources.insvFiles || [sources.insv], more: null, bad }
  }
}
// A typed path that is gone: Collect doesn't replace it, so its row doesn't send anyone there.
const GONE = 'missing: the path in session.json leads nowhere'
const fmtDur = (s) =>
  Math.floor(s / 60) + ' min ' + String(Math.round(s % 60)).padStart(2, '0') + ' s'
// The rows say what Process has when it goes on without the typed files that are missing. issues: those files, so the
// person can decide (missingInputs).
async function checkFiles(dir) {
  const meta = readJson(join(dir, 'session.json')) || {}
  const sources = sessionSources(dir, meta, { skipMissing: true })
  const { map, insv, lrv, frontcam, rearcam, export: exportFile, bags, poselog } = sources
  const issues = missingInputs(dir, meta)
  const left = (key) => issues.some((m) => m.key === key)
  const run0 = meta.run || {},
    rows = []
  const row = (name, ok, detail, need = true) => rows.push({ name, ok, detail, need })
  try {
    if (existsSync(join(dir, 'session.json')))
      JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))
  } catch (e) {
    row('session.json', false, `can't be read: ${e.message}`)
  }
  if (!map) row('Map', false, left('map') ? GONE : 'missing: the map was not copied from the robot')
  else {
    const pcd = join(map, 'full_cloud.pcd')
    const missing = MAP_FILES.find((name) => {
      const file = statSync(join(map, name), { throwIfNoEntry: false })
      return !file?.isFile() || !file.size
    })
    row(
      'Map',
      !missing,
      !missing
        ? basename(map) + ' · grid + point cloud ' + Math.round(statSync(pcd).size / 1e6) + ' MB'
        : basename(map) + ': map incomplete (' + missing + ' missing or empty): copy the map again',
    )
  }
  // path recording (on-board bag, or a pose log)
  let pathDur = null
  if (bags.length) {
    const b = dirname(bags[0]),
      y = (() => {
        try {
          return readFileSync(join(b, 'metadata.yaml'), 'utf8')
        } catch {
          return ''
        }
      })()
    const n = Number((y.match(/message_count:\s*(\d+)/) || [])[1]),
      ns = Number((y.match(/duration:\s*\n\s*nanoseconds:\s*(\d+)/) || [])[1])
    // Only processing knows which path overlaps the clip when several attempts are present.
    pathDur = ns && bags.length === 1 && !poselog.length ? ns / 1e9 : null
    const okB = !!y && n > 0
    row(
      'Path recording (robot)',
      okB,
      okB
        ? basename(b) + ' · ' + n + ' messages · ' + (pathDur ? fmtDur(pathDur) : '?')
        : basename(b) +
            ': path recording incomplete (metadata.yaml missing or 0 messages): it was not stopped cleanly; copy it again from the robot',
    )
  } else if (poselog.length)
    row('Path recording (pose log)', true, poselog.map((p) => basename(p)).join(', '))
  else
    row(
      'Path recording (robot)',
      false,
      left('bag') || left('poselog')
        ? GONE
        : 'missing: the path recording was not copied from the robot',
    )
  // videos
  // files: one recording can be in several. x5: what x5Files says about it. When some of its files are missing the length
  // is no reason to stop: the view shows what is here.
  const vid = async (name, files, missing, need = true, x5 = null) => {
    if (!files[0]) {
      row(name, false, missing, need)
      return
    }
    const all = []
    for (const file of files) all.push(await probeVideo(file))
    const dur = all.reduce((sum, r) => sum + r.dur, 0)
    const ok = all.every((r) => r.ok),
      half = ok && pathDur && Number.isFinite(dur) && dur < pathDur * 0.5,
      short = half && !x5?.more
    const detail =
      (short
        ? `much shorter than the path recording (${fmtDur(dur)} vs ${fmtDur(pathDur)}): stopped early or the wrong clip · `
        : '') +
      (all.length > 1 ? `${all.length} files, ${fmtDur(dur)} together: ` : '') +
      all.map((r) => r.detail).join('; ')
    row(name, ok && !short, detail, need)
    if (x5?.more)
      rows.push({
        name: 'Rest of the X5 video',
        ok: false,
        need: false,
        warn: true,
        detail: `${restOf(x5)}. The 360 view shows only the part that is here${half ? `, ${fmtDur(dur)} of a walk of ${fmtDur(pathDur)}` : ''}.`,
      })
  }
  const x5 = x5Files(dir, sources)
  await vid(
    'X5 360 video',
    x5.files,
    left('insv')
      ? GONE
      : run0.x5File
        ? 'missing: ' + run0.x5File + ' is not copied from the X5 card yet'
        : 'missing: copy the clip from the X5 card',
    true,
    x5,
  )
  row(
    'X5 preview (.lrv)',
    !!lrv,
    lrv
      ? basename(lrv) + ' · ' + Math.round(statSync(lrv).size / 1e6) + ' MB'
      : 'missing: copied together with the X5 clip',
    false,
  )
  await vid(
    'Front camera',
    [frontcam],
    run0.cams
      ? 'missing: the robot front camera video was not copied from the robot'
      : 'missing: send the front camera video from the controller (ShareMe)',
    !left('frontcam') || !!frontcam,
  )
  if (run0.cams)
    await vid(
      'Rear camera',
      [rearcam],
      'missing: the robot rear camera video was not copied from the robot',
      !left('rearcam') || !!rearcam,
    )
  if (exportFile) await vid('Stitched 360 video', [exportFile], '', false)
  else
    row(
      'Stitched 360 video',
      !!insv,
      insv
        ? 'not yet: Process stitches it from the X5 video'
        : 'not yet: Process stitches it once the X5 360 video is here',
      false,
    )
  return { ok: !issues.length && rows.every((r) => r.ok || !r.need), rows, issues }
}

function lastResult(dir) {
  // written by process-session at the end: verdict, report, viewer
  const f = join(dir, 'work', 'last_result.txt')
  if (!existsSync(f)) return null
  const [verdict, report, viewer] = readFileSync(f, 'utf8').split(/\r?\n/)
  const meta = readJson(join(dir, 'session.json')) || {}
  const P = meta.processed || {}
  return {
    verdict,
    report,
    viewer,
    at: P.at || null,
    path_source: P.path_source || null,
    sync: P.sync || null,
    stitched_by: P.stitched_by || null,
    export: (P.inputs || {}).export || null,
  }
}

export { readJson, safeList, gb, freeSync, spaceRows, checkFiles, lastResult, folderStatus }
