import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Deframer, encode } from '../workshop/lib/robotproto.mjs'
import { createNavClient } from '../field/nav.mjs'
import { createRobotWatch } from '../field/robot-watch.mjs'
import { createRouteRunner } from '../field/routes.mjs'

const MAP = 'yard-1'
const BEAT = 20
// A busy computer can hold up everything here for a moment, so only the tests about silence are stricter than this
const TIMES = { beatMs: BEAT, silentMs: 3000, freshMs: 1500, settleMs: 200 }
const STRICT = { silentMs: 1000, freshMs: 500 }
const [IDLE, WALKS, REACHED, DOCKS] = [0, 3, 4, 5]
const [CANCELLED, FELL, ARRIVED] = [0x2302, 0xa301, 0x2300]
const STANDS = { MotionState: 17, HES: 0, ControlUsageMode: 1, Sleep: 0 }

// A robot that walks for `walkMs` to every point and reports its state to whoever sends a heartbeat
async function standIn(t, { walkMs = 60 } = {}) {
  const robot = {
    ...{ walkMs, reports: true, switches: true, takesCancel: true, told: [] },
    ...{ x: 0, lost: 0, links: 0, reported: 0, task: { Value: 0, Status: IDLE, ErrorCode: 0 } },
    state: { ...STANDS },
  }
  const listeners = new Set()
  const others = new Set()
  let walking = null
  let held = []
  const report = setInterval(() => {
    if (!robot.reports) return
    const frame = encode(1002, 6, 1, { BasicStatus: { ...robot.state } })
    if (!robot.holds) robot.reported++
    held.push(...[...listeners].map((s) => () => s.write(frame)))
    if (!robot.holds) for (const send of held.splice(0)) send()
  }, BEAT)
  robot.end = (Status, ErrorCode) => {
    const done = walking
    walking = null
    clearTimeout(done?.timer)
    Object.assign(robot.task, { Status, ErrorCode })
    done?.answer({ Value: robot.task.Value, Status, ErrorCode })
  }
  const server = net.createServer((s) => {
    const read = new Deframer()
    others.add(s)
    robot.links++
    s.on('error', () => {})
    s.on('close', () => [listeners, others].forEach((all) => all.delete(s)))
    const take = (messages) => {
      for (const message of messages) {
        const { type, command, id, items } = message
        const answer = (value) => s.write(encode(type, command, id, value))
        if (type === 1003 && robot.sticks) robot.hangs ||= []
        if (type === 100) {
          others.delete(s)
          listeners.add(s)
          continue
        }
        if (robot.hangs) {
          robot.hangs.push({ type, act: () => take([message]) })
          continue
        }
        if (type !== 1007) robot.told.push({ type, value: items.Value })
        if (type === 1007 && command === 1) answer(robot.task)
        if (type === 1007 && command === 2)
          answer({ Location: robot.lost, PosX: robot.x, PosY: 0, PosZ: 0, Yaw: 0 })
        if (type === 1101) {
          if (robot.switches) robot.state.ControlUsageMode = 1
          answer({ ErrorCode: 0 })
        }
        if (type === 1004) {
          answer({ ErrorCode: 0 })
          if (robot.takesCancel && robot.task.Status === WALKS) robot.end(IDLE, CANCELLED)
        }
        if (type === 1003) {
          robot.task = { Value: items.Value, Status: WALKS, ErrorCode: 0 }
          const timer = setTimeout(() => {
            robot.x = items.PosX
            robot.end(REACHED, ARRIVED)
          }, robot.walkMs)
          walking = { timer, answer }
        }
      }
    }
    s.on('data', (chunk) => take(read.push(chunk)))
  })
  // Late reports come in a bunch, and the oldest of them first
  robot.release = async () => {
    for (const send of held.splice(0, 2)) send()
    await delay(60)
    robot.holds = false
  }
  // The connection for the commands breaks, the one for the reports stays
  robot.cut = () => others.forEach((s) => s.destroy())
  // Its program goes on after a hang, and takes the point last of all
  robot.wake = (pointAfterMs = 0) => {
    const held = robot.hangs
    robot.sticks = robot.hangs = null
    for (const { type, act } of held) if (type !== 1003) act()
    setTimeout(() => held.find(({ type }) => type === 1003).act(), pointAfterMs)
  }
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    clearInterval(report)
    clearTimeout(walking?.timer)
    server.close()
  })
  const { port } = server.address()
  return Object.assign(robot, {
    at: { host: '127.0.0.1', port },
    points: () => robot.told.filter((c) => c.type === 1003).length,
    cancels: () => robot.told.filter((c) => c.type === 1004).length,
  })
}

async function env(t, { points, times, link, options, ...robotOptions } = {}) {
  const robot = await standIn(t, robotOptions)
  const root = mkdtempSync(join(tmpdir(), 'robot360-watch-'))
  const dirs = { maps: join(root, 'maps'), tracks: join(root, 'tracks') }
  mkdirSync(join(dirs.maps, MAP), { recursive: true })
  writeFileSync(join(dirs.maps, MAP, 'occ_grid.yaml'), 'resolution: 0.05\norigin: [-2, -2, 0]\n')
  symlinkSync(join(dirs.maps, MAP), join(dirs.maps, 'active'), 'junction')
  const open = []
  const watched = {}
  // Field starts again with the same files
  const boot = () => {
    const nav = createNavClient({ ...robot.at, ...link })
    const watch = createRobotWatch({ ...robot.at, ...TIMES, ...times })
    const { watchRoute } = watch
    watch.watchRoute = (options) => (watched.guard = watchRoute(options))
    open.push(nav, watch)
    return createRouteRunner({
      ...{ configDir: join(root, 'config'), dirs, nav, watch },
      ...{ pollMs: 20, restMs: 40, stopAgainMs: 50, modeMs: 600, ...options },
    })
  }
  t.after(() => {
    for (const each of open) each.close()
    rmSync(root, { recursive: true, force: true })
  })
  const runner = boot()
  const route = runner.saveRoute({
    name: 'Yard',
    map: MAP,
    points: points || [
      { x: 1, y: 0, kind: 1, dwellSec: 1 },
      { x: 2, y: 0, kind: 1 },
    ],
  })
  const start = (more) => runner.startRoute(route.id, { confirmed: true, ...more })
  const last = () => runner.statusSnapshot().run
  return { robot, runner, route, boot, start, last, watched }
}

async function until(test) {
  for (let i = 0; i < 1000; i++) {
    if (await test()) return
    await delay(5)
  }
  assert.fail('Not in time: ' + test)
}
// The robot has told everybody what is true now
async function heard(robot) {
  const before = robot.reported
  await until(() => robot.reported > before + 1)
  await delay(BEAT)
}
const waits = (e) => until(() => e.last().pointStatus.startsWith('waiting'))

// What somebody at the robot can do, and the words for it
const STOPS = {
  'a soft emergency stop': { MotionState: 2 },
  'a soft stop (damping)': { MotionState: 3 },
  'that it lies down': { MotionState: 0 },
  'that it sits': { MotionState: 4 },
  'that it sleeps': { Sleep: 1 },
  'emergency stop button on the robot was pressed in': { HES: 1 },
  'manual mode': { ControlUsageMode: 0 },
  'assist mode': { ControlUsageMode: 2 },
  'a state that Field does not know (9)': { MotionState: 9 },
  // It lay between two reports
  'that it stood up again': { MotionState: 1 },
}

test('one stop at the robot ends the route, also when the robot looks fine again', async (t) => {
  for (const [words, change] of Object.entries(STOPS)) {
    const e = await env(t)
    await e.start()
    await waits(e)
    Object.assign(e.robot.state, change)
    await heard(e.robot)
    Object.assign(e.robot.state, STANDS)
    await e.runner.settled()
    const run = e.last()
    assert.equal(run.status, 'stopped')
    assert.match(run.lastError, /^Route ended at point 1: /)
    assert.ok(run.lastError.includes(words), run.lastError)
    assert.equal(run.canContinue, true)
    // The robot now belongs to whoever stopped it
    await delay(100)
    assert.deepEqual([e.robot.points(), e.robot.cancels()], [1, 0])
  }
})

test('another task, another place and silence end a wait as well', async (t) => {
  const changes = [
    [(r) => (r.task = { Value: 77, Status: WALKS, ErrorCode: 0 }), /point that is not from/],
    [(r) => (r.task.ErrorCode = CANCELLED), /cancelled at the robot/],
    [(r) => (r.x += 0.7), /0\.7 m from where it stood/],
    [(r) => (r.reports = false), /sent no reports\. Maybe nobody stopped it/],
    // The robot arrived and still has the point, so this one is cancelled
    [
      (r) => Object.assign(r.task, { Status: WALKS, ErrorCode: 0 }),
      /not finished its last point/,
      1,
    ],
  ]
  for (const [change, words, cancels = 0] of changes) {
    const points = [
      { x: 1, y: 0, kind: 1, dwellSec: 3 },
      { x: 2, y: 0, kind: 1 },
    ]
    const e = await env(t, { points, times: STRICT })
    await e.start()
    await waits(e)
    await delay(TIMES.settleMs + 60)
    change(e.robot)
    await e.runner.settled()
    assert.match(e.last().lastError, words)
    assert.deepEqual([e.robot.points(), e.robot.cancels()], [1, cancels])
  }
})

test('a stop between the tap and the first point ends the route before the robot moves', async (t) => {
  for (const [change, words] of [
    [{ Value: 77, Status: WALKS, ErrorCode: 0 }, /before the first point: .*not from this route/],
    [{ Value: 12, Status: IDLE, ErrorCode: CANCELLED }, /before the first point: .*cancelled/],
  ]) {
    const e = await env(t)
    // Field waits for navigation mode, as it does for slow recorders
    e.robot.switches = false
    e.robot.state.ControlUsageMode = 0
    await e.start()
    await delay(60)
    e.robot.task = change
    await e.runner.settled()
    assert.match(e.last().lastError, words)
    assert.deepEqual([e.robot.points(), e.robot.cancels()], [0, 0])
  }
})

test('small movements, short gaps and a slow arrival do not end a route', async (t) => {
  const e = await env(t)
  await e.start()
  await waits(e)
  // For a moment the task still says that it walks, and the robot rolls on
  e.robot.task = { ...e.robot.task, Status: WALKS, ErrorCode: 0 }
  e.robot.x += 0.6
  await delay(TIMES.settleMs / 2)
  Object.assign(e.robot.task, { Status: REACHED, ErrorCode: ARRIVED })
  await delay(TIMES.settleMs)
  e.robot.x += 0.2
  e.robot.reports = false
  await delay(400)
  e.robot.reports = true
  await e.runner.settled()
  assert.equal(e.last().status, 'completed')
  assert.deepEqual([e.robot.points(), e.robot.cancels()], [2, 0])
  assert.ok(e.last().log.some((l) => /^Longest time without a report/.test(l.text)))
})

test('while the robot walks, the cancel goes out at once and only for the point of the route', async (t) => {
  const e = await env(t, { walkMs: 60000 })
  e.robot.takesCancel = false
  await e.start()
  await until(() => e.robot.points() === 1)
  await delay(50)
  e.robot.state.ControlUsageMode = 0
  await until(() => e.robot.cancels() === 1)
  assert.equal(e.last().status, 'running')
  await until(() => e.last().status === 'stopped')
  // The robot keeps the point, so Field goes on
  assert.match(e.last().unconfirmed, /has not confirmed that it dropped its point/)
  const before = e.robot.cancels()
  await until(() => e.robot.cancels() > before + 1)
  // From here on it does something for somebody else
  e.robot.task = { Value: 77, Status: WALKS, ErrorCode: 0 }
  await until(() => !e.last().unconfirmed)
  const sent = e.robot.cancels()
  await delay(700)
  assert.equal(e.robot.cancels(), sent)
  assert.match(e.last().lastError, /^Route ended on the way to point 1: .*manual mode/)
})

test('a point that the robot itself gives up counts as a stop at the robot', async (t) => {
  const e = await env(t, { walkMs: 60000 })
  await e.start()
  await until(() => e.robot.points() === 1)
  e.robot.end(IDLE, FELL)
  await e.runner.settled()
  assert.match(e.last().lastError, /^Route ended on the way to point 1: .*soft stop or a fall/)
  assert.equal(e.last().status, 'stopped')
  assert.equal(e.robot.cancels(), 0)
})

test('a point that waited inside the robot is cancelled when it comes after all', async (t) => {
  for (const [wakes, afterMs, stopAgainMs] of [
    ['later', 0, 50],
    ['later', 600, 400],
    ['soon', 300, 400],
  ]) {
    const e = await env(t, {
      ...{ walkMs: 60000, link: { quietMs: 200, stuckMs: 100 } },
      options: { stopAgainMs },
    })
    // The program of the robot stops working at the first point
    e.robot.sticks = true
    await e.start()
    if (wakes === 'later') {
      await e.runner.settled()
      assert.match(e.last().unconfirmed, /may still be walking/)
      assert.equal(e.robot.points(), 0)
      e.robot.wake(afterMs)
    } else {
      // It answers on the next connection, and only then takes the point
      const { links } = e.robot
      await until(() => e.robot.links > links)
      e.robot.wake(afterMs)
    }
    await until(() => e.robot.points() === 1)
    const came = performance.now()
    // Until then an empty task of the robot does not mean that the point is gone
    if (wakes === 'later' && afterMs) assert.match(e.last().unconfirmed, /may still be walking/)
    await until(() => e.robot.task.ErrorCode === CANCELLED)
    assert.ok(performance.now() - came < 1500, `${performance.now() - came} ms`)
    await e.runner.settled()
    await until(() => !e.last().unconfirmed)
  }
})

test('a new connection to the robot needs a new look before the next point', async (t) => {
  for (const happens of ['', 'lost', 'stop']) {
    const e = await env(t)
    await e.start()
    await waits(e)
    // Breaks at the last moment, when Field has looked at everything
    const { hold } = e.watched.guard
    e.watched.guard.hold = async (given) => {
      const late = await hold(given)
      if (e.robot.points() === 1 && !e.cut) {
        e.cut = true
        e.robot.cut()
        await delay(20)
        if (happens === 'lost') e.robot.lost = 1
        if (happens === 'stop') void e.runner.stopRoute()
      }
      return late
    }
    await e.runner.settled()
    assert.equal(e.cut, true)
    assert.equal(e.robot.points(), happens ? 1 : 2)
    assert.equal(e.last().status, { '': 'completed', lost: 'failed', stop: 'stopped' }[happens])
  }
})

test('a stop at the robot does not wait for the AI', async (t) => {
  let asked = 0
  // The first point gets its answer at once, the second one none
  const watch = () => (signal) =>
    new Promise((resolve) => {
      const answer = { answer: 'clear', slow: false }
      if (!asked++) return resolve(answer)
      signal.addEventListener('abort', () => resolve(answer))
    })
  const e = await env(t, { options: { ai: { watch } } })
  await e.start({ ai: true })
  await until(() => asked === 2)
  e.robot.state.MotionState = 2
  await e.runner.settled()
  assert.match(e.last().lastError, /^Route ended at point 1: .*soft emergency stop/)
  assert.deepEqual([e.robot.points(), e.robot.cancels()], [1, 0])
})

test('Stop on the phone stays the reason', async (t) => {
  const e = await env(t)
  await e.start()
  await waits(e)
  const stopped = e.runner.emergencyStop()
  e.robot.state.MotionState = 2
  await stopped
  await e.runner.settled()
  assert.doesNotMatch(e.last().lastError, /robot reported/)
  assert.equal((await e.runner.previewStart(e.route.id)).robot.endedBy, null)
})

test('a robot that lies down or has its emergency stop pressed gets no start', async (t) => {
  const e = await env(t)
  for (const [shows, words, change] of [
    ['lying', /lies down or sits/, { MotionState: 0 }],
    ['lying', /lies down or sits/, { MotionState: 2 }],
    ['lying', /lies down or sits/, { Sleep: 1 }],
    ['estop', /emergency stop button/, { HES: 1 }],
  ]) {
    Object.assign(e.robot.state, STANDS, change)
    await heard(e.robot)
    const { robot } = await e.runner.previewStart(e.route.id)
    assert.equal(robot.shows, shows)
    assert.match(robot.refused, words)
    await assert.rejects(e.start({ acceptRobot: shows }), words)
  }
  // An unknown state only warns, and the start says which one was on the screen
  Object.assign(e.robot.state, STANDS, { MotionState: 9 })
  await heard(e.robot)
  await assert.rejects(e.start(), /reports have changed/)
  assert.deepEqual(e.robot.told, [])
  await e.start({ acceptRobot: 'unknown' })
  await e.runner.settled()
  assert.equal(e.last().status, 'completed')
})

test('what the robot shows at the tap is not a new stop', async (t) => {
  const e = await env(t)
  e.robot.state.ControlUsageMode = 0
  e.robot.task = { Value: 12, Status: IDLE, ErrorCode: CANCELLED }
  await e.start()
  await e.runner.settled()
  assert.equal(e.last().status, 'completed')
  // Continue after a stop on the phone finds the cancelled task of that stop
  await e.start()
  await waits(e)
  await e.runner.stopRoute()
  await e.runner.continueRun(e.last().runId, { confirmed: true, acceptUnconfirmed: true })
  await e.runner.settled()
  assert.equal(e.last().status, 'completed')
})

test('no point goes out before the robot shows navigation mode', async (t) => {
  const e = await env(t)
  Object.assign(e.robot, { switches: false })
  e.robot.state.ControlUsageMode = 0
  await e.start()
  await e.runner.settled()
  assert.match(e.last().lastError, /did not switch to navigation mode/)
  assert.equal(e.robot.points(), 0)
  await e.start()
  await delay(100)
  e.robot.state.ControlUsageMode = 1
  await e.runner.settled()
  assert.equal(e.last().status, 'completed')
})

test('late reports are read before the next point goes out', async (t) => {
  for (const stops of [true, false]) {
    const e = await env(t, { times: { freshMs: 150 } })
    await e.start()
    await waits(e)
    await delay(750)
    e.robot.holds = true
    await delay(50)
    if (stops) e.robot.state.ControlUsageMode = 0
    await delay(100)
    e.robot.state.ControlUsageMode = 1
    // The wait is over by now, and the last report is too old for the next point
    await delay(200)
    assert.equal(e.robot.points(), 1)
    await e.robot.release()
    await e.runner.settled()
    assert.equal(e.last().status, stops ? 'stopped' : 'completed')
    assert.equal(e.robot.points(), stops ? 1 : 2)
  }
})

test('a robot may lie down in its dock, and only there', async (t) => {
  const points = [
    { x: 1, y: 0, kind: 3, dwellSec: 1 },
    { x: 2, y: 0, kind: 1, dwellSec: 1 },
    { x: 3, y: 0, kind: 1 },
  ]
  for (const lies of ['in the dock', 'later']) {
    const e = await env(t, { points, walkMs: 200 })
    await e.start()
    await waits(e)
    e.robot.task = { ...e.robot.task, Status: DOCKS, ErrorCode: 0 }
    e.robot.state.MotionState = 0
    await delay(TIMES.settleMs + 100)
    Object.assign(e.robot.task, { Status: REACHED, ErrorCode: ARRIVED })
    await until(() => e.robot.points() === 2)
    // It still lies when it gets the next point
    await heard(e.robot)
    e.robot.state.MotionState = 17
    await heard(e.robot)
    if (lies === 'later') e.robot.state.MotionState = 0
    await e.runner.settled()
    assert.equal(e.last().status, lies === 'later' ? 'stopped' : 'completed')
    assert.equal(e.robot.cancels(), lies === 'later' ? 1 : 0)
  }
})

test('the next start tells how the last route ended, also after End run and a restart', async (t) => {
  const e = await env(t)
  await e.start()
  await waits(e)
  e.robot.state.MotionState = 2
  await e.runner.settled()
  await e.runner.clearHistory()
  Object.assign(e.robot.state, STANDS)
  await heard(e.robot)
  assert.equal((await e.runner.previewStart(e.route.id)).robot.endedBy.how, 'stopped')
  const again = e.boot()
  const { endedBy } = (await again.previewStart(e.route.id)).robot
  assert.equal(endedBy.how, 'stopped')
  assert.ok(Date.now() - endedBy.at < 5000)
  await again.startRoute(e.route.id, { confirmed: true })
  await again.settled()
  assert.equal((await again.previewStart(e.route.id)).robot.endedBy, null)

  // Field broke off in the middle of a route
  await again.startRoute(e.route.id, { confirmed: true })
  await until(() => again.statusSnapshot().run.pointStatus.startsWith('waiting'))
  const third = e.boot()
  assert.equal((await third.previewStart(e.route.id)).robot.endedBy.how, 'unwatched')
  await again.stopRoute()
})

test('without reports a start needs a second look, and the run says so', async (t) => {
  const e = await env(t, { times: STRICT })
  e.robot.reports = false
  assert.equal((await e.runner.previewStart(e.route.id)).robot.shows, 'silent')
  await assert.rejects(e.start(), /reports have changed/)
  await e.start({ acceptRobot: 'silent' })
  assert.equal(e.last().parts.at(-1).unwatched, true)
  await waits(e)
  // From the first report on, everything counts
  e.robot.reports = true
  await until(() => !e.last().parts.at(-1).unwatched)
  e.robot.state.MotionState = 0
  await e.runner.settled()
  assert.match(e.last().lastError, /that it lies down/)
})

test('the reports have their own connection, which closes when nobody needs it', async (t) => {
  const robot = await standIn(t)
  const watch = createRobotWatch({ ...robot.at, ...TIMES, ...STRICT, freshMs: 150, keepMs: 100 })
  t.after(() => watch.close())
  assert.equal(await watch.state(), 'ok')
  await delay(300)
  robot.state.MotionState = 0
  robot.reports = false
  await delay(200)
  assert.equal(await watch.state(), 'silent')
  robot.reports = true
  await heard(robot)
  assert.equal(await watch.state(), 'lying')
  assert.deepEqual(robot.told, [])
})
