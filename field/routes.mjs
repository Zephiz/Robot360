// Persistent route definitions and onboard autonomous route runner for Robot360 Field.
// Once started, the runner drives waypoint-by-waypoint on the robot host independent of browser connections.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { activeMap, catalog, FieldError, mapTrace, roots, trace } from './storage.mjs'
import { GAIT, NAV_MODE, POINT_KIND, SPEED } from './nav.mjs'
import { MOVING, PAUSED, RESTING, STOPPED_BY, underWay } from './robot-watch.mjs'
import { noAi, slowLimitMs } from './ai.mjs'
import { captureChoice, records } from './capture.mjs'
import { poseAt } from './run-time.js'
import { inSeveralFiles } from './x5.mjs'
import {
  canContinue,
  distance,
  isManual,
  planRejoin,
  planStart,
  readJson,
  REJOIN_WARN_M,
  runStore,
  summary,
  writeAtomic,
} from './runs.mjs'

const STILL_WALKING =
  'The robot did not confirm the stop. It may still be walking to its point. Stop it with the controller or the physical E-stop.'
const CONFIRMED = 'The robot confirmed the stop.'
const KEEPS_ROUTE =
  'The robot took the Soft E-stop but did not confirm that it dropped the route. It may walk on when it stands up.'
const NO_SOFT_STOP =
  'The robot did not confirm the Soft E-stop. Use the controller or the physical E-stop. It may still lie down when it answers again.'
// The robot can take a Soft E-stop out of its queue long after the tap
const MAY_LIE_DOWN =
  STILL_WALKING + ' It may also lie down when it answers again, because of the Soft E-stop.'
const LIES_DOWN =
  'The robot did not answer the Soft E-stop, so check whether it lies down. Stand it up with the controller.'
const KEEPS_POINT =
  'The robot has not confirmed that it dropped its point, so it may go there later. Field goes on cancelling it.'
// What the robot shows before a start, and why that start is refused
const REFUSED = {
  lying: 'The robot lies down or sits. Stand it up with the controller first.',
  estop:
    'The emergency stop button on the robot is pressed in. Releasing it doesn’t start the robot. Release it, stand the robot up, then tap Start.',
}
// A stop that was tapped this long before the present part began was meant for something else
const LATE_STOP_MS = 10000
// Stops that Field goes on asking for
const OPEN_STOPS = [STILL_WALKING, KEEPS_ROUTE, MAY_LIE_DOWN, KEEPS_POINT]

export const PRACTICE_MAP = 'example-practice'
export const PRACTICE_META = {
  resolution: 0.05,
  origin: [-4.2, -3.0, 0],
  warning: '',
}

const MAX_POINTS = 64
const MAX_ROUTES = 100
const MAX_MARKS = 500
const RECORDER = { path: 'Path', front: 'Front camera', rear: 'Rear camera', x5: 'X5' }
// A start is good for this long after the screen asked for its pass.
const PASS_MS = 5000
// A robot that moves less than this in the time below stands still. Its position wavers a little at rest.
const REST_M = 0.1
const REST_RAD = 0.15
// A mark keeps the position only while it is this fresh.
const POSE_FRESH_S = 2
// A mark that arrives within this time counts as tapped just now
const MARK_NOW_MS = 50
// A mark can wait on a phone without a connection for this long
const MARK_WAITS_MS = 7 * 24 * 3600000

function slug(name) {
  const clean = String(name || '').trim()
  if (!clean || clean.length > 48 || !/^[a-zA-Z0-9][a-zA-Z0-9 _.-]{0,47}$/.test(clean)) {
    throw new FieldError(
      'Route name must start with a letter or digit (up to 48 letters, digits, spaces, hyphens or dots).',
    )
  }
  const id = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48)
  if (!id) throw new FieldError('Enter a valid route name.')
  return { id, name: clean }
}

// Ramer-Douglas-Peucker polyline simplification to turn a recorded walk into clean straight-line waypoints.
function rdp(pts, eps) {
  if (pts.length <= 2) return pts
  const [x1, y1] = pts[0]
  const [x2, y2] = pts[pts.length - 1]
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  let maxD = -1
  let idx = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i]
    const d =
      len > 1e-6
        ? Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / len
        : Math.hypot(px - x1, py - y1)
    if (d > maxD) {
      maxD = d
      idx = i
    }
  }
  if (maxD > eps) {
    const left = rdp(pts.slice(0, idx + 1), eps)
    const right = rdp(pts.slice(idx), eps)
    return [...left.slice(0, -1), ...right]
  }
  return [pts[0], pts[pts.length - 1]]
}

export function simplifyPath(
  rawPoints,
  { toleranceM = 0.35, minStepM = 0.75, maxPoints = 28 } = {},
) {
  const valid = (rawPoints || []).filter(
    (p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]),
  )
  if (!valid.length) return []
  let eps = toleranceM
  let simplified = rdp(valid, eps)
  while (simplified.length > maxPoints && eps < 4) {
    eps *= 1.35
    simplified = rdp(valid, eps)
  }
  // Drop points closer than minStepM to the previous kept point (except the final endpoint)
  const kept = [simplified[0]]
  for (let i = 1; i < simplified.length; i++) {
    const prev = kept[kept.length - 1]
    const cur = simplified[i]
    const dist = Math.hypot(cur[0] - prev[0], cur[1] - prev[1])
    if (dist >= minStepM || i === simplified.length - 1) kept.push(cur)
  }
  if (kept.length > maxPoints) kept.length = maxPoints
  return kept.map((pt, i) => {
    const next = kept[i + 1]
    const prev = kept[i - 1]
    const yaw = next
      ? Math.atan2(next[1] - pt[1], next[0] - pt[0])
      : prev
        ? Math.atan2(pt[1] - prev[1], pt[0] - prev[0])
        : 0
    return {
      x: +pt[0].toFixed(3),
      y: +pt[1].toFixed(3),
      z: 0,
      yaw: +yaw.toFixed(4),
      kind: i === kept.length - 1 ? POINT_KIND.TASK : POINT_KIND.TRANSITION,
      dwellSec: 0,
      label: '',
    }
  })
}

export function validateRoute(input) {
  if (!input || typeof input !== 'object') throw new FieldError('Invalid route.')
  const { id: autoId, name } = slug(input.name)
  const id =
    typeof input.id === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(input.id) ? input.id : autoId
  const map = typeof input.map === 'string' ? input.map.trim() : ''
  if (!map || !/^[a-zA-Z0-9_-][a-zA-Z0-9_. -]{0,199}$/.test(map)) {
    throw new FieldError('Select a valid map for this route.')
  }
  if (!Array.isArray(input.points) || input.points.length < 1 || input.points.length > MAX_POINTS) {
    throw new FieldError(`A route must have between 1 and ${MAX_POINTS} waypoints.`)
  }
  const defs = input.defaults || {}
  const defaults = {
    speed: [SPEED.NORMAL, SPEED.LOW, SPEED.HIGH].includes(Number(defs.speed))
      ? Number(defs.speed)
      : SPEED.NORMAL,
    gait: Number(defs.gait) === GAIT.STAIR ? GAIT.STAIR : GAIT.FLAT,
    navMode: Number(defs.navMode) === NAV_MODE.AUTO ? NAV_MODE.AUTO : NAV_MODE.STRAIGHT,
    obsMode: Number(defs.obsMode) === 1 ? 1 : 0,
    dwellSec: Math.max(0, Math.min(300, Math.round(Number(defs.dwellSec) || 0))),
  }
  const points = input.points.map((p, idx) => {
    const x = Number(p?.x)
    const y = Number(p?.y)
    const z = Number(p?.z || 0)
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      throw new FieldError(`Waypoint #${idx + 1} has invalid coordinates.`)
    }
    if (Math.abs(x) > 5000 || Math.abs(y) > 5000 || Math.abs(z) > 500) {
      throw new FieldError(`Waypoint #${idx + 1} coordinates are out of bounds.`)
    }
    const kind = [POINT_KIND.TRANSITION, POINT_KIND.TASK, POINT_KIND.CHARGE].includes(
      Number(p?.kind),
    )
      ? Number(p.kind)
      : POINT_KIND.TRANSITION
    const dwellSec = Math.max(0, Math.min(300, Math.round(Number(p?.dwellSec) || 0)))
    const label = typeof p?.label === 'string' ? p.label.trim().slice(0, 32) : ''
    return {
      x: +x.toFixed(3),
      y: +y.toFixed(3),
      z: +z.toFixed(3),
      yaw: Number.isFinite(Number(p?.yaw)) ? +Number(p.yaw).toFixed(4) : null,
      kind,
      dwellSec,
      label,
    }
  })
  // Fill missing yaws automatically along segment directions
  for (let i = 0; i < points.length; i++) {
    if (points[i].yaw !== null) continue
    const next = points[i + 1]
    const prev = points[i - 1]
    const yaw = next
      ? Math.atan2(next.y - points[i].y, next.x - points[i].x)
      : prev
        ? Math.atan2(points[i].y - prev.y, points[i].x - prev.x)
        : 0
    points[i].yaw = +yaw.toFixed(4)
  }
  return { id, name, map, updated: Date.now(), defaults, points }
}

export function createRouteRunner({
  configDir = null,
  dirs = roots,
  nav,
  field,
  capture = null,
  sessions = null,
  // Asks the AI before a point, see ai.mjs. Without it nothing is ever asked.
  ai = null,
  // Reads the robot's reports, see robot-watch.mjs. Without it, a stop at the robot shows only as the end of a point.
  watch = null,
  practice = false,
  pollMs = 500,
  watchMs = 2000,
  stopAgainMs = 2000,
  keepAskingMs = 180000,
  passMs = PASS_MS,
  lateStopMs = LATE_STOP_MS,
  restMs = practice ? 200 : 2000,
  modeMs = 5000,
} = {}) {
  const routesDir = configDir ? join(configDir, 'routes') : null
  if (routesDir) mkdirSync(routesDir, { mode: 0o700, recursive: true })
  const store = runStore(configDir)

  // In-memory store fallback for --practice mode without disk writes
  const memRoutes = new Map()
  if (practice) {
    const sample = validateRoute({
      id: 'practice-loop',
      name: 'Example Patrol Loop',
      map: PRACTICE_MAP,
      defaults: {
        speed: SPEED.NORMAL,
        gait: GAIT.FLAT,
        navMode: NAV_MODE.STRAIGHT,
        obsMode: 0,
        dwellSec: 0,
      },
      points: [
        { x: -1.8, y: -1.2, kind: POINT_KIND.TRANSITION, label: 'Start corner' },
        { x: 1.8, y: -1.2, kind: POINT_KIND.TASK, dwellSec: 2, label: 'Check point A' },
        { x: 1.8, y: 1.2, kind: POINT_KIND.TRANSITION, label: 'Far corner' },
        { x: -1.8, y: 1.2, kind: POINT_KIND.TASK, dwellSec: 1, label: 'Finish' },
      ],
    })
    memRoutes.set(sample.id, sample)
  }

  const blank = () => ({
    runId: null,
    routeId: null,
    routeName: '',
    map: '',
    status: 'idle', // idle | starting | running | stopping | completed | stopped | failed | interrupted
    currentIndex: -1,
    total: 0,
    done: 0,
    pointStatus: '',
    startedAt: 0,
    endedAt: 0,
    lastError: '',
    unconfirmed: '',
    visits: [],
    marks: [],
    parts: [],
    log: [],
  })
  let lastPose = null
  let activeAbort = null
  // What is being prepared, 'route' or 'manual', until its part begins
  let launching = ''
  // When the present part began, on a clock that never jumps
  let begunAt = 0
  let stopRequested = false
  // Ends the question to the AI that is open, if there is one
  let question = null
  // Settles to true once the robot is known to stand still after Stop
  let stopped = null
  let halting = null
  // Watches the robot from the tap on Start to the end of the route
  let guard = null
  // The connection over which Field last looked at the robot before a point
  let lookedOver
  // The number of a point is never used twice, so a late answer about an earlier one cannot end this one
  let leg = 0
  let motion = null
  // The robot has a point from Field and has not said that it is done with it
  let walking = false
  // Set while Field keeps asking for a stop that the robot has not confirmed
  let asking = null
  // The robot walks to a point although no run of Field is going on
  let stray = false
  let looking = false
  let lookUntil = 0
  // A point that got no answer before its connection was given up. The robot can still take it later.
  let late = null
  // The screen's permission to start one route, see ready()
  let pass = null
  let closing = false
  let saving = null
  let x5Rate = { at: 0, value: 0 }
  let unsaved = false
  let live = []
  let rates = recordingRates()

  // The latest run stays on screen until the operator clears or ends it. One that was still going on comes first. It is
  // not always the latest, because the robot's clock can be corrected.
  const legacy = store.takeLegacy()
  const earlier = store.list()
  const cut = earlier.filter((r) => ['starting', 'running', 'stopping'].includes(r.status))
  let run = cut.find((r) => !isManual(r)) || cut[0] || legacy || earlier[0]
  if (!run || run.closed) run = blank()
  // Recover safely on boot: NEVER auto-resume robot motion after a host restart!
  for (const record of cut) interrupt(record)
  // The robot goes on to its point without Field, so the first thing to do is to stop it
  if (cut.some((r) => !isManual(r)) && nav) warn(STILL_WALKING, 0)
  else if (OPEN_STOPS.includes(run.unconfirmed) && Date.now() - run.endedAt < keepAskingMs && nav)
    void keepAsking(0)
  // How the latest route ended, as long as the next start has to say so. Survives End run, a restart and other runs.
  let endedBy = howItEnded(earlier)
  // A run that could not be saved left no trace here, so the robot is asked too
  if (!practice) void lookOut()

  function howItEnded(records) {
    const part = records
      .filter((record) => !isManual(record) && record.parts?.length)
      .map((record) => record.parts.at(-1))
      .reduce((a, b) => (a && a.startedAt >= b.startedAt ? a : b), null)
    if (part?.status === 'interrupted') return { at: part.endedAt, how: 'unwatched' }
    return part?.robotStop || null
  }

  function interrupt(record) {
    record.status = 'interrupted'
    record.endedAt = Date.now()
    record.lastError = isManual(record)
      ? 'Field restarted during this recording. Check the recordings, then continue or finish.'
      : 'Field restarted during this route.'
    const part = record.parts.at(-1)
    if (part) Object.assign(part, { status: 'interrupted', endedAt: record.endedAt })
    persistRun(record)
    if (!part || !capture) return
    const looked = Promise.all([saving, capture.inspect(part.capture)])
      .then(([, files]) => {
        part.files = files
        persistRun(record)
      })
      .catch(() => {})
      .finally(() => {
        if (saving === looked) saving = null
      })
    saving = looked
  }

  function persistRun(record = run) {
    if (!record.runId) return
    try {
      store.save(record)
      unsaved = false
    } catch {
      // The robot may already be moving. Tell the operator instead of stopping it.
      unsaved = true
    }
  }

  // For something that happened around the run, such as another device taking control
  function note(text) {
    if (!active() || launching) return
    pushLog(text)
    persistRun()
  }

  function pushLog(text) {
    run.log = [...run.log.slice(-199), { t: Date.now(), text }]
  }

  function routePath(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw new FieldError('Invalid route ID.')
    return join(routesDir, id + '.json')
  }

  function listRoutes() {
    if (!routesDir) return [...memRoutes.values()].sort((a, b) => b.updated - a.updated)
    const out = []
    for (const file of readdirSync(routesDir)) {
      if (!file.endsWith('.json')) continue
      const r = readJson(join(routesDir, file))
      if (r?.id && Array.isArray(r.points)) out.push(r)
    }
    return out.sort((a, b) => (b.updated || 0) - (a.updated || 0))
  }

  function getRoute(id) {
    if (!routesDir) return memRoutes.get(id) || null
    const p = routePath(id)
    return existsSync(p) ? readJson(p) : null
  }

  function saveRoute(input) {
    const route = validateRoute(input)
    if (active() && run.routeId === route.id) {
      throw new FieldError('Stop the active route before editing it.')
    }
    const existing = listRoutes()
    if (!existing.some((r) => r.id === route.id) && existing.length >= MAX_ROUTES) {
      throw new FieldError('Route limit reached. Delete an unused route first.')
    }
    if (!routesDir) {
      memRoutes.set(route.id, route)
    } else {
      writeAtomic(routePath(route.id), route)
    }
    return route
  }

  function deleteRoute(id) {
    if (active() && run.routeId === id) {
      throw new FieldError('Stop the active route before deleting it.')
    }
    if (!routesDir) {
      if (!memRoutes.delete(id)) throw new FieldError('Route not found.')
      return { ok: true }
    }
    const p = routePath(id)
    if (!existsSync(p)) throw new FieldError('Route not found.')
    unlinkSync(p)
    return { ok: true }
  }

  async function currentMapInfo() {
    if (practice) {
      return {
        active: PRACTICE_MAP,
        warning: '',
        resolution: PRACTICE_META.resolution,
        origin: PRACTICE_META.origin,
      }
    }
    const active = await activeMap(dirs)
    if (!active) return { active: null, warning: '', resolution: null, origin: null }
    const meta = await mapTrace('maps/' + active, dirs).catch(() => null)
    return {
      active,
      warning: meta?.warning || '',
      resolution: meta?.resolution || null,
      origin: meta?.origin || null,
    }
  }

  async function importSources(mapName) {
    if (practice) {
      return [
        {
          id: 'practice/sample',
          label: 'Example walk path',
          source: 'Simulation',
          points: simplifyPath([
            [-2.2, -1.6],
            [0.0, -1.5],
            [2.2, -1.5],
            [2.2, 1.4],
            [-2.0, 1.4],
          ]),
        },
      ]
    }
    const sources = []
    if (mapName) {
      const meta = await mapTrace('maps/' + mapName, dirs).catch(() => null)
      if (meta?.paths?.length) {
        meta.paths.forEach((p, idx) => {
          const pts = simplifyPath(p.points)
          if (pts.length) {
            sources.push({
              id: `map/${mapName}/${idx}`,
              label: `Map walk #${idx + 1} (${pts.length} pts · ${Math.round(p.distance)} m)`,
              source: p.source,
              points: pts,
            })
          }
        })
      }
    }
    const tracks = await catalog('tracks', dirs).catch(() => ({ files: [] }))
    for (const folder of (tracks.files || []).slice(0, 12)) {
      if (folder.type !== 'folder') continue
      const inner = await catalog(folder.id, dirs).catch(() => ({ files: [] }))
      const db = (inner.files || []).find((f) => f.type === 'path')
      if (!db) continue
      const tr = await trace(db.id, dirs).catch(() => null)
      if (!tr?.points?.length) continue
      if (mapName && tr.map && tr.map !== mapName) continue
      const pts = simplifyPath(tr.points)
      if (pts.length) {
        sources.push({
          id: db.id,
          label: `${folder.name} (${pts.length} pts · ${Math.round(tr.distance || 0)} m)`,
          source: tr.source,
          points: pts,
        })
      }
    }
    return sources
  }

  function active() {
    return !!launching || ['starting', 'running', 'stopping'].includes(run.status)
  }

  // True while the robot may be walking for a route of Field. During a recording without a route, Field moves nothing,
  // so a robot that walks then does so on its own.
  function onRoute() {
    return launching ? launching === 'route' : active() && !isManual(run)
  }

  // Changes when a run starts, continues, stops or closes. A screen sends it back, so an old screen or a late
  // request cannot start a second run.
  const revision = () => [run.runId, run.parts.length, active()].join('/')

  async function pollPoseSafe() {
    if (!nav) return lastPose
    try {
      lastPose = await nav.queryPose(1000)
    } catch {
      /* keep lastPose if robot did not answer this tick */
    }
    return lastPose
  }

  // The last known position, with its age in seconds. The clock of a phone can be wrong, so the robot counts.
  const shownPose = () =>
    lastPose && { ...lastPose, age: Math.max(0, Math.round(Date.now() / 1000 - lastPose.t)) }

  // Looks again right before a point goes out: recorders can take half a minute to start, and much can happen during a
  // route. Returns why the robot should not get the point. `from` is where it stood when the operator started.
  async function whyNot(from) {
    const map = await currentMapInfo().catch(() => null)
    if (map && map.active !== run.map)
      return `The active map is now ${map.active ? `“${map.active}”` : 'missing'}`
    let pose = null
    for (let i = 0; i < 4 && !(pose?.loc === 0) && !stopRequested; i++) {
      if (i) await delay(restMs / 4)
      pose = await nav.queryPose(1500).catch(() => null)
    }
    if (!pose) return 'The robot does not say where it is'
    lastPose = pose
    if (pose.loc !== 0) return 'The robot lost its position on the map'
    guard?.see(pose)
    if (!from || stoppedThere()) return ''
    const moved = distance(from, pose)
    if (moved > REJOIN_WARN_M)
      return `The robot moved ${moved.toFixed(1)} m while the recordings started`
    return (await robotTask()) === 'moving' ? 'The robot is moving to another point' : ''
  }

  // True when the robot may get its next point. Otherwise the run ends here, and Continue can pick it up.
  async function clearToGo(name, from) {
    lookedOver = nav.connections
    const why = await whyNot(from)
    if (stopRequested || stoppedThere() || !why) return true
    const text = `${why}, so Field did not send it to ${name}.`
    finish('failed', 'not sent', text, text)
    return false
  }

  async function waitDwell(seconds, signal) {
    if (!(seconds > 0)) return
    const until = performance.now() + seconds * 1000
    while (performance.now() < until) {
      if (signal.aborted || stopRequested || guard?.stop) return
      const left = Math.min(250, until - performance.now())
      await delay(left).catch(() => {})
    }
  }

  // True once the robot has shown that somebody stopped it. A tap on Stop in Field comes first.
  const stoppedThere = () => !!guard?.stop && !stopRequested

  // One stop at the robot ends the route. Whoever made it decides what comes next, so Field sends nothing.
  // Only a point that is still open is cancelled.
  async function endedThere(where, { why, at = Date.now(), silent, open, manual } = guard.stop) {
    const text =
      `Route ended ${where}: ${why}.` +
      (silent ? ' Maybe nobody stopped it. Look at the robot, then continue.' : '')
    endedBy = run.parts.at(-1).robotStop = { at, how: silent ? 'silent' : 'stopped' }
    run.pointStatus = 'stopping'
    const gone = !open || (await letGo(leg, !!guard.stop)) === 'gone'
    if (gone) walking = false
    await finish('stopped', 'cancelled', text, text)
    if (!gone && !stopRequested) warn(manual ? KEEPS_POINT : STILL_WALKING, stopAgainMs, leg)
  }

  // Makes sure that the robot no longer has a point of Field. Once its task shows anything else, Field sends no
  // cancel any more, because the robot may already do something for somebody else.
  // `atOnce` sends the first one before asking for the task. Returns 'gone', 'open' or, without an answer, 'silent'.
  async function letGo(number, atOnce) {
    let until = performance.now() + 2500
    let next = atOnce ? 0 : performance.now() + 500
    let last = 'silent'
    // After a silence, the point can still be on its way inside the robot and arrive after all cancels
    let silent = late?.point === number
    let look = 0
    // A cancel after the next point would stop that one
    while (leg === number && performance.now() < until) {
      if (performance.now() >= next) {
        void nav.cancelTask(2500).catch(() => null)
        next = performance.now() + 500
      }
      const task = await nav.queryNavState(1000).catch(() => null)
      if (task && !underWay(task, number)) {
        const others = task.point !== number && underWay(task, task.point)
        if (!silent || others || (look && performance.now() > look)) return 'gone'
        // So one more cancel goes out at once, and another one a second later
        if (!look) {
          look = performance.now() + 1500
          until = Math.max(until, look + 500)
          next = 0
        } else next = Math.max(next, look - 500)
      } else {
        look = 0
        silent ||= !task
      }
      last = task ? 'open' : 'silent'
      await delay(100)
    }
    return last
  }

  async function finish(status, pointStatus, text, error = '') {
    if (guard)
      pushLog(
        guard.heard
          ? `Longest time without a report from the robot: ${(guard.longest / 1000).toFixed(1)} s.`
          : 'The robot sent no reports.',
      )
    // A stop that is still being checked belongs to this run. Nothing new can start before that is done, or the end of
    // the stop would hit it.
    for (let seen; stopRequested && seen !== stopped;) await (seen = stopped)
    const part = run.parts.at(-1)
    run.status = status
    run.pointStatus = pointStatus
    run.endedAt = Date.now()
    run.lastError = error
    Object.assign(part, { status, endedAt: run.endedAt, reason: error })
    pushLog(text)
    persistRun()
    void lookOut()
  }

  // Tells the robot to drop its point. True only once it stands still: its yes to the cancel does not prove that.
  // Every call sends the cancel at once, so a second tap on Stop does not wait for the check after the first.
  function halt() {
    const cancel = nav.cancelTask(2500).catch(() => null)
    return (halting ||= cancel
      .then((answer) => atRest(!!answer?.ok))
      .finally(() => (halting = null)))
  }

  // Watches the robot for `restMs`. One that is still slowing down gets a little longer.
  async function atRest(cancelled) {
    // The robot's clock can jump while this runs
    const until = performance.now() + 2.5 * restMs
    let from = null
    let since = 0
    while (performance.now() < until) {
      const [state, pose] = await Promise.all([
        nav.queryNavState?.(1500).catch(() => null),
        nav.queryPose(1500).catch(() => null),
      ])
      // A robot that says nothing about its position could be anywhere
      if (!pose) return false
      lastPose = pose
      const turned =
        from && Math.abs(Math.atan2(Math.sin(pose.yaw - from.yaw), Math.cos(pose.yaw - from.yaw)))
      const moved =
        !from || Math.hypot(pose.x - from.x, pose.y - from.y) > REST_M || turned > REST_RAD
      if (moved || !(state ? RESTING.includes(state.status) : cancelled)) {
        from = pose
        since = performance.now()
      } else if (performance.now() - since >= restMs) return true
      await delay(restMs / 8)
    }
    return false
  }

  // The run ended without the robot confirming that it stopped
  // `number` is the point to cancel. Without it, Field cancels whatever the robot does.
  function warn(text, askAfterMs = stopAgainMs, number = 0) {
    run.unconfirmed = text
    run.lastError = [text, run.lastError].filter(Boolean).join(' ')
    const part = run.parts.at(-1)
    if (part) part.reason = run.lastError
    pushLog(text)
    persistRun()
    if (text !== NO_SOFT_STOP) void keepAsking(askAfterMs, number)
  }

  function confirmed() {
    // The operator may have cleared the run from the screen by now, or be recording another one
    const records = new Set([...(asking?.records || []), run])
    asking = null
    stray = false
    for (const record of records) {
      if (!record.unconfirmed) continue
      const lies = record.unconfirmed === MAY_LIE_DOWN ? LIES_DOWN : ''
      const rest = record.lastError.replace(record.unconfirmed, '').trim()
      record.lastError = [lies, rest].filter(Boolean).join(' ')
      const part = record.parts.at(-1)
      if (part?.endedAt) part.reason = [CONFIRMED, record.lastError].filter(Boolean).join(' ')
      record.unconfirmed = ''
      record.log = [
        ...record.log.slice(-199),
        { t: Date.now(), text: [CONFIRMED, lies].filter(Boolean).join(' ') },
      ]
      persistRun(record)
    }
  }

  // Only cancels the task. A late Soft E-stop could drop the robot while someone drives it with the controller.
  async function keepAsking(waitMs = stopAgainMs, number = 0) {
    const own = (asking = { records: new Set([...(asking?.records || []), run]) })
    const until = performance.now() + keepAskingMs
    let open = false
    for (
      let wait = waitMs;
      asking === own && (open || performance.now() < until);
      wait = open ? 0 : stopAgainMs
    ) {
      await delay(wait, null, { ref: false })
      if (asking !== own) return
      if (launching) continue
      const state = number ? await letGo(number, false) : (await halt()) && 'gone'
      if (asking !== own) return
      if (state === 'gone') return confirmed()
      open = state === 'open'
    }
  }

  // Asks the robot whether it walks although no route is going on: for a while after a crash or a run, during a
  // recording, and as long as another program moves it. Then every screen offers Stop.
  async function lookOut() {
    lookUntil = performance.now() + keepAskingMs
    if (looking || practice || !nav?.queryNavState) return
    looking = true
    const recording = () => active() && !onRoute()
    while (!closing && (stray || recording() || performance.now() < lookUntil)) {
      if (!onRoute()) await robotTask()
      await delay(stopAgainMs, null, { ref: false })
    }
    looking = false
  }

  // Takes effect at the tap itself, also while Field asks the AI
  function requestStop() {
    stopRequested = true
    question?.abort()
  }

  // The last thing before a point goes out. A Stop during the question has nothing to cancel on the robot, so the
  // caller looks for one again and then sends the point with nothing in between.
  async function askAi(ask, point, name) {
    const part = run.parts.at(-1)
    const metres = distance(lastPose, point)
    question = new AbortController()
    const { answer, old, slow } = await ask(question.signal)
    question = null
    if (stopRequested || guard?.stop) return point
    // Comes after the point, so that writing it down does not hold up the robot. The next save takes it along, because
    // a slow disk would hold up a Stop.
    setImmediate(() => {
      const silent = !answer
      const slowly = `The robot goes to ${name} at low speed.`
      if (answer === 'slower') pushLog(`The AI asked to go slower. ${slowly}`)
      else if (answer === 'wait')
        pushLog(`The AI asked to wait. Field does not do that yet. ${slowly}`)
      else if (slow) pushLog(`Still at low speed to ${name}, as the AI asked a moment ago.`)
      if (silent && !part.ai.silent)
        pushLog(
          old
            ? `The AI had only an old picture before ${name}.`
            : `The AI did not answer before ${name}.`,
        )
      if (slow && !stopRequested)
        run.pointStatus =
          (name === 'the route' ? 'returning to the route' : 'going') + ' slowly, as the AI asked'
      part.ai.silent = silent
    })
    return slow ? { ...point, speed: SPEED.LOW, limitMs: slowLimitMs(metres) } : point
  }

  // Returns true when the robot reports the point as reached, and 'held' when the point did not go out. Any other end
  // of a leg says nothing about where the robot is going, so Field stops it and the run ends.
  async function goTo({ limitMs, ...point }, name, signal) {
    const number = ++leg
    const begin = () => {
      walking = true
      // From here on, a repeated cancel for the last run would stop this point
      asking = late = null
      if (run.unconfirmed) {
        run.lastError = run.lastError.replace(run.unconfirmed, '').trim()
        run.unconfirmed = ''
      }
      guard?.walk(number, point.kind === POINT_KIND.CHARGE)
    }
    // Runs in the same step that sends the point, also when the connection had to be opened for it
    const check = () => {
      const renewed = nav.connections !== lookedOver
      const held = stopRequested ? 'stop' : renewed ? 'link' : guard ? guard.look() : ''
      if (!held) begin()
      return held
    }
    const res = await nav
      .issuePoint({ ...run.route.defaults, ...point }, number, {
        signal,
        timeoutMs: limitMs,
        check,
      })
      .catch((err) => ({
        problem: `${name}: ${err.message}`,
        dropped: err.dropped,
        held: err.held,
      }))
    if (res.held || (signal.aborted && !walking)) return 'held'
    if (res.dropped) late = { record: run, point: number }
    if (res.ok) {
      walking = false
      guard?.arrive()
      await pollPoseSafe()
      return true
    }
    const by = guard && !stopRequested && (guard.stop || { why: STOPPED_BY[res.errorCode] })
    if (by?.why) {
      const where = name.startsWith('Point') ? `to p${name.slice(1)}` : 'back to the route'
      await endedThere(`on the way ${where}`, { ...by, open: true })
      return false
    }
    const asked = stopRequested
    // The cancel goes out before anything else is asked or saved
    const halted = asked ? stopped : walking ? halt() : true
    await pollPoseSafe()
    if (!asked) run.pointStatus = 'stopping'
    if (await halted) walking = false
    if (asked || res.cancelled) {
      const text = walking ? 'Gave up on the way to' : 'Stopped on the way to'
      await finish('stopped', 'cancelled', `${text} ${name}`)
    } else {
      const code = res.error ? ` (${res.error})` : ''
      const why = res.errorCode ? res.errorName : 'the robot gave an unexpected answer'
      const text = res.problem || `${name} failed: ${why}${code}`
      await finish('failed', 'error', text, text)
    }
    // After Stop, the stop itself says what is not confirmed
    if (walking && !stopRequested) warn(STILL_WALKING, stopAgainMs, guard ? number : 0)
    return false
  }

  async function drive(choice, via, { signal }) {
    const { points, defaults } = run.route
    const part = run.parts.at(-1)
    const halted = () => stopRequested || signal.aborted
    let at = 'before the first point'
    const end = (text) => (stoppedThere() ? endedThere(at) : finish('stopped', 'cancelled', text))
    const ask = part.ai && ai.watch()
    // The last look at the robot comes right before the point. When Field first has to wait for fresh reports, the
    // answer of the AI is too old as well.
    async function send(point, name) {
      for (;;) {
        await guard?.hold(halted)
        const next = ask && !halted() ? await askAi(ask, point, name.replace('P', 'p')) : point
        const waited = await guard?.hold(halted)
        if (halted()) return 'held'
        if (waited) continue
        const went = await goTo(next, name, signal)
        if (went !== 'held' || halted()) return went
        if (!(await clearToGo(name.replace('P', 'p')))) return false
      }
    }
    let from = part.pose
    if (guard && !(await guard.navigationMode(modeMs, halted))) {
      const text = 'The robot did not switch to navigation mode. Somebody may be driving it.'
      return finish('failed', 'not sent', text, text)
    }
    if (halted()) return end('Stopped before the robot moved.')
    if (records(choice)) {
      run.pointStatus = 'starting recordings'
      persistRun()
      const problems = await capture.start(choice, part.capture, persistRun, signal)
      if (problems.length && !halted()) {
        const text = problems.map((p) => p.text).join(' ') + ' The robot did not move.'
        return finish('failed', 'recording not started', text, text)
      }
      if (halted()) return end('Stopped before the robot moved.')
      pushLog('Recordings started.')
    }
    run.status = 'running'
    if (via) {
      run.pointStatus = 'returning to the route'
      pushLog(`Returning to the route before point ${run.done + 1}`)
      persistRun()
      if (!(await clearToGo('the route', from))) return
      from = null
      const went = await send({ ...via, kind: POINT_KIND.TRANSITION }, 'the route')
      if (went === 'held') return end('Stopped before the robot moved.')
      if (!went) return
      at = `on the way to point ${run.done + 1}`
    }
    while (run.done < points.length && !halted()) {
      const i = run.done
      const pt = points[i]
      const dwell = pt.dwellSec || (pt.kind === POINT_KIND.TASK ? defaults.dwellSec : 0)
      if (!(await clearToGo(`point ${i + 1}`, from))) return
      if (halted()) break
      from = null
      run.currentIndex = i
      run.pointStatus = 'navigating'
      pushLog(
        `Heading to point ${i + 1} of ${points.length}${pt.label ? ' (' + pt.label + ')' : ''}`,
      )
      persistRun()
      const went = await send(pt, `Point ${i + 1}`)
      if (went === 'held') break
      if (!went) return
      at = `at point ${i + 1}`
      const visit = { index: i, part: part.n, reachedAt: Date.now(), leftAt: 0 }
      run.visits.push(visit)
      pushLog(`Reached point ${i + 1} of ${points.length}`)
      if (dwell > 0 && i < points.length - 1) {
        run.pointStatus = `waiting ${dwell}s`
        persistRun()
        await waitDwell(dwell, signal)
        // An unfinished wait leaves the point open, so Continue returns to it.
        if (halted()) return end(`Stopped while waiting at point ${i + 1}`)
      }
      visit.leftAt = Date.now()
      run.done = i + 1
      persistRun()
    }
    if (run.done === points.length)
      await finish(
        'completed',
        'done',
        `Route complete (${points.length} of ${points.length} points reached).`,
      )
    else await end('Route stopped.')
  }

  // The operator drives, so a recorder that fails must not stop the others. The screen names it.
  async function recordManual(choice, { signal }) {
    const part = run.parts.at(-1)
    if (records(choice)) {
      run.pointStatus = 'starting recordings'
      persistRun()
      const problems = await capture.start(choice, part.capture, persistRun, signal)
      if (!signal.aborted) {
        const text = problems.map((p) => p.text).join(' ')
        run.lastError = [run.unconfirmed, text].filter(Boolean).join(' ')
        pushLog(text || 'Recordings started.')
      }
    }
    if (!signal.aborted) {
      run.status = 'running'
      run.pointStatus = ''
      persistRun()
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
    }
    await finish('stopped', '', 'Recording stopped.', run.lastError)
  }

  // Notices a recorder that stops by itself. The gaps stay with the part, so they show up in the run later.
  async function watchRecorders(choice, part) {
    const now = await capture.watch(choice, part.capture).catch(() => null)
    if (!now || run.parts.at(-1) !== part || run.status !== 'running') return
    for (const row of now) {
      const gap = part.gaps.findLast((g) => g.id === row.id && !g.to)
      if (row.ok === false && !gap) {
        part.gaps.push({ id: row.id, from: Date.now(), to: 0, text: row.text })
        pushLog(`${RECORDER[row.id]}: ${row.text}`)
      } else if (row.ok && gap) {
        gap.to = Date.now()
        pushLog(`${RECORDER[row.id]}: recording again`)
      } else continue
      persistRun()
    }
    live = now
  }

  // Bytes per second of the latest saved recording of each kind, to estimate the time left on the robot.
  function recordingRates() {
    const found = {}
    for (const record of store.list().slice(0, 20))
      for (const part of record.parts || [])
        for (const f of part.files || []) {
          const id = f.camera || f.kind
          const [from, to] = f.kind === 'path' ? [part.startedAt, part.endedAt] : [f.start, f.end]
          const seconds = (to - from) / 1000
          if (!found[id] && f.state === 'saved' && f.bytes > 0 && from && seconds > 5)
            found[id] = Math.round(f.bytes / seconds)
        }
    return found
  }

  // Closes only the recordings that this part started.
  async function closeRecordings(record) {
    const part = record.parts.at(-1)
    if (!capture || !part || part.saved) return
    try {
      const problem = await capture.stop(part.capture)
      part.files = await capture.inspect(part.capture)
      part.saved = !problem && part.files.every((f) => f.state !== 'recording')
      part.problem = problem
      rates = recordingRates()
    } catch {
      part.problem = 'Could not check the recordings. Open Record to see what is still running.'
    }
    try {
      store.save(record)
    } catch {
      unsaved = true
    }
  }

  function saveRecordings(record) {
    saving = closeRecordings(record).finally(() => (saving = null))
    return saving
  }

  function release() {
    guard?.end()
    guard = null
  }

  function execute(choice, work) {
    const abort = new AbortController()
    activeAbort = abort
    const { runId } = run
    const current = run.parts.at(-1)
    const part = current.n
    live = []
    walking = false
    let written = 0
    const poller = setInterval(async () => {
      const pose = await pollPoseSafe()
      if (!pose || pose.t === written || run.runId !== runId) return
      written = pose.t
      try {
        store.addPose(runId, part, pose)
      } catch {
        unsaved = true
      }
    }, pollMs)
    poller.unref?.()
    let watching = false
    const watcher =
      records(choice) &&
      setInterval(async () => {
        if (watching) return
        watching = true
        await watchRecorders(choice, current)
        watching = false
      }, watchMs)
    if (watcher) watcher.unref?.()
    // Detached from the HTTP request so the robot keeps moving if the browser disconnects.
    motion = work(abort)
      .catch(async (e) => {
        const text = 'Field had a problem and stopped: ' + e.message
        await finish('failed', 'error', text, text)
        if (!isManual(run) && !(await halt()) && walking) warn(STILL_WALKING)
      })
      .finally(() => {
        clearInterval(poller)
        clearInterval(watcher)
        activeAbort = null
        motion = null
        release()
        return void saveRecordings(run)
      })
  }

  async function localize({ x, y, z = 0, yaw = 0 } = {}) {
    if (!nav || typeof nav.initLocation !== 'function') {
      throw new FieldError('Navigation client is not configured on this host.')
    }
    if (active()) throw new FieldError('Stop the active run before relocalizing.')
    const phase = field?.state().phase || 'idle'
    if (!['idle', 'connected', 'finished'].includes(phase)) {
      throw new FieldError('Finish mapping before relocalizing.')
    }
    const mapInfo = await currentMapInfo()
    if (!mapInfo.active) {
      throw new FieldError('No active map found on the robot. Load a map first.')
    }
    const nx = Number(x)
    const ny = Number(y)
    const nz = Number(z || 0)
    const nyaw = Number(yaw || 0)
    if (
      !Number.isFinite(nx) ||
      !Number.isFinite(ny) ||
      !Number.isFinite(nz) ||
      !Number.isFinite(nyaw)
    ) {
      throw new FieldError('Select a valid position on the floor plan.')
    }
    if (Math.abs(nx) > 5000 || Math.abs(ny) > 5000 || Math.abs(nz) > 500) {
      throw new FieldError('Localization coordinates are out of bounds.')
    }
    try {
      await nav.initLocation({ x: nx, y: ny, z: nz, yaw: nyaw }, 3000)
    } catch (e) {
      throw new FieldError(e.message || 'Could not send localization command to robot.')
    }
    const pose = await pollPoseSafe()
    return { ok: true, activeMap: mapInfo.active, pose }
  }

  // What the robot says about its own task: 'still', 'moving', 'paused', or 'unknown' without a clear answer
  async function robotTask(asked = nav?.queryNavState?.(1500).catch(() => null)) {
    const state = await asked
    const task = MOVING.includes(state?.status)
      ? 'moving'
      : state?.status === PAUSED
        ? 'paused'
        : RESTING.includes(state?.status)
          ? 'still'
          : 'unknown'
    if (onRoute() || practice) return task
    if (task === 'still') stray = false
    if (task === 'moving') {
      stray = true
      // The run ended and the robot stood, but it has taken the point after all
      if (late?.record === run && late.point === state.point && !asking) warn(STILL_WALKING, 0)
      void lookOut()
    }
    return task
  }

  // A network can deliver a start long after the tap, when nobody expects the robot to move any more. So the screen
  // asks for a pass right after the tap. It works once and for a few seconds, and any stop takes it back.
  function ready() {
    pass = { id: randomUUID(), until: performance.now() + passMs }
    return { pass: pass.id }
  }
  function usePass(id, runId) {
    if (runId && isManual(findRun(runId))) return
    const good = pass && pass.id === id && performance.now() < pass.until
    pass = null
    if (!id)
      throw new FieldError(
        'This screen is from an earlier version of Field. Reload the page, then start again.',
      )
    if (!good)
      throw new FieldError(
        'This start reached the robot too late, so the robot did not move. Check the way is clear and start again.',
      )
  }

  // Checks shared by every new part, with or without a route. Returns what to record.
  function readyFor(record) {
    if (closing) throw new FieldError('Field is closing. Try again in a minute.')
    if (active())
      throw new FieldError(
        isManual(run)
          ? 'Field is already recording. Stop it first.'
          : 'A route is already running. Stop it first.',
      )
    if (saving) throw new FieldError('Still saving the last recordings. Try again in a moment.')
    const phase = field?.state().phase || 'idle'
    if (!['idle', 'connected', 'finished'].includes(phase)) {
      throw new FieldError('Finish mapping before starting a route or a recording.')
    }
    const choice = captureChoice(record)
    if (records(choice) && !capture)
      throw new FieldError('Recording is not set up on this robot. Untick the recordings.')
    return choice
  }

  function openPart(next, { choice, pose, via = null, text, warning = '', aiOn = false }) {
    if (!isManual(next)) endedBy = null
    // Field goes on asking for the last stop until the robot gets a new point. A recording does not send any.
    const unconfirmed = run.unconfirmed || ''
    run = {
      ...next,
      status: 'starting',
      currentIndex: next.done,
      pointStatus: 'starting',
      endedAt: 0,
      lastError: unconfirmed,
      unconfirmed,
      closed: false,
      parts: [
        ...next.parts,
        {
          n: next.parts.length + 1,
          status: 'running',
          startedAt: Date.now(),
          endedAt: 0,
          from: next.done,
          pose: pose && { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw },
          via,
          record: choice,
          capture: {},
          files: [],
          gaps: [],
          ...(aiOn && { ai: { silent: false } }),
          // Then a stop at the robot shows only while it walks
          ...(guard && !guard.heard && { unwatched: true }),
        },
      ],
    }
    pushLog(text)
    if (warning) pushLog('Started with a map warning: ' + warning)
    persistRun()
  }

  // Starts or continues a manual run. Field never moves the robot here, so nothing needs confirming.
  async function recordRun(record, { name, record: wanted } = {}) {
    const choice = readyFor(wanted)
    launching = 'manual'
    begunAt = performance.now()
    stopRequested = false
    void lookOut()
    try {
      const [mapInfo, pose] = await Promise.all([
        currentMapInfo().catch(() => ({ active: null, warning: '' })),
        nav?.queryPose(2000).catch(() => null),
      ])
      lastPose = pose || null
      for (const old of new Set([run, record || run])) await closeRecordings(old)
      if (stopRequested) throw new FieldError('Stopped before recording.')
      const label = typeof name === 'string' ? name.trim().slice(0, 60) : ''
      const next = record || {
        ...blank(),
        runId: randomUUID(),
        kind: 'manual',
        routeName: label || 'Manual run',
        map: mapInfo.active || '',
        ...placeOf(mapInfo.active),
        route: null,
        startedAt: Date.now(),
      }
      openPart(next, {
        choice,
        pose,
        text: record ? 'Continued recording' : 'Started recording',
        warning: mapInfo.warning,
      })
      execute(choice, (abort) => recordManual(choice, abort))
    } finally {
      launching = false
    }
    return statusSnapshot()
  }

  // Checks shared by Start and Continue. `prepare` returns the record and the way back to the route.
  async function launch(
    { confirmed, acceptWarning, acceptUnconfirmed, acceptRobot, record, ai: wanted },
    prepare,
  ) {
    if (confirmed !== true) throw new FieldError('Confirm before starting robot movement.')
    if (!nav) throw new FieldError('Navigation client is not configured on this host.')
    const choice = readyFor(record)
    if (run.unconfirmed && acceptUnconfirmed !== true)
      throw new FieldError(
        'The robot has not confirmed the last stop. Open the start screen again and read the warning.',
      )
    launching = 'route'
    begunAt = performance.now()
    stopRequested = false
    try {
      if ((await capture?.options())?.x5?.reading)
        throw new FieldError(
          'Field is reading the X5 battery, and the office Wi-Fi drops out while it does. Start again when it is done.',
        )
      const { map, begin, earlier = run } = prepare()
      const mapInfo = await currentMapInfo()
      if (!mapInfo.active) {
        throw new FieldError('No active map found on the robot. Load a map first.')
      }
      // The operator decides, but only after seeing the warning on the confirmation screen.
      if (mapInfo.warning && acceptWarning !== true) {
        throw new FieldError('Review the map warning before starting: ' + mapInfo.warning)
      }
      if (map !== mapInfo.active) {
        throw new FieldError(
          `This route belongs to "${map}", but the active map is "${mapInfo.active}". Load the matching map first.`,
        )
      }

      // Verify localization before moving the robot
      const pose = await nav.queryPose(2000).catch(() => null)
      if (!pose) {
        throw new FieldError(
          'Cannot read the robot position. Check the navigation service and the configured host and port.',
        )
      }
      lastPose = pose
      if (pose.loc !== 0) {
        throw new FieldError(
          'Robot localization is lost. Initialize localization on the controller before starting.',
        )
      }
      const before = (await nav.queryNavState?.(1500).catch(() => null)) || null
      const task = await robotTask(before)
      if (task === 'moving')
        throw new FieldError(
          'The robot is still moving to a point. Wait for it to arrive or stop it first.',
        )
      if (task !== 'still' && acceptUnconfirmed !== true)
        throw new FieldError(
          'The robot does not say that it stands still. Open the start screen again and read the warning.',
        )
      const shows = watch ? await watch.state() : 'ok'
      if (REFUSED[shows]) throw new FieldError(REFUSED[shows])
      if (shows !== 'ok' && acceptRobot !== shows)
        throw new FieldError(
          'The robot’s reports have changed. Open the start screen again and read the warning.',
        )
      const there = new AbortController()
      if (watch)
        guard = watch.watchRoute({
          task: before,
          pose,
          // A cancel that Field itself still sends for the last run is not a stop
          cancels: () => !!asking,
          onStop: () => {
            question?.abort()
            there.abort()
          },
          onHeard: () => {
            const part = run.parts.at(-1)
            if (launching || !part.unwatched) return
            delete part.unwatched
            pushLog('The robot now sends reports.')
          },
        })
      // A recorder left over from an interrupted part would block the next one.
      for (const old of new Set([run, earlier])) await closeRecordings(old)

      const { next, via, text } = begin(pose)
      if (stopRequested) throw new FieldError('Stopped before the robot moved.')
      // Switch robot to Navigation Mode (1101/5 Mode=1)
      await nav.setNavigationMode(1500)
      if (stopRequested) throw new FieldError('Stopped before the robot moved.')

      // Asked again at every start and every continue
      const why =
        wanted === true && (ai ? ai.off || noAi(next.route) : 'No AI is set up on this robot.')
      openPart(next, { choice, pose, via, text, warning: mapInfo.warning, aiOn: why === '' })
      if (why) pushLog(why)
      execute(choice, ({ signal }) =>
        drive(choice, via, { signal: AbortSignal.any([signal, there.signal]) }),
      )
    } finally {
      launching = false
      if (!motion) release()
    }
    return statusSnapshot()
  }

  // The mapping session tells which site and floor a map belongs to.
  function placeOf(map) {
    try {
      const hit = sessions?.list().find((s) => s.sections.some((entry) => entry.map === map))
      return hit ? { sessionId: hit.id, site: hit.site, floor: hit.floor } : {}
    } catch {
      return {}
    }
  }

  // Where the robot was at a moment of this run that is over. The saved path has no height.
  function walkedAt(record, part, at) {
    const track = store.track(record.runId).filter((row) => row[0] === part.n)
    if (!track.some((row) => Math.abs(row[1] - at / 1000) <= POSE_FRESH_S)) return null
    const { x, y, yaw, loc } = poseAt(track, part.n, at)
    return { x, y, z: part.pose?.z || 0, yaw, loc }
  }

  // Saves the moment and the place. The description can follow later. A phone without a connection keeps its marks and
  // sends them later: `ago` says how many milliseconds have passed since the tap, `id` names the run, and `mark` makes
  // sure that a tap is saved once, however often it arrives.
  async function mark({ id, mark: markId, ago = 0, note = '' } = {}) {
    const waited = Math.max(0, Number(ago) || 0)
    if (waited > MARK_WAITS_MS) throw new FieldError('This mark is more than a week old.')
    const at = Math.round(Date.now() - waited)
    if (id === undefined && (!active() || launching || !run.parts.length))
      throw new FieldError('Start a run first. A mark belongs to a run.')
    if (markId !== undefined && !/^[0-9a-f-]{36}$/.test(markId))
      throw new FieldError('Invalid mark.')
    if (typeof note !== 'string' || note.length > 500)
      throw new FieldError('Use up to 500 characters.')
    const record = id === undefined ? run : findRun(id)
    if (!record.parts.length) throw new FieldError('This run has no recordings to mark.')
    record.marks ||= []
    const known = () => record.marks.find((m) => m.id === markId)
    if (markId && known()) {
      if (note.trim()) known().note = note.trim()
      store.save(record)
      return { mark: known() }
    }
    if (record.marks.length >= MAX_MARKS) throw new FieldError('This run has too many marks.')
    const age = (pose) => Math.abs(at / 1000 - pose.t)
    const part = record.parts.findLast((p) => p.startedAt <= at) || record.parts[0]
    // The robot walks on while a mark waits, so even a short wait needs the place from the path
    let pose = waited > MARK_NOW_MS ? walkedAt(record, part, at) : null
    if (!pose && record === run && active() && waited <= POSE_FRESH_S * 1000) {
      pose = lastPose
      if (!pose || age(pose) > POSE_FRESH_S) pose = await nav?.queryPose(1000).catch(() => null)
      if (pose && age(pose) > POSE_FRESH_S) pose = null
      // The same tap can arrive twice while the robot is asked
      if (markId && known()) return { mark: known() }
    }
    const saved = {
      id: markId || randomUUID(),
      t: at,
      part: part.n,
      pose: pose && { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, loc: pose.loc },
      note: note.trim(),
    }
    record.marks.push(saved)
    record.marks.sort((a, b) => a.t - b.t)
    store.save(record)
    return { mark: saved }
  }

  function changeMark(id, markId, change) {
    const record = findRun(id)
    const index = record.marks?.findIndex((m) => m.id === markId) ?? -1
    if (index < 0) throw new FieldError('Mark not found.')
    change(record.marks, index)
    store.save(record)
    return { marks: record.marks }
  }

  function describeMark(id, markId, note) {
    if (typeof note !== 'string' || note.length > 500)
      throw new FieldError('Use up to 500 characters.')
    return changeMark(id, markId, (marks, i) => (marks[i].note = note.trim()))
  }

  const removeMark = (id, markId) => changeMark(id, markId, (marks, i) => marks.splice(i, 1))

  function startRoute(id, options = {}) {
    return launch(options, () => {
      const route = getRoute(id)
      if (!route) throw new FieldError('Route not found.')
      return {
        map: route.map,
        begin: (pose) => {
          const plan = planStart(route, pose)
          if (plan.offRoute && options.acceptOffRoute !== true)
            throw new FieldError(
              `The robot is ${plan.away.toFixed(1)} m from point 1. Open the start screen again and read the warning.`,
            )
          return {
            text: `Started route "${route.name}" (${route.points.length} points)`,
            next: {
              ...blank(),
              runId: randomUUID(),
              routeId: route.id,
              routeName: route.name,
              map: route.map,
              ...placeOf(route.map),
              // Later edits to the route must not change what this run still has to do.
              route: structuredClone({ points: route.points, defaults: route.defaults }),
              total: route.points.length,
              startedAt: Date.now(),
            },
          }
        },
      }
    })
  }

  // What the start screen says about the AI. It acts only at a point, so the longest leg matters.
  function aiInfo(route, from, done = 0) {
    if (!ai || !route) return null
    const legs = [from, ...route.points.slice(done)].filter(Boolean)
    const longest = legs.slice(1).map((p, i) => distance(legs[i], p))
    return { off: ai.off || noAi(route), longest: Math.round(Math.max(0, ...longest)) }
  }

  // What Start would do from where the robot stands now. Moves nothing.
  // What a start screen says about the robot itself: why Field refuses, what it doesn't know, and how the last route ended
  const robotNow = (shows = 'ok') => ({ shows, refused: REFUSED[shows] || '', endedBy })

  async function previewStart(id) {
    const route = getRoute(String(id))
    if (!route) throw new FieldError('Route not found.')
    const [mapInfo, pose, task, shows] = await Promise.all([
      currentMapInfo(),
      pollPoseSafe(),
      robotTask(),
      watch?.state(),
    ])
    return {
      ...statusSnapshot(),
      activeMap: mapInfo.active,
      mapWarning: mapInfo.warning,
      task,
      robot: robotNow(shows),
      plan: pose ? planStart(route, pose) : null,
      ai: aiInfo(route, pose),
      recorders: await recorders(),
    }
  }

  // A closed run can still be in use while Field waits for the robot to confirm its stop
  const findRun = (id) =>
    [run, asking?.record].find((record) => record && record.runId === id) || store.read(id)

  async function continueRun(id, options = {}) {
    const found = findRun(id)
    if (isManual(found)) {
      if (!canContinue(found)) throw new FieldError('This run has nothing left to continue.')
      return recordRun(found, options)
    }
    return launch(options, () => {
      const record = findRun(id)
      if (!canContinue(record)) throw new FieldError('This run has nothing left to continue.')
      return {
        map: record.map,
        earlier: record,
        begin: (pose) => {
          const plan = planRejoin(record, pose)
          if (plan.offRoute && options.acceptOffRoute !== true)
            throw new FieldError(
              `The robot is ${plan.away.toFixed(1)} m from the unfinished part of the route. Review the warning before continuing.`,
            )
          return {
            next: record,
            via: plan.via,
            text: `Continued from point ${record.done + 1} of ${record.total}`,
          }
        },
      }
    })
  }

  // What Continue would do from where the robot stands now. Moves nothing.
  // `refresh` asks the X5 again. A device that only watches gets the last known state.
  async function previewContinue(id, refresh = true) {
    const record = findRun(id)
    const [mapInfo, pose, task, shows] = await Promise.all([
      currentMapInfo(),
      pollPoseSafe(),
      robotTask(),
      isManual(record) ? null : watch?.state(),
    ])
    return {
      ...(await runDetail(id)),
      rev: revision(),
      canContinue: canContinue(record),
      plan: canContinue(record) && !isManual(record) && pose ? planRejoin(record, pose) : null,
      ai: aiInfo(record.route, pose, record.done),
      activeMap: mapInfo.active,
      mapWarning: mapInfo.warning,
      pose: shownPose(),
      task,
      robot: isManual(record) ? null : robotNow(shows),
      unconfirmed: run.unconfirmed || '',
      active: active(),
      saving: !!saving,
      recorders: await recorders(refresh),
    }
  }

  async function runDetail(id) {
    const record = structuredClone(findRun(id))
    if (capture)
      for (const part of record.parts)
        part.files = await capture.inspect(part.capture).catch(() => part.files)
    return { run: record }
  }

  // Everything the run view plays: the route, where the robot was and the recordings.
  async function viewRun(id) {
    const { run: record } = await runDetail(id)
    return { run: record, track: store.track(id), saving: !!saving, active: active() }
  }

  // `refresh` also asks the X5 again. Only screens that start a recording need that.
  async function recorders(refresh = false) {
    const found = await capture?.options(refresh).catch(() => null)
    if (!found) return null
    const { clips, ...details } = found.x5?.details || {}
    if (details.at && details.at !== x5Rate.at) x5Rate = { at: details.at, value: rateOf(clips) }
    // The clip list has its own request
    const x5 = found.x5 && { ...found.x5, details: found.x5.details && details }
    return { ...found, x5, rates: { ...rates, x5: x5Rate.value } }
  }

  // Clips that Field started, by their name on the camera
  function x5Runs() {
    const found = new Map()
    for (const record of store.list())
      for (const part of record.parts || []) {
        const clip = part.capture?.x5
        if (clip?.file)
          found.set(clip.file, { runId: record.runId, name: record.routeName, part: part.n, clip })
      }
    return found
  }

  // Bytes per second of the latest X5 clip with a known size and length
  function rateOf(clips) {
    if (!clips?.length) return 0
    const runs = x5Runs()
    for (const { name, bytes } of clips) {
      const clip = runs.get(name)?.clip
      if (!clip || inSeveralFiles(clip)) continue
      const { startedAt, stoppedAt } = clip
      const seconds = (stoppedAt - startedAt) / 1000
      if (startedAt && bytes > 0 && seconds > 30) return Math.round(bytes / seconds)
    }
    return 0
  }

  // What is on the X5 card, with the run each clip belongs to. Matched by name, never by the camera's clock.
  async function x5Clips(refresh = true) {
    const { x5 } = (await recorders(refresh)) || {}
    if (!x5) throw new FieldError('The X5 is not set up on this robot.')
    const { clips } = (await capture.options()).x5.details || {}
    const runs = x5Runs()
    return {
      x5,
      active: active() || !!saving,
      clips:
        clips?.map((c) => {
          const { clip, ...run } = runs.get(c.name) || {}
          const seconds =
            clip?.startedAt && !inSeveralFiles(clip) ? (clip.stoppedAt - clip.startedAt) / 1000 : 0
          return { ...c, seconds, run: clip ? run : null }
        }) || null,
    }
  }

  // For a stop while no run is active: a run that could not be stopped before, or a task from somewhere else
  function settle(ok, text) {
    if (launching) return
    if (!ok) throw new FieldError(text)
    confirmed()
  }

  // `inControl` is false for a device that only watches or whose sign-in ended. It can always stop the robot, but it
  // cannot end a recording that somebody makes while driving. `age` is the time since the tap, in ms.
  async function stopRoute({ inControl = true, age = 0 } = {}) {
    // A phone without a connection sends its stop later, maybe after somebody has started again
    const since = performance.now() - begunAt
    if (active() && !launching && !run.unconfirmed && age > since + lateStopMs)
      throw Object.assign(
        new FieldError(
          'Your tap on Stop was for the run before this one, so this one goes on. Tap Stop again to stop it.',
        ),
        { late: true },
      )
    // Whoever taps Stop, a start that is still on its way must not move the robot
    pass = null
    const robotOnly = () => !inControl && !launching && active() && isManual(run)
    const open = () => (active() && !robotOnly()) || run.unconfirmed || stray
    // Nothing to stop as far as Field knows, so the robot is asked
    if (!inControl && !open()) {
      const task = await robotTask()
      if (!open()) {
        if (robotOnly()) throw new FieldError('Only the device in control can end a recording.')
        if (['still', 'paused'].includes(task)) return statusSnapshot()
      }
    }
    if (launching) requestStop()
    if (launching || !active() || robotOnly()) {
      // Still send cancel to robot just in case operator wants to clear a stray controller task
      if (nav) settle(await halt(), STILL_WALKING)
      return statusSnapshot()
    }
    requestStop()
    run.status = 'stopping'
    run.pointStatus = isManual(run) ? '' : 'cancelling'
    // A recording without a route ends without a word to the robot, unless it walks or an earlier stop is still open
    const walks = stray
    const tell = !!nav && (!isManual(run) || !!run.unconfirmed || walks)
    stopped = tell ? halt() : Promise.resolve(true)
    pushLog(inControl ? 'Stop requested.' : 'Stop requested on a device that was not in control.')
    const halted = await stopped
    activeAbort?.abort()
    await motion
    if (!halted) {
      if (walking || (walks && !run.unconfirmed)) warn(STILL_WALKING)
    } else if (tell) confirmed()
    return statusSnapshot()
  }

  // Ends a recording while the robot walks for somebody else, such as a route on the controller, and lets it walk
  async function endRecording() {
    if (launching || !active() || !isManual(run))
      throw new FieldError('No recording without a route is going on.')
    stopRequested = true
    run.status = 'stopping'
    run.pointStatus = ''
    stopped = Promise.resolve(true)
    pushLog('Only the recording was stopped.')
    activeAbort?.abort()
    await motion
    return statusSnapshot()
  }

  async function emergencyStop() {
    pass = null
    stopRequested = true
    // Nothing comes before this, not even saving the run
    const sent = nav
      ? nav.softStop().catch(() => null)
      : Promise.resolve({ ok: true, cancelled: true })
    question?.abort()
    const dropped = async () => {
      const answer = await sent
      return !!answer?.ok && !!answer.cancelled && (!nav || (await atRest(true)))
    }
    if (launching || !active()) {
      const answer = await sent
      if (!launching && !answer?.ok) throw new FieldError(NO_SOFT_STOP)
      if ((await dropped()) && !launching && !active()) confirmed()
      return statusSnapshot()
    }
    run.parts.at(-1).softStop = true
    run.status = 'stopping'
    run.pointStatus = 'soft stop'
    pushLog('Soft Emergency Stop requested.')
    // Without a point on its way, the robot has nothing to drop
    const open = walking || !!run.unconfirmed || stray
    stopped = open ? dropped() : sent.then((answer) => !!answer?.ok)
    const answer = await sent
    const halted = await stopped
    const text = halted
      ? ''
      : !open
        ? NO_SOFT_STOP
        : !answer?.ok
          ? MAY_LIE_DOWN
          : answer.cancelled
            ? STILL_WALKING
            : KEEPS_ROUTE
    activeAbort?.abort()
    await motion
    if (text) warn(text)
    else if (open) confirmed()
    return statusSnapshot()
  }

  // Clears a finished run from the screen, or ends an unfinished one. The record stays.
  async function clearHistory() {
    if (active()) throw new FieldError('Stop the active run first.')
    if (saving) throw new FieldError('Still saving the last recordings. Try again in a moment.')
    if (run.runId) {
      await saveRecordings(run)
      if (isManual(run) && run.parts.length) run.status = 'completed'
      run.closed = true
      persistRun()
    }
    run = blank()
    return statusSnapshot()
  }

  function statusSnapshot() {
    const spans = run.parts.length ? run.parts : run.startedAt ? [run] : []
    const elapsed = spans.reduce((t, p) => t + (p.endedAt || Date.now()) - p.startedAt, 0)
    const shown = {
      ...run,
      log: run.log.slice(-30),
      elapsedSec: Math.max(0, Math.floor(elapsed / 1000)),
      canContinue: canContinue(run),
      live: active() ? live : [],
    }
    // Polled every second or so. The full record has its own request.
    delete shown.route
    delete shown.visits
    return {
      rev: revision(),
      run: shown,
      pose: shownPose(),
      active: active(),
      launching,
      stray: stray && !onRoute(),
      saving: !!saving,
      unsaved,
    }
  }

  async function overview() {
    const [mapInfo, recorder] = await Promise.all([currentMapInfo(), recorders(), pollPoseSafe()])
    return {
      practice,
      activeMap: mapInfo.active,
      place: placeOf(mapInfo.active),
      mapWarning: mapInfo.warning,
      resolution: mapInfo.resolution,
      origin: mapInfo.origin,
      routes: listRoutes(),
      recorders: recorder,
      ...statusSnapshot(),
    }
  }

  async function settled() {
    await motion
    await saving
  }

  // Before Field closes: without Field the robot would walk on to its point. A recording without a route is left alone.
  async function shutDown() {
    closing = true
    pass = null
    if (launching || (active() && !isManual(run))) {
      if (!launching) pushLog('Field is closing.')
      await stopRoute().catch(() => {})
      await settled()
    }
    watch?.close()
  }

  return {
    listRoutes,
    getRoute,
    saveRoute,
    deleteRoute,
    importSources,
    localize,
    ready,
    usePass,
    startRoute,
    startManual: (options) => recordRun(null, options),
    continueRun,
    mark,
    describeMark,
    removeMark,
    recorders,
    wakeX5() {
      if (!capture) throw new FieldError('Recording is not set up on this robot.')
      return { x5: capture.wakeX5() }
    },
    readX5() {
      if (!capture) throw new FieldError('Recording is not set up on this robot.')
      if (launching || active() || saving)
        throw new FieldError('Read the X5 battery and card before a run or after it.')
      return { x5: capture.readX5() }
    },
    x5Clips,
    previewContinue,
    previewStart,
    note,
    listRuns: () => store.list().map(summary),
    viewRun,
    runDetail,
    revision,
    stopRoute,
    emergencyStop,
    endRecording,
    clearHistory,
    statusSnapshot,
    overview,
    active,
    settled,
    shutDown,
  }
}
