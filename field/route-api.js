import { panel, gridImage } from './panel-view.js'
import { routeGrid } from './route-map.js'

const routeUrl = (op = 'overview', extra = {}) => '/routes?' + new URLSearchParams({ op, ...extra })
// The run as the screens last read it. The robot refuses to start, continue or finish anything on an older one.
let rev
function remember(data) {
  if (data.rev !== undefined) rev = data.rev
  return data
}
export async function getRouteApi(op = 'overview', extra = {}, signal = panel.abort.signal) {
  const r = await fetch(routeUrl(op, extra), { cache: 'no-store', signal })
  if (!r.ok) throw Error((await r.json()).error || 'Could not load routes.')
  return op === 'grid' ? r : remember(await r.json())
}
export async function postRouteApi(payload, signal) {
  const r = await fetch('/routes', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
    body: JSON.stringify({ rev, ...payload }),
  })
  const data = await r.json()
  if (!r.ok) {
    const { error = 'Route action failed.', late, open } = data
    throw Object.assign(Error(error), { answered: true, status: r.status, late, open })
  }
  if (data.rev !== undefined) window.dispatchEvent(new Event('field-run-changed'))
  return remember(data)
}
// Gives up after a while, or when `cancelled` aborts.
export async function within(ms, ask, cancelled) {
  const abort = new AbortController()
  const stop = () => abort.abort()
  const timer = setTimeout(stop, ms)
  cancelled?.addEventListener('abort', stop)
  if (cancelled?.aborted) stop()
  try {
    return await ask(abort.signal)
  } finally {
    clearTimeout(timer)
    cancelled?.removeEventListener('abort', stop)
  }
}

const RESEND_MS = 4000
const SOFT_MS = 5000
const stopWaiting = (text) => {
  for (const box of document.querySelectorAll('.stop-waiting')) {
    // The same words again would be read out again
    if (box.firstElementChild.textContent !== text) box.firstElementChild.textContent = text
    box.hidden = !text
  }
}
let sending = null
// Sends a stop again and again until the robot answers, also after this screen is closed or the connection was away.
// `onSilence` runs once when no answer has come. A late Soft E-stop could drop the robot while someone drives it, so
// after a few seconds it goes on as a normal stop. Returns null when a newer stop took over.
export async function sendStop(op, { mayWalk = () => true, onSilence } = {}) {
  const own = (sending = {})
  // The time of day can jump while the stop waits, and the other clock can stand still while the phone sleeps. Too
  // small an age only stops the robot. Too small a time for the Soft E-stop could drop it, so that takes the longer one.
  const began = performance.now()
  const beganAt = Date.now()
  const age = () => Math.round(performance.now() - began)
  let telling
  const tell = () => {
    if (sending !== own) return
    stopWaiting(
      'No answer yet. The robot may not have received the stop. Field keeps sending it.' +
        (mayWalk() ? ' To stop the robot now, use the controller or the physical E-stop.' : ''),
    )
  }
  const silence = setTimeout(() => {
    if (sending !== own) return
    tell()
    // Field can learn meanwhile that the robot walks
    telling = setInterval(tell, 500)
    onSilence?.()
  }, 3000)
  try {
    for (;;) {
      const now = Math.max(age(), Date.now() - beganAt) < SOFT_MS ? op : 'stop'
      // The live view lets go of the connection, so that no try waits behind a picture
      globalThis.dispatchEvent?.(new Event('robot360-stop'))
      try {
        const payload = { op: now, age: age() }
        return await within(RESEND_MS, (signal) => postRouteApi(payload, signal))
      } catch (e) {
        if (sending !== own) return null
        if (e.answered) throw e
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (sending !== own) return null
    }
  } finally {
    clearTimeout(silence)
    clearInterval(telling)
    if (sending === own) {
      sending = null
      stopWaiting('')
    }
  }
}

// Starts a route in two steps. The robot takes the start only within 5 seconds of its answer to the first step, so a
// start that the network holds back cannot move the robot later. An error with `lost` means that nobody knows yet.
export async function startMotion(payload, cancelled) {
  let ready
  try {
    ready = await within(4000, (signal) => postRouteApi({ op: 'ready' }, signal), cancelled)
  } catch (e) {
    if (e.answered) throw e
    throw Error(
      cancelled.aborted
        ? 'Cancelled. The robot was not started.'
        : 'No answer from the robot. Check the connection and try again.',
      { cause: e },
    )
  }
  try {
    const start = { ...payload, pass: ready.pass }
    return await within(6000, (signal) => postRouteApi(start, signal), cancelled)
  } catch (e) {
    throw e.answered ? e : Object.assign(e, { lost: true })
  }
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
// The robot says where it is twice a second. Without an answer for longer than this, the position is old.
export const STALE_S = 5
const span = (s) => (s < 120 ? `${s} s` : `${Math.round(s / 60)} min`)
export function poseSummary(pose) {
  if (!pose) return { ok: false, text: 'Waiting for robot pose…' }
  if (pose.age > STALE_S)
    return { ok: false, silent: true, text: `No answer from the robot for ${span(pose.age)}` }
  if (pose.reloc === 0) return { ok: false, text: 'Relocalizing on map…' }
  if (pose.loc === 0) {
    const pct = Number.isFinite(pose.conf) ? ` · ${Math.round(pose.conf * 100)}%` : ''
    return { ok: true, text: `Localized${pct}` }
  }
  return { ok: false, text: 'Localization lost' }
}
