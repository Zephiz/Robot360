// A floor mapped again: what people saved on the earlier map stays where it was in the building. Made-up floor, maps
// and visits only. Truth is kept in building coordinates, and each map is that building seen from another start.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  applyNotesFromRun,
  applyRoomsFromRun,
  buildSite,
  issueOnMap,
  loadIssues,
  notesForRun,
  placementForRun,
  readTour,
  renderReport,
  roomsForRun,
  routeStops,
  spotOnRun,
} from '../workshop/lib/site.mjs'
import { chain, invert, linksTo, movePoint, settleMeasurements } from '../workshop/lib/mapframe.mjs'
import { alignFor } from '../workshop/lib/maplib.mjs'
import { keepFindings } from '../workshop/process/findings.mjs'
import { saveImage } from '../workshop/lib/util.mjs'

const A = 'demo-L1-20260101-090000',
  B = 'demo-L1-20260201-090000',
  C = 'demo-L1-20260301-090000'
// building -> map. The floor is at a different height in each, because a map starts at the robot's lidar.
const FRAME = {
  [A]: { theta: 0, tx: 0, ty: 0, dz: -0.58 },
  [B]: { theta: 37, tx: 4.2, ty: -11.5, dz: -0.61 },
  [C]: { theta: -120, tx: -8, ty: 3, dz: -0.55 },
}
const between = (from, to) => chain(invert(FRAME[from]), FRAME[to])
const close = (p, q, tolerance, message) =>
  p.forEach((v, i) => assert.ok(Math.abs(v - q[i]) <= tolerance, `${message}: ${p} vs ${q}`))
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))

function floor(t) {
  const root = mkdtempSync(join(tmpdir(), 'r360-maps-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dirs = {
    sessionsDir: join(root, 'sessions'),
    sitesDir: join(root, 'sites'),
    mapsDir: join(root, 'maps'),
  }
  const accept = (...pairs) => {
    mkdirSync(join(dirs.mapsDir, 'demo', 'L1'), { recursive: true })
    const aligns = pairs.map(([from, to, accepted = true, off = 0]) => {
      const { theta, tx, ty } = between(from, to)
      return { from, to, theta, tx: tx + off, ty, rms: 0.03, accepted }
    })
    writeFileSync(join(dirs.mapsDir, 'demo', 'L1', 'floor.json'), JSON.stringify({ aligns }))
  }
  // walks 10 m along the building's x axis, holding still at 2 m and at 8 m
  const visit = (id, map, day) => {
    const rows = [],
      F = FRAME[map]
    for (let i = 0; i < 200; i++) {
      const x = i < 40 ? 2 : i < 160 ? 2 + (i - 40) * 0.05 : 8
      const p = movePoint(F, [x, 3])
      rows.push(Math.round(p[0] * 100), Math.round(p[1] * 100), Math.round(F.theta * 10), 0)
    }
    const data = join(dirs.sessionsDir, id, 'viewer', 'data')
    mkdirSync(data, { recursive: true })
    const tour = {
      ...{ id, title: id, kind: 'Route', fps: 10, frames: 200, duration: 20, rows, events: [] },
      map: { w: 10, h: 10, res: 0.1, origin: [0, 0], png: 'data/map.png' },
      camera: { cz: 1.2 + F.dz, floorZ: F.dz, ceilZ: 2.6 + F.dz, dfwd: 0, dleft: 0, dyaw: 0 },
      cloudInfo: { map, grid: 0.03 },
    }
    writeFileSync(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify(tour) + ';')
    writeFileSync(
      join(dirs.sessionsDir, id, 'session.json'),
      JSON.stringify({
        ...{ site: 'demo', floor: 'L1', route: 'loop', start: day + 'T10:00:00' },
        // as the Wizard and Process write it: the map is only named under "processed"
        processed: { viewer: 'viewer', inputs: { map: '/maps/' + map } },
        inputs: {},
      }),
    )
    return { data, tour }
  }
  const build = () => buildSite('demo', { ...dirs, log: () => {} })
  const site = join(dirs.sitesDir, 'demo')
  const tour = (id) => readTour(join(dirs.sessionsDir, id, 'viewer'))
  return { ...dirs, accept, visit, build, site, tour }
}
const SPOT = [5, 5, 1.4] // a crack on a wall, in the building
function crack(map) {
  const at = (p) => movePoint(FRAME[map], p),
    s = Math.sin((FRAME[map].theta * Math.PI) / 180),
    c = Math.cos((FRAME[map].theta * Math.PI) / 180)
  return {
    ...{ id: 'crack', num: 1, category: 'Crack', status: 'Open', notes: 'Crack' },
    ...{ frame: 100, t: 10, dirs: [[0, 10]], anchor: 'world', updated: '2026-01-01T10:00:00Z' },
    world: { c: at(SPOT), pts: [at(SPOT)], cam: at([5, 3, 1.2]), normal: [s, -c, 0], dist: 2 },
    robot: { x: at([5, 3])[0], y: at([5, 3])[1], heading: FRAME[map].theta },
  }
}
const save = (f, doc) => writeFileSync(join(f.site, 'issues.json'), JSON.stringify(doc))
function withCrack(f) {
  f.visit('first', A, '2026-01-02')
  const site = f.build(),
    doc = loadIssues(f.site)
  applyNotesFromRun(site, doc, site.runs[0], { items: [crack(A)] })
  save(f, doc)
  assert.equal(doc.items[0].map, A)
  return JSON.stringify(doc.items[0])
}

test('links between maps invert, chain and use only accepted alignments', (t) => {
  const f = floor(t),
    there = between(A, B),
    p = [3, -7, 1]
  close(movePoint(invert(there), movePoint(there, p)), p, 1e-9, 'there and back')
  f.accept([A, B], [B, C, false])
  assert.equal(alignFor(f.mapsDir, 'demo', 'L1', A, C), null)
  f.accept([A, B], [C, B])
  const L = alignFor(f.mapsDir, 'demo', 'L1', A, C)
  assert.deepEqual(L.via, [B])
  close(movePoint(L, [3, -7]), movePoint(between(A, C), [3, -7]), 1e-9, 'through the middle map')
})

test('a visit on a new map joins the floor once the maps are lined up, and sees the older finding in place', (t) => {
  const f = floor(t),
    saved = withCrack(f)
  f.visit('second', B, '2026-02-02')
  const apart = f.build()
  assert.deepEqual(
    apart.runs.map((r) => [r.id, r.apart?.map]),
    [
      ['first', undefined],
      ['second', B],
    ],
    'listed, and marked as not lined up',
  )
  assert.deepEqual([apart.skipped, apart.floors[0].routes[0].stops.length], [[], 2])
  // its page does not show the finding at a wrong place, and saving from there leaves it as it is
  const lost = notesForRun(apart, loadIssues(f.site), apart.runs[1], f.tour('second')).items
  assert.ok(lost.every((n) => !n.world))

  f.accept([A, B])
  const site = f.build(),
    second = site.runs.find((r) => r.id === 'second')
  assert.equal(site.floors[0].map, A)
  assert.equal(site.floors[0].routes[0].stops.length, 2, 'the same two stops, not four')
  assert.ok(second.stops.every((s) => s.d < 0.02))
  const note = notesForRun(site, loadIssues(f.site), second, f.tour('second')).items[0]
  close(note.world.c, movePoint(FRAME[B], SPOT), 0.002, 'crack on the new map, height included')
  close(note.world.normal, [Math.sin(0.6458), -Math.cos(0.6458), 0], 0.001, 'faces the same way')
  assert.equal(note.frame, 100, 'opens where it was first seen from')
  assert.equal(note.placedFrom.map, A)

  // the new visit's page sends every note back when it saves
  const doc = loadIssues(f.site)
  applyNotesFromRun(site, doc, second, { items: [note] })
  assert.equal(JSON.stringify(doc.items[0]), saved)
  applyNotesFromRun(site, doc, second, {
    items: [{ ...note, status: 'In progress', updated: '2026-03-01T00:00:00Z' }],
  })
  assert.equal(doc.items[0].status, 'In progress')
  assert.deepEqual(doc.items[0].world, JSON.parse(saved).world)
  assert.match(renderReport(site, doc, 'second'), /Lined up with demo-L1-20260101-090000/)

  // a site copied without the map library keeps the link; a better alignment replaces it, never the finding
  rmSync(f.mapsDir, { recursive: true })
  assert.equal(f.build().runs.length, 2)
  f.accept([A, B, true, 0.1])
  const again = f.build()
  const shifted = notesForRun(again, loadIssues(f.site), again.runs[1], f.tour('second')).items[0]
  assert.ok(Math.abs(shifted.world.c[0] - note.world.c[0] - 0.1) < 0.002)
  assert.equal(JSON.stringify(loadIssues(f.site).items[0]), saved)
})

test('an older visit added later does not move the floor to another map', (t) => {
  const f = floor(t)
  f.accept([A, B])
  f.visit('second', B, '2026-02-02')
  assert.equal(f.build().floors[0].map, B)
  f.visit('first', A, '2026-01-02')
  const site = f.build()
  assert.equal(site.floors[0].map, B)
  assert.equal(site.floors[0].planRun, 'second')
  assert.equal(site.floors[0].routes[0].stops.length, 2)
})

test('a visit processed again on another map keeps its findings', (t) => {
  const f = floor(t),
    saved = withCrack(f)
  f.visit('first', B, '2026-01-02')
  const apart = f.build().floors[0]
  assert.deepEqual([apart.map, routeStops(apart, apart.routes[0]).length], [B, 2])
  assert.equal(JSON.stringify(loadIssues(f.site).items[0]), saved)

  f.accept([A, B])
  const site = f.build(),
    run = site.runs[0]
  assert.equal(site.floors[0].map, B)
  assert.equal(site.floors[0].routes[0].stops.length, 2)
  close(
    [routeStops(site.floors[0], site.floors[0].routes[0])[0].x],
    [movePoint(FRAME[B], [2, 3])[0]],
    0.01,
    'the stop is on the new plan',
  )
  let doc = loadIssues(f.site)
  const note = notesForRun(site, doc, run, f.tour('first')).items[0]
  close(note.world.c, movePoint(FRAME[B], SPOT), 0.002, 'crack')
  applyNotesFromRun(site, doc, run, {
    items: [{ ...note, notes: 'Wider', updated: '2026-03-01T00:00:00Z' }],
  })
  assert.equal(doc.items[0].notes, 'Wider')
  assert.equal(doc.items[0].map, A)
  assert.deepEqual(doc.items[0].world, JSON.parse(saved).world)

  // moved by a person on the new map: the new position counts, and the history keeps the old one with its map
  const world = { ...note.world, c: [1, 2, 0], pts: [[1, 2, 0]] }
  applyNotesFromRun(site, doc, run, {
    items: [{ ...note, world, updated: '2026-03-02T00:00:00Z' }],
  })
  assert.deepEqual(doc.items[0].world.c, [1, 2, 0])
  assert.equal(doc.items[0].map, B)
  assert.equal(doc.items[0].history.find((h) => h.field === 'points').from.map, A)

  // never lined up: the picture it was drawn on still holds, the pin does not
  doc = { categories: [], items: [{ ...JSON.parse(saved), map: C }] }
  const lost = issueOnMap(site, doc.items[0], B)
  assert.equal(lost.anchor, 'moment')
  assert.equal(lost.world, undefined)
  assert.deepEqual(lost.dirs, [[0, 10]])
})

test('issues saved before positions named their map get the map their visit was on', (t) => {
  const f = floor(t)
  withCrack(f)
  const doc = loadIssues(f.site)
  delete doc.items[0].map
  save(f, doc)
  f.accept([A, B])
  f.visit('first', B, '2026-01-02') // processed again before this version first builds the site
  f.build()
  assert.equal(loadIssues(f.site).items[0].map, A)
})

test('rooms, a shared spot and the design model follow the building onto the other map', (t) => {
  const f = floor(t)
  f.visit('first', A, '2026-01-02')
  f.visit('second', B, '2026-02-02')
  f.accept([A, B])
  const site = f.build(),
    F = site.floors[0],
    [first, second] = site.runs
  const pts = [
    [0, 0],
    [4, 0],
    [4, 5],
  ]
  applyRoomsFromRun(F, first, [{ id: 'plant', name: 'Plant', pts }])
  const there = roomsForRun(F, second)
  close(there[0].pts[1], movePoint(FRAME[B], [4, 0]), 0.002, 'corner')
  const stored = JSON.stringify(F.rooms[0].pts)
  applyRoomsFromRun(F, second, [
    { ...there[0], name: 'Plant room' },
    { id: 'new', name: 'Store', pts: pts.map((p) => movePoint(FRAME[B], p)) },
  ])
  assert.equal(JSON.stringify(F.rooms[0].pts), stored)
  assert.equal(F.rooms[0].name, 'Plant room')
  close(roomsForRun(F, first)[1].pts[2], [4, 5], 0.002, 'drawn on the new map, seen on the old')
  close(spotOnRun(site, first, movePoint(FRAME[B], [5, 3]), second), [5, 3], 1e-6, 'same spot')
  const model = { theta: 10, tx: 1, ty: 2, tz: -0.58, map: A, pairs: [{ m: [0, 0], r: [1, 2] }] }
  const placed = placementForRun(F, second, model)
  close([placed.tx, placed.ty], movePoint(FRAME[B], [1, 2]), 1e-6, 'model origin')
  close([placed.theta, placed.tz], [47, -0.61], 1e-6, 'model direction and floor')
  close(placed.pairs[0].r, movePoint(FRAME[B], [1, 2]), 1e-6, 'picked pair')
})

test('Process sets measurements of the earlier map aside, and brings them back with it', (t) => {
  const f = floor(t),
    { data } = f.visit('first', A, '2026-01-02')
  const measurements = {
    version: 1,
    calib: { on: true, scale: 1.02 },
    items: [{ id: 'm1', num: 1, a: [0, 0, 0], b: [3, 0, 0], ea: 0.02, eb: 0.02, tape_m: 3.06 }],
  }
  writeFileSync(join(data, 'measurements.json'), JSON.stringify(measurements))
  writeFileSync(join(data, 'annotations.json'), JSON.stringify({ items: [crack(A)] }))
  const checks = [],
    run = {
      id: 'first',
      viewer: join(data, '..'),
      cfg: { site: 'demo', floor: 'L1' },
      check: (...c) => checks.push(c),
    }
  const process = (map) => {
    const save = keepFindings(
      run,
      { cloudInfo: { map }, camera: { floorZ: FRAME[map].dz } },
      f.mapsDir,
      f.sitesDir,
    )
    f.visit('first', map, '2026-01-02') // the new track
    save()
    return [read(join(data, 'measurements.json')), read(join(data, 'annotations.json')).items[0]]
  }
  f.accept([B, A])
  let [m, n] = process(B)
  assert.deepEqual(m.items, [])
  assert.equal(m.calib, undefined, 'a tape correction belongs to its map')
  const { link, ...kept } = m.earlier[0]
  assert.deepEqual(kept, { map: A, calib: measurements.calib, items: measurements.items })
  close(movePoint(link, [3, 0, 0]), movePoint(between(A, B), [3, 0, 0]), 0.002, 'where to draw it')
  assert.equal(link.rms, 0.03)
  close(n.world.c, movePoint(FRAME[B], SPOT), 0.002, 'note')
  assert.match(checks[0][3], /moved with the accepted alignment/)
  ;[m, n] = process(C)
  assert.equal(checks[1][1], 'warn')
  assert.equal(n.anchor, 'moment')
  assert.equal(m.earlier.length, 1)
  assert.equal(m.earlier[0].link, undefined, 'no alignment, so no place on this map')
  assert.deepEqual(m.earlier[0].items, measurements.items)
  ;[m, n] = process(A)
  assert.deepEqual([m.items, m.calib, m.earlier], [measurements.items, measurements.calib, []])
  assert.deepEqual(n.world, crack(A).world)
  assert.equal(n.was, undefined)
  process(A)
  assert.equal(checks.length, 3, 'the same map again changes nothing')
})

test('measurements of an earlier map get their place when the maps are lined up later, or in two steps', (t) => {
  const f = floor(t),
    p = [3, 1, 0.4]
  f.visit('first', A, '2026-01-02')
  f.visit('second', B, '2026-02-02')
  f.accept()
  assert.deepEqual(linksTo(f.build().floors[0], B), {})
  f.accept([B, A])
  const { [A]: link, ...others } = linksTo(f.build().floors[0], B)
  assert.deepEqual(others, {})
  assert.equal(link.rms, 0.03)
  close(movePoint(link, p), movePoint(between(A, B), p), 0.002, 'after a refresh')

  const items = [{ id: 'm1', num: 1, a: p, b: [0, 0, 0] }]
  let doc = settleMeasurements({ version: 1, items }, A, B, { ...between(A, B), rms: 0.03 })
  doc = settleMeasurements(doc, B, C, { ...between(B, C), rms: 0.04 })
  assert.deepEqual(doc.earlier[0].items, items)
  close(movePoint(doc.earlier[0].link, p), movePoint(between(A, C), p), 1e-9, 'two maps later')
  assert.equal(doc.earlier[0].link.rms, 0.05)
})

// What a site saved before anything named its map looks like: every name is null or missing.
function forgetMaps(f) {
  const file = join(f.site, 'site.json'),
    old = read(file),
    doc = loadIssues(f.site)
  for (const F of old.floors) {
    F.map = null
    delete F.maps
    for (const q of [...F.rooms, ...F.routes.flatMap((x) => x.stops)]) delete q.map
  }
  for (const R of old.runs) R.map = null
  for (const it of doc.items) delete it.map
  writeFileSync(file, JSON.stringify(old))
  save(f, doc)
  return {
    site: readFileSync(file, 'utf8'),
    issues: readFileSync(join(f.site, 'issues.json'), 'utf8'),
  }
}
test('a site saved without map names gets them, and says so when its visits are on two maps', (t) => {
  const f = floor(t)
  withCrack(f)
  f.visit('second', B, '2026-02-02')
  f.accept([A, B])
  f.build()
  forgetMaps(f)
  f.accept([A, B, false])
  assert.deepEqual(
    f.build().runs.map((r) => [r.map, !!r.apart]),
    [
      [A, false],
      [B, true],
    ],
  )
  assert.equal(loadIssues(f.site).items[0].map, A)

  f.accept([A, B])
  const site = f.build(),
    [F] = site.floors
  assert.deepEqual([F.id, F.map, ...site.runs.map((r) => r.map)], ['L1', A, A, B])
  assert.equal(F.routes[0].stops.length, 2)
  const doc = loadIssues(f.site)
  assert.equal(doc.items[0].map, A)
  close(
    notesForRun(site, doc, site.runs[1], f.tour('second')).items[0].world.c,
    movePoint(FRAME[B], SPOT),
    0.002,
    'crack',
  )
})
test('a site saved without map names still knows them after its only visit moves to another map', (t) => {
  const f = floor(t)
  withCrack(f)
  forgetMaps(f)
  f.accept([A, B])
  const move = () =>
    keepFindings(
      {
        id: 'first',
        viewer: join(f.sessionsDir, 'first', 'viewer'),
        cfg: { site: 'demo', floor: 'L1' },
        check: () => {},
      },
      { cloudInfo: { map: B }, camera: { floorZ: FRAME[B].dz } },
      f.mapsDir,
      f.sitesDir,
    )
  move() // stopped before the new track was written
  const done = move()
  f.visit('first', B, '2026-01-02')
  done()
  const site = f.build(),
    doc = loadIssues(f.site)
  assert.deepEqual([site.floors[0].map, doc.items[0].map], [B, A])
  close(
    doc.items[0].world.c,
    SPOT.map((v, i) => (i === 2 ? v - 0.58 : v)),
    0.002,
    'the saved position',
  )
  close(
    notesForRun(site, doc, site.runs[0], f.tour('first')).items[0].world.c,
    movePoint(FRAME[B], SPOT),
    0.002,
    'crack',
  )
  assert.equal(site.floors[0].routes[0].stops.length, 2, 'the same two stops')
})
test('a visit that names no floor keeps its floor id', (t) => {
  const f = floor(t)
  f.visit('first', A, '2026-01-02')
  const file = join(f.sessionsDir, 'first', 'session.json'),
    sess = read(file)
  delete sess.floor
  writeFileSync(file, JSON.stringify(sess))
  assert.deepEqual(
    f.build().floors.map((F) => [F.id, F.map]),
    [['main', A]],
  )
})
test('one map kept under two folder names is one map', (t) => {
  const f = floor(t),
    copy = 'copied-map'
  FRAME[copy] = FRAME[A]
  for (const [id, map, plan] of [
    ['first', A, 'plan'],
    ['second', copy, 'plan'],
    ['third', B, 'another plan'],
  ]) {
    const { data } = f.visit(id, map, '2026-01-02')
    writeFileSync(join(data, 'map.png'), plan)
  }
  assert.deepEqual(
    f.build().runs.map((r) => [r.id, !!r.apart]),
    [
      ['first', false],
      ['second', false],
      ['third', true],
    ],
  )
})

// The made-up floor's plan on a map: 12 x 8 m, walls around it. shown: how much of its length the robot saw.
function drawPlan(data, tour, map, shown = 12) {
  const res = 0.1,
    origin = [-25, -25],
    w = 500,
    px = Buffer.alloc(w * w, 205),
    back = invert(FRAME[map])
  for (let v = 0; v < w; v++)
    for (let u = 0; u < w; u++) {
      const [x, y] = movePoint(back, [
        origin[0] + (u + 0.5) * res,
        origin[1] + (w - 1 - v + 0.5) * res,
      ])
      if (x < -0.2 || y < -0.2 || x > Math.min(shown, 12.2) || y > 8.2) continue
      px[v * w + u] = x < 0 || y < 0 || x > 12 || y > 8 ? 0 : 254
    }
  saveImage(join(data, 'map.png'), w, w, px, 1)
  tour.map = { png: 'data/map.png', res, origin, w, h: w }
  writeFileSync(join(data, 'track.js'), 'window.TOUR = ' + JSON.stringify(tour) + ';')
}
test('the newest lined-up map that shows the whole floor is the plan', (t) => {
  const f = floor(t)
  withCrack(f)
  const add = (id, map, day, shown) => {
    const { data, tour } = f.visit(id, map, day)
    drawPlan(data, tour, map, shown)
  }
  add('first', A, '2026-01-02')
  f.accept([A, B])
  // a new map of a part of the floor does not replace the whole one
  add('second', B, '2026-02-02', 9)
  assert.equal(f.build().floors[0].map, A)
  add('second', B, '2026-02-02')
  const site = f.build(),
    [F] = site.floors,
    [stop] = routeStops(F, F.routes[0])
  assert.deepEqual([F.map, F.planRun, F.routes[0].stops.length], [B, 'second', 2])
  close([stop.x, stop.y], movePoint(FRAME[B], [2, 3]), 0.02, 'the first stop on the new plan')
  const [note] = loadIssues(f.site).items
  assert.equal(note.map, A, 'saved positions are not rewritten')
  close(issueOnMap(site, note, F.map).world.c, movePoint(FRAME[B], SPOT), 0.002, 'crack')
  // without the library the floor keeps its plan and its links
  rmSync(f.mapsDir, { recursive: true })
  const copy = f.build()
  assert.deepEqual([copy.floors[0].map, copy.runs.map((r) => !!r.apart)], [B, [false, false]])
  // a third map that is not lined up changes nothing for the others
  add('third', C, '2026-03-02')
  const apart = f.build()
  assert.deepEqual(
    [apart.floors[0].map, apart.runs.map((r) => !!r.apart)],
    [B, [false, false, true]],
  )
})

test('rooms of a map that is not lined up survive saving from another visit', (t) => {
  const f = floor(t)
  f.visit('first', A, '2026-01-02')
  f.visit('second', B, '2026-02-02')
  const site = f.build(),
    F = site.floors[0],
    pts = [
      [0, 0],
      [4, 0],
      [4, 5],
    ]
  applyRoomsFromRun(F, site.runs[0], [{ id: 'plant', name: 'Plant', pts }])
  assert.deepEqual(roomsForRun(F, site.runs[1]), [])
  applyRoomsFromRun(F, site.runs[1], [{ id: 'store', name: 'Store', pts }])
  assert.deepEqual(F.rooms.map((q) => [q.id, q.map]).sort(), [
    ['plant', A],
    ['store', B],
  ])
  // one that is shown is still deleted by leaving it out
  applyRoomsFromRun(F, site.runs[1], [])
  assert.deepEqual(
    F.rooms.map((q) => q.id),
    ['plant'],
  )
})

test('a note whose moment was cut out says so until someone places it again', (t) => {
  const f = floor(t)
  withCrack(f)
  const site = f.build(),
    doc = loadIssues(f.site),
    cutAway = { x5: 900, shown: 100 }
  doc.items[0].cutAway = cutAway
  const [note] = notesForRun(site, doc, site.runs[0], f.tour('first')).items
  assert.deepEqual(note.cutAway, cutAway)
  const at = (day) => `2026-03-0${day}T00:00:00Z`
  applyNotesFromRun(site, doc, site.runs[0], {
    items: [{ ...note, notes: 'Wider', updated: at(1) }],
  })
  assert.deepEqual([doc.items[0].notes, doc.items[0].cutAway], ['Wider', cutAway])
  applyNotesFromRun(site, doc, site.runs[0], {
    items: [{ ...note, dirs: [[5, 10]], updated: at(2) }],
  })
  assert.equal(doc.items[0].cutAway, undefined)
})
