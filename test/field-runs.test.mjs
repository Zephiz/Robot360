import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { practiceNavClient } from '../field/nav.mjs'
import { createRouteRunner } from '../field/routes.mjs'
import { fieldCapture, practiceCapture } from '../field/capture.mjs'
import { helperLink, practiceX5, x5Camera } from '../field/x5.mjs'
import { runRecord } from '../field/run-record.mjs'
import { previewName } from '../workshop/lib/session-inputs.mjs'
import { poseAt, timeline } from '../field/run-time.js'
import { clipPlayer } from '../field/clips.mjs'
import { firstFrame } from '../field/record.mjs'
import { catalog, FieldError } from '../field/storage.mjs'

const MAP = 'yard-20261222-100000'
const OTHER = 'yard-20261222-110000'
const yes = { confirmed: true }

function env(t, { points, speed = 4, capture = null, sessions = null, start } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-runs-')))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const dirs = {}
  for (const name of ['maps', 'tracks', 'cameras']) {
    dirs[name] = join(root, name)
    mkdirSync(dirs[name])
  }
  for (const name of [MAP, OTHER]) {
    mkdirSync(join(dirs.maps, name))
    writeFileSync(join(dirs.maps, name, 'occ_grid.yaml'), 'resolution: 0.05\norigin: [0, 0, 0]\n')
  }
  const activate = (name) => {
    rmSync(join(dirs.maps, 'active'), { force: true, recursive: true })
    symlinkSync(join(dirs.maps, name), join(dirs.maps, 'active'), 'junction')
  }
  activate(MAP)
  const nav = practiceNavClient({ speedMps: speed, tickMs: 10, startPose: start })
  t.after(() => nav.close())
  // Every point the robot is told to go to, in order
  const sent = []
  const issue = nav.issuePoint
  nav.issuePoint = (point, value, options) => {
    sent.push([point.x, point.y])
    return issue(point, value, options)
  }
  const config = join(root, 'config')
  const open = (extra = {}) =>
    createRouteRunner({
      ...{ configDir: config, dirs, nav, capture, sessions, pollMs: 20, restMs: 60 },
      ...extra,
    })
  const runner = open()
  const route = runner.saveRoute({ name: 'Yard loop', map: MAP, points })
  return { runner, route, nav, sent, dirs, config, activate, open }
}

async function until(check, message = 'condition') {
  for (let i = 0; i < 400; i++) {
    if (await check()) return
    await delay(5)
  }
  assert.fail('Timed out waiting for ' + message)
}
const passed = (nav, axis, value) =>
  until(async () => (await nav.queryPose())[axis] >= value, `${axis} to pass ${value}`)

const line = [
  { x: 1, y: 0 },
  { x: 4, y: 0 },
  { x: 4, y: 1 },
]

test('a run stopped on a leg continues to the same point and stays one record', async (t) => {
  const e = env(t, { points: line })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 2)
  const stopped = await e.runner.stopRoute()
  assert.equal(stopped.run.status, 'stopped')
  assert.equal(stopped.run.done, 1)
  assert.equal(stopped.run.canContinue, true)

  // Changing or deleting the saved route must not change what is left of this run
  e.runner.saveRoute({ ...e.route, points: [{ x: 9, y: 9 }] })
  e.runner.deleteRoute(e.route.id)
  e.sent.length = 0
  await assert.rejects(e.runner.continueRun(run.runId, {}), /Confirm/)
  await e.runner.settled()
  await e.runner.continueRun(run.runId, yes)
  await e.runner.settled()
  assert.deepEqual(e.sent, [
    [4, 0],
    [4, 1],
  ])
  const runs = e.runner.listRuns()
  assert.equal(runs.length, 1)
  assert.equal(runs[0].status, 'completed')
  assert.equal(runs[0].parts, 2)
  const { run: saved } = await e.runner.runDetail(run.runId)
  assert.deepEqual(
    saved.visits.map((v) => [v.index, v.part]),
    [
      [0, 1],
      [1, 2],
      [2, 2],
    ],
  )
  await assert.rejects(e.runner.continueRun(run.runId, yes), /nothing left/)
})

test('a stop is only reported as done when the robot confirms it, and Field keeps asking', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  const { cancelTask, queryNavState } = e.nav
  let asked = 0
  let soft = 0
  // The robot keeps walking and answers nothing
  const deaf = () => {
    e.nav.cancelTask = async () => ({ ok: !++asked, timedOut: true })
    e.nav.softStop = async () => ({ ok: !++soft })
    e.nav.queryNavState = async () => Promise.reject(new Error('No response'))
  }
  const answers = () => Object.assign(e.nav, { cancelTask, queryNavState })
  // Like the real client, giving up on a point says nothing about the robot
  e.nav.issuePoint = (point, value, { signal }) =>
    new Promise((resolve, reject) => {
      const stop = () => reject(Object.assign(new Error('Cancelled'), { aborted: true }))
      signal.addEventListener('abort', stop, { once: true })
    })
  const now = () => runner.statusSnapshot().run
  const start = async () => {
    answers()
    const { run } = await runner.startRoute(e.route.id, yes)
    assert.equal(run.unconfirmed, '')
    await until(() => now().pointStatus === 'navigating', 'the first leg')
    deaf()
    asked = soft = 0
    return run.runId
  }
  const reason = async (id) => (await runner.runDetail(id)).run.parts[0].reason
  for (const stop of ['stopRoute', 'emergencyStop']) {
    const id = await start()
    const { run } = await runner[stop]()
    assert.match(run.unconfirmed, /may still be walking/)
    assert.match(run.lastError, /controller/)
    assert.equal(
      run.log.some((l) => /^(Stopped|Cancelled)/.test(l.text)),
      false,
    )
    assert.match(await reason(id), /may still be walking/)
    await assert.rejects(runner.stopRoute(), /may still be walking/)
    const before = asked
    await until(() => asked > before + 2, 'Field to ask again')
    // Someone may be driving by now, so only the task is cancelled again
    assert.equal(soft, stop === 'emergencyStop' ? 1 : 0)
    if (stop === 'emergencyStop') await runner.clearHistory()
    answers()
    await until(() => !runner.listRuns()[0].unconfirmed, 'the robot to confirm')
    assert.equal(now().lastError, '')
    assert.match(await reason(id), /confirmed the stop/)
    await runner.settled()
  }

  // The robot does not answer the stop, but says that it has no task
  await start()
  e.nav.queryNavState = async () => ({ status: 0 })
  assert.equal((await runner.stopRoute()).run.lastError, '')
  await runner.settled()

  // The connection drops on the way to a point
  answers()
  e.nav.issuePoint = async () => {
    deaf()
    throw new Error('Robot protocol connection closed.')
  }
  await runner.startRoute(e.route.id, yes)
  await runner.settled()
  assert.equal(now().status, 'failed')
  assert.match(now().lastError, /may still be walking.*connection closed/)
  answers()
  await until(() => !now().unconfirmed, 'the robot to confirm')
  assert.equal(now().lastError, 'Point 1: Robot protocol connection closed.')
})

test('a stop during a wait returns to that point and waits again', async (t) => {
  const e = env(t, { points: [{ x: 1, y: 0, kind: 1, dwellSec: 1 }, line[1]] })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await until(() => /waiting/.test(e.runner.statusSnapshot().run.pointStatus), 'the wait')
  const stopped = await e.runner.stopRoute()
  assert.equal(stopped.run.done, 0)
  await e.runner.settled()
  e.sent.length = 0
  const began = Date.now()
  await e.runner.continueRun(run.runId, yes)
  await e.runner.settled()
  assert.ok(Date.now() - began >= 1000)
  assert.deepEqual(e.sent, [
    [1, 0],
    [4, 0],
  ])
  const { run: saved } = await e.runner.runDetail(run.runId)
  assert.equal(saved.visits[0].leftAt, 0)
  assert.ok(saved.visits[1].leftAt)
})

test('a route that crosses itself never skips to the other leg', async (t) => {
  // The last leg crosses the first one at (2, 0)
  const points = [
    { x: 0.1, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 2 },
    { x: 2, y: 2 },
    { x: 2, y: -2 },
  ]
  const e = env(t, { points })
  const first = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 1.9)
  await e.runner.stopRoute()
  await e.runner.settled()
  e.sent.length = 0
  await e.runner.continueRun(first.run.runId, yes)
  await until(() => e.sent.length === 4, 'the last leg')
  await until(async () => (await e.nav.queryPose()).y <= 0.2, 'the crossing')
  await e.runner.stopRoute()
  await e.runner.settled()
  assert.deepEqual(
    e.sent,
    points.slice(1).map((p) => [p.x, p.y]),
  )
  e.sent.length = 0
  await e.runner.continueRun(first.run.runId, yes)
  await e.runner.settled()
  assert.deepEqual(e.sent, [[2, -2]])
  assert.equal(e.runner.listRuns()[0].parts, 3)
})

test('a moved robot returns to the unfinished leg only after the warning is accepted', async (t) => {
  const e = env(t, { points: line })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 2)
  await e.runner.stopRoute()
  await e.runner.settled()
  await e.nav.initLocation({ x: 2, y: 3 })
  const preview = await e.runner.previewContinue(run.runId)
  assert.equal(preview.plan.offRoute, true)
  assert.equal(preview.plan.away, 3)
  e.sent.length = 0
  await assert.rejects(e.runner.continueRun(run.runId, yes), /3\.0 m from the unfinished/)
  assert.deepEqual(e.sent, [])
  await e.runner.continueRun(run.runId, { ...yes, acceptOffRoute: true })
  await e.runner.settled()
  assert.deepEqual(e.sent, [
    [2, 0],
    [4, 0],
    [4, 1],
  ])
})

test('Continue waits for the right map, a known position and a robot at rest', async (t) => {
  const e = env(t, { points: line })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 2)
  await e.runner.stopRoute()
  await e.runner.settled()
  e.sent.length = 0
  e.activate(OTHER)
  await assert.rejects(e.runner.continueRun(run.runId, yes), /belongs to/)
  e.activate(MAP)
  const { queryPose, queryNavState } = e.nav
  e.nav.queryPose = async () => ({ ...(await queryPose()), loc: 1 })
  await assert.rejects(e.runner.continueRun(run.runId, yes), /localization is lost/)
  e.nav.queryPose = queryPose
  e.nav.queryNavState = async () => ({ status: 3 })
  await assert.rejects(e.runner.continueRun(run.runId, yes), /still moving/)
  e.nav.queryNavState = queryNavState
  assert.deepEqual(e.sent, [])
  assert.equal(e.runner.statusSnapshot().run.status, 'stopped')
  // Two taps at once must start one part
  const taps = await Promise.allSettled([
    e.runner.continueRun(run.runId, yes),
    e.runner.continueRun(run.runId, yes),
  ])
  assert.deepEqual(taps.map((r) => r.status).sort(), ['fulfilled', 'rejected'])
  await e.runner.settled()
  assert.equal(e.runner.listRuns()[0].parts, 2)
})

// A robot that takes orders but walks on along x until `stands` is set
function stubborn(e) {
  const robot = {
    x: 0,
    stands: false,
    numbers: [],
    cancels: 0,
    soft: { ok: true, cancelled: true },
  }
  const timer = setInterval(() => (robot.x += robot.stands ? 0 : 0.03), 5)
  const { queryPose } = e.nav
  Object.assign(e.nav, {
    queryPose: async () => ({ ...(await queryPose()), x: robot.x, y: 0 }),
    queryNavState: async () => ({ status: robot.stands ? 0 : (robot.status ?? 3) }),
    cancelTask: async () => ({ ok: !!++robot.cancels }),
    softStop: async () => robot.soft,
    issuePoint: (point, value, { signal }) => {
      robot.numbers.push(value)
      if (robot.answer) return Promise.resolve(robot.answer)
      return new Promise((resolve, reject) => {
        const stop = () => reject(Object.assign(new Error('Cancelled'), { aborted: true }))
        signal.addEventListener('abort', stop, { once: true })
      })
    },
  })
  return { robot, end: () => clearInterval(timer) }
}

test('a stop counts only once the robot stands still, however a leg ends', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  const now = () => runner.statusSnapshot().run
  const { robot, end } = stubborn(e)
  t.after(end)
  const start = async () => {
    robot.stands = true
    await until(() => !now().unconfirmed, 'the last stop to be confirmed')
    await runner.settled()
    await begin()
    robot.stands = false
    robot.cancels = 0
  }
  // Field looks at the robot once more before it sends the point
  const begin = async (options) => {
    const before = robot.numbers.length
    await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true, ...options })
    await until(() => robot.numbers.length > before, 'the point to go out')
  }
  // It says yes to the cancel and walks on, also when it calls itself idle or paused
  for (const status of [3, 0, 255]) {
    await start()
    robot.status = status
    assert.match((await runner.stopRoute()).run.unconfirmed, /may still be walking/)
    await until(() => robot.cancels > 2, 'Field to ask again')
  }
  // Any answer except "reached" stops the robot
  robot.answer = { ok: false, errorCode: 0xa341, errorName: 'a task is already running' }
  await start()
  await until(() => now().unconfirmed, 'the warning')
  assert.equal(now().status, 'failed')
  assert.match(now().lastError, /may still be walking.*already running/)
  await until(() => robot.cancels > 0, 'the cancel')
  // The Soft E-stop works, but the robot keeps its route
  robot.answer = null
  robot.soft = { ok: true, cancelled: false }
  await start()
  const { run } = await runner.emergencyStop()
  assert.match(run.unconfirmed, /may walk on when it stands up/)
  await until(() => robot.cancels > 1, 'Field to ask again')
  // It says yes to both and walks on
  robot.soft = { ok: true, cancelled: true }
  await start()
  assert.match((await runner.emergencyStop()).run.unconfirmed, /may still be walking/)
  await until(() => robot.cancels > 1, 'Field to ask again')
  // The operator can start again, but only after reading that
  await runner.settled()
  await assert.rejects(runner.startRoute(e.route.id, yes), /not confirmed the last stop/)
  assert.match((await runner.previewContinue(run.runId)).unconfirmed, /may still be walking/)
  robot.status = 0
  await begin({ acceptUnconfirmed: true })
  // A second tap sends the cancel at once, while Field still watches the robot after the first
  robot.cancels = 0
  const taps = [runner.stopRoute(), runner.stopRoute()]
  assert.equal(robot.cancels, 2)
  await Promise.all(taps)
  robot.stands = true
  await until(() => !now().unconfirmed, 'the robot to confirm')
  assert.equal(new Set(robot.numbers).size, robot.numbers.length)
})

test('a recording without a route keeps an open stop, and its Stop also stops the robot', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  const now = () => runner.statusSnapshot().run
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  const { run } = await runner.startRoute(e.route.id, yes)
  await until(() => robot.numbers.length, 'the point to go out')
  robot.stands = false
  await runner.stopRoute()
  await runner.settled()
  await runner.startManual({ record: {} })
  assert.match(now().unconfirmed, /may still be walking/)
  const before = robot.cancels
  await until(() => robot.cancels > before + 1, 'Field to ask again')
  assert.match((await runner.stopRoute()).run.lastError, /may still be walking/)
  await runner.settled()
  await runner.continueRun(now().runId, { record: {} })
  robot.stands = true
  await until(() => !now().unconfirmed, 'the robot to confirm')
  assert.equal(now().status, 'running')
  assert.equal(runner.listRuns().find((r) => r.runId === run.runId).unconfirmed, '')
  const asked = robot.cancels
  await runner.stopRoute()
  assert.equal(robot.cancels, asked)
})

test('Field looks at the robot again right before a point goes out', async (t) => {
  // Recorders that take their time, like an X5 that has to wake up
  let meanwhile = () => {}
  const capture = { ...practiceCapture(), start: async () => (await meanwhile(), []) }
  const e = env(t, { points: line, capture })
  const start = (options) =>
    e.runner.startRoute(e.route.id, { ...yes, record: { path: true }, ...options })
  const now = () => e.runner.statusSnapshot().run
  const { queryPose, queryNavState, initLocation } = e.nav
  const cases = [
    [() => initLocation({ x: 0, y: 3 }), /moved 3\.0 m while the recordings started.*point 1\.$/],
    [() => (e.nav.queryNavState = async () => ({ status: 3 })), /moving to another point/],
    [
      () => (e.nav.queryPose = async () => ({ ...(await queryPose()), loc: 1 })),
      /lost its position.*point 1\.$/,
    ],
    [() => (e.nav.queryPose = async () => Promise.reject(Error())), /does not say where it is/],
    [() => e.activate(OTHER), /active map is now “yard-20261222-110000”/],
  ]
  for (const [change, reason] of cases) {
    meanwhile = change
    await start()
    await e.runner.settled()
    assert.equal(now().status, 'failed')
    assert.match(now().lastError, reason)
    assert.equal(now().unconfirmed, '')
    Object.assign(e.nav, { queryPose, queryNavState })
    e.activate(MAP)
    await initLocation({ x: 0, y: 0 })
  }
  assert.deepEqual(e.sent, [])

  // The position goes missing during the route. The robot does not get the next point, and Continue goes on there.
  meanwhile = () => {}
  await start()
  await until(() => e.sent.length === 2, 'the second point')
  e.nav.queryPose = async () => ({ ...(await queryPose()), loc: 1 })
  await e.runner.settled()
  assert.match(now().lastError, /lost its position on the map, so Field did not send it to point 3/)
  assert.deepEqual([now().status, now().done, e.sent.length], ['failed', 2, 2])
  // One bad reading does not end a route
  let bad = 1
  e.nav.queryPose = queryPose
  await e.runner.continueRun(now().runId, yes)
  e.nav.queryPose = async () => ({ ...(await queryPose()), loc: bad-- > 0 ? 1 : 0 })
  await e.runner.settled()
  assert.equal(now().status, 'completed')
})

test('a start far from point 1 or without a clear answer needs a yes to the warning', async (t) => {
  const e = env(t, { points: line, start: { x: 1, y: 3 } })
  const start = (options) => e.runner.startRoute(e.route.id, { ...yes, ...options })
  assert.deepEqual((await e.runner.previewStart(e.route.id)).plan, { away: 3, offRoute: true })
  await assert.rejects(start(), /3\.0 m from point 1/)
  const { queryNavState } = e.nav
  for (const [status, task] of [
    [255, 'paused'],
    [null, 'unknown'],
  ]) {
    e.nav.queryNavState = async () => (status ? { status } : Promise.reject(Error()))
    assert.equal((await e.runner.previewStart(e.route.id)).task, task)
    await assert.rejects(start({ acceptOffRoute: true }), /does not say that it stands still/)
  }
  await start({ acceptOffRoute: true, acceptUnconfirmed: true })
  e.nav.queryNavState = queryNavState
  await e.runner.stopRoute()
  await e.runner.settled()
})

test('the screen learns how long the robot has been silent', async (t) => {
  const e = env(t, { points: line })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  await e.runner.startRoute(e.route.id, yes)
  assert.equal(e.runner.statusSnapshot().pose.age, 0)
  await until(() => robot.numbers.length, 'the first point')
  e.nav.queryPose = () => Promise.reject(Error('No answer'))
  await until(() => e.runner.statusSnapshot().pose.age >= 1, 'the position to age')
  assert.match((await e.runner.stopRoute()).run.unconfirmed, /may still be walking/)
})

test('a robot that walks on without Field is stopped when Field comes back', async (t) => {
  const e = env(t, { points: line, speed: 0.5 })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 0.1)
  const file = join(e.config, 'runs', run.runId + '.json')
  const crash = readFileSync(file, 'utf8')
  await e.runner.stopRoute()
  await e.runner.settled()
  writeFileSync(file, crash)
  // The robot still has its point and does not answer at first
  let asked = 0
  const real = { cancelTask: e.nav.cancelTask, queryNavState: e.nav.queryNavState }
  e.nav.cancelTask = async () => ({ ok: !++asked, timedOut: true })
  e.nav.queryNavState = async () => ({ status: 3 })
  e.sent.length = 0
  const next = e.open({ stopAgainMs: 10 })
  const now = () => next.statusSnapshot().run
  assert.equal(now().status, 'interrupted')
  assert.match(now().unconfirmed, /may still be walking/)
  await until(() => asked > 2, 'Field to ask again')
  assert.match(now().lastError, /may still be walking.* Field restarted during this route/)
  // Another restart goes on asking
  const third = e.open({ stopAgainMs: 10 })
  Object.assign(e.nav, real)
  await until(() => !third.statusSnapshot().run.unconfirmed, 'the robot to confirm')
  assert.equal(third.statusSnapshot().run.lastError, 'Field restarted during this route.')
  assert.match((await third.runDetail(run.runId)).run.parts[0].reason, /confirmed the stop/)
  assert.deepEqual(e.sent, [])
})

test('after a crash, Field also finds a run that is not the latest or was never saved', async (t) => {
  const e = env(t, { points: line, speed: 0.5 })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 0.1)
  const file = join(e.config, 'runs', run.runId + '.json')
  const crash = JSON.parse(readFileSync(file, 'utf8'))
  await e.runner.stopRoute()
  await e.runner.settled()
  // The robot got the right time, so an older run has a later date
  const at = Date.now() + 60000
  const parts = [{ ...crash.parts[0], startedAt: at }]
  const older = { ...crash, runId: randomUUID(), status: 'completed', closed: true, parts }
  writeFileSync(join(e.config, 'runs', older.runId + '.json'), JSON.stringify(older))
  writeFileSync(file, JSON.stringify(crash))
  const second = e.open({ stopAgainMs: 10 })
  assert.equal(second.listRuns()[0].runId, older.runId)
  assert.equal(second.statusSnapshot().run.runId, run.runId)
  assert.match(second.statusSnapshot().run.unconfirmed, /may still be walking/)
  await until(() => !second.statusSnapshot().run.unconfirmed, 'the robot to confirm')
  await second.shutDown()

  // The disk was full, so nothing on it says that the robot walks
  const { robot, end } = stubborn(e)
  t.after(end)
  const third = e.open({ stopAgainMs: 10 })
  await until(() => third.statusSnapshot().stray, 'the walking robot')
  assert.equal(third.active(), false)
  assert.equal(robot.cancels, 0)
  // Any device may stop it
  await assert.rejects(third.stopRoute({ inControl: false }), /may still be walking/)
  assert.equal(robot.cancels, 1)
  robot.stands = true
  await third.stopRoute({ inControl: false })
  assert.equal(third.statusSnapshot().stray, false)
  assert.equal(robot.cancels, 2)
  // Nothing to stop, so a device that is not in control sends the robot nothing
  await third.stopRoute({ inControl: false })
  assert.equal(robot.cancels, 2)
  // It walks again, and somebody taps Stop before Field has noticed
  const fourth = e.open({ stopAgainMs: 60000 })
  await delay(20)
  robot.stands = false
  assert.equal(fourth.statusSnapshot().stray, false)
  await assert.rejects(fourth.stopRoute({ inControl: false }), /may still be walking/)
})

test('a point that the robot takes after its connection was given up is stopped', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  const now = () => runner.statusSnapshot().run
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  assert.deepEqual([now().status, now().unconfirmed], ['failed', ''])
  robot.stands = false
  robot.cancels = 0
  e.nav.queryNavState = async () => ({ status: robot.stands ? 0 : 3, point })
  await until(() => now().unconfirmed, 'the warning')
  await until(() => robot.cancels, 'the cancel')
  robot.stands = true
  await until(() => !now().unconfirmed, 'the robot to confirm')
})

test('the AI hears from the robot itself that it stands, and of every recording', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  let answer = { status: 0 }
  e.nav.queryNavState = async () => {
    if (!answer) throw Error('No response')
    return answer
  }
  // Nobody has asked the robot yet
  assert.equal(runner.stands(), false)
  runner.walks()
  await until(() => runner.stands(), 'the robot to say that it stands')
  for (const other of [{ status: 3 }, null]) {
    answer = other
    await delay(60, runner.walks())
    assert.equal(runner.stands(), false)
    answer = { status: 0 }
    await until(() => !runner.walks() && runner.stands(), 'the robot to stand again')
  }
  // Somebody drives during a recording without a route
  assert.equal(runner.isRecording(), false)
  await runner.startManual({ record: {} })
  assert.equal(runner.isRecording(), true)
  await runner.stopRoute()
  await runner.settled()
  assert.equal(runner.isRecording(), false)
})

test('an open camera preview only looks whether the robot walks', async (t) => {
  let phase = 'idle'
  const e = env(t, { points: line })
  const field = { state: () => ({ phase }) }
  const runner = e.open({ stopAgainMs: 10, keepAskingMs: 60, field })
  const now = () => runner.statusSnapshot().run
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let point
  let asked = 0
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  e.nav.queryNavState = async () => (asked++, { status: robot.stands ? 0 : 3, point })
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  assert.equal(runner.walks(), '')
  await delay(200)
  // Long after the run, the controller's own route has a point with the same number
  robot.stands = false
  robot.cancels = 0
  await until(() => /while the robot walks/.test(runner.walks()), 'the preview to pause')
  for (let i = 0; i < 10; i++) await delay(10, runner.walks())
  assert.deepEqual([robot.cancels, now().unconfirmed], [0, ''])
  robot.stands = true
  await until(() => !runner.walks(), 'the picture to come back')
  // Nobody looks any more, so Field stops asking
  await delay(100)
  const before = asked
  await delay(100)
  // One question may come from the first runner of this test
  assert.ok(asked - before < 2)
  phase = 'building'
  assert.match(runner.walks(), /makes a map/)
})

test('a recording ends the late point of the run before it, also when only a preview has seen the walk', async (t) => {
  const e = env(t, { points: line })
  // Slower than the start of a recording, as on the robot
  const runner = e.open({ stopAgainMs: 400, keepAskingMs: 50 })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  e.nav.queryNavState = async () => ({ status: robot.stands ? 0 : 3, point })
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  await delay(100)
  robot.stands = false
  await until(() => /while the robot walks/.test(runner.walks()), 'the preview to pause')
  robot.cancels = 0
  await runner.startManual({ record: {} })
  await until(() => robot.cancels, 'the cancel')
  await runner.stopRoute()
})

test('a recording ends a late point that nobody has noticed yet', async (t) => {
  const e = env(t, { points: line })
  // Field looks once and then not again before the recording starts
  const runner = e.open({ stopAgainMs: 60000 })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  e.nav.queryNavState = async () => ({ status: robot.stands ? 0 : 3, point })
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  await delay(50)
  robot.stands = false
  robot.cancels = 0
  assert.equal(runner.statusSnapshot().stray, false)
  await runner.startManual({ record: {} })
  await until(() => robot.cancels, 'the cancel')
  await runner.stopRoute()
})

test('a recording that ends after an open stop does not make Field cancel again and again', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10 })
  const now = () => runner.statusSnapshot()
  const { robot, end } = stubborn(e)
  t.after(end)
  let task = null
  e.nav.queryNavState = async () => {
    if (task === null) throw Error('No response')
    return { status: task, point: 77 }
  }
  await assert.rejects(runner.stopRoute(), (error) => error.open)
  await runner.startManual({ record: {} })
  // The robot is still silent. Its Stop tries once more, and then Field only asks.
  await runner.stopRoute()
  assert.equal(now().stray, true)
  const { cancels } = robot
  await delay(100)
  assert.equal(robot.cancels, cancels)
  // Now it walks for the controller. That is somebody's own route, so only a tap ends it.
  task = 3
  await delay(100)
  assert.deepEqual([robot.cancels, now().stray], [cancels, true])
  // Seen walking, the same Stop goes on until the robot confirms
  await runner.startManual({ record: {} })
  await runner.stopRoute()
  await until(() => robot.cancels > cancels + 3, 'Field to ask again')
  robot.stands = true
  task = 0
  await until(() => !now().stray, 'the robot to confirm')
})

test('a late point that the robot takes after an unanswered stop is ended, also behind a recording', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 20 })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let silent = false
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  const { queryNavState } = e.nav
  e.nav.queryNavState = async () => {
    if (silent) throw Error('No response')
    return { ...(await queryNavState()), point }
  }
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  const { cancelTask } = e.nav
  e.nav.cancelTask = async () => {
    if (!silent) return cancelTask()
    robot.cancels++
    throw Error('No response')
  }
  silent = true
  await assert.rejects(runner.stopRoute(), (error) => error.open)
  await runner.startManual({ record: {} })
  await runner.stopRoute()
  robot.cancels = 0
  silent = false
  robot.stands = false
  await until(() => robot.cancels, 'the cancel')
  robot.stands = true
  await until(() => !runner.statusSnapshot().stray, 'the robot to stand')
  // That stop is over. The next walk with the same number can be a route on the controller, and only gets a Stop.
  await delay(100)
  robot.cancels = 0
  robot.stands = false
  await until(() => runner.statusSnapshot().stray, 'the walk to be noticed')
  await delay(100)
  assert.equal(robot.cancels, 0)
})

test('a late point is ended after a new stop, also when Field had given up asking', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10, keepAskingMs: 60 })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let silent = false
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    silent = true
    robot.stands = false
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  const { queryNavState, cancelTask } = e.nav
  e.nav.queryNavState = async () => {
    if (silent) throw Error('No response')
    return { ...(await queryNavState()), point }
  }
  e.nav.cancelTask = async () => {
    if (!silent) return cancelTask()
    robot.cancels++
    throw Error('No response')
  }
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  assert.ok(runner.statusSnapshot().run.unconfirmed)
  await delay(200)
  const { cancels } = robot
  await delay(100)
  assert.equal(robot.cancels, cancels)
  // The new stop is not answered either, and then the robot takes the point
  await assert.rejects(runner.stopRoute(), (error) => error.open)
  robot.cancels = 0
  silent = false
  await until(() => robot.cancels, 'the cancel')
  robot.stands = true
  await until(() => !runner.statusSnapshot().stray, 'the robot to stand')
})

test('a point of the controller with the same number is not ended', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 20 })
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let point
  e.nav.issuePoint = async (to, value) => {
    point = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  const { queryNavState } = e.nav
  let goes = 0
  e.nav.queryNavState = async () => ({ ...(await queryNavState()), point: goes })
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  await until(() => !runner.statusSnapshot().run.unconfirmed, 'the stop to be confirmed')
  robot.cancels = 0
  // The robot walks for somebody else, first to another point
  goes = point + 1
  robot.stands = false
  runner.walks()
  await until(() => runner.statusSnapshot().stray, 'the walk to be noticed')
  goes = point
  await runner.previewStart(e.route.id)
  await delay(100)
  assert.equal(robot.cancels, 0)
})

test('an open stop from before is over when a new route has sent its points', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 60000 })
  const now = () => runner.statusSnapshot()
  const { robot, end } = stubborn(e)
  t.after(end)
  // The robot's navigation doesn't say what it does, so nothing else ends the open stop
  e.nav.queryNavState = async () => {
    throw Error('No response')
  }
  await assert.rejects(runner.stopRoute(), (error) => error.open)
  assert.equal(now().stray, true)
  robot.stands = true
  robot.answer = { ok: true }
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true, acceptUnconfirmed: true })
  await runner.settled()
  assert.deepEqual([now().run.status, now().stray], ['completed', false])
})

test('a stop without a run stays open until the robot has no task', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10, keepAskingMs: 60 })
  const { robot, end } = stubborn(e)
  t.after(end)
  let answers = false
  e.nav.queryNavState = async () => {
    if (!answers) throw Error('No response')
    return { status: 0 }
  }
  robot.soft = { ok: false }
  for (const [stop, text] of [
    [runner.stopRoute, /did not confirm the stop/],
    [runner.emergencyStop, /did not confirm the Soft/],
  ]) {
    answers = false
    await assert.rejects(stop(), (error) => error.open && text.test(error.message))
    const { cancels } = robot
    await delay(200)
    assert.equal(runner.statusSnapshot().stray, true)
    // Field only asks. It sends nothing more to a robot that somebody may be driving by now.
    assert.equal(robot.cancels, cancels)
    answers = true
    await until(() => !runner.statusSnapshot().stray, 'the robot to say that it has no task')
  }
})

test('a walk that Field noticed itself keeps its Stop, however long the robot pauses', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10, keepAskingMs: 60 })
  const now = () => runner.statusSnapshot()
  const { robot, end } = stubborn(e)
  t.after(end)
  let point = 0
  let own
  e.nav.issuePoint = async (to, value) => {
    own = value
    throw Object.assign(Error('no answer from the robot for 15 seconds'), { dropped: true })
  }
  const state = (status, number) => {
    Object.assign(robot, { status, stands: !status })
    point = number
  }
  e.nav.queryNavState = async () => ({ status: robot.stands ? 0 : robot.status, point })
  state(0, 0)
  await runner.startRoute(e.route.id, { ...yes, acceptOffRoute: true })
  await runner.settled()
  await until(() => !now().run.unconfirmed, 'the last stop to be confirmed')
  // A route on the controller, with a pause that is longer than Field goes on asking after a run
  state(3, 77)
  await until(() => now().stray, 'the walk to be noticed')
  state(255, 77)
  await delay(200)
  assert.equal(now().stray, true)
  for (const leg of [78, 79]) {
    state(3, leg)
    await delay(40)
    state(0, leg)
    await until(() => !now().stray, 'the robot to stand still')
    state(3, leg)
    await until(() => now().stray, 'the next leg to be noticed')
  }
  state(255, 79)
  await delay(200)
  // The late point of Field itself is still stopped
  robot.cancels = 0
  state(3, own)
  await until(() => robot.cancels, 'the cancel')
})

test('Stop during a start leaves the robot alone, and an open stop stays until a point goes out', async (t) => {
  let ready = () => {}
  const capture = { ...practiceCapture(), start: async () => (await ready(), []) }
  const e = env(t, { points: line, capture })
  const runner = e.open({ stopAgainMs: 10 })
  const now = () => runner.statusSnapshot().run
  const { robot, end } = stubborn(e)
  t.after(end)
  robot.stands = true
  let modes = 0
  const { queryPose, setNavigationMode } = e.nav
  e.nav.setNavigationMode = async () => (modes++, setNavigationMode())
  const start = (options) =>
    runner.startRoute(e.route.id, {
      ...yes,
      acceptOffRoute: true,
      record: { path: true },
      ...options,
    })
  let stop
  e.nav.queryPose = async () => ((stop ||= runner.stopRoute()), queryPose())
  await assert.rejects(start(), /Stopped before the robot moved/)
  await stop
  assert.equal(modes, 0)
  e.nav.queryPose = queryPose

  await start()
  await until(() => robot.numbers.length, 'the point to go out')
  robot.stands = false
  assert.match((await runner.stopRoute()).run.unconfirmed, /may still be walking/)
  await runner.settled()
  // Its recordings take their time. Until the next point goes out, the stop is still open.
  let go
  ready = () => new Promise((resolve) => (go = resolve))
  robot.status = 0
  await start({ acceptUnconfirmed: true })
  await until(() => go, 'the recordings')
  assert.match(now().unconfirmed, /may still be walking/)
  const asked = robot.cancels
  await until(() => robot.cancels > asked, 'Field to ask again')
  robot.stands = true
  go()
  await until(() => robot.numbers.length === 2, 'the next point')
  assert.deepEqual([now().unconfirmed, now().lastError], ['', ''])
  await runner.stopRoute()
})

test('a stop never reaches a run that somebody starts after it', async (t) => {
  const e = env(t, { points: [{ x: 0, y: 0, dwellSec: 30 }, ...line] })
  const { runner } = e
  const now = () => runner.statusSnapshot().run
  await runner.startRoute(e.route.id, yes)
  await until(() => /waiting/.test(now().pointStatus), 'the wait')
  // The robot takes its time to confirm. Until then the run goes on, so nothing new can start.
  const stop = runner.stopRoute({ inControl: false })
  await delay(20)
  assert.equal(runner.active(), true)
  await assert.rejects(runner.startManual({ record: {} }), /already running/)
  assert.equal((await stop).run.status, 'stopped')
  await runner.settled()
  await runner.startManual({ record: {} })
  // A phone was offline when somebody tapped Stop on it, long before this recording
  await assert.rejects(runner.stopRoute({ age: 60000 }), /for the run before this one/)
  assert.equal(runner.active(), true)
  await runner.stopRoute({ age: 5000 })
  assert.equal(runner.active(), false)
  // The stop of a device that only watches takes back a start that is still on its way
  const { pass } = runner.ready()
  await runner.stopRoute({ inControl: false })
  assert.throws(() => runner.usePass(pass), /too late/)
})

test('a stop right after the start counts, however long the start takes', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ lateStopMs: 50 })
  const { queryPose } = e.nav
  e.nav.queryPose = async () => (await delay(200), queryPose())
  const starting = runner.startRoute(e.route.id, yes)
  const start = performance.now()
  await delay(10)
  const tap = performance.now()
  await starting
  await until(() => e.sent.length, 'the point to go out')
  e.nav.queryPose = queryPose
  // The phone had no connection until now
  await runner.stopRoute({ age: performance.now() - tap })
  assert.equal(runner.active(), false)
  await runner.settled()
  // The same tap means nothing to a run that starts later
  await runner.startManual({ record: {} })
  const late = runner.stopRoute({ age: performance.now() - start })
  await assert.rejects(late, (error) => error.late && /before this one/.test(error.message))
  await runner.stopRoute()
})

test('a robot that walks for somebody else can be stopped during a recording', async (t) => {
  const e = env(t, { points: line })
  const runner = e.open({ stopAgainMs: 10, keepAskingMs: 1000 })
  const now = () => runner.statusSnapshot()
  const { robot, end } = stubborn(e)
  t.after(end)
  const record = async () => {
    robot.stands = false
    await runner.startManual({ record: {} })
    await until(() => now().stray, 'the walking robot')
    robot.cancels = 0
  }
  await record()
  // Field goes on looking for as long as the recording lasts
  await delay(1100)
  assert.deepEqual([now().active, now().stray], [true, true])
  // On its own, the end of the recording says nothing to the robot
  await runner.endRecording()
  assert.deepEqual([now().active, now().stray, robot.cancels], [false, true, 0])
  await assert.rejects(runner.endRecording(), /No recording/)

  // A device that only watches stops the robot and leaves the recording alone
  await record()
  await assert.rejects(runner.stopRoute({ inControl: false }), /may still be walking/)
  assert.deepEqual([now().active, now().stray, robot.cancels], [true, true, 1])
  robot.stands = true
  await runner.stopRoute({ inControl: false })
  assert.deepEqual([now().active, now().stray, robot.cancels], [true, false, 2])
  await assert.rejects(runner.stopRoute({ inControl: false }), /Only the device in control/)
  assert.equal(robot.cancels, 2)

  // It walks again. The device in control stops both, and Field asks until the robot stands.
  robot.stands = false
  await until(() => now().stray, 'the robot to walk again')
  assert.match((await runner.stopRoute()).run.unconfirmed, /may still be walking/)
  assert.deepEqual([now().active, now().stray], [false, true])
  await until(() => robot.cancels > 4, 'Field to ask again')
  robot.stands = true
  await until(() => !now().run.unconfirmed && !now().stray, 'the robot to stand')
})

test('a wait at a point does not follow the clock when it is corrected', async (t) => {
  const e = env(t, { points: [{ x: 0, y: 0, dwellSec: 1 }, ...line] })
  await e.runner.startRoute(e.route.id, yes)
  await until(() => /waiting/.test(e.runner.statusSnapshot().run.pointStatus), 'the wait')
  const { now } = Date
  t.mock.method(Date, 'now', () => now() - 3600000)
  await until(() => e.sent.length === 2, 'the next point')
  await e.runner.stopRoute()
})

test('Field stops the robot before it closes, and leaves a recording without a route alone', async (t) => {
  const e = env(t, { points: line, speed: 0.5 })
  await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 0.1)
  await e.runner.shutDown()
  assert.equal(e.runner.statusSnapshot().run.status, 'stopped')
  assert.equal((await e.nav.queryNavState()).status, 0)
  await assert.rejects(e.runner.startRoute(e.route.id, yes), /closing/)

  const manual = e.open()
  await manual.clearHistory()
  await manual.startManual({ record: {} })
  await manual.shutDown()
  assert.equal(manual.active(), true)
  await manual.stopRoute()
})

test('a run survives a Field restart, and starting again makes a new run', async (t) => {
  const sessions = {
    list: () => [{ id: 's1', site: 'Yard', floor: '', sections: [{ map: MAP }] }],
  }
  const e = env(t, { points: line, sessions })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await passed(e.nav, 'x', 2)
  // The state on disk while moving is what a crash leaves behind
  const file = join(e.config, 'runs', run.runId + '.json')
  const crash = readFileSync(file, 'utf8')
  await e.runner.stopRoute()
  await e.runner.settled()
  writeFileSync(file, crash)
  e.sent.length = 0

  const next = e.open()
  assert.equal(next.active(), false)
  assert.equal(next.statusSnapshot().run.status, 'interrupted')
  await delay(50)
  assert.deepEqual(e.sent, [])
  assert.equal(next.listRuns()[0].site, 'Yard')

  // Start again leaves the old run as it was
  await until(() => !next.statusSnapshot().run.unconfirmed, 'the robot to confirm')
  await next.startRoute(e.route.id, yes)
  await next.settled()
  assert.deepEqual(
    next.listRuns().map((r) => r.status),
    ['completed', 'interrupted'],
  )
  await next.clearHistory()
  assert.equal(next.statusSnapshot().run.status, 'idle')
  assert.equal(e.open().statusSnapshot().run.status, 'idle')

  // The older one can still be finished
  await next.continueRun(run.runId, { ...yes, acceptOffRoute: true })
  await next.settled()
  assert.deepEqual(
    next.listRuns().map((r) => r.status),
    ['completed', 'completed'],
  )
  const saved = readdirSync(join(e.config, 'runs')).filter((name) => name.endsWith('.json'))
  assert.equal(saved.length, 2)
})

test('recordings start before the robot moves, stop with it and belong to their part', async (t) => {
  const record = { path: true, cameras: ['front', 'rear'] }
  let problem = [{ id: 'rear', text: 'The rear camera is not sending pictures.' }]
  const e = env(t, {
    points: line,
    capture: practiceCapture({ fail: (c) => (c.cameras.includes('rear') ? problem : []) }),
  })
  const { run } = await e.runner.startRoute(e.route.id, { ...yes, record })
  await e.runner.settled()
  const failed = e.runner.statusSnapshot().run
  assert.equal(failed.status, 'failed')
  assert.match(failed.lastError, /rear camera.*did not move/)
  assert.deepEqual(e.sent, [])
  assert.ok(failed.parts[0].files.every((f) => f.state === 'saved'))

  problem = []
  await e.runner.continueRun(run.runId, { ...yes, record: { path: true, cameras: ['front'] } })
  await passed(e.nav, 'x', 2)
  const live = await e.runner.runDetail(run.runId)
  assert.deepEqual(
    live.run.parts[1].files.map((f) => [f.kind, f.state]),
    [
      ['path', 'recording'],
      ['camera', 'recording'],
    ],
  )
  await e.runner.stopRoute()
  await e.runner.settled()
  await e.runner.continueRun(run.runId, { ...yes, record })
  await e.runner.settled()
  const { run: saved } = await e.runner.runDetail(run.runId)
  assert.deepEqual(
    saved.parts.map((p) => p.files.length),
    [2, 2, 3],
  )
  assert.ok(saved.parts.flatMap((p) => p.files).every((f) => f.state === 'saved'))
  // A soft stop afterwards must not rewrite the finished run
  await e.runner.emergencyStop()
  assert.equal(e.runner.statusSnapshot().run.status, 'completed')
})

test('live capture closes only its own recordings and reports what is on disk', async (t) => {
  const e = env(t, { points: line })
  let folder = ''
  let feeds = []
  let sending = true
  const calls = []
  const recording = {
    configured: ['front', 'rear'],
    feeds: () => feeds,
    status: async () => ({
      tracking: !!folder,
      folder,
      cameras: feeds.map((f) => ({ name: f.name, receiving: sending })),
    }),
    async operate(op) {
      calls.push(op)
      if (op === 'start') {
        folder = 'route-20261222-101010'
        mkdirSync(join(e.dirs.tracks, folder))
        writeFileSync(join(e.dirs.tracks, folder, folder + '_0.db3'), 'data')
        return folder
      }
      writeFileSync(join(e.dirs.tracks, folder, 'metadata.yaml'), 'ok')
      folder = ''
    },
    async startCameras(names) {
      feeds = names.map((name) => ({ name, epoch: 77 }))
      for (const name of names)
        writeFileSync(join(e.dirs.cameras, `${name}_t77_p01.mkv.part`), 'video')
      return 77
    },
    async stopCameras(epoch) {
      calls.push('cameras ' + epoch)
      feeds = feeds.filter((f) => f.epoch !== epoch)
    },
  }
  const capture = fieldCapture({ recording, dirs: e.dirs, readyMs: 30, pollMs: 5 })
  const choice = { path: true, cameras: ['front', 'rear'] }
  const signal = new AbortController().signal
  const states = async (h) => (await capture.inspect(h)).map((f) => f.state)

  const handles = {}
  let saves = 0
  await capture.start(choice, handles, () => saves++, signal)
  assert.equal(saves, 2)
  assert.deepEqual(await states(handles), ['recording', 'recording', 'recording'])
  // One camera closed its clip, the other was cut off
  writeFileSync(join(e.dirs.cameras, 'front_t77_p01.mkv'), 'video')
  rmSync(join(e.dirs.cameras, 'front_t77_p01.mkv.part'))
  assert.equal(await capture.stop(handles), '')
  assert.deepEqual(await states(handles), ['saved', 'saved', 'incomplete'])
  assert.deepEqual(calls.sort(), ['cameras 77', 'start', 'stop'])

  // A path started by hand afterwards is left alone
  folder = 'route-20261222-111111'
  await capture.stop(handles)
  assert.equal(calls.filter((c) => c === 'stop').length, 1)
  // Every recorder is tried and each problem is named
  const [busy, ...others] = await capture.start(choice, {}, () => {}, signal)
  assert.match(busy.text, /already running/)
  assert.deepEqual(others, [])

  folder = ''
  sending = false
  const silent = {}
  assert.deepEqual(
    await capture.start({ path: false, cameras: ['rear'] }, silent, () => {}, signal),
    [{ id: 'rear', text: 'The rear camera is not sending pictures.' }],
  )
  assert.deepEqual(silent.cameras, { names: ['rear'], epoch: 77 })

  // The recorder may run although its start was not confirmed. The run must still own it.
  recording.operate = async () => {
    folder = 'route-20261222-121212'
    throw new FieldError('Path stream unconfirmed.')
  }
  const unsure = {}
  const [unconfirmed] = await capture.start({ path: true, cameras: [] }, unsure, () => {}, signal)
  assert.match(unconfirmed.text, /unconfirmed/)
  assert.equal(unsure.path.folder, 'route-20261222-121212')
  assert.deepEqual(await states({ path: { folder: 'route-20260101-000000' } }), ['missing'])
})

test('the robot path is saved with the run and survives a cut-off line', async (t) => {
  const e = env(t, { points: line })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await e.runner.settled()
  const { track } = await e.runner.viewRun(run.runId)
  assert.ok(track.length > 5)
  assert.ok(track.every((row) => row[0] === 1 && row.length === 6))
  assert.ok(track.at(-1)[2] > 3.5)
  appendFileSync(join(e.config, 'runs', run.runId + '.track'), '[1,17')
  assert.equal((await e.open().viewRun(run.runId)).track.length, track.length)
  assert.equal(e.runner.listRuns().length, 1)
})

test('the run timeline skips the time between parts and follows the robot clock', () => {
  const run = {
    parts: [
      { n: 1, startedAt: 10_000, endedAt: 14_000 },
      { n: 2, startedAt: 90_000, endedAt: 96_000 },
    ],
  }
  const line1 = timeline(run)
  assert.equal(line1.length, 10_000)
  assert.deepEqual(line1.clock(3_000), { part: 1, t: 13_000 })
  assert.deepEqual(line1.clock(4_000), { part: 2, t: 90_000 })
  assert.deepEqual(line1.clock(10_000), { part: 2, t: 96_000 })
  assert.equal(line1.position(92_000, 2), 6_000)
  // Turning through 180 degrees takes the short way round
  const track = [
    [1, 10, 0, 0, 3, 0],
    [1, 12, 2, 0, -3, 0],
    [2, 90, 9, 9, 0, 0],
  ]
  const pose = poseAt(track, 1, 11_000)
  assert.equal(pose.x, 1)
  assert.ok(Math.abs(Math.abs(pose.yaw) - Math.PI) < 0.001)
  assert.equal(poseAt(track, 1, 99_000).x, 2)
  assert.equal(poseAt(track, 3, 0), null)
})

test('camera clips become seekable MP4s without touching the original', async (t) => {
  const log =
    "Input #0, rtsp, from 'rtsp://x':\n  Duration: N/A, start: 1766381234.567890, bitrate: N/A"
  assert.equal(firstFrame(log), 1766381234568)
  assert.equal(firstFrame('Duration: 00:00:02.00, start: 0.000000'), 0)

  const e = env(t, { points: line })
  const clip = join(e.dirs.cameras, 'front_t77_p01.mkv')
  const encode = (codec, file) =>
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=15:duration=2'],
      ...['-c:v', codec, ...(codec === 'libx265' ? ['-x265-params', 'log-level=error'] : [])],
      ...['-pix_fmt', 'yuv420p', file],
    ])
  encode('libx265', clip)
  const original = readFileSync(clip)
  const player = clipPlayer({ dirs: e.dirs })
  const ready = async (format, id = 'cameras/front_t77_p01.mkv') => {
    let state
    await until(async () => (state = await player.prepare(id, format)).ready, 'the clip')
    return state.format
  }
  assert.equal(await ready('copy'), 'copy')
  assert.equal(await ready('auto'), 'h264')
  encode('libx264', join(e.dirs.cameras, 'rear_t77_p01.mkv'))
  assert.equal(await ready('auto', 'cameras/rear_t77_p01.mkv'), 'copy')
  const made = (name) => readFileSync(join(e.dirs.cameras, '.playback', name))
  assert.ok(made('front_t77_p01.copy.mp4').includes('hvc1'))
  assert.ok(made('front_t77_p01.h264.mp4').includes('avc1'))
  assert.deepEqual(readFileSync(clip), original)
  // The playback copies stay out of Files
  const { files } = await catalog('cameras', e.dirs)
  assert.deepEqual(files.map((f) => f.name).sort(), ['front_t77_p01.mkv', 'rear_t77_p01.mkv'])

  const server = createServer((req, res) =>
    player.send('cameras/front_t77_p01.mkv', 'copy', req, res).catch(() => res.destroy()),
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const whole = made('front_t77_p01.copy.mp4')
  const get = async (range) => {
    const r = await fetch('http://127.0.0.1:' + server.address().port, { headers: { range } })
    return [r.status, r.headers.get('content-range'), Buffer.from(await r.arrayBuffer())]
  }
  assert.deepEqual(await get('bytes=10-19'), [
    206,
    `bytes 10-19/${whole.length}`,
    whole.subarray(10, 20),
  ])
  assert.deepEqual((await get('bytes=-5'))[2], whole.subarray(-5))
  assert.equal((await get(`bytes=${whole.length}-`))[0], 416)

  await assert.rejects(player.prepare('maps/' + MAP + '/occ_grid.yaml', 'copy'), /finished camera/)
  await assert.rejects(player.prepare('cameras/../x.mkv', 'copy'), /Unknown folder/)
  await assert.rejects(player.prepare('cameras/front_t77_p01.mkv', 'exe'), /Unknown video/)
  writeFileSync(join(e.dirs.cameras, 'rear_t78_p01.mkv'), 'not a video')
  await assert.rejects(ready('copy', 'cameras/rear_t78_p01.mkv'), /could not be prepared/)
})

const everything = { path: true, cameras: ['front', 'rear'], x5: true }
const quick = { staleMs: 0, settleMs: 0 }
const files = (run, part = 0) => run.parts[part].files.map((f) => [f.camera || f.kind, f.state])

test('a manual run records without moving the robot and continues as one record', async (t) => {
  const x5 = x5Camera(practiceX5(), quick)
  const e = env(t, { points: line, capture: practiceCapture({ x5 }) })
  const commands = []
  for (const name of ['setNavigationMode', 'cancelTask', 'issuePoint', 'softStop'])
    e.nav[name] = async () => commands.push(name)
  const { run } = await e.runner.startManual({ name: ' Roof walk ', record: everything })
  await until(() => e.runner.statusSnapshot().run.status === 'running', 'recording')
  await delay(60) // long enough for the first positions
  await assert.rejects(e.runner.startManual({}), /already recording/)
  await assert.rejects(e.runner.startRoute(e.route.id, yes), /already recording/)
  await e.runner.stopRoute()
  await e.runner.settled()
  const stopped = e.runner.statusSnapshot().run
  assert.equal(stopped.routeName, 'Roof walk')
  assert.equal(stopped.status, 'stopped')
  assert.equal(stopped.canContinue, true)

  await e.runner.continueRun(run.runId, { record: { path: true } })
  await until(() => e.runner.statusSnapshot().run.status === 'running', 'recording again')
  await delay(60)
  await e.runner.stopRoute()
  await e.runner.settled()
  const { run: saved } = await e.runner.runDetail(run.runId)
  assert.deepEqual(files(saved), [
    ['path', 'saved'],
    ['front', 'saved'],
    ['rear', 'saved'],
    ['x5', 'oncamera'],
  ])
  assert.deepEqual(files(saved, 1), [['path', 'saved']])
  assert.ok(saved.parts[0].files.at(-1).start >= saved.parts[0].startedAt)
  const { track } = await e.runner.viewRun(run.runId)
  assert.deepEqual([...new Set(track.map((r) => r[0]))], [1, 2])

  await e.runner.clearHistory()
  const [row] = e.runner.listRuns()
  assert.deepEqual([row.status, row.kind, row.unsaved], ['completed', 'manual', 0])
  await assert.rejects(e.runner.continueRun(run.runId, {}), /nothing left/)
  assert.deepEqual(commands, [])
})

test('a manual run names the recorder that failed, keeps the others and saves later gaps', async (t) => {
  const link = practiceX5()
  const x5 = x5Camera(link, quick)
  const rear = [{ id: 'rear', text: 'The rear camera is not sending pictures.' }]
  const e = env(t, { points: line, capture: practiceCapture({ x5, fail: () => rear }) })
  const runner = e.open({ watchMs: 10 })
  const { run } = await runner.startManual({ record: everything })
  await until(() => runner.statusSnapshot().run.live.length === 4, 'the recorder list')
  const now = runner.statusSnapshot().run
  assert.equal(now.status, 'running')
  assert.match(now.lastError, /rear camera/)
  assert.deepEqual(
    now.live.map((r) => [r.id, r.ok]),
    [
      ['path', true],
      ['front', true],
      ['rear', false],
      ['x5', true],
    ],
  )
  const x5Gaps = async () =>
    (await runner.runDetail(run.runId)).run.parts[0].gaps.filter((g) => g.id === 'x5')
  link.set({ reach: false })
  await until(async () => (await x5Gaps()).length === 1, 'the lost contact')
  link.set({ reach: true })
  await until(async () => (await x5Gaps())[0].to > 0, 'the contact again')

  // The X5 goes out of reach before Stop. The run says so and asks again later.
  link.set({ reach: false })
  await runner.stopRoute()
  await runner.settled()
  const lost = (await runner.runDetail(run.runId)).run.parts[0]
  assert.equal(lost.files.at(-1).state, 'unconfirmed')
  assert.match(lost.problem, /Could not confirm that the X5 stopped/)
  link.set({ reach: true })
  await runner.clearHistory()
  const closed = (await runner.runDetail(run.runId)).run.parts[0]
  assert.equal(closed.files.at(-1).state, 'oncamera')
  assert.equal((await link.status()).recording, false)
})

test('a mark that waited on the phone gets the place where the robot was at the tap', async (t) => {
  const e = env(t, { points: line, speed: 0.1 })
  const { run } = await e.runner.startRoute(e.route.id, yes)
  await until(() => e.runner.statusSnapshot().pose?.x > 0.3, 'the robot to walk')
  const { x } = e.runner.statusSnapshot().pose
  const tapped = Date.now()
  await until(() => e.runner.statusSnapshot().pose.x > x + 0.3, 'the robot to walk on')
  // A short wait counts too. The robot does not stand where it was at the tap.
  const soon = await e.runner.mark({ id: run.runId, ago: Date.now() - tapped })
  assert.ok(Math.abs(soon.mark.pose.x - x) < 0.2, `${soon.mark.pose.x} is not ${x}`)
  e.runner.removeMark(run.runId, soon.mark.id)
  await e.runner.stopRoute()
  await e.runner.settled()
  await e.runner.clearHistory()
  // The run is over and off the screen by the time the mark arrives, twice, and with a description the second time
  const id = '0b9c8f0e-3c1d-4a57-9e0b-1f2a3b4c5d6e'
  const send = (more) =>
    e.runner.mark({ id: run.runId, mark: id, ago: Date.now() - tapped, ...more })
  const { mark } = await send()
  assert.ok(Math.abs(mark.t - tapped) < 50)
  assert.ok(Math.abs(mark.pose.x - x) < 0.2, `${mark.pose.x} is not ${x}`)
  assert.equal((await send({ note: ' Leak ' })).mark.note, 'Leak')
  assert.equal((await send()).mark.note, 'Leak')
  // An earlier tap that arrives later goes first. Long before the run there is no position.
  const early = await e.runner.mark({
    id: run.runId,
    mark: id.replace('0b', '1b'),
    ago: Date.now() - tapped + 60000,
  })
  assert.deepEqual([early.mark.pose, early.mark.part], [null, 1])
  const { marks } = (await e.runner.runDetail(run.runId)).run
  assert.deepEqual(
    marks.map((m) => m.t),
    [early.mark.t, mark.t],
  )
  await assert.rejects(e.runner.mark({ id: run.runId, mark: '../x' }), /Invalid mark/)
  await assert.rejects(e.runner.mark({ id: run.runId, ago: 8 * 24 * 3600000 }), /a week old/)
  await assert.rejects(e.runner.mark({ id: id, mark: id }), /Run not found/)
})

test('marks keep the moment and the place, and can be described later', async (t) => {
  const e = env(t, { points: line, start: { x: 2, y: 3, yaw: 1 } })
  await assert.rejects(e.runner.mark(), /Start a run first/)
  const { run } = await e.runner.startManual({})
  await until(() => e.runner.statusSnapshot().run.status === 'running', 'recording')
  const { mark } = await e.runner.mark()
  assert.deepEqual([mark.pose.x, mark.pose.y, mark.part], [2, 3, 1])
  e.nav.queryPose = async () => {
    throw Error('no answer')
  }
  await delay(2100)
  const blind = (await e.runner.mark()).mark
  assert.equal(blind.pose, null)
  await e.runner.stopRoute()
  await e.runner.settled()
  await e.runner.clearHistory()
  e.runner.describeMark(run.runId, mark.id, ' Water on the floor ')
  e.runner.removeMark(run.runId, blind.id)
  assert.throws(() => e.runner.describeMark(run.runId, blind.id, 'x'), /not found/)
  assert.throws(() => e.runner.describeMark(run.runId, mark.id, 'x'.repeat(501)), /500/)
  const { run: saved } = await e.open().runDetail(run.runId)
  assert.deepEqual(
    saved.marks.map((m) => m.note),
    ['Water on the floor'],
  )
})

test('a route does not start the robot while the X5 is busy, and never stops a clip it did not start', async (t) => {
  const link = practiceX5()
  await link.start()
  const e = env(t, { points: line, capture: practiceCapture({ x5: x5Camera(link, quick) }) })
  await e.runner.startRoute(e.route.id, { ...yes, record: { x5: true } })
  await e.runner.settled()
  assert.match(
    e.runner.statusSnapshot().run.lastError,
    /X5 is already recording.*robot did not move/,
  )
  assert.deepEqual(e.sent, [])
  assert.equal((await link.status()).recording, true)
})

test('a camera without a battery reading still records', async () => {
  const capture = practiceCapture({ x5: x5Camera(practiceX5({ battery: null }), quick) })
  const handles = {}
  assert.deepEqual(await capture.start({ x5: true, cameras: [] }, handles, () => {}), [])
  const [row] = await capture.watch({ x5: true, cameras: [] }, handles)
  assert.deepEqual([row.ok, row.text], [true, 'Recording'])
  assert.ok(Date.now() - row.since < 5000)
})

test('the helper link speaks to the Bluetooth program and survives its end', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-x5-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  const program = join(dir, 'helper.mjs')
  // Answers in the format of workshop/lib/x5ble.py serve
  writeFileSync(
    program,
    `import { createInterface } from 'node:readline'
     let recording = false
     const say = (o) => console.log(JSON.stringify(o))
     console.log('Welcome to this computer')
     say({ ready: true, name: 'X5 TEST' })
     for await (const line of createInterface({ input: process.stdin })) {
       const { id, op } = JSON.parse(line)
       if (op === 'start') recording = true
       if (op === 'stop') {
         recording = false
         say({ id, ok: true, recording, file: ' /DCIM/VID_20261222_140000_00_001.insv' })
         process.exit(0)
       }
       say(op === 'wifi-on' ? { id, ok: false, error: 'no' } : { id, ok: true, recording, battery: 87 })
     }`,
  )
  const link = helperLink({ command: [process.execPath, program] })
  t.after(() => link.close())
  const x5 = x5Camera(link, quick)
  assert.equal((await x5.check()).battery, 87)
  await x5.start(() => {})
  assert.equal(x5.snapshot().recording, true)
  // The program ends right after its answer. The next question opens it again.
  assert.equal((await x5.stop()).file, 'VID_20261222_140000_00_001.insv')
  assert.equal(x5.snapshot().recording, false)

  const missing = x5Camera(helperLink({ command: [join(dir, 'nothing')] }), quick)
  await assert.rejects(missing.check(), /No contact with the X5/)
  const silent = x5Camera({ name: 'Silent', status: () => new Promise(() => {}) }, { answerMs: 20 })
  await assert.rejects(silent.check(), /did not answer/)
})

test('battery and card space are read on request, with their time, and never during a run', async (t) => {
  const link = practiceX5({
    battery: null,
    details: { battery: 64, card: 'pass', free: 5, total: 9 },
  })
  const x5 = x5Camera(link, quick)
  const e = env(t, { points: line, capture: practiceCapture({ x5 }) })
  await x5.check()
  assert.equal(e.runner.readX5().x5.reading, true)
  await until(() => !x5.snapshot().reading, 'the reading')
  const { at, ...details } = x5.snapshot().details
  assert.deepEqual(details, {
    battery: 64,
    card: 'pass',
    free: 5,
    total: 9,
    clips: [],
    problem: '',
  })
  assert.ok(Date.now() - at < 5000)
  link.set({ reach: false })
  await x5.readDetails()
  assert.match(x5.snapshot().details.problem, /No contact with the X5/)
  // The last good reading stays, with its own time
  assert.deepEqual([x5.snapshot().details.battery, x5.snapshot().details.at], [64, at])
  link.set({ reach: true })
  await e.runner.startManual({ record: { x5: true } })
  assert.throws(() => e.runner.readX5(), /before a run or after it/)
  await until(() => e.runner.statusSnapshot().run.status === 'running', 'recording')
  await e.runner.stopRoute()
  await e.runner.settled()
})

test('clips on the X5 card belong to runs by name, and a missing clip is noticed', async (t) => {
  const kept = []
  const details = { battery: 64, card: 'pass', free: 5, total: 9 }
  const link = practiceX5({ details })
  const keep = { read: () => null, write: (d) => kept.push(d) }
  const x5 = x5Camera(link, { ...quick, keep })
  const e = env(t, { points: line, capture: practiceCapture({ x5 }) })
  const { run } = await e.runner.startManual({ name: 'Roof', record: { x5: true } })
  await until(() => e.runner.statusSnapshot().run.status === 'running', 'recording')
  await delay(20)
  await e.runner.stopRoute()
  await e.runner.settled()
  const state = async () => (await e.runner.runDetail(run.runId)).run.parts[0].files[0].state
  // Not read yet, so Field only knows that it was recorded
  assert.equal(await state(), 'oncamera')
  assert.equal((await e.runner.x5Clips()).clips, null)
  await x5.readDetails()
  const { clips } = await e.runner.x5Clips()
  assert.equal(clips.length, 1)
  assert.deepEqual(clips[0].run, { runId: run.runId, name: 'Roof', part: 1 })
  assert.equal(await state(), 'oncard')
  assert.equal(kept.at(-1).clips[0].name, clips[0].name)
  // The ordinary status leaves the list out
  assert.equal('clips' in (await e.runner.recorders()).x5.details, false)
  // The same reading without the clip
  const bare = x5Camera({ ...link, details: async () => ({ ...details, clips: [] }) }, quick)
  await bare.readDetails()
  const files = await practiceCapture({ x5: bare }).inspect({
    x5: { sentAt: 1, startedAt: 1, stoppedAt: 2, file: 'example-x5-1.insv' },
  })
  assert.equal(files[0].state, 'notoncard')
})

test('an X5 recording over half an hour is not reported as one complete clip', async () => {
  const file = 'example-x5-1.insv'
  const clips = [{ name: file, bytes: 9, preview: 1 }]
  const x5 = x5Camera({ ...practiceX5(), details: async () => ({ battery: 64, clips }) }, quick)
  await x5.readDetails()
  const look = async (minutes) => {
    const clip = { sentAt: 1, startedAt: 1, stoppedAt: 1 + minutes * 60e3, file }
    const files = await practiceCapture({ x5 }).inspect({ x5: clip })
    const { parts } = runRecord({ parts: [{ n: 1, capture: { x5: clip }, files }] })
    return [files[0].state, /every 30 minutes/.test(files[0].note), parts[0].recordings[0].complete]
  }
  assert.deepEqual(await look(29), ['oncard', false, true])
  assert.deepEqual(await look(31), ['oncamera', true, false])
})

test('the run record names the X5 clip and its preview for the Wizard and the phone', () => {
  const x5 = { file: 'VID_20261222_152933_00_042.insv', startedAt: 10, stoppedAt: 90 }
  const record = runRecord({
    runId: 'r',
    routeName: 'Roof',
    kind: 'manual',
    map: 'm',
    status: 'stopped',
    startedAt: 5,
    endedAt: 95,
    secret: 'stays on the robot',
    parts: [
      {
        n: 1,
        startedAt: 5,
        endedAt: 95,
        capture: { x5 },
        gaps: [{ id: 'x5', from: 20, to: 30, text: 'No contact' }],
        files: [
          { kind: 'path', name: 'track-1', bytes: 7, state: 'saved' },
          { kind: 'camera', camera: 'front', name: 'front camera', bytes: 0, state: 'missing' },
          { kind: 'x5', name: x5.file, bytes: 0, start: 10, end: 90, state: 'oncamera' },
        ],
      },
      // The X5 stopped by itself, so nobody knows the name
      {
        n: 2,
        startedAt: 100,
        capture: { x5: { file: '' } },
        files: [{ kind: 'x5', name: 'X5 clip', bytes: 0, start: 100, end: 0, state: 'oncamera' }],
      },
    ],
    marks: [{ id: 'a', t: 50, part: 1, note: 'Leak', pose: { x: 1, y: 2, z: 0, yaw: 0, loc: 0 } }],
  })
  assert.deepEqual([record.format, record.version], ['robot360-run', 1])
  assert.deepEqual(record.run, {
    id: 'r',
    name: 'Roof',
    kind: 'manual',
    site: '',
    floor: '',
    map: 'm',
    status: 'stopped',
    finished: false,
    startedAt: 5,
    endedAt: 95,
  })
  const [path, front, clip] = record.parts[0].recordings
  assert.equal(path.folder, 'track-1')
  assert.equal(front.file, '')
  assert.deepEqual(clip, {
    kind: 'x5',
    files: [{ name: x5.file, preview: previewName(x5.file), bytes: 0 }],
    complete: true,
    start: 10,
    end: 90,
    state: 'oncamera',
  })
  assert.deepEqual(record.parts[0].gaps, [{ recorder: 'x5', from: 20, to: 30, text: 'No contact' }])
  const unnamed = record.parts[1].recordings[0]
  assert.deepEqual([unnamed.files, unnamed.complete], [[], false])
  assert.deepEqual(record.marks[0].pose, { x: 1, y: 2, z: 0, yaw: 0 })
})

test('Stop does not wait for a camera that is still waking up', async (t) => {
  const link = practiceX5()
  link.set({ asleep: true })
  let finish
  const awake = link.wake
  link.wake = () => new Promise((resolve) => (finish = resolve)).then(awake)
  const x5 = x5Camera(link, quick)
  const e = env(t, { points: line, capture: practiceCapture({ x5 }) })
  await e.runner.startManual({ record: { x5: true } })
  await until(() => finish, 'the wake signal')
  assert.equal(x5.snapshot().waking, true)
  await e.runner.stopRoute()
  await e.runner.settled()
  assert.equal(e.runner.statusSnapshot().run.status, 'stopped')
  finish()
  await until(() => !x5.snapshot().waking, 'the camera')
  await delay(20)
  assert.equal((await link.status()).recording, false)
  link.wake = awake
  // Awake now, so the same run records
  const { run } = e.runner.statusSnapshot()
  await e.runner.continueRun(run.runId, { record: { x5: true } })
  await until(async () => (await link.status()).recording, 'the X5 recording')
  await e.runner.stopRoute()
  await e.runner.settled()
})
