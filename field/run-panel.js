import { panel, view, button, byId, body, el, line, zoomable, error } from './panel-view.js'
import { drawRouteOverlay } from './route-map.js'
import { viewRun } from './run-view.js'
import {
  fmtElapsed,
  getRouteApi,
  loadRouteGrid,
  poseSummary,
  postRouteApi,
  runStatusLabel,
} from './route-api.js'

const RUNNING = ['starting', 'running', 'stopping']
const FILE_STATE = {
  saved: 'Saved',
  recording: 'Recording',
  incomplete: 'Not closed properly',
  missing: 'No file found',
}
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

// Ticked recordings start before the robot moves and stop when the route ends.
export function recordChoice(recorders, previous) {
  const box = el('fieldset', '', 'record-choice')
  const items = [
    ...(recorders?.path ? [['path', 'Path']] : []),
    ...(recorders?.cameras || []).map((n) => [n, n === 'front' ? 'Front camera' : 'Rear camera']),
  ]
  const ticks = new Map()
  box.append(el('legend', items.length ? 'Record during this route' : 'No recorders available'))
  for (const [id, text] of items) {
    const label = el('label')
    const tick = el('input')
    tick.type = 'checkbox'
    tick.checked = !previous || (id === 'path' ? previous.path : previous.cameras.includes(id))
    ticks.set(id, tick)
    label.append(tick, text)
    box.append(label)
  }
  const on = (id) => !!ticks.get(id)?.checked
  return { box, value: () => ({ path: on('path'), cameras: ['front', 'rear'].filter(on) }) }
}

const progressText = (run) =>
  run.status === 'completed'
    ? `All ${run.total} points reached`
    : `${run.done} of ${run.total} points done`

export function runBanner(info, { parent, onOpenRoute, onRefresh }) {
  const { run, pose } = info
  if (!run || run.status === 'idle') return null
  const running = RUNNING.includes(run.status)
  const card = el('div', '', 'route-card ' + (running ? 'running' : run.status))
  card.append(el('span', runStatusLabel(run.status), 'route-pill'))
  card.append(el('h3', run.routeName || 'Active route'))
  if (run.total > 0)
    card.append(
      el(
        'p',
        (running
          ? `Point ${Math.min(run.total, Math.max(1, run.currentIndex + 1))} of ${run.total}` +
            (run.pointStatus ? ` · ${run.pointStatus}` : '')
          : progressText(run)) + ` · ${fmtElapsed(run.elapsedSec)}`,
      ),
    )
  if (pose)
    card.append(
      el(
        'small',
        pose.loc === 0
          ? `Robot localized · x ${pose.x.toFixed(2)} m, y ${pose.y.toFixed(2)} m`
          : 'Robot localization lost — check controller',
      ),
    )
  if (run.canContinue) card.append(el('p', `Stopped before finishing point ${run.done + 1}.`))
  if (run.lastError) card.append(el('p', run.lastError, 'caution'))
  if (info.unsaved)
    card.append(
      el('p', 'This run could not be saved. Check the free space on the robot.', 'caution'),
    )
  if (info.saving) card.append(el('p', 'Saving the recordings…'))
  const act = (text, op, cls, busyText) => {
    const b = button(
      text,
      async () => {
        b.disabled = true
        if (busyText) b.textContent = busyText
        try {
          await postRouteApi({ op })
        } catch (e) {
          error(e)
        }
        onRefresh()
      },
      cls,
    )
    return b
  }
  const actions = line()
  if (running) {
    actions.append(
      act('Stop route', 'stop', 'danger', 'Stopping…'),
      act('Soft E-stop', 'estop', 'remove'),
    )
    if (onOpenRoute && run.routeId)
      actions.append(button('Live map', () => onOpenRoute(run.routeId)))
  } else {
    if (run.canContinue)
      actions.append(button('Continue', () => continueRun(run.runId, parent), ''))
    if (onOpenRoute && run.routeId)
      actions.append(
        button(run.canContinue ? 'Start again' : 'Open route', () => onOpenRoute(run.routeId)),
      )
    const clear = act(run.canContinue ? 'End run' : 'Clear', 'clear', undefined, 'Ending…')
    clear.disabled = !!info.saving
    actions.append(clear)
  }
  card.append(actions)
  if (!running) {
    const more = line(button('Run details', () => runDetail(run.runId, parent)))
    if (run.parts.length) more.prepend(button('View run', () => viewRun(run.runId, parent)))
    card.append(more)
  }
  if (run.log?.length) {
    const box = el('div', '', 'route-log')
    for (const entry of [...run.log].reverse().slice(0, 8))
      box.append(el('div', new Date(entry.t).toLocaleTimeString() + ' · ' + entry.text))
    card.append(box)
  }
  return card
}

export function runsList(parent) {
  const here = () => runsList(parent)
  view('Runs', parent, async (token) => {
    const { runs } = await getRouteApi('runs')
    if (token !== panel.generation) return
    body.append(
      el(
        'p',
        'A run keeps the same record when the robot stops and continues, even on another day.',
      ),
    )
    const rows = el('div', '', 'rows')
    for (const run of runs) {
      const row = button('', () => runDetail(run.runId, here), 'item')
      row.append(
        el('strong', run.routeName),
        el(
          'small',
          [
            when(run.startedAt),
            run.closed && run.status !== 'completed' ? 'Ended early' : runStatusLabel(run.status),
            `${run.done} of ${run.total} points`,
            run.unsaved ? `${run.unsaved} of ${run.files} recordings need checking` : '',
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      )
      rows.append(line(row))
    }
    if (!runs.length) rows.append(el('p', 'No runs yet. Start a route to make the first one.'))
    body.append(rows)
  })
}

function runDetail(id, parent) {
  view('Run', parent, async (token) => {
    const info = await getRouteApi('resume', { id })
    if (token !== panel.generation) return
    const { run } = info
    body.append(
      el('h3', run.routeName),
      el('p', [when(run.startedAt), run.site, run.floor, run.map].filter(Boolean).join(' · ')),
      el(
        'p',
        (RUNNING.includes(run.status) ? 'Running now. ' : '') +
          (RUNNING.includes(run.status)
            ? `${run.done} of ${run.total} points done`
            : progressText(run)),
      ),
    )
    if (info.canContinue && !info.active)
      body.append(button('Continue', () => continueRun(id, () => runDetail(id, parent)), ''))
    if (run.route && run.parts.length)
      body.append(button('View run', () => viewRun(id, () => runDetail(id, parent))))
    const mapHost = el('div')
    body.append(mapHost)
    for (const part of run.parts) {
      const box = el('section', '', 'run-part')
      box.append(
        el('h3', run.parts.length > 1 ? `Part ${part.n}` : 'Recordings'),
        el(
          'p',
          `${when(part.startedAt)} · from point ${part.from + 1}` +
            (part.endedAt ? ` · ${fmtElapsed((part.endedAt - part.startedAt) / 1000)}` : ''),
        ),
      )
      if (part.reason) box.append(el('p', part.reason, 'caution'))
      if (part.problem) box.append(el('p', part.problem, 'caution'))
      for (const f of part.files) {
        const row = el('div', '', 'run-file ' + f.state)
        row.append(el('span', f.name), el('strong', FILE_STATE[f.state]))
        box.append(row)
      }
      if (!part.files.length) box.append(el('p', 'Nothing was recorded in this part.'))
      body.append(box)
    }
    if (!run.parts.length)
      body.append(
        el('p', 'This run was made by an earlier version, so its recordings are not linked.'),
      )
    if (!run.route) return
    const grid = await loadRouteGrid(run.map, token).catch(() => null)
    if (!grid || token !== panel.generation) return
    drawRouteOverlay(grid, run.route.points, { done: run.done })
    zoomable(grid.canvas, mapHost)
    mapHost.append(el('small', 'Green points are done.'))
  })
}

function continueRun(id, parent) {
  view('Continue run', parent, async (token) => {
    let info = await getRouteApi('resume', { id })
    if (token !== panel.generation) return
    const { run } = info
    const status = el('div')
    const mapHost = el('div')
    const record = recordChoice(info.recorders, run.parts.at(-1)?.record)
    const go = button('Continue run', start, '')
    const stop = button(
      'Stop robot',
      async () => {
        await postRouteApi({ op: 'stop' }).catch(error)
      },
      'danger',
    )
    body.append(status, mapHost, record.box, stop, go, button('Cancel', parent))
    const grid = await loadRouteGrid(run.map, token).catch(() => null)
    if (token !== panel.generation) return
    if (grid) zoomable(grid.canvas, mapHost)

    async function start() {
      if (panel.pending) return
      const { plan, mapWarning } = info
      panel.pending = true
      go.disabled = byId('dismiss').disabled = byId('up').disabled = true
      go.textContent = 'Continuing on robot…'
      try {
        await postRouteApi({
          op: 'continue',
          id,
          confirmed: true,
          acceptWarning: !!mapWarning,
          acceptOffRoute: !!plan?.offRoute,
          record: record.value(),
          version: panel.state?.version,
        })
        panel.notice = `Continuing “${run.routeName}”. The robot keeps going if this device disconnects.`
      } catch (e) {
        panel.notice = e.message
      } finally {
        panel.pending = false
        byId('dismiss').disabled = byId('up').disabled = false
        if (token === panel.generation) parent()
      }
    }

    function draw() {
      const { plan, pose } = info
      const ps = poseSummary(pose)
      const last = run.parts.at(-1)
      const blocked = !info.canContinue
        ? 'This run has nothing left to continue.'
        : info.active
          ? 'A route is currently running.'
          : info.saving
            ? 'Saving the last recordings.'
            : info.activeMap !== run.map
              ? `Load map “${run.map}” in Files first (active: ${info.activeMap || 'none'}).`
              : !ps.ok
                ? 'Set the robot’s position on the route’s screen first.'
                : info.moving
                  ? 'The robot is still moving to a point. Wait for it to arrive or stop it.'
                  : ''
      const warnings = [
        new Date(last.startedAt).toDateString() !== new Date().toDateString() &&
          'This run is from another day. Check that the area has not changed.',
        last.softStop &&
          'The Soft E-stop was used. Stand the robot up with the controller before continuing.',
        plan?.offRoute &&
          `The robot is ${plan.away.toFixed(1)} m from the unfinished part of the route. Going straight back could hit an obstacle. Drive it closer with the controller, or continue if the way is clear.`,
        info.mapWarning &&
          info.mapWarning + ' The robot will move by itself and could leave the planned path.',
      ].filter(Boolean)
      const nodes = [
        el('div', ps.text, 'loc-bar ' + (ps.ok ? 'ok' : 'lost')),
        el('h3', run.routeName),
        el('p', `${progressText(run)}. ${run.lastError}`),
      ]
      if (plan && !blocked)
        nodes.push(
          el(
            'p',
            (plan.via
              ? `The robot returns to the route ${plan.away.toFixed(1)} m away, then goes to point ${plan.next + 1}.`
              : `The robot goes to point ${plan.next + 1}.`) +
              ' Confirm the way is clear and keep the physical E-stop ready.',
          ),
        )
      for (const text of [blocked, ...warnings].filter(Boolean))
        nodes.push(el('p', text, 'caution'))
      status.replaceChildren(...nodes)
      go.disabled = !!blocked
      go.textContent = warnings.length ? 'Continue anyway' : 'Continue run'
      stop.hidden = !info.moving || info.active
      if (grid)
        drawRouteOverlay(grid, run.route.points, {
          pose,
          done: run.done,
          back: blocked ? null : plan?.via || run.route.points[plan?.next],
        })
    }

    async function tick() {
      if (token !== panel.generation) return
      if (!panel.pending) {
        try {
          info = await getRouteApi('resume', { id })
          if (token !== panel.generation || panel.pending) return
          draw()
        } catch (e) {
          if (token === panel.generation) error(e)
        }
      }
      if (token === panel.generation) panel.timer = setTimeout(tick, 1500)
    }
    draw()
    panel.timer = setTimeout(tick, 1500)
  })
}
