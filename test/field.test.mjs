import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { request } from 'node:https'
import { createField, journal } from '../field/session.mjs'
import { serveField } from '../field/server.mjs'
import { inventory, proof } from '../workshop/capture/mapping.mjs'
import { parseGrid, readPlan } from '../field/plan.mjs'
import { localDriver } from '../field/driver.mjs'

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
  const server = serveField({ host, port: 0, field, tls, code, mapRoot: dir })
  t.after(() => server.close())
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'https://' + host + ':' + port
  function send(path, body, cookie = '', from = origin, version = field.state().version) {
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
  assert.equal((await send('/pair', { code: 'wrong' })).status, 401)
  const first = await send('/pair', { code })
  assert.equal((await send('/status', null, first.cookie)).status, 200)
  const second = await send('/pair', { code })
  assert.equal((await send('/status', null, first.cookie)).status, 401)
  const body = { op: 'connect', version: field.state().version, ...walk }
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
  action(field, 'new')
  assert.equal((await plan()).status, 409)
  assert.equal((await send('/unpair', {}, second.cookie)).status, 200)
  assert.equal((await send('/status', null, second.cookie)).status, 401)
})
