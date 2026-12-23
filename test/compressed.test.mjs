// Phones and people outside get scripts, tracks and lists compressed. This computer's own browser gets them as they are.
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, stat, truncate, utimes, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { sharing } from '../workshop/site-viewer/sharing.mjs'
import { html } from '../workshop/site-viewer/respond.mjs'
import { heldCopy, json, sendFile, sendText } from '../workshop/viewer-template/http.mjs'

process.env.R360_SHARE_TEST = '1'

function ask(base, path, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(path, base), { method, headers, agent: false }, (res) => {
      const parts = []
      res.on('data', (part) => parts.push(part))
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }),
      )
    })
    req.on('error', reject)
    req.end()
  })
}

const script = 'const line = "the same words again";\n'.repeat(400),
  list = { items: Array.from({ length: 300 }, (_, i) => ({ id: i, text: 'a crack in the wall' })) }

// The same answers twice: on this computer, and through the server that phones on the network use.
async function servers(t) {
  const dir = await mkdtemp(join(tmpdir(), 'robot360-gzip-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  for (const [name, text] of [
    ['a.js', script],
    ['small.js', 'let a = 1'],
    ['cloud.bin', script],
  ])
    await writeFile(join(dir, name), text)
  const crowd = []
  const handle = (req, res) => {
    const name = new URL(req.url, 'http://local').pathname.replace('/_tpl/', '')
    if (name === 'track.js') {
      const etag = '"track"',
        held = heldCopy(req, etag),
        headers = { 'Content-Type': 'text/javascript', ETag: held || etag }
      if (!held) return sendText(res, 200, headers, script, etag)
      res.writeHead(304, headers)
      return res.end()
    }
    if (name === 'saved.js')
      return sendFile(req, res, join(dir, name), 'application/json', 'no-store', false)
    if (name === 'list.js') return json(res, 200, list)
    // Answers nobody until 40 guests have asked, then all of them at the same moment.
    if (name === 'crowd.js') {
      if (crowd.push(res) === 40) for (const each of crowd.splice(0)) json(each, 200, list)
      return
    }
    if (name === 'page.js') return html(res, 200, script)
    return sendFile(req, res, join(dir, name))
  }
  const server = http.createServer(handle).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const share = sharing(handle, () => 'Test')
  return { dir, here: 'http://127.0.0.1:' + server.address().port, share }
}
async function phone(share) {
  const { urls } = await share.phone('start', false)
  const link = new URL(urls[0]),
    { headers } = await ask(link.origin, '/' + link.search)
  return { base: link.origin, cookie: headers['set-cookie'][0].split(';')[0] }
}
const GZIP = { 'accept-encoding': 'gzip, deflate, br' }

test('a phone gets smaller answers with the same content, and this computer plain ones', async (t) => {
  const { dir, here, share } = await servers(t),
    { base, cookie } = await phone(share)
  t.after(() => share.close())
  const far = (name, headers = {}, method) =>
    ask(base, '/_tpl/' + name, { cookie, ...headers }, method)
  for (const name of ['a.js', 'track.js', 'list.js', 'page.js']) {
    const plain = await ask(here, '/_tpl/' + name, GZIP)
    assert.equal(plain.headers['content-encoding'], undefined)
    for (let twice = 0; twice < 2; twice++) {
      const small = await far(name, GZIP)
      assert.equal(small.status, 200)
      assert.equal(small.headers['content-encoding'], 'gzip', name)
      assert.equal(small.headers['content-type'], plain.headers['content-type'])
      assert.equal(small.headers.vary, 'Accept-Encoding')
      assert.equal(Number(small.headers['content-length']), small.body.length)
      assert.ok(small.body.length < plain.body.length / 5)
      assert.deepEqual(gunzipSync(small.body), plain.body)
    }
    for (const accept of [{}, { 'accept-encoding': 'br' }, { 'accept-encoding': 'gzip;q=0, br' }]) {
      const asIs = await far(name, accept)
      assert.equal(asIs.headers['content-encoding'], undefined)
      assert.deepEqual(asIs.body, plain.body)
    }
    const head = await far(name, GZIP, 'HEAD')
    assert.equal(head.status, 200)
    assert.equal(head.body.length, 0)
  }
  for (const name of ['small.js', 'cloud.bin'])
    assert.equal((await far(name, GZIP)).headers['content-encoding'], undefined, name)

  const part = await far('a.js', { ...GZIP, range: 'bytes=10-19' })
  assert.equal(part.status, 206)
  assert.equal(part.body.toString(), script.slice(10, 20))

  // An unchanged file is not sent again, whichever copy the browser has. A changed one is.
  for (const name of ['a.js', 'track.js']) {
    const small = (await far(name, GZIP)).headers.etag,
      plain = (await far(name)).headers.etag
    assert.notEqual(small, plain)
    for (const tag of [small, plain, 'W/' + small, `"other", ${small}`]) {
      const same = await far(name, { ...GZIP, 'if-none-match': tag })
      assert.equal(same.status, 304, tag)
      assert.ok(tag.includes(same.headers.etag))
    }
    assert.equal((await far(name, { ...GZIP, 'if-none-match': '"other"' })).status, 200)
  }
  const { size } = await stat(join(dir, 'a.js'))
  await truncate(join(dir, 'a.js'), size - 10)
  const changed = await far('a.js', GZIP)
  assert.equal(gunzipSync(changed.body).length, size - 10)

  // Two saves of the same length in the same moment must not show the first one, for saved measurements or any file
  // that was just written.
  for (const [name, moment] of [
    ['saved.js', new Date(1767225600000)],
    ['a.js', new Date()],
  ])
    for (const digit of ['1', '2']) {
      await writeFile(join(dir, name), JSON.stringify({ items: digit.repeat(2000) }))
      await utimes(join(dir, name), moment, moment)
      const now = await far(name, GZIP)
      assert.equal(now.headers['content-encoding'], 'gzip')
      assert.equal(JSON.parse(gunzipSync(now.body).toString()).items[0], digit)
    }
})

test('answers past the first sixteen at the same moment go out plain', async (t) => {
  const { share } = await servers(t),
    { base, cookie } = await phone(share)
  t.after(() => share.close())
  const get = (name) => ask(base, '/_tpl/' + name, { cookie, ...GZIP })
  const answers = await Promise.all(Array.from({ length: 40 }, () => get('crowd.js')))
  let packed = 0
  for (const { status, headers, body } of answers) {
    assert.equal(status, 200)
    const small = headers['content-encoding'] === 'gzip'
    packed += Number(small)
    assert.deepEqual(JSON.parse((small ? gunzipSync(body) : body).toString()), list)
  }
  assert.equal(packed, 16)
  assert.equal(
    (await get('list.js')).headers['content-encoding'],
    'gzip',
    'normal again afterwards',
  )
})
