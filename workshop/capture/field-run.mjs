// A run recorded with Field on the robot, for Collect. Field's record says which files belong to it, so nothing is
// matched by time. Everything on the robot is only read.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { roots } from '../../field/storage.mjs'
import { runRecord } from '../../field/run-record.mjs'
import { isX5Clip, recordingFiles } from '../lib/x5-files.mjs'

export const FIELD_USER = 'robot360-field'
const RUNS = '/var/lib/robot360-field/.robot360-field/runs'
const RUN_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const TRACK = /^route-\d{8}-\d{6}$/
const CAMERA = /^(front|rear)_t\d{9,14}_p\d{2,}\.mkv$/
const MAP = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

// SU comes from the Wizard's elevate script. Field keeps its runs private, so they are read as Field's own user.
export const listScript = (count = 30) =>
  `SU -u ${FIELD_USER} bash -c 'cd ${RUNS} 2>/dev/null || exit 3; ls -t | grep -E "^[0-9a-f-]{36}[.]json$" | head -n ${count} | while read -r f; do printf "RUN "; base64 -w0 "$f"; echo; done'`
export function readScript(id) {
  if (!RUN_ID.test(id)) throw new Error('Choose a run from the list.')
  return `SU -u ${FIELD_USER} bash -c 'printf "RUN "; base64 -w0 ${RUNS}/${id}.json'; echo`
}
export function parseRuns(out) {
  const runs = []
  for (const [, data] of out.matchAll(/^RUN ([A-Za-z0-9+/=]+)\s*$/gm)) {
    try {
      const run = JSON.parse(Buffer.from(data, 'base64').toString('utf8'))
      if (RUN_ID.test(run.runId)) runs.push(runRecord(run))
    } catch {
      /* A damaged record does not hide the others. */
    }
  }
  return runs
}

// Names go into shell commands and local paths, so only the forms Field and the X5 use are accepted.
export function fieldFiles(record) {
  const files = { paths: [], cameras: [], x5: [], warnings: [], parts: [] }
  const warn = (part, text) =>
    files.warnings.push(record.parts.length > 1 ? `Part ${part.n}: ${text}` : text)
  for (const part of record.parts) {
    const own = { part: part.n, bag: null, cams: [] }
    files.parts.push(own)
    for (const r of part.recordings) {
      if (r.kind === 'path') {
        if (TRACK.test(r.folder) && r.state !== 'missing') files.paths.push((own.bag = r.folder))
        else warn(part, 'the path recording is missing on the robot.')
      } else if (r.kind === 'camera') {
        if (CAMERA.test(r.file)) {
          files.cameras.push({ camera: r.camera, name: r.file, start: r.start })
          own.cams.push(r.file)
        } else warn(part, `the ${r.camera} camera has no finished recording.`)
      } else if (r.kind === 'x5') {
        const names = r.files.map((f) => f.name).filter(isX5Clip)
        if (!names.length)
          warn(part, 'the X5 did not name its clip. Copy it from the card yourself.')
        for (const name of names)
          files.x5.push({ name, part: part.n, start: r.start, end: r.end, complete: r.complete })
      }
    }
  }
  return files
}
export const mapOf = (record) => (MAP.test(record.run.map) ? record.run.map : '')

// Goes into session.json next to what the Wizard writes for its own recordings, so Process and Check read one format.
export function sessionRun(record) {
  const { cameras, x5, parts } = fieldFiles(record)
  const ends = record.parts.map((p) => p.endedAt).filter(Boolean)
  const { id, finished, startedAt } = record.run
  return {
    started: new Date(startedAt).toISOString(),
    stopped: ends.length ? new Date(Math.max(...ends)).toISOString() : null,
    cams: [...new Set(cameras.map((c) => c.camera))],
    x5File: x5[0]?.name || null,
    x5Files: x5,
    parts,
    field: { id, finished, record },
  }
}

// The card shows the other files of a long recording.
export function completeX5(clips, names) {
  const named = clips.filter((c) => !c.found)
  const taken = new Set(named.map((c) => c.name))
  return named.flatMap((clip) => {
    if (clip.complete) return clips.filter((c) => c.part === clip.part)
    const { files, complete } = recordingFiles(
      clip.name,
      (clip.end - clip.start) / 1000,
      names,
      taken,
    )
    return files.map((name) => ({
      ...clip,
      name,
      complete,
      ...(name !== clip.name && { found: true }),
    }))
  })
}
// A run read again from the robot knows nothing about files found on the card before.
export const keepFound = (clips, before = []) =>
  clips.flatMap((clip) =>
    before.some((c) => c.name === clip.name) ? before.filter((c) => c.part === clip.part) : [clip],
  )
export const splitWarnings = (clips) =>
  clips
    .filter((c) => !c.complete && !c.found)
    .map((c) => {
      const minutes = Math.round((c.end - c.start) / 60000)
      const have = clips.filter((o) => o.part === c.part).length
      return (
        `The X5 recorded for ${minutes} minutes and starts a new file every 30. ` +
        `Only ${have} file${have === 1 ? ' is' : 's are'} known (${c.name}). Look for the others on the card.`
      )
    })

// What the session still needs from this run, by the names session-files.mjs uses.
export function fieldMissing(dir, run) {
  const { paths, cameras } = fieldFiles(run.field.record)
  const lacks = (folder) => (name) => !existsSync(join(dir, folder, name))
  const cams = (camera) => cameras.filter((c) => c.camera === camera).map((c) => c.name)
  return {
    bag: paths.filter(lacks('robot')),
    frontcam: cams('front').filter(lacks('frontcam')),
    rearcam: cams('rear').filter(lacks('rearcam')),
    x5: run.x5Files.map((c) => c.name).filter(lacks('x5')),
  }
}
export const remotePath = (group, name) => `${roots[group]}/${name}`
