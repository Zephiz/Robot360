import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { homedir, networkInterfaces } from 'node:os'
import { MAPS } from '../workshop/capture/mapping.mjs'
import { createField, journal } from './session.mjs'
import { mappingSessions } from './sessions.mjs'
import { practiceDriver, localDriver } from './driver.mjs'
import { recorder, robotLogin } from './record.mjs'
import { createNavClient, practiceNavClient } from './nav.mjs'
import { createRouteRunner } from './routes.mjs'
import { readJson, writeAtomic } from './runs.mjs'
import { roots } from './storage.mjs'
import { fieldCapture, practiceCapture } from './capture.mjs'
import { helperLink, practiceX5, x5Camera } from './x5.mjs'
import { cameraSource, lidarSource, liveViews, savedMap } from './live.mjs'
import { aiCamera } from './live-ai.mjs'
import { practiceLidar } from './live-practice.mjs'
import { serveField } from './server.mjs'

const args = process.argv.slice(2)
const mode = args[0] || '--practice'
const practice = mode === '--practice'
if (!['--practice', '--inspect', '--init', '--live'].includes(mode))
  throw new Error('Use --practice, --inspect, --init or --live. See field/README.md.')
const config = join(homedir(), '.robot360-field')
const useRobot = !practice && process.env.FIELD_LOGIN === 'robot'
const pairing = join(config, 'pairing')
if (mode === '--init') {
  if (process.platform !== 'linux' || process.getuid() === 0)
    throw new Error('Use the non-root Field account.')
  mkdirSync(config, { mode: 0o700, recursive: true })
  const directory = statSync(config)
  if (directory.uid !== process.getuid() || directory.mode & 0o077)
    throw new Error('Private Field directory required.')
  const secret = randomBytes(12).toString('base64url')
  writeFileSync(pairing, secret, { flag: 'wx', mode: 0o600 })
  console.log('Save this private pairing code in your password manager:', secret)
  process.exit(0)
}
const binary = process.env.FIELD_DRMAP
const host = practice ? '127.0.0.1' : process.env.FIELD_ADDRESS
const privateIp = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d{1,3}(\.\d{1,3}){1,2}$/
const extraHosts = practice
  ? []
  : String(process.env.FIELD_ALT_ADDRESS || '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => privateIp.test(s) && s !== host)
const port = practice ? 0 : 8388
const key = join(config, 'key.pem'),
  cert = join(config, 'cert.pem')
const interfaces = Object.values(networkInterfaces())
  .flat()
  .filter((n) => n.family === 'IPv4' && !n.internal)
  .map((n) => n.address)
function check(name, fn) {
  try {
    if (fn()) return true
  } catch {
    // A missing path is a failed prerequisite, not a reason to skip later checks.
  }
  console.error('Check required:', name)
  return false
}
if (!practice) {
  const checks = [
    check(
      'Dedicated, non-root Linux account',
      () => process.platform === 'linux' && process.getuid() !== 0,
    ),
    check('Node.js 22 or newer', () => Number(process.versions.node.split('.')[0]) >= 22),
    check(
      'FIELD_ADDRESS on a private robot network',
      () => interfaces.includes(host) && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host),
    ),
    check('Local authorization utility', () => {
      accessSync('/usr/bin/sudo', constants.X_OK)
      return true
    }),
    check('Map directory readable', () => {
      accessSync(MAPS, constants.R_OK | constants.X_OK)
      return true
    }),
    check('FIELD_DRMAP points to a root-owned executable', () => {
      if (!binary || !isAbsolute(binary) || binary !== realpathSync(binary)) return false
      const info = statSync(binary)
      accessSync(binary, constants.X_OK)
      return info.isFile() && info.uid === 0 && !(info.mode & 0o022)
    }),
    check('Private configuration directory', () => {
      const s = statSync(config)
      return s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o077)
    }),
    useRobot
      ? check('Robot account authentication', () => {
          accessSync('/usr/bin/su', constants.X_OK)
          return true
        })
      : check(
          'Private pairing code',
          () =>
            !(statSync(pairing).mode & 0o077) &&
            /^[A-Za-z0-9_-]{16}$/.test(readFileSync(pairing, 'utf8')),
        ),
    check('TLS key and certificate', () => {
      accessSync(cert, constants.R_OK)
      return !(statSync(key).mode & 0o077)
    }),
  ]
  if (mode === '--inspect') {
    console.log('Runtime', process.version, process.platform, process.arch)
    console.log(
      'No commands issued. Review device authorization, map access and certificate trust separately.',
    )
    process.exit(checks.every(Boolean) ? 0 : 1)
  }
  if (!checks.every(Boolean)) throw new Error('Live mode blocked. Review the preflight checks.')
}
const tls = practice ? null : { key: readFileSync(key), cert: readFileSync(cert) }
const code = practice || useRobot ? null : readFileSync(pairing, 'utf8')
const store = practice
  ? { read: () => null, write: () => {} }
  : journal(join(config, 'session.json'))
const sessions = practice ? null : mappingSessions(config)
const field = createField({
  sessions,
  practice,
  store,
  connect: practice ? practiceDriver : () => localDriver(binary),
})
const nav = practice
  ? practiceNavClient()
  : createNavClient({
      host: process.env.FIELD_ROBOT_HOST || undefined,
      port: process.env.FIELD_ROBOT_PORT ? Number(process.env.FIELD_ROBOT_PORT) : undefined,
    })
let live = null
const recording = practice
  ? null
  : recorder(config, { before: (names) => live?.release(names).catch(() => {}) })
const LIDAR_HELPER = '/usr/local/sbin/robot360-lidar'
// Where the detection program answers, such as 10.21.31.104:8091. Without it, the live view has no AI. A typing mistake
// here must not keep the rest of Field, with Stop, from starting.
let ai = process.env.FIELD_AI || ''
if (ai && !/^[\w.-]+:\d{1,5}$/.test(ai)) {
  console.error('FIELD_AI needs an address and a port. The live view starts without the AI.')
  ai = ''
}
live = liveViews(
  practice
    ? { sources: { lidar: practiceLidar() } }
    : {
        sources: {
          ...(existsSync(LIDAR_HELPER) && {
            lidar: lidarSource(['/usr/bin/sudo', '-n', '--', LIDAR_HELPER]),
          }),
          ...Object.fromEntries(
            recording.configured.map((name) => [
              name,
              cameraSource(name, recording.urls[name], { recording, walks: () => routes.walks() }),
            ]),
          ),
        },
        map: savedMap({ dirs: roots }),
        ...(ai && { ai: (name, options) => aiCamera(name, ai, options) }),
        robot: {
          walks: () => routes.walks(),
          stands: () => routes.stands(),
          records: () => routes.isRecording() || recording.busy() || recording.tracking(),
        },
      },
)
// Like the real camera, which gives its battery and card space only on request
const PRACTICE_DETAILS = { battery: 98, card: 'pass', free: 84e9, total: 128e9 }
const fileMemory = (file) => ({
  read: () => readJson(file),
  write: (data) => writeAtomic(file, data),
})
// The private file names the helper program that has the camera link. Without it, Field works without the X5.
function liveX5() {
  const file = join(config, 'x5.json')
  if (!existsSync(file)) return null
  const { command, name, canWake, canRead } = JSON.parse(readFileSync(file, 'utf8'))
  if (!Array.isArray(command) || !command.length || command.some((c) => typeof c !== 'string'))
    throw new Error('Check the X5 helper command in the private configuration.')
  const can = { canWake: canWake === true, canRead: canRead === true }
  return x5Camera(helperLink({ command, name, ...can }), {
    keep: fileMemory(join(config, 'x5-card.json')),
  })
}
const x5 = practice ? x5Camera(practiceX5({ battery: null, details: PRACTICE_DETAILS })) : liveX5()
const routes = createRouteRunner({
  configDir: practice ? null : config,
  nav,
  field,
  capture: practice ? practiceCapture({ x5 }) : fieldCapture({ recording, x5 }),
  sessions,
  practice,
})
const server = serveField({
  sessions,
  field,
  host,
  extraHosts,
  port,
  tls,
  code,
  login: useRobot ? robotLogin : null,
  signIns: practice ? null : fileMemory(join(config, 'signin.json')),
  recording,
  routes,
  live,
})
server.on('listening', () => {
  const url = (practice ? 'http' : 'https') + '://' + host + ':' + server.address().port + '/'
  console.log('Robot360 Field', practice ? 'PRACTICE ONLY' : 'LIVE', url)
  if (practice && args.includes('--open') && process.platform === 'win32') {
    spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { windowsHide: true }).on(
      'error',
      () => console.log('Open', url),
    )
  }
})
function close() {
  x5?.close()
  nav.close()
  void live.close()
  process.exit(0)
}
// How systemd stops Field, also when the robot computer shuts down
process.once('SIGTERM', () => {
  // systemd ends Field by force after 90 seconds
  setTimeout(close, 75000).unref()
  void routes.shutDown().finally(close)
})
process.on('SIGINT', () => {
  if (!practice && routes.active()) {
    console.error('Stop the active run before closing Field.')
    return
  }
  if (
    !practice &&
    ['starting', 'building', 'checking', 'stopping', 'uncertain', 'restore'].includes(
      field.state().phase,
    )
  ) {
    console.error('Resolve mapping before closing Field.')
    return
  }
  close()
})
