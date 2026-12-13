// Where this app finds what it needs and may not keep in Git (Hafiz, 13 Dec: the files the app needs live in the repo
// or in the team workspace on Drive; a PC keeps only caches, temp files and installed tools). Both are read straight
// from <workspace>/Tools, so a new PC needs only the repo, Drive sync and the workspace choice:
//   - x5.local.json (the X5 Wi-Fi name and password; the repo is public): <workspace>/Tools/Robot360/x5.local.json.
//     The robot and X5 code itself is in the repo (capture/devices.mjs, lib/x5*.mjs, lib/frontcam.mjs), as in the
//     original app. R360_X5_CONF names another file.
//   - the Insta360 MediaSDK (licensed): the newest folder holding MediaSDKTest.exe in <workspace>/Tools/Insta360_SDK,
//     when INSTA360_MEDIASDK and the saved setting are both empty.
// cloudflared is an installed tool: downloaded on first use into the app's local folder (viewer-template/outside.mjs).
// Nothing here reads the original app's checkout or its Legacy data.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const toolsOf = (root) => process.env.R360_TOOLS || join(root, 'Tools')
export const x5Conf = (root) => process.env.R360_X5_CONF || join(toolsOf(root), 'Robot360', 'x5.local.json')
// The robot's SSH password (vendor default, user-approved) is not in Git either: <workspace>/Tools/Robot360/
// robot.local.json = {"password": "..."}. askpass() is the SSH_ASKPASS script that types it (Windows .cmd).
export const robotConf = (root) =>
  process.env.R360_ROBOT_CONF || join(toolsOf(root), 'Robot360', 'robot.local.json')
export function askpass(root) {
  let password = null
  try {
    password = JSON.parse(readFileSync(robotConf(root), 'utf8')).password
  } catch {
    password = null
  }
  if (typeof password !== 'string' || !password)
    throw new Error(
      `No robot password: put robot.local.json ({"password": "..."}) in ${join(toolsOf(root), 'Robot360')}, let Drive sync, then try again.`,
    )
  return '@echo ' + password.replace(/[&|<>^%()]/g, (c) => '^' + c) + '\r\n'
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
