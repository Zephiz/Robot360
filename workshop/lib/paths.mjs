import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import {
  existsSync,
  realpathSync,
  readdirSync,
  statSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
export const HOME = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
export const DATA_CONF = join(HOME, 'workspace.json')
// The original app (repo Veridian_Robotic) owns its data folder: Sync_Workspace\Legacy\Robot360_Data today, but it
// is a test bed whose folder may be renamed or moved. So this app refuses, whatever the exact path:
//   - anything inside a folder named Legacy, or a folder named Robot360_Data (the original app's folder name),
//   - a folder the original app marked as its own (LEGACY_MARK).
// Copying out of it by hand (connect, import) stays possible; it is never a workspace.
export const WORKSPACE_MARK = '.robot360-workspace.json'
export const LEGACY_MARK = '.robot360-legacy.json'
const reserved = /(?:^|[\\/])(?:legacy|robot360_data)(?:[\\/]|$)/i
export function checkWorkspace(root) {
  const refuse = () => {
    throw new Error(
      'This folder belongs to the original app. Choose the separate team workspace containing sessions.',
    )
  }
  for (const dir of [
    root,
    ...['sessions', 'sites', 'feedback', 'maps'].map((name) => join(root, name)),
  ]) {
    if (reserved.test(resolve(dir)) || (existsSync(dir) && reserved.test(realpathSync(dir)))) refuse()
  }
  if (existsSync(join(root, LEGACY_MARK))) refuse()
}
// Marks a shared workspace as this app's, so the original app refuses it even if its own folder goes missing.
export function markWorkspace(root) {
  const file = join(root, WORKSPACE_MARK)
  if (existsSync(file)) return false
  const tmp = file + '.' + process.pid
  writeFileSync(
    tmp,
    JSON.stringify(
      {
        app: 'robot360',
        repo: 'Zephiz/Robot360',
        note: 'This folder is the Robot360 app workspace. The original app (Veridian_Robotic) must not use it.',
        marked: new Date().toISOString(),
      },
      null,
      2,
    ),
  )
  renameSync(tmp, file)
  return true
}

const subdirsOf = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => join(dir, e.name))
  } catch {
    return []
  }
}
const isDir = (p) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
function isSharedWorkspace(dir) {
  if (!isDir(join(dir, 'sessions'))) return false
  try {
    checkWorkspace(dir)
  } catch {
    return false
  }
  const mark = join(dir, WORKSPACE_MARK)
  if (existsSync(mark)) {
    try {
      if (JSON.parse(readFileSync(mark, 'utf8'))?.app === 'robot360') return true
    } catch {
      return false
    }
  }
  return isDir(join(dir, 'sites')) && isDir(join(dir, 'feedback'))
}
const sessionSig = (dir) => {
  try {
    const names = readdirSync(join(dir, 'sessions'))
      .filter((x) => !x.startsWith('.') && x !== 'desktop.ini')
      .sort()
    return names.length ? names.join('|') : null
  } catch {
    return null
  }
}
export function defaultDriveBases() {
  const home = homedir()
  const bases = [join(home, 'My Drive'), join(home, 'Google Drive')]
  if (process.platform === 'win32') {
    for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${letter}:\\`
      if (!existsSync(root)) continue
      bases.push(
        join(root, 'My Drive'),
        ...subdirsOf(join(root, '.shortcut-targets-by-id')),
        ...subdirsOf(join(root, 'Shared drives')),
      )
    }
  }
  return bases.filter((b) => isDir(b))
}
// Locate Robot360 shared workspaces across Google Drive mounts (mirror, stream, shortcuts, Shared drives).
// Matches Sync_Workspace or any folder marked with .robot360-workspace.json (or sessions+sites+feedback),
// refuses Legacy/Robot360_Data, and deduplicates two Drive mounts showing the same sessions (keeping home My Drive first).
export function findWorkspaces(bases = defaultDriveBases()) {
  const raw = []
  for (const base of bases) {
    if (!isDir(base)) continue
    if (isSharedWorkspace(base)) raw.push(resolve(base))
    const named = join(base, 'Sync_Workspace')
    if (isSharedWorkspace(named)) raw.push(resolve(named))
    for (const child of subdirsOf(base)) {
      if (resolve(child) === resolve(named)) continue
      if (isSharedWorkspace(child)) raw.push(resolve(child))
    }
  }
  const seenPath = new Set()
  const seenSessions = new Set()
  const out = []
  for (const dir of raw) {
    let real = dir
    try {
      real = realpathSync(dir)
    } catch {
      real = dir
    }
    const key = process.platform === 'win32' ? real.toLowerCase() : real
    if (seenPath.has(key)) continue
    seenPath.add(key)
    const sig = sessionSig(dir)
    if (sig !== null) {
      if (seenSessions.has(sig)) continue
      seenSessions.add(sig)
    }
    out.push(dir)
  }
  return out
}

const useWorkspace =
  (process.argv[2] || 'serve') === 'serve' &&
  !process.argv.includes('--local') &&
  !process.env.R360_PROJECT
const config =
  useWorkspace && existsSync(DATA_CONF) ? JSON.parse(readFileSync(DATA_CONF, 'utf8')) : null
export const DATA_CANDIDATES =
  useWorkspace && !config && !process.env.R360_NO_DISCOVER && !process.env.R360_HOME
    ? findWorkspaces()
    : []
const discoveredRoot = !config && DATA_CANDIDATES.length === 1 ? DATA_CANDIDATES[0] : null
const resolvedWorkspaceRoot = config?.root || discoveredRoot || null
export const shared = !!(resolvedWorkspaceRoot || process.env.R360_SHARED === '1')
export const selectedSite = config?.site
const machineFile = join(HOME, 'settings.json')
if (existsSync(machineFile) && !process.env.INSTA360_MEDIASDK) {
  const sdk = JSON.parse(readFileSync(machineFile, 'utf8')).sdk
  if (sdk) process.env.INSTA360_MEDIASDK = sdk
}
if (resolvedWorkspaceRoot) {
  process.env.R360_PROJECT = resolvedWorkspaceRoot
  process.env.R360_SHARED = '1'
}
export const DATA_ROOT = resolve(
  process.env.R360_PROJECT ||
    join(process.env.R360_HOME || join(homedir(), '.robot360'), 'workshop'),
)
checkWorkspace(DATA_ROOT)
export const DATA_SOURCE = shared ? 'shared' : 'local'
// Where deleted sessions go from: only Google Drive has a trash that keeps them.
export const dataPlace = (root = DATA_ROOT, team = shared) =>
  /[\\/](My Drive|Google Drive|Shared drives|\.shortcut-targets-by-id)( \([^\\/]*\))?([\\/]|$)/i.test(root)
    ? 'Google Drive'
    : team
      ? 'Shared folder'
      : 'This PC'
export const SESSIONS = join(DATA_ROOT, 'sessions')
export function workspaceMissing() {
  if (!shared) return false
  try {
    return !statSync(SESSIONS).isDirectory()
  } catch {
    return true
  }
}
if ((process.argv[2] || 'serve') !== 'serve' && workspaceMissing())
  throw new Error('Shared folder unavailable. Check Drive sync.')
export const SITES = join(DATA_ROOT, 'sites')
export const TEMPLATE_SESSION = join(SESSIONS, '_template')
export const MAPS = join(DATA_ROOT, 'maps')
export const MOUNT_FILE = join(DATA_ROOT, 'camera_mount.json')
export const MOUNT_SEED = join(DATA_ROOT, 'mount-seed.json')
export const VIEWER_FILES = [
  'bim.css',
  'bim.js',
  'cloudview.js',
  'controls.js',
  'cloud-index.js',
  'edges-core.js',
  'edges.js',
  'feedback-store.mjs',
  'http.mjs',
  'feedback.css',
  'feedback.js',
  'floorplan.js',
  'index.html',
  'layout.css',
  'layout.js',
  'measure.css',
  'measure.js',
  'mobile.css',
  'mobile.js',
  'nav.css',
  'nav.js',
  'notes.css',
  'notes.js',
  'pano.js',
  'playback.js',
  'rooms.js',
  'scene.js',
  'preview.mjs',
  'serve.mjs',
  'tapecheck.js',
  'tools.css',
  'quality.js',
  'tools.js',
  'qr.js',
  'outside-ui.js',
  'sharing.js',
  'viewer-state.js',
  'Open 360 Viewer.cmd',
]
export function saveLocalSettings(patch) {
  const settings = join(HOME, 'settings.json')
  const tmp = settings + '.' + process.pid
  const before = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')) : {}
  mkdirSync(HOME, { recursive: true })
  writeFileSync(tmp, JSON.stringify({ ...before, ...patch }), { mode: 0o600 })
  renameSync(tmp, settings)
}
export const workDir = () => {
  const file = join(HOME, 'settings.json')
  const preferred = existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).workDir
  if (preferred && !process.env.R360_TEMP) return { dir: preferred, source: 'setting' }
  return process.env.R360_TEMP
    ? { dir: resolve(process.env.R360_TEMP), source: 'env' }
    : { dir: join(shared ? HOME : DATA_ROOT, 'tmp'), source: 'local' }
}
// r360_part, not robot360_part: the original app's Process uses robot360_part in the same temp folder.
export const partDir = () => join(workDir().dir, 'r360_part')
export const driveOf = (p) =>
  /^[a-z]:/i.test(p)
    ? p.slice(0, 2).toUpperCase()
    : p.startsWith('\\\\')
      ? p.split('\\').slice(0, 4).join('\\')
      : '/'
export const onDriveStream = (p, win = process.platform === 'win32') =>
  win && /^[a-z]:\\(My Drive|Shared drives|\.shortcut-targets-by-id)(\\|$)/i.test(p)
