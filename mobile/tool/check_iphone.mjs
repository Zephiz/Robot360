// Runs the app on a simulated iPhone against the pretend robot. Needs a Mac with Xcode, Flutter and Node.js.
// It never connects to a robot. Run in the mobile folder: node tool/check_iphone.mjs [folder for the pictures]
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { cpus, loadavg, networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { PASSWORD, startTestRobot } from './test_robot.mjs'

const pictures = resolve(process.argv[2] || 'build/iphone-pictures')
mkdirSync(pictures, { recursive: true })

/** Runs a program for at most this many minutes. Shows its last lines when it fails. */
function run(minutes, program, ...args) {
  const started = Date.now()
  const options = {
    encoding: 'utf8',
    timeout: minutes * 60_000,
    maxBuffer: 2 ** 28,
    killSignal: 'SIGKILL',
  }
  const done = spawnSync(program, args, options)
  const took = Math.round((Date.now() - started) / 1000)
  if (took > 5) console.log(`${[program, ...args.slice(0, 2)].join(' ')} took ${took} s`)
  if (done.status === 0) return done.stdout
  console.log(`${done.stdout}\n${done.stderr}`.trim().split('\n').slice(-80).join('\n'))
  throw new Error(`${program} ${args[0]} ${done.error ? `stopped: ${done.error.code}` : 'failed'}`)
}
const simctl = (minutes, ...args) => run(minutes, 'xcrun', 'simctl', ...args)

// A plain iPhone with the newest iOS that this Xcode can use. Another Xcode on the same Mac may have
// brought a newer one.
const version = (text) => text.split(/[.-]/).reduce((sum, n, i) => sum + n / 1000 ** i, 0)
const sdk = run(2, 'xcrun', '--sdk', 'iphonesimulator', '--show-sdk-version').trim()
const { devices } = JSON.parse(simctl(5, 'list', 'devices', 'available', '-j'))
const [phone] = Object.entries(devices)
  .flatMap(([name, list]) => list.map((d) => ({ ...d, ios: /iOS-([\d-]+)$/.exec(name)?.[1] })))
  .filter((d) => d.ios && version(d.ios) <= version(sdk) && /^iPhone \d+$/.test(d.name))
  .sort((a, b) => version(b.ios) - version(a.ios))
if (!phone) throw new Error('Xcode has no simulated iPhone.')
console.log(`Simulated phone: ${phone.name} with iOS ${phone.ios.replaceAll('-', '.')}`)

// Flutter gives Xcode one minute to answer. A phone that is starting keeps a small Mac too busy for that.
const prepare = () => run(4, 'flutter', 'build', 'ios', '--simulator', '--debug', '--config-only')
prepare()
simctl(8, 'bootstatus', phone.udid, '-b')
for (let i = 0; i < 12 && loadavg()[0] > cpus().length; i++) await delay(10_000)
console.log(`The phone has started. Load of the Mac: ${loadavg()[0].toFixed(1)}`)

const problems = []

// The app accepts only private addresses, so the pretend robot answers on this Mac's own one.
const address = networkInterfaces().en0?.find((a) => a.family === 'IPv4')?.address
if (!address) throw new Error('This Mac has no address on en0.')
const robot = await startTestRobot({ hosts: [address], port: 8388 })
const other = await startTestRobot({ hosts: [address], runs: false })
const asked = []
robot.server.prependListener('request', (req) =>
  asked.push(`${req.method} ${req.url.split('?')[0]}`),
)
other.server.prependListener('request', () => asked.push('a request to the other robot'))

const define = {
  ADDRESS: address,
  CERTIFICATE: readFileSync(robot.certificate).toString('base64'),
  PASSWORD,
  OTHER_PORT: other.port,
}
const test = spawn(
  'flutter',
  [
    ...['test', 'integration_test/iphone_test.dart', '-d', phone.udid, '--reporter', 'expanded'],
    ...Object.entries(define).map(([name, value]) => `--dart-define=${name}=${value}`),
  ],
  { stdio: ['ignore', 'pipe', 'inherit'] },
)
const late = setTimeout(() => {
  problems.push('The test on the simulated iPhone took too long.')
  test.kill('SIGKILL')
}, 12 * 60_000)
createInterface({ input: test.stdout }).on('line', (line) => {
  console.log(line)
  const name = /SHOT (\S+)/.exec(line)?.[1]
  // Not waited for, because this program is also the robot that the app is talking to.
  const file = join(pictures, `${name}.png`)
  if (name) spawn('xcrun', ['simctl', 'io', phone.udid, 'screenshot', file], { stdio: 'inherit' })
})
const failed = await new Promise((done) => test.on('exit', (code) => done(code !== 0)))
clearTimeout(late)
await Promise.all([robot.close(), other.close()])
const changes = [...new Set(asked.filter((r) => !r.startsWith('GET ')))].sort()
console.log(`The robot got ${asked.length} requests. Not only reading: ${changes.join(', ')}`)
if (failed) problems.push('The test on the simulated iPhone failed.')
if (changes.join() !== 'POST /pair,POST /unpair')
  problems.push('The robot got other requests than reading, signing in and signing out.')

// The parts written in Swift. The test above left the project set up for itself.
try {
  prepare()
  run(
    8,
    ...['xcodebuild', 'test', '-workspace', 'ios/Runner.xcworkspace', '-scheme', 'Runner'],
    ...['-only-testing:RunnerTests', '-parallel-testing-enabled', 'NO'],
    ...['-destination', `id=${phone.udid}`],
  )
  console.log('The Swift tests passed.')
} catch (e) {
  problems.push(`The Swift tests: ${e.message}`)
}

for (const problem of problems) console.error(problem)
process.exit(problems.length ? 1 : 0)
