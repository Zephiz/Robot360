import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import {
  existsSync,
  realpathSync,
  statSync,
  readFileSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
export const HOME = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
export const DATA_CONF = join(HOME, 'workspace.json')
const useWorkspace =
  (process.argv[2] || 'serve') === 'serve' &&
  !process.argv.includes('--local') &&
  !process.env.R360_PROJECT
const config =
  useWorkspace && existsSync(DATA_CONF) ? JSON.parse(readFileSync(DATA_CONF, 'utf8')) : null
export const shared = !!(config?.root || process.env.R360_SHARED === '1')
export const selectedSite = config?.site
const machineFile = join(HOME, 'settings.json')
if (existsSync(machineFile) && !process.env.INSTA360_MEDIASDK) {
  const sdk = JSON.parse(readFileSync(machineFile, 'utf8')).sdk
  if (sdk) process.env.INSTA360_MEDIASDK = sdk
}
if (config?.root) {
  process.env.R360_PROJECT = config.root
  process.env.R360_SHARED = '1'
}
export const DATA_ROOT = resolve(
  process.env.R360_PROJECT ||
    join(process.env.R360_HOME || join(homedir(), '.robot360'), 'workshop'),
)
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
checkWorkspace(DATA_ROOT)
export const DATA_SOURCE = shared ? 'shared' : 'local'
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
  'edges-core.js',
  'edges.js',
  'feedback-store.mjs',
  'feedback.css',
  'feedback.js',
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
  'rooms.js',
  'preview.mjs',
  'serve.mjs',
  'tapecheck.js',
  'tools.css',
  'tools.js',
  'qr.js',
  'outside-ui.js',
  'sharing.js',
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
