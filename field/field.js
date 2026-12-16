const $ = (id) => document.getElementById(id)
const screens = {
  idle: ['Set up a walk', 'Enter the same site and floor names you use in Robot360.', []],
  connecting: ['Checking access…', 'Reading the map directory.', []],
  connected: [
    'Ready to map',
    'Check the floor and keep the robot stationary. Wait for “Building map” before moving.',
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
    'Confirm the active map on the controller. The map is stored on the robot.',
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
  edit: 'Change site or floor',
  stop: 'Stop mapping',
  check: 'Check result',
  resume: 'Reconnect to session',
  new: 'New walk',
  release: 'Leave session',
  unpair: 'Unpair',
}
const style = { edit: 'secondary', release: 'secondary', stop: 'danger' }
let current,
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
function failed() {
  online = false
  last = ''
  $('ask').close()
  $('offline').hidden = false
  $('controls').hidden = $('pair').hidden = $('unpair').hidden = true
  $('retry').hidden = false
  $('timer').hidden = true
  connection('Offline', true)
  $('foot').textContent = 'Reconnecting to Field…'
}
function pairing() {
  current = null
  last = ''
  $('ask').close()
  $('title').textContent = 'Map a floor'
  showError('')
  $('mode').textContent = 'PRIVATE ACCESS'
  $('controls').hidden =
    $('offline').hidden =
    $('retry').hidden =
    $('timer').hidden =
    $('unpair').hidden =
      true
  $('pair').hidden = false
  $('foot').textContent = 'Only one operator can be paired at a time.'
  connection('Pair to use', true)
}
function render(s) {
  online = true
  current = s
  $('offline').hidden = $('retry').hidden = $('pair').hidden = true
  $('controls').hidden = false
  $('unpair').hidden = s.practice || s.busy
  document.body.classList.toggle('practice', s.practice)
  connection(s.practice ? 'Practice' : 'Paired', s.practice)
  $('mode').textContent = s.practice ? 'SIMULATION' : 'MAPPING'
  $('foot').textContent = s.practice
    ? 'Practice only. No robot connected or map saved.'
    : 'Local session · Check the robot before leaving.'
  $('title').textContent = s.site ? s.site + ' · ' + s.floor : 'Map a floor'
  $('timer').hidden = !['building', 'stopping', 'checking', 'finished'].includes(s.phase)
  const t = s.seconds
  $('time').textContent = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
  if (last === s.version) return
  $('ask').close()
  last = s.version
  const [title, detail, buttons] = screens[s.phase]
  $('phase').textContent = title
  $('detail').textContent =
    s.practice && s.phase === 'finished'
      ? 'Practice complete. The example map shows what a verified result looks like.'
      : detail
  $('setup').hidden = s.phase !== 'idle'
  $('mapName').hidden = !s.prefix
  $('mapLabel').textContent = s.result ? 'Verified map' : 'Map prefix'
  $('prefix').textContent = s.result || s.prefix
  if (s.site) {
    $('site').value = s.site
    $('floor').value = s.floor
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
      pairing()
      if (path === 'pair') showError(data.error)
    } else if (!response.ok) {
      if (path === 'status') throw new Error()
      showError(data.error)
    } else {
      if (path === 'pair') $('code').value = ''
      render(data)
    }
  } catch {
    if (id === flight) failed()
  } finally {
    clearTimeout(timeout)
    if (id === flight) {
      sending = false
      $('controls').inert = $('pair').inert = false
      if ($('pair').hidden)
        poll = setTimeout(() => request(), current?.busy ? 600 : online ? 1500 : 3000)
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
      '? Confirm the robot is stationary and nobody is mapping or recording. Saving makes this the active map.',
    stop:
      'End this walk and save ' +
      current.prefix +
      ' as the active map? Confirm this is the session running on the robot.',
    release:
      'Only leave after independently confirming that mapping has stopped. This does not stop or verify the map.',
    unpair: 'You will need the pairing code to return. This does not stop mapping.',
  }[op]
  if (!warning) return request('action', { op, version })
  $('question').textContent = labels[op] + '?'
  $('warning').textContent = (current.practice ? 'Practice only. ' : '') + warning
  $('confirm').textContent = labels[op]
  $('confirm').className = style[op] === 'danger' ? 'danger' : ''
  $('confirm').onclick = () => {
    $('ask').close()
    if (online && version === current?.version)
      request(op === 'unpair' ? 'unpair' : 'action', { op, version, confirmed: true })
  }
  $('ask').showModal()
}
$('setup').onsubmit = (event) => {
  event.preventDefault()
  request('action', {
    op: 'connect',
    site: $('site').value,
    floor: $('floor').value,
    version: current.version,
  })
}
$('pair').onsubmit = (event) => {
  event.preventDefault()
  request('pair', { code: $('code').value.trim() })
}
$('cancel').onclick = () => $('ask').close()
$('unpair').onclick = () => choose('unpair')
$('retry').onclick = () => request()
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    $('ask').close()
    request()
  }
})
request()
