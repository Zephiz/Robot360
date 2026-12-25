import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { appendFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer as createHttpServer, Agent, get } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './fixtures.mjs'
import { sendFile } from '../workshop/viewer-template/http.mjs'

const viewer = fileURLToPath(new URL('../workshop/viewer-template/serve.mjs', import.meta.url))

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  return port
}

// Starts a viewer on one session and waits for its own closing startup line.
async function open(t, root, session, port, env = {}) {
  const child = spawn(process.execPath, [viewer, '--session', session, '--port', String(port)], {
    env: { ...process.env, R360_PROJECT: root, R360_HOME: join(root, 'home'), ...env },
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
    if (/Close this window|already running/.test(log)) break
  }
  child.stdout.resume()
  return { url: /http:\/\/127\.0\.0\.1:\d+/.exec(log)[0], log }
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'robot360-viewer-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  return root
}

async function withExport(root, name) {
  const { dir, media } = await fixture(join(root, 'sessions'), name)
  const file = join(dir, 'viewer/data/viewer.json')
  await mkdir(join(dir, 'export'))
  await copyFile(media, join(dir, 'export/full.mp4'))
  const view = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(
    file,
    JSON.stringify({ ...view, master: '../export/full.mp4', masterName: 'full.mp4' }),
  )
  return dir
}

test('two previews open different sessions and a repeat reuses its own', async (t) => {
  const root = await workspace(t)
  const first = (await fixture(join(root, 'sessions'), 'one')).dir
  const second = (await fixture(join(root, 'sessions'), 'two')).dir
  const port = await freePort()
  const a = await open(t, root, first, port)
  const b = await open(t, root, second, port)
  assert.notEqual(a.url, b.url)
  for (const [server, id] of [
    [a, 'one'],
    [b, 'two'],
  ])
    assert.match(
      await (await fetch(server.url + '/data/track.js')).text(),
      new RegExp(`"id":"${id}"`),
    )
  const again = await open(t, root, first, port)
  assert.match(again.log, /already running/)
  assert.equal(again.url, a.url)
})

test('a full-size still asked for twice at once reaches both', async (t) => {
  const root = await workspace(t)
  const { url } = await open(t, root, await withExport(root, 'one'), await freePort())
  assert.equal((await (await fetch(url + '/still/info')).json()).available, true)
  const both = await Promise.all([fetch(url + '/still?f=20'), fetch(url + '/still?f=20')])
  assert.deepEqual(
    both.map((r) => r.status),
    [200, 200],
  )
  const [x, y] = await Promise.all(both.map((r) => r.arrayBuffer()))
  assert.ok(x.byteLength > 1000 && Buffer.from(x).equals(Buffer.from(y)))
})

test('the viewer keeps running when ffmpeg is missing', async (t) => {
  const root = await workspace(t)
  const session = await withExport(root, 'one')
  const { url } = await open(t, root, session, await freePort(), { PATH: root, Path: root })
  assert.equal((await fetch(url + '/still?f=20')).status, 500)
  assert.equal((await fetch(url + '/api/notes')).status, 200)
})

test('a second window cannot save measurements over newer ones', async (t) => {
  const root = await workspace(t)
  await withExport(root, 'first')
  const { url } = await open(t, root, 'first', await freePort())
  const api = url + '/api/measurements'
  const save = (items, tag) =>
    fetch(api, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', ...(tag && { 'if-match': tag }) },
      body: JSON.stringify({ items }),
    })
  const opened = (await fetch(api)).headers.get('etag')
  const saved = await save([{ id: 'a' }], opened)
  assert.equal(saved.status, 200)
  assert.equal((await save([{ id: 'b' }], opened)).status, 412)
  assert.deepEqual((await (await fetch(api)).json()).items, [{ id: 'a' }])
  assert.equal((await save([{ id: 'a' }, { id: 'b' }], saved.headers.get('etag'))).status, 200)
})

test('a file that grows while it is sent does not spill into the next answer', async (t) => {
  const file = join(await workspace(t), 'picture.jpg')
  await writeFile(file, 'first')
  const server = createHttpServer((req, res) => {
    sendFile(req, res, file)
    appendFileSync(file, ' and more')
  }).listen(0, '127.0.0.1')
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  t.after(() => {
    agent.destroy()
    server.close()
  })
  await once(server, 'listening')
  const read = async () => {
    const [res] = await once(
      get({ port: server.address().port, host: '127.0.0.1', agent }),
      'response',
    )
    let body = ''
    for await (const chunk of res) body += chunk
    return body
  }
  assert.equal(await read(), 'first')
  assert.equal(await read(), 'first and more')
  await writeFile(file, '')
  assert.equal(await read(), '')
})
