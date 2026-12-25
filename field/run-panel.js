import {
  panel,
  view,
  button,
  control,
  watching,
  byId,
  body,
  el,
  line,
  zoomable,
  error,
  steady,
} from './panel-view.js'
import { drawMarks, drawRouteOverlay } from './route-map.js'
import { changeWaiting, waitingMarks } from './marks.js'
import { viewRun } from './run-view.js'
import { showRefused } from './stop-button.js'
import {
  fmtElapsed,
  getRouteApi,
  loadRouteGrid,
  poseSummary,
  postRouteApi,
  runStatusLabel,
  sendStop,
  startMotion,
  within,
} from './route-api.js'

const RUNNING = ['starting', 'running', 'stopping']
const FILE_STATE = {
  saved: 'Saved',
  recording: 'Recording',
  incomplete: 'Not closed properly',
  missing: 'No file found',
  oncamera: 'On the X5 card',
  oncard: 'Checked on the X5 card',
  notoncard: 'Not found on the X5 card',
  unconfirmed: 'Check the X5',
}
export const RECORDER = {
  path: 'Path',
  front: 'Front camera',
  rear: 'Rear camera',
  x5: 'X5 360° camera',
}
const USE_CONTROLLER = 'To stop it now, use the controller or the physical E-stop.'
const isManual = (run) => run.kind === 'manual'
const runLabel = (run) =>
  run.unconfirmed
    ? 'Stop not confirmed'
    : isManual(run) && run.status === 'running'
      ? 'Recording'
      : runStatusLabel(run.status)
const gib = (n) => (n / 2 ** 30).toFixed(n < 10 * 2 ** 30 ? 1 : 0) + ' GiB'
const SPARE = 2 ** 30 // The robot stops its cameras at this much free space.
const clockTime = (t) => new Date(t).toLocaleTimeString()
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

// On the robot's own addresses, Field does not depend on the office Wi-Fi that the battery check interrupts.
const onRobotNetwork = location.hostname.startsWith('10.21.')

export function x5Text(x5) {
  if (x5.waking) return 'Waking up. This can take over a minute.'
  if (x5.contact === null) return 'Checking…'
  if (x5.reading)
    return (
      'Reading battery and card. ' +
      (onRobotNetwork ? 'This can take a minute.' : 'Field may drop out for up to a minute.')
    )
  if (!x5.contact) return ['Unavailable.', x5.problem].filter(Boolean).join(' ')
  if (x5.recording) return 'Already recording. Stop it on the camera first.'
  const { details } = x5
  if (details?.problem && details.battery === null) return details.problem
  const battery = x5.battery ?? details?.battery ?? null
  if (battery === null && !details && x5.canRead)
    return onRobotNetwork
      ? 'Connected · battery not read yet'
      : 'Connected. Check battery drops the office Wi-Fi for up to a minute.'
  return [
    battery === null ? 'Connected · battery unknown' : `Battery ${battery}%`,
    details?.free == null ? '' : cardText(details),
    details?.card && details.card !== 'pass' ? `card: ${details.card}` : '',
    details?.at ? readAt(details) : '',
    details?.problem,
  ]
    .filter(Boolean)
    .join(' · ')
}
// A reading can be from yesterday, or from before the last recording
function readAt({ at, outdated }) {
  const today = new Date(at).toDateString() === new Date().toDateString()
  return `read ${today ? 'at ' + hourMinute(at) : when(at)}${outdated ? ', before the last recording' : ''}`
}
const cardText = ({ free, total }) =>
  Math.round(free / 1e9) + (total ? ` of ${Math.round(total / 1e9)}` : '') + ' GB free'
const hourMinute = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const LOW_BATTERY = 25
const SHORT_MINUTES = 15
const X5_MAX_RATE = 180e6 / 8 // bytes per second at the X5's highest video quality
const CARD_PROBLEM = {
  noCard: 'The X5 has no card.',
  noSpace: 'The X5 card is full.',
  invalidFormat: 'The X5 cannot use its card. Format it on the camera.',
  writeProtect: 'The X5 card is write-protected.',
  otherError: 'The X5 reports a card problem.',
}

// Recording time left on the X5 card. Without an earlier recording to go by, it assumes the highest quality.
function x5Minutes({ free, outdated }, rate) {
  if (free === null || outdated) return null
  return { least: !rate, minutes: Math.floor(free / (rate || X5_MAX_RATE) / 60) }
}
const minutesText = (n) => (n >= 120 ? Math.floor(n / 60) + ' hours' : n + ' minutes')

// What could end the X5 recording early. It warns and never blocks.
function x5Warnings(x5, rate) {
  const { details } = x5
  const battery = x5.battery ?? details?.battery ?? null
  const time = details && x5Minutes(details, rate)
  return [
    battery !== null && battery < LOW_BATTERY ? `The X5 battery is at ${battery}%.` : '',
    CARD_PROBLEM[details?.card] || '',
    time && time.minutes < SHORT_MINUTES && details.card !== 'noSpace'
      ? `The X5 card has room for ${time.least ? 'at least' : 'about'} ${time.minutes} minutes.`
      : '',
  ].filter(Boolean)
}
function x5SpaceText(x5, rate) {
  const time = x5?.details && x5Minutes(x5.details, rate)
  return time
    ? `X5 card: ${time.least ? 'at least' : 'about'} ${minutesText(time.minutes)} of recording`
    : ''
}

// Free space on the robot. The time comes from earlier recordings, so it is left out until there are some.
function spaceText(recorders, choice) {
  if (!recorders?.free) return ''
  const used = [...(choice.path ? ['path'] : []), ...choice.cameras].map(
    (id) => recorders.rates[id],
  )
  const rate = used.reduce((sum, r) => sum + r, 0)
  const minutes = Math.floor(Math.max(0, recorders.free - SPARE) / rate / 60)
  const time = rate > 0 ? ` · about ${minutesText(minutes)} of recording` : ''
  return `${gib(recorders.free)} free on the robot${time}`
}

// Ticked recordings start before the robot moves and stop when the route ends.
export function recordChoice(recorders, previous) {
  const box = el('fieldset', '', 'record-choice')
  const items = [
    ...(recorders?.x5 ? [['x5', RECORDER.x5]] : []),
    ...(recorders?.path ? [['path', 'Path']] : []),
    ...(recorders?.cameras || []).map((n) => [n, RECORDER[n]]),
  ]
  const ticks = new Map()
  const camera = el('small')
  const askX5 = (text, op) => {
    const b = button(text, async (event) => {
      event.preventDefault() // the button sits inside the X5 label
      try {
        const { x5 } = await postRouteApi({ op })
        update({ ...recorders, x5 })
      } catch (e) {
        error(e)
      }
    })
    b.hidden = true
    return b
  }
  const wake = askX5('Wake X5', 'wakeX5')
  const read = askX5('Check battery', 'readX5')
  const space = el('p')
  const card = el('p')
  const warning = el('p', '', 'caution')
  box.append(el('legend', items.length ? 'Record' : 'No recorders available'))
  for (const [id, text] of items) {
    const label = el('label')
    const tick = el('input')
    tick.type = 'checkbox'
    tick.checked = !previous || (previous[id] ?? previous.cameras.includes(id))
    tick.onchange = () => update(recorders)
    ticks.set(id, tick)
    const words = el('span', text)
    if (id === 'x5') words.append(camera)
    label.append(tick, words)
    if (id === 'x5') label.append(wake, read)
    box.append(label)
  }
  box.append(space, card, warning)
  const on = (id) => !!ticks.get(id)?.checked
  const value = () => ({
    path: on('path'),
    cameras: ['front', 'rear'].filter(on),
    ...(recorders?.x5 ? { x5: on('x5') } : {}),
  })
  function update(now) {
    if (now) recorders = now
    const x5 = recorders?.x5
    if (x5) camera.textContent = x5Text(x5)
    wake.hidden = !x5?.canWake || x5.waking || x5.reading || x5.contact !== false
    read.hidden = !x5?.canRead || x5.reading || !x5.contact || x5.recording !== false
    space.textContent = spaceText(recorders, value())
    space.hidden = !space.textContent
    const used = x5 && on('x5')
    card.textContent = used ? x5SpaceText(x5, recorders.rates.x5) : ''
    card.hidden = !card.textContent
    warning.textContent = used ? x5Warnings(x5, recorders.rates.x5).join(' ') : ''
    warning.hidden = !warning.textContent
  }
  update(recorders)
  return { box, value, update }
}

// Whether the AI may slow the robot down. Off until a person ticks it, at every start and every continue.
export function aiChoice(first) {
  const box = el('fieldset', '', 'record-choice')
  const label = el('label')
  const tick = el('input')
  tick.type = 'checkbox'
  const words = el(
    'span',
    'The AI may slow the robot. I checked: there are no steps on this route.',
  )
  const more = el('small')
  words.append(more)
  label.append(tick, words)
  box.append(el('legend', 'AI'), label)
  // A tap that was meant for something else must not tick it
  const block = steady(tick)
  function update(ai) {
    box.hidden = !ai
    if (!ai) return
    block(!!ai.off)
    if (ai.off) tick.checked = false
    more.textContent =
      ai.off ||
      `It slows the robot only at a point. The longest stretch without one is ${ai.longest} m.`
  }
  update(first)
  return { box, value: () => tick.checked, update }
}

const progressText = (run) =>
  run.status === 'completed'
    ? `All ${run.total} points reached`
    : `${run.done} of ${run.total} points done`

// A run with an open stop ends only after a look at the robot. Holds the run for which that question is open.
let looked = ''
const LOOKED = 'I checked: the robot stands still'

export function runBanner(info, { parent, onOpenRoute, onRefresh, onLive }) {
  const { run, pose } = info
  if (!run || run.status === 'idle') return null
  const running = RUNNING.includes(run.status)
  const card = el('div', '', 'route-card ' + (running ? 'running' : run.status))
  if (run.unconfirmed) card.classList.add('unconfirmed')
  card.append(el('span', runLabel(run), 'route-pill'))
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
  else if (run.runId)
    card.append(
      el(
        'p',
        fmtElapsed(run.elapsedSec) +
          (run.pointStatus ? ` · ${run.pointStatus}` : '') +
          (run.marks?.length ? ` · ${run.marks.length} marked` : ''),
      ),
    )
  if (run.live?.length) {
    const rows = el('div', '', 'recorders')
    for (const r of run.live) {
      const row = el('div', '', r.ok ? 'on' : r.ok === false ? 'off' : '')
      const time = r.since && r.ok ? ' · ' + fmtElapsed((Date.now() - r.since) / 1000) : ''
      row.append(el('span', RECORDER[r.id]), el('strong', r.text + time))
      rows.append(row)
    }
    card.append(rows)
  }
  if (pose) {
    const { ok, silent, text } = poseSummary(pose)
    const at = `x ${pose.x.toFixed(2)} m, y ${pose.y.toFixed(2)} m`
    card.append(
      silent
        ? el('p', `${text}. It was last at ${at}.`, 'caution')
        : el('small', ok ? 'Robot localized · ' + at : text + '. Check the controller.'),
    )
  }
  if (run.canContinue && !isManual(run))
    card.append(
      el(
        'p',
        run.unconfirmed
          ? `Point ${run.done + 1} is not finished.`
          : `Stopped before finishing point ${run.done + 1}.`,
      ),
    )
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
        const again = () => {
          b.disabled = false
          b.textContent = text
        }
        b.disabled = true
        if (busyText) b.textContent = busyText
        try {
          if (op === 'estop') await sendStop(op, { onSilence: again })
          else {
            const answer = await postRouteApi({ op })
            if (op === 'clear') return await sayClosed(run, answer, parent)
          }
        } catch (e) {
          if (!showRefused(e)) error(e)
          again()
        }
        onRefresh()
      },
      cls,
    )
    return control(b)
  }
  const actions = line()
  if (running) {
    // The normal stop is at the top of every screen. In a manual run the operator already holds the controls
    if (!isManual(run)) actions.append(act('Soft E-stop', 'estop', 'remove'))
    // The robot walks for somebody else, and the Stop at the top would stop it too
    else if (info.stray)
      actions.append(act('Stop recording only', 'endRecording', undefined, 'Stopping…'))
    if (onLive) actions.append(button('Live view', onLive))
    if (onOpenRoute && run.routeId)
      actions.append(button('Live map', () => onOpenRoute(run.routeId)))
  } else {
    if (run.canContinue)
      actions.append(control(button('Continue', () => continueRun(run.runId, parent), '')))
    if (onOpenRoute && run.routeId)
      actions.append(
        button(run.canContinue && !watching() ? 'Start again' : 'Open route', () =>
          onOpenRoute(run.routeId),
        ),
      )
    const label =
      isManual(run) && run.canContinue ? 'Finish' : run.canContinue ? 'End run' : 'Clear'
    const open = run.unconfirmed && looked !== run.runId
    const clear = open
      ? control(
          button(label, () => {
            looked = run.runId
            const sure = act(LOOKED, 'clear', undefined, 'Ending…')
            sure.disabled = clear.disabled
            clear.replaceWith(sure)
          }),
        )
      : act(run.unconfirmed ? LOOKED : label, 'clear', undefined, 'Ending…')
    clear.disabled = !!info.saving
    actions.append(clear)
  }
  if (actions.childNodes.length) card.append(actions)
  // Below the buttons, because these lines come and go while somebody may want to stop the robot
  if (running && run.parts.at(-1)?.unwatched) card.append(el('p', noReports, 'caution'))
  const ai = running && run.parts.at(-1)?.ai
  if (ai)
    card.append(
      ai.silent
        ? el('p', 'The AI gave no good answer at the last point.', 'caution')
        : el('small', 'The AI may slow the robot at each point.'),
    )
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

// Tells the operator where the finished run went, and what is not right with it yet
async function sayClosed(run, { unsaved }, next) {
  const { runs } = await getRouteApi('runs').catch(() => ({ runs: [] }))
  const open = runs.find((r) => r.runId === run.runId)?.unsaved || 0
  const marks = waitingMarks(run.runId).length
  if (unsaved) panel.alarm = 'This run could not be saved. Check the free space on the robot.'
  else
    panel.notice = [
      `“${run.routeName}” is saved. You find it under Runs.`,
      open && `${open} of its recordings ${open === 1 ? 'needs' : 'need'} checking there.`,
      marks && marksText(marks),
    ]
      .filter(Boolean)
      .join(' ')
  next()
}
export const marksText = (n) =>
  `${n === 1 ? 'One mark waits' : n + ' marks wait'} on this device and ${n === 1 ? 'is' : 'are'} sent when the robot answers.`

// A new run never replaces an unfinished one, but two runs for one visit are easy to start by mistake.
// The operator decides. The robot itself has not said that it dropped its last point.
export const caution = (text) =>
  el('p', text, 'caution' + (text === notStopped ? ' unconfirmed' : ''))
export const notStopped =
  'The robot has not confirmed the last stop. Look at the robot and start only if it stands still.'

// What a start screen says about the robot itself: what Field cannot see, and how the latest route ended
export function robotWarnings({ robot }, run) {
  if (!robot) return []
  const { shows, endedBy } = robot
  const last = run?.parts.at(-1)
  // The run that is continued already says how it ended
  const said = !!endedBy && [last?.robotStop?.at, last?.endedAt].includes(endedBy.at)
  return [
    {
      silent: noReports,
      unknown:
        'The robot reports a state that Field does not know. Look at the robot and start only if it stands still.',
    }[shows],
    endedBy &&
      {
        stopped:
          (said ? '' : `The robot was stopped or lay down by itself, ${when(endedBy.at)}. `) +
          'Look at the robot and ask the person there before you start.',
        silent: said
          ? ''
          : `The last route ended because the robot sent no reports, ${when(endedBy.at)}. Look at the robot before you start.`,
        unwatched:
          'Field did not watch the robot for a while. Somebody may have stopped it. Look at the robot before you start.',
      }[endedBy.how],
  ].filter(Boolean)
}
const noReports =
  'The robot sends no reports, so Field does not see when somebody stops it at a point. Don’t use waiting times.'

// The same for a robot that gives no clear answer about its own task
export const notStill = (task) =>
  ({
    paused:
      'The robot has a paused task and could go on with it. End it on the controller, or start only if the robot stands still.',
    unknown:
      'The robot does not say whether it is still moving. Look at the robot and start only if it stands still.',
  })[task] || ''

export function unfinished(run, parent) {
  if (!run?.canContinue) return []
  return [
    el(
      'p',
      `“${run.routeName}” is not finished. Continue it to keep one run, or start a new one. The unfinished run stays under Runs.`,
      'caution',
    ),
    button('Continue the unfinished run', () => continueRun(run.runId, parent), ''),
  ].map(control)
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
            run.closed && !run.unconfirmed && run.status !== 'completed'
              ? 'Ended early'
              : runLabel(run),
            isManual(run) ? 'Without a route' : `${run.done} of ${run.total} points`,
            run.marks ? `${run.marks} marked` : '',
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

export function runDetail(id, parent) {
  view('Run', parent, async (token) => {
    const info = await getRouteApi('resume', { id })
    if (token !== panel.generation) return
    const { run } = info
    body.append(
      el('h3', run.routeName),
      el('p', [when(run.startedAt), run.site, run.floor, run.map].filter(Boolean).join(' · ')),
      el(
        'p',
        isManual(run)
          ? runLabel(run) + '. Driven with the controller.'
          : RUNNING.includes(run.status)
            ? `Running now. ${run.done} of ${run.total} points done`
            : progressText(run),
      ),
    )
    if (info.canContinue && !info.active)
      body.append(
        control(button('Continue', () => continueRun(id, () => runDetail(id, parent)), '')),
      )
    if (run.parts.length)
      body.append(button('View run', () => viewRun(id, () => runDetail(id, parent))))
    if (info.saving) {
      body.append(el('p', 'Saving the recordings. The list below is not final yet.', 'caution'))
      const follow = async () => {
        const now = await getRouteApi('status').catch(() => null)
        if (token !== panel.generation) return
        if (now && !now.saving) return panel.here()
        panel.timer = setTimeout(follow, 1500)
      }
      panel.timer = setTimeout(follow, 1500)
    }
    const mapHost = el('div')
    body.append(mapHost)
    for (const part of run.parts) {
      const box = el('section', '', 'run-part')
      box.append(
        el('h3', run.parts.length > 1 ? `Part ${part.n}` : 'Recordings'),
        el(
          'p',
          when(part.startedAt) +
            (isManual(run) ? '' : ` · from point ${part.from + 1}`) +
            (part.endedAt ? ` · ${fmtElapsed((part.endedAt - part.startedAt) / 1000)}` : ''),
        ),
      )
      if (part.reason) box.append(el('p', part.reason, 'caution'))
      if (part.problem) box.append(el('p', part.problem, 'caution'))
      for (const f of part.files) {
        const row = el('div', '', 'run-file ' + f.state)
        row.append(el('span', f.name), el('strong', FILE_STATE[f.state]))
        box.append(row)
        if (f.note) box.append(el('small', f.note))
      }
      for (const g of part.gaps || [])
        box.append(
          el(
            'p',
            `${RECORDER[g.id]}: ${g.text.toLowerCase()} from ${clockTime(g.from)} ` +
              (g.to ? `to ${clockTime(g.to)}.` : 'until the end.'),
            'caution',
          ),
        )
      if (!part.files.length) box.append(el('p', 'Nothing was recorded in this part.'))
      body.append(box)
    }
    if (!run.parts.length)
      body.append(
        el('p', 'This run was made by an earlier version, so its recordings are not linked.'),
      )
    if (run.marks?.length) {
      const box = el('section', '', 'run-part')
      box.append(el('h3', 'Marked locations'))
      run.marks.forEach((m, i) => {
        const row = button('', () => markEditor(id, m, () => runDetail(id, parent)), 'item')
        row.append(
          el('strong', `${i + 1}. ${m.note || 'No description'}`),
          el('small', when(m.t) + (m.pose ? '' : ' · position not known')),
        )
        box.append(line(row))
      })
      body.append(box)
    }
    if (!run.map || (!run.route && !run.marks?.some((m) => m.pose))) return
    const grid = await loadRouteGrid(run.map, token).catch(() => null)
    if (!grid || token !== panel.generation) return
    drawRouteOverlay(grid, run.route?.points || [], { done: run.done })
    drawMarks(grid, run.marks)
    zoomable(grid.canvas, mapHost)
    if (run.route) mapHost.append(el('small', 'Green points are done.'))
  })
}

export function markEditor(id, mark, parent) {
  view('Marked location', parent, () => {
    const note = el('textarea')
    note.maxLength = 500
    note.rows = 4
    note.value = mark.note
    note.readOnly = watching()
    note.placeholder = 'What did you see here?'
    note.setAttribute('aria-label', 'Description')
    const send = (command) => async () => {
      const { op, note: text = null } = command()
      // Without a connection the mark is still on this device, and so is what was typed
      if (mark.waiting && changeWaiting(mark.id, op === 'removeMark' ? null : text)) return parent()
      try {
        await postRouteApi({ id, mark: mark.id, ...command() })
        parent()
      } catch (e) {
        error(e)
      }
    }
    body.append(
      el(
        'p',
        when(mark.t) +
          (mark.pose
            ? ''
            : mark.waiting
              ? ' · It waits on this device. The robot adds the position when it answers.'
              : ' · The position is not known.'),
      ),
      note,
      control(
        button(
          'Save',
          send(() => ({ op: 'describeMark', note: note.value })),
          '',
        ),
      ),
      control(
        button(
          'Remove mark',
          send(() => ({ op: 'removeMark' })),
          'remove',
        ),
      ),
    )
    note.focus()
  })
}

// Sends a start from its confirmation screen. Cancel works until the robot has answered.
export async function sendStart(
  payload,
  { go, cancel, name, busyText, notice, next, what = 'The route' },
) {
  if (panel.pending) return
  const token = panel.generation
  const cancelled = new AbortController()
  let lost = false
  panel.pending = true
  go.disabled = byId('dismiss').disabled = byId('up').disabled = true
  go.textContent = busyText
  cancel.onclick = () => cancelled.abort()
  try {
    await startMotion(payload, cancelled.signal)
    panel.notice = notice
    panel.noticeRun = true
  } catch (e) {
    lost = !!e.lost
    if (cancelled.signal.aborted) panel.notice = lost ? '' : e.message
    else if (!lost) panel.alarm = `${what} did not start. ${e.message}`
  } finally {
    panel.pending = false
    byId('dismiss').disabled = byId('up').disabled = false
  }
  if (token !== panel.generation) return
  if (lost) lostStart(name, next, cancelled.signal.aborted)
  else next()
}

// The start was sent and its answer never came. Stop stays in reach until the robot says what it is doing.
function lostStart(name, next, stopNow) {
  view('Check the robot', null, (token) => {
    const sentAt = Date.now()
    const state = el('p', `“${name}” may have started. ${USE_CONTROLLER}`, 'caution')
    const stop = button('Stop robot', stopIt, 'danger')
    const leave = (say) => {
      if (token !== panel.generation) return
      Object.assign(panel, say)
      next()
    }
    async function stopIt() {
      clearTimeout(panel.timer)
      stop.disabled = true
      stop.textContent = 'Stopping…'
      state.textContent = `Stopping “${name}”. It may be walking. ${USE_CONTROLLER}`
      try {
        const info = await sendStop('stop')
        if (info)
          leave(
            info.run.unconfirmed
              ? { alarm: info.run.unconfirmed }
              : { notice: `Stopped. “${name}” is not running.` },
          )
      } catch (e) {
        if (token !== panel.generation) return
        error(e)
        stop.disabled = false
        stop.textContent = 'Stop robot'
      }
    }
    async function look() {
      const ask = (signal) => getRouteApi('status', {}, signal)
      const info = await within(4000, ask).catch(() => null)
      if (token !== panel.generation || stop.disabled) return
      if (info && RUNNING.includes(info.run.status))
        return leave({ notice: `“${name}” has started.`, noticeRun: true })
      // By now the robot refuses the start, should it still arrive
      if (info && !info.active && Date.now() - sentAt > 6000)
        return leave({ alarm: `“${name}” did not start.` })
      panel.timer = setTimeout(look, 1000)
    }
    body.append(state, stop)
    if (stopNow) stopIt()
    else look()
  })
}

function continueRun(id, parent) {
  view('Continue run', parent, async (token) => {
    let info = await getRouteApi('resume', { id })
    if (token !== panel.generation) return
    const { run } = info
    const status = el('div')
    // Right above the button, so that nobody can tap it with a new warning out of sight
    const warned = el('div')
    const mapHost = el('div')
    const record = recordChoice(info.recorders, run.parts.at(-1)?.record)
    const ai = aiChoice(info.ai)
    const manual = isManual(run)
    const label = manual ? 'Continue recording' : 'Continue run'
    const go = button(label, start, '')
    const block = steady(go)
    const cancel = button('Cancel', parent)
    body.append(status, mapHost, ...[record.box, ai.box].map(control), warned, control(go), cancel)
    let grid = null
    // What to read before the tap does not wait for the map
    draw()
    panel.timer = setTimeout(tick, 1500)
    loadRouteGrid(run.map, token).then(
      (loaded) => {
        if (token !== panel.generation) return
        grid = loaded
        zoomable(grid.canvas, mapHost)
        draw()
      },
      () => {},
    )

    function start() {
      const { plan, mapWarning } = info
      const payload = {
        op: 'continue',
        id,
        confirmed: true,
        acceptWarning: !!mapWarning,
        acceptUnconfirmed: !!info.unconfirmed || !!notStill(info.task),
        acceptOffRoute: !!plan?.offRoute,
        acceptRobot: info.robot?.shows,
        record: record.value(),
        ai: ai.value(),
        version: panel.state?.version,
      }
      return sendStart(payload, {
        ...{ go, cancel, name: run.routeName, busyText: 'Continuing…', next: parent },
        what: manual ? 'The recording' : 'The route',
        notice: manual
          ? `Continuing “${run.routeName}”.`
          : `Continuing “${run.routeName}”. The robot keeps going if this device disconnects.`,
      })
    }

    function draw() {
      const { plan, pose } = info
      const ps = poseSummary(pose)
      const last = run.parts.at(-1)
      const blocked = !info.canContinue
        ? 'This run has nothing left to continue.'
        : info.active
          ? 'Another run is active.'
          : info.saving
            ? 'Saving the last recordings.'
            : manual
              ? ''
              : info.activeMap !== run.map
                ? `Load map “${run.map}” in Files first (active: ${info.activeMap || 'none'}).`
                : !ps.ok
                  ? ps.silent
                    ? 'The robot does not answer.'
                    : 'Set the robot’s position on the route’s screen first.'
                  : info.task === 'moving'
                    ? 'The robot is still moving to a point. Wait for it to arrive or stop it.'
                    : info.robot?.refused || ''
      const warnings = [
        new Date(last.startedAt).toDateString() !== new Date().toDateString() &&
          'This run is from another day. Check that the area has not changed.',
        manual &&
          run.map &&
          info.activeMap !== run.map &&
          `This run started on map “${run.map}”. The active map is ${info.activeMap || 'none'}, so the new path will not line up.`,
        !manual && (info.unconfirmed ? notStopped : notStill(info.task)),
        ...robotWarnings(info, run),
        // A robot that says how it stands makes this needless
        !manual &&
          last.softStop &&
          !['ok', 'lying', 'estop'].includes(info.robot?.shows) &&
          'The Soft E-stop was used. Stand the robot up with the controller before continuing.',
        plan?.offRoute &&
          `The robot is ${plan.away.toFixed(1)} m from the unfinished part of the route. Going straight back could hit an obstacle. Drive it closer with the controller, or continue if the way is clear.`,
        !manual &&
          info.mapWarning &&
          info.mapWarning + ' The robot will move by itself and could leave the planned path.',
      ].filter(Boolean)
      const nodes = [
        el('div', ps.text, 'loc-bar ' + (ps.ok ? 'ok' : 'lost')),
        el('h3', run.routeName),
        el(
          'p',
          manual
            ? 'Drive with the controller. Field records into the same run.'
            : `${progressText(run)}. ${run.lastError}`,
        ),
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
      status.replaceChildren(...nodes)
      warned.replaceChildren(...[blocked, ...warnings].filter(Boolean).map(caution))
      go.textContent = warnings.length ? 'Continue anyway' : label
      block(!!blocked)
      record.update(info.recorders)
      ai.update(info.ai)
      if (grid)
        drawRouteOverlay(grid, run.route?.points || [], {
          pose,
          done: run.done,
          back: blocked ? null : plan?.via || run.route?.points[plan?.next],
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
  })
}
