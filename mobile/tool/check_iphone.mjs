// Runs the app on a simulated iPhone against the pretend robot. Needs a Mac with Xcode, Flutter and Node.js.
// It never connects to a robot. Run in the mobile folder: node tool/check_iphone.mjs [folder for the pictures]
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { PASSWORD, startTestRobot } from './test_robot.mjs'

const pictures = resolve(process.argv[2] || 'build/iphone-pictures')
mkdirSync(pictures, { recursive: true })
const simctl = (...args) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8' })

const { devices } = JSON.parse(simctl('list', 'devices', 'available', '-j'))
const phones = Object.values(devices)
  .flat()
  .filter((d) => d.name.startsWith('iPhone'))
const phone = phones.find((d) => d.state === 'Booted') || phones.at(-1)
if (!phone) throw new Error('Xcode has no simulated iPhone.')
console.log(`Simulated phone: ${phone.name}`)
simctl('bootstatus', phone.udid, '-b')

// The parts written in Swift
const run = (...args) => execFileSync(args[0], args.slice(1), { stdio: 'inherit' })
run('flutter', 'build', 'ios', '--simulator', '--debug', '--config-only')
run(
  ...['xcodebuild', 'test', '-quiet', '-workspace', 'ios/Runner.xcworkspace', '-scheme', 'Runner'],
  ...['-only-testing:RunnerTests', '-destination', `id=${phone.udid}`],
)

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
createInterface({ input: test.stdout }).on('line', (line) => {
  console.log(line)
  const name = /SHOT (\S+)/.exec(line)?.[1]
  if (name) simctl('io', phone.udid, 'screenshot', join(pictures, `${name}.png`))
})
const failed = await new Promise((done) => test.on('close', done))
await Promise.all([robot.close(), other.close()])

const changes = [...new Set(asked.filter((r) => !r.startsWith('GET ')))].sort()
console.log(`The robot got ${asked.length} requests. Not only reading: ${changes.join(', ')}`)
if (failed || changes.join() !== 'POST /pair,POST /unpair') process.exit(1)
process.exit(0)
