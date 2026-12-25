// Positions across maps. Every robot map has its own origin and direction, so a position only means something together
// with the map it was taken on. A saved position is never rewritten: it keeps the name of its map, and is moved into
// another map only while it is being read, with an alignment a person accepted (lib/maplib.mjs).
//   link: { theta (deg), tx, ty, dz (m) } takes a point on one map to the same place on the other
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const D2R = Math.PI / 180
export const SAME = { theta: 0, tx: 0, ty: 0, dz: 0 }
const cs = (L) => [Math.cos(L.theta * D2R), Math.sin(L.theta * D2R)]
const wrap180 = (a) => (((a % 360) + 540) % 360) - 180
const near = (v, digits) => +v.toFixed(digits)

export function movePoint(L, p) {
  const [c, s] = cs(L),
    q = [c * p[0] - s * p[1] + L.tx, s * p[0] + c * p[1] + L.ty]
  return p.length > 2 ? [...q, p[2] + (L.dz || 0)] : q
}
export function invert(L) {
  const [c, s] = cs(L)
  return {
    ...L,
    theta: -L.theta,
    tx: -(c * L.tx + s * L.ty),
    ty: s * L.tx - c * L.ty,
    dz: -(L.dz || 0),
  }
}
// first a, then b
export function chain(a, b) {
  const [tx, ty] = movePoint(b, [a.tx, a.ty])
  return { theta: wrap180(a.theta + b.theta), tx, ty, dz: (a.dz || 0) + (b.dz || 0) }
}
// A track's rows (x cm, y cm, heading 0.1 deg, camera 0.1 deg per frame) on another map.
export function rowsOnto(rows, L) {
  if (!L) return rows
  const out = [...rows]
  for (let i = 0; i < rows.length; i += 4) {
    const p = movePoint(L, [rows[i] / 100, rows[i + 1] / 100])
    out[i] = Math.round(p[0] * 1000) / 10
    out[i + 1] = Math.round(p[1] * 1000) / 10
    out[i + 2] = Math.round(wrap180(rows[i + 2] / 10 + L.theta) * 10)
  }
  return out
}
// how well both alignments match, added up as maplib's alignFor does
const chainFit = (a, b) => ({
  ...chain(a, b),
  rms: near(Math.hypot(a.rms || 0, b.rms || 0), 3),
})

// ---------------------------------------------------------------- a floor's maps
// floor.maps: { <map name>: { floorZ, link } }, link from that map to the floor's own map (floor.map). buildSite writes
// it, so a site copied to another computer without the map library still knows where everything is.
export function linkBetween(floor, from, to) {
  if (!from || !to || from === to) return SAME
  const A = floor?.maps?.[from]?.link,
    B = floor?.maps?.[to]?.link
  return A && B ? chain(A, invert(B)) : null
}
// From every other map of a floor to map `to`, with how well they match, for what was measured on an earlier map.
export function linksTo(floor, to) {
  const links = {}
  for (const [name, m] of Object.entries(floor?.maps || {})) {
    const link = name === to ? null : linkBetween(floor, name, to)
    if (link)
      links[name] = { ...link, rms: near(Math.hypot(m.rms || 0, floor.maps[to].rms || 0), 3) }
  }
  return links
}

// ---------------------------------------------------------------- notes
// A note as it sits on another map. Without a link it falls back to the picture it was drawn on: dirs and frame belong
// to the recording, so they stay true whatever happens to the map.
export function moveNote(note, link, to) {
  const from = note.map
  if (!link) {
    const { world, robot, ...rest } = note // the viewer works the robot's position out again from the frame
    return { ...rest, anchor: 'moment', placedFrom: { map: from, lost: true } }
  }
  const n = { ...note, map: to, placedFrom: { map: from } },
    m = (p) => movePoint(link, p).map((v) => near(v, 3))
  if (note.world) {
    const w = note.world,
      [c, s] = cs(link)
    n.world = {
      ...w,
      c: m(w.c),
      ...(w.pts ? { pts: w.pts.map(m) } : {}),
      ...(w.cam ? { cam: m(w.cam) } : {}),
      ...(w.normal
        ? {
            normal: [
              c * w.normal[0] - s * w.normal[1],
              s * w.normal[0] + c * w.normal[1],
              w.normal[2],
            ].map((v) => near(v, 4)),
          }
        : {}),
    }
  }
  if (note.robot) {
    const [x, y] = m([note.robot.x, note.robot.y])
    n.robot = { ...note.robot, x, y, heading: near(wrap180(note.robot.heading + link.theta), 1) }
  }
  return n
}

// ---------------------------------------------------------------- a visit processed again on another map
const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null)
const tagOf = (text) => '"' + createHash('sha256').update(text).digest('hex') + '"'
// Which version of a file a page has: sent with the file, and back with a save that builds on it.
export const fileTag = (f) => tagOf(existsSync(f) ? readFileSync(f) : '')
// Measurements: an earlier map's go to `earlier`, with the tape correction they were read with. Their lengths still hold
// (they were true on that map). Their ends stay as they were saved; `link`, where the maps are lined up, says how to
// draw them on this one. Going back to a map brings its own ones back.
export function settleMeasurements(doc, from, to, link = null) {
  const relink = ({ link: was, ...e }) => {
    const now = e.map === from ? link : was && link && chainFit(was, link)
    return now ? { ...e, link: { ...now, to } } : e // a link says which map it leads to
  }
  const earlier = (doc.earlier || []).map((e) => ({ ...e, items: [...e.items] })),
    back = earlier.find((e) => e.map === to)
  if (doc.items.length) {
    const same = earlier.find((e) => e.map === from)
    if (same) {
      same.items.push(...doc.items)
      if (doc.calib) same.calib = doc.calib
    } else earlier.push({ map: from, ...(doc.calib ? { calib: doc.calib } : {}), items: doc.items })
  }
  const { calib, settled, ...rest } = doc
  return {
    ...rest,
    map: to,
    ...(back?.calib ? { calib: back.calib } : {}),
    items: back?.items || [],
    earlier: earlier.filter((e) => e !== back).map(relink),
  }
}
// A page's save of the measurements. `seen`: the version of the file the page built on. A save that builds on an older one
// is refused, so that nothing someone else did is replaced; `already` says that this very save arrived before, so the page
// need not keep its copy. One exception: the visit was only processed on another map since. Then the page still has the
// earlier map's coordinates, and what it sends is put away the same way.
// In the file: `saved`, the last saves that arrived, and `settled`, the map change since the last one.
const SAVES_KEPT = 40
export function saveMeasurements(file, data, seen, write) {
  const { saved = [], settled, ...had } = read(file) || {},
    { saved: _, settled: __, ...mine } = data,
    sent = tagOf(JSON.stringify(mine)),
    short = sent.slice(1, 17),
    put = (doc) => write(file, { ...doc, saved: [...saved, short].slice(-SAVES_KEPT) })
  if (!seen || seen === fileTag(file)) {
    put(mine)
    return { tag: fileTag(file) }
  }
  // sent again, because the answer did not arrive
  if (JSON.stringify(had) === JSON.stringify(mine)) return { tag: fileTag(file) }
  if (settled?.seen === sent) return { tag: sent, moved: true }
  if (settled?.seen !== seen) return { refused: true, already: saved.includes(short) }
  put({
    ...settleMeasurements(mine, settled.from, had.map, settled.link),
    settled: { ...settled, seen: sent },
  })
  return { tag: sent, moved: true }
}
// Notes: the position moves with the link (or the note falls back to its picture), and `was` keeps the original one.
export function settleNotes(doc, from, to, link) {
  return {
    ...doc,
    items: doc.items.map((n) => {
      const at = { ...n, map: n.map || from },
        { was, ...rest } = at
      if (at.map === to) return at
      if (was?.map === to) {
        // back on its own map: exactly where it was, unless someone moved it since
        const moved =
          at.world &&
          link &&
          JSON.stringify(moveNote(was, invert(link), at.map).world) !== JSON.stringify(at.world)
        if (!moved) return { ...rest, ...was, anchor: was.world ? 'world' : at.anchor }
      }
      const { placedFrom, ...out } = moveNote(rest, link, to)
      return { ...out, map: to, was: was || { map: at.map, world: at.world, robot: at.robot } }
    }),
  }
}
// Files of the visit's viewer, before its new track is written. A stop halfway is safe: the next Process finds the
// old map in the old track again. Returns what changed, for the log.
export function settleFindings(viewer, from, to, link, write) {
  if (!from || !to || from === to) return null
  const mf = join(viewer, 'data', 'measurements.json'),
    nf = join(viewer, 'data', 'annotations.json'),
    m = read(mf),
    n = read(nf)
  const out = {
    from,
    to,
    measurements: m?.items?.length || 0,
    notes: n?.items?.filter((x) => x.world).length || 0,
    placed: !!link,
    any: !!(m?.items?.length || m?.earlier?.length || n?.items?.length),
  }
  // also without any: a page that is still open may send some from the earlier map (saveMeasurements)
  if (m?.map !== to)
    write(mf, {
      ...settleMeasurements({ version: 1, ...m, items: m?.items || [] }, from, to, link),
      settled: { from, link, seen: fileTag(mf) },
    })
  if (n?.items?.length) write(nf, settleNotes(n, from, to, link))
  return out
}
