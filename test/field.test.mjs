import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  symlinkSync,
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  existsSync,
} from 'node:fs'
import { request } from 'node:https'
import { createField, journal } from '../field/session.mjs'
import { mappingSessions } from '../field/sessions.mjs'
import { liveViews } from '../field/live.mjs'
import { serveField } from '../field/server.mjs'
import { inventory, proof } from '../workshop/capture/mapping.mjs'
import { parseGrid, readPlan } from '../field/plan.mjs'
import { catalog, location, mapTrace } from '../field/storage.mjs'
import { library } from '../field/api.mjs'
import { localDriver, practiceDriver } from '../field/driver.mjs'

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-field-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
function fixture(t) {
  const store = journal(join(scratch(t), 'walk.json'))
  const calls = []
  let name = 'office-l3-old'
  const fn = async (script, options) => {
    calls.push(script)
    if (script === inventory) return { code: 0, out: 'office-l3-old\n' }
    if (script === proof) return { code: 0, out: 'ACTIVE=' + name + '\n1 1\n2 2\n3 3' }
    if (script === 'SU drmap stop_mapping') return { code: 1, out: '' }
    if (script !== 'SU drmap mapping -n office-l3') throw new Error('Invalid command')
    options.onOutput('Building map\n')
    return new Promise(() => {})
  }
  const open = () =>
    createField({ store, connect: () => fn, timing: { delay: async () => {}, attempts: 2 } })
  return {
    open,
    calls,
    finish: () => {
      name = 'office-l3-new'
    },
  }
}
const action = (service, op, extra = {}) =>
  service.act({ op, version: service.state().version, ...extra })
const walk = { site: 'Office', floor: 'L3' }
test('a verified walk links to a persistent session, with stale edits and deletion guarded', async (t) => {
  const dir = scratch(t)
  const sessions = mappingSessions(dir)
  const group = sessions.create({ site: 'Yard' })
  const field = createField({
    store: journal(join(dir, 'walk')),
    connect: practiceDriver,
    sessions,
    timing: { delay: async () => {} },
  })
  const details = { site: 'Yard', groupId: group.id }
  assert.throws(() => action(field, 'connect', details), /Section/)
  assert.throws(
    () => action(field, 'connect', { ...details, site: 'Wrong', section: 'East' }),
    /Reopen/,
  )
  assert.throws(() => sessions.read('../'), /Choose/)
  action(field, 'connect', { ...details, section: 'East' })
  await field.settled()
  action(field, 'start', { confirmed: true })
  await field.settled()
  assert.equal(sessions.read(group.id).sections.length, 0)
  action(field, 'stop', { confirmed: true })
  await field.settled()
  const map = field.state().result
  assert.ok(map)
  const saved = mappingSessions(dir).read(group.id)
  assert.deepEqual(saved.sections, [{ map, label: 'East' }])
  const unlink = { op: 'unlinkSection', id: group.id, map, label: '' }
  assert.throws(() => sessions.edit({ ...unlink, revision: group.revision }), /changed/)
  const dirs = { maps: join(dir, 'maps') }
  for (const name of [map, 'other']) {
    mkdirSync(join(dirs.maps, name), { recursive: true })
    for (const file of ['full_cloud.pcd', 'occ_grid.yaml', 'occ_grid.pgm'])
      writeFileSync(join(dirs.maps, name, file), 'x')
  }
  symlinkSync(join(dirs.maps, 'other'), join(dirs.maps, 'active'), 'junction')
  const api = library({
    dirs,
    field,
    sessions,
    recording: { status: async () => ({ cameras: [] }) },
    command: () => assert.fail('No robot commands'),
  })
  const file = (await catalog('maps', dirs)).files.find((f) => f.name === map)
  assert.ok(file.mutable)
  await assert.rejects(
    api.mutate(
      { ...file, op: 'trash', confirmed: true, version: field.state().version },
      () => true,
    ),
    /Unlink/,
  )
  sessions.edit({ ...unlink, revision: saved.revision })
  assert.equal(sessions.protectedMaps().size, 0)
  assert.ok(existsSync(join(dirs.maps, map)))
})
test('one confirmed start survives stale tabs, failed stop and service restart without command replay', async (t) => {
  const f = fixture(t)
  const a = f.open()
  assert.throws(() => action(a, 'connect', { ...walk, floor: 'L3!' }))
  action(a, 'connect', walk)
  await a.settled()
  assert.throws(() => action(a, 'start'), /Confirm/)
  const original = { op: 'start', version: a.state().version, confirmed: true }
  a.act(original)
  assert.throws(() => a.act(original), /Status changed/)
  await a.settled()
  assert.equal(a.state().phase, 'building')
  assert.throws(() => a.act(original), /Status changed/)
  assert.throws(() => action(a, 'stop'), /Confirm/)
  action(a, 'stop', { confirmed: true })
  await a.settled()
  assert.equal(a.state().phase, 'uncertain')
  const b = f.open()
  assert.equal(b.state().phase, 'restore')
  assert.throws(() => action(b, 'start', { confirmed: true }))
  action(b, 'resume')
  await b.settled()
  action(b, 'check')
  await b.settled()
  assert.equal(b.state().phase, 'uncertain')
  f.finish()
  action(b, 'check')
  await b.settled()
  assert.equal(f.open().state().result, 'office-l3-new')
  assert.deepEqual(
    f.calls.filter((c) => c.startsWith('SU ')),
    ['SU drmap mapping -n office-l3', 'SU drmap stop_mapping'],
  )
})

test('unknown operations cannot reach a process and practice cannot bind to a network', async (t) => {
  await assert.rejects(localDriver('unused')('SU drmap mapping -n invalid name'), /Unknown/)
  const field = fixture(t).open()
  assert.throws(() => serveField({ field, host: '127.0.0.1', port: 0 }), /TLS/)
  assert.throws(
    () => serveField({ field: { state: () => ({ practice: true }) }, host: '0.0.0.0', port: 0 }),
    /local only/,
  )
})
const raster = Buffer.from([10, 35, 0, 128, 255, 13])
const file = Buffer.concat([Buffer.from('P5\n# test map\n3 2\n255\n'), raster])
test('binary grid keeps all pixels, bounds dimensions and rejects malformed maps', async (t) => {
  assert.deepEqual(parseGrid(file), { width: 3, height: 2, pixels: raster })
  for (const bad of [
    file.subarray(0, -1),
    Buffer.concat([file, raster]),
    Buffer.alloc(4096, 32),
    Buffer.from('P5\n9000 3\n255\n'),
    Buffer.from('P2\n1 1\n255\n0'),
  ])
    assert.throws(() => parseGrid(bad))
  await assert.rejects(readPlan('../other', scratch(t)))
})
test('site-only walks use no dummy floor and still validate site names', async (t) => {
  const service = createField({
    store: journal(join(scratch(t), 'walk')),
    connect: practiceDriver,
    practice: true,
    timing: { delay: async () => {} },
  })
  assert.throws(() => action(service, 'connect', { site: 'a/b' }))
  action(service, 'connect', { site: 'Test Yard', floor: '  ', section: '  ' })
  await service.settled()
  assert.equal(service.state().prefix, 'test-yard')
  assert.equal(service.state().floor, '')
  action(service, 'edit')
  action(service, 'connect', { site: 'Yard' })
  await service.settled()
  action(service, 'start', { confirmed: true })
  await service.settled()
  assert.equal(service.state().phase, 'building')
  action(service, 'stop', { confirmed: true })
  await service.settled()
  assert.equal(service.state().result, 'yard-practice')
})
test('optional section survives restart and respects the M20 map prefix limit', async (t) => {
  const store = journal(join(scratch(t), 'walk'))
  const open = () => createField({ store, connect: practiceDriver, practice: true })
  const service = open()
  for (const section of ['../west', 'x'.repeat(25), 42, ['north']])
    assert.throws(() => action(service, 'connect', { ...walk, section }), /Section/)
  const long = { site: 'a'.repeat(24), floor: 'L3' }
  assert.throws(() => action(service, 'connect', { ...long, section: 'b'.repeat(14) }), /49/)
  action(service, 'connect', { ...long, section: 'b'.repeat(13) })
  await service.settled()
  assert.equal(service.state().prefix.length, 49)
  action(service, 'edit')
  action(service, 'connect', { site: 'Yard', section: ' East   Wing ' })
  await service.settled()
  assert.equal(service.state().prefix, 'yard-section-east-wing')
  action(service, 'start', { confirmed: true })
  await service.settled()
  const restored = open().state()
  assert.equal(restored.section, 'East   Wing')
  assert.equal(restored.prefix, 'yard-section-east-wing')
  const legacy = store.read()
  delete legacy.section
  store.write(legacy)
  assert.equal(open().state().section, '')
})
test('large grids keep both edges and reject a short raster without modifying it', async (t) => {
  const root = scratch(t)
  const path = join(root, 'large')
  mkdirSync(path)
  const raster = Buffer.alloc(9001 * 511, 255)
  raster[0] = raster[raster.length - 1] = 0
  const data = Buffer.concat([Buffer.from('P5\n9001 511\n255\n'), raster])
  const file = join(path, 'occ_grid.pgm')
  writeFileSync(file, data)
  const grid = await readPlan('large', root)
  assert.equal(grid.originalWidth, 9001)
  assert.equal(grid.width, 1801)
  assert.equal(grid.height, 103)
  assert.equal(grid.pixels.at(-1), 0)
  assert.equal(grid.pixels[0], 0)
  assert.equal(grid.pixels[1], 255)
  assert.ok(data.equals(readFileSync(file)))
  writeFileSync(file, data.subarray(0, -1))
  await assert.rejects(readPlan('large', root))
})
test('file actions protect active, stale, unconfirmed and unreliable map selections', async (t) => {
  const root = scratch(t),
    dirs = { maps: join(root, 'maps') }
  const name = 'yard-20260101-111111'
  const m = join(dirs.maps, name)
  const session = join(m, '.sessions', 'session_0')
  mkdirSync(session, { recursive: true })
  writeFileSync(join(m, 'full_cloud.pcd'), 'cloud')
  writeFileSync(join(m, 'occ_grid.pgm'), file)
  writeFileSync(join(m, 'occ_grid.yaml'), 'resolution: 0.1\norigin: [0,0,0]')
  writeFileSync(join(session, 'poses.txt'), '0 0 0 0\n1 34 0 0')
  const active = join(dirs.maps, 'other')
  mkdirSync(active)
  symlinkSync(active, join(dirs.maps, 'active'), 'junction')
  const { files } = await catalog('maps', dirs)
  assert.equal(files.length, 2)
  const linked = files.find((f) => f.active)
  assert.equal(linked.mutable, false)
  const selected = files.find((f) => f.mutable)
  await assert.rejects(location('maps/active', dirs))
  await assert.rejects(location('maps/../other', dirs))
  assert.match((await mapTrace(selected.id, dirs)).warning, /34.0/)
  const commands = []
  const api = library({
    field: { state: () => ({ phase: 'idle', version: '1' }) },
    dirs,
    command: async (...a) => commands.push(a),
    recording: { status: async () => ({ cameras: [] }) },
  })
  const send = (opts) =>
    api.mutate({ op: 'trash', version: '1', confirmed: true, ...opts }, () => true)
  await assert.rejects(send(linked), /protected/)
  await assert.rejects(send({ ...selected, key: 'stale' }))
  await assert.rejects(send({ ...selected, confirmed: false }))
  // A tracking jump is shown to the operator but does not block loading.
  await send({ ...selected, op: 'apply' })
  assert.equal(commands.shift()[0], 'apply')
  await send(selected)
  assert.deepEqual(commands[0].slice(0, 3), ['trash', 'maps', name])
  writeFileSync(join(session, 'poses.txt'), '0 0 0 0\n1 0 1 0')
  await send({ ...selected, op: 'apply' })
  assert.equal(commands[1][0], 'apply')
  const fresh = async () => (await catalog('maps', dirs)).files.find((f) => f.name === name)
  writeFileSync(join(m, 'full_cloud.pcd'), '')
  await assert.rejects(send({ ...(await fresh()), op: 'apply' }), /full_cloud\.pcd/)
  writeFileSync(join(m, 'stitched.pcd'), 'review')
  const review = await fresh()
  assert.equal(review.mutable, false)
  assert.match(review.restriction, /Preview only/)
  assert.equal((await mapTrace(review.id, dirs)).paths.length, 1)
  await assert.rejects(send({ ...review, restriction: '', op: 'apply' }), /Preview only/)
  rmSync(join(m, 'stitched.pcd'))
  writeFileSync(join(m, 'full_cloud.pcd'), 'renamed')
  writeFileSync(
    join(m, 'alignment.json'),
    JSON.stringify({ transforms: 'x'.repeat(65517), usage: 'Review only. Not a navigation map.' }),
  )
  await assert.rejects(send({ ...(await fresh()), op: 'apply' }), /Preview only/)
  assert.equal(commands.length, 2)
})
test('HTTPS requires pairing, one current operator and same-origin actions', async (t) => {
  const dir = scratch(t)
  const openssl =
    process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
      ? 'C:/Program Files/Git/usr/bin/openssl.exe'
      : 'openssl'
  execFileSync(
    openssl,
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { cwd: dir, windowsHide: true, stdio: 'pipe' },
  )
  const tls = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }
  const host = '127.0.0.1'
  const fixtureState = fixture(t)
  const field = fixtureState.open()
  const code = 'test-only'
  const live = liveViews({ sources: {} })
  const server = serveField({ host, port: 0, field, tls, code, mapRoot: dir, live })
  t.after(() => server.close())
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'https://' + host + ':' + port
  function send(path, body, cookie = '', from = origin, version = field.state().version, map) {
    return new Promise((resolve, reject) => {
      const r = request(
        {
          host,
          port,
          path,
          ca: tls.cert,
          method: body ? 'POST' : 'GET',
          headers: {
            origin: from,
            cookie,
            'content-type': 'application/json',
            'x-field': 'mapping',
            'x-field-version': version,
            ...(map && { 'x-field-map': map }),
          },
        },
        (res) => {
          const chunks = []
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              content: Buffer.concat(chunks),
              headers: res.headers,
              cookie: res.headers['set-cookie']?.[0].split(';')[0],
            }),
          )
        },
      )
      r.on('error', reject)
      r.end(body ? JSON.stringify(body) : undefined)
    })
  }
  assert.equal((await send('/status')).status, 401)
  assert.equal((await send('/action', { op: 'start' })).status, 401)
  assert.equal((await send('/live?view=lidar')).status, 401)
  assert.equal((await send('/pair', { code: 'wrong' })).status, 401)
  const first = await send('/pair', { code })
  assert.equal((await send('/status', null, first.cookie)).status, 200)
  const body = { op: 'connect', version: field.state().version, ...walk }
  assert.equal((await send('/unpair', {}, first.cookie)).status, 200)
  const second = await send('/pair', { code })
  assert.equal((await send('/status', null, first.cookie)).status, 401)
  assert.equal((await send('/live?view=lidar', null, first.cookie)).status, 401)
  assert.equal((await send('/live?view=lidar', null, second.cookie)).status, 422)
  assert.equal((await send('/action', body, second.cookie, 'https://other.invalid')).status, 403)
  assert.equal((await send('/action', body, second.cookie)).status, 200)
  await field.settled()
  const plan = () => send('/plan', null, second.cookie)
  assert.equal((await plan()).status, 409)
  action(field, 'start', { confirmed: true })
  await field.settled()
  assert.equal((await plan()).status, 409)
  action(field, 'stop', { confirmed: true })
  await field.settled()
  fixtureState.finish()
  action(field, 'check')
  await field.settled()
  assert.equal((await plan()).status, 422)
  mkdirSync(join(dir, 'office-l3-new'))
  writeFileSync(join(dir, 'office-l3-new', 'occ_grid.pgm'), file)
  assert.equal((await send('/plan')).status, 401)
  assert.equal((await send('/plan', null, first.cookie)).status, 401)
  assert.equal((await send('/plan', null, second.cookie, origin, 'old')).status, 409)
  const grid = await plan()
  assert.equal(grid.status, 200)
  assert.deepEqual(grid.content, raster)
  assert.equal(grid.headers['x-grid-width'], '3')
  assert.equal(grid.headers['x-grid-height'], '2')
  assert.equal(grid.headers['cache-control'], 'no-store')
  // Loading a different map does not change the last walk or its session version.
  const version = field.state().version
  const active = join(dir, 'active')
  const other = 'other-section'
  mkdirSync(join(dir, other))
  writeFileSync(join(dir, other, 'occ_grid.pgm'), Buffer.from('P5\n1 1\n255\nX'))
  symlinkSync(join(dir, other), active, 'junction')
  const info = JSON.parse((await send('/status', null, second.cookie)).content)
  assert.equal(info.activeMap, other)
  assert.equal(info.result, 'office-l3-new')
  assert.equal(info.version, version)
  const preview = () => send('/plan', null, second.cookie, origin, version, other)
  assert.equal((await preview()).content.toString(), 'X')
  rmSync(active)
  assert.equal((await preview()).status, 409)
  assert.deepEqual((await plan()).content, raster)
  action(field, 'new')
  assert.equal((await plan()).status, 409)
  assert.equal((await send('/unpair', {}, second.cookie)).status, 200)
  assert.equal((await send('/status', null, second.cookie)).status, 401)
})
