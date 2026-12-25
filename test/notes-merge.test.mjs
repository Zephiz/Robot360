// Saving notes while someone else has them open too: what each page sends, and what is kept.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { whileLocked } from '../workshop/lib/filelock.mjs'
import { addComment, applyNotesFromRun, notesForRun } from '../workshop/lib/site.mjs'
import { mergeNotes } from '../workshop/viewer-template/notes-merge.mjs'

const run = promisify(execFile)
const T = {
  title: 'Visit',
  video: 'v.mp4',
  fps: 10,
  frames: 2,
  rows: [0, 0, 0, 0, 100, 0, 0, 0],
  camera: {},
}
const site = {
  id: 'training',
  floors: [{ id: 'L1', map: 'm', maps: {}, routes: [] }],
  runs: ['First', 'Second'].map((id, i) => ({
    id,
    floor: 'L1',
    map: 'm',
    start: `2026-01-0${i + 1}T10:00:00`,
  })),
}
const [first, second] = site.runs
const note = (id, num, more) => ({
  id,
  num,
  category: 'Crack',
  status: 'Open',
  severity: 3,
  notes: id,
  anchor: 'world',
  dirs: [[0, 0]],
  world: { c: [1, 1, 1], pts: [[1, 1, 1]] },
  frame: 0,
  t: 0,
  updated: '2026-01-01T10:00:00Z',
  ...more,
})
const start = () => {
  const doc = { items: [], categories: [], imported: {} }
  applyNotesFromRun(site, doc, first, {
    items: [note('a', 1), note('b', 2)],
    added: ['a', 'b'],
    edited: {},
  })
  return doc
}
const page = (doc, run) => structuredClone(notesForRun(site, doc, run, T).items)
const saveAs = (doc, run, items, more) =>
  applyNotesFromRun(site, doc, run, { items, removed: [], added: [], edited: {}, ...more })

test('two devices change different fields of one issue, and both changes stay', () => {
  const doc = start(),
    mine = page(doc, first),
    theirs = page(doc, second)
  Object.assign(mine[0], { severity: 5, updated: '2026-01-01T11:00:00Z' })
  saveAs(doc, first, mine, { edited: { a: { severity: 3 } } })
  Object.assign(theirs[0], { assignee: 'Ben', updated: '2026-01-01T12:00:00Z' })
  const out = saveAs(doc, second, theirs, { edited: { a: { assignee: null } } })
  assert.deepEqual([doc.items[0].severity, doc.items[0].assignee, out.lost], [5, 'Ben', []])
  assert.deepEqual(
    doc.items[0].history.map((h) => h.field),
    ['raised', 'severity', 'assignee'],
  )
})

test('the later change to the same field wins, and the page that lost is told', () => {
  const doc = start(),
    early = page(doc, first),
    late = page(doc, second)
  Object.assign(late[0], { severity: 1, updated: '2026-01-01T12:00:00Z' })
  saveAs(doc, second, late, { edited: { a: { severity: 3 } } })
  Object.assign(early[0], { severity: 5, notes: 'mine', updated: '2026-01-01T11:00:00Z' })
  const out = saveAs(doc, first, early, { edited: { a: { severity: 3, notes: 'a' } } })
  assert.deepEqual([doc.items[0].severity, doc.items[0].notes], [1, 'mine'])
  assert.deepEqual(out.lost, [{ id: 'a', num: 1, fields: ['severity'] }])
})

test('a deleted issue is not brought back, unless it was changed on the other device', () => {
  const doc = start(),
    stale = page(doc, first)
  saveAs(doc, first, [], { removed: ['a', 'b'] })
  assert.equal(doc.items.length, 0)
  Object.assign(stale[1], { notes: 'still needed', snapshot: 'data/snapshots/b.jpg' })
  saveAs(doc, first, stale, { edited: { b: { notes: 'b' } } })
  assert.deepEqual(
    doc.items.map((n) => [n.id, n.notes, n.snapshot]),
    [['b', 'still needed', null]],
  )
})

test('an issue keeps its number, whatever number a page has for it', () => {
  const doc = start(),
    later = page(doc, second)
  // A note added in an open page of the older visit took a number that the site had already given away.
  saveAs(doc, first, [...page(doc, first), note('c', 2)], { added: ['c'] })
  assert.equal(doc.items[2].num, 3)
  for (const more of [{ edited: { c: { notes: 'c' } } }, { edited: undefined, added: undefined }])
    saveAs(doc, first, [note('c', 2, { notes: 'edited', updated: '2026-01-02T10:00:00Z' })], more)
  assert.deepEqual([doc.items[2].num, doc.items[2].notes], [3, 'edited'])
  assert.equal(later.length, 2)
})

test('a note that someone changed after the page saw it is not deleted, on the site or on its own', () => {
  const doc = start(),
    [a, b] = page(doc, first),
    seen = { a: a.updated, b: b.updated }
  addComment(doc.items[0], { by: 'Ben', text: 'Still leaking' })
  const alone = structuredClone(doc)
  const out = saveAs(doc, first, [], { removed: ['a', 'b'], seen })
  assert.deepEqual([out.kept, out.removed], [['a'], ['b']])
  assert.deepEqual(
    doc.items.map((n) => n.id),
    ['a'],
  )
  const own = mergeNotes(alone, { items: [], edited: {}, added: [], removed: ['a', 'b'], seen })
  assert.deepEqual([own.kept, own.removed, own.doc.items.length], [['a'], ['b'], 1])
})

test('who replaces a change they had not seen is told, and the replaced text stays in the history', () => {
  for (const save of [
    (doc, body) => saveAs(doc, first, body.items, body),
    (doc, body) => {
      const out = mergeNotes(doc, { added: [], ...body })
      doc.items = out.doc.items
      return out
    },
  ]) {
    const doc = start(),
      [mine] = page(doc, first)
    doc.items[0].notes = 'by Ben'
    doc.items[0].updated = '2026-01-03T10:00:00Z'
    const late = { ...mine, notes: 'by Ann', updated: '2026-01-04T10:00:00Z' }
    const out = save(doc, { items: [late], edited: { a: { notes: 'a' } } })
    assert.deepEqual(out.replaced, [{ id: 'a', num: 1, fields: ['notes'] }])
    assert.equal(doc.items[0].notes, 'by Ann')
    assert.ok(doc.items[0].history.some((h) => h.field === 'notes' && h.from === 'by Ben'))
  }
})

test('the server remembers which saves of a page arrived', () => {
  const doc = start(),
    save = { page: 'page0001', n: 3 }
  saveAs(doc, first, [], { save })
  assert.equal(notesForRun(site, doc, first, T).saves.page0001, 3)
  assert.equal(mergeNotes(null, { items: [], edited: {}, save }).doc.saves.page0001, 3)
  for (let i = 0; i < 100; i++) saveAs(doc, first, [], { save: { page: 'other' + i, n: 1 } })
  assert.equal(Object.keys(doc.saves).length, 60)
  saveAs(doc, first, [], { save: { page: '__proto__', n: 1 } })
  assert.equal(Object.keys(doc.saves).length, 60)
})

test('an issue of another visit is refused when a page deletes it, and says so', () => {
  const doc = start()
  assert.deepEqual(saveAs(doc, second, [], { removed: ['a'] }), {
    removed: [],
    kept: ['a'],
    lost: [],
    replaced: [],
  })
})

test('a comment that is sent again is added once', () => {
  const [it] = start().items,
    comment = { by: 'Ann', text: 'Seen', id: 'cabcdef1234' }
  assert.equal(addComment(it, comment), addComment(it, comment))
  addComment(it, { ...comment, id: '<b>' })
  assert.deepEqual([it.comments.length, it.comments[1].id === '<b>'], [2, false])
})

test('a viewer on its own merges in the same way, with comments, history and categories', () => {
  const had = {
    categories: [{ name: 'Theirs' }],
    items: [
      note('a', 1, { severity: 5, history: [{ field: 'severity' }], comments: [{ id: 'c1' }] }),
      note('d', 2),
    ],
  }
  const mine = note('a', 1, {
    notes: 'mine',
    updated: '2026-01-03',
    history: [{ field: 'notes' }],
    comments: [{ id: 'c2' }],
  })
  const out = mergeNotes(had, {
    categories: [{ name: 'Mine' }],
    items: [mine, note('gone', 3), note('n', 2)],
    added: ['n'],
    edited: { a: { notes: 'a' } },
    removed: ['d'],
  })
  const [a, n] = out.doc.items
  assert.deepEqual([a.severity, a.notes, a.history.length, a.comments.length], [5, 'mine', 2, 2])
  assert.deepEqual([out.doc.items.length, n.id, n.num, out.removed], [2, 'n', 2, ['d']])
  assert.deepEqual(
    out.doc.categories.map((c) => c.name),
    ['Mine', 'Theirs'],
  )
  assert.equal('edited' in out.doc || 'added' in out.doc || 'removed' in out.doc, false)
})

test('two programs that change the same file take turns', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'r360-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'issues.json')
  writeFileSync(file, '0')
  const add = `import { whileLocked } from ${JSON.stringify(new URL('../workshop/lib/filelock.mjs', import.meta.url))}
    import { readFileSync, writeFileSync } from 'node:fs'
    for (let i = 0; i < 150; i++) whileLocked(process.argv[1], () => whileLocked(process.argv[1], () =>
      writeFileSync(process.argv[1], String(+readFileSync(process.argv[1], 'utf8') + 1))))`
  await Promise.all(
    [1, 2, 3].map(() => run(process.execPath, ['--input-type=module', '-e', add, file])),
  )
  assert.equal(readFileSync(file, 'utf8'), '450')
  // a lock left by a program that was ended does not block for ever, and a failed change lets go
  assert.throws(
    () =>
      whileLocked(file, () => {
        throw new Error('stop')
      }),
    /stop/,
  )
  assert.equal(
    whileLocked(file, () => 'free', 0),
    'free',
  )
})
