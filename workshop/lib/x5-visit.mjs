// The X5 files of one visit. The camera closes its file every 29 min 59 s and goes on in a new one, so a long walk is in
// several files. What is here tells whether some are still missing.
import { statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { listFiles } from './session-inputs.mjs'
import { probe } from './util.mjs'
import { readX5Info, recordingOf } from './x5-recording.mjs'

const FULL_S = 29 * 60 + 57
export const clipName = (file) =>
  basename(file)
    .replace(/\.\w+$/, '')
    .toUpperCase()

// The Wizard asks every few seconds while it collects
const read = new Map()
function readClip(file) {
  const { size, mtimeMs } = statSync(file),
    key = `${file}|${size}|${mtimeMs}`
  if (!read.has(key)) {
    const { video, duration } = probe(file)
    read.set(key, { file, ...video, duration, size, ...readX5Info(file) })
  }
  return read.get(key)
}

// insv, insvFiles: from sessionSources. Files typed into session.json are used as they are. Otherwise the files that go
// on from the chosen one belong to the same recording.
// more: the recording has files that are not here, `before` the first one or `after` the last one.
export function x5Visit(sess, { insv, insvFiles }, unreadable = (_file, _error) => {}) {
  const near = insvFiles ? [] : listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.(insv|mp4)$/i),
    // one clip can be there twice, as .insv and as the .mp4 that came over Wi-Fi
    files = [...(insvFiles || [insv]), ...near.filter((f) => clipName(f) !== clipName(insv))]
  const clips = files.flatMap((file) => {
    try {
      return [{ ...readClip(file) }]
    } catch (e) {
      if (insvFiles || file === insv) throw e
      unreadable(file, e)
      return []
    }
  })
  const rec = insvFiles ? { clips, joins: [], others: [] } : recordingOf(clips, insv),
    more = !insvFiles && {
      before: rec.clips[0].index > 0,
      after: rec.clips.at(-1).duration >= FULL_S,
    }
  return { ...rec, more: more && (more.before || more.after) ? more : null }
}
