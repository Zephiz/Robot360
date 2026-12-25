// The issue list on Site: who fixes an issue and by when, and where to look for its place on the other visits.
import test from 'node:test'
import assert from 'node:assert/strict'
import { SAME, invert, movePoint } from '../workshop/lib/mapframe.mjs'
import { assignIssue, issuePlaces } from '../workshop/lib/site.mjs'

const near = (a, b, tolerance, message) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`)

test('a name and a due date are saved with a history row each, and only when they change', () => {
  const it = { assignee: '', due: '', updated: '2026-01-01T00:00:00.000Z', history: [] }
  assignIssue(it, { assignee: '  Aida ', due: '2026-12-18' })
  assert.deepEqual([it.assignee, it.due], ['Aida', '2026-12-18'])
  assert.deepEqual(
    it.history.map((h) => [h.field, h.from, h.to]),
    [
      ['assignee', null, 'Aida'],
      ['due', null, '2026-12-18'],
    ],
  )
  // The 360 view sends every note on each save, so a newer time keeps its older copy from undoing this.
  assert.ok(it.updated > '2026-12-01')
  const { updated } = it
  assignIssue(it, { assignee: 'Aida', due: '2026-12-18' })
  assert.deepEqual([it.history.length, it.updated], [2, updated])
  assignIssue(it, { assignee: 'Aida', due: '' })
  assert.deepEqual([it.history.length, it.due], [3, ''])
  for (const due of ['2026-02-30', '18/12/2026', 'soon'])
    assert.throws(() => assignIssue(it, { assignee: 'Tom', due }), /real date/)
  assert.equal(it.assignee, 'Aida', 'a refused date changes nothing')
  assignIssue(it, { due: '0027-01-05' })
  assert.equal(it.due, '2027-01-05', 'a year typed with two digits')
})

test('a name or a date that was not sent stays as a colleague just set it', () => {
  const it = { assignee: 'Ben', due: '2026-12-18' }
  assignIssue(it, { due: '2026-12-30' })
  assert.deepEqual([it.assignee, it.due], ['Ben', '2026-12-30'])
  assignIssue(it, { assignee: 'Aida' })
  assert.deepEqual([it.assignee, it.due], ['Aida', '2026-12-30'])
  assignIssue(it, { assignee: '' })
  assert.deepEqual([it.assignee, it.due, it.history.length], ['', '2026-12-30', 3])
})

// A 10 m walk along x at 1 m a second, looking along x. from: where the walk starts.
const walk = (id, { from = 0, y = 0, heading = 0 } = {}) => {
  const rows = []
  for (let i = 0; i <= 100; i++)
    rows.push(Math.round(100 * (from + i / 10)), 100 * y, 10 * heading, 0)
  return {
    R: { id, label: id + ' 10:00', floor: 'L1' },
    T: { fps: 10, frames: 101, rows, camera: { cz: 1, dfwd: 0, dleft: 0, dyaw: 0 } },
  }
}
const site = { floors: [{ id: 'L1' }], runs: [] }
// 2 m to the left of the walk at x = 5, seen from there. Left of the picture's middle is a negative longitude.
const box = {
  id: 'box',
  floor: 'L1',
  firstRun: 'b',
  frame: 50,
  dirs: [
    [-100, 10],
    [-80, 10],
    [-80, -10],
    [-100, -10],
  ],
  robot: { x: 5, y: 0, heading: 0 },
}
const pinned = {
  ...box,
  anchor: 'world',
  world: { c: [5, 2, 1], pts: [[5, 2, 1]], cam: [5, 0, 1] },
}

test('an issue shows its place before it was found, when it was found, and on the newest visit', () => {
  const runs = [walk('a'), walk('b'), walk('c'), walk('d', { from: 6 })]
  const { items, missed, earlier } = issuePlaces(site, pinned, runs)
  assert.deepEqual(
    items.map((p) => [p.run, p.what, p.frame]),
    [
      ['a', 'before', 50],
      ['b', 'first seen', 50],
      ['d', 'latest visit', 0],
    ],
  )
  assert.deepEqual([missed, earlier], [null, null])
  near(items[0].lon, -90, 0.1, 'the same spot looks the same way')
  near(items[0].heading, 90, 0.1, 'direction on the plan, for the 360 link')
  // The last walk starts 1 m further along, so the box is behind it to the left.
  near(items[2].lon, -90 - (Math.atan(1 / 2) * 180) / Math.PI, 0.2, 'turned to the box')
  assert.ok(items.every((p) => p.fov === items[0].fov && p.fov >= 55 && p.fov <= 100))
})

test('a visit that never came near is left out, and the newest one is named', () => {
  const far = walk('c', { y: 9 }),
    away = { label: 'c 10:00', why: 'away' }
  let { items, missed, earlier } = issuePlaces(site, pinned, [walk('b'), far])
  assert.deepEqual([items.length, missed, earlier], [1, away, null])
  assert.equal(items[0].what, 'first seen')
  ;({ items, missed } = issuePlaces(site, pinned, [walk('a'), walk('b'), walk('b2'), far]))
  assert.deepEqual(
    items.map((p) => p.what),
    ['before', 'first seen', 'later visit'],
  )
  assert.deepEqual(missed, away)
  ;({ items, earlier } = issuePlaces(site, pinned, [walk('a', { y: -9 }), walk('b')]))
  assert.deepEqual([items.map((p) => p.what), earlier], [['first seen, latest visit'], 'away'])
  assert.deepEqual(issuePlaces(site, { ...pinned, dirs: [] }, [walk('b')]).items, [])
  assert.equal(issuePlaces(site, pinned, [walk('a')]).gone, true, 'the visit that found it is gone')
})

// Regression check of 24 Dec: a notice seen from 6.2 m was passed at 0.55 m on another route.
test('a visit that took another way but walked past the thing shows it from there', () => {
  const seen = {
    ...pinned,
    robot: { x: 5, y: -4, heading: 0 },
    world: { c: [5, 2, 1], pts: [[5, 2, 1]], cam: [5, -4, 1] },
  }
  const runs = [walk('a', { y: 4 }), walk('b', { y: -4 }), walk('c', { y: 1.45 })]
  const { items, missed, earlier } = issuePlaces(site, seen, runs)
  assert.deepEqual([missed, earlier], [null, null])
  assert.deepEqual(
    items.map((p) => [p.what, !!p.beside, p.frame]),
    [
      ['before', true, 50],
      ['first seen', false, 50],
      ['latest visit', true, 50],
    ],
  )
  near(items[2].heading, 90, 0.5, 'the later visit looks at it from the same side')
  near(items[0].heading, -90, 0.5, 'the earlier visit was on its other side')
  assert.ok(items[2].fov > items[1].fov, 'from closer by it looks wider')
  // 3.5 m away is not past it
  assert.equal(
    issuePlaces(site, seen, [walk('b', { y: -4 }), walk('c', { y: 5.5 })]).missed.why,
    'away',
  )
  // Walking straight at the thing, the picture is taken from a step before it and not from on top of it.
  const ahead = {
    ...pinned,
    frame: 0,
    dirs: [
      [0, 5],
      [5, 0],
      [0, -5],
      [-5, 0],
    ],
    robot: { x: -4, y: 0, heading: 0 },
    world: { c: [5, 0, 1], pts: [[5, 0, 1]], cam: [-4, 0, 1] },
  }
  const at = issuePlaces(site, ahead, [walk('b', { from: -4 }), walk('c')]).items[1]
  assert.deepEqual([at.beside, at.frame, Math.abs(at.lon)], [true, 35, 0])
})

test('a visit on another map that is lined up shows the same place', () => {
  const link = { theta: 37, tx: 4, ty: -2, dz: 0 }, // from its map to the floor's
    lined = {
      floors: [{ id: 'L1', map: 'one', maps: { one: { link: SAME }, two: { link } } }],
      runs: [],
    }
  const first = walk('b'),
    other = walk('c')
  first.R.map = 'one'
  other.R.map = 'two'
  for (let i = 0; i < other.T.frames; i++) {
    const [x, y] = movePoint(invert(link), [other.T.rows[4 * i] / 100, 0])
    other.T.rows.splice(4 * i, 3, 100 * x, 100 * y, -370)
  }
  const { items } = issuePlaces(lined, { ...pinned, map: 'one' }, [first, other])
  assert.deepEqual([items[1].what, items[1].frame], ['latest visit', 50])
  near(items[1].lon, -90, 0.2, 'the same way in the picture')
  near(items[1].heading, 53, 0.2, 'on its own map')
})

test('a visit on a map that is not lined up, and an issue without a place, are not called missed', () => {
  const on = (map, w) => ({ ...w, R: { ...w.R, map } }),
    noted = { ...pinned, map: 'one' }
  const { items, missed, earlier } = issuePlaces(site, noted, [
    on('two', walk('a')),
    on('one', walk('b')),
    on('two', walk('c')),
  ])
  assert.deepEqual([items.length, missed, earlier], [1, { label: 'c 10:00', why: 'map' }, 'map'])
  const nowhere = { ...box, robot: undefined }
  assert.equal(issuePlaces(site, nowhere, [walk('b'), walk('c')]).missed.why, 'unplaced')
  // Only the spot it was seen from is known: the visit may still have passed the thing itself.
  assert.equal(issuePlaces(site, box, [walk('b'), walk('c', { y: 4 })]).missed.why, 'spot')
})

test('an outline with a corner on the wall behind still points at the thing in front', () => {
  const world = {
    ...pinned.world,
    c: [5, 6, 1],
    pts: [
      [5, 2, 1],
      [5, 10, 1],
    ],
  }
  const { items } = issuePlaces(site, { ...pinned, world }, [walk('b'), walk('d', { from: 6 })])
  near(
    items[1].lon,
    -90 - (Math.atan(1 / 2) * 180) / Math.PI,
    0.2,
    'distance of the nearest corner',
  )
})

test('an issue without a position in the building looks the same way from the same spot', () => {
  const { items } = issuePlaces(site, box, [walk('b'), walk('c', { heading: 30 })])
  near(items[1].lon, -60, 0.1, 'the robot faced 30 degrees further left')
  near(items[1].heading, 90, 0.1, 'the same direction in the building')
  assert.equal(items[1].pitch, items[0].pitch)
})
