// Sharing and offline reports, with made-up visits and a stand-in for the outside tunnel. Nothing leaves this computer.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import http, { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { sharing, viewerRoute } from '../workshop/site-viewer/sharing.mjs'
import { makeGate } from '../workshop/viewer-template/outside.mjs'
import { fixture } from './fixtures.mjs'

const app = join(import.meta.dirname, '..', 'app.mjs')

function ask(base, path, { method = 'GET', headers = {}, body } = {}) {
  const { hostname, port } = new URL(base)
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

test('a view-only link sees who fixes an issue and its place, and only an edit link changes it', async (t) => {
  const { url, send, joinPhone } = await site(t)
  const items = [note({ id: 'n1', num: 1, notes: 'Trolley', robot: { x: 1.5, y: 0.5, heading: 0 } })]
  await send('/run/First/api/notes', { items }, 'PUT')
  const as = ({ link, cookie }, path, body) =>
    ask(link.origin, path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, origin: link.origin },
      body: body && JSON.stringify(body),
    })
  const viewer = await joinPhone()
  const refused = await as(viewer, '/api/issues/n1/assign', { assignee: 'Guest', due: '' })
  assert.equal(refused.status, 403)
  assert.match(JSON.parse(refused.text).error, /view only/)
  const places = JSON.parse((await as(viewer, '/api/issues/n1/places')).text).items
  assert.deepEqual(
    places.map((p) => [p.run, p.what]),
    [
      ['First', 'first seen'],
      ['Second', 'latest visit'],
    ],
  )
  for (const p of places) {
    const flat = await as(viewer, `/run/${p.run}/still?f=${p.frame}&look=${p.lon},${p.pitch},${p.fov}`)
    assert.equal(flat.status, 200)
    assert.equal(flat.headers['content-type'], 'image/jpeg')
  }
  assert.equal((await as(viewer, '/api/issues/nobody/places')).status, 404)

  const editor = await joinPhone(true)
  assert.equal((await as(editor, '/api/issues/n1/places', {})).status, 403, 'nothing to change there')
  assert.equal((await as(editor, '/api/issues/n1/assign', { assignee: 'Aida', due: '2026-02-30' })).status, 400)
  assert.equal((await as(editor, '/api/issues/n1/assign', { assignee: 'Aida', due: '2026-01-09' })).status, 200)
  const [saved] = (await (await fetch(url + '/api/issues?floor=L1')).json()).items
  assert.deepEqual([saved.assignee, saved.due], ['Aida', '2026-01-09'])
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

test('the picture of an issue stays until the issue itself is gone', async (t) => {
  const { url, send } = await site(t)
  const at = (run, id = 'n1') => `${url}/run/${run}/api/snapshot/${id}.jpg`
  const shown = async (run) => {
    const res = await fetch(`${url}/run/${run}/data/snapshots/n1.jpg`)
    return res.ok && Buffer.from(await res.arrayBuffer())
  }
  const raised = note({ id: 'n1', num: 1, notes: 'By the door', snapshot: 'data/snapshots/n1.jpg' })
  await fetch(at('First'), { method: 'PUT', body: picture })
  await send('/run/First/api/notes', { items: [raised] }, 'PUT')

  // Deleted in a later visit, by a page from before this fix: it removed the picture first, then the note.
  assert.equal((await (await fetch(at('Second'), { method: 'DELETE' })).json()).kept, true)
  const out = await send('/run/Second/api/notes', { items: [], removed: ['n1'] }, 'PUT')
  assert.deepEqual(out.removed, [])
  assert.deepEqual(await shown('Second'), picture)
  assert.equal((await fetch(url + '/report/Second.html?offline=1')).status, 200)
  assert.match(await (await fetch(url + '/report/Second.html?offline=1')).text(), /By the door/)

  // A later visit doesn't replace the picture. The visit that raised the issue does.
  const newer = Buffer.concat([picture, Buffer.from('newer')])
  await fetch(at('Second'), { method: 'PUT', body: newer })
  assert.deepEqual(await shown('First'), picture)
  await fetch(at('First'), { method: 'PUT', body: newer })
  assert.deepEqual(await shown('Second'), newer)

  assert.deepEqual(
    (await send('/run/First/api/notes', { items: [], removed: ['n1'] }, 'PUT')).removed,
    ['n1'],
  )
  assert.equal(await shown('First'), false, 'the picture went with its issue')
})
