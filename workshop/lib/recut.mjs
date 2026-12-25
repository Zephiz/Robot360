// Saved notes, site issues and measurements count frames from the first frame of the viewer's video. When Process cuts
// the same recording at another place, frame 0 is another picture, so those numbers have to move with it. The picture
// a person marked never changes: X5 frame = viewer frame + cut start + export start.
//
// Each moved item keeps the start it now counts from (cutBase). A Process that stops halfway can then run again
// without moving anything twice. An item without cutBase was saved with the track that is on disk.
// A moment the new cut leaves out waits in cutAway: its X5 frame (x5) and the end it opens at meanwhile (shown). It
// comes back if a later cut includes it, unless someone has given the item another frame since.
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { whileLocked } from './filelock.mjs'
import { readTour } from './performance.mjs'
import { writeJsonAtomic } from './site.mjs'
import { wrap180 } from './util.mjs'

export const MOVED_M = 0.1 // the camera's place at a saved moment changed by more than this: check the item
export const MOVED_DEG = 1

const round3 = (v) => Math.round(v * 1000) / 1000
// Export start in frames. The same export measures 0 one time and 1 the next, so a frame or two is not a real start.
const startOf = (Ef) => (Math.abs(Ef || 0) > 2 ? Ef : 0)
const isFrame = (v) => Number.isInteger(v)
const isAway = (item) => isFrame(item?.cutAway?.x5) && item.cutAway.shown === item.frame

// One saved item, counted from `from` before and `to` now. Returns the item as it should be stored.
export function moveItem(item, { from, to, frames, fps }) {
  if (!isFrame(item?.frame)) return { item, moved: false, outside: false }
  const base = isFrame(item.cutBase) ? item.cutBase : from
  const place = (source) => ({ frame: source - to, inside: source >= to && source - to < frames })
  const away = isAway(item),
    source = away ? item.cutAway.x5 : item.frame + base
  const { frame, inside } = place(source)
  if (base === to && inside === !away && away === !!item.cutAway)
    return { item, moved: false, outside: !inside }
  const next = { ...item, frame: Math.max(0, Math.min(frames - 1, frame)), cutBase: to }
  if ('t' in item) next.t = round3(next.frame / fps)
  if (inside) delete next.cutAway
  else next.cutAway = { x5: source, shown: next.frame }
  // The clicks of a measurement are cast again from their own frames by the tape check. A click whose picture is cut
  // away must not be cast from another one, so it waits in cutRays with its X5 frame.
  if (item.rays || item.cutRays) {
    const rays = {},
      waiting = {}
    for (const end of ['a', 'b']) {
      const ray = item.rays?.[end] || item.cutRays?.[end]
      if (!ray) continue
      const x5 = item.rays?.[end] ? ray.f + base : ray.f
      const at = place(x5)
      if (at.inside) rays[end] = { ...ray, f: at.frame }
      else waiting[end] = { ...ray, f: x5 }
    }
    delete next.rays
    delete next.cutRays
    if (Object.keys(rays).length) next.rays = rays
    if (Object.keys(waiting).length) next.cutRays = waiting
  }
  return { item: next, moved: true, outside: !inside }
}

// Where the camera was at frame i and which way the picture faced (the viewer's camAt).
function cameraOf(rows, camera, i) {
  if (!rows[i]) return null
  const [x, y, heading, forward] = rows[i],
    h = (heading * Math.PI) / 180,
    { dfwd = 0, dleft = 0, cz = 0, dyaw = 0 } = camera || {}
  return {
    x: x + dfwd * Math.cos(h) - dleft * Math.sin(h),
    y: y + dfwd * Math.sin(h) + dleft * Math.cos(h),
    z: cz,
    turn: forward + heading + dyaw,
  }
}
// track.js keeps cm and tenths of a degree in one flat list
const savedRows = (tour) =>
  Array.from({ length: tour.frames }, (_, i) => [
    tour.rows[4 * i] / 100,
    tour.rows[4 * i + 1] / 100,
    tour.rows[4 * i + 2] / 10,
    tour.rows[4 * i + 3] / 10,
  ])

// Moves every item of one list. old: the previous track, or null when places can't be compared (another map).
function moveList(items, move, { old: last, next }, name, report) {
  return items.map((old) => {
    const { item, moved, outside } = moveItem(old, move)
    const label = `${name} ${old?.num ?? old?.id ?? '?'}`
    if (moved) report.moved++
    if (outside) report.outside.push(label)
    const known = !isFrame(old?.cutBase) || old.cutBase === move.from
    if (last && known && !outside && isFrame(old?.frame) && !isAway(old)) {
      const a = cameraOf(last.rows, last.camera, old.frame),
        b = cameraOf(next.rows, next.camera, item.frame)
      if (a && b) {
        const m = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
          deg = Math.abs(wrap180(a.turn - b.turn))
        if (m > MOVED_M || deg > MOVED_DEG)
          report.shifted.push(`${label} (${m.toFixed(2)} m, ${deg.toFixed(1)} deg)`)
      }
    }
    // A picture-only note has no place of its own. Its robot position follows the track, but only on the same map: the
    // note still names the old one.
    const at =
      last && moved && !outside && item.robot && item.anchor !== 'world' && next.rows[item.frame]
    return at
      ? {
          ...item,
          robot: { x: round3(at[0]), y: round3(at[1]), heading: Math.round(at[2] * 10) / 10 },
        }
      : item
  })
}

// Call just before the new track replaces the old one: the old track says what the saved numbers mean.
// next: { base (cut start), Ef (export start), frames, fps, rows ([x m, y m, heading deg, robot-forward deg]),
// camera (its fitted place on the robot), map, insv }
export function remapFrames(run, next) {
  const change = () => moveFrames(run, next)
  return run.siteDir ? whileLocked(join(run.siteDir, 'issues.json'), change) : change()
}
function moveFrames({ id, viewer, siteDir = null, processed = null }, next) {
  const report = {
    from: null,
    to: next.base + startOf(next.Ef),
    moved: 0,
    outside: [],
    shifted: [],
    skipped: null,
  }
  const data = join(viewer, 'data'),
    trackFile = join(data, 'track.js')
  if (!existsSync(trackFile)) return report
  const docs = []
  const add = (file, pick) => {
    if (existsSync(file)) docs.push({ file, doc: JSON.parse(readFileSync(file, 'utf8')), pick })
  }
  add(join(data, 'annotations.json'), 'Note')
  add(join(data, 'measurements.json'), 'Measurement')
  if (siteDir) add(join(siteDir, 'issues.json'), 'Issue')
  const own = (pick, it) => pick !== 'Issue' || it?.firstRun === id
  const lists = ({ doc, pick }) => [
    ...(Array.isArray(doc?.items) ? [doc] : []),
    ...(pick === 'Measurement' && Array.isArray(doc?.earlier)
      ? doc.earlier.filter((e) => Array.isArray(e?.items))
      : []),
  ]
  if (!docs.some((d) => lists(d).some((l) => l.items.some((it) => own(d.pick, it))))) return report

  const tour = readTour(trackFile)
  // Before 13 December the cutter wrote the first frame twice, so those videos have one frame more than their cut.
  const twice = tour.cut && tour.frames === tour.cut.c1 - tour.cut.c0 + 1 ? 1 : 0
  report.from = (tour.cut?.c0 ?? 0) - twice + startOf(processed?.sync?.export_frame_offset)
  const before = processed?.inputs?.insv,
    name = (f) => basename(String(f).replace(/\\/g, '/'))
  if (before && next.insv && name(before) !== name(next.insv))
    report.skipped = `the X5 file changed from ${name(before)} to ${name(next.insv)}`
  else if (Math.abs(tour.fps - next.fps) > 0.01)
    report.skipped = `the frame rate changed from ${tour.fps} to ${next.fps}`
  if (report.skipped) return report

  const move = { from: report.from, to: report.to, frames: next.frames, fps: next.fps }
  const old =
    tour.cloudInfo?.map === next.map ? { rows: savedRows(tour), camera: tour.camera } : null
  for (const d of docs) {
    const count = report.moved
    for (const list of lists(d)) {
      const mine = list.items.filter((it) => own(d.pick, it))
      const moved = moveList(mine, move, { old, next }, d.pick, report)
      list.items = list.items.map((it) => (own(d.pick, it) ? moved[mine.indexOf(it)] : it))
    }
    if (d.pick === 'Measurement') delete d.doc.settled // a page still open counts the frames of the old video
    if (report.moved > count) writeJsonAtomic(d.file, d.doc, { backup: true })
  }
  return report
}

// The QA line for a report from remapFrames, or null when there was nothing to say.
export function remapCheck(r) {
  if (r.skipped)
    return {
      status: 'fail',
      value: `not moved: ${r.skipped}`,
      note: 'Notes, issues and measurements of this visit still count frames of the previous video. Do not rely on where they open.',
    }
  if (!r.moved && !r.outside.length && !r.shifted.length) return null
  const parts = []
  if (r.moved) parts.push(`${r.moved} moved by ${r.from - r.to} frames with the new cut`)
  if (r.outside.length)
    parts.push(`${r.outside.length} outside the new cut: ${r.outside.join(', ')}`)
  if (r.shifted.length)
    parts.push(`the camera's place changed for ${r.shifted.length}: ${r.shifted.join(', ')}`)
  return {
    status: r.outside.length || r.shifted.length ? 'warn' : 'ok',
    value: parts.join('; '),
    note: 'Each note, issue and measurement opens on the picture it was made on. One outside the cut opens at the nearest end. Where the place changed, its position on the map came from the old timing: open it and place it again.',
  }
}
