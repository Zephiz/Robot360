// The robot simulator: `node tools/robot-sim/sim.mjs`, or double-click "Robot simulator.cmd" on Windows.
// Without words after it, it asks. README.md has the words.
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { check } from './checks.mjs'
import * as lab from './lab.mjs'

const say = (text) => console.log(text)
const READY = `
The pretend robot is ready. Keep Docker Desktop open.
  Field:          ${lab.FIELD}   password: ${lab.PASSWORD}
  Faults and map: ${lab.PAGE}
`

function show(url) {
  const [command, ...args] = { win32: ['cmd', '/c', 'start', ''], darwin: ['open'] }[
    process.platform
  ] || ['xdg-open']
  spawn(command, [...args, url], { stdio: 'ignore', detached: true })
    .on('error', () => {})
    .unref()
}

async function test(names) {
  const results = await check(names, say)
  const bad = results.filter((r) => !r.ok && !r.known)
  const known = results.filter((r) => r.known).length
  say(`\n${results.length - bad.length - known} of ${results.length} checks passed.`)
  if (known)
    say(`${known} failed because of faults in Field that are already known, marked with !.`)
  if (bad.length) process.exitCode = 1
}

async function install(version, installer) {
  const { code } = await lab.install(version, { installer, say })
  if (code) throw new lab.Stop('The installer did not finish. Its own words are above.')
}

const commands = {
  async start(version = 'today') {
    await lab.start(version, say)
    say(READY)
  },
  install: (version = 'newest', installer) => install(version, installer),
  test: (...names) => test(names),
  // Everything that the automatic checks on GitHub run
  async all(version = 'today') {
    await lab.start(version, say)
    await test([])
  },
  // A minute recorded on the real robot takes the place of the made-up LiDAR. Such files are private: never in Git.
  async lidar(file) {
    await lab.playLidar(file)
    say(
      file
        ? 'The pretend LiDAR plays this recording now. Close the live view for a moment.'
        : 'The pretend LiDAR shows the made-up rooms again.',
    )
  },
  async stop() {
    await lab.down()
    say('The pretend robot is off and empty.')
  },
}

const MENU = `
Pretend M20 robot, for trying Field without the robot

  1  Start it with the Field that is on the robot today
  2  Start it with the newest Field
  3  Install the newest Field over the running one, as on the real robot
  4  Run all checks (about 6 minutes)
  5  Turn it off and empty it
  Enter closes this window. The pretend robot stays on.
`

async function menu() {
  const input = createInterface({ input: process.stdin, output: process.stdout })
  for (;;) {
    say(MENU)
    const choice = (await input.question('Your choice: ')).trim()
    if (!choice) break
    try {
      if (choice === '1' || choice === '2') {
        await commands.start(choice === '1' ? 'today' : 'newest')
        show(lab.FIELD)
        show(lab.PAGE)
      } else if (choice === '3') await commands.install()
      else if (choice === '4') await commands.test()
      else if (choice === '5') await commands.stop()
    } catch (e) {
      say('\n' + explain(e))
    }
  }
  input.close()
}

const explain = (e) =>
  e instanceof lab.Stop
    ? e.message
    : e.cause?.code === 'ECONNREFUSED'
      ? 'The pretend robot is off. Start it first.'
      : e.stack

const [word, ...rest] = process.argv.slice(2)
if (!word) await menu()
else if (!Object.hasOwn(commands, word)) {
  say('Use start, install, test, all, lidar or stop. tools/robot-sim/README.md explains them.')
  process.exitCode = 1
} else {
  try {
    await lab.checkPc()
    await commands[word](...rest)
  } catch (e) {
    say(explain(e))
    process.exitCode = 1
  }
}
