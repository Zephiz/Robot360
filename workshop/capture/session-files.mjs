import { readFileSync, existsSync, readdirSync, statSync, statfsSync } from 'node:fs'
import { join, basename, resolve, isAbsolute } from 'node:path'
import { workDir, onDriveStream } from '../lib/paths.mjs'
import { run } from '../lib/util.mjs'
import { spacePlan } from '../lib/space.mjs'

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
  const w = workDir(),
    meta = readJson(join(dir, 'session.json')) || {}
  const x5 = [
    f.insvName && join(dir, 'x5', f.insvName),
    meta.inputs && meta.inputs.insv && resolve(dir, meta.inputs.insv),
  ].find((p) => p && existsSync(p))
  const cache = process.env.LOCALAPPDATA
    ? join(process.env.LOCALAPPDATA, 'Google', 'DriveFS')
    : null
  return spacePlan({
    tmp: w.dir,
    tmpSource: w.source,
    tmpWanted: w.wanted,
    dir,
    x5Bytes: x5 ? statSync(x5).size : null,
    exported: !!f.exportFile,
    cacheDir: cache && existsSync(cache) ? cache : null,
    freeOf: freeSync,
    stream: onDriveStream(dir),
  })
}
function folderStatus(dir, activeJob = null) {
  const meta = readJson(join(dir, 'session.json')) || {},
    inputs = meta.inputs || {}
  const files = (sub) =>
    safeList(join(dir, sub))
      .filter((e) => e.isFile() && !/^README\.txt$|\.part$/i.test(e.name))
      .map((e) => e.name)
  const dirs = (sub) =>
    safeList(join(dir, sub))
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  const inp = (k) => (inputs[k] ? (isAbsolute(inputs[k]) ? inputs[k] : join(dir, inputs[k])) : null)
  const robotDirs = dirs('robot'),
    maps = robotDirs.filter((d) => existsSync(join(dir, 'robot', d, 'occ_grid.yaml')))
  const bags = robotDirs.filter((d) =>
    safeList(join(dir, 'robot', d)).some((e) => e.name.endsWith('.db3')),
  )
  const poseLogs = files('robot').filter((f) => /^pose_log.*\.jsonl$/.test(f))
  // X5 original: .insv from the card, or VID_..._00_NNN.mp4 when it was started and downloaded over Wi-Fi
  const insv = files('x5').filter(
      (f) => /\.insv$/i.test(f) || /^VID_\d{8}_\d{6}_00_\d+\.mp4$/i.test(f),
    ),
    lrv = files('x5').filter((f) => /\.lrv$/i.test(f))
  // front camera: the controller's .mp4, or the robot's own recording (.mkv, lib/frontcam.mjs); rear: robot only
  const front = files('frontcam').filter((f) => /\.(mp4|mkv)$/i.test(f)),
    rear = files('rearcam').filter((f) => /\.mkv$/i.test(f))
  const exp = files('export').filter((f) => /\.mp4$/i.test(f))
  const meta2 = meta.run || {}
  const exportFile = exp.length
    ? join(dir, 'export', exp[0])
    : inp('export') && existsSync(inp('export'))
      ? inp('export')
      : null
  const row = (name, ok, detail, need = true, extra = null) =>
    extra ? { name, ok, detail, need, ...extra } : { name, ok, detail, need }
  const mapping = /-mapping$/.test(meta.route || '')
  const sessName = basename(dir)
  const hasMap = maps.length > 0 || !!(inp('map') && existsSync(inp('map')))
  const hasInsv = insv.length > 0 || !!(inp('insv') && existsSync(inp('insv')))
  const hasLrv = lrv.length > 0 || !!(inp('lrv') && existsSync(inp('lrv')))
  const hasFront = front.length > 0 || !!(inp('frontcam') && existsSync(inp('frontcam')))
  const hasRear = rear.length > 0
  const robotDone = hasMap && bags.length > 0 && (!meta2.cams || (hasFront && hasRear))
  const x5Active = !!(
    activeJob &&
    activeJob.state === 'copying' &&
    activeJob.what === 'x5' &&
    activeJob.session === sessName
  )
  const x5Failed = !!(
    activeJob &&
    activeJob.state === 'failed' &&
    activeJob.what === 'x5' &&
    activeJob.session === sessName
  )
  const x5WaitingRobot = !x5Active && !x5Failed && !!meta2.x5File && !robotDone
  const x5Pct =
    x5Active && activeJob.total > 0 ? Math.round((100 * activeJob.done) / activeJob.total) : null
  const x5Stage = x5Active ? activeJob.stage || 'Downloading over X5 Wi-Fi…' : ''
  const x5Progress = x5Pct !== null ? `${x5Stage} (${x5Pct}% of ${gb(activeJob.total)})` : x5Stage
  const x5InsvDetail = hasInsv
    ? insv.join(', ') || basename(inp('insv'))
    : x5Active
      ? x5Progress
      : x5WaitingRobot
        ? `waiting for robot files first: ${meta2.x5File} will download over X5 Wi-Fi next (or copy from card)`
        : meta2.x5File
          ? `missing: ${meta2.x5File} downloads over the X5 Wi-Fi (or copy it from the card)`
          : 'missing: copy from the X5 card'
  const x5LrvDetail = hasLrv
    ? lrv.join(', ') || basename(inp('lrv'))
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
    ? front.join(', ') || basename(inp('frontcam'))
    : frontActive
      ? activeJob.stage || 'Copying front camera…'
      : meta2.cams
        ? 'missing: copied from the robot'
        : 'missing: copy from the controller'
  const rows = mapping
    ? [
        row(
          'robot\\ map',
          hasMap,
          maps.join(', ') || 'missing: run Collect the map once mapping has stopped',
        ),
        row(
          'session.json site/floor/route',
          !!(meta.site && meta.floor && meta.route),
          [meta.site, meta.floor, meta.route].filter(Boolean).join(' / ') || 'missing',
          false,
        ),
      ]
    : [
        row('robot\\ map', hasMap, maps.join(', ') || 'missing: "Copy map into session"'),
        row(
          'robot\\ path (on-board recording)',
          poseLogs.length > 0 || bags.length > 0,
          [
            poseLogs.length ? `pose log: ${poseLogs.join(', ')}` : '',
            bags.length ? `on-board: ${bags.join(', ')} (used first when it covers the video)` : '',
          ]
            .filter(Boolean)
            .join(' · ') || 'missing',
        ),
        row(
          'x5\\ 360 original',
          hasInsv,
          x5InsvDetail,
          true,
          !hasInsv && x5Active
            ? { active: true }
            : !hasInsv && x5WaitingRobot
              ? { waiting: true }
              : null,
        ),
        row(
          'x5\\ .lrv',
          hasLrv,
          x5LrvDetail,
          true,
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
          rear.join(', ') || (meta2.cams ? 'missing: copied from the robot' : 'not recorded'),
          !!meta2.cams,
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
  const has = mapping
    ? { map: rows[0].ok, bag: false, insv: false, front: false, rear: false, export: false }
    : {
        map: rows[0].ok,
        bag: bags.length > 0,
        insv: rows[2].ok,
        front: rows[4].ok,
        rear: hasRear,
        export: !!exportFile,
      }
  return {
    ok: rows.every((r) => r.ok || !r.need),
    rows,
    has,
    insvName: mapping ? null : insv[0] || (inp('insv') ? basename(inp('insv')) : null),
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
const fmtDur = (s) =>
  Math.floor(s / 60) + ' min ' + String(Math.round(s % 60)).padStart(2, '0') + ' s'
async function checkFiles(dir, activeJob) {
  const f = folderStatus(dir, activeJob),
    meta = readJson(join(dir, 'session.json')) || {},
    run0 = meta.run || {},
    rows = []
  const row = (name, ok, detail, need = true) => rows.push({ name, ok, detail, need })
  const list = (sub, re) =>
    safeList(join(dir, sub))
      .filter((e) => e.isFile() && re.test(e.name))
      .map((e) => join(dir, sub, e.name))
  // map
  const maps = safeList(join(dir, 'robot'))
    .filter((e) => e.isDirectory() && existsSync(join(dir, 'robot', e.name, 'occ_grid.yaml')))
    .map((e) => join(dir, 'robot', e.name))
  if (!maps.length) row('Map', false, 'missing: the map was not copied from the robot')
  else {
    const m = maps[0],
      pcd = join(m, 'full_cloud.pcd'),
      pgm = join(m, 'occ_grid.pgm')
    const okM =
      existsSync(pgm) && statSync(pgm).size > 0 && existsSync(pcd) && statSync(pcd).size > 0
    row(
      'Map',
      okM,
      okM
        ? basename(m) + ' · grid + point cloud ' + Math.round(statSync(pcd).size / 1e6) + ' MB'
        : basename(m) +
            ': map incomplete (occ_grid.pgm or full_cloud.pcd missing or empty): copy the map again',
    )
  }
  // path recording (on-board bag, or a pose log)
  let pathDur = null
  const bags = safeList(join(dir, 'robot'))
    .filter((e) => e.isDirectory())
    .map((e) => join(dir, 'robot', e.name))
    .filter((d) => safeList(d).some((x) => x.name.endsWith('.db3')))
  if (bags.length) {
    const b = bags[0],
      y = (() => {
        try {
          return readFileSync(join(b, 'metadata.yaml'), 'utf8')
        } catch {
          return ''
        }
      })()
    const n = Number((y.match(/message_count:\s*(\d+)/) || [])[1]),
      ns = Number((y.match(/duration:\s*\n\s*nanoseconds:\s*(\d+)/) || [])[1])
    pathDur = ns ? ns / 1e9 : null
    const okB = !!y && n > 0
    row(
      'Path recording (robot)',
      okB,
      okB
        ? basename(b) + ' · ' + n + ' messages · ' + (pathDur ? fmtDur(pathDur) : '?')
        : basename(b) +
            ': path recording incomplete (metadata.yaml missing or 0 messages): it was not stopped cleanly; copy it again from the robot',
    )
  } else if (list('robot', /^pose_log.*\.jsonl$/).length)
    row(
      'Path recording (pose log)',
      true,
      list('robot', /^pose_log.*\.jsonl$/)
        .map((p) => basename(p))
        .join(', '),
    )
  else
    row(
      'Path recording (robot)',
      false,
      'missing: the path recording was not copied from the robot',
    )
  // videos
  const vid = async (name, files, missing, need = true) => {
    if (!files.length) return row(name, false, missing, need)
    const r = await probeVideo(files[0])
    if (r.ok && pathDur && Number.isFinite(r.dur) && r.dur < pathDur * 0.5) {
      r.ok = false
      r.detail =
        'much shorter than the path recording (' +
        fmtDur(r.dur) +
        ' vs ' +
        fmtDur(pathDur) +
        '): stopped early or the wrong clip · ' +
        r.detail
    }
    return row(name, r.ok, r.detail, need)
  }
  const insv = list('x5', /\.insv$|^VID_\d{8}_\d{6}_00_\d+\.mp4$/i)
  await vid(
    'X5 360 video',
    insv,
    run0.x5File
      ? 'missing: ' + run0.x5File + ' is not copied from the X5 card yet'
      : 'missing: copy the clip from the X5 card',
    !f.exportFile,
  )
  const lrv = list('x5', /\.lrv$/i)
  row(
    'X5 preview (.lrv)',
    lrv.length > 0,
    lrv.length
      ? basename(lrv[0]) + ' · ' + Math.round(statSync(lrv[0]).size / 1e6) + ' MB'
      : 'missing: copied together with the X5 clip',
    false,
  )
  await vid(
    'Front camera',
    list('frontcam', /\.(mp4|mkv)$/i),
    run0.cams
      ? 'missing: the robot front camera video was not copied from the robot'
      : 'missing: send the front camera video from the controller (ShareMe)',
  )
  if (run0.cams)
    await vid(
      'Rear camera',
      list('rearcam', /\.mkv$/i),
      'missing: the robot rear camera video was not copied from the robot',
    )
  if (f.exportFile) await vid('Stitched 360 video', [f.exportFile], '', false)
  else
    row(
      'Stitched 360 video',
      !!insv.length,
      insv.length
        ? 'not yet: Process stitches it from the X5 video'
        : 'not yet: Process stitches it once the X5 360 video is here',
      false,
    )
  return { ok: rows.every((r) => r.ok || !r.need), rows }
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
