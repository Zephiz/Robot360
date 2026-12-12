import { panorama } from './panorama.js'
const $ = (s) => document.querySelector(s)
const video = $('#primary video'),
  other = $('#secondary video'),
  dialog = $('dialog'),
  panel = $('#panel')
const select = $('#runs'),
  seek = $('#seek')
let data,
  points,
  notes,
  library,
  base,
  frame = 0,
  otherTrack,
  otherData,
  marker,
  mapping,
  version = 0
const view = panorama(video, $('#primary canvas'), () => {
  $('#hint').hidden = true
  update()
})
let alt
const text = (sel, s) => {
  $(sel).textContent = s
}
const node = (tag, content, cls) => {
  const el = document.createElement(tag)
  if (content !== undefined) el.textContent = content
  if (cls) el.className = cls
  return el
}
function notice(s) {
  $('#notice').hidden = !s
  text('#notice', s)
}
function error(e) {
  if (dialog.open) text('#error', e.message)
  else notice(e.message)
}
window.addEventListener('unhandledrejection', (e) => error(e.reason))
async function api(path, input) {
  const r = await fetch(
    path,
    input === undefined
      ? {}
      : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
  )
  const result = await r.json()
  if (!r.ok) throw new Error(result.error)
  return result
}
function button(label, fn, cls) {
  const b = node('button', label, cls)
  b.onclick = async () => {
    b.disabled = true
    try {
      await fn()
    } catch (e) {
      error(e)
    } finally {
      b.disabled = false
    }
  }
  return b
}
function open(title) {
  video.pause()
  text('#error', '')
  text('#heading', title)
  panel.replaceChildren()
  if (!dialog.open) dialog.showModal()
}
$('#close').onclick = () => dialog.close()
const clock = (t) =>
  [Math.floor(t / 60), Math.floor(t % 60)].map((n) => String(n).padStart(2, '0')).join(':')
const mb = (n) => (n / 1048576).toFixed(1) + ' MiB'
const angle = (v) => ((v % 360) + 360) % 360

function route() {
  $('#map').onclick = null
  const svg = $('#map')
  svg.replaceChildren()
  marker = null
  if (!data.located) return
  const min = [Infinity, Infinity],
    max = [-Infinity, -Infinity]
  for (const p of points)
    if (p)
      for (const i of [0, 1]) {
        min[i] = Math.min(min[i], p[i])
        max[i] = Math.max(max[i], p[i])
      }
  const scale = Math.min(266 / Math.max(1, max[0] - min[0]), 146 / Math.max(1, max[1] - min[1]))
  mapping = (p) => [
    160 + (p[0] - (max[0] + min[0]) / 2) * scale,
    100 - (p[1] - (max[1] + min[1]) / 2) * scale,
  ]
  function shape(tag, props) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [k, v] of Object.entries(props)) el.setAttribute(k, v)
    svg.append(el)
    return el
  }
  let d = '',
    last
  for (const p of points) {
    if (!p) {
      last = null
      continue
    }
    const [x, y] = mapping(p)
    if (last && Math.hypot(x - last[0], y - last[1]) < 0.7) continue
    d += (last ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)
    last = [x, y]
  }
  shape('path', {
    d,
    stroke: '#148a7c',
    'stroke-width': 4,
    fill: 'none',
    'stroke-linecap': 'round',
  })
  for (const [i, s] of data.stops.entries()) {
    const [x, y] = mapping(points[s.frame])
    shape('circle', { cx: x, cy: y, r: 10, fill: '#fff', stroke: '#076959', 'stroke-width': 2 })
    shape('text', {
      x,
      y: y + 4,
      'text-anchor': 'middle',
      'font-size': 11,
      'font-weight': 700,
      fill: '#07584d',
    }).textContent = i + 1
  }
  marker = shape('path', {
    d: 'M15 0 L-9 -9 L-5 0 L-9 9 Z',
    fill: '#ea7b14',
    stroke: 'white',
    'stroke-width': 2,
  })
  svg.onclick = (e) => {
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(
      svg.getScreenCTM().inverse(),
    )
    let best = 22,
      index
    for (let i = 0; i < points.length; i++) {
      if (!points[i]) continue
      const q = mapping(points[i]),
        distance = Math.hypot(x - q[0], y - q[1])
      if (distance < best) {
        best = distance
        index = i
      }
    }
    if (index !== undefined) jump(index)
  }
}
function jump(i) {
  video.pause()
  video.currentTime = i / data.fps
  update(i)
}
function update(i = frame) {
  if (!data) return
  frame = Math.max(0, Math.min(i, data.frames - 1))
  const p = points[frame]
  const heading = p ? angle(p[2] + p[3] - (view?.yaw ?? 0)) : null
  if (marker) {
    marker.setAttribute('visibility', p ? 'visible' : 'hidden')
    if (p)
      marker.setAttribute('transform', `translate(${mapping(p).join(' ')}) rotate(${-heading})`)
  }
  $('#missing').hidden = !!p
  text('#position', p ? `X ${p[0].toFixed(2)}   Y ${p[1].toFixed(2)} m` : 'No pose at this frame')
  text('#bearing', p ? 'View ' + (Math.round(heading) % 360) + '°' : '—')
  seek.value = frame
  text('#time', clock(frame / data.fps))
  for (const [j, stop] of data.stops.entries()) {
    const active =
      frame >= Math.round(stop.from * data.fps) && frame <= Math.round(stop.to * data.fps)
    $('#stops').children[j]?.classList.toggle('active', active)
  }
  if (otherTrack) match(p, heading)
}
function match(p, heading) {
  let best = 0.5,
    j = -1
  if (p)
    for (let i = 0; i < otherTrack.length; i++) {
      const q = otherTrack[i]
      if (!q) continue
      const dist = Math.hypot(q[0] - p[0], q[1] - p[1])
      if (
        dist < best ||
        (dist === best &&
          (j === -1 ||
            Math.abs(i / otherData.fps - frame / data.fps) <
              Math.abs(j / otherData.fps - frame / data.fps)))
      ) {
        best = dist
        j = i
      }
    }
  $('#secondary canvas').hidden = j === -1
  if (j === -1) {
    text('#otherLabel', 'No match within 0.5 m')
    return
  }
  const q = otherTrack[j]
  Object.assign(alt, { yaw: q[2] + q[3] - heading, pitch: view.pitch, fov: view.fov })
  alt.draw()
  const time = j / otherData.fps
  if (Math.abs(other.currentTime - time) > 0.4 / otherData.fps) other.currentTime = time
  text('#otherLabel', otherData.title + ' · ' + best.toFixed(2) + ' m apart')
}
function closeCompare() {
  otherTrack = null
  $('#secondary').hidden = true
  other.removeAttribute('src')
  other.load()
  text('#compare', 'Compare visits')
}
$('#compare').onclick = () => {
  if (otherTrack) return closeCompare()
  open('Compare visits')
  const choices = library.captures.filter(
    (c) =>
      !c.archived &&
      c.id !== data.id &&
      data.map &&
      data.floor &&
      data.site &&
      ['site', 'floor', 'map'].every((k) => data[k] === c[k]),
  )
  panel.append(
    node(
      'p',
      'Use visits on the same site, floor and map. Select a run only if both use the same coordinate frame. Comparison follows the nearest position within 0.5 m.',
    ),
  )
  for (const c of choices)
    panel.append(
      button(c.title + ' · ' + c.start, async () => {
        if (!view) throw new Error('Comparison needs WebGL.')
        alt ??= panorama(other, $('#secondary canvas'), () => {})
        if (!alt) throw new Error('Comparison needs WebGL.')
        const track = await api('/data/' + c.id + '/track.json')
        otherData = c
        otherTrack = track
        other.src = '/data/' + c.id + '/pano.mp4'
        $('#secondary').hidden = false
        text('#compare', 'End comparison')
        dialog.close()
        update()
      }),
    )
  if (
    !choices.length &&
    data.sample &&
    data.map === 'synthetic-bay' &&
    data.title === 'Service bay'
  ) {
    panel.append(
      button(
        'Generate a return visit',
        async () => {
          await transfer('', false, true)
          if (!dialog.open) $('#compare').click()
        },
        'primary',
      ),
    )
  } else if (!choices.length)
    panel.append(node('p', 'No other active visit shares these identifiers.', 'warn'))
}
other.onloadeddata = other.onseeked = () => {
  alt?.draw(true)
}
function draw(t = video.currentTime) {
  view?.draw(true)
  if (data) update(Math.floor(t * data.fps + 0.001))
}
video.onloadeddata = video.onseeked = () => draw()
video.onerror = () =>
  notice('Video unavailable. Check playback support and restore the saved copy if needed.')
if (video.requestVideoFrameCallback) {
  function next(_, info) {
    draw(info.mediaTime)
    video.requestVideoFrameCallback(next)
  }
  video.requestVideoFrameCallback(next)
} else video.ontimeupdate = () => draw()
video.onplay = video.onpause = () => {
  text('#play', video.paused ? '▶' : 'Ⅱ')
  $('#play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause')
  $('#hint').hidden = true
}
$('#play').onclick = () => (video.paused ? video.play() : video.pause())
$('#speed').onchange = (e) => {
  video.playbackRate = parseFloat(e.target.value)
}
seek.oninput = () => jump(+seek.value)
$('#reset').onclick = () => {
  if (view) {
    Object.assign(view, { yaw: points[frame]?.[3] ?? 0, pitch: 0, fov: 70 })
    view.draw()
    update()
  }
}
$('#full').onclick = () =>
  document.fullscreenElement ? document.exitFullscreen() : $('.stage').requestFullscreen()
function tabs(show) {
  $('#showStops').setAttribute('aria-pressed', !show)
  $('#showNotes').setAttribute('aria-pressed', show)
  $('#notes').hidden = !show
  $('#stops').hidden = show
}
$('#showStops').onclick = () => tabs(false)
$('#showNotes').onclick = () => tabs(true)
function listNotes() {
  const el = $('#notes')
  el.replaceChildren()
  text('#showNotes', `Findings (${notes.length})`)
  if (!notes.length)
    el.append(node('p', 'Pause at a detail and choose Add finding to save its viewpoint.'))
  for (const note of notes) {
    const box = node('article', undefined, 'finding'),
      row = node('div', undefined, 'row')
    row.append(
      node('strong', note.done ? 'Resolved' : 'Open'),
      node('small', clock(note.frame / data.fps)),
      node('span', '', 'spacer'),
      button('Show view', () => {
        if (view) {
          Object.assign(view, { yaw: note.yaw, pitch: note.pitch })
          view.draw()
        }
        jump(note.frame)
        $('.stage').scrollIntoView({ block: 'nearest' })
      }),
      button(note.done ? 'Reopen' : 'Resolve', async () => {
        const id = data.id
        const items = await api('/api/findings', {
          id,
          key: note.key,
          revision: note.revision,
          done: !note.done,
        })
        if (data.id === id) {
          notes = items
          listNotes()
        }
      }),
    )
    box.append(row, node('p', note.text))
    el.append(box)
  }
}
$('#add').onclick = () => {
  open('Add finding')
  const input = node('textarea')
  input.rows = 4
  input.maxLength = 1000
  input.placeholder = 'What needs attention?'
  const draft = {
    id: data.id,
    key: crypto.randomUUID(),
    frame,
    yaw: view?.yaw ?? 0,
    pitch: view?.pitch ?? 0,
  }
  panel.append(
    node('p', clock(frame / data.fps) + ' · ' + $('#position').textContent),
    input,
    button(
      'Save finding',
      async () => {
        notes = await api('/api/findings', { ...draft, text: input.value.trim() })
        listNotes()
        tabs(true)
        dialog.close()
      },
      'primary',
    ),
  )
  input.focus()
}
$('#quality').onclick = () => {
  open('Run checks')
  panel.append(
    node(
      'p',
      `${data.width} × ${data.height} · ${data.fps.toFixed(2)} fps · ${mb(data.bytes)}\n${data.frames} frames decoded at import. ${data.located} have a position.`,
    ),
    node(
      'p',
      'A position is an estimate. Check clock sync, mount alignment and map scale against field references.',
    ),
  )
  for (const [a, b] of data.gaps.slice(0, 50))
    panel.append(
      button(`Missing pose · ${clock(a / data.fps)} – ${clock((b + 1) / data.fps)}`, () => {
        dialog.close()
        jump(a)
      }),
    )
  if (data.gaps.length > 50) panel.append(node('small', 'First 50 intervals shown.'))
  panel.append(node('small', 'SHA-256 · ' + data.hash))
}
async function show(id) {
  const token = ++version
  video.pause()
  closeCompare()
  $('#review').hidden = true
  $('#empty').hidden = !!id
  if (!id) return
  const path = '/data/' + id + '/'
  const loaded = await Promise.all([
    api(path + 'capture.json'),
    api(path + 'track.json'),
    api('/api/findings/' + id),
  ])
  if (token !== version) return
  ;[data, points, notes] = loaded
  base = path
  select.value = id
  text('#title', data.title)
  text(
    '#crumb',
    [data.site, data.floor, data.route, data.start?.replace('T', ' ')]
      .filter(Boolean)
      .join('   /   ') || 'Local run',
  )
  text('#kind', !view ? 'Flat video' : data.sample ? 'Synthetic · 360°' : '360°')
  $('#hint').hidden = !view
  $('#reset').hidden = !view
  text('#length', clock(data.duration))
  text('#distance', data.located ? data.distance.toFixed(1) + ' m tracked' : 'Unlocated')
  text('#quality', data.gaps.length ? data.gaps.length + ' pose gaps' : '✓ All frames located')
  $('#quality').classList.toggle('warn', !!data.gaps.length)
  seek.max = data.frames - 1
  $('#stops').replaceChildren()
  text('#showStops', `Stops (${data.stops.length})`)
  $('#download').href = path + 'stops.json'
  if (!data.stops.length)
    $('#stops').append(node('p', 'No stationary holds of two seconds or longer.'))
  for (const [i, s] of data.stops.entries()) {
    const card = button('', () => jump(s.frame), 'card'),
      img = new Image(),
      row = node('span', undefined, 'row')
    img.alt = ''
    img.loading = 'lazy'
    img.src = path + s.still
    row.append(
      node('strong', `${s.tp ? 'Task ' + s.tp : 'Stop ' + (i + 1)} · ${clock(s.t)}`),
      node('small', s.noHold ? 'No hold' : (s.to - s.from).toFixed(1) + ' s hold'),
    )
    card.append(img, row)
    $('#stops').append(card)
  }
  if (view) Object.assign(view, { yaw: points[0]?.[3] ?? 0, pitch: 0, fov: 70 })
  route()
  listNotes()
  tabs(false)
  $('#review').hidden = false
  video.src = base + 'pano.mp4'
  video.playbackRate = parseFloat($('#speed').value)
  update(0)
}
select.onchange = () => show(select.value)
async function refresh(id) {
  library = await api('/api/library')
  const active = library.captures.filter((c) => !c.archived)
  select.replaceChildren(...active.map((c) => new Option(c.title, c.id)))
  notice(
    [
      library.partial ? `${library.partial} unfinished. Retry the same source in Import run.` : '',
      library.damaged.length ? 'Damaged run detected. Restore from backup.' : '',
    ]
      .filter(Boolean)
      .join(' '),
  )
  await show(active.find((c) => c.id === id)?.id ?? active[0]?.id)
}
$('#library').onclick = async () => {
  open('All runs')
  library = await api('/api/library')
  panel.append(node('p', 'Runs stay on this computer. Archiving hides a run and keeps its files.'))
  for (const c of library.captures) {
    const row = node('div', undefined, 'row')
    row.append(
      node('strong', c.title + (c.archived ? ' · Archived' : '')),
      node('small', mb(c.bytes)),
    )
    if (!c.archived)
      row.append(
        button('Review', async () => {
          dialog.close()
          await show(c.id)
        }),
      )
    row.append(
      button(c.archived ? 'Restore' : 'Archive', async () => {
        await api('/api/archive', { id: c.id, hidden: !c.archived })
        dialog.close()
        await refresh(c.archived ? c.id : data?.id)
      }),
    )
    panel.append(row)
  }
}
let busy = false
dialog.oncancel = (e) => {
  if (busy) e.preventDefault()
}
async function transfer(name, preview, sample = false) {
  busy = true
  $('#close').disabled = true
  const line = node('p', 'Inspecting…'),
    progress = node('progress')
  panel.replaceChildren(
    line,
    progress,
    button('Stop', () => api('/api/stop', {})),
  )
  const timer = setInterval(async () => {
    const job = await api('/api/status')
    if (job.busy) {
      line.textContent = job.phase
      if (Number.isFinite(job.fraction)) progress.value = job.fraction
    }
  }, 450)
  try {
    const r = await api(sample ? '/api/sample' : preview ? '/api/preview' : '/api/import', { name })
    if (preview) {
      panel.replaceChildren(
        node('strong', r.title),
        node(
          'p',
          `${r.width} × ${r.height} · ${clock(r.duration)} · ${mb(r.bytes)}\n${r.stops.length} stops · ${r.located} of ${r.frames} frames located.\nThe original folder stays unchanged.`,
        ),
        button('Save local copy', () => transfer(name, false), 'primary'),
      )
    } else {
      dialog.close()
      await refresh(r.id)
      notice(r.phase + ' · Local copy only')
    }
  } catch (err) {
    panel.replaceChildren(
      node('p', err.message),
      button('Retry', () => transfer(name, preview, sample)),
    )
  } finally {
    clearInterval(timer)
    busy = false
    $('#close').disabled = false
  }
}
$('#import').onclick = async () => {
  open('Import run')
  const { folders, inbox } = await api('/api/library')
  panel.append(
    node(
      'p',
      'Place one copied session folder per run inside the inbox. Use a processed viewer or pano.mp4 with optional poses.json.',
    ),
    node('small', inbox),
  )
  const options = node('select')
  options.setAttribute('aria-label', 'Inbox folder')
  for (const name of folders) options.add(new Option(name, name))
  if (folders.length)
    panel.append(
      options,
      button('Preview import', () => transfer(options.value, true), 'primary'),
    )
  else panel.append(node('p', 'The inbox is empty.', 'warn'))
  panel.append(button('Refresh folders', () => $('#import').click()))
}
await refresh()
