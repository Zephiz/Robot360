// Where this app finds what it needs and may not keep in Git (Hafiz, 13–14 Dec: the files the app needs live in the
// repo or in the team workspace on Drive; a PC keeps only caches, temp files and installed tools). Secrets and vendor
// device defaults stay out of public Git and are read straight from <workspace>/Tools, so a new PC needs only the repo,
// Drive sync and the workspace choice:
//   - robot.local.json (robot host, SSH user, password and camera RTSP URLs): <workspace>/Tools/Robot360/robot.local.json.
//     R360_ROBOT_CONF names another file. Robot360 adds "hostKey", the robot's own SSH key, after a login from a PC
//     that knows the robot (rememberRobotKey).
//   - x5.local.json (the X5 Wi-Fi name and password): <workspace>/Tools/Robot360/x5.local.json.
//     The robot and X5 code itself is in the repo (capture/devices.mjs, lib/x5*.mjs, lib/frontcam.mjs), as in the
//     original app. R360_X5_CONF names another file.
//   - the Insta360 MediaSDK (licensed): the newest folder holding MediaSDKTest.exe in <workspace>/Tools/Insta360_SDK,
//     when INSTA360_MEDIASDK and the saved setting are both empty.
// cloudflared is an installed tool: downloaded on first use into the app's local folder (viewer-template/outside.mjs).
// Nothing here reads the original app's checkout or its Legacy data.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fs, retry } from './safemove.mjs'

export const toolsOf = (root) => process.env.R360_TOOLS || join(root, 'Tools')
export const x5Conf = (root) => process.env.R360_X5_CONF || join(toolsOf(root), 'Robot360', 'x5.local.json')
export const robotConf = (root) =>
  process.env.R360_ROBOT_CONF || join(toolsOf(root), 'Robot360', 'robot.local.json')

const robotConfHint = (root) =>
  `put robot.local.json ({"host": "...", "protocolHost": "...", "user": "...", "password": "...", "cameras": {"front": "rtsp://...", "rear": "rtsp://..."}}) in ${join(toolsOf(root), 'Robot360')}, let Drive sync, then try again.`

export function readRobotConf(root) {
  const file = robotConf(root)
  if (!existsSync(file)) return null
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

export function robotHost(root) {
  const host = readRobotConf(root)?.host
  return typeof host === 'string' && host.trim() ? host.trim() : null
}

// Robot inspection-protocol host (UDP 30000 / TCP 30001 for Check robot and navstate.jsonl).
// Separate from the Linux NOS SSH host on Lynx M20 Pro; falls back to the front camera RTSP host
// while an older robot.local.json is still syncing across PCs.
export function robotProtocolHost(root) {
  const c = readRobotConf(root)
  if (typeof c?.protocolHost === 'string' && c.protocolHost.trim()) return c.protocolHost.trim()
  const cam = c?.cameras?.front || c?.cameras?.rear
  if (typeof cam === 'string') {
    try {
      const h = new URL(cam.trim()).hostname
      if (h) return h
    } catch {}
  }
  return null
}

export function robotUser(root) {
  const user = readRobotConf(root)?.user
  return typeof user === 'string' && user.trim() ? user.trim() : null
}

// Both become part of an ssh command.
const SSH_HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i
const SSH_USER = /^[a-z_][a-z0-9_.-]*$/i

export function robotLogin(root) {
  const host = robotHost(root)
  const user = robotUser(root)
  return host && user && SSH_HOST.test(host) && SSH_USER.test(user) ? `ssh ${user}@${host}` : null
}

export function robotTarget(root) {
  const host = robotHost(root)
  const user = robotUser(root)
  if (!host || !user)
    throw new Error(`No robot host or user: ${robotConfHint(root)}`)
  if (!SSH_HOST.test(host) || !SSH_USER.test(user))
    throw new Error(`Correct ${SSH_HOST.test(host) ? 'user' : 'host'} in ${robotConf(root)}: it has characters that are not allowed.`)
  return { host, user, target: `${user}@${host}` }
}

export function robotCameraUrl(root, name) {
  const url = readRobotConf(root)?.cameras?.[name]
  if (typeof url !== 'string' || !url.trim())
    throw new Error(`No ${name} camera URL in robot.local.json: ${robotConfHint(root)}`)
  return url.trim()
}

export function robotConfMissing(root) {
  const c = readRobotConf(root)
  if (!c) return ['file']
  const miss = []
  if (typeof c.host !== 'string' || !c.host.trim()) miss.push('host')
  if (typeof c.protocolHost !== 'string' || !c.protocolHost.trim()) miss.push('protocolHost')
  if (typeof c.user !== 'string' || !c.user.trim()) miss.push('user')
  if (typeof c.password !== 'string' || !c.password) miss.push('password')
  if (typeof c.cameras?.front !== 'string' || !c.cameras.front.trim()) miss.push('cameras.front')
  if (typeof c.cameras?.rear !== 'string' || !c.cameras.rear.trim()) miss.push('cameras.rear')
  return miss
}

export function robotPassword(root) {
  const password = readRobotConf(root)?.password
  if (typeof password !== 'string' || !password)
    throw new Error(`No robot password: ${robotConfHint(root)}`)
  return password
}

// "hostKey" in robot.local.json is the robot's own SSH key, "ssh-ed25519 AAAA...". With it, any PC can tell the team's
// robot from another computer before it sends the password.
const HOST_KEY = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp\d+) [A-Za-z0-9+/]+=*$/
export function robotKey(root) {
  const key = readRobotConf(root)?.hostKey
  return typeof key === 'string' && HOST_KEY.test(key) ? key : null
}
const knownHosts = (host) =>
  spawnSync('ssh-keygen', ['-F', host], { encoding: 'utf8', windowsHide: true, timeout: 10000 }).stdout || ''

// After a login: put the key that works in robot.local.json, for PCs that have not met the robot. PCs that know the
// robot from before may also hold an old key, so `works` logs in with one key alone before it is saved.
// Returns the key that works, or null when there is none or it could not be saved.
export async function rememberRobotKey(root, works, known = knownHosts) {
  const file = robotConf(root), next = file + '.tmp'
  try {
    const { host, user } = robotTarget(root),
      saved = robotKey(root)
    if (saved && (await works(saved))) return saved
    const keys = known(host)
      .split(/\r?\n/)
      .filter((l) => /^[^#@\s]/.test(l))
      .map((l) => l.split(' ').slice(1, 3).join(' '))
      .filter((k) => HOST_KEY.test(k) && k !== saved)
    for (const key of new Set(keys)) {
      if (!(await works(key))) continue
      // read again: Drive may have brought another version meanwhile, or half of one
      const now = readRobotConf(root)
      if (now?.host?.trim() !== host || now.user?.trim() !== user) return null
      const { hostKey, ...rest } = now
      try {
        writeFileSync(next, JSON.stringify({ hostKey: key, ...rest }, null, 2) + '\n', { flush: true })
        retry(() => fs.renameSync(next, file), { tries: 4, waitMs: 250 })
      } finally {
        rmSync(next, { force: true })
      }
      return key
    }
  } catch {}
  return null
}

// ssh refused before it sent the password. The Wizard adds what to do (site-viewer/fixes.js).
export function refused(r) {
  if (r.code === 255 && /Host key verification failed/.test(r.out))
    throw new Error('Host key verification failed. This PC does not recognise the robot.')
  return r
}

// ssh refuses a robot it doesn't know. It goes by the saved key and by this PC's own list of known computers, so a PC
// that works keeps working. only: this one key and nothing else (rememberRobotKey).
// The saved key goes in as the "global" list, which leaves the PC's own list as it is. Quotes only where a space or an
// apostrophe needs them, because scp on Windows has to hand this option on to ssh.
function knownRobot(root, host, only) {
  const key = only || robotKey(root)
  if (!key) return []
  const home = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
  const file = join(home, only ? 'robot-key-check' : 'robot-known-hosts'),
    line = `${host} ${key}\n`
  if (!existsSync(file) || readFileSync(file, 'utf8') !== line) {
    mkdirSync(home, { recursive: true })
    writeFileSync(file, line)
  }
  const path = file.replaceAll('\\', '/')
  return [...(only ? ['-o', 'UserKnownHostsFile=none'] : []), '-o', 'GlobalKnownHostsFile=' + (/[\s']/.test(path) ? `"${path}"` : path)]
}

// Share the mapping helper with camera and file transfers. The password belongs
// only to the SSH/SCP child environment, never a generated command file.
export function robotSsh(root, only) {
  const { host, target } = robotTarget(root)
  return {
    target,
    options: ['-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=yes', ...knownRobot(root, host, only)],
    env: {
      SSH_ASKPASS: fileURLToPath(new URL('../capture/robot-askpass.cmd', import.meta.url)),
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: 'robot360',
      R360_SSH_PASSWORD: robotPassword(root),
    },
  }
}

// elevateScript() defines a bash SU() helper that feeds the password from robot.local.json to sudo -S.
// Single-quote escaping keeps every character literal (', $, \, %, &, etc.).
export function elevateScript(root) {
  const quoted = "'" + robotPassword(root).replace(/'/g, "'\\''") + "'"
  return `SU() { printf '%s\\n' ${quoted} | sudo -S -p '' "$@"; }`
}

export function findSdk(root, depth = 5) {
  const exe = 'MediaSDKTest.exe'
  const walk = (dir, d) => {
    let list
    try {
      list = readdirSync(dir, { withFileTypes: true })
    } catch {
      return null
    }
    if (list.some((e) => e.isFile() && e.name === exe)) return dir
    if (d <= 0) return null
    for (const e of list
      .filter((x) => x.isDirectory())
      .sort((a, b) => b.name.localeCompare(a.name))) {
      const hit = walk(join(dir, e.name), d - 1)
      if (hit) return hit
    }
    return null
  }
  const base = join(toolsOf(root), 'Insta360_SDK')
  try {
    if (!statSync(base).isDirectory()) return null
  } catch {
    return null
  }
  return walk(base, depth)
}
