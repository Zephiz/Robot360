// The new app must keep working however the original app (repo Veridian_Robotic) and its Legacy data change: it never
// reads the original app's checkout, folders, temp files or environment names, and never uses its data folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, relative } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { checkWorkspace, findWorkspaces, LEGACY_MARK, WORKSPACE_MARK } from '../workshop/lib/paths.mjs'
import { findSdk, x5Conf, robotConf, robotHost, robotProtocolHost, robotLogin, robotTarget, robotCameraUrl, robotConfMissing, robotSsh, rememberRobotKey, refused, elevateScript } from '../workshop/lib/setup.mjs'
import { fs } from '../workshop/lib/safemove.mjs'
import { keptRoot, appHome } from '../workshop/viewer-template/feedback-store.mjs'
import { TOOL_DIR } from '../workshop/viewer-template/outside.mjs'

const repo = fileURLToPath(new URL('../', import.meta.url))
async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'r360-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  return root
}

test('the original app data is refused as a workspace, even after it is renamed or moved', async (t) => {
  const dir = await scratch(t)
  for (const p of [
    join(dir, 'Legacy', 'Robot360_Data'),
    join(dir, 'Testbed', 'Robot360_Data'),
    join(dir, 'Legacy', 'anything'),
  ]) {
    await mkdir(join(p, 'sessions'), { recursive: true })
    assert.throws(() => checkWorkspace(p), /original app/, p)
  }
  const marked = join(dir, 'renamed-by-hand')
  await mkdir(join(marked, 'sessions'), { recursive: true })
  await writeFile(join(marked, LEGACY_MARK), '{"app":"veridian-robotic"}')
  assert.throws(() => checkWorkspace(marked), /original app/)
  const own = join(dir, 'Sync_Workspace')
  await mkdir(join(own, 'sessions'), { recursive: true })
  assert.doesNotThrow(() => checkWorkspace(own))
})

test('findWorkspaces locates Sync_Workspace or a renamed marked workspace, deduplicates Drive mirrors and skips Legacy', async (t) => {
  const dir = await scratch(t)
  const myDrive = join(dir, 'home-drive')
  const streamDrive = join(dir, 'g-drive')
  const shortcut = join(dir, 'shortcut-target')

  // Primary Sync_Workspace in home My Drive
  const primary = join(myDrive, 'Sync_Workspace')
  await mkdir(join(primary, 'sessions', '2026-12-10_office_l3_route'), { recursive: true })
  await mkdir(join(primary, 'sites'), { recursive: true })
  await mkdir(join(primary, 'feedback'), { recursive: true })
  await writeFile(join(primary, WORKSPACE_MARK), JSON.stringify({ app: 'robot360' }))

  // Legacy data inside Sync_Workspace and top-level Robot360_Data must never be returned
  const legacyInside = join(primary, 'Legacy', 'Robot360_Data')
  await mkdir(join(legacyInside, 'sessions', '2026-12-10_office_l3_route'), { recursive: true })
  await writeFile(join(legacyInside, LEGACY_MARK), JSON.stringify({ app: 'veridian-robotic' }))
  const oldTop = join(streamDrive, 'Robot360_Data')
  await mkdir(join(oldTop, 'sessions', 'old_run'), { recursive: true })
  await mkdir(join(oldTop, 'sites'), { recursive: true })
  await mkdir(join(oldTop, 'feedback'), { recursive: true })

  // Duplicate copy of the same sessions via a second Drive account/mount: must deduplicate to home My Drive
  const duplicate = join(streamDrive, 'Team_Folder_Alias')
  await mkdir(join(duplicate, 'sessions', '2026-12-10_office_l3_route'), { recursive: true })
  await writeFile(join(duplicate, WORKSPACE_MARK), JSON.stringify({ app: 'robot360' }))

  assert.deepEqual(findWorkspaces([myDrive, streamDrive]), [primary])

  // Colleague using a different folder name directly as a shortcut target
  await mkdir(join(shortcut, 'sessions', '2026-12-10_office_l3_route'), { recursive: true })
  await writeFile(join(shortcut, WORKSPACE_MARK), JSON.stringify({ app: 'robot360' }))
  assert.deepEqual(findWorkspaces([shortcut]), [shortcut])
})

test('choosing the workspace marks it as this app\'s, so the original app can refuse it', async (t) => {
  const dir = await scratch(t)
  const own = join(dir, 'Sync_Workspace')
  await mkdir(join(own, 'sessions'), { recursive: true })
  const env = { ...process.env, R360_HOME: join(dir, 'home'), R360_PROJECT: '', R360_SHARED: '' }
  const r = spawnSync(process.execPath, ['app.mjs', 'workspace', own], {
    cwd: repo,
    env,
    encoding: 'utf8',
  })
  assert.equal(r.status, 0, r.stderr)
  const mark = JSON.parse(await readFile(join(own, WORKSPACE_MARK), 'utf8'))
  assert.equal(mark.app, 'robot360')
})

test('the robot settings, sudo password, X5 Wi-Fi file and SDK come from the workspace Tools folder, not Git or the original app', async (t) => {
  const dir = await scratch(t)
  const root = join(dir, 'Sync_Workspace')
  assert.equal(x5Conf(root), join(root, 'Tools', 'Robot360', 'x5.local.json'))
  assert.equal(robotConf(root), join(root, 'Tools', 'Robot360', 'robot.local.json'))
  assert.equal(robotHost(root), null)
  assert.equal(robotProtocolHost(root), null)
  assert.equal(robotLogin(root), null)
  assert.deepEqual(robotConfMissing(root), ['file'])
  assert.throws(() => robotSsh(root), /robot\.local\.json/)
  assert.throws(() => elevateScript(root), /robot\.local\.json/)
  assert.throws(() => robotTarget(root), /robot\.local\.json/)
  assert.throws(() => robotCameraUrl(root, 'front'), /robot\.local\.json/)
  await mkdir(join(root, 'Tools', 'Robot360'), { recursive: true })
  await writeFile(
    robotConf(root),
    JSON.stringify({
      host: '198.51.100.10',
      user: 'operator',
      password: "a'b&c$d",
      cameras: {
        front: 'rtsp://198.51.100.11:8554/video1',
        rear: 'rtsp://198.51.100.11:8554/video2',
      },
    }),
  )
  assert.deepEqual(robotConfMissing(root), ['protocolHost'])
  assert.equal(robotProtocolHost(root), '198.51.100.11')
  await writeFile(
    robotConf(root),
    JSON.stringify({
      host: '198.51.100.10',
      protocolHost: '198.51.100.12',
      user: 'operator',
      password: "a'b&c$d",
      cameras: {
        front: 'rtsp://198.51.100.11:8554/video1',
        rear: 'rtsp://198.51.100.11:8554/video2',
      },
    }),
  )
  assert.deepEqual(robotConfMissing(root), [])
  assert.equal(robotHost(root), '198.51.100.10')
  assert.equal(robotProtocolHost(root), '198.51.100.12')
  assert.equal(robotLogin(root), 'ssh operator@198.51.100.10')
  assert.deepEqual(robotTarget(root), {
    host: '198.51.100.10',
    user: 'operator',
    target: 'operator@198.51.100.10',
  })
  assert.equal(robotCameraUrl(root, 'front'), 'rtsp://198.51.100.11:8554/video1')
  assert.equal(robotCameraUrl(root, 'rear'), 'rtsp://198.51.100.11:8554/video2')
  const { target, env } = robotSsh(root)
  assert.equal(target, 'operator@198.51.100.10')
  assert.equal(env.R360_SSH_PASSWORD, "a'b&c$d")
  assert.equal(env.SSH_ASKPASS_REQUIRE, 'force')
  assert.equal(env.SSH_ASKPASS, join(repo, 'workshop', 'capture', 'robot-askpass.cmd'))
  if (process.platform === 'win32') {
    const prompt = spawnSync('cmd.exe', ['/d', '/c', 'robot-askpass.cmd'], {
      cwd: join(repo, 'workshop', 'capture'), env: { ...process.env, ...env }, encoding: 'utf8',
    })
    assert.equal(prompt.status, 0)
    assert.equal(prompt.stdout.trimEnd(), env.R360_SSH_PASSWORD)
  }
  assert.equal(elevateScript(root), "SU() { printf '%s\\n' 'a'\\''b&c$d' | sudo -S -p '' \"$@\"; }")
  assert.equal(findSdk(root), null)
  const bin = join(root, 'Tools', 'Insta360_SDK', 'Windows_SDK', 'MediaSDK-3.2.0', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(join(bin, 'MediaSDKTest.exe'), '')
  assert.equal(findSdk(root), bin)
})

test('the robot is recognised before the password is sent, and its key goes to every PC', async (t) => {
  const dir = await scratch(t)
  const root = join(dir, 'Sync_Workspace')
  const own = process.env.R360_HOME
  process.env.R360_HOME = join(dir, 'home with space')
  t.after(() => (own === undefined ? delete process.env.R360_HOME : (process.env.R360_HOME = own)))
  await mkdir(join(root, 'Tools', 'Robot360'), { recursive: true })
  const settings = { host: '198.51.100.10', user: 'operator', password: 'made-up', cameras: {} }
  const put = (more) => writeFile(robotConf(root), JSON.stringify({ ...settings, ...more }))
  const read = async () => JSON.parse(await readFile(robotConf(root), 'utf8'))
  const lists = () => robotSsh(root).options.find((o) => o.startsWith('GlobalKnownHostsFile='))
  await put()
  // no key saved yet: only a robot that this PC already knows
  assert.ok(robotSsh(root).options.includes('StrictHostKeyChecking=yes'))
  assert.equal(lists(), undefined)
  // a PC that knows the robot saves the key that works, not an old one from its list
  const tried = [], good = 'ssh-ed25519 REVG'
  const works = async (key) => (tried.push(key), key === good)
  const list = '# Host found: line 1\n|1|x ssh-rsa QUJD\n@revoked x ssh-ed25519 WFla\n|1|x ssh-ed25519 T0xE\r\n|1|x ssh-ed25519 REVG comment\n'
  assert.equal(await rememberRobotKey(root, works, () => ''), null)
  assert.equal(await rememberRobotKey(root, async () => false, () => list), null)
  assert.deepEqual(await read(), settings)
  assert.equal(await rememberRobotKey(root, works, () => list), good)
  assert.deepEqual(tried, ['ssh-rsa QUJD', 'ssh-ed25519 T0xE', good])
  assert.deepEqual(await read(), { ...settings, hostKey: good })
  // removing its line by hand leaves a readable file
  const text = await readFile(robotConf(root), 'utf8')
  assert.deepEqual(JSON.parse(text.split('\n').filter((l) => !l.includes('hostKey')).join('\n')), settings)
  // the saved key comes next to this PC's own list, which ssh reads anyway, for whatever address the robot has
  const file = join(process.env.R360_HOME, 'robot-known-hosts')
  assert.equal(lists(), `GlobalKnownHostsFile="${file.replaceAll('\\', '/')}"`)
  assert.ok(!robotSsh(root).options.some((o) => o.startsWith('UserKnownHostsFile')))
  // a user folder such as C:\\Users\\Mu'az: ssh reads a single quote as the start of a quoted part
  const home = process.env.R360_HOME
  process.env.R360_HOME = join(dir, "Mu'az")
  assert.match(lists(), /^GlobalKnownHostsFile=".*Mu'az\/robot-known-hosts"$/)
  process.env.R360_HOME = home
  const only = robotSsh(root, 'ssh-ed25519 T0xE').options
  assert.ok(only.includes('UserKnownHostsFile=none'), 'a check of one key does not use the list')
  assert.equal(await readFile(file, 'utf8'), '198.51.100.10 ssh-ed25519 REVG\n')
  await put({ hostKey: good, host: '198.51.100.20' })
  lists()
  assert.equal(await readFile(file, 'utf8'), '198.51.100.20 ssh-ed25519 REVG\n')
  assert.equal(await rememberRobotKey(root, works, () => assert.fail('the saved key works')), good)
  // the robot was installed again: the key that works now replaces the saved one
  await put({ hostKey: 'ssh-ed25519 T0xE' })
  assert.equal(await rememberRobotKey(root, works, () => list), good)
  assert.equal((await read()).hostKey, good)
  // Drive holds the file for a moment
  await put()
  t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EPERM' }) }, { times: 2 })
  assert.equal(await rememberRobotKey(root, works, () => list), good)
  // settings that changed or can't be read meanwhile are left alone
  for (const other of ['{"host": "198.51', JSON.stringify({ ...settings, host: '198.51.100.30' })]) {
    await put()
    assert.equal(await rememberRobotKey(root, async () => (await writeFile(robotConf(root), other), true), () => list), null)
    assert.equal(await readFile(robotConf(root), 'utf8'), other)
  }
  // anything but one key is not used
  for (const hostKey of ['198.51.100.10 ssh-ed25519 REVG', 'ssh-ed25519 REVG\n* ssh-ed25519 WFla', 7]) {
    await put({ hostKey })
    assert.equal(lists(), undefined)
  }
  // a refused login says so, whatever was asked; every other answer goes through
  assert.throws(() => refused({ code: 255, out: 'Host key verification failed.\r\n' }), /does not recognise the robot/)
  assert.equal(refused({ code: 255, out: 'ssh: connect timed out' }).code, 255)
  // an address or user that ssh could read as an option
  for (const bad of [{ host: '-oProxyCommand=x' }, { user: '-oProxyCommand=x' }, { host: 'a b' }, { user: 'a@b' }]) {
    await put(bad)
    assert.throws(() => robotSsh(root), /not allowed/)
    assert.equal(robotLogin(root), null)
  }
})

test("per-PC files live in this app's own folder, not in the system temp or %LOCALAPPDATA%\\Robot360", () => {
  assert.ok(keptRoot().startsWith(appHome()))
  assert.ok(TOOL_DIR.startsWith(appHome()))
  assert.ok(!/AppData[\\/]Local[\\/]Robot360/i.test(TOOL_DIR))
})

test('no code reads the original app checkout, its temp names or its environment names', async () => {
  const files = []
  const walk = async (d) => {
    for (const e of await readdir(d, { withFileTypes: true })) {
      if (['node_modules', '.git', 'test'].includes(e.name)) continue
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else if (/\.(mjs|js|cmd|py)$/.test(e.name)) files.push(p)
    }
  }
  await walk(repo)
  const banned = [
    [/Veridian_Robotic[\\/]/i, 'the original app checkout'],
    [/ROBOT360_[A-Z]/, 'the original app environment names (use R360_)'],
    [/tmpdir\(\),\s*'robot360[-_](stills|feedback-kept|part)/, 'the original app temp folders'],
    [/['"]robot360_part['"]/, 'the original app Process temp folder'],
    [/Legacy[\\/]+Robot360_Data/i, 'the original app data folder'],
    [/["']wizard["'],\s*["']x5\.local\.json/, 'the original app X5 Wi-Fi file location'],
    [/@echo '\\r/, 'the robot password (it belongs in Tools/Robot360/robot.local.json)'],
    [/printf\s+["']'\\n["']\s*\|\s*sudo\s+-S/, 'a hardcoded robot sudo password (it belongs in Tools/Robot360/robot.local.json)'],
    [/^\s*import\b[^;\n]*['"]node:sqlite['"]/m, 'a static node:sqlite import (breaks Node 22.5-22.12; use lazy dynamic import)'],
  ]
  const hits = []
  const endpoints = []
  for (const f of files) {
    const lines = (await readFile(f, 'utf8'))
      .split(/\r?\n/)
      .filter((line) => !/^\s*\/\//.test(line))
    for (const line of lines) {
      if (/\b10\.21\.31\.\d+/.test(line)) {
        assert.equal(line === "export const DEFAULT_ROBOT_HOST = '10.21.31.103'", true,
          'Unexpected robot address in ' + relative(repo, f))
        endpoints.push(relative(repo, f))
      }
    }
    const text = lines.join('\n')
    for (const [re, what] of banned) if (re.test(text)) hits.push(`${relative(repo, f)}: ${what}`)
  }
  assert.deepEqual(hits, [])
  // Pin the one onboard factory default. Desktop targets come from robot.local.json.
  assert.deepEqual(endpoints, [join('field', 'nav.mjs')])
  assert.ok(existsSync(join(repo, 'workshop', 'lib', 'setup.mjs')))
})
