// Where this app finds what it needs and may not keep in Git (Hafiz, 13 Dec: the files the app needs live in the repo
// or in the team workspace on Drive; a PC keeps only caches, temp files and installed tools). Both are read straight
// from <workspace>/Tools, so a new PC needs only the repo, Drive sync and the workspace choice:
//   - the device kit (robot and X5 connection code, private): <workspace>/Tools/Robot360_DeviceKit/index.mjs, with
//     x5.local.json (the X5 Wi-Fi name and password) beside it. R360_DEVICE_KIT names another folder.
//   - the Insta360 MediaSDK (licensed): the newest folder holding MediaSDKTest.exe in <workspace>/Tools/Insta360_SDK,
//     when INSTA360_MEDIASDK and the saved setting are both empty.
// cloudflared is an installed tool: downloaded on first use into the app's local folder (viewer-template/outside.mjs).
// Nothing here reads the original app's checkout or its Legacy data.
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const KIT_DIR = 'Robot360_DeviceKit'
export const toolsOf = (root) => process.env.R360_TOOLS || join(root, 'Tools')
export const kitDir = (root) => process.env.R360_DEVICE_KIT || join(toolsOf(root), KIT_DIR)
export const kitFile = (root) => join(kitDir(root), 'index.mjs')
export const hasKit = (root) => existsSync(kitFile(root))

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
