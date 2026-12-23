// Two people can have the same notes open. A page says which fields it changed and what they held before
// (`edited: { note id: { field: value before } }`) and which notes are new (`added: [id]`), so a save changes only
// those and leaves alone what someone else did meanwhile. Used by the site (lib/site.mjs) and by a viewer on its own
// (serve.mjs). Pages from before this don't send it, and their saves are read as before.
export const POSITION = ['anchor', 'world', 'dirs', 'open', 'robot', 'view', 'frame', 't']

const plain = (v) => (v == null || v === '' ? null : v)
export const same = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b))
export const editsOf = (body) =>
  body.edited && typeof body.edited === 'object' && !Array.isArray(body.edited)
    ? { fields: body.edited, added: new Set(Array.isArray(body.added) ? body.added : []) }
    : null

// The fields of `mine` to put on `saved`. When both sides changed the same field, the later change wins and the
// page is told about the ones it lost.
export function pickEdits(saved, mine, before, allowed = (_field) => true) {
  const newer = String(mine.updated || '') > String(saved.updated || '')
  const changed = Object.keys(before || {}).filter((k) => allowed(k) && !same(saved[k], mine[k]))
  const lost = changed.filter((k) => !newer && !same(saved[k], before[k]))
  if (lost.some((k) => POSITION.includes(k)))
    // half a position from each side would be a place neither of them chose
    lost.push(...changed.filter((k) => POSITION.includes(k) && !lost.includes(k)))
  return { take: changed.filter((k) => !lost.includes(k)), lost }
}

export const nextNum = (items) => items.reduce((most, n) => Math.max(most, n?.num || 0), 0) + 1

// The notes file of a viewer on its own (`had`: as it is now) after a page's save.
export function mergeNotes(had, body) {
  const { removed = [], edited: _edited, added: _added, ...doc } = body
  const edits = editsOf(body)
  const gone = new Set(removed)
  const list = (Array.isArray(had?.items) ? had.items : []).filter((n) => n?.id)
  if (!edits) {
    const settled = new Set([...removed, ...doc.items.map((n) => n?.id)])
    if (Array.isArray(body.removed)) doc.items.push(...list.filter((n) => !settled.has(n.id)))
    return { doc, removed: removed.filter((id) => !doc.items.some((n) => n?.id === id)), lost: [] }
  }
  const names = new Set((doc.categories || []).map((c) => c?.name))
  doc.categories = [
    ...(doc.categories || []),
    ...(had?.categories || []).filter((c) => !names.has(c?.name)),
  ]
  const items = list.filter((n) => !gone.has(n.id)).map((n) => ({ ...n }))
  const lost = []
  for (const mine of doc.items) {
    if (!mine?.id || gone.has(mine.id)) continue
    const before = edits.fields[mine.id]
    const it = items.find((n) => n.id === mine.id)
    if (!it) {
      const isNew = edits.added.has(mine.id)
      if (!isNew && !before) continue // deleted by someone else, and not touched here
      const note = isNew ? { ...mine } : { ...mine, snapshot: keepInline(mine.snapshot) }
      if (items.some((n) => n.num === note.num)) note.num = nextNum(items)
      items.push(note)
      continue
    }
    const pick = pickEdits(
      it,
      mine,
      before,
      (k) => !['id', 'num', 'comments', 'history'].includes(k),
    )
    for (const k of pick.take) it[k] = mine[k]
    if (pick.take.length && String(mine.updated || '') > String(it.updated || ''))
      it.updated = mine.updated
    if (pick.lost.length) lost.push({ id: it.id, num: it.num, fields: pick.lost })
    const known = new Set((it.history || []).map((h) => JSON.stringify(h)))
    const fresh = (mine.history || []).filter(
      (h) => !known.has(JSON.stringify(h)) && !pick.lost.includes(h.field),
    )
    if (fresh.length) it.history = [...(it.history || []), ...fresh]
    const said = new Set((it.comments || []).map((c) => c.id))
    const more = (mine.comments || []).filter((c) => c?.id && !said.has(c.id))
    if (more.length) it.comments = [...(it.comments || []), ...more]
  }
  return {
    doc: { ...doc, items },
    removed: list.map((n) => n.id).filter((id) => gone.has(id)),
    lost,
  }
}
// A note that was deleted on the server lost its picture file with it. One held inside the note is still there.
export const keepInline = (picture) => (String(picture || '').startsWith('data:') ? picture : null)
