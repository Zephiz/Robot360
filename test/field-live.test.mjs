import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { deflateSync, inflateSync } from 'node:zlib'
import {
  cameraSource,
  wholePictures,
  lidarSource,
  liveViews,
  readFrames,
  readJpegs,
  savedMap,
  source,
} from '../field/live.mjs'
import { practicePicture } from '../field/live-practice.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'

const python = spawnSync('python3', ['-c', 'import numpy']).status === 0
const onRobotLike = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0

// A source that the test feeds by hand
function handmade(options) {
  const seen = { opened: 0, closed: 0 }
  const s = source(
    (put, ended) => {
      seen.opened++
      seen.put = (text) => put({ about: {}, data: Buffer.from(text), type: 'points' })
      seen.ended = ended
      return () => {
        seen.closed++
        setTimeout(ended, 20)
      }
    },
    { idleMs: 200, waitMs: 60, retryMs: 50, ...options },
  )
  return { s, seen }
}

test('a live source starts for the first screen, serves all of them and ends after the last one', async (t) => {
  const { s: idle, seen: nobody } = handmade({ idleMs: 1e9 })
  t.after(() => idle.close())
  const { s, seen } = handmade()
  t.after(() => s.close())
  await delay(300)
  assert.deepEqual([nobody.opened, seen.opened], [0, 0])
  assert.equal((await s.next(0)).waiting, 'Waiting for the first picture.')
  const both = [s.next(0), s.next(0)]
  seen.put('one')
  for (const p of await Promise.all(both)) assert.equal(String(p.data), 'one')
  assert.equal(seen.opened, 1)
  // The same picture is not sent twice, and only the newest one is kept
  assert.ok((await s.next(1)).waiting)
  seen.put('two')
  seen.put('three')
  assert.equal(String((await s.next(1)).data), 'three')
  await delay(600)
  assert.deepEqual([seen.closed, s.running()], [1, false])
})

test('a live source ends soon after the last screen was closed, and later after a slow one', async (t) => {
  const { s, seen } = handmade({ idleMs: 9000, waitMs: 5000 })
  t.after(() => s.close())
  const [first, last] = [new AbortController(), new AbortController()]
  const waits = [first, last].map(({ signal }) => s.next(0, { gone: signal }))
  first.abort()
  await delay(3200)
  // Somebody else still waits
  assert.equal(seen.closed, 0)
  last.abort()
  assert.deepEqual(await Promise.all(waits), [null, null])
  const at = performance.now()
  while (!seen.closed) await delay(20)
  const took = performance.now() - at
  assert.ok(took > 2000 && took < 3200, String(took))
  // An answer on its way to a slow screen says nothing about when it asks again
  const picture = s.next(0)
  seen.put('one')
  await picture
  await delay(3200)
  assert.equal(seen.closed, 1)
})

test('a live source that ends by itself says why and starts again', async (t) => {
  const { s, seen } = handmade()
  t.after(() => s.close())
  const first = s.next(0)
  seen.ended('Cable out.')
  assert.equal((await first).waiting, 'Cable out.')
  await delay(60)
  const again = s.next(0)
  assert.equal(seen.opened, 2)
  seen.put('back')
  assert.equal(String((await again).data), 'back')
})

test('a recording waits until the live source has let go, and it stays off in the meantime', async (t) => {
  const { s, seen } = handmade()
  t.after(() => s.close())
  void s.next(0)
  const released = s.release()
  void s.next(0)
  assert.equal(seen.opened, 1)
  await released
  assert.equal(seen.closed, 1)
  assert.equal(s.running(), false)
})

test('a screen that goes away frees its place, and there is a limit', async (t) => {
  const { s } = handmade({ waitMs: 5000 })
  t.after(() => s.close())
  const gone = new AbortController()
  const waits = Array.from({ length: 24 }, () => s.next(0, { gone: gone.signal }))
  await assert.rejects(() => s.next(0), /Too many screens/)
  // Guests with the watch code cannot keep the operator out, and no device takes all the places
  const operator = { gone: gone.signal, device: {}, guest: false }
  for (let i = 0; i < 4; i++) waits.push(s.next(0, operator))
  await assert.rejects(() => s.next(0, operator), /Too many screens/)
  gone.abort()
  assert.deepEqual(new Set(await Promise.all(waits)), new Set([null]))
})

test('pictures survive any cut in the stream, and nonsense ends it', () => {
  const frame = (about, data) => {
    const head = Buffer.from(JSON.stringify(about))
    const sizes = Buffer.alloc(8)
    sizes.writeUInt32LE(head.length, 0)
    sizes.writeUInt32LE(data.length, 4)
    return Buffer.concat([sizes, head, data])
  }
  const all = Buffer.concat([frame({ n: 1 }, Buffer.from('abc')), frame({ n: 2 }, Buffer.alloc(0))])
  for (const step of [1, 5, 13, 100]) {
    const got = []
    const read = readFrames((about, data) => got.push([about.n, String(data)]))
    for (let i = 0; i < all.length; i += step) read(all.subarray(i, i + step))
    assert.deepEqual(got, [
      [1, 'abc'],
      [2, ''],
    ])
  }
  assert.throws(() => readFrames(() => {})(Buffer.from('a line of text')), /Unexpected data/)

  const jpegs = Buffer.from(
    '--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 4\r\n\r\nabcd' +
      '\r\n--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 2\r\n\r\nef\r\n',
  )
  for (const step of [1, 7, 1000]) {
    const got = []
    const read = readJpegs((data) => got.push(String(data)))
    for (let i = 0; i < jpegs.length; i += step) read(jpegs.subarray(i, i + step))
    assert.deepEqual(got, ['abcd', 'ef'])
  }
  assert.throws(() => readJpegs(() => {})(Buffer.from('Content-length: 0\r\n\r\n')), /Unexpected/)
})

test('the LiDAR helper ends when its input closes, and its last word reaches the screen', async (t) => {
  const helper = `
    const head = Buffer.from('{"points":1}'), sizes = Buffer.alloc(8)
    sizes.writeUInt32LE(head.length, 0); sizes.writeUInt32LE(2, 4)
    process.stdout.write(Buffer.concat([sizes, head, Buffer.from('ok')]))
    console.error('another library talks')
    process.stdin.resume().on('end', () => process.exit(0))
    if (process.argv[1] === 'fails') setTimeout(() => {
      console.error('LIVE: The LiDAR is still in use.\\nmore talk'); process.exit(1) }, 200)`
  const good = lidarSource([process.execPath, '-e', helper])
  t.after(() => good.close())
  let picture
  while (!(picture = await good.next(0)).about);
  assert.deepEqual([picture.about.points, String(picture.data)], [1, 'ok'])
  const began = performance.now()
  await good.release()
  assert.ok(performance.now() - began < 2000)
  assert.equal(good.running(), false)

  const bad = lidarSource([process.execPath, '-e', helper, 'fails'])
  t.after(() => bad.close())
  while ((picture = await bad.next(0)).about) await delay(50)
  assert.equal(picture.waiting, 'The LiDAR is still in use.')
})

test('only the pictures that are complete by themselves are taken from the camera', () => {
  const unit = (kind, text, first = true) =>
    Buffer.concat([Buffer.from([0, 0, 0, 1, kind << 1, 1, first ? 0x80 : 0]), Buffer.from(text)])
  const settings = Buffer.concat([unit(32, 'v'), unit(33, 's'), unit(34, 'p')])
  const one = Buffer.concat([settings, unit(19, 'whole'), unit(19, 'second part', false)])
  const two = Buffer.concat([settings, unit(19, 'next')])
  const video = Buffer.concat([
    unit(1, 'half'),
    one,
    unit(1, 'change'),
    two,
    two,
    unit(1, 'change'),
  ])
  for (const step of [1, 3, 11, 1000]) {
    const got = []
    const read = wholePictures((picture) => got.push(Buffer.from(picture)))
    for (let i = 0; i < video.length; i += step) read(video.subarray(i, i + step))
    assert.deepEqual(got, [one, two, two])
  }
  assert.throws(() => {
    const read = wholePictures(() => {})
    read(settings)
    for (let i = 0; i < 6; i++) read(Buffer.alloc(1 << 20, 1))
  }, /Unexpected data/)
})

test('a camera pauses while the robot walks, and says so', async (t) => {
  let walks = false
  const { s, seen } = handmade({
    ...{ idleMs: 1e9, waitMs: 5000, retryMs: 0 },
    blocked: () => (walks ? 'It walks.' : ''),
  })
  t.after(() => s.close())
  const waits = s.next(0)
  assert.equal(seen.opened, 1)
  walks = true
  assert.deepEqual(await waits, { waiting: 'It walks.' })
  assert.equal(s.running(), false)
  assert.deepEqual(await s.next(0), { waiting: 'It walks.' })
  assert.equal(seen.opened, 1)
  walks = false
  void s.next(0)
  await delay(400)
  assert.equal(seen.opened, 2)

  // The picture of a recording costs nothing more, so it stays
  const dir = mkdtempSync(join(tmpdir(), 'field-live-'))
  t.after(() => rmSync(dir, { recursive: true }))
  writeFileSync(join(dir, 'front.jpg'), 'recorded')
  let feeds = [{ name: 'front' }]
  const recording = { feeds: () => feeds, live: () => join(dir, 'front.jpg') }
  const options = { recording, walks: () => 'Paused while the robot walks.', ffmpeg: '/nowhere' }
  const camera = cameraSource('front', 'rtsp://camera.invalid/', options)
  t.after(() => camera.close())
  assert.equal(String((await camera.next(0)).data), 'recorded')
  feeds = []
  assert.match((await camera.next(0)).waiting, /while the robot walks/)
})

test('the reason of a pause ends with the pause, and a program that cannot start harms nothing', async (t) => {
  let walks = 'It walks.'
  const { s } = handmade({ blocked: () => walks })
  t.after(() => s.close())
  assert.equal((await s.next(0)).waiting, 'It walks.')
  walks = ''
  assert.equal((await s.next(0)).waiting, 'Waiting for the first picture.')

  let tries = 0
  const broken = source(
    () => {
      tries++
      throw new Error('no more programs')
    },
    { retryMs: 50, waitMs: 60 },
  )
  t.after(() => broken.close())
  assert.match((await broken.next(0)).waiting, /could not start/)
  // The next try comes from a timer, where nobody would catch the error
  await delay(700)
  assert.ok(tries > 1)
  const lidar = lidarSource(['/nowhere/robot360-lidar'], { waitMs: 60 })
  t.after(() => lidar.close())
  assert.match((await lidar.next(0)).waiting, /could not start/)
})

test('a camera that was handed to a recording is not taken back at once', async (t) => {
  const { s, seen } = handmade()
  t.after(() => s.close())
  void s.next(0)
  assert.equal(seen.opened, 1)
  await s.release()
  void s.next(0)
  await delay(600)
  assert.equal(seen.opened, 1)
})

test('a picture that arrives after the end is not shown to the next screen', async (t) => {
  const { s, seen } = handmade()
  t.after(() => s.close())
  void s.next(0)
  const { put } = seen
  const gone = s.release()
  put('late')
  await gone
  put('later')
  assert.equal((await s.next(0)).about, undefined)
})

// Stands in for FFmpeg. As the camera's program it sends pictures and then does what its address says. As the
// converter it does not hear SIGTERM while it waits for its input, like the real one.
const FAKE_FFMPEG = `#!${process.execPath}
const url = process.argv[process.argv.indexOf('-i') + 1]
if (url === 'pipe:0') {
  process.on('SIGTERM', () => {})
  process.stdin.on('data', () => {
    if (!process.env.MUTE)
      setTimeout(() => process.stdout.write('Content-length: 4\\r\\n\\r\\njpeg'), process.env.SLOW || 0)
  }).on('end', () => process.exit(0))
} else {
  const unit = (kind) => Buffer.from([0, 0, 0, 1, kind << 1, 1, 0x80, 1, 2, 3])
  const send = () => process.stdout.write(Buffer.concat([32, 33, 34, 19, 1].map(unit)))
  send()
  if (url.includes('goes')) setTimeout(() => process.exit(1), 400)
  else setInterval(send, 60)
}
`
test(
  'a camera that goes away or falls silent is started again',
  { skip: !onRobotLike },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'field-live-'))
    t.after(() => rmSync(dir, { recursive: true }))
    const ffmpeg = join(dir, 'ffmpeg')
    writeFileSync(ffmpeg, FAKE_FFMPEG, { mode: 0o755 })
    const goes = cameraSource('front', 'rtsp://goes/', { ffmpeg, retryMs: 0 })
    t.after(() => goes.close())
    let seen
    while (!(seen = await goes.next(0)).about);
    assert.equal(String(seen.data), 'jpeg')
    const began = performance.now()
    while ((seen = await goes.next(seen.n || 0)).about);
    assert.match(seen.waiting, /no picture/)
    assert.ok(
      performance.now() - began < 1400,
      'The converter was not ended by the end of its input',
    )
    while (!(await goes.next(0)).about);

    // The converter needs a second for a picture. It never gets more than two, and their age is told as it is.
    process.env.SLOW = '1000'
    const slow = cameraSource('front', 'rtsp://stays/', { ffmpeg })
    t.after(() => slow.close())
    await slow.next(0)
    delete process.env.SLOW
    const ages = []
    for (let n = 0; ages.length < 4;) {
      const picture = await slow.next(n)
      if (picture.about) ages.push(picture.age)
      n = picture.n || n
    }
    assert.ok(Math.min(...ages) > 900 && Math.max(...ages) < 2500, ages.join())

    process.env.MUTE = '1'
    const silent = cameraSource('front', 'rtsp://stays/', { ffmpeg, silentMs: 1000, retryMs: 5000 })
    t.after(() => silent.close())
    await silent.next(0)
    delete process.env.MUTE
    for (;;) if (/no picture/.test((await silent.next(0)).waiting)) break
    assert.equal(silent.running(), false)
  },
)

test('while Field records a camera, the live view shows the picture of the recording', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'field-live-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'front.jpg')
  writeFileSync(file, 'picture of the recording')
  let feeds = [{ name: 'front' }]
  const recording = { feeds: () => feeds, live: () => file }
  // This program does not exist. A picture proves that the camera itself was left alone.
  const s = cameraSource('front', 'rtsp://camera.invalid/', { recording, ffmpeg: '/nowhere' })
  t.after(() => s.close())
  const picture = await s.next(0)
  assert.deepEqual(
    [picture.about, String(picture.data)],
    [{ recording: true }, 'picture of the recording'],
  )
  feeds = []
  rmSync(file)
  let said
  while ((said = await s.next(picture.n)).about);
  assert.match(said.waiting, /picture|camera/i)
})

test('the operator is asked before a live view joins a camera that the Wizard records', async (t) => {
  const { s, seen } = handmade()
  t.after(() => s.close())
  let wizard = 1
  const live = liveViews({ sources: { front: s }, wizard: () => wizard })
  const operator = { controls: true }
  assert.equal((await live.next('front', 0, operator)).ask, true)
  // Another device is not asked, and its yes does not count
  const guest = await live.next('front', 0, { anyway: true })
  assert.equal(guest.ask, false)
  assert.match(guest.waiting, /Only the device in control/)
  assert.equal(seen.opened, 0)
  await live.next('front', 0, { ...operator, anyway: true })
  await live.next('front', 0)
  assert.equal(seen.opened, 1)
  // Once it is closed, only the device in control can open it again
  await s.stop()
  assert.equal((await live.next('front', 0)).ask, false)
  await live.next('front', 0, operator)
  assert.equal(seen.opened, 2)
  // The next recording of the Wizard gets the camera for itself, and the question comes again
  wizard = 2
  assert.equal((await live.next('front', 0, operator)).ask, true)
  await delay(50)
  assert.deepEqual([seen.closed, s.running()], [2, false])
  // While Field records, its own picture is shown and nobody has to be asked
  const own = liveViews({ sources: { front: { ...s, recorded: () => true } }, wizard: () => 3 })
  assert.equal((await own.next('front', 0)).ask, undefined)
  await assert.rejects(() => live.next('rear', 0), /Rear camera is not set up/)
  await assert.rejects(() => live.next('constructor', 0), /not set up/)
})

test('the page asks for one picture after the other, and only for what is there', async (t) => {
  const { s, seen } = handmade({ waitMs: 200 })
  const field = createField({
    connect: practiceDriver,
    store: { read: () => null, write: () => {} },
    practice: true,
  })
  const live = liveViews({
    sources: { lidar: s },
    map: async (name) => ({ about: { points: 1, name }, data: deflateSync(Buffer.from('map')) }),
  })
  const server = serveField({ host: '127.0.0.1', port: 0, field, live })
  t.after(() => {
    server.close()
    server.closeAllConnections()
    return live.close()
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const get = (path, options) => fetch(url + path, options)
  assert.deepEqual((await (await get('/status')).json()).live, {
    views: ['lidar'],
    map: true,
    ai: [],
    aiOn: false,
  })
  const first = get('/live?view=lidar&after=0')
  await delay(50)
  // The points travel packed, and the browser unpacks them by itself
  const { about, data } = practicePicture(3)
  seen.put(data)
  const answer = await first
  assert.equal(JSON.parse(answer.headers.get('x-live')).n, 1)
  assert.equal((await answer.arrayBuffer()).byteLength, about.points * 6)
  assert.ok((await (await get('/live?view=lidar&after=1')).json()).waiting)
  assert.equal((await get('/live?view=nothing')).status, 422)
  assert.equal((await get('/live?view=lidar', { method: 'POST' })).status !== 200, true)
  const map = await get('/live?view=map&map=office')
  assert.deepEqual(
    [JSON.parse(map.headers.get('x-live')).name, await map.text()],
    ['office', 'map'],
  )
})

test('the points of a saved map are thinned and stay in place', { skip: !python }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'field-live-'))
  t.after(() => rmSync(dir, { recursive: true }))
  mkdirSync(join(dir, 'office'))
  const rows = []
  for (let x = 0; x < 40; x++) for (let i = 0; i < 5; i++) rows.push([x, 100 + i / 1000, 2])
  rows.push([NaN, 0, 0])
  const cloud = Buffer.concat([
    Buffer.from(
      `# .PCD v0.7\nVERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 1\nTYPE F F F U\nCOUNT 1 1 1 1\nWIDTH ${rows.length}\nHEIGHT 1\nPOINTS ${rows.length}\nDATA binary\n`,
    ),
    ...rows.map((row) => {
      const b = Buffer.alloc(13)
      row.forEach((v, i) => b.writeFloatLE(v, i * 4))
      return b
    }),
  ])
  writeFileSync(join(dir, 'office', 'full_cloud.pcd'), cloud)
  const read = savedMap({ dirs: { maps: dir }, python: 'python3' })
  const { about, data } = await read('office')
  assert.equal(about.points, 40)
  const steps = new Int16Array(new Uint8Array(inflateSync(data)).buffer)
  const whole = [0, 1, 2].map((axis) => {
    let sum = 0
    return [...steps.subarray(axis * 40, axis * 40 + 40)].map((s) => (sum += s))
  })
  const place = (axis, i) => about.middle[axis] + whole[axis][i] * about.unit
  assert.deepEqual([Math.min(...whole[0].map((_, i) => place(0, i))), place(2, 0)], [0, 2])
  assert.ok(Math.abs(place(1, 0) - 100) < 0.01)
  await assert.rejects(() => read('../office'))
  await assert.rejects(() => read('missing'))
})

test(
  'one saved map is thinned at a time, and only while somebody waits',
  { skip: !onRobotLike },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'field-live-'))
    t.after(() => rmSync(dir, { recursive: true }))
    for (const name of ['a', 'b', 'broken']) {
      mkdirSync(join(dir, name))
      writeFileSync(join(dir, name, 'full_cloud.pcd'), name)
    }
    const starts = join(dir, 'starts')
    writeFileSync(starts, '')
    const python = join(dir, 'python')
    writeFileSync(
      python,
      `#!${process.execPath}
const { appendFileSync, readFileSync } = require('node:fs')
const cloud = readFileSync(process.argv.at(-1), 'utf8')
appendFileSync(${JSON.stringify(starts)}, cloud + process.pid + '\\n')
if (cloud === 'broken') process.exit(1)
setTimeout(() => {
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(2, 0); sizes.writeUInt32LE(1, 4)
  process.stdout.write(Buffer.concat([sizes, Buffer.from('{}' + cloud)]))
}, 700)`,
      { mode: 0o755 },
    )
    const started = () => readFileSync(starts, 'utf8').split('\n').filter(Boolean)
    const read = savedMap({ dirs: { maps: dir }, python, failedMs: 300, leftMs: 400 })
    const screens = [new AbortController(), new AbortController()]
    const both = screens.map((s) => read('a', s.signal))
    while (!started().length) await delay(20)
    assert.match((await read('b')).waiting, /another map/)
    // One of the two goes away, and the other one still gets the map
    screens[0].abort()
    assert.equal(await both[0], null)
    assert.equal(String((await both[1]).data), 'a')
    assert.equal(String((await read('a')).data), 'a')
    assert.equal(started().length, 1)

    // The only screen goes away, so the program ends
    const alone = new AbortController()
    const never = read('b', alone.signal)
    while (started().length < 2) await delay(20)
    alone.abort()
    assert.equal(await never, null)
    const pid = Number(started()[1].slice(1))
    for (let on = true; on; await delay(20))
      try {
        process.kill(pid, 0)
      } catch {
        on = false
      }
    // Opening and leaving again and again does not start a program each time
    await delay(100)
    assert.match((await read('b')).waiting, /still preparing the map/)
    while ((await read('b')).waiting) await delay(20)
    assert.equal(started().length, 3)

    // A map that cannot be read is not tried again at once
    await assert.rejects(() => read('broken'), /could not be read/)
    await assert.rejects(() => read('broken'), /could not be read/)
    assert.equal(started().length, 4)
    await delay(350)
    await assert.rejects(() => read('broken'), /could not be read/)
    assert.equal(started().length, 5)

    // When the computer cannot start the program, it is tried again later, also for another map
    const none = savedMap({ dirs: { maps: dir }, python: 'a\0', failedMs: 50, leftMs: 10 })
    for (const name of ['a', 'a', 'b', 'a']) {
      await assert.rejects(() => none(name), /could not be read/)
      await delay(60)
    }
  },
)

test('a position that runs away or lies on its side is not used', { skip: !onRobotLike }, () => {
  const code = `
import importlib.machinery, importlib.util, json, math
loader = importlib.machinery.SourceFileLoader('lidar', 'field/host/robot360-lidar')
lidar = importlib.util.module_from_spec(importlib.util.spec_from_loader('lidar', loader))
loader.exec_module(lidar)
def ask(pose, n=6, frame=lambda i: 'map'):
    p = lidar.Poses()
    for i in range(n): p.add(100 + i / 10, frame(i), pose(i))
    return p.at(100.45)
turned = lambda a: [0, 0, math.sin(a / 2), math.cos(a / 2)]
print(json.dumps(dict(
    walks=ask(lambda i: [i / 10, 2, 0] + turned(i / 10)),
    sign=ask(lambda i: [0, 0, 0] + [v * (-1) ** i for v in turned(1)]),
    few=ask(lambda i: [0, 0, 0, 0, 0, 0, 1], n=5),
    spins=ask(lambda i: [0, 0, 0] + turned(i * 0.5)),
    runs=ask(lambda i: [i * 0.5, 0, 0, 0, 0, 0, 1]),
    lies=ask(lambda i: [0, 0, 0, 0.7, 0, 0, 0.714]),
    new=ask(lambda i: [0, 0, 0, 0, 0, 0, 1], frame=lambda i: 'map' if i > 3 else 'odom'),
    broken=ask(lambda i: [0 if i else float('nan'), 0, 0, 0, 0, 0, 1]))))`
  const r = spawnSync('python3', ['-B', '-c', code], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const { walks, sign, ...unknown } = JSON.parse(r.stdout)
  assert.equal(walks[0], 'map')
  assert.deepEqual(walks[1].slice(0, 3), [0.45, 2, 0])
  assert.ok(Math.abs(2 * Math.asin(walks[1][5]) - 0.45) < 0.001)
  assert.ok(Math.abs(Math.abs(walks[1][6]) - Math.cos(0.225)) < 0.001 && sign)
  assert.deepEqual(unknown, {
    few: null,
    spins: null,
    runs: null,
    lies: null,
    new: null,
    broken: null,
  })
})
