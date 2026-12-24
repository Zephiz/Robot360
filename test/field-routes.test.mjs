import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import { Deframer, encode } from '../workshop/lib/robotproto.mjs'
import {
  buildNavTaskItems,
  createNavClient,
  GAIT,
  NAV_MODE,
  POINT_KIND,
  practiceNavClient,
  SPEED,
} from '../field/nav.mjs'
import { createRouteRunner, simplifyPath, validateRoute } from '../field/routes.mjs'
import { library } from '../field/api.mjs'
import { serveField } from '../field/server.mjs'
import { createAccess, createTries } from '../field/access.mjs'
import { createField, journal } from '../field/session.mjs'
import { practiceDriver } from '../field/driver.mjs'
import { mapClickWorld, routeGrid } from '../field/route-map.js'

const PASS_MS = 400

test('route taps respect padding, downsampling and the original map height', () => {
  const headers = new Headers({
    'X-Grid-Step': '4',
    'X-Source-Height': '199',
    'X-Grid-Resolution': '0.25',
    'X-Grid-Origin': '-20,-10',
  })
  const canvas = {
    width: 100,
    height: 50,
    getBoundingClientRect: () => ({ left: 10, top: 20, width: 200, height: 200 }),
  }
  const g = routeGrid(headers, { canvas })
  // The 2:1 map fits in a square preview with 50 pixels of padding above and below.
  assert.equal(mapClickWorld({ clientX: 60, clientY: 69 }, g), null)
  const point = mapClickWorld({ clientX: 60, clientY: 110 }, g)
  assert.deepEqual(point, [5, 19.75])
  assert.deepEqual(g.worldToPx(...point), [25, 20])
})

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-routes-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const sampleGrid = Buffer.concat([
  Buffer.from('P5\n# test\n3 2\n255\n'),
  Buffer.from([10, 35, 0, 128, 255, 13]),
])

function makeMapEnv(t, { name = 'site-l1-20261218-100000', jump = false } = {}) {
  const root = scratch(t)
  const dirs = {
    maps: join(root, 'maps'),
    tracks: join(root, 'tracks'),
    trash: join(root, 'trash'),
  }
  const mapDir = join(dirs.maps, name)
  const session = join(mapDir, '.sessions', 'session_0')
  mkdirSync(session, { recursive: true })
  mkdirSync(dirs.tracks, { recursive: true })
  writeFileSync(join(mapDir, 'occ_grid.pgm'), sampleGrid)
  writeFileSync(join(mapDir, 'occ_grid.yaml'), 'resolution: 0.05\norigin: [-2.0, -2.0, 0]\n')
  writeFileSync(
    join(session, 'poses.txt'),
    jump ? '0 0 0 0\n1 34.5 0 0\n' : '0 0 0 0\n1 1 0 0\n2 2 0.1 0\n3 2 1.5 0\n',
  )
  symlinkSync(mapDir, join(dirs.maps, 'active'), 'junction')
  return { root, dirs, name }
}

test('buildNavTaskItems enforces V1.3.1 Auto-mode flat gait and low speed', () => {
  const auto = buildNavTaskItems(
    {
      x: 1.23456,
      y: -2.5,
      z: 0,
      yaw: 0.5,
      kind: POINT_KIND.TASK,
      navMode: NAV_MODE.AUTO,
      gait: GAIT.STAIR,
      speed: SPEED.HIGH,
      obsMode: 1,
    },
    3,
  )
  assert.equal(auto.Value, 3)
  assert.equal(auto.NavMode, NAV_MODE.AUTO)
  assert.equal(auto.Gait, GAIT.FLAT)
  assert.equal(auto.Speed, SPEED.LOW)
  assert.equal(auto.ObsMode, 1)
  assert.equal(auto.PosX, 1.2346)

  const straight = buildNavTaskItems(
    {
      x: 2,
      y: 1,
      kind: POINT_KIND.TRANSITION,
      navMode: NAV_MODE.STRAIGHT,
      gait: GAIT.STAIR,
      speed: SPEED.HIGH,
    },
    1,
  )
  assert.equal(straight.NavMode, NAV_MODE.STRAIGHT)
  assert.equal(straight.Gait, GAIT.STAIR)
  assert.equal(straight.Speed, SPEED.HIGH)
})

test('TCP nav client talks M20 V1.3.1 frames, handles async 1003/1 replies, cancel and soft E-stop', async (t) => {
  const seen = []
  let activeTask = null
  const mock = net.createServer((sock) => {
    const df = new Deframer()
    sock.on('data', (chunk) => {
      for (const m of df.push(chunk)) {
        if (!m.ok) continue
        seen.push({ type: m.type, command: m.command, items: m.items })
        if (m.type === 1007 && m.command === 2) {
          sock.write(
            encode(1007, 2, m.id, {
              PosX: 1.25,
              PosY: -0.5,
              PosZ: 0,
              Roll: 0,
              Pitch: 0,
              Yaw: 0.25,
              Location: 0,
              Confidence: 0.99,
              Relocation: 1,
            }),
          )
        } else if (m.type === 1101 && m.command === 5) {
          sock.write(encode(1101, 5, m.id, { ErrorCode: 0, ErrorMessage: 'ok' }))
        } else if (m.type === 2101 && m.command === 1) {
          sock.write(encode(2101, 1, m.id, { ErrorCode: 0 }))
        } else if (m.type === 1003 && m.command === 1) {
          // Send immediate CallStatus OK first (like real M20 firmware)
          sock.write(encode(1003, 1, m.id, { ErrorCode: 0, ErrorMessage: 'accepted' }))
          const val = m.items.Value
          if (val === 1) {
            // Normal arrival echoing header id
            setTimeout(() => {
              sock.write(encode(1003, 1, m.id, { Value: 1, Status: 0, ErrorCode: 0x2300 }))
            }, 20)
          } else if (val === 2) {
            // Async arrival with a different header id (server counter 9999)
            setTimeout(() => {
              sock.write(encode(1003, 1, 9999, { Value: 2, Status: 0, ErrorCode: 0x2300 }))
            }, 20)
          } else if (val === 3) {
            // Obstacle error
            setTimeout(() => {
              sock.write(encode(1003, 1, m.id, { Value: 3, Status: 0, ErrorCode: 0xa34b }))
            }, 20)
          } else if (val === 4) {
            // Stays navigating until 1004/1 cancels it
            activeTask = { id: m.id, value: 4, sock }
          }
        } else if (m.type === 1004 && m.command === 1) {
          sock.write(encode(1004, 1, m.id, { ErrorCode: 0 }))
          if (activeTask) {
            activeTask.sock.write(
              encode(1003, 1, activeTask.id, {
                Value: activeTask.value,
                Status: 0,
                ErrorCode: 0x2302,
              }),
            )
            activeTask = null
          }
        } else if (m.type === 2 && m.command === 22) {
          sock.write(encode(2, 22, m.id, { ErrorCode: 0, ErrorMessage: 'stopped' }))
        }
      }
    })
  })
  mock.listen(0, '127.0.0.1')
  await once(mock, 'listening')
  t.after(() => mock.close())

  const client = createNavClient({ host: '127.0.0.1', port: mock.address().port })
  t.after(() => client.close())

  const pose = await client.queryPose()
  assert.equal(pose.x, 1.25)
  assert.equal(pose.loc, 0)

  assert.equal((await client.setNavigationMode()).ok, true)
  assert.equal((await client.initLocation({ x: 1.5, y: -0.75, yaw: 1.57 })).ok, true)
  assert.ok(
    seen.some(
      (s) => s.type === 2101 && s.command === 1 && s.items.PosX === 1.5 && s.items.PosY === -0.75,
    ),
  )

  const p1 = await client.issuePoint({ x: 1, y: 0 }, 1)
  assert.equal(p1.ok, true)
  assert.equal(p1.errorCode, 0x2300)

  const p2 = await client.issuePoint({ x: 2, y: 0 }, 2)
  assert.equal(p2.ok, true)
  assert.equal(p2.value, 2)

  const p3 = await client.issuePoint({ x: 3, y: 0 }, 3)
  assert.equal(p3.ok, false)
  assert.equal(p3.errorCode, 0xa34b)
  assert.match(p3.errorName, /obstacle/i)

  const p4Promise = client.issuePoint({ x: 4, y: 0 }, 4)
  await new Promise((r) => setTimeout(r, 25))
  const cancel = await client.cancelTask()
  assert.equal(cancel.ok, true)
  const p4 = await p4Promise
  assert.equal(p4.cancelled, true)
  assert.equal(p4.errorCode, 0x2302)

  assert.equal((await client.softStop()).ok, true)
  assert.ok(seen.some((s) => s.type === 1101 && s.command === 5 && s.items.Mode === 1))
  assert.ok(seen.some((s) => s.type === 2 && s.command === 22 && s.items.MotionParam === 2))
})

test('simplifyPath and validateRoute enforce bounds, names, point counts and auto yaw', () => {
  const dense = [
    [0, 0],
    [0.5, 0.02],
    [1.0, 0.01],
    [2.0, 0],
    [2.02, 1.0],
    [2.0, 2.0],
  ]
  const pts = simplifyPath(dense, { toleranceM: 0.15, minStepM: 0.5 })
  assert.equal(pts.length, 3)
  assert.equal(pts[0].x, 0)
  assert.equal(pts[1].x, 2)
  assert.equal(pts[2].y, 2)
  assert.equal(pts[2].kind, POINT_KIND.TASK)

  assert.throws(() => validateRoute({ name: '../bad', map: 'm', points: [{ x: 0, y: 0 }] }))
  assert.throws(() => validateRoute({ name: 'Empty', map: 'm', points: [] }))
  assert.throws(() => validateRoute({ name: 'Far', map: 'm', points: [{ x: 9999, y: 0 }] }))
  const clean = validateRoute({
    name: 'Substation Loop 1',
    map: 'site-l1',
    points: [
      { x: 0, y: 0 },
      { x: 0, y: 2, kind: POINT_KIND.TASK, dwellSec: 3 },
    ],
  })
  assert.equal(clean.id, 'substation-loop-1')
  assert.ok(Math.abs(clean.points[0].yaw - Math.PI / 2) < 0.001)
  assert.equal(clean.points[1].dwellSec, 3)
})

test('route runner blocks unsafe maps, lost localization, conflicts, and recovers interrupted runs safely', async (t) => {
  // 1. A tracking jump over 5 m needs an explicit yes to the warning
  const badEnv = makeMapEnv(t, { name: 'substation-l1-20261217-123425', jump: true })
  const badConfig = join(badEnv.root, 'cfg')
  const badRunner = createRouteRunner({
    configDir: badConfig,
    dirs: badEnv.dirs,
    nav: practiceNavClient({ speedMps: 10, tickMs: 20 }),
    field: { state: () => ({ phase: 'idle', version: '1' }) },
    pollMs: 50,
  })
  const savedBad = badRunner.saveRoute({
    name: 'Jump Test',
    map: badEnv.name,
    points: [{ x: 1, y: 0 }],
  })
  await assert.rejects(badRunner.startRoute(savedBad.id, { confirmed: false }), /Confirm/)
  await assert.rejects(badRunner.startRoute(savedBad.id, { confirmed: true }), /Tracking jump/)
  await badRunner.localize({ x: 0, y: 0 })
  const accepted = await badRunner.startRoute(savedBad.id, { confirmed: true, acceptWarning: true })
  assert.ok(accepted.run.log.some((entry) => /map warning: Tracking jump/.test(entry.text)))
  await badRunner.stopRoute()

  // 2. Good map + lost localization block + wrong map block + mapping conflict block
  const goodEnv = makeMapEnv(t)
  const cfg = join(goodEnv.root, 'cfg')
  let phase = 'building'
  const lostRunner = createRouteRunner({
    configDir: cfg,
    dirs: goodEnv.dirs,
    nav: practiceNavClient({ speedMps: 10, tickMs: 20, locLost: true }),
    field: { state: () => ({ phase, version: '1' }) },
    pollMs: 50,
  })
  const route = lostRunner.saveRoute({
    name: 'Patrol A',
    map: goodEnv.name,
    points: [
      { x: 1, y: 0, kind: POINT_KIND.TRANSITION },
      { x: 1, y: 1, kind: POINT_KIND.TASK, dwellSec: 1 },
      { x: 0, y: 1, kind: POINT_KIND.TASK },
    ],
  })
  const wrongMapRoute = lostRunner.saveRoute({
    name: 'Other Floor',
    map: 'other-floor-map',
    points: [{ x: 1, y: 0 }],
  })
  await assert.rejects(lostRunner.startRoute(route.id, { confirmed: true }), /Finish mapping/)
  phase = 'idle'
  await assert.rejects(lostRunner.startRoute(wrongMapRoute.id, { confirmed: true }), /belongs to/)
  await assert.rejects(lostRunner.startRoute(route.id, { confirmed: true }), /localization is lost/)

  const offlineRunner = createRouteRunner({
    configDir: cfg,
    dirs: goodEnv.dirs,
    nav: { queryPose: async () => null },
    field: { state: () => ({ phase, version: '1' }) },
  })
  await assert.rejects(
    offlineRunner.startRoute(route.id, { confirmed: true }),
    /Cannot read the robot position/,
  )

  // 3. Autonomous execution completes all points + blocks Load map while active
  const nav = practiceNavClient({ speedMps: 12, tickMs: 15 })
  const runner = createRouteRunner({
    configDir: cfg,
    dirs: goodEnv.dirs,
    nav,
    field: { state: () => ({ phase: 'idle', version: '1' }) },
    pollMs: 40,
  })
  const sources = await runner.importSources(goodEnv.name)
  assert.ok(sources.length >= 1)

  const api = library({
    field: { state: () => ({ phase: 'idle', version: '1' }) },
    dirs: goodEnv.dirs,
    routes: runner,
    command: async () => {},
    recording: { status: async () => ({ cameras: [] }) },
  })

  const started = await runner.startRoute(route.id, { confirmed: true })
  assert.equal(started.active, true)
  // Cannot edit/delete active route or load a map while routing
  assert.throws(() => runner.deleteRoute(route.id), /Stop the active route/)
  await assert.rejects(
    api.mutate(
      { op: 'apply', id: 'maps/' + goodEnv.name, key: 'k', version: '1', confirmed: true },
      () => true,
    ),
    /Stop the active run/i,
  )

  await runner.settled()
  const final = runner.statusSnapshot()
  assert.equal(final.active, false)
  assert.equal(final.run.status, 'completed')
  assert.equal(final.run.total, 3)

  // 4. Obstacle error stops remaining waypoints cleanly
  const failNav = practiceNavClient({ speedMps: 5, tickMs: 15, failAtValue: 2, failCode: 0xa34b })
  const failRunner = createRouteRunner({
    configDir: cfg,
    dirs: goodEnv.dirs,
    nav: failNav,
    field: { state: () => ({ phase: 'idle', version: '1' }) },
    pollMs: 40,
  })
  await failRunner.startRoute(route.id, { confirmed: true })
  await failRunner.settled()
  assert.equal(failRunner.statusSnapshot().run.status, 'failed')
  assert.match(failRunner.statusSnapshot().run.lastError, /obstacle/i)

  // 5. Boot recovery: simulated crash mid-run becomes 'interrupted' and never auto-resumes
  writeFileSync(
    join(cfg, 'route-run.json'),
    JSON.stringify({
      runId: 'old',
      routeId: route.id,
      routeName: route.name,
      map: goodEnv.name,
      status: 'running',
      currentIndex: 1,
      total: 3,
    }),
  )
  const rebooted = createRouteRunner({
    configDir: cfg,
    dirs: goodEnv.dirs,
    nav,
    field: { state: () => ({ phase: 'idle', version: '1' }) },
  })
  assert.equal(rebooted.active(), false)
  assert.equal(rebooted.statusSnapshot().run.status, 'interrupted')
  assert.match(rebooted.statusSnapshot().run.lastError, /restarted/)
})

test('HTTPS /routes API enforces pairing, origin, body limit and autonomous run control', async (t) => {
  const dir = scratch(t)
  const openssl =
    process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
      ? 'C:/Program Files/Git/usr/bin/openssl.exe'
      : 'openssl'
  execFileSync(
    openssl,
    [
      'req',
      '-new',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-days',
      '1',
      '-keyout',
      'key.pem',
      '-out',
      'cert.pem',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { cwd: dir, windowsHide: true, stdio: 'pipe' },
  )
  const tls = { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) }
  const host = '127.0.0.1'
  const field = createField({
    store: journal(join(dir, 'walk.json')),
    connect: practiceDriver,
    practice: false,
  })
  const env = makeMapEnv(t)
  const nav = practiceNavClient({ speedMps: 4, tickMs: 25 })
  const routes = createRouteRunner({
    configDir: join(dir, 'cfg'),
    dirs: env.dirs,
    nav,
    field,
    pollMs: 40,
    passMs: PASS_MS,
  })
  const code = 'pair-code'
  let kept = null
  let full = false
  const serve = () =>
    serveField({
      host,
      extraHosts: ['10.21.41.1'],
      port: 0,
      field,
      routes,
      tls,
      code,
      mapRoot: env.dirs.maps,
      signIns: {
        read: () => kept,
        write(data) {
          if (full) throw Error('No space left')
          kept = data
        },
      },
    })
  const server = serve()
  t.after(() => {
    nav.close()
    server.close()
  })
  await once(server, 'listening')
  const port = server.address().port
  const origin = 'https://' + host + ':' + port

  function send(path, body = null, cookie = '', from = origin, hostHeader = host + ':' + port) {
    return new Promise((resolve, reject) => {
      const payload =
        body === null ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
      const r = request(
        {
          host,
          port: Number(hostHeader.split(':')[1]),
          path,
          ca: tls.cert,
          method: body !== null ? 'POST' : 'GET',
          headers: {
            host: hostHeader,
            origin: from,
            cookie,
            'content-type': 'application/json',
            'x-field': 'mapping',
          },
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => {
            const raw = Buffer.concat(chunks)
            let json = null
            try {
              json = JSON.parse(raw.toString('utf8'))
            } catch {
              /* binary */
            }
            resolve({
              status: res.statusCode,
              raw,
              json,
              headers: res.headers,
              cookie: res.headers['set-cookie']?.[0].split(';')[0],
            })
          })
        },
      )
      r.on('error', reject)
      r.end(payload)
    })
  }

  assert.equal((await send('/routes')).status, 401)
  // Allowed extraHost (e.g. robot Wi-Fi gateway 10.21.41.1) passes Host/Origin check; unknown host is 403
  assert.equal(
    (await send('/routes', null, '', 'https://10.21.41.1:' + port, '10.21.41.1:' + port)).status,
    401,
  )
  assert.equal(
    (await send('/routes', null, '', 'https://10.21.99.9:' + port, '10.21.99.9:' + port)).status,
    403,
  )
  const paired = await send('/pair', { code })
  assert.equal(paired.status, 200)
  const cookie = paired.cookie

  assert.equal((await send('/routes', { op: 'save' }, cookie, 'https://evil.invalid')).status, 403)
  assert.equal((await send('/routes', 'x'.repeat(40000), cookie)).status, 413)

  const grid = await send('/routes?op=grid&map=' + encodeURIComponent(env.name), null, cookie)
  assert.equal(grid.status, 200)
  assert.equal(grid.headers['x-grid-resolution'], '0.05')

  const saved = await send(
    '/routes',
    {
      op: 'save',
      route: {
        name: 'API Patrol',
        map: env.name,
        points: [
          { x: 1, y: 0 },
          { x: 2, y: 0 },
        ],
      },
    },
    cookie,
  )
  assert.equal(saved.status, 200)
  const routeId = saved.json.route.id

  const locRes = await send('/routes', { op: 'localize', x: 0.5, y: 0.25, yaw: 0.2 }, cookie)
  assert.equal(locRes.status, 200)
  assert.equal(locRes.json.ok, true)
  assert.equal(locRes.json.pose.x, 0.5)

  // A start needs a fresh pass that works once, so a request that the network held back moves nothing
  const begin = { op: 'start', id: routeId, confirmed: true }
  const ready = async () => (await send('/routes', { op: 'ready' }, cookie)).json.pass
  const refused = async (extra, reason) => {
    const answer = await send('/routes', { ...begin, ...extra }, cookie)
    assert.equal(answer.status, 409)
    assert.match(answer.json.error, reason)
    assert.equal(routes.active(), false)
  }
  await refused({}, /Reload the page/)
  await refused({ pass: 'x' }, /too late/)
  const old = await ready()
  await delay(PASS_MS + 50)
  await refused({ pass: old }, /too late/)
  const cancelled = await ready()
  assert.equal((await send('/routes', { op: 'stop' }, cookie)).status, 200)
  await refused({ pass: cancelled }, /too late/)
  const pass = await ready()
  const started = await send('/routes', { ...begin, pass }, cookie)
  assert.equal(started.status, 200)
  assert.equal(started.json.active, true)

  const st = await send('/status', null, cookie)
  assert.equal(st.json.hasRoutes, true)
  assert.equal(st.json.routing, true)

  const stopped = await send('/routes', { op: 'stop' }, cookie)
  assert.equal(stopped.status, 200)
  assert.equal(stopped.json.active, false)
  await refused({ pass }, /too late/)

  // A request from a screen that was read before this run cannot start another one. Stop is never refused.
  const again = { op: 'start', id: routeId, confirmed: true }
  const { runId } = stopped.json.run
  const late = await send('/routes', { ...again, rev: started.json.rev }, cookie)
  assert.equal(late.status, 409)
  assert.match(late.json.error, /run changed/)
  assert.equal((await send('/routes', { op: 'clear', rev: started.json.rev }, cookie)).status, 409)
  assert.equal((await send('/routes', { op: 'stop', rev: started.json.rev }, cookie)).status, 200)
  assert.equal((await send('/routes?op=runs', null, cookie)).json.runs[0].runId, runId)
  const now = (await send('/routes?op=status', null, cookie)).json.rev
  const next = await send('/routes', { ...again, rev: now, pass: await ready() }, cookie)
  assert.equal(next.status, 200)
  assert.equal((await send('/routes', { op: 'stop' }, cookie)).status, 200)

  const del = await send('/routes', { op: 'delete', id: routeId }, cookie)
  assert.equal(del.status, 200)

  // A second device sees everything and can only stop the robot. A recording without a route is not the robot.
  const phone = await send('/pair', { code })
  const watcher = phone.headers['set-cookie'][0].split(';')[0]
  assert.equal(phone.json.control.mine, false)
  assert.ok(phone.json.control.other.seen > 0)
  const running = await send('/routes', { op: 'manual', name: 'Watched' }, cookie)
  assert.equal(running.json.active, true)
  for (const url of ['/status', '/routes', '/routes?op=status', '/routes?op=runs'])
    assert.equal((await send(url, null, watcher)).status, 200, url)
  const source = readFileSync(new URL('../field/server.mjs', import.meta.url), 'utf8')
  const ops = [...new Set([...source.matchAll(/op === '(\w+)'/g)].map((m) => m[1]))]
  assert.ok(ops.includes('stop') && ops.includes('estop') && ops.includes('localize'))
  for (const op of ops)
    for (const url of ['/routes', '/action', '/library']) {
      if (op === 'stop' && url === '/routes') continue
      const refused = await send(url, { op, id: routeId, confirmed: true }, watcher)
      assert.equal(refused.status, 403, url + ' ' + op)
      assert.equal(refused.json.watching, true)
    }
  assert.equal((await send('/status', null, cookie)).json.stop, 'recording')
  assert.equal((await send('/status', null, watcher)).json.stop, '')
  const notYours = await send('/routes', { op: 'stop' }, watcher)
  assert.equal(notYours.status, 409)
  assert.match(notYours.json.error, /Only the device in control can end a recording/)
  assert.equal((await send('/routes?op=status', null, cookie)).json.active, true)
  // Until the robot walks, which every device may stop
  const { queryNavState } = nav
  nav.queryNavState = async () => ({ status: 3 })
  const offers = async (who) => (await send('/status', null, who)).json.stop
  for (let i = 0; i < 100 && !(await offers(watcher)); i++) await delay(50)
  assert.deepEqual([await offers(cookie), await offers(watcher)], ['all', 'robot'])
  nav.queryNavState = queryNavState
  assert.equal((await send('/routes', { op: 'stop' }, watcher)).status, 200)
  assert.deepEqual([await offers(cookie), await offers(watcher)], ['recording', ''])

  // Control changes only on purpose, and only from the device that the screen showed.
  const { id } = phone.json.control
  assert.equal((await send('/control', { id }, watcher)).status, 409)
  assert.equal((await send('/control', { id: id - 1, confirmed: true }, watcher)).status, 409)
  assert.equal((await send('/control', { id, confirmed: true })).status, 401)
  const taken = await send('/control', { id, confirmed: true }, watcher)
  assert.deepEqual([taken.status, taken.json.control.mine, taken.json.routing], [200, true, true])
  const before = await send('/status', null, cookie)
  assert.equal(before.json.control.mine, false)
  assert.ok(before.json.control.now - before.json.control.lostAt < 5000)
  assert.equal((await send('/routes', { op: 'stop' }, cookie)).status, 409)
  const ended = await send('/routes', { op: 'stop' }, watcher)
  assert.equal(ended.json.active, false)
  assert.ok(ended.json.run.log.some((l) => l.text === 'Another device took control.'))
  // After a restart both devices are still signed in, and the same one can still press Stop. The file does not hold
  // what the devices send.
  for (const sent of [cookie, watcher])
    assert.equal(JSON.stringify(kept).includes(sent.split('=')[1]), false)
  const second = serve()
  t.after(() => second.close())
  await once(second, 'listening')
  const there = 'https://' + host + ':' + second.address().port
  const stop = (who) => send('/routes', { op: 'stop' }, who, there, there.slice(8))
  assert.equal((await stop(watcher)).status, 200)
  assert.equal((await stop(cookie)).status, 200)
  assert.equal((await stop()).status, 401)

  // A route can be stopped from every device that is or was signed in, without a password
  const at = (path, body, who) => send(path, body, who, there, there.slice(8))
  await routes.settled()
  const restored = await at('/routes', { op: 'save', route: saved.json.route }, watcher)
  assert.equal(restored.status, 200)
  let driver = watcher
  const drive = async () => {
    await routes.settled()
    await nav.initLocation({ x: 0, y: 0 })
    const { pass } = (await at('/routes', { op: 'ready' }, driver)).json
    const begun = await at('/routes', { ...again, pass, acceptOffRoute: true }, driver)
    assert.equal(begun.json.active, true)
  }
  await drive()
  assert.equal((await at('/routes', { op: 'estop' }, cookie)).status, 403)
  assert.equal((await at('/status', null, cookie)).json.stop, 'route')
  const halted = (await stop(cookie)).json
  assert.equal(halted.run.status, 'stopped')
  assert.ok(halted.run.log.some((l) => /not in control/.test(l.text)))
  await drive()
  assert.equal((await at('/unpair', {}, watcher)).json.stop, 'route')
  const gone = await at('/status', null, watcher)
  assert.deepEqual([gone.status, gone.json.stop], [401, 'route'])
  assert.equal('stop' in (await at('/status', null)).json, false)
  assert.equal((await at('/routes', { op: 'estop' }, watcher)).status, 401)
  assert.deepEqual((await stop(watcher)).json, { stopped: true })
  assert.equal(routes.active(), false)
  assert.equal((await at('/status', null, watcher)).json.stop, '')

  // The watch code lets a device in that can only watch and stop a route
  const watch = (op, who) => at('/watch', { op }, who)
  const boss = (await at('/pair', { code }, watcher)).cookie
  assert.equal((await watch('show', cookie)).status, 403)
  assert.equal((await watch('show', boss)).json.code, '')
  const { code: letters } = (await watch('new', boss)).json
  assert.match(letters, /^[A-HJKMNP-Z2-9]{8}$/)
  assert.equal(JSON.stringify(kept).includes(boss.split('=')[1]), false)
  const spoken = letters.slice(0, 4).toLowerCase() + ' - ' + letters.slice(4)
  const viewer = await at('/pair', { code: spoken })
  assert.deepEqual([viewer.status, viewer.json.control.viewer], [200, true])
  assert.equal(viewer.json.control.mine, false)
  const guest = viewer.cookie
  assert.equal((await watch('show', boss)).json.viewers, 1)
  const wish = { id: viewer.json.control.id, confirmed: true }
  const no = await at('/control', wish, guest)
  assert.equal(no.status, 403)
  assert.match(no.json.error, /can only watch/)
  assert.equal((await watch('new', guest)).status, 403)
  // Not even when nobody is in control
  await at('/unpair', {}, boss)
  const free = (await at('/status', null, guest)).json.control
  assert.deepEqual([free.mine, free.other], [false, null])
  assert.equal((await at('/control', { id: free.id, confirmed: true }, guest)).status, 403)
  const renewed = (await at('/pair', { code }, boss)).cookie
  driver = renewed
  await drive()
  for (const op of ['estop', 'ready', 'mark', 'clear', 'localize'])
    assert.equal((await at('/routes', { op }, guest)).status, 403, op)
  assert.equal((await stop(guest)).json.active, false)
  // Turning the code off puts everybody out who used it, also for Stop
  const none = { code: '', viewers: 0, unsaved: false }
  assert.deepEqual((await watch('off', renewed)).json, none)
  assert.equal((await at('/status', null, guest)).status, 401)
  assert.equal('stop' in (await at('/status', null, guest)).json, false)
  assert.equal((await at('/pair', { code: letters })).status, 401)

  // Five wrong codes make this device wait. The one that was signed in before still has its own tries.
  const guess = (who, given = 'wrong') => at('/pair', { code: given }, who)
  // One wrong code was already counted above. A device that came in to watch counts as a new one.
  for (let i = 0; i < 3; i++) assert.equal((await guess()).status, 401)
  const { code: later } = (await watch('new', renewed)).json
  const seat = await guess(undefined, later)
  assert.equal(seat.status, 200)
  assert.equal((await guess(seat.cookie)).status, 401)
  assert.equal((await guess(seat.cookie, code)).status, 429)
  assert.equal((await guess(undefined, code)).status, 429)
  assert.equal((await guess(renewed)).status, 401)
  assert.equal((await guess(renewed, code)).json.control.mine, true)
  // The answer got lost, so the device signs in again. Until the new sign-in arrives, the earlier one stops the robot.
  const back = (await guess(renewed, code)).cookie
  assert.equal((await stop(renewed)).status, 200)
  assert.equal((await at('/status', null, back)).json.control.mine, true)
  assert.equal((await stop(renewed)).status, 401)

  // While a route or a recording is being prepared, the last run says nothing about it
  await routes.settled()
  const { queryPose } = nav
  const word = async (body, who) => {
    let go
    nav.queryPose = async () => (await new Promise((resolve) => (go = resolve)), queryPose())
    const answer = at('/routes', body, back)
    while (!go) await delay(5)
    const { stop } = (await at('/status', null, who)).json
    nav.queryPose = queryPose
    go()
    assert.equal((await answer).status, 200)
    assert.equal((await stopIt()).status, 200)
    await routes.settled()
    return stop
  }
  const stopIt = () => at('/routes', { op: 'stop' }, back)
  assert.equal(await word({ op: 'manual' }, cookie), '')
  assert.equal(await word({ op: 'manual' }, back), 'recording')
  await nav.initLocation({ x: 0, y: 0 })
  const { pass: fresh } = (await at('/routes', { op: 'ready' }, back)).json
  assert.equal(await word({ ...again, pass: fresh, acceptOffRoute: true }, cookie), 'route')

  full = true
  assert.equal((await watch('off', back)).json.unsaved, true)
  assert.match((await at('/unpair', {}, back)).json.error, /could not save that/)
})

test('tries are counted for each device, with a limit for all new ones together', () => {
  let time = 0
  const tries = createTries({ now: () => time, each: 2, all: 5 })
  tries.failed('a')
  assert.equal(tries.wait('a'), false)
  tries.failed('a')
  assert.deepEqual([tries.wait('a'), tries.wait('b')], [true, false])
  for (const other of ['b', 'c', 'd']) tries.failed(other)
  assert.deepEqual([tries.wait('e'), tries.wait('own', true)], [true, false])
  tries.failed('own', true)
  tries.passed('own')
  tries.failed('own', true)
  assert.equal(tries.wait('own', true), false)
  time = 60000
  assert.deepEqual([tries.wait('a'), tries.wait('e')], [false, false])
})

test('a device can still stop the robot for a day after its sign-in ends', () => {
  let time = 1000
  let kept = null
  const keep = {
    read: () => structuredClone(kept),
    write: (data) => (kept = structuredClone(data)),
  }
  const access = createAccess({ now: () => time, keep })
  const { token, device } = access.signIn()
  assert.equal(access.known(token), device)
  time += 12 * 3600000
  assert.deepEqual([access.find(token), access.known(token)], [null, device])
  assert.ok(createAccess({ now: () => time, keep }).known(token))
  time += 24 * 3600000
  assert.equal(access.known(token), null)
  const next = access.signIn()
  access.signOut(next.device)
  assert.deepEqual([access.find(next.token), access.known(next.token)], [null, next.device])
  // Not even a clock that is set back while Field is off lets it in again
  time -= 3600000
  assert.equal(createAccess({ now: () => time, keep }).find(next.token), null)
})

test('many devices that came to watch do not take Stop from one that was signed in', () => {
  const access = createAccess()
  const { token, device } = access.signIn()
  access.signOut(device)
  for (let i = 0; i < 40; i++) access.signIn({ viewer: true })
  assert.equal(access.known(token), device)
})

test('a device that signs in again can stop the robot until its new sign-in arrives', () => {
  const access = createAccess()
  const others = Array.from({ length: 7 }, () => access.signIn())
  const first = access.signIn()
  assert.equal(access.controls(others[0].device), true)
  // The answer with the new token gets lost, twice
  access.signIn({ before: first.device })
  access.signIn({ before: first.device })
  assert.deepEqual([access.find(first.token), access.known(first.token)], [null, first.device])
  const last = access.signIn({ before: first.device })
  // It takes its own place, so nobody else is pushed out
  assert.ok(others.every((d) => access.find(d.token)))
  assert.equal(access.known(first.token), first.device)
  assert.equal(access.find(last.token), last.device)
  assert.equal(access.known(first.token), null)

  // The device in control gets control back, also when an answer was lost
  access.signIn({ before: others[0].device })
  const again = access.signIn({ before: others[0].device })
  assert.equal(access.controls(again.device), true)
})

test('a sign-out that cannot be saved is reported and saved later', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let full = false
  let kept = null
  const keep = {
    read: () => structuredClone(kept),
    write(data) {
      if (full) throw Error('No space left')
      kept = structuredClone(data)
    },
  }
  const access = createAccess({ keep })
  const { token, device } = access.signIn()
  full = true
  const other = access.signIn({ watch: true })
  assert.equal(other.kept, false)
  assert.deepEqual(access.take(other.device, access.view(device).id), { kept: false })
  assert.equal(access.signOut(device), false)
  assert.ok(createAccess({ keep }).find(token))
  full = false
  t.mock.timers.tick(30000)
  assert.equal(createAccess({ keep }).find(token), null)
  assert.equal(access.signOut(device), true)
})

test('a connection on which the robot stays silent is replaced, without delivering old commands', async (t) => {
  const sockets = []
  const server = net.createServer((s) => sockets.push(s.on('error', () => {})))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()
  const nav = createNavClient({ host: '127.0.0.1', port, quietMs: 60, softMs: 80 })
  t.after(() => nav.close())
  const point = nav.issuePoint({ x: 1, y: 1 }, 1).catch((e) => e.message)
  await assert.rejects(nav.queryPose(30), /No response/)
  await assert.rejects(nav.queryPose(40), /No response/)
  assert.match(await point, /no answer from the robot for 0 seconds/)
  // The next request opens a new connection, and a Soft E-stop is taken back after a while
  const closed = nav.softStop(20)
  assert.deepEqual(await closed, { ok: false, cancelled: false })
  assert.equal(sockets.length, 2)
  await new Promise((resolve) => sockets[1].once('close', resolve))
  await nav.queryPose(10).catch(() => {})
  assert.equal(sockets.length, 3)
})

test('a stop goes out again on a new connection when the robot does not react', async (t) => {
  const seen = []
  const server = net.createServer((s) => {
    const connection = seen.push([]) - 1
    const df = new Deframer()
    s.on('error', () => {})
    s.on('data', (chunk) => {
      for (const m of df.push(chunk)) {
        seen[connection].push(m.type + '/' + m.command)
        // The first connection is stuck
        if (connection) s.write(encode(m.type, m.command, m.id, { ErrorCode: 0 }))
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const { port } = server.address()
  const connect = () => {
    const nav = createNavClient({ host: '127.0.0.1', port, stuckMs: 60, softMs: 500 })
    t.after(() => nav.close())
    return nav
  }
  const nav = connect()
  const point = nav.issuePoint({ x: 1, y: 1 }, 1).catch((e) => e.dropped)
  assert.equal((await nav.cancelTask()).ok, true)
  assert.equal(await point, true)
  assert.deepEqual(seen, [['1003/1', '1004/1'], ['1004/1']])
  seen.length = 0
  assert.deepEqual(await connect().softStop(), { ok: true, cancelled: true })
  // The Soft E-stop goes first, also the second time
  assert.deepEqual(seen, [
    ['2/22', '1004/1'],
    ['2/22', '1004/1'],
  ])
})

test('a stop that went out twice waits for a robot whose program hangs', async (t) => {
  const sockets = []
  let hangs = true
  const server = net.createServer((s) => {
    sockets.push(s)
    const waiting = []
    const df = new Deframer()
    const answer = (m) => s.write(encode(m.type, m.command, m.id, { ErrorCode: 0 }))
    s.on('error', () => {})
    s.on('data', (chunk) => {
      for (const m of df.push(chunk)) hangs ? waiting.push(m) : answer(m)
    })
    s.goOn = () => waiting.forEach(answer)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const nav = createNavClient({ host: '127.0.0.1', port: server.address().port, stuckMs: 60 })
  t.after(() => nav.close())
  const stop = nav.cancelTask()
  await delay(300)
  hangs = false
  assert.equal(sockets.length, 2)
  sockets[1].goOn()
  assert.equal((await stop).ok, true)
})

test('a walk that outlasts all request numbers still gets its answer', async (t) => {
  let arrive
  const server = net.createServer((s) => {
    const df = new Deframer()
    s.on('error', () => {})
    s.on('data', (chunk) => {
      for (const m of df.push(chunk))
        if (m.type === 1003)
          arrive = () => s.write(encode(1003, 1, m.id, { Value: 1, Status: 0, ErrorCode: 0x2300 }))
        else s.write(encode(m.type, m.command, m.id, { PosX: 1, PosY: 0, PosZ: 0, Yaw: 0 }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const nav = createNavClient({ host: '127.0.0.1', port: server.address().port })
  t.after(() => nav.close())
  const point = nav.issuePoint({ x: 1, y: 1 }, 1)
  await nav.queryPose()
  // Each of these takes a number
  const signal = AbortSignal.abort()
  for (let i = 0; i < 65534; i++)
    await nav.issuePoint({ x: 1, y: 1 }, 2, { signal }).catch(() => {})
  assert.equal((await nav.queryPose()).x, 1)
  arrive()
  assert.equal((await point).ok, true)
})

test('one device controls and the others watch', () => {
  let time = 1000
  const access = createAccess({ now: () => time })
  const signIn = (watch) => {
    const { token, device } = access.signIn({ watch })
    return Object.assign(device, { token })
  }
  const only = signIn(true)
  assert.equal(access.controls(only), false)
  assert.equal(access.view(only).other, null)
  // Someone who only wants to watch does not keep the first operator from controlling
  const g20 = signIn()
  const phone = signIn()
  assert.deepEqual([only, g20, phone].map(access.controls), [false, true, false])

  // Two watchers look at the same screen. The second one must look again.
  const { id } = access.view(phone)
  assert.deepEqual(access.take(phone, id), { kept: true })
  assert.equal(access.take(only, id), false)
  assert.deepEqual([only, g20, phone].map(access.controls), [false, false, true])
  assert.equal(access.view(g20).lostAt, 1000)
  assert.equal(access.view(only).lostAt, 0)

  // Nobody controls after a sign-out, and nobody is promoted
  access.signOut(phone)
  assert.equal(access.find(phone.token), null)
  assert.deepEqual([only, g20].map(access.controls), [false, false])
  assert.ok(access.take(g20, access.view(g20).id))
  assert.equal(access.view(g20).lostAt, 0)

  // A full list drops the watcher that has been silent the longest, never the device in control
  time += 1000
  access.find(only.token)
  const more = Array.from({ length: 7 }, () => signIn())
  assert.equal(access.find(only.token), null)
  assert.equal(access.controls(access.find(g20.token)), true)
  assert.equal(
    more.every((d) => access.find(d.token)),
    true,
  )

  time += 12 * 3600000
  assert.equal(access.find(g20.token), null)
  assert.equal(access.controls(g20), false)
  assert.equal(access.controls(signIn()), true)
})

test('a sign-in stays over when the clock goes back, and the latest ones to end can still stop', () => {
  const hour = 3600000
  let time = 100 * hour
  let kept = null
  const keep = {
    read: () => structuredClone(kept),
    write: (data) => (kept = structuredClone(data)),
  }
  const open = () => createAccess({ now: () => time, keep })
  const access = open()
  const { token } = access.signIn()
  time += 13 * hour
  assert.equal(access.find(token), null)
  time -= 13 * hour
  const next = open()
  assert.equal(next.find(token), null)
  assert.ok(next.known(token))

  // Many devices ended before the clock went back by more than a day. The one that ends now is not the first to go.
  for (let i = 0; i < 20; i++) next.signOut(next.signIn().device)
  time -= 30 * hour
  const last = open()
  const mine = last.signIn()
  last.signOut(mine.device)
  assert.equal(last.known(mine.token), mine.device)
})

test('a robot that stops answering never counts as stopped', async (t) => {
  const server = net.createServer((socket) => socket.resume().on('error', () => {}))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const client = createNavClient({ host: '127.0.0.1', port: server.address().port })
  t.after(() => {
    client.close()
    server.close()
  })
  assert.deepEqual(await client.cancelTask(50), { ok: false, timedOut: true })
  assert.deepEqual(await client.softStop(50), { ok: false, cancelled: false })
})
