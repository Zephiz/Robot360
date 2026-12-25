import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createServer as tcp } from 'node:net'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { aiFrom, aiWatch, noAi, slowLimitMs } from '../field/ai.mjs'
import { GAIT, NAV_MODE, POINT_KIND, practiceNavClient, SPEED } from '../field/nav.mjs'
import { createRouteRunner } from '../field/routes.mjs'

const MAP = 'yard-20261222-100000'
const open = new AbortController().signal
let picture = 1000
const says = (answer, more) =>
  JSON.stringify({ answer, name: 'k3f9x2ab', picture: ++picture, age_ms: 180, ...more })

// Stands in for the AI. `reply` is a text to send, or a function that gets the response.
async function standIn(t) {
  const it = { reply: '', asked: 0, open: 0, most: 0 }
  const server = createServer((req, res) => {
    it.asked++
    it.most = Math.max(it.most, ++it.open)
    res.on('close', () => it.open--)
    it.request = req
    const reply = it.reply instanceof Array ? (it.reply.shift() ?? '') : it.reply
    if (typeof reply === 'function') reply(res)
    else res.end(reply)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  it.address = '127.0.0.1:' + server.address().port
  return it
}

test('Field uses an answer of the AI only when it is right in every way', async (t) => {
  const ai = await standIn(t)
  const ask = async (reply) => {
    ai.reply = reply
    const { answer, slow } = await aiWatch(ai.address)()(open)
    return answer + (slow ? ' slow' : '')
  }
  assert.equal(await ask(says('slower')), 'slower slow')
  assert.equal(await ask(says('wait')), 'wait slow')
  assert.equal(await ask(says('clear')), 'clear')
  assert.equal(await ask(says('none')), 'none')
  assert.equal(ai.request.url, '/ask')
  assert.equal(ai.request.headers['accept-encoding'], 'identity')
  const bad = {
    empty: '',
    'no JSON': 'slower',
    null: 'null',
    list: '["slower"]',
    'cut off': says('slower').slice(0, -1),
    'other word': says('faster'),
    'capital letter': says('Slower'),
    'list as answer': says(['slower']),
    'old picture': says('slower', { age_ms: 1000 }),
    'picture from the future': says('slower', { age_ms: -1 }),
    'age as text': says('slower', { age_ms: '180' }),
    'no age': says('slower', { age_ms: undefined }),
    'endless age': says('slower').replace('180', '1e999'),
    'no picture': says('slower', { picture: undefined }),
    'half a picture': says('slower', { picture: 1.5 }),
    'huge picture': says('slower', { picture: 2 ** 60 }),
    'no name': says('slower', { name: undefined }),
    'short name': says('slower', { name: 'k3f9' }),
    'odd name': says('slower', { name: 'k3f9x2ab\n' }),
    'too long': says('slower', { more: 'x'.repeat(1024) }),
    'without an end': (res) => {
      const more = setInterval(() => res.write('x'.repeat(500)), 1)
      res.on('close', () => clearInterval(more))
    },
    'endless hints': (res) => {
      const more = setInterval(() => res.writeContinue(), 1)
      res.on('close', () => clearInterval(more))
    },
    'long header': (res) => {
      res.setHeader('More', 'x'.repeat(2000))
      res.end(says('slower'))
    },
    'error page': (res) => res.writeHead(500).end(says('slower')),
    'another code': (res) => res.writeHead(206).end(says('slower')),
    redirect: (res) => res.writeHead(302, { Location: '/ask' }).end(says('slower')),
    compressed: (res) =>
      res.writeHead(200, { 'Content-Encoding': 'gzip' }).end(gzipSync(says('slower'))),
    'cut connection': (res) => {
      res.writeHead(200, { 'Content-Length': 500 })
      res.write(says('slower'))
      setTimeout(() => res.destroy(), 20)
    },
  }
  for (const [name, reply] of Object.entries(bad)) assert.equal(await ask(reply), '', name)
})

const nothing = { answer: '', old: false, slow: false }

test('a question to the AI ends after 0.3 seconds', async (t) => {
  const ai = await standIn(t)
  const ask = aiWatch(ai.address)()
  const took = async (from) => {
    const before = performance.now()
    assert.deepEqual(await ask(from), nothing)
    return performance.now() - before
  }
  const near = (ms) => assert.ok(ms > 290 && ms < 450, `${ms} ms`)
  ai.reply = () => {}
  near(await took(open))
  // One letter at a time
  ai.reply = (res) => {
    const left = [...says('slower')]
    const next = setInterval(() => (left.length ? res.write(left.shift()) : res.end()), 20)
    res.on('close', () => clearInterval(next))
  }
  near(await took(open))
  // A computer that takes the connection and never says a word
  const mute = tcp(() => {}).listen(0, '127.0.0.1')
  await once(mute, 'listening')
  t.after(() => mute.close())
  const before = performance.now()
  await aiWatch('127.0.0.1:' + mute.address().port)()(open)
  near(performance.now() - before)

  ai.reply = () => {}
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 50)
  assert.ok((await took(stop.signal)) < 200)
  assert.ok((await took(stop.signal)) < 50)
  assert.deepEqual(await aiWatch('127.0.0.1:1')()(open), nothing)
})

test('the same picture counts once, and a new name starts again', async (t) => {
  const ai = await standIn(t)
  const watch = aiWatch(ai.address, { slowMs: 60 })
  const ask = watch()
  const answer = async (picture, name = 'k3f9x2ab', who = ask) => {
    ai.reply = says('slower', { picture, name })
    return who(open)
  }
  const slower = { answer: 'slower', old: false, slow: true }
  assert.deepEqual(await answer(7), slower)
  assert.deepEqual(await answer(7), { answer: '', old: true, slow: true })
  await delay(70)
  assert.deepEqual(await answer(7), { answer: '', old: true, slow: false })
  assert.deepEqual(await answer(6), { answer: '', old: true, slow: false })
  assert.deepEqual(await answer(8), slower)
  assert.deepEqual(await answer(1, 'after-a-restart'), slower)
  assert.deepEqual(await answer(1, 'after-a-restart', watch()), slower)
})

test('only an address and a port can be set for the AI', () => {
  const bad = ['http://10.21.31.104:8091', 'ai:8091', '10.21.31.104', '10.21.31.104:8091 # GOS']
  for (const port of ['0', '70000', '80.5', '1e3', ' 80']) bad.push('10.21.31.104:' + port)
  for (const address of bad) {
    assert.throws(() => aiWatch(address), /IPv4 address, a colon and a port/)
    // Field starts all the same and says why the AI stays off
    const { watch, off } = aiFrom(address)
    assert.equal(watch, undefined)
    assert.match(off, /^The AI stays off\./)
  }
  for (const none of [undefined, '', 'off', '0']) assert.equal(aiFrom(none), null)
  assert.equal(typeof aiFrom('10.21.31.104:8091').watch, 'function')
})

test('the AI gets no say on stairs, at a Charge point or at low speed', () => {
  const route = (defaults, kind = POINT_KIND.TRANSITION) => ({ points: [{ kind }], defaults })
  assert.equal(noAi(route({ speed: SPEED.NORMAL })), '')
  assert.equal(noAi(route({ speed: SPEED.HIGH })), '')
  assert.match(noAi(route({ gait: GAIT.STAIR })), /stairs/)
  assert.match(noAi(route({}, POINT_KIND.CHARGE)), /Charge/)
  assert.match(noAi(route({ speed: SPEED.LOW })), /low speed/)
  assert.match(noAi(route({ navMode: NAV_MODE.AUTO })), /low speed/)
})

test('a long way at low speed gets more time, up to 10 minutes', () => {
  assert.equal(slowLimitMs(5), 180000)
  assert.equal(slowLimitMs(60), 360000)
  assert.equal(slowLimitMs(5000), 600000)
})

const line = [1, 2, 3, 4].map((x) => ({ x, y: 0 }))

function env(t, ai, { defaults = {}, points = line, slowMs, speed = 20 } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-ai-')))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const dirs = {}
  for (const name of ['maps', 'tracks', 'cameras']) mkdirSync((dirs[name] = join(root, name)))
  mkdirSync(join(dirs.maps, MAP))
  writeFileSync(join(dirs.maps, MAP, 'occ_grid.yaml'), 'resolution: 0.05\norigin: [0, 0, 0]\n')
  symlinkSync(join(dirs.maps, MAP), join(dirs.maps, 'active'), 'junction')
  const nav = practiceNavClient({ speedMps: speed, tickMs: 5 })
  t.after(() => nav.close())
  // Everything that Field tells the robot to do, in order
  const sent = []
  for (const name of ['issuePoint', 'cancelTask', 'softStop']) {
    const real = nav[name]
    nav[name] = (...args) => {
      sent.push(name === 'issuePoint' ? { ...args[0], ms: args[2].timeoutMs } : name)
      return real(...args)
    }
  }
  const watch = ai && aiWatch(ai.address, { slowMs })
  const runner = createRouteRunner({
    ...{ configDir: join(root, 'config'), dirs, nav, pollMs: 20, restMs: 30 },
    ai: watch && { watch },
  })
  const route = runner.saveRoute({ name: 'Yard', map: MAP, points, defaults })
  return { runner, route, nav, sent }
}
const yes = { confirmed: true, ai: true }
const speeds = (sent) => sent.map((p) => p.speed)
const { NORMAL, LOW, HIGH } = SPEED

test('the AI slows the next points only, and the planned speed comes back', async (t) => {
  for (const speed of [NORMAL, HIGH]) {
    const ai = await standIn(t)
    ai.reply = [says('none'), says('slower'), '', '']
    const e = env(t, ai, { defaults: { speed }, slowMs: 100, speed: 5 })
    await e.runner.startRoute(e.route.id, yes)
    await e.runner.settled()
    const { run } = await e.runner.overview()
    assert.equal(run.status, 'completed')
    // The third point comes more than 0.1 seconds after the request
    assert.deepEqual(speeds(e.sent), [speed, LOW, speed, speed])
    assert.deepEqual(
      e.sent.map((p) => p.ms),
      [undefined, 180000, undefined, undefined],
    )
    const log = run.log.map((l) => l.text)
    assert.equal(log.filter((l) => l.includes('asked to go slower')).length, 1)
    assert.equal(log.filter((l) => l.includes('did not answer')).length, 1)
    assert.equal(ai.most, 1)
  }
})

test('the time for a slow leg counts from where the robot stands', async (t) => {
  const ai = await standIn(t)
  ai.reply = (res) => res.end(says('slower'))
  const points = [
    { x: 50, y: 0 },
    { x: 50, y: 5 },
  ]
  const e = env(t, ai, { points, speed: 1000 })
  await e.nav.initLocation({ x: -10, y: 0 })
  await e.runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await e.runner.settled()
  assert.deepEqual(
    e.sent.map((p) => p.ms),
    [360000, 180000],
  )
})

test('without the tick, or without an AI, Field sends the same points and asks nothing', async (t) => {
  const ai = await standIn(t)
  ai.reply = () => {}
  const plain = env(t, null)
  await plain.runner.startRoute(plain.route.id, { confirmed: true })
  await plain.runner.settled()
  for (const [there, tick] of [
    [ai, undefined],
    [ai, false],
    [ai, 1],
    [ai, 'true'],
    [null, true],
  ]) {
    const e = env(t, there)
    await e.runner.startRoute(e.route.id, { confirmed: true, ai: tick })
    await e.runner.settled()
    assert.deepEqual(e.sent, plain.sent)
    assert.equal((await e.runner.overview()).run.parts[0].ai, undefined)
  }
  assert.equal(ai.asked, 0)
  // With the tick, but on a route where the AI gets no say
  const stairs = env(t, ai, { defaults: { gait: GAIT.STAIR } })
  await stairs.runner.startRoute(stairs.route.id, yes)
  await stairs.runner.settled()
  assert.equal(ai.asked, 0)
  assert.equal((await stairs.runner.previewStart(stairs.route.id)).ai.off.includes('stairs'), true)
  assert.equal((await plain.runner.previewStart(plain.route.id)).ai, null)
})

test('after a Stop during the question, no point goes out', async (t) => {
  const ways = {
    stopRoute: (r) => r.stopRoute(),
    'stopRoute from a watching device': (r) => r.stopRoute({ inControl: false }),
    emergencyStop: (r) => r.emergencyStop(),
  }
  for (const [name, stop] of Object.entries(ways))
    for (const at of [1, 3]) {
      const ai = await standIn(t)
      let asked
      const waits = new Promise((resolve) => (asked = resolve))
      ai.reply = [...Array(at - 1).fill(says('none')), asked]
      const e = env(t, ai)
      await e.runner.startRoute(e.route.id, yes)
      const res = await waits
      assert.equal(e.sent.length, at - 1, name)
      const before = performance.now()
      const stopped = stop(e.runner)
      // The answer still arrives, after the tap
      res.end(says('slower'))
      const { run } = await stopped
      assert.ok(performance.now() - before < 250, name)
      await e.runner.settled()
      await delay(350)
      assert.equal(run.status, 'stopped', name)
      assert.equal(e.sent.filter((s) => s.speed !== undefined).length, at - 1, name)
      assert.ok(e.sent.at(-1) === (stop === ways.emergencyStop ? 'softStop' : 'cancelTask'), name)
    }
})

test('Continue asks for the tick again, also on the way back to the route', async (t) => {
  const ai = await standIn(t)
  // The practice robot walks 10 metres each second here
  const points = line.map(({ x }) => ({ x: (x - 1) * 10, y: 0 }))
  const e = env(t, ai, { speed: 10, points })
  ai.reply = (res) => res.end(says('slower'))
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await delay(1500)
  await e.runner.stopRoute()
  await e.nav.initLocation({ x: 12, y: 1 })
  assert.equal((await e.runner.previewContinue(run.runId)).ai.off, '')
  e.sent.length = 0
  const asked = ai.asked
  await e.runner.continueRun(run.runId, { confirmed: true })
  await delay(300)
  await e.runner.stopRoute()
  assert.equal(ai.asked, asked)
  assert.equal(e.sent[0].speed, NORMAL)
  e.sent.length = 0
  await e.nav.initLocation({ x: 12, y: 1 })
  await e.runner.continueRun(run.runId, yes)
  await delay(300)
  await e.runner.stopRoute()
  // Once for the way back and once for the next point
  assert.equal(ai.asked, asked + 2)
  assert.deepEqual(speeds(e.sent.slice(0, 2)), [LOW, LOW])
})
