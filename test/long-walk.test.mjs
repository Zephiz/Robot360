// A walk over 30 minutes: the X5 writes it in several files. Collect copies all of them, from the card or over the X5
// Wi-Fi, and the check before Process adds them up. The PC, its card reader and the camera are small stand-ins.
import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { x5Settings, x5Trailer } from './x5-trailer.mjs'

const skip = process.platform === 'win32'
const root = mkdtempSync(join(tmpdir(), 'r360-long-')),
  data = join(root, 'data'),
  pc = join(root, 'pc'),
  card = join(pc, 'D:\\', 'DCIM/Camera01')
const put = (file, body = 'fixture') => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, body)
}
// the camera's Wi-Fi: what is on its card, and how often it was read
const camera = { files: [], lists: 0 }
const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.startsWith('/card/'))
    return res.end(readFileSync(join(root, req.url)))
  let body = ''
  req
    .on('data', (d) => (body += d))
    .on('end', () => {
      const { name, parameters: { startPosition = 0, fileType } = {} } = JSON.parse(body)
      const list = name === 'camera.listFiles' && fileType === 'video'
      if (list && !startPosition) camera.lists++
      const entries = list
        ? camera.files.slice(startPosition).map((f) => ({
            name: f,
            size: readFileSync(join(root, 'card', f)).length,
            fileUrl: `http://${process.env.X5_HOST}/card/${f}`,
          }))
        : []
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ state: 'done', results: { entries } }))
    })
})

// Four recordings: a short one, the walk (70 minutes, files 12 to 14), and the start of the next walk
const at = (h, m, s) => new Date(2026, 11, 24, h, m, s)
const two = (n) => String(n).padStart(2, '0')
const name = (n, t, kind = 'VID') =>
  `${kind}_20261224_${two(t.getHours())}${two(t.getMinutes())}${two(t.getSeconds())}_${kind === 'VID' ? '00' : '01'}_${String(n).padStart(3, '0')}.${kind === 'VID' ? 'insv' : 'lrv'}`
const clips = [
  { n: 11, t: at(9, 40, 0), seconds: 600, index: 0 },
  { n: 12, t: at(10, 0, 0), seconds: 1799, index: 0 },
  { n: 13, t: at(10, 29, 59), seconds: 1799, index: 1 },
  { n: 14, t: at(10, 59, 58), seconds: 602, index: 2 },
  { n: 15, t: at(11, 20, 0), seconds: 1799, index: 0 },
]
const [, one, two2, three] = clips.map((c) => name(c.n, c.t))
const walk = [one, two2, three]
const session = (id, run = {}) => {
  rmSync(join(data, 'sessions'), { recursive: true, force: true }) // the walk belongs to one visit
  const dir = join(data, 'sessions', id)
  for (const f of [
    'robot/map/occ_grid.yaml',
    'robot/bag/bag_0.db3',
    'frontcam/front_t1_p01.mkv',
    'rearcam/rear_t1_p01.mkv',
  ])
    put(join(dir, f))
  put(
    join(dir, 'robot/bag/metadata.yaml'),
    'message_count: 4200\nduration:\n  nanoseconds: 4210000000000\n',
  )
  put(
    join(dir, 'session.json'),
    JSON.stringify({
      site: 'office',
      floor: 'L1',
      route: 'long',
      run: {
        cams: ['front', 'rear'],
        started: at(9, 59, 50).toISOString(),
        stopped: at(11, 10, 20).toISOString(),
        ...run,
      },
    }),
  )
  return dir
}
const videos = (dir) =>
  readdirSync(join(dir, 'x5'))
    .filter((f) => f.endsWith('.insv'))
    .sort()
const original = (r) => r.status.rows.find((x) => x.name === 'x5\\ 360 original')
// every pass of the open Collect page, until it says that everything is in
async function collect(id, passes = 12) {
  const { actions, jobView } = await import('../workshop/capture/operations.mjs')
  const seen = []
  for (let i = 0; i < passes; i++) {
    const r = await actions.collect({ session: id })
    seen.push(r)
    if (r.status.ok) break
    for (let n = 0; n < 200 && jobView()?.state === 'copying'; n++)
      await new Promise((done) => setTimeout(done, 50))
  }
  return seen
}

before(async () => {
  if (skip) return
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done()))
  put(join(root, 'bin/netsh'), '#!/bin/bash\necho "    SSID                   : X5 TEST.OSC"\n')
  put(join(root, 'bin/powershell.exe'), '#!/bin/bash\necho 192.168.42.2\n')
  for (const f of ['netsh', 'powershell.exe']) chmodSync(join(root, 'bin', f), 0o755)
  mkdirSync(join(root, 'tmp'))
  Object.assign(process.env, {
    PATH: join(root, 'bin') + delimiter + process.env.PATH,
    TMPDIR: join(root, 'tmp'),
    R360_OFFLINE: '',
    R360_HOME: join(root, 'home'),
    R360_PROJECT: data,
    R360_TEMP: join(root, 'tmp'),
    R360_X5_CONF: join(root, 'x5.json'),
    X5_HOST: `127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`,
  })
  put(process.env.R360_X5_CONF, JSON.stringify({ ssid: 'X5 TEST.OSC' }))
  let clock = 1000
  for (const { n, t, seconds, index } of clips) {
    const file = join(root, 'card', name(n, t))
    mkdirSync(join(root, 'card'), { recursive: true })
    // one small picture a second: as long as a real file, and just as quick to read
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `color=black:s=16x16:r=1:d=${seconds}`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-f',
      'mp4',
      file,
    ])
    if (!index) clock += 5000
    writeFileSync(
      file,
      Buffer.concat([
        readFileSync(file),
        x5Trailer([[1, x5Settings({ first: clock * 1e6, index, group: `VID_${n - index}.insv` })]]),
      ]),
    )
    clock += seconds
    writeFileSync(join(root, 'card', name(n, t, 'LRV')), 'preview')
  }
  mkdirSync(card, { recursive: true })
  process.chdir(pc)
})
after(() => {
  server.close()
  process.chdir(tmpdir())
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

test(
  'Collect copies every file of a long walk from the X5 card',
  { skip, timeout: 60000 },
  async () => {
    cpSync(join(root, 'card'), card, { recursive: true })
    // the X5 names one of the files at Stop, whichever it is. Stopped on the camera, it names none.
    for (const [id, x5File] of [
      ['named-last', three],
      ['named-first', one],
      ['not-named', undefined],
    ]) {
      const dir = session(id, { x5File })
      const passes = await collect(id)
      assert.deepEqual(videos(dir), walk, id)
      assert.equal(readdirSync(join(dir, 'x5')).filter((f) => f.endsWith('.lrv')).length, 3)
      // "All files are in" only after the last one
      assert.deepEqual(
        passes.map((r) => r.status.ok),
        [false, false, false, true],
      )
      assert.equal(original(passes.at(-1)).detail, walk.join(', '))
    }
    rmSync(card, { recursive: true })
    mkdirSync(card, { recursive: true })
  },
)

test(
  'the check before Process adds the files of a long walk up',
  { skip, timeout: 60000 },
  async () => {
    const { checkFiles, folderStatus } = await import('../workshop/capture/session-files.mjs')
    const { spacePlan } = await import('../workshop/lib/space.mjs')
    const dir = session('check')
    mkdirSync(join(dir, 'x5'))
    for (const f of walk) cpSync(join(root, 'card', f), join(dir, 'x5', f))
    const check = async () =>
      Object.fromEntries((await checkFiles(dir)).rows.map((r) => [r.name, r]))
    let rows = await check()
    assert.equal(rows['X5 360 video'].ok, true, rows['X5 360 video'].detail)
    assert.match(rows['X5 360 video'].detail, /^3 files, 70 min 00 s together: /)
    assert.equal(rows['Rest of the X5 video'], undefined)
    assert.equal(folderStatus(dir).x5.length, 3)
    // several files are also joined in the temp folder, so they need more room there
    const room = (x5Files) =>
      spacePlan({ tmp: 'D:\\t', dir: 'E:\\s', x5Bytes: 10e9, x5Files, freeOf: () => 1e12 })[0]
        .detail
    assert.match(room(3), /about 31\.0 GB/)
    assert.match(room(1), /about 21\.0 GB/)

    // the last file is missing: Process can still make a view of the first hour
    rmSync(join(dir, 'x5', three))
    rows = await check()
    assert.equal(rows['X5 360 video'].ok, true)
    assert.deepEqual(
      [rows['Rest of the X5 video'].need, rows['Rest of the X5 video'].warn],
      [false, true],
    )
    assert.ok(rows['Rest of the X5 video'].detail.includes(`it goes on after ${two2}`))
    // only half an hour of 70 minutes: still the person's choice
    rmSync(join(dir, 'x5', two2))
    rows = await check()
    assert.equal(rows['X5 360 video'].ok, true)
    assert.match(
      rows['Rest of the X5 video'].detail,
      /only the part that is here, 29 min 59 s of a walk of 70 min 10 s\.$/,
    )
    // a clip that is too short by itself is still the wrong one
    rmSync(join(dir, 'x5', one))
    cpSync(join(root, 'card', name(11, at(9, 40, 0))), join(dir, 'x5', name(11, at(9, 40, 0))))
    rows = await check()
    assert.equal(rows['X5 360 video'].ok, false)
    assert.match(rows['X5 360 video'].detail, /^much shorter .*stopped early or the wrong clip/)
    rmSync(join(dir, 'x5', name(11, at(9, 40, 0))))
    // a file that is here but can't be opened is not a missing one
    cpSync(join(root, 'card', one), join(dir, 'x5', one))
    writeFileSync(join(dir, 'x5', two2), 'cut short')
    rows = await check()
    assert.ok(rows['Rest of the X5 video'].detail.startsWith(`${two2} can't be read: cut short`))
    assert.ok(original({ status: folderStatus(dir) }).detail.includes(`${two2} can't be read`))
    rmSync(join(dir, 'x5', two2))
    // only the end of the walk
    rmSync(join(dir, 'x5', one))
    cpSync(join(root, 'card', three), join(dir, 'x5', three))
    const status = folderStatus(dir)
    assert.equal(status.has.insv, true)
    assert.equal(original({ status }).ok, false)
    assert.match(original({ status }).detail, /more files that are not here yet/)
  },
)

test(
  'Collect downloads every file of a long walk over the X5 Wi-Fi',
  { skip, timeout: 90000 },
  async () => {
    camera.files = readdirSync(join(root, 'card'))
    const all = session('wifi', { x5File: two2 })
    await collect('wifi')
    assert.deepEqual(videos(all), walk)
    assert.equal(camera.lists, 1, 'in one go: the laptop leaves the robot Wi-Fi once')

    // one file was copied by hand
    const some = session('wifi-rest', { x5File: one })
    mkdirSync(join(some, 'x5'))
    for (const f of [one, name(12, at(10, 0, 0), 'LRV')])
      cpSync(join(root, 'card', f), join(some, 'x5', f))
    await collect('wifi-rest')
    assert.deepEqual(videos(some), walk)

    // the others are not on the card any more: it says so, and does not keep leaving the robot Wi-Fi to look
    camera.files = camera.files.filter((f) => !/_01[34]\./.test(f))
    camera.lists = 0
    const gone = session('wifi-gone', { x5File: one })
    const passes = await collect('wifi-gone', 5)
    assert.deepEqual(videos(gone), [one])
    assert.equal(camera.lists, 2)
    assert.equal(passes.at(-1).status.ok, false)
    assert.match(passes.at(-1).x5Rest, /did not come over the X5 Wi-Fi\. Put the card of this walk/)
    // the person goes on with the part that is here: that row is all that is left, and nothing is looked for
    const { actions } = await import('../workshop/capture/operations.mjs')
    const part = await actions.collect({ session: 'wifi-gone', x5Part: true })
    assert.deepEqual(
      [part.x5Rest, part.status.rows.filter((r) => r.need && !r.ok).map((r) => r.part)],
      [null, [true]],
    )
    assert.equal(camera.lists, 2)
    // it was another card: with the right one in the X5, one press is enough
    camera.files = readdirSync(join(root, 'card'))
    await actions.collect({ session: 'wifi-gone', again: true })
    await collect('wifi-gone')
    assert.deepEqual(videos(gone), walk)
    assert.equal(camera.lists, 3)
  },
)
