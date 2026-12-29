import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { liveViews, source } from '../field/live.mjs'
import { aiCamera, readAbout } from '../field/live-ai.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'

const PERSON = { box: [0.4, 0.2, 0.6, 0.9], name: 'person', id: 1, level: 'now', more: 'no helmet' }
const SEEN = {
  ...{ age_ms: 190, why: null, boxes: [PERSON] },
  warnings: [{ level: 'now', title: 'Person close in front', more: '1 close, 2 in view' }],
  decision: { text: 'Wait', sure: 0.57, age_ms: 4200 },
}
const jpeg = (text) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from(text)])
function frame(about, data = Buffer.alloc(0)) {
  const head = Buffer.from(JSON.stringify(about))
  const sizes = Buffer.alloc(8)
  sizes.writeUInt32LE(head.length, 0)
  sizes.writeUInt32LE(data.length, 4)
  return Buffer.concat([sizes, head, data])
}

// Speaks like the detection program, and says only what the test tells it to
async function program(t, answer = (req, res) => res.flushHeaders()) {
  const open = new Set()
  const seen = { asked: [], open, answer }
  const server = http.createServer((req, res) => {
    seen.asked.push(`${req.method} ${req.url}`)
    open.add(res)
    res.on('close', () => open.delete(res))
    seen.answer(req, res)
  })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  seen.address = '127.0.0.1:' + server.address().port
  // Goes on until it is told something else, as the real one does
  let talk
  seen.say = (about, text) => {
    clearInterval(talk)
    talk = setInterval(() => {
      for (const res of open) res.write(frame({ ...SEEN, ...about }, text && jpeg(text)))
    }, 40)
  }
  seen.hush = () => clearInterval(talk)
  t.after(seen.hush)
  return seen
}
async function until(check, ms = 3000) {
  for (const end = performance.now() + ms; !(await check());) {
    assert.ok(performance.now() < end, 'It did not happen in time: ' + check)
    await delay(10)
  }
}
const quick = { retryMs: 50, letGoMs: 20 }

// A camera whose own preview gives a new picture every 30 ms while somebody wants it
function ownCamera(more) {
  const seen = { opened: 0 }
  const s = source(
    (put, ended) => {
      seen.opened++
      const timer = setInterval(put, 30, {
        about: {},
        data: Buffer.from('own'),
        type: 'image/jpeg',
      })
      return () => {
        clearInterval(timer)
        ended()
      }
    },
    { idleMs: 200, waitMs: 60, retryMs: 0 },
  )
  return { ...s, ...more, seen }
}
async function views(t, { sources, answer, idleMs = 400, waitMs = 60, ...more } = {}) {
  const ai = await program(t, answer)
  const live = liveViews({
    sources: sources || { front: ownCamera(), rear: ownCamera(), lidar: ownCamera() },
    ai: (name, options) => aiCamera(name, ai.address, { ...quick, idleMs, waitMs, ...options }),
    wizard: () => 0,
    ...more,
  })
  t.after(() => live.close())
  const front = (watch = ['front'], after = 0) => live.next('front', after, { watch })
  return { ai, live, front }
}

test('the AI looks at a camera only while a screen wants it', async (t) => {
  const { ai, live, front } = await views(t)
  await live.next('front', 0)
  await live.next('front', 0, { watch: ['lidar', 'nothing', ''] })
  await delay(100)
  assert.deepEqual(ai.asked, [])
  const first = await front()
  assert.deepEqual([String(first.data), first.ai.front.why], ['own', 'The AI is starting.'])
  await until(() => ai.open.size === 1)
  // Field asks for one camera and sends nothing else
  assert.deepEqual(ai.asked, ['GET /live?camera=front'])
  // With the switch off, it lets go
  await until(async () => (await live.next('front', 0)) && !ai.open.size)
  assert.equal(ai.asked.length, 1)
})

test('the picture and the boxes belong together, and every screen gets them from one reader', async (t) => {
  const { ai, live, front } = await views(t)
  void front()
  await until(() => ai.open.size)
  ai.say({}, 'ai')
  await until(async () => String((await front()).data).endsWith('ai'))
  const { about, ai: says, age, n } = await front()
  assert.deepEqual(about, {
    boxes: [{ box: PERSON.box, name: 'person', more: 'no helmet', level: 'now' }],
  })
  assert.ok(age >= 190 && age < 400, String(age))
  assert.deepEqual(says.front.warnings, SEEN.warnings)
  assert.deepEqual([says.front.why, says.front.decision.text], ['', 'Wait'])
  assert.ok((await front(['front'], n)).n > n)
  // Another screen without the AI gets the same picture, and hears nothing of what the AI says
  const other = await live.next('front', 0)
  assert.deepEqual([String(other.data).endsWith('ai'), other.ai], [true, undefined])
})

test('the switch goes from one picture to the other without a gap', async (t) => {
  const own = ownCamera()
  const { ai, live, front } = await views(t, { sources: { front: own }, idleMs: 15000 })
  void front()
  await until(() => ai.open.size)
  ai.say({}, 'ai')
  // After a while, only the AI reads the camera
  await until(async () => (await front()) && !own.running())
  assert.equal(own.seen.opened, 1)
  // Nobody wants the AI any more. Its picture stays until the camera's own one is there.
  let after = 0
  let answer
  await until(async () => {
    answer = await live.next('front', after)
    assert.ok(answer.data, answer.waiting)
    after = answer.n
    return String(answer.data) === 'own'
  }, 8000)
  assert.equal(own.seen.opened, 2)
})

test('what the AI says ends with its picture, and a program that is gone is tried again', async (t) => {
  const { ai, front } = await views(t, { answer: (req, res) => res.flushHeaders() })
  void front()
  await until(() => ai.open.size)
  const now = async () => (await front()).ai.front
  // It is there, but has no picture yet
  ai.say({ age_ms: null, why: 'The AI is starting', boxes: [], warnings: [], decision: null })
  await until(async () => (await now()).why === 'The AI is starting')
  // A camera that can't see gives no new picture, and that is worth a warning
  const blind = { level: 'now', title: "Camera can't see" }
  ai.say({ age_ms: 9000, why: 'The picture is dark', boxes: [], warnings: [blind] })
  await until(async () => (await now()).warnings[0]?.title === blind.title)
  assert.equal((await now()).why, 'The picture is dark')
  ai.say({}, 'ai')
  await until(async () => (await now()).warnings.length === 1)
  ai.say({ decision: { text: 'Wait', sure: 0.5, age_ms: 25000 } }, 'ai')
  await until(async () => !(await now()).decision)
  // An old picture says nothing about now, also when the program goes on talking
  ai.say({ age_ms: 1600 }, 'ai')
  await until(async () => (await now()).why === 'The AI sees no new picture.')
  assert.deepEqual((await now()).warnings, [])
  ai.say({}, 'ai')
  await until(async () => !(await now()).why)
  const at = performance.now()
  ai.hush()
  await until(async () => (await now()).why === 'The AI sees no new picture.')
  assert.ok(performance.now() - at < 1700)
  assert.equal(ai.asked.length, 1)
  // After 3 seconds without a word, Field asks again
  await until(async () => (await front()) && ai.asked.length > 1, 4000)
  assert.equal(String((await front()).data), 'own')
  // Refused
  ai.answer = (req, res) => res.writeHead(503).end('busy')
  for (const res of ai.open) res.destroy()
  await until(async () => (await now()).why === 'The AI does not answer.')
  const before = ai.asked.length
  await until(async () => (await now()) && ai.asked.length > before + 1)
})

test('a camera that goes blind is a warning on the screen within a second or so', async (t) => {
  const { ai, live, front } = await views(t, {
    // It never gives a picture
    sources: { front: source((put, ended) => ended, { waitMs: 4000 }) },
    ...{ waitMs: 4000, idleMs: 15000 },
  })
  void front()
  await until(() => ai.open.size)
  ai.say({}, 'ai')
  await until(async () => String((await front()).data).endsWith('ai'))
  const at = performance.now()
  const why = 'No picture from the camera'
  ai.say({ age_ms: null, why, boxes: [], warnings: [{ level: 'now', title: 'Blind' }] })
  let { n } = await front()
  for (let said = []; !said.length;) {
    const answer = await live.next('front', n, { watch: ['front'] })
    n = answer.n || n
    said = answer.ai.front.warnings.filter((w) => w.title === 'Blind')
  }
  assert.ok(performance.now() - at < 1500, String(performance.now() - at))
})

test('nonsense from the program ends the connection and never reaches the screen', async (t) => {
  const { ai, front } = await views(t)
  const cases = {
    text: () => Buffer.from('a line of text that goes on for a while'),
    'a huge picture': () => {
      const sizes = Buffer.alloc(8)
      sizes.writeUInt32LE(2, 0)
      sizes.writeUInt32LE((1 << 20) + 1, 4)
      return sizes
    },
    'no JPEG': () => frame(SEEN, Buffer.from('<svg onload=alert(1)>')),
    null: () => frame(null),
  }
  const good = frame(SEEN)
  for (const [name, make] of Object.entries(cases)) {
    await until(async () => (await front()) && ai.open.size === 1)
    const [res] = ai.open
    // The first word on a connection doesn't count
    for (let i = 0; i < 2; i++) {
      res.write(good)
      await delay(40)
    }
    res.write(make())
    await until(() => !ai.open.has(res), 1000).catch(() => assert.fail(name))
  }
  assert.equal(String((await front()).data), 'own')
})

test('pictures that were held up on the way are not shown as live ones', async (t) => {
  const { ai, front } = await views(t)
  void front()
  await until(() => ai.open.size)
  ai.say({}, 'ai')
  await until(async () => String((await front()).data).endsWith('ai'))
  ai.hush()
  const end = performance.now() + 1700
  while (performance.now() < end) await front()
  const [res] = ai.open
  const got = []
  res.write(Buffer.concat(Array.from({ length: 13 }, () => frame(SEEN, jpeg('old')))))
  for (let i = 0; i < 10; i++) {
    const { data, ai: says } = await front()
    got.push(String(data).slice(-3), says.front.warnings.length)
  }
  assert.ok(!got.includes('old') && !got.includes(1), got.join())
  ai.say({}, 'new')
  await until(async () => String((await front()).data).endsWith('new'))
  assert.equal(ai.asked.length, 1)
})

test('only what the screen knows is passed on', () => {
  const about = readAbout({
    ...SEEN,
    secret: 'x',
    boxes: [
      PERSON,
      { ...PERSON, level: 'danger', name: 'a\u202Eb\n' + 'c'.repeat(100), more: {} },
      ...[[0, 0, 0, 1], [0, 0, 1.2, 1], ['0', 0, 1, 1], [0, 0, 1], null].map((box) => ({
        ...PERSON,
        box,
      })),
      null,
      ...Array(100).fill(PERSON),
    ],
    warnings: [
      { level: 'other', title: 'x' },
      { level: 'now' },
      ...Array(20).fill(SEEN.warnings[0]),
    ],
    decision: { text: 'Go', sure: 57, age_ms: 0 },
  })
  assert.deepEqual(about.boxes[1], {
    box: PERSON.box,
    name: 'ab' + 'c'.repeat(36),
    more: '',
    level: '',
  })
  assert.deepEqual([about.boxes.length, about.warnings.length, about.decision], [34, 6, null])
  assert.deepEqual([about.secret, readAbout({}).why], [undefined, 'The AI does not answer.'])
})

test('the AI lets go of a camera for a recording and while the robot walks', async (t) => {
  let busy = false
  let recorded = 0
  const own = ownCamera({ busy: () => busy })
  const { ai, live, front } = await views(t, { sources: { front: own }, wizard: () => recorded })
  await front()
  await until(() => ai.open.size)
  busy = true
  await until(() => !ai.open.size, 1000)
  assert.match((await front()).ai.front.why, /^The AI waits while the robot walks/)
  await delay(200)
  assert.equal(ai.asked.length, 1)
  busy = false
  await until(async () => (await front()) && ai.open.size)
  // The Wizard records, and nobody has said yes to a live picture
  recorded = 1
  await until(() => !ai.open.size, 1000)
  const asks = await live.next('front', 0, { watch: ['front'], controls: true })
  assert.deepEqual([asks.ask, asks.ai.front.warnings], [true, []])
  recorded = 0
  await until(async () => (await front()) && ai.open.size)
  await live.release(['front'])
  assert.deepEqual([ai.open.size, own.running()], [0, false])
  await front()
  await delay(200)
  assert.equal(ai.open.size, 0)
})

test('what the AI says travels with every live answer, in any language', async (t) => {
  const { ai, live } = await views(t, { sources: { front: ownCamera(), lidar: ownCamera() } })
  const field = createField({
    ...{ practice: true, connect: practiceDriver },
    store: { read: () => null, write: () => {} },
  })
  const server = serveField({ host: '127.0.0.1', port: 0, field, live })
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  assert.deepEqual((await (await fetch(url + '/status')).json()).live.ai, true)
  const ask = async (query) => {
    const answer = await fetch(url + '/live?' + query)
    await answer.arrayBuffer()
    return JSON.parse(answer.headers.get('x-live'))
  }
  assert.equal((await ask('view=front')).ai, undefined)
  await ask('view=lidar&ai=front')
  await until(() => ai.open.size)
  const title = 'Orang dekat · 有人 "靠近"\r\nX: 1'
  ai.say({ warnings: [{ level: 'now', title, more: null }] }, 'ai')
  let said
  await until(async () => (said = (await ask('view=lidar&ai=front,rear')).ai).front.warnings.length)
  assert.deepEqual(Object.keys(said), ['front'])
  assert.deepEqual(said.front.warnings, [
    { level: 'now', title: 'Orang dekat · 有人 "靠近"X: 1', more: '' },
  ])
})
