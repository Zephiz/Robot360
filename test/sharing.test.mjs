// Sharing and offline reports, with made-up visits and a stand-in for the outside tunnel. Nothing leaves this computer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import http, { createServer as createHttp } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { sharing, viewerRoute } from '../workshop/site-viewer/sharing.mjs'
import { feedbackApi, GUEST_LIMITS } from '../workshop/viewer-template/feedback-store.mjs'
import { makeGate, network } from '../workshop/viewer-template/outside.mjs'
import { fixture } from './fixtures.mjs'

const app = join(import.meta.dirname, '..', 'app.mjs')

function ask(base, path, { method = 'GET', headers = {}, body } = {}) {
  const { hostname, port } = new URL(base)
  // Node sends a DELETE body without its length, and the server then drops the connection the next request uses.
  if (body) headers = { ...headers, 'Content-Length': Buffer.byteLength(body) }
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path, method, headers }, (res) => {
      const parts = []
      res.on('data', (part) => parts.push(part))
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString() }),
      )
    })
    req.on('error', reject)
    req.end(body)
  })
}
async function until(check) {
  for (let i = 0; i < 200; i++) {
    const value = await check()
    if (value) return value
    await wait(50)
  }
  throw new Error('Timed out')
}

// Two visits to one floor and one visit upstairs, served by the real app.
async function site(t) {
  const root = await mkdtemp(join(tmpdir(), 'robot360-sharing-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  for (const [name, start, floor] of [
    ['First', '2026-01-01T12:00', 'L1'],
    ['Second', '2026-01-05T12:00', 'L1'],
    ['Upstairs', '2026-01-06T12:00', 'L9'],
  ]) {
    const { dir } = await fixture(join(root, 'sessions'), name)
    const file = join(dir, 'session.json')
    const session = JSON.parse(await readFile(file, 'utf8'))
    await writeFile(file, JSON.stringify({ ...session, start, floor }))
  }
  const tunnel = join(root, 'tunnel.mjs')
  await writeFile(
    tunnel,
    "console.log('https://made-up.trycloudflare.com\\nRegistered tunnel connection')\nsetInterval(() => {}, 1000)\n",
  )
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  const child = spawn(process.execPath, [app, 'serve', '--site', 'training', '--port', String(port)], {
    env: {
      ...process.env,
      R360_PROJECT: root,
      R360_HOME: join(root, 'home'),
      R360_FEEDBACK: join(root, 'feedback'),
      R360_OFFLINE: '1',
      R360_SHARE_TEST: '1',
      R360_OUTSIDE_TEST: '1',
      R360_CLOUDFLARED: tunnel,
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const exited = once(child, 'exit')
  t.after(async () => {
    child.kill()
    await exited
  })
  let log = ''
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    log += chunk
    if (log.includes('Close this window')) break
  }
  child.stdout.resume()
  const url = /http:\/\/127\.0\.0\.1:\d+/.exec(log)[0]
  const send = async (path, body, method = 'POST') => {
    const res = await fetch(url + path, {
      method,
      headers: { Origin: url, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.ok(res.ok, path + ' ' + res.status)
    return res.json()
  }
  const joinPhone = async (edit) => {
    const link = new URL((await send('/api/share', { action: 'start', edit })).urls[0])
    const res = await ask(link.origin, '/run/First/' + link.search)
    assert.equal(res.status, 303)
    return { link, cookie: res.headers['set-cookie'][0].split(';')[0] }
  }
  return { root, url, send, joinPhone }
}
const picture = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2Q==', 'base64')
const note = (fields) => ({
  category: 'Crack',
  severity: 4,
  anchor: 'world',
  dirs: [[0, 0]],
  world: { c: [2, 0.5, 1], cam: [1.5, 0.5] },
  frame: 20,
  t: 2,
  status: 'Open',
  author: 'Ann',
  updated: '2026-01-01',
  ...fields,
})

test('stopping a share ends that link, and a new one does not revive it', async (t) => {
  const { url, send, joinPhone } = await site(t)
  const { link, cookie } = await joinPhone()
  assert.equal((await ask(link.origin, '/report/First', { headers: { cookie } })).status, 200)
  assert.equal((await ask(link.origin, '/report/First')).status, 401)

  await send('/api/outside', { action: 'start', edit: false })
  const outside = await until(async () => {
    const state = await (await fetch(url + '/api/outside')).json()
    return state.phase === 'on' && state
  })
  const gate = 'http://127.0.0.1:' + outside.gatePort
  const headers = { host: 'made-up.trycloudflare.com', origin: 'https://made-up.trycloudflare.com' }
  assert.equal((await ask(gate, '/report/First', { headers })).status, 200)
  const change = { method: 'PUT', headers, body: '{"items":[]}' }
  assert.equal((await ask(gate, '/run/First/api/notes', change)).status, 403)

  await send('/api/share', { action: 'stop' })
  await assert.rejects(ask(link.origin, '/', { headers: { cookie } }))
  assert.equal((await ask(gate, '/', { headers })).status, 200, 'each link has its own Stop')
  await send('/api/outside', { action: 'stop' })
  await assert.rejects(ask(gate, '/', { headers }))

  const again = await joinPhone()
  assert.equal((await ask(again.link.origin, '/', { headers: { cookie } })).status, 401)
  assert.equal((await ask(again.link.origin, '/' + link.search)).status, 401)
})

test('a phone link is view only until editing is allowed, and changing that ends the old link', async (t) => {
  const { url, send, joinPhone } = await site(t)
  await send('/run/First/api/notes', { items: [note({ id: 'n1', num: 1, notes: 'Kept' })] }, 'PUT')
  const save = ({ link, cookie }) =>
    ask(link.origin, '/run/First/api/notes', {
      method: 'PUT',
      headers: { cookie, origin: link.origin },
      body: '{"items":[]}',
    })
  const viewer = await joinPhone()
  const refused = await save(viewer)
  assert.equal(refused.status, 403)
  assert.match(JSON.parse(refused.text).error, /view only/)
  assert.equal((await (await fetch(url + '/run/First/api/notes')).json()).items.length, 1)

  const editor = await joinPhone(true)
  assert.equal((await save(editor)).status, 200)
  await assert.rejects(save(viewer))
  // Reopening Share keeps the link that is running.
  assert.equal((await joinPhone()).link.href, editor.link.href)
  await joinPhone(false)
  await assert.rejects(save(editor))
  await send('/api/share', { action: 'stop' })
  assert.equal((await save(await joinPhone())).status, 403)

  const outside = await send('/api/outside', { action: 'start', edit: true, password: '1234567' })
  assert.equal(outside.phase, 'error')
  assert.match(outside.error, /8 characters/)
})

test('a guest can send feedback but not read, change or delete what the team sent', async (t) => {
  const { url, root, send, joinPhone } = await site(t)
  const team = await send('/api/feedback', { note: 'Team only', kind: 'idea' })
  const image = 'data:image/jpeg;base64,' + picture.toString('base64')
  await send('/api/feedback/kept', { image, info: { caption: 'Unsent on the PC' } })
  for (const edit of [false, true]) {
    const { link, cookie } = await joinPhone(edit)
    const as = (method, path, body) =>
      ask(link.origin, path, {
        method,
        headers: { cookie, origin: link.origin, 'cf-connecting-ip': '127.0.0.1' },
        body: body && JSON.stringify(body),
      })
    for (const [method, path] of [
      ['GET', '/api/feedback'],
      ['GET', '/api/feedback/' + team.id + '.jpg'],
      ['PUT', '/api/feedback/' + team.id],
      ['DELETE', '/api/feedback/' + team.id],
    ])
      assert.equal((await as(method, path, method === 'PUT' && { note: 'x' })).status, 403, path)
    const sent = await as('POST', '/api/feedback', { note: 'From a guest', kind: 'idea' })
    assert.equal(sent.status, 200)
    assert.ok(!sent.text.includes(JSON.stringify(root).slice(1, -1)), 'no folder on this computer')
    assert.deepEqual(JSON.parse((await as('GET', '/api/feedback/kept')).text).kept, [])
  }
  const { items } = await (await fetch(url + '/api/feedback')).json()
  assert.deepEqual(items.map((i) => i.note).sort(), ['From a guest', 'From a guest', 'Team only'])
})

test('a guest sees the saved BIM position and measurements but cannot change them', async (t) => {
  const { root, url, joinPhone } = await site(t)
  const dir = join(root, 'sites/training/bim/L1')
  const align = { version: 1, theta: 12, tx: 3, ty: 4, tz: 0.5, storey: 'Ground', pairs: [] }
  const lengths = { version: 1, items: [{ id: 'm1', num: 1, a: [0, 0, 0], b: [2, 0, 0], frame: 5 }] }
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'model.json'), '{"kind":"robot360-bim"}')
  await writeFile(join(dir, 'align.json'), JSON.stringify(align))
  await writeFile(join(dir, 'measurements.json'), JSON.stringify(lengths))
  for (const edit of [false, true]) {
    const { link, cookie } = await joinPhone(edit)
    for (const [name, saved] of [
      ['align', align],
      ['measurements', lengths],
    ]) {
      const path = '/run/First/api/bim/' + name
      const seen = await ask(link.origin, path, { headers: { cookie } })
      assert.equal(seen.status, 200, path)
      assert.deepEqual(JSON.parse(seen.text), await (await fetch(url + path)).json())
      for (const method of ['PUT', 'POST', 'DELETE']) {
        const res = await ask(link.origin, path, {
          method,
          headers: { cookie, origin: link.origin },
          body: JSON.stringify({ ...saved, theta: 90, items: [] }),
        })
        assert.equal(res.status, 403, method + ' ' + path)
      }
      assert.deepEqual(JSON.parse(await readFile(join(dir, name + '.json'), 'utf8')), saved)
    }
  }
})

test('a guest gets no link to the QA report, on Site or in Report', async (t) => {
  const { url, root, joinPhone } = await site(t)
  const file = join(root, 'sessions/First/session.json')
  const session = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...session, processed: { ...session.processed, verdict: 'warn', report: 'qa/report.html' } }))
  await fetch(url + '/api/build', { method: 'POST', headers: { Origin: url } })
  const first = (text) => JSON.parse(text).runs.find((r) => r.id === 'First')
  assert.equal(first(await (await fetch(url + '/api/site')).text()).report, 'qa/report.html')
  assert.match(await (await fetch(url + '/report/First')).text(), /session\/qa\/report\.html/)
  for (const edit of [false, true]) {
    const { link, cookie } = await joinPhone(edit)
    const as = (path) => ask(link.origin, path, { headers: { cookie } })
    assert.equal(first((await as('/api/site')).text).report, null)
    const report = await as('/report/First')
    assert.equal(report.status, 200)
    assert.match(report.text, /Processing check/)
    assert.doesNotMatch(report.text, /QA report|session\/qa/)
    assert.equal((await as('/run/First/session/qa/report.html')).status, 403)
  }
})

test('a guest opens the files the viewer loads, and errors keep to plain words', async (t) => {
  const { url, root, joinPhone } = await site(t)
  const viewer = join(root, 'sessions/First/viewer')
  await mkdir(join(viewer, 'data/bim'), { recursive: true })
  const own = ['viewer', 'annotations', 'measurements', 'camera']
  for (const name of [...own, 'edges', 'bim/model'])
    await writeFile(join(viewer, 'data', name + '.json'), JSON.stringify({ items: [], source: { file: 'a.ifc', path: root } }))
  const { link, cookie } = await joinPhone(true)
  const as = (path) => ask(link.origin, path, { headers: { cookie } })
  for (const name of own) assert.equal((await as(`/run/First/data/${name}.json`)).status, 403, name)
  for (const file of ['edges.json', 'bim/model.json', 'track.js', 'occ_grid.png'])
    assert.notEqual((await as('/run/First/data/' + file)).status, 403, file)
  // Models imported earlier name the folder they came from.
  assert.deepEqual(JSON.parse((await as('/run/First/data/bim/model.json')).text).source, { file: 'a.ifc' })

  await rename(join(viewer, 'media/pano_4k.mp4'), join(viewer, 'media/gone.mp4'))
  const failing = ['/run/First/still?f=33', '/run/First/thumb?s=3', '/thumb/First/42.jpg', '/report/First?offline=1']
  await writeFile(join(root, 'sites/training/issues.json'), '{broken ' + root)
  failing.push('/run/First/api/notes', '/api/issues', '/report/First')
  for (const path of failing) {
    const { status, text } = await as(path)
    assert.ok(status >= 400, path)
    assert.match(text, /Ask the person who shared the link/, path)
    assert.ok(!text.includes(root) && !text.includes(JSON.stringify(root).slice(1, -1)), path)
  }
  assert.match(await (await fetch(url + '/run/First/still?f=33')).text(), /ENOENT/, 'this computer shows the cause')
})

test('feedback from shared links has a limit for each network and one for all', async (t) => {
  const { url, send, joinPhone } = await site(t)
  const { link, cookie } = await joinPhone(false)
  const post = (path, body) =>
    ask(link.origin, path, { method: 'POST', headers: { cookie, origin: link.origin }, body: JSON.stringify(body) })
  const answers = await Promise.all(Array.from({ length: 25 }, (_, i) => post('/api/feedback', { note: 'n' + i })))
  assert.equal(answers.filter((a) => a.status === 200).length, 20)
  assert.match(answers.find((a) => a.status === 429).text, /Try again later/)
  await send('/api/feedback', { note: 'From this computer' })
  assert.equal((await (await fetch(url + '/api/feedback')).json()).items.length, 21)

  const dir = await mkdtemp(join(tmpdir(), 'robot360-feedback-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  const server = createHttp((req, res) =>
    feedbackApi(req, res, new URL(req.url, 'http://local'), { dir, guest: 'made-up-' + req.headers['x-from'], network: req.headers['x-from'] }),
  ).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  process.env.R360_FEEDBACK_KEPT = join(dir, 'kept')
  t.after(() => delete process.env.R360_FEEDBACK_KEPT)
  const usual = { ...GUEST_LIMITS }
  assert.deepEqual(usual, { items: 20, each: 40e6, bytes: 200e6 })
  t.after(() => Object.assign(GUEST_LIMITS, usual))
  const limited = (who, path, body, method = 'POST') =>
    ask('http://127.0.0.1:' + server.address().port, '/api/feedback' + path, {
      method,
      headers: { 'x-from': who },
      body: JSON.stringify(body),
    })
  // Every note counts as at least 10 kB. One network cannot use up what all guests share.
  Object.assign(GUEST_LIMITS, { each: 25e3, bytes: 45e3 })
  const from = async (who, size) => (await limited(who, '', { note: 'made up', pad: 'x'.repeat(size) })).status
  assert.deepEqual([await from('one', 1), await from('one', 1), await from('one', 1)], [200, 200, 429])
  assert.deepEqual([await from('two', 20e3), await from('three', 1)], [200, 429])
  // Pictures that wait count only while they wait.
  Object.assign(GUEST_LIMITS, { each: 25e3, bytes: 35e3 })
  const image = 'data:image/jpeg;base64,' + Buffer.concat([picture, Buffer.alloc(200)]).toString('base64')
  for (let i = 0; i < 5; i++) {
    assert.equal((await limited('four', '/kept', { image })).status, 200)
    assert.equal((await limited('four', '/kept', {}, 'DELETE')).status, 200)
  }
  const keep = async (who) => (await limited(who, '/kept', { image })).status
  assert.deepEqual([await keep('four'), await keep('four'), await keep('four')], [200, 200, 429])
  assert.deepEqual([await keep('five'), await keep('six')], [200, 429], 'all guests together have a limit too')
})

test('a guest on a view-only outside link sends feedback, and unsent pictures stay with that browser', async (t) => {
  const { url, root, send } = await site(t)
  const start = async () => {
    await send('/api/outside', { action: 'start', edit: false })
    const on = await until(async () => {
      const state = await (await fetch(url + '/api/outside')).json()
      return state.phase === 'on' && state
    })
    return 'http://127.0.0.1:' + on.gatePort
  }
  const gate = await start()
  const origin = gate.replace('http:', 'https:')
  // Two people in one office: the same address, two browsers.
  const person = async () => {
    const page = await ask(gate, '/run/First/', { headers: { 'cf-connecting-ip': '203.0.113.9' } })
    assert.equal(page.status, 200)
    const cookie = page.headers['set-cookie'][0]
    assert.match(cookie, /^r360me=[0-9a-f]{32}; Path=\/; HttpOnly; SameSite=Lax; Secure$/)
    return (method, path, body, headers = {}) =>
      ask(gate, path, {
        method,
        headers: { cookie: cookie.split(';')[0], origin, 'cf-connecting-ip': '203.0.113.9', ...headers },
        body: body && JSON.stringify(body),
      })
  }
  const [one, two] = [await person(), await person()]
  const image = 'data:image/jpeg;base64,' + picture.toString('base64')
  assert.equal((await one('POST', '/api/feedback/kept', { image, info: { caption: 'Mine' } })).status, 200)
  assert.equal((await one('PATCH', '/api/feedback/kept/k1', { caption: 'Still mine' })).status, 200)
  assert.equal(JSON.parse((await one('GET', '/api/feedback/kept')).text).kept[0].caption, 'Still mine')
  assert.deepEqual(JSON.parse((await two('GET', '/api/feedback/kept')).text).kept, [])
  assert.equal((await two('GET', '/api/feedback/kept/k1.jpg')).status, 404)

  const sent = await two('POST', '/api/feedback', { note: 'From outside', kind: 'question' })
  assert.deepEqual(Object.keys(JSON.parse(sent.text)).sort(), ['id', 'number', 'ok'])
  const elsewhere = { origin: 'https://example.com' }
  assert.equal((await two('POST', '/api/feedback', { note: 'Another page' }, elsewhere)).status, 403)
  const { id } = JSON.parse(sent.text)
  for (const [method, path] of [
    ['GET', '/api/feedback'],
    ['PUT', '/api/feedback/' + id],
    ['DELETE', '/api/feedback/' + id],
    ['PUT', '/run/First/api/notes'],
    ['PUT', '/run/First/api/measurements'],
    ['POST', '/api/issues'],
    ['POST', '/api/outside'],
    ['POST', '/api/build'],
  ])
    assert.equal((await two(method, path, method !== 'GET' && { note: 'x' })).status, 403, method + ' ' + path)
  const { items } = await (await fetch(url + '/api/feedback')).json()
  assert.deepEqual(
    items.map((i) => [i.note, i.via]),
    [['From outside', 'outside link']],
  )

  // Stopping the link clears what its guests never sent, and leaves this computer's own.
  await send('/api/feedback/kept', { image })
  const waiting = () => readdir(join(root, 'home', 'feedback-kept'))
  assert.equal((await waiting()).length, 2)
  await send('/api/outside', { action: 'stop' })
  assert.deepEqual(await waiting(), ['this-pc'])
})

test('an offline report carries every comment and picture, with the visit each came from', async (t) => {
  const { root, url, send, joinPhone } = await site(t)
  const put = await fetch(url + '/run/First/api/snapshot/n1.jpg', { method: 'PUT', body: picture })
  assert.ok(put.ok)
  const comments = [1, 2, 3, 4, 5].map((n) => ({ id: 'c' + n, by: 'Ben', text: 'Comment ' + n }))
  const inline = 'data:image/jpeg;base64,' + picture.toString('base64')
  const items = [
    note({ id: 'n1', num: 1, notes: 'By the door', snapshot: 'data/snapshots/n1.jpg', comments }),
    note({ id: 'n2', num: 2, notes: 'Kept in the note', snapshot: inline }),
  ]
  await send('/run/First/api/notes', { items }, 'PUT')

  // Someone with an edit link can comment from the 360 view as well as from Site.
  const { link, cookie } = await joinPhone(true)
  const comment = {
    method: 'POST',
    headers: { cookie, origin: link.origin },
    body: JSON.stringify({ by: 'Guest', text: 'Seen on site' }),
  }
  assert.equal((await ask(link.origin, '/run/First/api/notes/n1/comment', comment)).status, 200)
  assert.equal(viewerRoute('/run/First/api/notes/n1/comment', 'POST', false), false)

  const report = await ask(link.origin, '/report/Second.html?offline=1', { headers: { cookie } })
  assert.equal(report.status, 200)
  for (const { text } of comments) assert.ok(report.text.includes(text), text)
  assert.match(report.text, /Seen on site/)
  assert.doesNotMatch(report.text, /earlier comment|no picture|href=|src="(?!data:)/)
  assert.equal(report.text.match(/1 Jan 12:00 · video 0:02\.0/g).length, 2)

  // A later visit finds the picture in the visit that raised the issue.
  const kept = join(root, 'sessions/First/viewer/data/snapshots')
  await mkdir(kept, { recursive: true })
  await rename(join(root, 'sites/training/snapshots/n1.jpg'), join(kept, 'n1.jpg'))
  assert.equal((await fetch(url + '/report/Second?offline=1')).status, 200)
  await rm(join(kept, 'n1.jpg'))
  const missing = await fetch(url + '/report/Second?offline=1')
  assert.equal(missing.status, 500)
  assert.equal(missing.headers.get('content-disposition'), null)
  assert.match(await missing.text(), /picture for issue #1 is missing[\s\S]*Back to the report/)
})

test('a link follows this computer to another network once Share is opened again', async (t) => {
  let addresses = ['127.0.0.1']
  const share = sharing((_req, res) => res.end('viewer'), 'Robot360', () => addresses)
  t.after(() => share.close())
  const [before] = (await share.phone('start')).urls
  addresses = ['127.0.0.2']
  const [after] = (await share.phone('start')).urls
  assert.equal(after, before.replace('127.0.0.1', '127.0.0.2'))
})

test('the outside sign-in keeps the shared moment and answers one password at a time', async (t) => {
  const gate = makeGate({ password: 'made-up', target: (_req, res) => res.end('viewer') })
  gate.listen(0, '127.0.0.1')
  await once(gate, 'listening')
  t.after(() => gate.close())
  const base = 'http://127.0.0.1:' + gate.address().port
  const form = (password, next = '/') => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password, next }).toString(),
  })
  const moment = '/run/First/#view=5.00,40.0,-10.0,70,b'
  const page = await ask(base, '/run/First/', { headers: { accept: 'text/html' } })
  assert.match(page.text, /name=next\]'\)\.value \+= location\.hash/)
  const right = await ask(base, '/__robot360/login', form('made-up', moment))
  assert.equal(right.headers.location, moment)

  const started = Date.now()
  const answers = await Promise.all(
    Array.from({ length: 30 }, (_, i) => ask(base, '/__robot360/login', form(i < 2 ? 'wrong' : 'made-up'))),
  )
  assert.ok(Date.now() - started >= 1900, 'wrong passwords are not checked side by side')
  assert.equal(answers.filter((a) => a.status === 401).length, 2)
  assert.equal(answers.filter((a) => a.status === 429).length, 10)
  assert.equal((await ask(base, '/__robot360/login', form('made-up'))).status, 303)
})

test('wrong passwords from one network do not hold up another', async (t) => {
  assert.equal(network('2001:db8:1:ab01::7'), network('2001:0db8:0001:ff99:1:2:3:4'))
  assert.notEqual(network('2001:db8:1:ab01::7'), network('2001:db8:2:ab01::7'))
  assert.equal(network('::ffff:192.168.1.5'), '192.168.1.5')
  assert.notEqual(network('203.0.113.9'), network('203.0.113.10'))

  const gate = makeGate({ password: 'made-up', target: (_req, res) => res.end('viewer') })
  gate.listen(0, '127.0.0.1')
  await once(gate, 'listening')
  t.after(() => {
    gate.close()
    gate.closeAllConnections()
  })
  const signIn = (password, from) =>
    ask('http://127.0.0.1:' + gate.address().port, '/__robot360/login', {
      method: 'POST',
      headers: { 'cf-connecting-ip': from },
      body: new URLSearchParams({ password }).toString(),
    })
  // More than the total, from many networks. One of them changes its address each time.
  const flood = Array.from({ length: 300 }, (_, i) =>
    signIn('wrong', i < 60 ? '2001:db8:1:ab00::' + i.toString(16) : '203.0.113.' + (i % 12)).catch(() => null),
  )
  const refused = (await Promise.race([Promise.all(flood), wait(700)])) || []
  assert.deepEqual(refused, [], 'the flood is still waiting')
  const started = Date.now()
  for (const from of ['198.51.100.7', '2001:db8:2::1'])
    assert.equal((await signIn('made-up', from)).status, 303, from)
  assert.ok(Date.now() - started < 900, 'nobody else waits')
  assert.equal((await signIn('made-up', '2001:db8:1:77::1')).status, 429, 'a new address in the same network')
})

// The stand-in tool is a script, which Windows would refuse as an unsigned download.
const unix = { skip: process.platform === 'win32' }
test('a cancelled outside start does not decide the settings of the next one', unix, async (t) => {
  // The first start is still downloading when it is cancelled. Runs apart, as the download goes into R360_HOME.
  const home = await mkdtemp(join(tmpdir(), 'robot360-outside-'))
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
  const script = `
    import { setTimeout as wait } from 'node:timers/promises'
    let release, downloads = 0
    const ready = new Promise((resolve) => { release = resolve })
    const real = globalThis.fetch
    globalThis.fetch = async (url, options) => {
      if (!String(url).includes('github.com')) return real(url, options)
      downloads++
      await ready
      const tool = Buffer.concat([Buffer.from("#!" + process.execPath + "\\nconsole.log('https://made-up.trycloudflare.com\\\\nRegistered tunnel connection');setInterval(()=>{},1000)\\n//"), Buffer.alloc(11e6, 97)])
      return new Response(tool, { headers: { 'content-length': String(tool.length) } })
    }
    const outside = await import(${JSON.stringify(new URL('../workshop/viewer-template/outside.mjs', import.meta.url).href)})
    const target = (_req, res) => res.end('viewer')
    await outside.startOutside({ target })
    await wait(50)
    outside.stopOutside()
    await outside.startOutside({ target, password: 'made-up' })
    release()
    for (let i = 0; i < 200 && outside.outsideStatus().phase !== 'on'; i++) await wait(50)
    const state = outside.outsideStatus()
    const answer = state.gatePort && (await real('http://127.0.0.1:' + state.gatePort + '/api/site')).status
    console.log(JSON.stringify({ downloads, phase: state.phase, error: state.error, password: state.password, answer }))
    outside.stopOutside()
    process.exit()`
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, R360_HOME: home, R360_OUTSIDE_TEST: '1', R360_CLOUDFLARED: '', PATH: home },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let out = ''
  for await (const chunk of child.stdout) out += chunk
  assert.deepEqual(JSON.parse(out), { downloads: 1, phase: 'on', error: null, password: true, answer: 401 })
})
