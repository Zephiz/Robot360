import { panel, gridImage } from './panel-view.js'
import { routeGrid } from './route-map.js'

const routeUrl = (op = 'overview', extra = {}) => '/routes?' + new URLSearchParams({ op, ...extra })
// The run as the screens last read it. The robot refuses to start, continue or finish anything on an older one.
let rev
function remember(data) {
  if (data.rev !== undefined) rev = data.rev
  return data
}
export async function getRouteApi(op = 'overview', extra = {}) {
  const r = await fetch(routeUrl(op, extra), { cache: 'no-store', signal: panel.abort.signal })
  if (!r.ok) throw Error((await r.json()).error || 'Could not load routes.')
  return op === 'grid' ? r : remember(await r.json())
}
export async function postRouteApi(payload) {
  const r = await fetch('/routes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
    body: JSON.stringify({ rev, ...payload }),
  })
  const data = await r.json()
  if (!r.ok) throw Error(data.error || 'Route action failed.')
  if (data.rev !== undefined) window.dispatchEvent(new Event('field-run-changed'))
  return remember(data)
}
export const fmtElapsed = (sec) => {
  const s = Math.max(0, Math.floor(Number(sec) || 0))
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
}
export const routeLengthM = (pts) => {
  let d = 0
  for (let i = 1; i < pts.length; i++)
    d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
  return d
}
export const kindLabel = (pt) => {
  if (pt.kind === 3) return 'Charge'
  if (pt.kind === 1) return pt.dwellSec ? `Stop ${pt.dwellSec}s` : 'Stop'
  return 'Pass'
}
export const runStatusLabel = (st) =>
  ({
    starting: 'Starting',
    running: 'Running onboard',
    stopping: 'Stopping',
    completed: 'Completed',
    stopped: 'Stopped',
    failed: 'Failed',
    interrupted: 'Interrupted',
  })[st] || st

export async function loadRouteGrid(mapName, run) {
  const r = await getRouteApi('grid', { map: mapName })
  const data = new Uint8Array(await r.arrayBuffer())
  if (run !== panel.generation) return null
  return routeGrid(r.headers, gridImage(r, data))
}
export function poseSummary(pose) {
  if (!pose) return { ok: false, text: 'Waiting for robot pose…' }
  if (pose.reloc === 0) return { ok: false, text: 'Relocalizing on map…' }
  if (pose.loc === 0) {
    const pct = Number.isFinite(pose.conf) ? ` · ${Math.round(pose.conf * 100)}%` : ''
    return { ok: true, text: `Localized${pct}` }
  }
  return { ok: false, text: 'Localization lost' }
}
