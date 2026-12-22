// A visit processed again with BOTH another cut and another map. Building truth, maps A and B as in map-change.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { remapFrames } from '../workshop/lib/recut.mjs'
import { buildSite, loadIssues, notesForRun, applyNotesFromRun, readTour } from '../workshop/lib/site.mjs'
import { chain, invert, movePoint } from '../workshop/lib/mapframe.mjs'
import { keepFindings } from '../workshop/process/findings.mjs'

const A = 'demo-L1-20260101-090000', B = 'demo-L1-20260201-090000', FPS = 10
const FRAME = { [A]: { theta: 0, tx: 0, ty: 0, dz: -0.58 }, [B]: { theta: 37, tx: 4.2, ty: -11.5, dz: -0.61 } }
const near = (p, q, tol, m) => p.forEach((v, i) => assert.ok(Math.abs(v - q[i]) <= tol, `${m}: ${p} vs ${q}`))
// building x of X5 frame k: holds at 2 m until 140, walks 0.05 m a frame to 8 m at 260, holds until 400
const xAt = (k) => (k < 140 ? 2 : k < 260 ? 2 + (k - 140) * 0.05 : 8)
const onMap = (map, k) => movePoint(FRAME[map], [xAt(k), 3])
const read = (f) => JSON.parse(readFileSync(f, 'utf8'))

function world(t, { linked = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'r360-both-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dirs = { sessionsDir: join(root, 'sessions'), sitesDir: join(root, 'sites'), mapsDir: join(root, 'maps') }
  const sess = join(dirs.sessionsDir, 'v'), viewer = join(sess, 'viewer'), data = join(viewer, 'data')
  const siteDir = join(dirs.sitesDir, 'demo')
  mkdirSync(data, { recursive: true }); mkdirSync(join(dirs.mapsDir, 'demo', 'L1'), { recursive: true }); mkdirSync(siteDir, { recursive: true })
  if (linked) writeFileSync(join(dirs.mapsDir, 'demo', 'L1', 'floor.json'), JSON.stringify({ aligns: [{ from: A, to: B, ...chain(invert(FRAME[A]), FRAME[B]), rms: 0.03, accepted: true }] }))
  const cfg = { site: 'demo', floor: 'L1', route: 'loop', start: '2026-01-02T10:00:00' }
  const camera = (m) => ({ cz: 1.2 + FRAME[m].dz, floorZ: FRAME[m].dz, dfwd: 0, dleft: 0, dyaw: 0 })
  const rowsOf = (map, c0, n) => Array.from({ length: n }, (_, i) => { const p = onMap(map, c0 + i); return [p[0], p[1], FRAME[map].theta, 0] })
  let processed = null
  const checks = []
  const write = (map, c0, n) => {
    writeFileSync(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify({ id: 'v', title: 'v', kind: 'Route', fps: FPS, frames: n, duration: n / FPS,
      rows: rowsOf(map, c0, n).flatMap(([x, y, h, f]) => [Math.round(x * 100), Math.round(y * 100), Math.round(h * 10), f]), events: [], cut: { c0, c1: c0 + n, from: c0 / FPS },
      map: { w: 9, h: 9, res: 0.1, origin: [0, 0], png: 'data/map.png' }, camera: camera(map), cloudInfo: { map, grid: 0.03 } }) + ';')
    processed = { viewer: 'viewer', inputs: { map: '/maps/' + map, insv: 'VID_1.insv' }, sync: { export_frame_offset: 0 } }
    writeFileSync(join(sess, 'session.json'), JSON.stringify({ ...cfg, processed, inputs: {} })) // as the Wizard writes it: no map name
  }
  // as main() in process-session.mjs: moveSavedFrames, keepFindings, writeViewer, saveFindings
  const process = (map, c0, n, { stopBeforeTrack = false } = {}) => {
    const report = remapFrames({ id: 'v', viewer, siteDir, processed }, { base: c0, Ef: 0, frames: n, fps: FPS, rows: rowsOf(map, c0, n), camera: camera(map), map, insv: 'VID_1.insv' })
    const save = keepFindings({ id: 'v', viewer, cfg, check: (...a) => checks.push(a) }, { cloudInfo: { map }, camera: camera(map) }, dirs.mapsDir, dirs.sitesDir)
    if (stopBeforeTrack) return report
    write(map, c0, n); save()
    return report
  }
  const note = (id, k, c0, anchor) => {
    const p = onMap(A, k)
    return { id, num: id === 'pin' ? 1 : 2, category: 'Crack', status: 'Open', notes: '', frame: k - c0, t: (k - c0) / FPS, dirs: [[0, 10]], anchor, updated: '2026-01-01T10:00:00Z',
      robot: { x: p[0], y: p[1], heading: 0 }, ...(anchor === 'world' ? { world: { c: movePoint(FRAME[A], [5, 5, 1.4]), pts: [movePoint(FRAME[A], [5, 5, 1.4])], cam: movePoint(FRAME[A], [xAt(k), 3, 1.2]), normal: [0, -1, 0], dist: 2 } } : {}) }
  }
  return { ...dirs, viewer, data, siteDir, write, process, note, checks, build: () => buildSite('demo', { ...dirs, log: () => {} }) }
}
const ann = (w) => read(join(w.data, 'annotations.json')).items
const meas = (w) => read(join(w.data, 'measurements.json'))

test('cut and map change in one Process: every finding is on its picture and in its place, once', (t) => {
  const w = world(t)
  w.write(A, 100, 250)
  const notes = [w.note('pin', 200, 100, 'world'), w.note('moment', 180, 100, 'moment')]
  writeFileSync(join(w.data, 'annotations.json'), JSON.stringify({ items: notes }))
  writeFileSync(join(w.data, 'measurements.json'), JSON.stringify({ version: 1, items: [{ id: 'm', num: 1, frame: 90, a: [1, 2, 3], b: [2, 2, 3], rays: { a: { f: 90 }, b: { f: 95 } } }] }))
  w.build()
  const issues0 = JSON.stringify(loadIssues(w.siteDir).items)

  // a first try is stopped before the new track is written, then it runs again
  w.process(B, 60, 300, { stopBeforeTrack: true })
  w.process(B, 60, 300)
  const [pin, moment] = ann(w)
  assert.deepEqual([pin.frame, moment.frame], [140, 120])
  assert.deepEqual([pin.map, moment.map], [B, B])
  near([moment.robot.x, moment.robot.y], onMap(B, 180), 0.011, 'picture note robot on B')
  assert.equal(moment.robot.heading, 37)
  near(pin.world.c, movePoint(FRAME[B], [5, 5, 1.4]), 0.002, 'pin on B')
  near([pin.robot.x, pin.robot.y], onMap(B, 200), 0.011, 'pin robot on B')
  assert.equal(meas(w).items.length, 0)
  assert.deepEqual([meas(w).earlier[0].map, meas(w).earlier[0].items[0].frame, meas(w).earlier[0].items[0].rays.b.f], [A, 130, 135])

  // the site
  const site = w.build(), doc = loadIssues(w.siteDir), T = readTour(w.viewer)
  assert.deepEqual(doc.items.map((i) => [i.id, i.frame, i.map]), [['pin', 140, A], ['moment', 120, A]])
  near(doc.items[0].world.c, movePoint(FRAME[A], [5, 5, 1.4]), 0.002, 'saved pin stays on A')
  const seen = notesForRun(site, doc, site.runs[0], T).items
  near(seen[0].world.c, movePoint(FRAME[B], [5, 5, 1.4]), 0.002, 'seen pin on B')
  near([seen[1].robot.x, seen[1].robot.y], onMap(B, 180), 0.011, 'seen picture note robot on B')
  // the page sends everything back
  applyNotesFromRun(site, doc, site.runs[0], { items: seen.map((n) => ({ ...n, status: 'In progress', updated: '2026-05-01T00:00:00Z' })) })
  assert.deepEqual(doc.items.map((i) => [i.frame, i.map]), [[140, A], [120, A]])
  assert.equal(site.floors[0].routes[0].stops.length, 2, 'the same two stops')
  assert.deepEqual(site.runs[0].stops.map((s) => s.d < 0.03), [true, true])

  // back to the first map and the first cut: every value returns
  w.process(A, 100, 250)
  const back = ann(w)
  for (const [i, n] of back.entries()) {
    assert.equal(n.frame, notes[i].frame); near([n.robot.x, n.robot.y], [notes[i].robot.x, notes[i].robot.y], 0.011, n.id + ' robot back')
    if (n.world) assert.deepEqual(n.world, notes[i].world)
  }
  assert.deepEqual([meas(w).items[0].frame, meas(w).items[0].rays], [90, { a: { f: 90 }, b: { f: 95 } }])
  w.build()
  const strip = (s) => JSON.parse(s).map(({ frame, t, world, robot, map }) => ({ frame, t, world, robot, map }))
  assert.deepEqual(strip(JSON.stringify(loadIssues(w.siteDir).items)), strip(issues0))
})

test('cut and map change without an alignment: the picture stays right and nothing is drawn in a wrong place', (t) => {
  const w = world(t, { linked: false })
  w.write(A, 100, 250)
  writeFileSync(join(w.data, 'annotations.json'), JSON.stringify({ items: [w.note('pin', 200, 100, 'world'), w.note('moment', 180, 100, 'moment')] }))
  w.process(B, 60, 300)
  for (const n of ann(w)) assert.deepEqual([n.anchor, n.world, n.robot, n.map], ['moment', undefined, undefined, B])
  assert.deepEqual(ann(w).map((n) => n.frame), [140, 120])
  w.process(B, 80, 270)
  assert.deepEqual(ann(w).map((n) => n.frame), [120, 100])
  w.process(A, 100, 250)
  assert.deepEqual(ann(w).map((n) => [n.frame, n.map, !!n.world]), [[100, A, true], [80, A, false]])
  near([ann(w)[1].robot.x, ann(w)[1].robot.y], onMap(A, 180), 0.011, 'robot back')
})

test('a finding cut away while the map changes waits, and comes back in place', (t) => {
  const w = world(t)
  w.write(A, 100, 250)
  writeFileSync(join(w.data, 'annotations.json'), JSON.stringify({ items: [w.note('moment', 110, 100, 'moment')] }))
  const r = w.process(B, 150, 200)
  assert.deepEqual(r.outside, ['Note 2'])
  assert.equal(ann(w)[0].frame, 0)
  w.process(B, 100, 250)
  assert.equal(ann(w)[0].frame, 10)
  near([ann(w)[0].robot.x, ann(w)[0].robot.y], onMap(B, 110), 0.011, 'robot')
})

test('the ends of a cut on another map count as the route\'s stops', (t) => {
  const w = world(t)
  w.write(A, 100, 300) // both holds are seen: two stops on map A
  assert.equal(w.build().runs[0].stops.length, 2)
  w.process(B, 139, 122) // cut exactly from the end of the first hold to arrival at the second
  const site = w.build()
  assert.equal(site.floors[0].map, B)
  assert.deepEqual(site.runs[0].stops.map((s) => [s.n, s.d < 0.1]), [[1, true], [2, true]])
  assert.equal(site.floors[0].routes[0].stops.length, 2)
})
