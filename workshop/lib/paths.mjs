import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
export const DATA_ROOT = resolve(
  process.env.R360_PROJECT ||
    join(process.env.R360_HOME || join(homedir(), '.robot360'), 'workshop'),
)
export const DATA_SOURCE = 'local'
export const SESSIONS = join(DATA_ROOT, 'sessions')
export const SITES = join(DATA_ROOT, 'sites')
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
  'serve.mjs',
  'tapecheck.js',
  'tools.css',
  'tools.js',
  'Open 360 Viewer.cmd',
]
export const workDir = () =>
  process.env.R360_TEMP
    ? { dir: resolve(process.env.R360_TEMP), source: 'env' }
    : { dir: join(DATA_ROOT, 'tmp'), source: 'local' }
export const partDir = () => join(workDir().dir, 'robot360_part')
export const driveOf = (p) =>
  /^[a-z]:/i.test(p)
    ? p.slice(0, 2).toUpperCase()
    : p.startsWith('\\\\')
      ? p.split('\\').slice(0, 4).join('\\')
      : '/'
export const onDriveStream = (p, win = process.platform === 'win32') =>
  win && /^[a-z]:\\(My Drive|Shared drives|\.shortcut-targets-by-id)(\\|$)/i.test(p)
