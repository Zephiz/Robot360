import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { liveViews, readFrames, source } from '../field/live.mjs'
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
// Enough of a JPEG for what Field looks at. The browser check uses real ones.
function jpeg(text, [width, height] = [800, 600]) {
  const size = Buffer.from('ffc0000b08000000000101110000', 'hex').subarray(0, 13)
  size.writeUInt16BE(height, 5)
  size.writeUInt16BE(width, 7)
  const [start, end] = ['ffd8ffe000047878', 'ffd9'].map((h) => Buffer.from(h, 'hex'))
  return Buffer.concat([start, size, Buffer.from(text), end])
}
// A browser reads past `part` and sees 16000 x 16000. Who takes what follows it as a length lands on a small size.
function trick(part) {
  const small = jpeg('', [8, 8]).subarray(8)
  const huge = jpeg('', [16000, 16000])
  const picture = Buffer.concat([
    huge.subarray(0, 8),
    Buffer.from(part, 'hex'),
    huge.subarray(8),
    Buffer.alloc(70000, 'x'),
  ])
  small.copy(picture, 10 + picture.readUInt16BE(10))
  Buffer.from('ffd9', 'hex').copy(picture, picture.length - 2)
  return picture
}
const shows = (answer, text) => String(answer.data).includes(text)
function frame(about, data = Buffer.alloc(0)) {
  const head = Buffer.from(typeof about === 'string' ? about : JSON.stringify(about))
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
  seen.clock = () => ({ name: 'one', clock_ms: Math.round(performance.now()) })
  seen.say = (about, text) => {
    clearInterval(talk)
    talk = setInterval(() => {
      const data = text && jpeg(text)
      for (const res of open) res.write(frame({ ...SEEN, ...seen.clock(), ...about }, data))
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
const quick = { retryMs: 50, letGoMs: 20, againMs: 50 }

// A camera whose own preview gives a new picture every 30 ms while somebody wants it
function ownCamera({ idleMs = 200, blocked, ...more } = {}) {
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
    { idleMs, waitMs: 60, retryMs: 0, blocked },
  )
  return { ...s, ...more, seen }
}
async function views(
  t,
  { sources, answer, idleMs = 400, waitMs = 60, startsMs = 300, lateMs, ...more } = {},
) {
  const ai = await program(t, answer)
  const live = liveViews({
    sources: sources || { front: ownCamera(), rear: ownCamera(), lidar: ownCamera() },
    ai: (name, options) =>
      aiCamera(name, ai.address, { ...quick, idleMs, waitMs, ...options, startsMs, lateMs }),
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
  await until(async () => shows(await front(), 'ai'))
  const { about, ai: says, age, n } = await front()
  assert.deepEqual(about, {
    boxes: [{ box: PERSON.box, name: 'person', more: 'no helmet', level: 'now' }],
  })
  assert.ok(age >= 190 && age < 400, String(age))
  assert.deepEqual(says.front.warnings, [{ ...SEEN.warnings[0], near: true }])
  assert.deepEqual([says.front.why, says.front.decision.text], ['', 'Wait'])
  assert.ok((await front(['front'], n)).n > n)
  // Another screen without the AI gets the same picture, and hears nothing of what the AI says
  const other = await live.next('front', 0)
  assert.deepEqual([shows(other, 'ai'), other.ai], [true, undefined])
})

test('the switch goes from one picture to the other without a gap', async (t) => {
  const own = ownCamera()
  const { ai, live, front } = await views(t, { sources: { front: own }, idleMs: 15000 })
  void front()
  await until(() => ai.open.size)
  // The AI has the camera for itself, and nobody else reads it
  ai.say({}, 'ai')
  await until(async () => shows(await front(), 'ai'))
  assert.equal(own.seen.opened, 0)
  // Nobody wants the AI any more. Its picture stays until the camera's own one is there.
  let after = 0
  let answer
  await until(async () => {
    answer = await live.next('front', after)
    assert.ok(answer.data, answer.waiting)
    after = answer.n
    return String(answer.data) === 'own'
  }, 8000)
  assert.equal(own.seen.opened, 1)
})

test("the camera's own preview shows the picture while the AI has none, and ends soon after", async (t) => {
  const own = ownCamera({ idleMs: 60000 })
  const { ai, front } = await views(t, { sources: { front: own } })
  const began = performance.now()
  ai.say({ age_ms: null, why: 'The AI is starting', boxes: [], warnings: [], decision: null })
  await until(async () => String((await front()).data) === 'own')
  assert.ok(performance.now() - began > 250)
  ai.say({}, 'ai')
  await until(async () => shows(await front(), 'ai'))
  const first = performance.now()
  await until(async () => (await front()) && !own.running())
  const took = performance.now() - first
  assert.ok(took > 1500 && took < 2600, String(took))
  // A picture now and then is not steady, so the camera isn't given up and opened again each time
  const { opened } = own.seen
  ai.say({ age_ms: null, why: 'No camera picture', boxes: [] })
  await until(async () => (await front()) && own.running(), 4000)
  for (let i = 0; i < 3; i++) {
    for (const res of ai.open) res.write(frame({ ...SEEN, ...ai.clock() }, jpeg('ai')))
    await until(async () => shows(await front(), 'ai'))
    for (const end = performance.now() + 1500; performance.now() < end; await delay(20))
      await front()
  }
  assert.deepEqual([own.running(), own.seen.opened], [true, opened + 1])
  // When the AI is gone, there is no waiting for it
  ai.hush()
  for (const res of ai.open) res.destroy()
  await until(async () => String((await front()).data) === 'own', 500)
})

test('the AI lets go of a camera soon after the last screen was closed', async (t) => {
  const { ai, live } = await views(t, { idleMs: 15000, waitMs: 4000 })
  const [first, last] = [new AbortController(), new AbortController()]
  // Both screens show only the LiDAR, and one of them still asks
  const ask = async ({ signal }) => {
    for (let after = 0; !signal.aborted;)
      after = (await live.next('lidar', after, { watch: ['rear'], gone: signal }))?.n || after
  }
  const screens = [ask(first), ask(last)]
  await until(() => ai.open.size)
  first.abort()
  await delay(3200)
  assert.equal(ai.open.size, 1)
  last.abort()
  await Promise.all(screens)
  await until(() => !ai.open.size, 3200)
})

test('the AI ends within three seconds of the last screen that switched it off', async (t) => {
  const { ai, live } = await views(t, { idleMs: 15000 })
  const [one, other] = [{}, {}]
  const ask = (device, no, watch = ['front']) =>
    live.next('front', 0, { watch, device, page: 'p', no })
  await until(async () => (await ask(one, 1)) && ai.open.size)
  ai.say({}, 'ai')
  await ask(other, 1)
  // Nobody can speak for a page of another device, and one screen that asks seldom keeps it
  for (let i = 2; i < 12; i++, await delay(300)) {
    live.leave(['front'], ['front', 'nothing'], { device: other, page: 'p', no: i })
    live.leave(['front'], ['front'], { device: one, page: 'q', no: i })
  }
  assert.equal(ai.open.size, 1)
  await ask(one, 7)
  // Its last question came to its end, so nothing else tells that it was the last one. One that hung on its way arrives
  // after that, and doesn't switch the AI on again. Neither does one that is still open.
  const began = performance.now()
  live.leave([], ['front'], { device: one, page: 'p', no: 9 })
  const late = await ask(one, 8)
  assert.equal(late.ai, undefined)
  await until(async () => (await ask(one, 10, [])) && !ai.open.size, 3200)
  assert.ok(performance.now() - began > 1000)
  assert.equal(ai.asked.length, 1)
  await until(async () => (await ask(one, 11)) && ai.open.size)
})

test('a question that is still open when its page leaves keeps nothing', async (t) => {
  // The end of a connection can take long to arrive
  const never = source((put, ended) => ended, { idleMs: 15000, waitMs: 9000 })
  const { ai, live } = await views(t, { sources: { front: never }, idleMs: 15000, waitMs: 9000 })
  void live.next('front', 0, { watch: ['front'], page: 'p', no: 1 })
  await until(() => ai.open.size)
  live.leave(['front'], ['front'], { page: 'p', no: 2 })
  await until(() => !ai.open.size && !never.running(), 3200)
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
  const blind = { level: 'now', title: "Camera can't see", more: 'The picture is dark' }
  ai.say({ age_ms: 9000, why: 'The picture is dark', boxes: [], warnings: [blind] })
  await until(async () => (await now()).warnings.length)
  assert.deepEqual(
    (await now()).warnings.map((w) => w.title),
    ['Not checking. The picture is dark.'],
  )
  assert.equal((await now()).why, 'The picture is dark')
  ai.say({}, 'ai')
  await until(async () => (await now()).warnings.length === 1)
  ai.say({ decision: { text: 'Wait', sure: 0.5, age_ms: 25000 } }, 'ai')
  await until(async () => !(await now()).decision)
  // An old picture says nothing about now, also when the program goes on talking
  ai.say({ age_ms: 1600 }, 'ai')
  await until(async () => (await now()).why === 'No new picture.')
  assert.deepEqual((await now()).warnings, [])
  ai.say({}, 'ai')
  await until(async () => !(await now()).why)
  const at = performance.now()
  ai.hush()
  await until(async () => (await now()).why === 'No new picture.')
  assert.ok(performance.now() - at < 1700)
  assert.equal(ai.asked.length, 1)
  // After 3 seconds without a word, Field asks again
  await until(async () => (await front()) && ai.asked.length > 1, 4000)
  assert.equal(String((await front()).data), 'own')
  // Refused
  ai.answer = (req, res) => res.writeHead(503).end('busy')
  for (const res of ai.open) res.destroy()
  await until(async () => (await now()).why === 'No answer from the AI.')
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
  await until(async () => shows(await front(), 'ai'))
  const at = performance.now()
  const why = 'No camera picture'
  ai.say({
    age_ms: null,
    why,
    boxes: [],
    warnings: [{ level: 'now', title: "Front camera can't see" }],
  })
  let { n } = await front()
  for (let said = []; !said.length;) {
    const answer = await live.next('front', n, { watch: ['front'] })
    n = answer.n || n
    said = answer.ai.front.warnings.filter((w) => w.title === `Not checking. ${why}.`)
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
    // Small, but it would take gigabytes of memory on every screen
    'a small file with a huge picture': () => frame(SEEN, jpeg('', [16000, 16000])),
    ...Object.fromEntries(
      ['ff01', 'ffd0', 'ff', 'ff00'].map((part) => [
        'a hidden size behind ' + part,
        () => frame(SEEN, trick(part)),
      ]),
    ),
    'a picture without a size': () => frame(SEEN, Buffer.from('ffd8ffe0000478ffffd9', 'hex')),
    'half a picture': () => frame(SEEN, jpeg('x').subarray(0, -2)),
    'too many frames': () => Buffer.concat(Array(40).fill(good)),
    null: () => frame(null),
  }
  const good = frame(SEEN)
  for (const [name, make] of Object.entries(cases)) {
    await until(async () => (await front()) && ai.open.size === 1)
    const [res] = ai.open
    res.write(good)
    await delay(40)
    res.write(make())
    await until(async () => (await front()) && !ai.open.has(res), 1000).catch(() =>
      assert.fail(name),
    )
  }
  assert.equal((await front()).ai.front.why, 'Unreadable AI answer.')
  await until(async () => String((await front()).data) === 'own')
})

test('a frame in very small pieces takes no more memory than it is long', () => {
  const got = []
  const read = readFrames((about, data) => got.push([about.n, String(data)]))
  const text = 'x'.repeat(200000)
  const all = Buffer.concat([1, 2].map((n) => frame({ n }, Buffer.from(text))))
  globalThis.gc?.()
  const before = process.memoryUsage()
  for (let i = 0; i < all.length; i++) read(Buffer.from(all.subarray(i, i + 1)))
  const after = process.memoryUsage()
  assert.deepEqual(got, [
    [1, text],
    [2, text],
  ])
  assert.ok(after.external - before.external < 30e6, String(after.external - before.external))
  // And all at once, together with the beginning of the next one
  got.length = 0
  read(Buffer.concat([all, all.subarray(0, 5)]))
  read(all.subarray(5))
  assert.deepEqual(
    got.map(([n]) => n),
    [1, 2, 1, 2],
  )
})

test('what was held up on the way counts as old as it is', async (t) => {
  const { ai, front } = await views(t)
  void front()
  await until(() => ai.open.size)
  ai.say({}, 'ai')
  await until(async () => shows(await front(), 'ai'))
  ai.hush()
  // What it said in the last two seconds arrives all at once, and then more slowly than it was said
  const late = Array.from({ length: 17 }, (_, i) =>
    frame({ ...SEEN, ...ai.clock(), clock_ms: ai.clock().clock_ms + 200 * i }, jpeg('old')),
  )
  const end = performance.now() + 2000
  while (performance.now() < end) await front()
  const [res] = ai.open
  const said = []
  for (const [i, part] of late.entries()) {
    res.write(part)
    if (i > 1) await delay(i < 10 ? 60 : 200)
    said.push((await front()).ai.front)
  }
  // Two seconds late in the beginning, and still more than half a second in the end
  assert.deepEqual([...new Set(said.slice(0, 3).map((s) => s.why))], ['No new picture.'])
  const { age, decision } = said.at(-1)
  assert.ok(age > 650 && age < 1500, String(age))
  assert.ok(decision.age > 4200 + 450, String(decision.age))
  ai.say({}, 'new')
  await until(async () => {
    const answer = await front()
    return shows(answer, 'new') && answer.age < 300
  })
  assert.equal(ai.asked.length, 1)
})

test("a wrong clock of the program doesn't hide its words for long", async (t) => {
  const { ai, front } = await views(t, { lateMs: 600 })
  void front()
  await until(() => ai.open.size)
  const now = async () => (await front()).ai.front
  ai.say({}, 'ai')
  await until(async () => (await now()).why === '')
  // A time without an end counts as none
  const endless = JSON.stringify({ ...SEEN, clock_ms: 0 }).replace(
    '"clock_ms":0',
    '"clock_ms":1e999',
  )
  for (const res of ai.open) res.write(frame(endless))
  await delay(100)
  assert.equal((await now()).why, '')
  // A minute too high for a moment, so that everything after it looks a minute late
  const { clock } = ai
  ai.clock = () => ({ ...clock(), clock_ms: clock().clock_ms + 60000 })
  ai.say({}, 'ai')
  await delay(100)
  ai.clock = clock
  ai.say({}, 'ai')
  await until(async () => (await now()).why === 'No new picture.')
  await until(async () => (await now()).why === '', 3000)
  assert.equal(ai.asked.length, 2)
})

test('a connection that was slow from its first word on says nothing about now', async (t) => {
  // Headers and frames all come 2.6 s after they were sent
  const answer = (req, res) => setTimeout(() => res.flushHeaders(), 2600)
  const { ai, front } = await views(t, { answer, lateMs: 600, idleMs: 5000 })
  void front()
  await until(() => ai.open.size)
  const now = async () => (await front()).ai.front
  await delay(2650)
  ai.say({}, 'ai')
  await until(async () => (await now()).why === 'No new picture.')
  const why = new Set()
  for (const end = performance.now() + 400; performance.now() < end;) why.add((await now()).why)
  assert.deepEqual([...why], ['No new picture.'])
  // Field tries again after a while, and the way is short then
  ai.answer = (req, res) => res.flushHeaders()
  await until(async () => (await now()).why === '')
  assert.equal(ai.asked.length, 2)
})

test('a row does not jump while the pictures are nearly too old', async (t) => {
  const { ai, front } = await views(t)
  void front()
  await until(() => ai.open.size)
  const now = async () => (await front()).ai.front
  // The words that the row showed one after the other in this time
  async function shown(ms, says) {
    const all = []
    for (const end = performance.now() + ms; performance.now() < end; await delay(20)) {
      says()
      const { why } = await now()
      if (why !== all.at(-1)) all.push(why)
    }
    return all
  }
  ai.say({}, 'ai')
  await until(async () => (await now()).why === '')
  let i = 0
  const swings = () => i++ % 10 || ai.say({ age_ms: i % 20 < 10 ? 1650 : 1250 }, 'ai')
  assert.deepEqual(await shown(1800, swings), ['', 'No new picture.'])
  // It comes back once the pictures were new for a second. A warning, or a camera that can't see, is told at once.
  ai.say({ warnings: [] }, 'ai')
  const at = performance.now()
  await until(async () => (await now()).age < 1500)
  ai.say({}, 'ai')
  await until(async () => (await now()).warnings.length, 300)
  await until(async () => (await now()).why === '')
  assert.ok(performance.now() - at > 900)
  ai.say({ age_ms: 1650 }, 'ai')
  await until(async () => (await now()).why === 'No new picture.')
  ai.say({ age_ms: null, why: 'The picture is dark', boxes: [] })
  await until(async () => (await now()).why === 'The picture is dark', 500)
})

test('no decision but "Wait" comes from before somebody was close, on any screen', async (t) => {
  const { ai, live } = await views(t, { idleMs: 5000 })
  const both = async () => {
    const { ai: says } = await live.next('lidar', 0, { watch: ['front', 'rear'] })
    return [says.front.decision?.text, says.rear.decision?.text]
  }
  const go = (age_ms) =>
    ai.say({ warnings: [], decision: { text: 'Go on', sure: 0.7, age_ms } }, 'ai')
  await both()
  await until(() => ai.open.size === 2)
  // Nobody knows what was there before Field asked
  go(5000)
  await delay(300)
  assert.deepEqual(await both(), [undefined, undefined])
  go(20)
  await until(async () => String(await both()) === 'Go on,Go on')
  // Close in one camera counts for both, also for a yellow warning that no screen has heard of
  const [front] = ai.open
  ai.hush()
  const warnings = [{ level: 'look', title: 'Person close on the left' }]
  front.write(frame({ ...SEEN, ...ai.clock(), warnings, decision: null }))
  await delay(300)
  go(700)
  await delay(200)
  assert.deepEqual(await both(), [undefined, undefined])
  ai.say({ warnings: [], decision: { text: 'Wait', sure: 0.7, age_ms: 9000 } }, 'ai')
  await until(async () => String(await both()) === 'Wait,Wait')
  go(20)
  await until(async () => String(await both()) === 'Go on,Go on')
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
  assert.deepEqual([about.secret, readAbout({}).why], [undefined, 'No answer from the AI.'])
})

test('somebody close in front is said also when the view is partly covered', () => {
  const person = { level: 'now', title: 'Person close in front', more: '1 close, 1 in view' }
  const dog = { level: 'look', title: 'Dog in view', more: 'Close' }
  const why = 'View is partly covered'
  const part = { level: 'look', title: 'Check the front camera', more: why }
  const titles = (about) => readAbout(about).warnings.map((w) => [w.level, w.title, w.near])
  // The program names the red ones first
  assert.deepEqual(titles({ why, warnings: [person, part, dog] }), [
    ['now', 'Person close in front', true],
    ['look', 'Not checking. View is partly covered.', false],
    ['look', 'Dog in view, close', true],
  ])
  const left = { level: 'look', title: 'Person close on the left', more: '1 in view' }
  assert.deepEqual(titles({ why, warnings: [part, left] }), [
    ['look', 'Not checking. View is partly covered.', false],
    ['look', 'Person close on the left', true],
  ])
  const dark = { level: 'now', title: "Front camera can't see", more: 'Picture is too dark' }
  assert.deepEqual(titles({ why: dark.more, warnings: [dark, person] }), [
    ['now', 'Not checking. Picture is too dark.', true],
    ['now', 'Person close in front', true],
  ])
  // The number of seconds in a reason can be a different one in the warning
  const late = { level: 'now', title: "Front camera can't see", more: 'Picture is 3 s late' }
  assert.deepEqual(titles({ why: 'Picture is 4 s late', warnings: [late] }), [
    ['now', 'Not checking. Picture is 4 s late.', true],
  ])
  assert.deepEqual(titles({ why, warnings: [] }), [])
  // The reason comes a second before its warning
  assert.deepEqual(titles({ why, warnings: [person, dog] }), [
    ['now', 'Person close in front', true],
    ['look', 'Dog in view, close', true],
  ])
})

test('the AI goes on in a walk and beside every recording until its button is pressed', async (t) => {
  let walks = ''
  let wizard = 0
  let recorded = false
  const own = ownCamera({ blocked: () => walks, recorded: () => recorded })
  const { ai, live } = await views(t, {
    sources: { front: own, rear: ownCamera() },
    ...{ wizard: () => wizard, idleMs: 8000, steadyMs: 100 },
  })
  ai.say({}, 'ai')
  const ask = async (no, watch = ['front', 'rear']) => {
    const answer = await live.next('front', 0, { watch, no })
    return [
      answer.data && String(answer.data).replace(/.*?(own|ai).*/s, '$1'),
      answer.ai?.front.why,
    ]
  }
  const isOn = async (no) => {
    await until(async () => (await ask(no)).join() === 'ai,' && ai.open.size === 2)
    await until(() => !own.running())
    const { length } = ai.asked
    for (let i = 0; i < 5; i++, await delay(100)) assert.deepEqual(await ask(no), ['ai', ''])
    assert.deepEqual([ai.asked.length, own.running(), live.aiOn()], [length, false, true])
  }
  await isOn(1)
  walks = 'It walks.'
  await isOn(2)
  // Pressed in the middle of the walk, it ends, and pressed again it begins
  live.leave([], ['front', 'rear'], { no: 3 })
  await until(() => !ai.open.size)
  assert.deepEqual([(await live.next('front', 0)).waiting, live.aiOn()], ['It walks.', false])
  await isOn(4)
  walks = ''
  // Field records the camera, and then the Wizard does. Nobody is asked for a picture that is there anyway.
  recorded = true
  const connections = ai.asked.length
  await live.release(['front'])
  await isOn(5)
  recorded = false
  wizard = 1
  await isOn(6)
  assert.equal(ai.asked.length, connections)
  // The AI was no yes to a second reader of Field's own
  live.leave([], ['front', 'rear'], { no: 7 })
  const { waiting, ask: asks } = await live.next('front', 0, { controls: true })
  assert.match(waiting, /The Wizard is recording/)
  assert.deepEqual([asks, own.running()], [true, false])
  await isOn(8)
})

test('Field lets go of a camera for every recording, while the AI stays', async (t) => {
  let wizard = 0
  // Its own preview still runs beside the AI, as in the first seconds after the tap
  const own = ownCamera({ idleMs: 5000 })
  const { ai, live, front } = await views(t, {
    ...{ sources: { front: own }, wizard: () => wizard, steadyMs: 60000 },
  })
  ai.say({}, 'ai')
  await live.next('front', 0)
  await until(async () => shows(await front(), 'ai'))
  assert.equal(own.running(), true)
  wizard = 1
  assert.ok(shows(await front(), 'ai'))
  await until(() => !own.running(), 300)
  wizard = 0
  own.keep()
  await until(() => own.running())
  // A recording of Field says so before it takes the camera
  await live.release(['front'])
  assert.deepEqual([own.running(), ai.open.size, ai.asked.length], [false, 1, 1])
})

test('the AI goes on by itself when a screen is back after a break', async (t) => {
  const { ai, front } = await views(t, { idleMs: 300 })
  ai.say({}, 'ai')
  for (let i = 0; i < 2; i++) {
    await until(async () => shows(await front(), 'ai'))
    // As with a locked phone
    await until(() => !ai.open.size)
  }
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
  assert.deepEqual((await (await fetch(url + '/status')).json()).live.ai, ['front'])
  const ask = async (query) => {
    const answer = await fetch(url + '/live?' + query)
    await answer.arrayBuffer()
    return JSON.parse(answer.headers.get('x-live'))
  }
  assert.equal((await ask('view=front')).ai, undefined)
  const first = await ask('view=lidar&ai=front&by=me&no=1')
  assert.equal(first.ai.front.why, 'The AI is starting.')
  await until(() => ai.open.size)
  assert.equal((await (await fetch(url + '/status')).json()).live.aiOn, true)
  const title = 'Orang dekat · 有人 "靠近"\r\nX: 1'
  ai.say({ warnings: [{ level: 'now', title, more: null }] }, 'ai')
  let said
  await until(async () => (said = (await ask('view=lidar&ai=front,rear')).ai).front.warnings.length)
  assert.deepEqual(Object.keys(said), ['front'])
  assert.deepEqual(said.front.warnings, [
    { level: 'now', title: 'Orang dekat · 有人 "靠近"X: 1', more: '', near: true },
  ])
})
