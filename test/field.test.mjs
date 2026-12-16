import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { request } from 'node:https'
import { createField, journal } from '../field/session.mjs'
import { serveField } from '../field/server.mjs'
import { inventory, proof } from '../workshop/capture/mapping.mjs'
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
  const field = fixture(t).open()
  const code = 'test-only'
  const server = serveField({ host, port: 0, field, tls, code })
  t.after(() => server.close())
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'https://' + host + ':' + port
  function send(path, body, cookie = '', from = origin) {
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
          },
        },
        (res) => {
          res.resume()
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              cookie: res.headers['set-cookie']?.[0].split(';')[0],
            }),
          )
        },
      )
      r.on('error', reject)
      r.end(JSON.stringify(body))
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
  assert.equal((await send('/unpair', {}, second.cookie)).status, 200)
  assert.equal((await send('/status', null, second.cookie)).status, 401)
})
