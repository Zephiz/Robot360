'use strict'
const el = (id) => document.getElementById(id)
const make = (tag, text, style = '') => {
  const node = document.createElement(tag)
  node.textContent = text
  node.className = style
  return node
}
const link = (title, href) => {
  const a = make('a', title, 'sv-btn small')
  a.href = href
  return a
}
function mode(index) {
  const steps = index
    ? [
        'Choose the site and floor. Check camera time, battery and available space.',
        'Record the map and save the cloud with its floor plan.',
        'Check the plan and route alignment before recording repeat visits.',
      ]
    : [
        'Select the saved map and route. Check the camera clocks, mount and free space.',
        'Record the route with the capture station. Confirm the planned stops.',
        'Process the recording, then check the start, end and missed stops here.',
      ]
  el('steps').replaceChildren(...steps.map((s) => make('li', s)))
  Array.from(el('kind').children).forEach((b, i) => {
    b.classList.toggle('on', index === i)
    b.setAttribute('aria-pressed', String(index === i))
    b.onclick = () => mode(i)
  })
}
mode(0)

const captureStates = {
  ready: ['Open capture station', 'The private Capture Wizard is running on this computer.'],
  linked: [
    'Start capture station',
    'Opens the private Capture Wizard. Recording starts separately.',
  ],
  manual: [
    'Check again',
    'Start Capture Wizard.cmd in your private installation, or link it once for one-click startup.',
  ],
  invalid: [
    'Check again',
    'The linked installation is unavailable. Check the folder and link it again.',
  ],
  blocked: [
    'Check again',
    'Could not verify the Capture Wizard on port 8377. Check which app is using that port.',
  ],
  failed: [
    'Try again',
    'The station could not start. Open Capture Wizard.cmd directly to see the startup error.',
  ],
  timeout: ['Check again', 'The station is taking longer than expected. Check again in a moment.'],
  starting: ['Open capture station', 'The private Capture Wizard is starting.'],
  restart: [
    'Check again',
    'This viewer is running an older version. Close its terminal, then double-click Robot360.cmd again.',
  ],
  unavailable: ['Check again', 'Cannot reach the local viewer. Reopen Robot360.cmd and try again.'],
}
const captureButton = el('captureOpen')
let captureState = 'checking',
  checking = false
async function checkCapture(launch = false) {
  if (checking) return
  checking = true
  captureButton.disabled = true
  if (launch) {
    captureButton.textContent = captureState === 'linked' ? 'Starting station…' : 'Opening station…'
    el('captureStatus').textContent = 'Waiting for the private Capture Wizard…'
  }
  try {
    const response = await fetch('/api/capture-station', {
      method: launch ? 'POST' : 'GET',
      headers: launch ? { 'X-Robot360-Action': 'open-capture' } : {},
      signal: AbortSignal.timeout(18000),
      cache: 'no-store',
    })
    const result = response.ok
      ? await response.json()
      : { state: response.status === 404 ? 'restart' : 'unavailable' }
    captureState = Object.hasOwn(captureStates, result.state) ? result.state : 'unavailable'
    if (launch && captureState === 'ready' && result.url === 'http://127.0.0.1:8377/')
      location.assign(result.url)
  } catch {
    captureState = 'unavailable'
  } finally {
    checking = false
    const [title, description] = captureStates[captureState]
    captureButton.textContent = title
    captureButton.disabled = false
    captureButton.classList.toggle('on', ['ready', 'linked', 'starting'].includes(captureState))
    el('captureStatus').textContent = description
    el('captureHelp').hidden = !['manual', 'invalid'].includes(captureState)
  }
}
captureButton.onclick = () =>
  checkCapture(['ready', 'linked', 'starting', 'failed'].includes(captureState))
addEventListener('pageshow', (event) => {
  if (event.persisted) checkCapture()
})
checkCapture()
const off = { off: 'Connect a processed site first.' }
const nav = R360Nav.mount(el('navSlot'), {
  page: 'wizard',
  links: { site: off, 360: off, compare: off, report: off },
})
const mb = (n) => (n / 1e6).toFixed(0) + ' MB'
let busy = false,
  poll,
  lastResult
const fail = (e) => el('activity').replaceChildren(make('p', e.message, 'bad'))
const request = async (body) => {
  const response = await fetch(
    '/api/station',
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : {},
  )
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Could not reach the local station.')
  return data
}
function action(title, data, primary = false) {
  const b = make('button', title, primary ? 'on' : '')
  b.disabled = busy && data.action !== 'cancel'
  b.onclick = async () => {
    b.disabled = true
    try {
      await request(data)
      await refresh()
    } catch (e) {
      fail(e)
      b.disabled = false
    }
  }
  return b
}
async function inspections() {
  const box = el('ready')
  const res = await fetch('/api/site')
  if (res.status === 404) {
    box.replaceChildren(make('p', 'Connect a processed site to see its inspections here.', 'hint'))
    return
  }
  const s = await res.json()
  if (!res.ok) throw new Error(s.error)
  const latest = s.runs.at(-1)
  if (!latest) {
    box.replaceChildren(make('p', 'No processed runs yet.', 'hint'))
    return
  }
  const same = s.runs.filter((r) => r.route === latest.route && r.floor === latest.floor)
  const common = latest.stops.find((q) =>
    same.some((r) => r !== latest && r.stops.some((p) => p.n === q.n)),
  )
  nav.update({
    site: { href: '/' },
    360: { href: `/run/${latest.id}/` },
    report: { href: `/report/${latest.id}` },
    compare: common
      ? { href: `/compare.html?run=${latest.id}&stop=${common.n}` }
      : { off: 'No shared stops yet' },
  })
  box.replaceChildren()
  for (const r of [...s.runs].reverse()) {
    const row = make('div', '', 'station-run'),
      path = `/run/${r.id}/`
    row.append(make('strong', r.label + ' · ' + r.floor + ' · ' + r.route))
    const media = [
      r.still || 'Video missing',
      r.front ? 'Front' : null,
      r.rear ? 'Rear' : null,
      r.hasCloud ? 'Point cloud' : null,
    ].filter(Boolean)
    row.append(make('div', media.join(' · '), 'hint'))
    const missing = s.floors
      .find((f) => f.id === r.floor)
      .routes.find((t) => t.id === r.route)
      .stops.filter((stop) => !r.stops.some((q) => q.n === stop.n))
    row.append(
      make(
        'div',
        missing.length
          ? 'Missed ' + missing.map((q) => q.name || 'Stop ' + q.n).join(', ')
          : r.stops.length
            ? 'All stops reached'
            : 'No stops recorded',
        missing.length ? 'caution' : '',
      ),
    )
    if (r.cut)
      row.append(
        make(
          'div',
          `Route clip · ${Number(r.cut.from).toFixed(2)}–${Number(r.cut.to).toFixed(2)} s of the original`,
          'hint',
        ),
      )
    const actions = make('div', '', 'buttons')
    actions.append(
      link('Check start', path),
      link('Check end', path + '#view=' + Math.max(0, r.duration - 5).toFixed(2) + ',0,-5,90,f'),
    )
    if (r.report)
      actions.append(link('QA · ' + (r.verdict || 'open'), path + 'session/qa/report.html'))
    if (r.las) actions.append(link('Full LAS ↓', path + 'data/cloud_full.las'))
    const result = make('div', '', 'hint')
    const check = make('button', 'Check timing', 'small')
    check.onclick = async () => {
      check.disabled = true
      try {
        const res = await fetch(path + 'api/timing')
        const t = await res.json()
        if (!res.ok) throw new Error(t.error)
        result.className = t.consistent ? 'hint' : 'caution'
        const start = t.start === null ? 'unknown' : Math.round(t.start * 1000) + ' ms'
        result.textContent =
          (t.consistent ? 'Aligned frame counts' : 'Review timing') +
          ' · ' +
          (t.encoded ?? 'unknown') +
          ' video / ' +
          t.track +
          ' track · first frame ' +
          start
      } catch (e) {
        result.textContent = e.message
        result.className = 'bad'
      } finally {
        check.disabled = false
      }
    }
    actions.append(check)
    if (r.stopsTotal) {
      const exportStops = make('button', 'Save stop files', 'small')
      exportStops.title = 'Create a local stops.json and full-size pictures from this visit.'
      exportStops.onclick = async () => {
        exportStops.disabled = check.disabled = true
        result.className = 'hint'
        result.textContent = 'Extracting and verifying stop pictures…'
        try {
          const response = await fetch(path + 'api/stops', { method: 'POST' })
          const info = await response.json()
          if (!response.ok) throw new Error(info.error)
          result.textContent =
            info.saved +
            (info.saved === 1 ? ' picture · ' : ' pictures · ') +
            (info.total - info.saved) +
            ' missed · ' +
            info.file
        } catch (e) {
          result.textContent = e.message
          result.className = 'bad'
        } finally {
          exportStops.disabled = check.disabled = false
        }
      }
      actions.append(exportStops)
    }
    row.append(actions, result)
    box.append(row)
  }
}
async function refresh() {
  clearTimeout(poll)
  const data = await request(),
    job = data.job
  busy = job?.state === 'running'
  el('title').textContent = data.site ? data.site + ' · Field preparation' : 'Prepare a visit'
  el('path').textContent = data.root
  el('space').textContent = (data.free / 1e9).toFixed(1) + ' GB available'
  el('source').textContent = data.source
    ? 'Read-only source · ' + data.source
    : 'On Windows, drop your Robot360_Data folder onto Robot360.cmd to make a local copy. For other systems run node app.mjs connect <folder> <site>.'
  const tools = el('sourceActions')
  tools.replaceChildren()
  if (data.source) tools.append(action('Look for new runs', { action: 'scan' }, true))
  const area = el('activity')
  area.replaceChildren()
  el('sourceList').replaceChildren()
  if (job) {
    const text = job.message || (busy ? 'Working…' : '')
    if (text) area.append(make('p', text, job.state === 'failed' ? 'bad' : ''))
    if (job.log) area.append(make('pre', job.log.slice(-760)))
    for (const warning of job.warnings || []) area.append(make('p', warning, 'caution'))
    if (busy && job.action === 'copy') {
      const p = job.progress
      if (p) {
        const bar = make('progress', '')
        bar.max = p.total
        bar.value = p.done
        area.append(
          bar,
          make('div', `${p.run} · ${mb(p.done)} of ${mb(p.total)} · verifying`, 'hint'),
        )
      }
      tools.append(action('Pause', { action: 'cancel', id: job.id }))
    }
    if (job.runs) {
      const ready = job.runs.filter((r) => r.state === 'available')
      if (ready.length && job.runs.every((r) => ['local', 'available'].includes(r.state)))
        tools.append(action('Copy ' + ready.length + ' new', { action: 'copy' }))
      for (const r of job.runs)
        el('sourceList').append(make('div', r.label + ' · ' + r.state, 'station-run'))
    }
  }
  const staged = el('staged')
  staged.replaceChildren()
  for (const run of data.staged) {
    const row = make('div', '', 'station-run buttons')
    row.append(
      make('span', run),
      action('Check files', { action: 'check', run }),
      action('Process', { action: 'process', run }),
    )
    staged.append(row)
  }
  if (!data.staged.length)
    staged.append(
      make(
        'p',
        'To process locally, stage a raw session with node app.mjs stage <folder>. Use a stitched export from Studio.',
        'hint',
      ),
    )
  if (busy) poll = setTimeout(() => refresh().catch(fail), 750)
  if (lastResult !== (job?.id || 'start') && !busy) {
    lastResult = job?.id || 'start'
    await inspections()
  }
}
refresh().catch(fail)
window.feedbackContext = () => ({ where: 'Inspection wizard' })
