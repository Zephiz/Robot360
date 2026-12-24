// The real Field server with made-up robot data, for testing the phone app without a robot.
// It never connects to a robot. Run: node mobile/tool/test_robot.mjs [--field <folder>] [--host <ip>]... [--port 8388]
// `--field` picks the Field version to test, for example the field folder of another checkout.
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

const here = dirname(fileURLToPath(import.meta.url))
export const PASSWORD = 'practice'

export async function startTestRobot({
  fieldDir = join(here, '../../field'),
  hosts = ['127.0.0.1'],
  listen = hosts[0],
  port = 0,
  runs = true,
  lost = false,
} = {}) {
  const load = (name) => import(pathToFileURL(resolve(fieldDir, name)))
  const has = (name) => existsSync(resolve(fieldDir, name))
  const { createField } = await load('session.mjs')
  const { practiceDriver } = await load('driver.mjs')
  const { practiceNavClient } = await load('nav.mjs')
  const { createRouteRunner, PRACTICE_META } = await load('routes.mjs')
  const { examplePlan } = await load('plan.mjs')
  const { serveField } = await load('server.mjs')

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-test-robot-')))
  const dirs = {}
  for (const name of ['maps', 'tracks', 'cameras', 'bags', 'clips', 'record', 'localization'])
    mkdirSync((dirs[name] = join(root, name)))
  const grid = examplePlan()
  const loop = [
    [-1.8, -1.2],
    [1.8, -1.2],
    [1.8, 1.2],
    [-1.8, 1.2],
    [-1.8, -1.0],
  ]
  const day = 86400000
  addMap('example-l1-20261220-091500', loop, Date.now() - 2 * day)
  addMap(
    'example-l1-20261221-140000',
    [
      [-1.8, -1.2],
      [-1.2, -1.2],
      [5, -1.2],
    ],
    Date.now() - day,
  )
  addMap('example-yard-20261222-100000', loop, Date.now())
  // A walk that was cut off has no point cloud
  rmSync(join(dirs.maps, 'example-l1-20261221-140000', 'full_cloud.pcd'), { force: true })
  const active = 'example-yard-20261222-100000'
  symlinkSync(join(dirs.maps, active), join(dirs.maps, 'active'), 'junction')

  function addMap(name, points, time) {
    const dir = join(dirs.maps, name)
    mkdirSync(join(dir, '.sessions', '0'), { recursive: true })
    writeFileSync(
      join(dir, 'occ_grid.pgm'),
      Buffer.concat([Buffer.from(`P5\n${grid.width} ${grid.height}\n255\n`), grid.pixels]),
    )
    writeFileSync(
      join(dir, 'occ_grid.yaml'),
      `resolution: ${PRACTICE_META.resolution}\norigin: [${PRACTICE_META.origin}]\n`,
    )
    for (const file of ['full_cloud.pcd', 'map.pcd']) writeFileSync(join(dir, file), 'example\n')
    const steps = points.flatMap(([x, y], i) => {
      const next = points[i + 1]
      if (!next || Math.abs(next[0] - x) > 5) return [[x, y]]
      return Array.from({ length: 10 }, (_, k) => [
        x + ((next[0] - x) * k) / 10,
        y + ((next[1] - y) * k) / 10,
      ])
    })
    writeFileSync(
      join(dir, '.sessions', '0', 'poses.txt'),
      steps.map(([x, y], i) => `${i} ${x} ${y} 0`).join('\n'),
    )
    utimesSync(dir, time / 1000, time / 1000)
  }

  const ssl = (...args) => execFileSync('openssl', args, { cwd: root, stdio: 'pipe' })
  const ec = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes']
  // The same limits as the robot's own certificates (field/host/issue-local.py), because phones differ in
  // what they accept.
  const ips = (list, prefix, suffix = '') => list.map((ip) => prefix + ip + suffix).join(',')
  const allowed = [...new Set([...hosts, listen])]
  writeFileSync(
    join(root, 'ca.cnf'),
    `[req]
distinguished_name=name
x509_extensions=limits
[name]
[limits]
basicConstraints=critical,CA:TRUE,pathlen:0
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
nameConstraints=critical,${ips(allowed, 'permitted;IP:', '/255.255.255.255')}
`,
  )
  writeFileSync(
    join(root, 'server.ext'),
    `basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
authorityKeyIdentifier=keyid
subjectAltName=${ips(hosts, 'IP:')}
`,
  )
  const ca = ['-config', 'ca.cnf', '-keyout', 'ca-key.pem', '-out', 'ca.pem', '-days', '366']
  ssl('req', '-new', '-x509', ...ec, ...ca, '-subj', '/CN=Robot360 test certificate')
  const request = ['-keyout', 'key.pem', '-out', 'server.csr', '-subj', '/CN=Robot360 test robot']
  ssl('req', '-new', ...ec, ...request)
  const signed = ['-CA', 'ca.pem', '-CAkey', 'ca-key.pem', '-CAcreateserial', '-extfile', 'server.ext']
  ssl('x509', '-req', '-in', 'server.csr', ...signed, '-days', '365', '-out', 'cert.pem')

  const field = createField({
    connect: practiceDriver,
    store: { read: () => null, write: () => {} },
  })
  const nav = practiceNavClient({
    speedMps: 2,
    tickMs: 50,
    startPose: { x: -1.8, y: -1.2 },
    locLost: lost,
  })
  const capture = has('capture.mjs')
    ? (await load('capture.mjs')).practiceCapture({
        x5: (await load('x5.mjs')).x5Camera((await load('x5.mjs')).practiceX5(), { settleMs: 0 }),
      })
    : null
  const routes = createRouteRunner({ configDir: join(root, 'config'), dirs, nav, field, capture })
  const point = (x, y, label, kind = 0, dwellSec = 0) => ({ x, y, label, kind, dwellSec })
  const route = routes.saveRoute({
    id: 'example-loop',
    name: 'Example loop',
    map: active,
    points: [
      point(-1.8, -1.2, 'Start corner'),
      point(1.8, -1.2, 'Check point A', 1, 1),
      point(1.8, 1.2, 'Far corner'),
      point(-1.8, 1.2, 'Finish', 1, 1),
    ],
  })
  // Movement happens only inside the practice navigation client above.
  const go = (id) =>
    routes.startRoute(id, {
      confirmed: true,
      acceptWarning: true,
      record: { path: true, cameras: ['front', 'rear'], x5: true },
    })
  if (runs && routes.listRuns) {
    await go(route.id)
    await routes.settled()
    await routes.startManual({
      name: 'Example walk',
      record: { path: true, cameras: ['front'], x5: true },
    })
    await delay(1200)
    await routes.mark()
    await routes.stopRoute()
    await routes.settled()
    await go(route.id)
    await delay(2600)
    await routes.stopRoute()
    await routes.settled()
  }
  const recording = {
    configured: ['front', 'rear'],
    busy: () => false,
    tracking: () => false,
    status: async () => ({ tracking: false, cameras: [] }),
  }
  const server = serveField({
    host: listen,
    extraHosts: hosts,
    port,
    field,
    routes,
    recording,
    dirs,
    code: PASSWORD,
    tls: { key: readFileSync(join(root, 'key.pem')), cert: readFileSync(join(root, 'cert.pem')) },
  })
  await new Promise((done) => server.once('listening', done))
  return {
    server,
    routes,
    startRoute: () => go(route.id),
    field,
    port: server.address().port,
    certificate: join(root, 'ca.pem'),
    async close() {
      if (routes.active()) await routes.stopRoute()
      nav.close()
      server.closeAllConnections()
      server.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      field: { type: 'string' },
      host: { type: 'string', multiple: true },
      listen: { type: 'string' },
      port: { type: 'string' },
      walk: { type: 'boolean' },
    },
  })
  const robot = await startTestRobot({
    fieldDir: values.field,
    hosts: values.host,
    listen: values.listen,
    port: Number(values.port || 0),
  })
  // Every request goes to stderr, so a test can check that the app only reads.
  robot.server.prependListener('request', (req) => console.error(req.method, req.url))
  // One line of JSON, so a test can start this program and read where it is.
  console.log(
    JSON.stringify({ port: robot.port, certificate: robot.certificate, password: PASSWORD }),
  )
  // Keeps a pretend route going, to watch the position move in the app
  if (values.walk) await robot.startRoute()
  const stop = () => robot.close().finally(() => process.exit(0))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  process.stdin.on('end', stop).resume()
}
