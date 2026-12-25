// A visit processed again on another map: what people saved on it belongs to the earlier map. Worked out before the new
// track replaces the old one, written right after it.
import { basename, join } from 'node:path'
import { settleFindings } from '../lib/mapframe.mjs'
import { SAFE, alignFor } from '../lib/maplib.mjs'
import { MAPS, SITES } from '../lib/paths.mjs'
import { nameRunMap, readTour, trackMap, writeJsonAtomic } from '../lib/site.mjs'
import { log } from '../lib/util.mjs'

export function keepFindings(
  { id, viewer, cfg, check },
  { cloudInfo, camera },
  maps = MAPS,
  sites = SITES,
) {
  let before
  try {
    before = readTour(viewer)
  } catch {
    return () => {} // an unreadable track names no map; the QA report already says it could not be compared
  }
  const from = trackMap(before, cfg),
    to = cloudInfo.map
  if (!from || from === to) return () => {}
  // Named now, while the old track still says where it was. Safe to do again if Process stops here.
  if (SAFE.test(cfg.site || '')) nameRunMap(join(sites, cfg.site), id, from, before.camera?.floorZ)
  const known = [cfg.site, cfg.floor, from, to].every((v) => SAFE.test(v || ''))
  const align = known ? alignFor(maps, cfg.site, cfg.floor, from, to) : null
  const dz = camera.floorZ - before.camera?.floorZ
  const link = align && {
    theta: align.theta,
    tx: align.tx,
    ty: align.ty,
    dz: Number.isFinite(dz) ? dz : 0,
    rms: align.rms,
  }
  const out = settleFindings(viewer, from, to, link, () => {}) // counts them for the report
  const notes = out.notes
    ? link
      ? `${out.notes} pinned note(s) moved with the accepted alignment.`
      : `${out.notes} pinned note(s) now show on their picture only, because the two maps are not lined up.`
    : ''
  const lengths = out.measurements
    ? `${out.measurements} measurement(s) keep their length. ${link ? 'They are drawn at the same place on this map, marked as from the earlier one.' : 'They are listed under the earlier map and not drawn, because the two maps are not lined up.'} `
    : ''
  if (out.any)
    check(
      'Findings from the earlier map',
      link || !out.notes ? 'info' : 'warn',
      `${from} → ${to}`,
      `${lengths}${notes} The original positions are kept.`,
    )
  return () => {
    // read again: an open page may have saved something since
    const files = []
    settleFindings(viewer, from, to, link, (file, doc) => {
      writeJsonAtomic(file, doc, { backup: true })
      files.push(basename(file))
    })
    if (files.length) log(`  findings kept from ${from}: ${files.join(', ')}`)
  }
}
