// One saved record per run: the route as it was at the start, every point reached and the
// recordings of each part. A run that stops and continues stays one record with several parts.
import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { FieldError } from './storage.mjs'

// Closer than this, the robot goes straight to the next point.
export const REJOIN_DIRECT_M = 0.5
// Farther than this, the operator is warned before the robot drives back.
export const REJOIN_WARN_M = 1.5

export const UNFINISHED = ['stopped', 'failed', 'interrupted']
// In a manual run the operator drives with the controller and Field only records.
export const isManual = (run) => run?.kind === 'manual'
const valid = (id) =>
  typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)

export function writeAtomic(file, data) {
  const temp = file + '.' + randomUUID()
  try {
    writeFileSync(temp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(temp, file)
  } catch (e) {
    rmSync(temp, { force: true })
    throw e
  }
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

const lastActive = (run) => run.parts?.at(-1)?.startedAt || run.startedAt || 0

export function runStore(configDir) {
  const root = configDir ? join(configDir, 'runs') : null
  const memory = new Map()
  if (root) mkdirSync(root, { recursive: true, mode: 0o700 })
  function save(run) {
    if (root) writeAtomic(join(root, run.runId + '.json'), run)
    else memory.set(run.runId, structuredClone(run))
  }
  function read(id) {
    const run =
      valid(id) && (root ? readJson(join(root, id + '.json')) : structuredClone(memory.get(id)))
    if (!run || run.runId !== id) throw new FieldError('Run not found.')
    return run
  }
  function list() {
    const runs = root
      ? readdirSync(root)
          .filter((name) => name.endsWith('.json') && valid(name.slice(0, -5)))
          .map((name) => readJson(join(root, name)))
          .filter((run) => run?.runId)
      : [...memory.values()]
    return runs.sort((a, b) => lastActive(b) - lastActive(a))
  }
  // The robot's position during the run: part, time in seconds, x, y, heading, 1 when position was lost
  const tracks = new Map()
  function addPose(id, part, pose) {
    const row = [part, +pose.t.toFixed(2), +pose.x.toFixed(3), +pose.y.toFixed(3)]
    row.push(+pose.yaw.toFixed(3), pose.loc === 0 ? 0 : 1)
    if (root) appendFileSync(join(root, id + '.track'), JSON.stringify(row) + '\n', { mode: 0o600 })
    else tracks.set(id, [...(tracks.get(id) || []), row])
  }
  function track(id) {
    read(id)
    if (!root) return tracks.get(id) || []
    const file = join(root, id + '.track')
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((text) => {
        try {
          return [JSON.parse(text)]
        } catch {
          return [] // a line cut off by a crash
        }
      })
  }
  // Earlier versions kept only the latest run, without the route it used.
  function takeLegacy() {
    const file = configDir && join(configDir, 'route-run.json')
    if (!file || !existsSync(file)) return null
    const old = readJson(file)
    if (!old?.runId) {
      rmSync(file)
      return null
    }
    const run = {
      ...old,
      runId: valid(old.runId) ? old.runId : randomUUID(),
      startedAt: old.startedAt || Date.now(),
      done: old.status === 'completed' ? old.total : Math.max(0, old.currentIndex || 0),
      route: null,
      visits: [],
      parts: [],
      log: old.log || [],
    }
    save(run)
    rmSync(file)
    return run
  }
  return { save, read, list, takeLegacy, addPose, track }
}

export function summary(run) {
  const files = (run.parts || []).flatMap((p) => p.files || [])
  return {
    runId: run.runId,
    routeId: run.routeId,
    routeName: run.routeName,
    kind: run.kind || 'route',
    marks: run.marks?.length || 0,
    map: run.map,
    site: run.site || '',
    floor: run.floor || '',
    status: run.status,
    unconfirmed: run.unconfirmed || '',
    closed: !!run.closed,
    done: run.done,
    total: run.total,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    parts: run.parts?.length || 0,
    files: files.length,
    unsaved: files.filter((f) => !['saved', 'oncamera', 'oncard'].includes(f.state)).length,
  }
}

export function canContinue(run) {
  if (!UNFINISHED.includes(run?.status)) return false
  return isManual(run) ? !run.closed : !!run.route && run.done < run.total
}

export const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)

// How far the robot has to walk by itself before it is on the route
export function planStart(route, pose) {
  const away = distance(pose, route.points[0])
  return { away: +away.toFixed(2), offRoute: away > REJOIN_WARN_M }
}

// Where the robot returns to the route. Only the unfinished leg counts. The nearest point of the
// whole route could skip part of the inspection where the route passes close to itself.
export function planRejoin(run, pose) {
  const { points } = run.route
  const next = run.done
  const to = points[next]
  const from = next > 0 ? points[next - 1] : run.parts[0]?.pose
  let spot = to
  if (from) {
    const dx = to.x - from.x
    const dy = to.y - from.y
    const length = dx * dx + dy * dy
    const t = length
      ? Math.max(0, Math.min(1, ((pose.x - from.x) * dx + (pose.y - from.y) * dy) / length))
      : 1
    const mix = (a, b) => +(a + (b - a) * t).toFixed(3)
    spot = {
      x: mix(from.x, to.x),
      y: mix(from.y, to.y),
      z: mix(from.z || 0, to.z || 0),
      yaw: +Math.atan2(dy, dx).toFixed(4),
    }
  }
  const away = distance(pose, spot)
  return {
    next,
    away: +away.toFixed(2),
    offRoute: away > REJOIN_WARN_M,
    via: away > REJOIN_DIRECT_M && distance(spot, to) > REJOIN_DIRECT_M ? spot : null,
  }
}
