import { constants } from 'node:fs'
import { lstat, open, realpath, readdir, statfs } from 'node:fs/promises'
import { join, basename, dirname, resolve } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  MAPS,
  MAP_FILES,
  REVIEW_CLOUD,
  REVIEW_MARKER,
  REVIEW_MESSAGE,
} from '../workshop/capture/mapping.mjs'

export const media = '/var/opt/robot/data/robot360-field'
export const roots = {
  maps: MAPS,
  tracks: media + '/tracks',
  cameras: media + '/cameras',
  bags: '/home/user/robot360_bags',
  clips: '/home/user/robot360_cams',
  record: '/var/opt/robot/record',
  localization: '/var/opt/robot/data/localization_data',
}
const run = promisify(execFile)
const safe = (name) => /^([a-zA-Z0-9_-][a-zA-Z0-9_. -]{0,199}|\.sessions|\.nav_maps)$/.test(name)
const video = /\.(mkv|mp4|avi|mov|h26[45])$/i
function kind(name) {
  if (video.test(name)) return 'video'
  if (/\.pgm$/i.test(name)) return 'grid'
  if (/\.db3$/i.test(name) || name === 'poses.txt' || /^pose_log.*\.jsonl$/.test(name))
    return 'path'
  if (/\.(pcd|yaml|yml|txt|csv|json|jsonl|bag|mcap|jpg|jpeg|png)$/i.test(name)) return 'file'
  return undefined
}
export class FieldError extends Error {}
export async function location(id, dirs = roots) {
  if (typeof id !== 'string' || id.length > 800) throw new FieldError('Invalid item.')
  const [group, ...parts] = id.split('/')
  if (!Object.hasOwn(dirs, group) || parts.length > 8 || !parts.every(safe))
    throw new FieldError('Unknown folder.')
  const trash =
    parts[0] === 'Trash' && ['maps', 'bags', 'clips', 'tracks', 'cameras'].includes(group)
  const root = trash
    ? ['bags', 'clips'].includes(group)
      ? join(dirs[group], '.field-trash')
      : join(dirname(dirs.maps), 'robot360-field', 'trash', group)
    : resolve(dirs[group])
  if (trash) parts.shift()
  const path = join(root, ...parts)
  const s = await lstat(path)
  if (
    (await realpath(path)) !== path ||
    (!s.isDirectory() && (!s.isFile() || !kind(basename(path)) || s.nlink !== 1))
  )
    throw new FieldError('Unavailable item.')
  return { path, group, parts, s, trash }
}
export async function openRegular(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const s = await file.stat()
  if (!s.isFile() || s.nlink !== 1) {
    await file.close()
    throw new FieldError('Unavailable file.')
  }
  return file
}
export async function excerpt(path, max = 8192) {
  const file = await openRegular(path)
  try {
    const buf = Buffer.alloc(max)
    const { bytesRead } = await file.read(buf, 0, max, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } finally {
    await file.close()
  }
}
export async function activeMap(dirs = roots) {
  const path = await realpath(join(dirs.maps, 'active')).catch(() => null)
  return path && dirname(path) === dirs.maps ? basename(path) : null
}
// The usage marker can be after a long list of transforms, beyond the text preview.
async function reviewOnly(path) {
  const file = await openRegular(path)
  try {
    let tail = ''
    for await (const chunk of file.createReadStream({ encoding: 'utf8', autoClose: false })) {
      const text = tail + chunk
      if (text.includes(REVIEW_MARKER)) return true
      tail = text.slice(1 - REVIEW_MARKER.length)
    }
    return false
  } finally {
    await file.close()
  }
}

async function mapRestriction(path) {
  const names = await readdir(path).catch(() => null)
  if (!names) return 'Cannot verify the map files. Refresh the list and try again.'
  if (names.includes(REVIEW_CLOUD)) return REVIEW_MESSAGE
  if (names.includes('alignment.json')) {
    const alignment = await reviewOnly(join(path, 'alignment.json')).catch(() => null)
    if (alignment === null) return 'Cannot verify the map files. Refresh the list and try again.'
    if (alignment) return REVIEW_MESSAGE
  }
  const files = await Promise.all(
    MAP_FILES.map((name) => lstat(join(path, name)).catch(() => null)),
  )
  const missing = MAP_FILES.find((_, i) => !files[i]?.isFile() || !files[i].size)
  if (missing) return 'Cannot load this map. ' + missing + ' is missing, empty or unavailable.'
  return ''
}
export async function catalog(id, dirs = roots) {
  const { path, group, parts, s, trash } = await location(id, dirs)
  if (!s.isDirectory()) throw new FieldError('Select a folder.')
  const current = await activeMap(dirs)
  const files = []
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const name = entry.name
    if (name === 'lost+found' || !safe(name) || name === 'active' || entry.isSymbolicLink())
      continue
    const type = entry.isDirectory() ? 'folder' : entry.isFile() && kind(name)
    if (!type) continue
    const item = join(path, name)
    const info = await lstat(item).catch(() => null)
    if (!info || info.isSymbolicLink() || (!info.isDirectory() && info.nlink !== 1)) continue
    const top = parts.length === 0
    const active = !trash && group === 'maps' && name === current && top
    const map = !trash && group === 'maps' && top && type === 'folder'
    const restriction = map ? await mapRestriction(item) : ''
    const mutable =
      top &&
      !trash &&
      !active &&
      name !== 'discarded' &&
      ((map && !!current && !restriction) ||
        (['bags', 'tracks'].includes(group) && type === 'folder') ||
        (['cameras', 'clips'].includes(group) && type === 'video'))
    files.push({
      restore: trash && top,
      id: id + '/' + name,
      name,
      type,
      active,
      map,
      ...(restriction && { restriction }),
      mutable,
      bytes: type === 'folder' ? null : info.size,
      stamp: Math.floor(info.mtimeMs),
      key: String(info.ino),
    })
  }
  files.sort((a, b) => b.stamp - a.stamp || a.name.localeCompare(b.name))
  const space = await statfs(path)
  return { files, free: space.bavail * space.bsize, current }
}

function compact(points) {
  const step = Math.max(1, Math.ceil(points.length / 3000))
  return points.filter((_, i) => i % step === 0 || i === points.length - 1)
}
export async function trace(id, dirs = roots) {
  const { path, s, group, parts } = await location(id, dirs)
  if (kind(basename(path)) !== 'path' || s.size > 256 * 1024 * 1024)
    throw new FieldError('Open a completed pose log or bag up to 256 MiB.')
  let points, source
  if (path.endsWith('.db3')) {
    // Read the Wizard's ROS format outside the HTTP process. Bound time and memory.
    const { stdout } = await run(
      process.execPath,
      ['--max-old-space-size=192', fileURLToPath(new URL('track.mjs', import.meta.url)), path],
      { timeout: 20000, maxBuffer: 1024 * 1024 },
    )
    return JSON.parse(stdout)
  }
  if (s.size > 16 * 1024 * 1024)
    throw new FieldError('This log is too large. Download the original.')
  const data = await excerpt(path, s.size)
  points = []
  source = path.endsWith('.txt') ? 'Mapping keyframes' : 'Pose log'
  for (const line of data.split('\n')) {
    if (!line.trim()) continue
    if (path.endsWith('.txt')) {
      const [t, x, y] = line.trim().split(/\s+/).map(Number)
      if ([t, x, y].every(Number.isFinite)) points.push([x, y])
    } else {
      try {
        const row = JSON.parse(line)
        if (!row.type && [row.t, row.x, row.y].every(Number.isFinite)) points.push([row.x, row.y])
      } catch {
        /* incomplete line */
      }
    }
  }
  let distance = 0,
    jump = 0
  for (let i = 1; i < points.length; i++) {
    const step = Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1])
    distance += step
    jump = Math.max(jump, step)
  }
  return {
    distance,
    jump,
    points: compact(points),
    count: points.length,
    source,
    map: group === 'maps' ? parts[0] : null,
  }
}

export async function mapTrace(id, dirs = roots) {
  const { group, parts } = await location(id, dirs)
  if (group !== 'maps' || parts.length !== 1) throw new FieldError('Select a map.')
  const yaml = await excerpt((await location(id + '/occ_grid.yaml', dirs)).path)
  const resolution = Number(/resolution:\s*([\d.eE+-]+)/.exec(yaml)?.[1])
  const origin = /origin:\s*\[([^\]]+)\]/.exec(yaml)?.[1].split(',').map(Number)
  if (!(resolution > 0) || !origin || origin.length < 2 || !origin.every(Number.isFinite))
    throw new FieldError('Missing map coordinates.')
  const paths = []
  const sessions = await catalog(id + '/.sessions', dirs).catch(() => null)
  for (const child of sessions?.files.slice(0, 16) || []) {
    const row = await trace(child.id + '/poses.txt', dirs).catch(() => null)
    if (row?.points.length) paths.push(row)
  }
  const jump = Math.max(0, ...paths.map((p) => p.jump))
  const warning =
    jump > 5
      ? 'Tracking jump of ' +
        jump.toFixed(1) +
        ' m between saved poses. Do not use this map for navigation until checked.'
      : ''
  return { paths, resolution, origin, warning }
}
