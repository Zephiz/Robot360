// Builds, starts and changes the pretend robot. Used by sim.mjs and checks.mjs.
import { spawn } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { dirname, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../..')
export const FIELD = 'http://localhost:8388'
export const HOTSPOT = 'http://localhost:8389'
export const PAGE = 'http://localhost:8390'
export const PASSWORD = 'robot'

// The real robot's history. Before 22 December it ran the 18 December version, then the first of the new Field.
const BEFORE = 'dbb6a4d7'
const ON_ROBOT = 'd2a6df6'
const NEW_FIELD = 'claude/project-thread-o1wbfq'
const HELPER = 'field/host/robot360-x5'

export class Stop extends Error {}

export function run(command, args, { input, quiet = true, allowFailure = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd: REPO,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    const out = []
    const err = []
    child.stdout.on('data', (d) => (out.push(d), quiet || process.stdout.write(d)))
    child.stderr.on('data', (d) => (err.push(d), quiet || process.stderr.write(d)))
    child.stdin.on('error', () => {})
    if (input?.pipe) input.pipe(child.stdin)
    else child.stdin.end(input)
    child.on('error', (e) => fail(new Stop(`${command} could not be started. ${e.message}`)))
    child.on('close', (code) => {
      const result = { code, out: Buffer.concat(out), text: Buffer.concat(out).toString().trim() }
      if (!code || allowFailure) return done(result)
      const said = (Buffer.concat(err).toString().trim() || result.text)
        .split('\n')
        .slice(-12)
        .join('\n')
      fail(new Stop(`${command} ${args.slice(0, 6).join(' ')} failed.\n${said}`))
    })
  })
}

const compose = (args, options) =>
  run('docker', ['compose', '-f', resolve(HERE, 'compose.yaml'), ...args], options)
const git = (args, options) => run('git', args, options)

// Runs a shell command on one of the pretend computers, as root unless `user` says otherwise.
export const on = (board, script, { user, ...options } = {}) =>
  compose(['exec', '-T', ...(user ? ['-u', user] : []), board, 'bash', '-c', script], options)

export async function commitOf(version) {
  const find = async (ref) =>
    (await git(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], { allowFailure: true }))
      .text
  if (version === 'here') {
    // Includes changes to files that Git knows, not new files
    return (await git(['stash', 'create'], { allowFailure: true })).text || find('HEAD')
  }
  if (version === 'newest' || version === 'main') {
    const branch = version === 'main' ? 'main' : NEW_FIELD
    await git(['fetch', '--quiet', 'origin', branch])
    return find('FETCH_HEAD')
  }
  const ref = version === 'today' ? ON_ROBOT : version
  let commit = await find(ref)
  if (!commit) {
    await git(['fetch', '--quiet', 'origin', 'main'])
    await git(['fetch', '--quiet', 'origin', NEW_FIELD])
    commit = await find(ref)
  }
  if (!commit) throw new Stop(`There is no version called ${version}.`)
  return commit
}

const has = async (commit, file) =>
  !(await git(['cat-file', '-e', `${commit}:${file}`], { allowFailure: true })).code

export async function checkPc() {
  const found = await run('docker', ['version', '--format', '{{.Server.Os}}'], {
    allowFailure: true,
  }).catch(() => null)
  if (!found)
    throw new Stop(
      'This needs Docker Desktop. Install it from https://www.docker.com/products/docker-desktop/ , restart the PC and start this again.',
    )
  if (found.code)
    throw new Stop(
      'Docker is installed but not running. Open Docker Desktop, wait until it says Running and try again.',
    )
  if (found.text !== 'linux')
    throw new Stop('Switch Docker Desktop to Linux containers and try again.')
  // Nothing in the simulator can leave it. This only avoids two robots on the same addresses.
  const near = Object.values(networkInterfaces())
    .flat()
    .some((n) => /^10\.21\./.test(n.address) && !n.address.endsWith('.254'))
  if (near)
    throw new Stop(
      "This PC is on the real robot's network. Leave the robot's Wi-Fi first, so the two are not mixed up.",
    )
}

export const down = () => compose(['down', '--volumes', '--timeout', '3'])

async function waitFor(what, test, seconds = 60) {
  const until = Date.now() + seconds * 1000
  while (Date.now() < until) {
    if (await test().catch(() => false)) return
    await delay(500)
  }
  throw new Stop(`${what} did not get ready in ${seconds} seconds.`)
}

const ready = (board) => async () =>
  !(await on(board, 'test -e /run/robot-sim/ready', { allowFailure: true })).code

// Files of one version, exactly as Git has them, also on Windows
const archive = async (commit, ...paths) =>
  (await git(['-c', 'core.autocrlf=false', 'archive', '--format=tar', commit, ...paths])).out

// Which files on the pretend robot are not exactly those of this version of Field
export async function differences(version) {
  const source = await archive(await commitOf(version), 'field', 'workshop')
  await on('nos', 'rm -rf /tmp/wanted; mkdir /tmp/wanted; tar -xf - -C /tmp/wanted', {
    input: source,
  })
  const found = await on(
    'nos',
    'cd /opt/robot360-field; diff -rq field /tmp/wanted/field; diff -rq workshop /tmp/wanted/workshop',
    {
      allowFailure: true,
    },
  )
  // Not every file of the repository belongs on the robot
  return found.text.split('\n').filter((line) => line && !line.startsWith('Only in /tmp/wanted'))
}

export async function start(version, say = () => {}) {
  await checkPc()
  const commit = await commitOf(version)
  say('Building the pretend robot. The first time takes a few minutes.')
  await compose(['build', '--quiet', 'aos'])
  await down()
  say('Starting its three computers')
  await compose(['up', '--detach', '--quiet-pull'])
  await Promise.all(['aos', 'nos', 'gos'].map((b) => waitFor(b.toUpperCase(), ready(b))))
  const installable = await has(commit, HELPER)
  const first = installable ? await commitOf(BEFORE) : commit
  say(`Preparing NOS with Field ${first.slice(0, 7)}`)
  const source = await archive(first, 'field', 'workshop/capture', 'workshop/lib')
  await on('nos', 'rm -rf /tmp/field-src; mkdir /tmp/field-src; tar -xf - -C /tmp/field-src', {
    input: source,
  })
  await on('nos', '/opt/robot-sim/provision-nos.sh')
  const certificate = await on('nos', 'cat /var/lib/robot360-field/.robot360-field/local-ca.pem')
  await on('desk', 'cat > /tmp/field-ca.pem', { input: certificate.out })
  await waitFor('Field', async () => (await fetch(FIELD)).ok, 40)
  await laptop()
  await installed(first)
  if (installable && (await install(version, { say })).code)
    throw new Stop('The installer did not finish. Its own words are above.')
}

// Remembers the version, for the checks
const installed = (commit) => on('laptop', `echo ${commit} > ~/installed`)
export const running = async () => (await on('laptop', 'cat ~/installed')).text

// The operator's laptop as the office guide sets it up, with a made-up X5 name and Wi-Fi password
async function laptop() {
  const key = (await on('gos', 'cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub')).text
  const files = {
    '.ssh/config': `Host m20-gos
  HostName 192.168.77.10
  HostKeyAlias 10.21.31.104
  User user
Host m20-nos
  HostName 10.21.31.106
  HostKeyAlias 10.21.31.106
  ProxyJump m20-gos
  User user
`,
    '.ssh/known_hosts': `10.21.31.104 ${key}\n10.21.31.106 ${key}\n`,
    '.robot360/workspace.json': JSON.stringify({ root: '/home/laptop/Sync_Workspace' }),
    'Sync_Workspace/Tools/Robot360/x5.local.json': JSON.stringify({
      ssid: 'X5 SIM001.OSC',
      password: 'simulated-only',
    }),
  }
  for (const [name, text] of Object.entries(files))
    await on('laptop', `umask 077; mkdir -p ~/"$(dirname '${name}')"; cat > ~/'${name}'`, {
      input: text,
    })
  await on(
    'laptop',
    'mkdir -p ~/robot360-field-install; cp -r /opt/wheels ~/robot360-field-install/x5-wheels',
  )
}

// Runs the repository's real installer on the laptop. The installer itself comes from what is checked out on the PC,
// normally main, and can differ from the Field that it installs.
export async function install(version, { installer, say = () => {}, quiet = false } = {}) {
  const field = await commitOf(version)
  const from = await commitOf(installer || (version === 'here' ? 'here' : 'main'))
  // The installer takes Field from main once main has the X5 helper, and from its own branch before that.
  const main = (await has(from, HELPER)) ? field : from
  // Only these three commits, without their history
  const refs = { main, [NEW_FIELD]: field, installer: from }
  const commits = [...new Set(Object.values(refs))]
  const objects = (await git(['rev-list', '--objects', '--no-walk', ...commits])).text
  const names = objects.split('\n').map((line) => line.split(' ')[0])
  const pack = await git(['pack-objects', '--stdout', '--quiet'], {
    input: names.join('\n') + '\n',
  })
  await on('laptop', 'cat > /tmp/repo.pack', { input: pack.out })
  await on(
    'laptop',
    `set -e; cd ~; rm -rf origin.git Robot360; git init -q --bare origin.git
     git -C origin.git index-pack --stdin < /tmp/repo.pack >/dev/null
     printf '%s\\n' ${commits.join(' ')} > origin.git/shallow
     ${Object.entries(refs)
       .map(([name, commit]) => `git -C origin.git update-ref refs/heads/${name} ${commit}`)
       .join('\n')}
     git clone -q --no-local --branch installer origin.git Robot360`,
  )
  say(`Running the real installer: Field ${field.slice(0, 7)}, installer ${from.slice(0, 7)}`)
  const result = await on('laptop', '/opt/robot-sim/laptop-install.py', {
    allowFailure: true,
    quiet,
  })
  if (!result.code) await installed(field)
  return result
}

async function change(name, value) {
  const answer = await fetch(`${PAGE}/api/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  })
  const result = await answer.json()
  if (!answer.ok) throw new Stop(result.error || 'The simulator refused this.')
  return result
}
export const setRobot = (value) => change('robot', value)
export const setX5 = (value) => change('x5', value)
export const setPhone = (online) => change('phone', { online })
export const state = async () => (await fetch(PAGE + '/api/state')).json()
