// The issue list on Site: who fixes an issue and by when, and where to look for its place on the other visits.
import test from 'node:test'
import assert from 'node:assert/strict'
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
  const { items, missed } = issuePlaces(site, pinned, runs)
  assert.deepEqual(
    items.map((p) => [p.run, p.what, p.frame]),
    [
      ['a', 'before', 50],
      ['b', 'first seen', 50],
      ['d', 'latest visit', 0],
    ],
  )
  assert.equal(missed, null)
  near(items[0].lon, -90, 0.1, 'the same spot looks the same way')
  near(items[0].heading, 90, 0.1, 'direction on the plan, for the 360 link')
  // The last walk starts 1 m further along, so the box is behind it to the left.
  near(items[2].lon, -90 - (Math.atan(1 / 2) * 180) / Math.PI, 0.2, 'turned to the box')
  assert.ok(items.every((p) => p.fov === items[0].fov && p.fov >= 55 && p.fov <= 100))
})

test('a visit that never passed the place is left out, and named when it is the newest', () => {
  const far = walk('c', { y: 9 })
  let { items, missed } = issuePlaces(site, pinned, [walk('b'), far])
  assert.deepEqual([items.length, missed], [1, 'c 10:00'])
  assert.equal(items[0].what, 'first seen')
  ;({ items, missed } = issuePlaces(site, pinned, [walk('a'), walk('b'), walk('b2'), far]))
  assert.deepEqual(
    items.map((p) => p.what),
    ['before', 'first seen', 'later visit'],
  )
  assert.equal(missed, 'c 10:00')
  assert.equal(issuePlaces(site, pinned, [walk('b')]).items[0].what, 'first seen, latest visit')
  assert.deepEqual(issuePlaces(site, { ...pinned, dirs: [] }, [walk('b')]).items, [])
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
