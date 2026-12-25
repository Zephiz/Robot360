// Collect when a path typed into session.json is missing, and which map a mapping session saves (offline, synthetic).
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'r360-collect-'))
Object.assign(process.env, {
  R360_OFFLINE: '1',
  R360_HOME: join(root, 'home'),
  R360_PROJECT: join(root, 'data'),
  R360_TEMP: join(root, 'tmp'),
})
after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
const { actions } = await import('../workshop/capture/operations.mjs')
const data = join(root, 'data')

async function session(name, files, meta) {
  const dir = join(data, 'sessions', name)
  await mkdir(dir, { recursive: true })
  for (const file of files) {
    await mkdir(join(dir, file, '..'), { recursive: true })
    await writeFile(join(dir, file), 'fixture')
  }
  await writeFile(
    join(dir, 'session.json'),
    JSON.stringify({ site: 'office', floor: 'l3', route: 'l3-route', ...meta }),
  )
  return dir
}
const wanted = (r) => r.status.rows.filter((x) => x.need && !x.ok && !x.unresolved)

test('Collect pauses on a missing typed path and can collect everything else', async () => {
  const files = ['robot/map/occ_grid.yaml', 'robot/bag/path.db3', 'x5/clip.insv', 'x5/clip.lrv']
  const inputs = { frontcam: 'elsewhere/front.mp4' }
  const dir = await session('missing-front', files, { inputs })
  const collect = (skipMissing) => actions.collect({ session: 'missing-front', skipMissing })

  const paused = await collect()
  assert.equal(paused.paused, true)
  assert.match(paused.status.issues[0], /inputs\.frontcam not found/)
  assert.ok(!paused.log.some((line) => line.includes('Searching Downloads')))

  // The missing front camera is left for the operator. Nothing else is outstanding.
  const rest = await collect(true)
  assert.equal(rest.paused, undefined)
  assert.ok(rest.log.some((line) => line.includes('Collecting everything else')))
  assert.ok(!rest.log.some((line) => line.includes('Searching Downloads')))
  assert.equal(rest.status.ok, false)
  assert.deepEqual(wanted(rest), [])

  // A file nobody typed a path for is still collected and still counts as missing.
  await rm(join(dir, 'robot', 'bag'), { recursive: true })
  const bag = await collect(true)
  assert.ok(bag.log.some((line) => line.includes('Looking for the on-board recording')))

  await mkdir(join(dir, 'robot', 'bag'))
  await writeFile(join(dir, 'robot', 'bag', 'path.db3'), 'fixture')
  await mkdir(join(dir, 'elsewhere'))
  await writeFile(join(dir, 'elsewhere', 'front.mp4'), 'fixture')
  const fixed = await collect()
  assert.equal(fixed.paused, undefined)
  assert.equal(fixed.status.ok, true)
})

test('Process says what it does without a missing typed file, and goes on when told to', async () => {
  const { findInputs, missingInputs } = await import('../workshop/lib/session-inputs.mjs')
  const { checkFiles } = await import('../workshop/capture/session-files.mjs')
  const files = ['robot/map/occ_grid.yaml', 'robot/bag/path.db3', 'x5/VID_20261224_100000_00_001.insv']
  const choice = async (name, inputs, meta) => {
    const dir = await session(name, files, { inputs, run: { cams: true }, ...meta })
    const cfg = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'))
    return { dir, cfg, without: missingInputs(dir, cfg).map((m) => [m.key, m.file, m.without]) }
  }
  const lost = {
    map: 'gone/map', insv: 'gone/VID_9.insv', lrv: 'gone/a.lrv', frontcam: 'gone/front.mp4',
    rearcam: 'gone/rear.mkv', export: 'gone/360.mp4', bag: 'gone/bag.db3',
  }
  const { dir, cfg, without } = await choice('all-gone', lost)
  assert.deepEqual(without, [
    ['map', 'map', 'uses map'],
    ['insv', 'VID_9.insv', 'uses VID_20261224_100000_00_001.insv'],
    ['lrv', 'a.lrv', 'does not check the timing with the X5 preview'],
    ['frontcam', 'front.mp4', 'makes a view with no front camera'],
    ['rearcam', 'rear.mkv', 'makes a view with no rear camera'],
    ['export', '360.mp4', 'stitches the X5 video again'],
    ['bag', 'bag.db3', 'uses the path recording bag'],
  ])
  assert.throws(() => findInputs(dir, cfg), /inputs\.map not found: .*\n.*--skip-missing/)
  const found = findInputs(dir, cfg, { skipMissing: true })
  assert.equal(found.map, join(dir, 'robot/map'))
  assert.equal(found.insv, join(dir, 'x5/VID_20261224_100000_00_001.insv'))
  assert.deepEqual([found.frontcam, found.export, found.bags.length, { ...found.typed }], [null, null, 1, {}])

  // the check before Process has the same files, and the cameras left out are no longer asked for
  const checked = await checkFiles(dir)
  const row = (name) => checked.rows.find((r) => r.name.startsWith(name))
  assert.equal(checked.ok, false)
  assert.deepEqual(checked.issues, missingInputs(dir, cfg))
  assert.match(row('X5 360 video').detail, /VID_20261224_100000_00_001/)
  assert.deepEqual([row('Front camera').need, row('Rear camera').need], [false, false])

  // the computer check counts the files Process would use, not the ones that are gone
  await mkdir(join(dir, 'export'))
  await writeFile(join(dir, 'export/route_360.mp4'), 'fixture')
  await mkdir(join(dir, 'frontcam'))
  await writeFile(join(dir, 'frontcam/front.mkv'), '')
  const pc = await actions.preflight({ session: 'all-gone' })
  assert.equal(pc.rows.find((r) => r.name === 'Stitched 360 video').ok, true)
  // a camera file that Process would use has to be whole
  assert.deepEqual((await checkFiles(dir)).rows.filter((r) => r.name === 'Front camera').map((r) => [r.ok, r.need]), [[false, true]])
  // an empty list is a choice of its own
  assert.deepEqual(findInputs(dir, { inputs: { insv: [] } }, { skipMissing: true }).insvFiles, [])

  // one of two typed files, and what nothing here can replace
  const some = await choice('some-gone', { insv: ['x5/VID_20261224_100000_00_001.insv', 'gone/VID_2.insv'], bag: 'gone/bag.db3' })
  assert.equal(some.without[0][2], 'uses VID_20261224_100000_00_001.insv')
  await rm(join(some.dir, 'robot'), { recursive: true })
  assert.equal(missingInputs(some.dir, some.cfg)[1].without, null)
  const typed = { ...findInputs(some.dir, some.cfg, { skipMissing: true }).typed }
  assert.deepEqual(typed, { insv: [join(some.dir, 'x5/VID_20261224_100000_00_001.insv')] })

  // a typed folder that holds no map
  const noGrid = await choice('no-grid', { map: 'x5' })
  assert.deepEqual(noGrid.without, [['map', 'x5', 'uses map']])

  // stitching needs the X5 video and nothing else
  assert.equal(findInputs(noGrid.dir, noGrid.cfg, { only: 'stitch' }).insv, join(noGrid.dir, 'x5/VID_20261224_100000_00_001.insv'))
  assert.throws(() => findInputs(dir, cfg, { only: 'stitch' }), /inputs\.insv not found/)

  // the site dates the visit by the file that was used
  const { runStart } = await import('../workshop/lib/site.mjs')
  const used = { insv: join(dir, 'x5/VID_20261224_100000_00_001.insv') }
  assert.equal(runStart({ inputs: { insv: 'gone/VID_20261224_084000_00_009.insv' }, processed: { inputs: used } }, dir), '2026-12-24T10:00:00')

  // the correction itself has a typing mistake
  await writeFile(join(dir, 'session.json'), '{ "inputs": { "insv": "D:\\X5\\VID_1.insv" } }')
  const broken = await checkFiles(dir)
  assert.equal(broken.ok, false)
  assert.match(broken.rows[0].detail, /^can't be read: /)
})

test('correcting a site name keeps an unconfirmed map and waits for another computer', async () => {
  const run = { mapping: { before: [] } }
  const dir = await session('accent', [], { site: 'Zürich', route: 'l3-mapping', run })
  const lock = join(dir, 'processing.json')
  await writeFile(lock, JSON.stringify({ host: 'other-pc', started: new Date().toISOString() }))
  const rename = () => actions.renameSite({ from: 'Zürich', to: 'Zurich' })
  await assert.rejects(rename, /being processed on other-pc/)
  await rm(lock)
  assert.equal((await rename()).ok, true)
  const saved = JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'))
  assert.equal(saved.site, 'Zurich')
  assert.equal(saved.run.mapping.prefix, 'z-rich-l3', 'the name its map has on the robot')
})

test('a missing X5 path does not start an X5 search', async () => {
  const files = ['robot/map/occ_grid.yaml', 'robot/bag/path.db3', 'frontcam/front.mp4']
  await session('missing-x5', files, { inputs: { insv: 'elsewhere/VID.insv' } })
  const rest = await actions.collect({ session: 'missing-x5', skipMissing: true })
  assert.ok(!rest.log.some((line) => line.includes('Searching the X5 card')))
  assert.deepEqual(wanted(rest), [])
})

test('a mapping session saves its own map, whatever the folder times say', async () => {
  const names = ['office-l3-20261214-100000', 'office-l3-20261215-100000']
  const files = names.flatMap((n) =>
    ['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd'].map((f) => `robot/${n}/${f}`),
  )
  const saved = async (name, run) => {
    const dir = await session(name, files, { route: 'l3-mapping', run })
    await utimes(join(dir, 'robot', names[0]), new Date('2026-12-20'), new Date('2026-12-20'))
    await utimes(join(dir, 'robot', names[1]), new Date('2026-12-16'), new Date('2026-12-16'))
    return (await actions.collect({ session: name, robot: false })).log.find((l) =>
      l.includes('map library'),
    )
  }
  // No recorded name: the newest date in the name.
  assert.match(await saved('two-maps', {}), new RegExp(names[1]))
  assert.match(await saved('recorded-map', { mapping: { name: names[0] } }), new RegExp(names[0]))
})
