// Runs the app on a simulated iPhone against the pretend robot. Needs a Mac with Xcode, Flutter and Node.js.
// It never connects to a robot. Run in the mobile folder: node tool/check_iphone.mjs [folder for the pictures]
import { spawn, spawnSync } from 'node:child_process'
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { cpus, loadavg, networkInterfaces, tmpdir } from 'node:os'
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

// This build carries the pretend robot's certificate, as the team's builds carry the real one.
const builtIn = 'assets/robot/robot.cer'
if (existsSync(builtIn)) throw new Error(`Move ${builtIn} away first. This check needs that place.`)
process.on('exit', () => rmSync(builtIn, { force: true }))
copyFileSync(robot.certificate, builtIn, constants.COPYFILE_EXCL)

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
rmSync(builtIn)
const changes = [...new Set(asked.filter((r) => !r.startsWith('GET ')))].sort()
console.log(`The robot got ${asked.length} requests. Not only reading: ${changes.join(', ')}`)
if (failed) problems.push('The test on the simulated iPhone failed.')
if (changes.join() !== 'POST /pair,POST /unpair')
  problems.push('The robot got other requests than reading, signing in and signing out.')

// The parts written in Swift. The clip screen needs Insta360's kit, which is licensed and runs on a real iPhone
// only, so a pretend one takes its place. The test above left the project set up for itself.
const app = 'dev.robot360.field'
const pretend = resolve('build/pretend-kit/INSCoreMedia.framework')
const products = resolve('build/swift-tests')
const wishes = mkdtempSync(join(tmpdir(), 'robot360-pictures-'))
try {
  prepare()
  const swift = [
    ...['-workspace', 'ios/Runner.xcworkspace', '-scheme', 'Runner', '-derivedDataPath', products],
    ...['-destination', `id=${phone.udid}`],
  ]
  run(8, 'xcodebuild', 'build-for-testing', ...swift)
  const built = join(products, 'Build/Products/Debug-iphonesimulator/Runner.app')
  mkdirSync(pretend, { recursive: true })
  run(
    ...[2, 'xcrun', '--sdk', 'iphonesimulator', 'clang', '-dynamiclib', '-fobjc-arc', '-fmodules'],
    ...['-target', `${process.arch}-apple-ios15.0-simulator`, 'ios/PretendKit/PretendKit.m'],
    ...['-install_name', '@rpath/INSCoreMedia.framework/INSCoreMedia'],
    ...['-o', join(pretend, 'INSCoreMedia')],
  )
  const about = {
    CFBundleExecutable: 'INSCoreMedia',
    CFBundleIdentifier: 'dev.robot360.pretend-kit',
    CFBundlePackageType: 'FMWK',
    CFBundleShortVersionString: 'pretend',
    CFBundleVersion: '1',
  }
  writeFileSync(join(pretend, 'Info.plist'), JSON.stringify(about))
  run(1, 'plutil', '-convert', 'xml1', join(pretend, 'Info.plist'))
  run(1, 'cp', '-R', pretend, join(built, 'Frameworks/'))
  simctl(2, 'install', phone.udid, built)
  simctl(1, 'privacy', phone.udid, 'grant', 'photos-add', app)
  const tests = spawn(
    'xcodebuild',
    [
      'test-without-building',
      ...swift,
      '-only-testing:RunnerTests',
      '-parallel-testing-enabled',
      'NO',
    ],
    {
      stdio: ['ignore', 'pipe', 'inherit'],
      // Xcode gives this to the tests as PICTURES.
      env: { ...process.env, TEST_RUNNER_PICTURES: wishes },
    },
  )
  const slow = setTimeout(() => tests.kill('SIGKILL'), 12 * 60_000)
  const lines = []
  createInterface({ input: tests.stdout }).on('line', (line) => lines.push(line))
  const code = await new Promise((done) => {
    tests.on('exit', done)
    // A test puts an empty file here when it wants a picture of the screen, and waits until the file is gone.
    const look = setInterval(() => {
      for (const wish of readdirSync(wishes)) {
        const picture = join(pictures, wish.replace(/wanted$/, 'png'))
        try {
          simctl(1, 'io', phone.udid, 'screenshot', picture)
        } catch (e) {
          problems.push(`The picture ${wish}: ${e.message}`)
        }
        rmSync(join(wishes, wish))
      }
    }, 500)
    tests.on('exit', () => clearInterval(look))
  })
  clearTimeout(slow)
  console.log(lines.filter((line) => /\bTest |error:/.test(line)).join('\n'))
  if (code !== 0) {
    console.log(lines.slice(-80).join('\n'))
    throw new Error('failed')
  }
  if (!existsSync(join(pictures, '12-clip-exported.png')))
    throw new Error('the clip screen was not tested')
} catch (e) {
  problems.push(`The Swift tests: ${e.message}`)
}

// The team's certificate and Insta360's kit go into the finished app, after GitHub built it. Do the same with the
// app that the Swift tests left on the phone, and start it. Look at the picture to know that the app found both.
try {
  const work = mkdtempSync(join(tmpdir(), 'robot360-finished-app-'))
  const [before, certified, after] = ['1.ipa', '2.ipa', '3.ipa'].map((name) => join(work, name))
  mkdirSync(join(work, 'Payload'))
  const installed = simctl(1, 'get_app_container', phone.udid, app, 'app').trim()
  run(1, 'cp', '-R', installed, join(work, 'Payload/Runner.app'))
  const inside = `Payload/Runner.app/Frameworks/App.framework/flutter_assets/${builtIn}`
  if (existsSync(join(work, inside))) throw new Error('This app already had a certificate.')
  rmSync(join(work, 'Payload/Runner.app/Frameworks/INSCoreMedia.framework'), { recursive: true })
  run(2, 'sh', '-c', 'cd "$1" && zip -qry 1.ipa Payload && rm -r Payload', 'sh', work)
  run(2, 'tool/add_certificate.sh', robot.certificate, before, certified)
  run(2, 'tool/add_x5_kit.sh', certified, after, pretend)
  run(2, 'unzip', '-q', after, '-d', work)
  simctl(1, 'uninstall', phone.udid, app)
  simctl(2, 'install', phone.udid, join(work, 'Payload/Runner.app'))
  simctl(1, 'launch', phone.udid, app)
  await delay(30_000)
  simctl(1, 'io', phone.udid, 'screenshot', join(pictures, '9-finished-app.png'))
  console.log('The finished app started with a certificate and a kit that were added later.')
} catch (e) {
  problems.push(`Adding the certificate and the kit to the finished app: ${e.message}`)
}
await Promise.all([robot.close(), other.close()])

for (const problem of problems) console.error(problem)
process.exit(problems.length ? 1 : 0)
