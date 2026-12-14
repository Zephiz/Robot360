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
const off = { off: 'Connect a processed site first.' }
const nav = R360Nav.mount(el('navSlot'), {
  page: 'prepare',
  links: { site: off, 360: off, compare: off, report: off },
})
const mb = (n) => (n / 1e6).toFixed(0) + ' MB'
let busy = false,
  poll,
  lastResult
const fail = (e) => el('activity').replaceChildren(make('p', e.message, 'bad'))
const capture = async (name, body = {}) => {
  const response = await fetch('/api/capture/' + name, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Robot360-Action': 'capture' },
    body: JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Could not update workspace.')
  return data
}
let currentRoot = ''
function setFolderNote(text, style = 'hint', extra = null) {
  const box = el('folderStatus')
  box.className = style
  box.replaceChildren(text)
  if (extra) box.append(' ', extra)
}
async function relaunchNow(btn) {
  btn.disabled = true
  btn.textContent = 'Restarting…'
  try {
    await capture('relaunch')
    setFolderNote('Restarting Robot360 into the new workspace…')
    await new Promise((r) => setTimeout(r, 1500))
    for (let i = 0; i < 40; i++) {
      try {
        const s = await fetch('/api/capture/status', {
          method: 'POST',
          headers: { 'X-Robot360-Action': 'capture' },
          body: '{}',
        })
        if (s.ok) return location.reload()
      } catch {
        // Wait for relaunched server to bind.
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    setFolderNote('Reopen Robot360.cmd to finish switching workspace.', 'caution')
  } catch (e) {
    setFolderNote(e.message, 'bad')
    btn.disabled = false
    btn.textContent = 'Restart now'
  }
}
async function applyWorkspace(path) {
  el('folderChoices').replaceChildren()
  setFolderNote('Saving workspace…')
  try {
    const res = await capture('setDataRoot', { path })
    if (res.canRestart) {
      const btn = make('button', 'Restart now', 'small on')
      btn.onclick = () => relaunchNow(btn)
      setFolderNote(res.out, 'hint', btn)
    } else {
      setFolderNote(res.out, 'hint')
    }
  } catch (e) {
    setFolderNote(e.message, 'bad')
  }
}
el('chooseFolder').onclick = async () => {
  const btn = el('chooseFolder')
  btn.disabled = true
  el('folderChoices').replaceChildren()
  setFolderNote('Opening folder picker…')
  try {
    const picked = await capture('pickWorkspace')
    if (picked.ok && picked.path) {
      await applyWorkspace(picked.path)
      return
    }
    if (picked.cancelled) {
      setFolderNote('')
      return
    }
    const typed = prompt(
      'Paste the full path of your Sync_Workspace folder (containing sessions).',
      currentRoot,
    )
    if (typed?.trim()) await applyWorkspace(typed.trim())
    else setFolderNote('')
  } catch (e) {
    setFolderNote(e.message, 'bad')
  } finally {
    btn.disabled = false
  }
}
el('findDrive').onclick = async () => {
  const btn = el('findDrive')
  const list = el('folderChoices')
  btn.disabled = true
  list.replaceChildren()
  setFolderNote('Searching Google Drive folders…')
  try {
    const res = await capture('findWorkspaces')
    const found = res.candidates || []
    if (!found.length) {
      setFolderNote(
        'No shared workspace found in standard Google Drive folders. Use Choose folder… to pick it manually.',
        'caution',
      )
      return
    }
    const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase()
    setFolderNote(
      found.length === 1
        ? same(found[0], res.current)
          ? 'Already using the workspace found on Google Drive.'
          : 'Found 1 shared workspace on Google Drive:'
        : `Found ${found.length} shared workspaces on Google Drive:`,
    )
    for (const dir of found) {
      const row = make('div', '', 'station-run')
      row.append(make('code', dir))
      const bar = make('div', '', 'buttons')
      if (same(dir, res.current)) {
        bar.append(make('span', 'Current working folder', 'hint'))
      } else {
        const use = make('button', 'Use this folder', 'small on')
        use.onclick = () => applyWorkspace(dir)
        bar.append(use)
      }
      row.append(bar)
      list.append(row)
    }
  } catch (e) {
    setFolderNote(e.message, 'bad')
  } finally {
    btn.disabled = false
  }
}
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
      exportStops.title = 'Create stops.json and full-size pictures from this visit.'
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
  currentRoot = data.root || ''
  el('path').textContent = data.root
  el('space').textContent = (data.free / 1e9).toFixed(1) + ' GB available'
  document.querySelector('.local-tag').textContent = data.shared
    ? 'Shared workspace'
    : 'This computer'
  el('source').textContent = data.shared
    ? 'Visits, site changes and team feedback use the shared folder. Refresh runs on Site after Drive finishes syncing.'
    : data.source
      ? 'Read-only source · ' + data.source
      : 'Drop your data folder onto Robot360.cmd to open it as a shared workspace, or use node app.mjs connect for a separate copy.'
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
