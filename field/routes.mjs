// Persistent route definitions and onboard autonomous route runner for Robot360 Field.
// Once started, the runner drives waypoint-by-waypoint on the robot host independent of browser connections.
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { activeMap, catalog, FieldError, mapTrace, roots, trace } from './storage.mjs'
import { GAIT, NAV_MODE, POINT_KIND, SPEED } from './nav.mjs'

export const PRACTICE_MAP = 'example-practice'
export const PRACTICE_META = {
  resolution: 0.05,
  origin: [-4.2, -3.0, 0],
  warning: '',
}

const MAX_POINTS = 64
const MAX_ROUTES = 100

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

function writeAtomic(file, data) {
  const temp = file + '.' + randomUUID()
  writeFileSync(temp, JSON.stringify(data, null, 2), { flag: 'wx', mode: 0o600, flush: true })
  renameSync(temp, file)
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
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
  practice = false,
  pollMs = 1000,
} = {}) {
  const routesDir = configDir ? join(configDir, 'routes') : null
  const runFile = configDir ? join(configDir, 'route-run.json') : null
  if (routesDir) mkdirSync(routesDir, { mode: 0o700, recursive: true })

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

  let run = {
    runId: null,
    routeId: null,
    routeName: '',
    map: '',
    status: 'idle', // idle | starting | running | stopping | completed | stopped | failed | interrupted
    currentIndex: -1,
    total: 0,
    pointStatus: '',
    startedAt: 0,
    endedAt: 0,
    lastError: '',
    log: [],
  }
  let lastPose = null
  let activeAbort = null
  let stopRequested = false
  let loopPromise = null

  // Recover journal safely on boot: NEVER auto-resume robot motion after a host restart!
  if (runFile && existsSync(runFile)) {
    const saved = readJson(runFile)
    if (saved && typeof saved === 'object') {
      if (['starting', 'running', 'stopping'].includes(saved.status)) {
        run = {
          ...saved,
          status: 'interrupted',
          endedAt: Date.now(),
          lastError:
            'Field restarted while a route was active. Check the robot before starting again.',
        }
        writeAtomic(runFile, run)
      } else {
        run = { ...run, ...saved }
      }
    }
  }

  function persistRun() {
    if (runFile) {
      try {
        writeAtomic(runFile, run)
      } catch {
        /* best effort journal */
      }
    }
  }

  function pushLog(text) {
    const entry = { t: Date.now(), text }
    run.log = [...run.log.slice(-29), entry]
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
    return ['starting', 'running', 'stopping'].includes(run.status)
  }

  async function pollPoseSafe() {
    if (!nav) return lastPose
    try {
      lastPose = await nav.queryPose(1000)
    } catch {
      /* keep lastPose if robot did not answer this tick */
    }
    return lastPose
  }

  async function waitDwell(seconds, signal) {
    if (!(seconds > 0)) return
    const until = Date.now() + seconds * 1000
    while (Date.now() < until) {
      if (signal.aborted || stopRequested) return
      const left = Math.min(250, until - Date.now())
      await delay(left).catch(() => {})
    }
  }

  async function executeLoop(route, abort) {
    const poller = setInterval(() => {
      pollPoseSafe().catch(() => {})
    }, pollMs)
    poller.unref?.()
    try {
      for (let i = 0; i < route.points.length; i++) {
        if (stopRequested || abort.signal.aborted) break
        const pt = route.points[i]
        const taskPt = {
          ...route.defaults,
          ...pt,
          dwellSec: pt.dwellSec || (pt.kind === POINT_KIND.TASK ? route.defaults.dwellSec : 0),
        }
        run.status = 'running'
        run.currentIndex = i
        run.pointStatus = 'navigating'
        pushLog(
          `Heading to point ${i + 1} of ${route.points.length}${pt.label ? ' (' + pt.label + ')' : ''}`,
        )
        persistRun()

        let res
        try {
          res = await nav.issuePoint(taskPt, i + 1, { signal: abort.signal })
        } catch (err) {
          if (err?.aborted || stopRequested) {
            run.status = 'stopped'
            run.pointStatus = 'cancelled'
            run.endedAt = Date.now()
            pushLog(`Stopped during point ${i + 1}`)
            persistRun()
            return
          }
          run.status = 'failed'
          run.pointStatus = 'error'
          run.endedAt = Date.now()
          run.lastError = `Point ${i + 1}: ${err.message}`
          pushLog(run.lastError)
          persistRun()
          return
        }

        await pollPoseSafe()

        if (stopRequested || res.cancelled) {
          run.status = 'stopped'
          run.pointStatus = 'cancelled'
          run.endedAt = Date.now()
          pushLog(`Cancelled at point ${i + 1}`)
          persistRun()
          return
        }
        if (!res.ok) {
          run.status = 'failed'
          run.pointStatus = 'error'
          run.endedAt = Date.now()
          run.lastError = `Point ${i + 1} failed: ${res.errorName}${res.error ? ' (' + res.error + ')' : ''}`
          pushLog(run.lastError)
          persistRun()
          return
        }

        pushLog(`Reached point ${i + 1} of ${route.points.length}`)
        if (taskPt.dwellSec > 0 && i < route.points.length - 1) {
          run.pointStatus = `waiting ${taskPt.dwellSec}s`
          persistRun()
          await waitDwell(taskPt.dwellSec, abort.signal)
          if (stopRequested || abort.signal.aborted) {
            run.status = 'stopped'
            run.pointStatus = 'cancelled'
            run.endedAt = Date.now()
            pushLog(`Stopped while waiting at point ${i + 1}`)
            persistRun()
            return
          }
        }
      }

      if (stopRequested || abort.signal.aborted) {
        run.status = 'stopped'
        run.pointStatus = 'cancelled'
        run.endedAt = Date.now()
        pushLog('Route stopped.')
      } else {
        run.status = 'completed'
        run.pointStatus = 'done'
        run.endedAt = Date.now()
        pushLog(`Route complete (${route.points.length} of ${route.points.length} points reached).`)
      }
      persistRun()
    } finally {
      clearInterval(poller)
      if (activeAbort === abort) activeAbort = null
      loopPromise = null
    }
  }

  async function localize({ x, y, z = 0, yaw = 0 } = {}) {
    if (!nav || typeof nav.initLocation !== 'function') {
      throw new FieldError('Navigation client is not configured on this host.')
    }
    if (active()) throw new FieldError('Stop the active route before relocalizing.')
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

  async function startRoute(id, { confirmed, acceptWarning } = {}) {
    if (confirmed !== true) throw new FieldError('Confirm before starting robot movement.')
    if (!nav) throw new FieldError('Navigation client is not configured on this host.')
    if (active()) throw new FieldError('A route is already running. Stop it first.')
    const phase = field?.state().phase || 'idle'
    if (!['idle', 'connected', 'finished'].includes(phase)) {
      throw new FieldError('Finish mapping before starting a route.')
    }
    const route = getRoute(id)
    if (!route) throw new FieldError('Route not found.')

    const mapInfo = await currentMapInfo()
    if (!mapInfo.active) {
      throw new FieldError('No active map found on the robot. Load a map first.')
    }
    // The operator decides, but only after seeing the warning on the confirmation screen.
    if (mapInfo.warning && acceptWarning !== true) {
      throw new FieldError('Review the map warning before starting: ' + mapInfo.warning)
    }
    if (route.map !== mapInfo.active) {
      throw new FieldError(
        `This route belongs to "${route.map}", but the active map is "${mapInfo.active}". Load the matching map first.`,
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

    // Switch robot to Navigation Mode (1101/5 Mode=1)
    await nav.setNavigationMode(1500)

    stopRequested = false
    const abort = new AbortController()
    activeAbort = abort
    run = {
      runId: randomUUID(),
      routeId: route.id,
      routeName: route.name,
      map: route.map,
      status: 'starting',
      currentIndex: 0,
      total: route.points.length,
      pointStatus: 'starting',
      startedAt: Date.now(),
      endedAt: 0,
      lastError: '',
      log: [
        { t: Date.now(), text: `Started route "${route.name}" (${route.points.length} points)` },
        ...(mapInfo.warning
          ? [{ t: Date.now(), text: 'Started with a map warning: ' + mapInfo.warning }]
          : []),
      ],
    }
    persistRun()

    // Detach execution from HTTP request so robot continues moving even if browser disconnects!
    loopPromise = executeLoop(route, abort)
    return statusSnapshot()
  }

  async function stopRoute() {
    if (!active()) {
      // Still send cancel to robot just in case operator wants to clear a stray controller task
      if (nav) await nav.cancelTask(1500).catch(() => {})
      return statusSnapshot()
    }
    stopRequested = true
    run.status = 'stopping'
    run.pointStatus = 'cancelling'
    pushLog('Stop requested — cancelling navigation task.')
    persistRun()
    if (nav) await nav.cancelTask(2500).catch(() => {})
    activeAbort?.abort()
    if (loopPromise) await loopPromise.catch(() => {})
    return statusSnapshot()
  }

  async function emergencyStop() {
    stopRequested = true
    run.status = 'stopping'
    run.pointStatus = 'soft stop'
    pushLog('Soft Emergency Stop requested.')
    persistRun()
    if (nav) await nav.softStop(2000).catch(() => {})
    activeAbort?.abort()
    if (loopPromise) await loopPromise.catch(() => {})
    if (run.status === 'stopping') {
      run.status = 'stopped'
      run.endedAt = Date.now()
      persistRun()
    }
    return statusSnapshot()
  }

  function clearHistory() {
    if (active()) throw new FieldError('Stop the active route first.')
    run = {
      runId: null,
      routeId: null,
      routeName: '',
      map: '',
      status: 'idle',
      currentIndex: -1,
      total: 0,
      pointStatus: '',
      startedAt: 0,
      endedAt: 0,
      lastError: '',
      log: [],
    }
    persistRun()
    return statusSnapshot()
  }

  function statusSnapshot() {
    const elapsedSec = run.startedAt
      ? Math.max(0, Math.floor(((run.endedAt || Date.now()) - run.startedAt) / 1000))
      : 0
    return {
      run: { ...run, elapsedSec },
      pose: lastPose,
      active: active(),
    }
  }

  async function overview() {
    const [mapInfo, pose] = await Promise.all([currentMapInfo(), pollPoseSafe()])
    return {
      practice,
      activeMap: mapInfo.active,
      mapWarning: mapInfo.warning,
      resolution: mapInfo.resolution,
      origin: mapInfo.origin,
      routes: listRoutes(),
      ...statusSnapshot(),
      pose,
    }
  }

  async function settled() {
    if (loopPromise) await loopPromise.catch(() => {})
  }

  return {
    listRoutes,
    getRoute,
    saveRoute,
    deleteRoute,
    importSources,
    localize,
    startRoute,
    stopRoute,
    emergencyStop,
    clearHistory,
    statusSnapshot,
    overview,
    active,
    settled,
  }
}
