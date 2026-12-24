import { createPanel } from './panel.js'
import { STALE_S } from './route-api.js'
import { error } from './panel-view.js'
import { connectStop, showStop } from './stop-button.js'
import { sendMarks, waitingMarks, watchMarks } from './marks.js'
import { marksText } from './run-panel.js'
import { watchCode } from './watch-code.js'

const fieldPanel = createPanel(beginSection)
const $ = (id) => document.getElementById(id)
const screens = {
  idle: ['Set up a walk', 'Enter a site. Floor and section are optional.', []],
  connecting: ['Checking access…', 'Reading the map directory.', []],
  connected: [
    'Ready to map',
    'Check the site and keep the robot stationary. Wait for “Building map” before moving.',
    ['start', 'edit'],
  ],
  starting: [
    'Starting mapping…',
    'Keep the robot still. Waiting for confirmation from the mapping process.',
    [],
  ],
  building: [
    'Building map',
    'Use the controller to walk the route. Stop mapping once the walk is complete.',
    ['stop'],
  ],
  stopping: ['Saving the map…', 'Keep the robot powered on while it finishes writing the map.', []],
  checking: [
    'Verifying the map…',
    'Checking the new active map, grid and point cloud twice for stable files.',
    [],
  ],
  finished: [
    'Map verified',
    'Files saved on the robot. Review the map and path before using it for navigation.',
    ['new'],
  ],
  restore: [
    'Unfinished session',
    'Field restarted. Reconnect to check the previous attempt before starting another.',
    ['resume'],
  ],
  uncertain: [
    'Check the robot',
    'The result is unconfirmed. Check the saved map first. Only stop if this walk is still mapping.',
    ['check', 'stop', 'release'],
  ],
}
const labels = {
  start: 'Start mapping',
  edit: 'Edit walk details',
  stop: 'Stop mapping',
  check: 'Check result',
  resume: 'Reconnect to session',
  new: 'New walk',
  release: 'Leave session',
  unpair: 'Unpair',
}
const style = { edit: 'secondary', release: 'secondary', stop: 'danger' }
let current,
  seenAt = 0,
  online = false,
  sending = false,
  last = '',
  flight = 0,
  poll
function showError(message) {
  $('error').textContent = message
  $('error').hidden = !message
}
function connection(text, warn) {
  $('connection').textContent = text
  $('connection').classList.toggle('warn', warn)
}
// Why the last Stop did not work, while the home screen shows it
let stopProblem = ''
let planRequest,
  zoom = 1
function sizePlan(scale = 1) {
  const frame = $('viewport'),
    canvas = $('plan')
  const center = (pos, length, total) => (pos + length / 2) / total
  const cx = center(frame.scrollLeft, frame.clientWidth, frame.scrollWidth)
  const cy = center(frame.scrollTop, frame.clientHeight, frame.scrollHeight)
  zoom = scale
  const ratio =
    Math.min(frame.clientWidth / canvas.width, frame.clientHeight / canvas.height) * zoom
  canvas.style.width = Math.floor(canvas.width * ratio) + 'px'
  canvas.style.height = Math.floor(canvas.height * ratio) + 'px'
  frame.scrollLeft = cx * frame.scrollWidth - frame.clientWidth / 2
  frame.scrollTop = cy * frame.scrollHeight - frame.clientHeight / 2
  $('out').disabled = zoom === 1
  $('in').disabled = zoom === 8
}
$('expand').onclick = () => {
  $('viewport').append($('plan'))
  $('viewer').showModal()
  sizePlan()
}
$('in').onclick = () => sizePlan(zoom * 2)
$('out').onclick = () => sizePlan(zoom / 2)
$('fit').onclick = () => sizePlan()
$('closePlan').onclick = () => $('viewer').close()
$('viewer').onclose = () => {
  $('plan').removeAttribute('style')
  $('expand').prepend($('plan'))
}
window.addEventListener('resize', () => {
  if ($('viewer').open) sizePlan()
})
function clearPlan() {
  planRequest?.abort()
  planRequest = null
  $('viewer').close()
  $('review').hidden = $('expand').hidden = $('retryPlan').hidden = true
  document.body.classList.remove('reviewing')
  $('plan').width = 0
  $('planTitle').textContent = ''
}
async function showPlan(s) {
  clearPlan()
  document.body.classList.add('reviewing')
  $('review').hidden = false
  $('planStatus').textContent = 'Loading map… Large sites can take a moment.'
  const abort = new AbortController()
  planRequest = abort
  const timeout = setTimeout(() => abort.abort(), 120000)
  try {
    const response = await fetch('/plan', {
      headers: {
        'X-Field-Version': s.version,
        ...(s.activeMap && { 'X-Field-Map': s.activeMap }),
      },
      cache: 'no-store',
      signal: abort.signal,
    })
    if (response.status === 401 && planRequest === abort && last === s.version)
      return pairing(await response.json())
    if (!response.ok) throw new Error()
    const pixels = new Uint8Array(await response.arrayBuffer())
    if (abort.signal.aborted) throw new Error()
    if (last !== s.version) return
    const canvas = $('plan')
    canvas.width = Number(response.headers.get('X-Grid-Width'))
    canvas.height = Number(response.headers.get('X-Grid-Height'))
    if (pixels.length !== canvas.width * canvas.height) throw new Error()
    const ctx = canvas.getContext('2d')
    const grid = ctx.createImageData(canvas.width, canvas.height)
    for (let i = 0; i < pixels.length; i++) {
      const j = i * 4
      grid.data[j] = grid.data[j + 1] = grid.data[j + 2] = pixels[i]
      grid.data[j + 3] = 255
    }
    ctx.putImageData(grid, 0, 0)
    $('planStatus').textContent = response.headers.get('X-Grid-Original') || ''
    $('expandLabel').textContent = s.practice ? 'Example map · Tap to expand' : 'Tap to expand map'
    $('planTitle').textContent = s.practice ? 'Example map' : s.activeMap || s.result
    $('expand').hidden = false
  } catch {
    if (planRequest !== abort || last !== s.version) return
    $('planStatus').textContent = s.practice
      ? 'Example unavailable.'
      : 'Could not display the grid. Check file access and format.'
    $('retryPlan').hidden = false
  } finally {
    clearTimeout(timeout)
  }
}
$('retryPlan').onclick = () => showPlan(current)
const clock = (t) => new Date(t).toLocaleTimeString()
const elapsed = (sec) =>
  [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, Math.floor(sec) % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
const lastAnswer = () =>
  `Last answer at ${clock(seenAt)}, ${Math.round((Date.now() - seenAt) / 1000)} s ago`
// What the robot was doing when it last answered. Afterwards it goes on without this screen.
function lastKnown() {
  const { routeStatus: run, routing, phase, seconds } = current
  const doing = routing
    ? `${run.manual ? 'recording' : 'running route'} “${run.routeName}”, ${elapsed(run.elapsedSec)}`
    : ['starting', 'building', 'stopping', 'checking'].includes(phase)
      ? `${screens[phase][0].replace('…', '').toLowerCase()}, ${elapsed(seconds)}`
      : 'nothing running'
  return `${lastAnswer()}: ${doing}.`
}
function failed() {
  // An open screen stays, with a warning on top, so nothing typed is lost and Stop can still be tried.
  fieldPanel.offline(current ? lastAnswer() + '.' : '')
  $('lastKnown').textContent = current ? lastKnown() : ''
  $('current').hidden = $('watching').hidden = $('stray').hidden = true
  clearPlan()
  online = false
  last = ''
  $('ask').close()
  $('offline').hidden = false
  $('controls').hidden = $('pair').hidden = $('unpair').hidden = $('watchCode').hidden = true
  $('retry').hidden = false
  $('timer').hidden = true
  connection('Offline', true)
  $('foot').textContent = 'Reconnecting to Field…'
}
let groupId = ''
function selectGroup(id) {
  groupId = id
  $('standalone').hidden = !id
  $('site').readOnly = $('floor').readOnly = $('section').required = !!id
  $('section').placeholder = id ? 'Name this section' : 'Optional'
  if (current?.phase === 'idle') $('phase').textContent = id ? 'New section' : screens.idle[0]
}
$('standalone').onclick = () => selectGroup('')
async function beginSection(group) {
  if (!online || sending || !current) return false
  if (current.phase === 'finished') await request('action', { op: 'new', version: current.version })
  if (!online || current?.phase !== 'idle') return false
  selectGroup(group.id)
  $('site').value = group.site
  $('floor').value = group.floor
  $('section').value = ''
  return true
}
// `stop` says what this device can still stop although its sign-in ended
function pairing({ stop }) {
  offerStop(stop)
  selectGroup('')
  fieldPanel.reset()
  clearPlan()
  current = null
  last = ''
  $('current').hidden = $('stray').hidden = true
  $('ask').close()
  $('title').textContent = 'Map a site'
  $('prefix').textContent = $('site').value = $('floor').value = $('section').value = ''
  showError('')
  $('watching').hidden = true
  document.body.classList.remove('watching')
  $('mode').textContent = 'PRIVATE ACCESS'
  $('controls').hidden =
    $('offline').hidden =
    $('retry').hidden =
    $('timer').hidden =
    $('unpair').hidden =
    $('watchCode').hidden =
      true
  $('pair').hidden = false
  $('foot').textContent = 'One device controls the robot at a time.'
  connection('Pair to use', true)
}
function offerStop(stop) {
  const note = $('stopNote')
  if (stop !== undefined) {
    note.textContent = 'You can stop the robot here without signing in.'
    note.hidden = !stop
  } else if (document.body.classList.contains('can-stop')) {
    // Field does not know this device any more and refuses its stop
    note.textContent =
      'This device cannot stop the robot any more. Use the controller or the physical E-stop.'
    note.hidden = false
  }
  showStop(stop || '')
}
// The sign-in screen keeps asking, so Stop appears and goes with the run
async function askStop() {
  try {
    const response = await fetch('/status', {
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    })
    const data = await response.json()
    if ($('pair').hidden || sending) return
    if (response.ok) return request()
    offerStop(data.stop)
  } catch {
    // Without a connection, a tap on Stop is sent as soon as there is one
  }
  clearTimeout(poll)
  if (!$('pair').hidden) poll = setTimeout(askStop, 3000)
}
// The run this device should pick up, before anything new is started on it.
function showCurrent({ routing, routeStatus: run }) {
  const shown = !!run && (routing || run.canContinue || !!run.unconfirmed)
  $('current').hidden = !shown
  $('controls').classList.toggle('during-run', routing)
  if (!shown) return
  const silent = routing && run.silent > STALE_S && !run.manual
  $('current').classList.toggle('alarm', !!run.unconfirmed || silent)
  $('currentState').textContent = run.unconfirmed
    ? 'Stop not confirmed'
    : silent
      ? `No answer from the robot for ${ago(run.silent * 1000)}`
      : !routing
        ? 'Not finished'
        : run.manual
          ? '● Recording now'
          : '● Route running now'
  $('currentName').textContent = run.routeName
  $('currentTime').textContent =
    `${elapsed(run.elapsedSec)} · ` +
    (routing
      ? `started ${clock(run.startedAt)}`
      : run.unconfirmed
        ? 'the robot may still be walking'
        : `stopped ${clock(run.endedAt)}`)
}
$('openCurrent').onclick = () => fieldPanel.openRun()
const ago = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`)
function showWatching({ control }) {
  const watching = !control.mine
  document.body.classList.toggle('watching', watching)
  document.body.classList.toggle('viewer', !!control.viewer)
  $('watching').hidden = $('panelWatching').hidden = !watching
  if (!watching) return
  const { other, lostAt, now } = control
  // The robot's clock and this device's clock can differ
  const lost = lostAt
    ? `Another device took control at ${clock(Date.now() - (now - lostAt))}. `
    : ''
  const quiet = isQuiet(control)
  $('panelWatchText').textContent = lost || 'Only watching'
  $('watchText').textContent =
    lost +
    (!other
      ? 'No device controls the robot now.'
      : quiet
        ? `The device in control has not answered for ${ago(now - other.seen)}.`
        : lost
          ? 'That did not stop anything on the robot.'
          : 'Another device controls the robot.') +
    (control.viewer
      ? ' This device came in with the watch code. It can watch and stop a route. To control the robot, unpair it and sign in with the password.'
      : '')
}
const isQuiet = ({ other, now }) => !!other && now - other.seen > 15000
// Two taps in different places, and the second one says what is going on.
function takeControl() {
  if (!online || sending || !current || current.control.mine) return
  const { id, other, now } = current.control
  const { routing, routeStatus: run, phase } = current
  const doing = routing
    ? run.manual
      ? `“${run.routeName}” is recording. It goes on. `
      : `The robot is walking the route “${run.routeName}”. It goes on. `
    : ['starting', 'building', 'stopping', 'checking'].includes(phase)
      ? 'The robot is mapping. It goes on. '
      : ''
  ask(
    'Take control?',
    doing +
      (other
        ? (isQuiet(current.control)
            ? `The other device has not answered for ${ago(now - other.seen)}. `
            : 'The other device is connected. ') +
          'It can then only watch and stop the robot. Tell the person who holds it first.'
        : 'No other device controls the robot now.'),
    'Take control',
    () => request('control', { id, confirmed: true }),
  )
}
$('takeControl').onclick = $('panelTake').onclick = takeControl
function render(s) {
  online = true
  const mapChanged = current?.activeMap !== s.activeMap || current?.control.mine !== s.control.mine
  if (current?.control.mine && !s.control.mine) navigator.vibrate?.([200, 100, 200])
  current = s
  seenAt = Date.now()
  showStop(s.stop)
  showCurrent(s)
  $('stray').hidden = !(s.stray || s.openStop) || !!s.routeStatus.unconfirmed
  $('stray').textContent = s.stray
    ? 'The robot is walking, but not for a run in Field. Another program may be moving it.'
    : 'The robot did not confirm the stop. It may still be walking. Stop it with the controller or the physical E-stop.'
  // From here on, the lines above say whether the robot may still be walking
  if (stopProblem && $('error').textContent === stopProblem) showError('')
  stopProblem = ''
  showWatching(s)
  $('offline').hidden = $('retry').hidden = $('pair').hidden = true
  $('controls').hidden = false
  $('unpair').hidden = s.practice || s.busy
  $('watchCode').hidden = s.practice || !s.control.mine
  showMarks()
  if (s.control.mine) void sendMarks()
  document.body.classList.toggle('practice', s.practice)
  connection(
    s.practice ? 'Practice' : s.control.mine ? 'In control' : 'Watching',
    s.practice || !s.control.mine,
  )
  const switched = !!s.activeMap && s.activeMap !== s.result
  $('mode').textContent = s.practice ? 'SIMULATION' : s.activeMap ? 'ACTIVE MAP' : 'MAPPING'
  $('foot').textContent = s.practice
    ? 'Practice only. No robot connected or map saved.'
    : 'Local session · Check the robot before leaving.'
  $('title').textContent = switched
    ? s.activeMap
    : s.site
      ? [s.site, s.floor, s.section].filter(Boolean).join(' · ')
      : 'Map a site'
  $('timer').hidden =
    switched || s.recovered || !['building', 'stopping', 'checking', 'finished'].includes(s.phase)
  $('time').textContent = elapsed(s.seconds)
  fieldPanel.update(s)
  if (last === s.version && !mapChanged) return
  $('ask').close()
  last = s.version
  if (s.activeMap || (s.phase === 'finished' && s.result)) showPlan(s)
  else clearPlan()
  const [title, detail, buttons] = screens[s.phase]
  $('phase').textContent = s.phase === 'idle' && groupId ? 'New section' : title
  $('detail').textContent = detail
  if (!s.control.mine && s.phase === 'idle') {
    $('phase').textContent = 'No walk is being mapped'
    $('detail').textContent = ''
  }
  if (s.phase === 'finished') {
    if (s.practice) {
      $('detail').textContent =
        'Practice complete. The example map shows what a verified result looks like.'
    } else {
      $('phase').textContent = switched ? 'Map loaded' : 'Map saved'
      if (switched)
        $('detail').textContent = 'Check position and heading on the controller before moving.'
    }
  }
  $('setup').hidden = s.phase !== 'idle'
  $('mapName').hidden = !s.prefix
  $('mapLabel').textContent = s.result ? (s.practice ? 'Verified map' : 'Last walk') : 'Map prefix'
  $('prefix').textContent = s.result || s.prefix
  if (s.site) {
    selectGroup(s.groupId || '')
    $('site').value = s.site
    $('floor').value = s.floor
    $('section').value = s.section || ''
  }
  $('actions').replaceChildren(
    ...buttons.map((op) => {
      const b = document.createElement('button')
      b.className = style[op] || ''
      b.textContent = labels[op]
      b.disabled = s.busy
      b.onclick = () => choose(op)
      return b
    }),
  )
  showError(s.problem)
}
async function request(path = 'status', body) {
  if (sending) return
  const id = ++flight
  clearTimeout(poll)
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(), 7000)
  if (body) {
    sending = true
    showError('')
    $('controls').inert = $('pair').inert = true
  }
  try {
    const response = await fetch('/' + path, {
      signal: abort.signal,
      cache: 'no-store',
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    const data = await response.json()
    if (id !== flight) return
    if (response.status === 401 || (path === 'unpair' && response.ok)) {
      pairing(data)
      if (path === 'pair' || path === 'unpair') showError(data.error)
    } else if (!response.ok) {
      if (path === 'status') throw new Error()
      showError(data.error)
      if (path === 'control' && $('panel').open) {
        $('panelError').textContent = data.error
        $('panelError').hidden = false
      }
    } else {
      if (path === 'pair') {
        $('code').value = ''
        $('watch').checked = false
      }
      if (body?.op === 'new') {
        selectGroup('')
        $('section').value = ''
      }
      render(data)
      if (body && data.error) showError(data.error)
    }
  } catch {
    if (id === flight) failed()
  } finally {
    clearTimeout(timeout)
    if (id === flight) {
      sending = false
      $('controls').inert = $('pair').inert = false
      poll = $('pair').hidden
        ? setTimeout(() => request(), current?.busy ? 600 : online ? 1500 : 3000)
        : setTimeout(askStop, 3000)
    }
  }
}
function choose(op) {
  if (!online || sending || !current) return
  const version = current.version
  const warning = {
    start:
      'Start ' +
      current.prefix +
      '? Confirm the robot is stationary and no other operator is mapping or recording. Starting switches the active map immediately.',
    stop:
      'End this walk and save ' +
      current.prefix +
      '? Confirm this is the session running on the robot.',
    release:
      'Only leave after independently confirming that mapping has stopped. This does not stop or verify the map.',
    unpair:
      'You will need to sign in again to return. This does not stop mapping, a recording or a route. ' +
      (!current.routing
        ? ''
        : current.routeStatus.manual
          ? 'After that, only a device that is signed in can end the recording.'
          : 'Stop route stays on this screen until the robot stands still.'),
  }[op]
  if (!warning) return request('action', { op, version })
  ask(
    labels[op] + '?',
    (current.practice ? 'Practice only. ' : '') + warning,
    labels[op],
    () => {
      if (version === current?.version)
        request(op === 'unpair' ? 'unpair' : 'action', { op, version, confirmed: true })
    },
    style[op] === 'danger' ? 'danger' : '',
  )
}
function ask(question, warning, label, yes, look = '') {
  $('question').textContent = question
  $('warning').textContent = warning
  $('confirm').textContent = label
  $('confirm').className = look
  $('confirm').onclick = () => {
    $('ask').close()
    if (online) yes()
  }
  $('ask').showModal()
}
$('setup').onsubmit = (event) => {
  event.preventDefault()
  request('action', {
    op: 'connect',
    groupId,
    site: $('site').value,
    floor: $('floor').value,
    section: $('section').value,
    version: current.version,
  })
}
$('pair').onsubmit = (event) => {
  event.preventDefault()
  const code = $('code').value
  $('code').value = ''
  request('pair', { code, watch: $('watch').checked })
}
$('cancel').onclick = () => $('ask').close()
$('watchCode').onclick = watchCode
function showMarks() {
  const { length } = waitingMarks()
  $('marksWaiting').hidden = !length
  $('marksWaiting').textContent = !length
    ? ''
    : marksText(length) +
      (current && !current.control.mine ? ' Take control on this device to send them.' : '')
}
watchMarks(({ lost, reason } = {}) => {
  showMarks()
  if (!lost) return
  const what = lost.note ? `“${lost.note}”` : new Date(lost.t).toLocaleTimeString()
  showError(`The robot did not take the mark ${what}: ${reason}`)
})
connectStop((e) => {
  const { open } = $('panel')
  // The screen already says that the robot may still be walking
  const says = '.not-stopped, .route-card.unconfirmed, .caution.unconfirmed'
  const notes = (open ? $('panel') : document.querySelector('.content')).querySelectorAll(says)
  if ([...notes].some((note) => note.offsetHeight)) return
  if (open) return error(e)
  showError(e.message)
  if (/may still be walking/.test(e.message)) stopProblem = e.message
})
// On an open screen, a line under the bar says it too, but not twice. It goes while the run itself says it in sight.
const sheet = $('panel')
function look() {
  const [bar, line] = ['.bar', '.not-stopped'].map((name) => sheet.querySelector(name))
  const edge = (line.offsetHeight ? line : bar).getBoundingClientRect().bottom
  const says = [...sheet.querySelectorAll('.route-card.unconfirmed, .caution.unconfirmed')]
  const inSight = says.some((note) => {
    const { top } = note.getBoundingClientRect()
    return top >= edge - 8 && top + 40 < window.innerHeight
  })
  sheet.classList.toggle('says-it', inSight)
}
sheet.addEventListener('scroll', look, { passive: true })
window.addEventListener('resize', look)
new MutationObserver(look).observe($('body'), { childList: true, subtree: true })
$('unpair').onclick = () => choose('unpair')
$('retry').onclick = () => request()
window.addEventListener('field-map-changed', () => request())
window.addEventListener('field-run-changed', () => request())
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    $('ask').close()
    request()
  }
})
request()
