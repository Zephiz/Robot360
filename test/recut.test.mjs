import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { moveItem, remapCheck, remapFrames } from '../workshop/lib/recut.mjs'

const FPS = 24
// The robot walks 0.5 m per second along x. X5 frame k is always the same place and picture.
const rowsFrom = (base, frames, slip = 0) =>
  Array.from({ length: frames }, (_, i) => [(base + i + slip) * 0.5 / FPS, 0, 0, 0])
const pack = (rows) => rows.flatMap(([x, y, h, f]) => [x * 100, y * 100, h * 10, f * 10])

function visit(t, { base = 100, frames = 1000, notes = [], measurements = null, issues = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'r360-recut-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const viewer = join(root, 'viewer'), data = join(viewer, 'data'), siteDir = join(root, 'site')
  mkdirSync(data, { recursive: true })
  mkdirSync(siteDir)
  const track = (b, n) => writeFileSync(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify({
    fps: FPS, frames: n, rows: pack(rowsFrom(b, n)), cut: { c0: b, c1: b + n }, cloudInfo: { map: 'm1' }, camera: { cz: 0.5 },
  }) + ';\n')
  track(base, frames)
  const write = (file, doc) => writeFileSync(file, JSON.stringify(doc))
  write(join(data, 'annotations.json'), { items: notes })
  if (measurements) write(join(data, 'measurements.json'), measurements)
  write(join(siteDir, 'issues.json'), { items: issues })
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  return {
    track,
    notes: () => read(join(data, 'annotations.json')).items,
    measurements: () => read(join(data, 'measurements.json')),
    issues: () => read(join(siteDir, 'issues.json')).items,
    run: (b, n, extra = {}) => remapFrames(
      { id: 'run-a', viewer, siteDir, processed: { sync: { export_frame_offset: 0 }, inputs: { insv: 'C:\\x\\VID_1.insv' } } },
      { base: b, frames: n, fps: FPS, rows: rowsFrom(b, n), camera: { cz: 0.5 }, map: 'm1', insv: '/y/VID_1.insv', ...extra },
    ),
  }
}

test('a new cut keeps notes, issues and measurements on their own pictures', (t) => {
  const v = visit(t, {
    notes: [{ id: 'n1', num: 1, frame: 240, t: 10, anchor: 'moment', robot: { x: 7.083, y: 0, heading: 0 } }],
    measurements: {
      items: [{ id: 'm1', num: 1, frame: 300, rays: { a: { f: 298, dir: [1, 2] }, b: { f: 300, dir: [3, 4] } } }],
      earlier: [{ map: 'm0', items: [{ id: 'm0', num: 2, frame: 50 }] }],
    },
    issues: [{ id: 'i1', num: 1, firstRun: 'run-a', frame: 24, t: 1 }, { id: 'i2', num: 2, firstRun: 'run-b', frame: 24, t: 1 }],
  })
  const report = v.run(60, 1000)
  assert.equal(report.moved, 4)
  assert.deepEqual([report.outside, report.shifted], [[], []])
  const [note] = v.notes()
  assert.deepEqual([note.frame, note.t, note.cutBase], [280, 11.667, 60])
  assert.equal(note.robot.x, 7.083, 'the same picture is the same place')
  const [m] = v.measurements().items
  assert.deepEqual([m.frame, m.rays.a.f, m.rays.b.f], [340, 338, 340])
  assert.equal(v.measurements().earlier[0].items[0].frame, 90)
  assert.deepEqual(v.issues().map((i) => i.frame), [64, 24], 'another visit keeps its own frames')
  assert.equal(remapCheck(report).status, 'ok')
})

test('running again after a stop does not move anything twice', (t) => {
  const v = visit(t, { notes: [{ id: 'n1', num: 1, frame: 240, t: 10 }] })
  v.run(60, 1000)
  v.run(60, 1000) // stopped before the new track was written
  assert.equal(v.notes()[0].frame, 280)
  v.track(60, 1000)
  assert.equal(v.run(60, 1000).moved, 0)
  assert.equal(v.run(100, 1000).moved, 1)
  assert.equal(v.notes()[0].frame, 240)
})

test('a moment outside the cut is reported and comes back with a wider cut', (t) => {
  const click = (f) => ({ f, dir: [0, 0] })
  const v = visit(t, { measurements: { items: [{ id: 'm1', num: 1, frame: 10, rays: { a: click(10), b: click(90) } }] } })
  const report = v.run(150, 900)
  assert.deepEqual(report.outside, ['Measurement 1'])
  assert.equal(remapCheck(report).status, 'warn')
  let [m] = v.measurements().items
  assert.deepEqual([m.frame, m.cutAway, m.rays, m.cutRays], [0, { x5: 110, shown: 0 }, { b: click(40) }, { a: click(110) }])
  v.track(150, 900)
  assert.deepEqual(v.run(150, 900).outside, ['Measurement 1'], 'still said on the next Process')
  v.run(100, 1000)
  ;[m] = v.measurements().items
  assert.deepEqual([m.frame, m.cutAway, m.rays, m.cutRays], [10, undefined, { a: click(10), b: click(90) }, undefined])
})

test('an item given another frame while its own was cut away keeps the new one', () => {
  const cut = { to: 150, frames: 900, fps: FPS }
  const away = moveItem({ id: 'm1', frame: 10 }, { ...cut, from: 100 }).item
  assert.deepEqual([away.frame, away.cutAway], [0, { x5: 110, shown: 0 }])
  const placed = moveItem({ ...away, frame: 200 }, { from: 150, to: 100, frames: 1000, fps: FPS }).item
  assert.deepEqual([placed.frame, placed.cutAway], [250, undefined])
})

test('a changed clock is reported even when the cut starts at the same frame', (t) => {
  const v = visit(t, { notes: [{ id: 'n1', num: 7, frame: 240, t: 10, anchor: 'world' }] })
  const report = v.run(100, 1000, { rows: rowsFrom(100, 1000, 24) })
  assert.equal(report.moved, 0)
  assert.deepEqual(report.shifted, ['Note 7 (0.50 m, 0.0 deg)'])
  assert.equal(remapCheck(report).status, 'warn')
  assert.deepEqual(v.run(100, 1000, { rows: rowsFrom(100, 1000, 24), map: 'm2' }).shifted, [], 'places on two maps are not compared')
})

test('another recording never inherits frame numbers', (t) => {
  const v = visit(t, { notes: [{ id: 'n1', num: 1, frame: 240, t: 10 }] })
  const report = v.run(60, 1000, { insv: '/y/VID_2.insv' })
  assert.equal(v.notes()[0].frame, 240)
  assert.equal(remapCheck(report).status, 'fail')
})

test('items without a frame number are left as they are', () => {
  const item = { id: 'x', notes: 'typed by hand' }
  assert.equal(moveItem(item, { from: 0, to: 9, frames: 10, fps: FPS }).item, item)
})
