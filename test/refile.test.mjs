// Correcting the floor of a visit after it was made (Wizard, Process step), when its map differs from the floor's.
// Made-up visits and maps only.
import test, { after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

const root = mkdtempSync(join(tmpdir(), 'r360-refile-')),
  data = join(root, 'data')
Object.assign(process.env, {
  R360_OFFLINE: '1',
  R360_HOME: join(root, 'home'),
  R360_PROJECT: data,
  R360_TEMP: join(root, 'tmp'),
})
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
const { actions } = await import('../workshop/capture/operations.mjs')
const { buildSite, loadIssues } = await import('../workshop/lib/site.mjs')

const siteDir = join(data, 'sites', 'demo'),
  file = (id) => join(data, 'sessions', id, 'session.json'),
  read = (path) => JSON.parse(readFileSync(path, 'utf8')),
  build = (id = 'demo') =>
    buildSite(id, {
      sessionsDir: join(data, 'sessions'),
      sitesDir: join(data, 'sites'),
      log: () => {},
    }),
  move = (session, floor, site = 'demo') =>
    actions.editSession({ session, site, floor, route: 'loop' })
beforeEach(() => rmSync(data, { recursive: true, force: true }))

// Stands still at 2 m and at 8 m along a 10 m walk.
function visit(id, floor, map, day) {
  const rows = Array.from({ length: 200 }, (_, i) => {
    const x = i < 40 ? 2 : i < 160 ? 2 + (i - 40) * 0.05 : 8
    return [Math.round(x * 100), 300, 0, 0]
  }).flat()
  const viewer = join(data, 'sessions', id, 'viewer', 'data')
  mkdirSync(viewer, { recursive: true })
  const tour = {
    ...{ id, title: id, kind: 'Route', fps: 10, frames: 200, duration: 20, rows, events: [] },
    map: { w: 10, h: 10, res: 0.1, origin: [0, 0], png: 'data/map.png' },
    camera: { cz: 0.6, floorZ: -0.6, ceilZ: 2, dfwd: 0, dleft: 0, dyaw: 0 },
    cloudInfo: { map, grid: 0.03 },
  }
  writeFileSync(join(viewer, 'track.js'), 'window.TOUR = ' + JSON.stringify(tour) + ';')
  writeFileSync(join(viewer, 'map.png'), map)
  const start = `2026-01-${day}T10:00:00`
  writeFileSync(
    file(id),
    JSON.stringify({ site: 'demo', floor, route: 'loop', start, processed: { viewer: 'viewer' } }),
  )
}
const raise = (run, floor) =>
  writeFileSync(
    join(siteDir, 'issues.json'),
    JSON.stringify({ items: [{ id: 'n1', num: 1, firstRun: run, floor, map: 'map-a' }] }),
  )
const runsOn = (site) => Object.fromEntries(site.runs.map((r) => [r.id, r.floor]))

test('a visit can move to a floor on another map, and says that its map is not lined up there', async () => {
  visit('one', 'L1', 'map-a', '02')
  visit('two', 'L2', 'map-b', '03')
  build()
  raise('one', 'L1')
  const { out } = await move('one', 'L2')
  assert.match(out, /^Saved: demo \/ L2/)
  assert.match(out, /map-a is not lined up with the plan of L2 \(map-b\)/)
  const site = build()
  assert.deepEqual(runsOn(site), { one: 'L2', two: 'L2' })
  assert.deepEqual(
    site.runs.map((r) => r.apart?.map),
    ['map-a', undefined],
  )
  assert.equal(site.runs[0].apart.plan.png, 'run/one/data/map.png')
  // the floor keeps its own plan and stops. The visit has no place there, so it adds none
  assert.equal(site.floors[0].map, 'map-b')
  assert.deepEqual(
    site.floors[0].routes[0].stops.map((s) => s.map),
    ['map-b', 'map-b'],
  )
  assert.deepEqual([site.runs[0].stopsReached, site.runs[0].stopsTotal], [0, 0])
  assert.equal(loadIssues(siteDir).items[0].floor, 'L2')
})

test('what was drawn and named on a floor waits when its visits leave, and comes back with them', async () => {
  const pts = [
    [0, 0],
    [4, 0],
    [4, 4],
  ]
  visit('one', 'L1', 'map-a', '02')
  visit('two', 'L2', 'map-b', '03')
  build()
  const saved = read(join(siteDir, 'site.json')),
    [L1] = saved.floors
  L1.name = 'Plant floor'
  L1.rooms = [{ id: 'r1', name: 'Pump room', map: 'map-a', pts }]
  L1.routes[0].stops[0].name = 'Pump room door'
  writeFileSync(join(siteDir, 'site.json'), JSON.stringify(saved))
  await move('one', 'L1', 'other')
  assert.deepEqual(runsOn(build()), { two: 'L2' })
  build() // and it stays through more than one refresh
  await move('one', 'L1')
  const site = build(),
    back = site.floors.find((f) => f.id === 'L1')
  assert.deepEqual(
    [back.name, back.rooms, back.routes[0].stops.map((s) => s.name)],
    ['Plant floor', [{ id: 'r1', name: 'Pump room', map: 'map-a', pts }], ['Pump room door', '']],
  )
  assert.equal(site.past, undefined)
})

test('a visit that was filed on the wrong floor first can be corrected, with what was found on it', async () => {
  visit('wrong', 'L2', 'map-a', '02')
  build()
  const saved = read(join(siteDir, 'site.json'))
  saved.floors[0].name = 'Second floor'
  saved.floors[0].routes[0].stops[0].name = 'Pump room door'
  saved.floors[0].rooms = [
    {
      id: 'r1',
      name: 'Pump room',
      map: 'map-a',
      pts: [
        [0, 0],
        [4, 0],
        [4, 4],
      ],
    },
  ]
  writeFileSync(join(siteDir, 'site.json'), JSON.stringify(saved))
  raise('wrong', 'L2')
  // the wrong visit gave the floor its map, so the real one has no place on the plan yet
  visit('right', 'L2', 'map-b', '03')
  assert.deepEqual(
    build().runs.map((r) => [r.id, !!r.apart]),
    [
      ['wrong', false],
      ['right', true],
    ],
  )

  assert.match((await move('wrong', 'L1')).out, /1 issue\(s\) raised in this run moved to L1/)
  const site = build()
  assert.deepEqual(runsOn(site), { wrong: 'L1', right: 'L2' })
  const [L1, L2] = ['L1', 'L2'].map((id) => site.floors.find((f) => f.id === id))
  assert.deepEqual([L1.map, L2.map, L2.name], ['map-a', 'map-b', 'Second floor'])
  assert.equal(L1.routes[0].stops[0].name, 'Pump room door')
  assert.deepEqual([L1.rooms.length, L2.rooms.length], [1, 0])
  assert.deepEqual(
    L2.routes[0].stops.map((s) => [s.map, s.name]),
    [
      ['map-b', ''],
      ['map-b', ''],
    ],
  )
  assert.equal(loadIssues(siteDir).items[0].floor, 'L1')
})

test('a floor whose visits were all moved away by hand keeps what was named on it', async () => {
  visit('one', 'L1', 'map-a', '02')
  visit('also', 'L1', 'map-a', '03')
  visit('two', 'L2', 'map-b', '04')
  build()
  const saved = read(join(siteDir, 'site.json'))
  saved.floors[0].routes[0].stops[1].name = 'Stairs'
  writeFileSync(join(siteDir, 'site.json'), JSON.stringify(saved))
  for (const id of ['one', 'also'])
    writeFileSync(file(id), JSON.stringify({ ...read(file(id)), floor: 'L2' }))
  assert.deepEqual(runsOn(build()), { one: 'L2', also: 'L2', two: 'L2' })
  assert.match((await move('one', 'L1')).out, /Site demo rebuilt: 3 run/)
  await move('also', 'L1')
  const site = build()
  assert.deepEqual(runsOn(site), { one: 'L1', also: 'L1', two: 'L2' })
  assert.deepEqual(
    site.floors.map((f) => [f.id, f.map, f.routes[0].stops.map((s) => s.name)]),
    [
      ['L1', 'map-a', ['', 'Stairs']],
      ['L2', 'map-b', ['', '']],
    ],
  )
})

test('a visit can move to another site, and both sites still refresh', async () => {
  visit('one', 'L1', 'map-a', '02')
  visit('two', 'L1', 'map-a', '03')
  build()
  const { out } = await move('two', 'L1', 'other')
  assert.doesNotMatch(out, /not rebuilt/)
  assert.deepEqual([runsOn(build()), runsOn(build('other'))], [{ one: 'L1' }, { two: 'L1' }])
})

test('two visits on the wrong floor can be corrected in either order, also with names that look alike', async () => {
  for (const order of [
    ['half', 'half_2'],
    ['half_2', 'half'],
  ]) {
    rmSync(data, { recursive: true, force: true })
    visit('one', 'L1', 'map-a', '02')
    visit('half', 'L2', 'map-b', '03')
    visit('half_2', 'L2', 'map-b', '04')
    build()
    for (const id of order)
      writeFileSync(file(id), JSON.stringify({ ...read(file(id)), floor: 'L1' }))
    assert.equal(build().runs.length, 3)
    for (const id of order) assert.match((await move(id, 'L2')).out, /^Saved: demo \/ L2/)
    assert.deepEqual(runsOn(build()), { one: 'L1', half: 'L2', half_2: 'L2' })
  }
})

test('a visit does not move to a new site whose name cannot be used', async () => {
  visit('one', 'L1', 'map-a', '02')
  build()
  const before = readFileSync(file('one'), 'utf8')
  let refusal
  await assert.rejects(move('one', 'L1', 'head office'), (e) =>
    /site name/i.test((refusal = e.message)),
  )
  assert.equal(readFileSync(file('one'), 'utf8'), before)
  // the Wizard shows the reason itself under the failed result
  const { fixHtml } = runInNewContext(
    readFileSync(new URL('../workshop/site-viewer/fixes.js', import.meta.url), 'utf8') +
      ';({ fixHtml })',
  )
  assert.match(fixHtml('Not changed\n' + refusal, 'editSite'), /Invalid site name/)
})

test('a visit already filed under a site name that cannot be used can be corrected', async () => {
  visit('one', 'L1', 'map-a', '02')
  writeFileSync(file('one'), JSON.stringify({ ...read(file('one')), site: 'head office' }))
  assert.match((await move('one', 'L1')).out, /^Saved: demo \/ L1/)
  assert.deepEqual(runsOn(build()), { one: 'L1' })
})

test('a first visit on the wrong floor can be corrected on a site that did not name its maps yet', async () => {
  visit('wrong', 'L2', 'map-a', '02')
  build()
  const saved = read(join(siteDir, 'site.json'))
  for (const q of [...saved.runs, ...saved.floors, ...saved.floors[0].routes[0].stops]) delete q.map
  delete saved.floors[0].maps
  writeFileSync(join(siteDir, 'site.json'), JSON.stringify(saved))
  visit('right', 'L2', 'map-b', '03')
  await move('wrong', 'L1')
  assert.deepEqual(runsOn(build()), { wrong: 'L1', right: 'L2' })
})
