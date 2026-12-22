// Installs Field on the M20 (NOS) and the X5 helper (GOS) from this PC. Start it with "Install Field on robot.cmd".
// Nothing here reads or stores the robot password: ssh and sudo ask for it in this window.
//   --copy-only   copies the files to the robot and stops before anything is installed
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_CONF, findWorkspaces } from '../../../workshop/lib/paths.mjs'
import { x5Conf } from '../../../workshop/lib/setup.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')
const WORK = join(homedir(), 'robot360-field-install') // the login key stays here, outside Git and Drive
const KEY = join(WORK, 'm20_key')
const CONFIG = join(WORK, 'config')
// The new Field is on this branch until it is merged. After that main has the X5 helper and is used instead.
const PREVIEW = 'claude/project-thread-o1wbfq'
const HELPER = 'field/host/robot360-x5'
const copyOnly = process.argv.includes('--copy-only')
// name, SHA-256 and address of the Bluetooth libraries for Python 3.8 on ARM64
const WHEELS = [
  [
    'bleak',
    '0.22.3',
    'bleak-0.22.3-py3-none-any.whl',
    '1e62a9f5e0c184826e6c906e341d8aca53793e4596eeaf4e0b191e7aca5c461c',
  ],
  [
    'dbus-fast',
    '2.24.4',
    'dbus_fast-2.24.4-cp38-cp38-manylinux_2_17_aarch64.manylinux2014_aarch64.whl',
    '556c6d5378aa990d935eba24160b1af09e79f3382ba5aea484cac348d318d62c',
  ],
  [
    'async-timeout',
    '4.0.3',
    'async_timeout-4.0.3-py3-none-any.whl',
    '7405140ff1230c310e51dc27b3145b9092d659ce68ff733fb0cefe3ee42be028',
  ],
  [
    'typing-extensions',
    '4.13.2',
    'typing_extensions-4.13.2-py3-none-any.whl',
    'a439e7c04b49fec3e5d3e2beaa21755cadbbdc391694e28ccdd36ca4a1408f8c',
  ],
]

class Stop extends Error {}
const slash = (p) => p.replaceAll('\\', '/')

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { cwd: REPO, maxBuffer: 1 << 28, ...options })
  if (r.error) throw new Stop(`${command} could not be started. ${r.error.message}`)
  return r
}
function git(...args) {
  const r = run('git', args)
  if (r.status) throw new Stop('Git: ' + String(r.stderr).trim())
  return r.stdout
}
const remote = (host, command, input) =>
  run('ssh', ['-F', CONFIG, '-o', 'BatchMode=yes', host, command], { input: input ?? '' })
function must(host, command, input) {
  const r = remote(host, command, input)
  if (r.status) throw new Stop(`${host}: ${String(r.stderr).trim() || 'the command failed'}`)
  return String(r.stdout)
}
// The person answers the password question in this window.
const attended = (host, command, input) =>
  run('ssh', ['-F', CONFIG, ...(input ? [] : ['-t', '-o', 'BatchMode=yes']), host, command], {
    input,
    stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'],
  }).status === 0

// Each computer's address on the robot's own network, from this PC's SSH shortcuts
function address(host) {
  const settings = String(run('ssh', ['-F', CONFIG, '-G', host]).stdout)
  const found = /^hostkeyalias ([\d.]+)\s*$/m.exec(settings)?.[1]
  if (!found)
    throw new Stop(
      `The ${host} shortcut on this PC has no HostKeyAlias. Follow the office SSH guide.`,
    )
  return found
}

function connect() {
  mkdirSync(WORK, { recursive: true })
  const own = join(homedir(), '.ssh', 'config')
  if (!existsSync(own) || !/^\s*Host\s.*\bm20-nos\b/im.test(readFileSync(own, 'utf8')))
    throw new Stop(
      'This PC has no m20-gos and m20-nos shortcuts yet. Follow the office SSH guide in the shared workspace.',
    )
  writeFileSync(
    CONFIG,
    `IdentityFile "${slash(KEY)}"\nIdentitiesOnly yes\nInclude "${slash(own)}"\n`,
  )
  if (!existsSync(KEY)) {
    run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'robot360-field-install', '-f', KEY])
    if (!existsSync(KEY)) throw new Stop('The login key could not be created.')
  }
  for (const host of ['m20-gos', 'm20-nos']) {
    const r = remote(host, 'exit 0')
    if (!r.status) continue
    if (!/Permission denied/.test(String(r.stderr)))
      throw new Stop(
        `No connection to ${host}. Is the robot on and this PC on the office Wi-Fi?\n${String(r.stderr).trim()}`,
      )
    console.log(
      `\nFirst use on this PC: type the ROBOT password for ${host}. Nothing shows while you type.`,
    )
    attended(
      host,
      'umask 077; mkdir -p .ssh; { echo; cat; } >> .ssh/authorized_keys',
      readFileSync(KEY + '.pub', 'utf8').trim() + '\n',
    )
    if (remote(host, 'exit 0').status)
      throw new Stop(`The login to ${host} did not work. Start this again to retry.`)
  }
  for (const host of ['m20-gos', 'm20-nos'])
    if (!must(host, 'ip -br -4 addr').includes(` ${address(host)}/`))
      throw new Stop(`${host} is not the expected computer.`)
}

function source() {
  const has = (commit) => !run('git', ['cat-file', '-e', `${commit}:${HELPER}`]).status
  for (const branch of ['main', PREVIEW]) {
    git('fetch', '--quiet', 'origin', branch)
    const commit = String(git('rev-parse', 'FETCH_HEAD')).trim()
    if (has(commit)) return { branch, commit }
  }
  throw new Stop('The new Field was not found on GitHub.')
}

async function wheels(dir) {
  mkdirSync(dir, { recursive: true })
  for (const [name, version, file, sha] of WHEELS) {
    const path = join(dir, file)
    const good = () =>
      existsSync(path) && createHash('sha256').update(readFileSync(path)).digest('hex') === sha
    if (good()) continue
    const info = await (await fetch(`https://pypi.org/pypi/${name}/${version}/json`)).json()
    const url = info.urls.find((u) => u.filename === file)?.url
    if (url) writeFileSync(path, Buffer.from(await (await fetch(url)).arrayBuffer()))
    if (!good()) throw new Stop(`${file} did not download correctly.`)
  }
}

// The camera's Bluetooth name and, for its battery and card space, its Wi-Fi login
function x5Private() {
  const root = existsSync(DATA_CONF)
    ? JSON.parse(readFileSync(DATA_CONF, 'utf8')).root
    : findWorkspaces()[0]
  const file = root && x5Conf(root)
  if (!file || !existsSync(file)) return null
  const c = JSON.parse(readFileSync(file, 'utf8'))
  const name = c.ble_name || String(c.ssid || '').replace(/\.OSC$/, '')
  if (!/^X5 [A-Z0-9]{6}$/.test(name))
    throw new Stop('Check the X5 name in x5.local.json in the shared workspace.')
  const { ssid, password } = c
  return { name, wifi: ssid && password ? { ssid, password } : null }
}

// The host key this PC already trusts for GOS
function gosKey() {
  const host = address('m20-gos')
  const known = String(
    run('ssh-keygen', ['-F', host, '-f', join(homedir(), '.ssh', 'known_hosts')]).stdout,
  )
  const key = /ssh-ed25519 [A-Za-z0-9+/=]+/.exec(known)?.[0]
  if (!key) throw new Stop('This PC has no trusted host key for GOS yet.')
  return `${host} ${key}\n`
}

function send(host, folder, files, after) {
  const dir = mkdtempSync(join(tmpdir(), 'r360-field-'))
  try {
    for (const [name, data] of files) {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), data)
    }
    const tar = run('tar', ['-cf', '-', '-C', dir, '.'])
    if (tar.status) throw new Stop('The files could not be packed.')
    must(
      host,
      `umask 077; rm -rf ~/${folder} && mkdir ~/${folder} && tar -C ~/${folder} -xf - && cd ~/${folder} && ${after}`,
      tar.stdout,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function copy({ commit }) {
  const blob = (path) => git('cat-file', 'blob', `${commit}:${path}`)
  const own = (name) => readFileSync(join(HERE, name), 'utf8').replaceAll('\r\n', '\n')
  const tree = String(git('ls-tree', '-r', '--name-only', commit, 'field/'))
    .trim()
    .split('\n')
  const app = [
    ...tree.filter(
      (f) => /^field\/[^/]+\.(mjs|js|css|html)$/.test(f) || /^field\/host\/[^/]+$/.test(f),
    ),
    'workshop/capture/mapping.mjs',
    'workshop/lib/bag.mjs',
    'workshop/lib/navlog.mjs',
    'workshop/lib/robotproto.mjs',
  ]
  send(
    'm20-nos',
    'field-stage',
    [
      ...app.map((f) => [f, blob(f)]),
      ['install-nos.sh', own('install-nos.sh')],
      ['gos_host_key', gosKey()],
    ],
    'for f in $(find field workshop -name "*.mjs"); do /opt/robot360-field/bin/node --check $f || exit 1; done',
  )
  const libs = join(WORK, 'x5-wheels')
  await wheels(libs)
  const x5 = x5Private()
  if (
    !x5 &&
    must('m20-gos', 'test -f /etc/robot360-x5.json && echo yes || echo no').trim() !== 'yes'
  )
    throw new Stop('x5.local.json with the X5 name was not found in the shared workspace.')
  send(
    'm20-gos',
    'x5-stage',
    [
      ...[
        HELPER,
        HELPER + '-wake',
        HELPER + '-wifi',
        HELPER + '.sudoers',
        'workshop/lib/x5ble.py',
      ].map((f) => [f.split('/').at(-1), blob(f)]),
      ...WHEELS.map(([, , file]) => ['x5-wheels/' + file, readFileSync(join(libs, file))]),
      ['install-gos.sh', own('install-gos.sh')],
      ['test-x5.py', own('test-x5.py')],
      ...(x5 ? [['robot360-x5.json', JSON.stringify({ name: x5.name }) + '\n']] : []),
      ...(x5?.wifi ? [['robot360-x5-wifi.json', JSON.stringify(x5.wifi) + '\n']] : []),
    ],
    'mkdir lib && for w in x5-wheels/*.whl; do python3 -m zipfile -e $w lib || exit 1; done',
  )
}

async function main() {
  console.log('Robot360: install Field and the X5 helper on the robot\n')
  console.log('1. Connecting')
  connect()
  const from = source()
  console.log(`2. Copying Field ${from.commit.slice(0, 7)} from ${from.branch}`)
  await copy(from)
  if (copyOnly) return console.log('Copied. Nothing was installed.')
  console.log(
    '\nBefore you go on: the robot is parked, no route is running on the controller, and the X5 is next to it.',
  )
  console.log(
    'Type the ROBOT password when asked, once per computer. To stop here, close this window.',
  )
  console.log('\n3. Field on NOS')
  if (!attended('m20-nos', 'sudo -k sh ~/field-stage/install-nos.sh'))
    throw new Stop('Field was not installed. Read the message above.')
  must(
    'm20-gos',
    'cat > ~/x5-stage/x5_helper.pub',
    must('m20-nos', 'cat ~/field-stage/x5_helper.pub'),
  )
  console.log('\n4. X5 helper on GOS')
  if (!attended('m20-gos', 'sudo -k sh ~/x5-stage/install-gos.sh'))
    throw new Stop('The X5 helper was not installed. The new Field works without it.')
  console.log('\nInstalled. Open Field again and sign in.')
}

main().catch((e) => {
  console.error('\nSTOPPED. ' + (e instanceof Stop ? e.message : e.stack))
  process.exitCode = 1
})
