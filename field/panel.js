// The public launcher never loads this module. All data comes from the paired M20.
;(() => {
  const byId = (id) => document.getElementById(id)
  const dialog = byId('panel'),
    body = byId('body'),
    problem = byId('panelError')
  const groups = {
    maps: 'Maps',
    tracks: 'Paths',
    cameras: 'Camera clips',
    bags: 'Wizard paths',
    clips: 'Wizard cameras',
    record: 'Robot recordings',
    localization: 'Localization data',
  }
  let generation = 0,
    state,
    pending = false,
    timer,
    abort,
    here,
    back,
    notice = '',
    recording = false
  function el(tag, text = '', cls = '') {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    e.textContent = text
    return e
  }
  function button(text, fn, cls = 'secondary') {
    const b = el('button', text, cls)
    b.onclick = fn
    return b
  }
  function line(...nodes) {
    const box = el('div', '', 'line')
    box.append(...nodes)
    return box
  }
  const bytes = (n) =>
    n >= 1073741824
      ? (n / 1073741824).toFixed(1) + ' GiB'
      : n >= 1048576
        ? (n / 1048576).toFixed(1) + ' MiB'
        : Math.ceil(n / 1024) + ' KiB'
  const url = (op, id = '', start = 0) => '/library?' + new URLSearchParams({ op, id, start })
  function error(e) {
    if (e.name === 'AbortError') return
    problem.hidden = false
    problem.textContent = e.message
  }
  async function get(op, id) {
    const r = await fetch(url(op, id), { cache: 'no-store', signal: abort.signal })
    if (!r.ok) throw Error((await r.json()).error)
    return op === 'grid' ? r : r.json()
  }
  function clean() {
    clearTimeout(timer)
    abort?.abort()
    generation++
    body.querySelectorAll('video').forEach((v) => {
      v.pause()
      v.removeAttribute('src')
      v.load()
    })
    body.replaceChildren()
    problem.hidden = true
  }
  function view(title, parent, render) {
    if (pending) return
    clean()
    here = () => view(title, parent, render)
    back = parent
    const run = generation
    abort = new AbortController()
    byId('up').hidden = !parent
    byId('panelTitle').textContent = title
    if (!dialog.open) dialog.showModal()
    dialog.scrollTop = 0
    if (notice) {
      body.append(el('div', notice, 'notice'))
      notice = ''
    }
    const loading = el('p', 'Loading…')
    body.append(loading)
    Promise.resolve()
      .then(() => render(run))
      .catch((e) => {
        if (run === generation) error(e)
      })
      .finally(() => loading.remove())
  }
  byId('up').onclick = () => back?.()
  byId('dismiss').onclick = () => dialog.close()
  dialog.oncancel = (e) => {
    if (pending) e.preventDefault()
  }
  dialog.onclose = clean
  function confirmOp(label, detail, command, after) {
    const prev = here
    view(label, prev, () => {
      const go = button(
        label,
        async () => {
          if (pending) return
          pending = true
          go.disabled = byId('dismiss').disabled = byId('up').disabled = true
          go.textContent = 'Checking robot…'
          const run = generation
          try {
            const r = await fetch('/library', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
              body: JSON.stringify({ ...command, version: state.version, confirmed: true }),
            })
            const data = await r.json()
            if (run !== generation) return
            notice = data.message || data.error
          } catch {
            notice = 'Could not confirm the result. Check robot status before retrying.'
          } finally {
            pending = false
            byId('dismiss').disabled = byId('up').disabled = false
            if (run === generation) after()
          }
        },
        ['trash', 'stop', 'cameraStop'].includes(command.op) ? 'danger' : '',
      )
      body.append(el('p', detail), go, button('Cancel', prev))
    })
  }
  function files() {
    view('Files', null, () => {
      const box = el('div', '', 'groups')
      for (const [id, title] of Object.entries(groups)) {
        box.append(button(title, () => list(id, files), 'group'))
      }
      body.append(
        box,
        el(
          'p',
          'Open a folder to preview its files. Deleted items stay in Trash on the robot until restored.',
        ),
      )
    })
  }
  function list(id, parent) {
    const group = id.split('/')[0],
      top = id === group,
      trash = id.endsWith('/Trash')
    view(top ? groups[id] : id.split('/').pop(), parent, async (run) => {
      const reload = here
      const { files: items, free, current } = await get('list', id)
      if (generation !== run) return
      const filter = el('input')
      filter.type = 'search'
      filter.placeholder = 'Find by name'
      filter.setAttribute('aria-label', filter.placeholder)
      const today = button('Today', () => {
        onlyToday = !onlyToday
        today.setAttribute('aria-pressed', String(onlyToday))
        paint()
      })
      let onlyToday = false
      const options = line(today, button('Refresh', reload))
      if (top && !['record', 'localization'].includes(group))
        options.append(button('Trash', () => list(id + '/Trash', reload)))
      if (group === 'maps' && top)
        body.append(el('div', current ? 'Active · ' + current : 'Active map unknown', 'notice'))
      if (free !== undefined) body.append(el('p', bytes(free) + ' free on this volume'))
      body.append(options, filter)
      const rows = el('div', '', 'rows')
      function paint() {
        rows.replaceChildren()
        for (const f of items) {
          const d = new Date(f.stamp)
          if (onlyToday && d.toDateString() !== new Date().toDateString()) continue
          if (!f.name.toLowerCase().includes(filter.value.toLowerCase())) continue
          const main = button(
            '',
            () =>
              f.map
                ? mapView(f, reload)
                : f.type === 'folder'
                  ? list(f.id, reload)
                  : preview(f, reload),
            'item',
          )
          main.append(
            el('strong', (f.active ? '● ' : '') + f.name),
            el(
              'small',
              [
                f.type === 'folder' ? (f.map ? 'Map' : 'Folder') : bytes(f.bytes),
                d.toLocaleString(),
              ].join(' · '),
            ),
          )
          const row = line(main)
          if (f.mutable || f.restore)
            row.append(
              button(
                f.restore ? 'Restore' : 'Delete',
                () => move(f, reload),
                f.restore ? 'secondary' : 'remove',
              ),
            )
          rows.append(row)
        }
        if (!rows.children.length)
          rows.append(el('p', trash ? 'No matching items in Trash.' : 'No matching files.'))
      }
      filter.oninput = paint
      body.append(rows)
      paint()
    })
  }
  function move(f, after) {
    confirmOp(
      f.restore ? 'Restore' : 'Delete',
      f.restore
        ? 'Restore ' + f.name + ' to its original folder?'
        : 'Move ' + f.name + ' to Trash? This can be undone. It does not free space.',
      { op: f.restore ? 'restore' : 'trash', id: f.id, key: f.key, stamp: f.stamp },
      after,
    )
  }

  function drawLines(ctx, paths, xy) {
    for (const { points } of paths) {
      if (!points.length) continue
      ctx.lineWidth = Math.max(2, ctx.canvas.width / 300)
      ctx.strokeStyle = '#0072df'
      ctx.beginPath()
      for (const p of points) ctx.lineTo(...xy(p))
      ctx.stroke()
      for (const [point, color] of [
        [points[0], '#008368'],
        [points.at(-1), '#df5420'],
      ]) {
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(...xy(point), ctx.lineWidth * 2, 0, 2 * Math.PI)
        ctx.fill()
      }
    }
  }
  function zoomable(canvas) {
    const frame = el('div', '', 'imagebox')
    frame.append(canvas)
    let scale = 1
    const change = (n) => {
      const x = (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth
      const y = (frame.scrollTop + frame.clientHeight / 2) / frame.scrollHeight
      scale = Math.max(1, Math.min(8, n))
      canvas.style.width = canvas.style.height = scale * 100 + '%'
      frame.scrollLeft = x * frame.scrollWidth - frame.clientWidth / 2
      frame.scrollTop = y * frame.scrollHeight - frame.clientHeight / 2
    }
    body.append(
      frame,
      line(
        button('−', () => change(scale / 2)),
        button('Fit', () => change(1)),
        button('+', () => change(scale * 2)),
      ),
    )
  }
  async function grid(id, run, route = null) {
    const result = await get('grid', id)
    const data = new Uint8Array(await result.arrayBuffer())
    if (run !== generation) return
    const canvas = el('canvas')
    canvas.width = +result.headers.get('X-Grid-Width')
    canvas.height = +result.headers.get('X-Grid-Height')
    const ctx = canvas.getContext('2d')
    const img = ctx.createImageData(canvas.width, canvas.height)
    for (let i = 0; i < data.length; i++) {
      const p = 4 * i
      img.data[p] = img.data[p + 1] = img.data[p + 2] = data[i]
      img.data[p + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    const info = result.headers.get('X-Grid-Original')
    body.append(el('p', info || canvas.width + ' × ' + canvas.height + ' px · full grid'))
    zoomable(canvas)
    if (!/^maps\/[^/]+\/occ_grid\.pgm$/.test(id)) return
    const meta = await get('mapTrace', id.slice(0, id.lastIndexOf('/'))).catch(() => null)
    if (!meta || run !== generation) return
    const paths = route ? [route] : meta.paths
    if (!paths.length) return
    const factor = +result.headers.get('X-Grid-Step') || 1
    const height = +result.headers.get('X-Source-Height') || canvas.height
    if (route && meta.warning) body.append(el('p', meta.warning, 'caution'))
    if (route && factor === 1) {
      let hits = 0
      for (const [x, y] of route.points) {
        const u = Math.floor((x - meta.origin[0]) / meta.resolution)
        const v = height - 1 - Math.floor((y - meta.origin[1]) / meta.resolution)
        if (u < 0 || u >= canvas.width || v < 0 || v >= height) continue
        let found = false
        for (let j = Math.max(0, v - 2); j <= Math.min(height - 1, v + 2) && !found; j++)
          for (let i = Math.max(0, u - 2); i <= Math.min(canvas.width - 1, u + 2); i++)
            if (data[j * canvas.width + i] >= 250) {
              found = true
              break
            }
        if (found) hits++
      }
      const fraction = hits / route.points.length
      body.append(
        el(
          'p',
          Math.round(100 * fraction) +
            '% of displayed poses on open floor' +
            (fraction < 0.95 ? ' · Check alignment' : ''),
          fraction < 0.95 ? 'caution' : '',
        ),
      )
    }
    let visible = true
    const draw = () => {
      ctx.putImageData(img, 0, 0)
      if (visible)
        drawLines(ctx, paths, ([x, y]) => [
          (x - meta.origin[0]) / meta.resolution / factor,
          (height - (y - meta.origin[1]) / meta.resolution) / factor,
        ])
    }
    draw()
    const toggle = button('Hide path', () => {
      visible = !visible
      draw()
      toggle.textContent = visible ? 'Hide path' : 'Show path'
    })
    body.append(line(toggle, el('small', 'Green start · Orange end')))
  }
  function mapView(f, parent) {
    view(f.name, parent, async (run) => {
      const self = here
      const options = line(button('Browse files', () => list(f.id, self)))
      const meta = await get('mapTrace', f.id).catch(() => null)
      if (generation !== run) return
      if (meta?.warning) body.append(el('p', meta.warning, 'caution'))
      if (!f.active && !meta?.warning)
        options.append(
          button(
            'Load map',
            () =>
              confirmOp(
                'Load map',
                'Use ' +
                  f.name +
                  ' for navigation? Keep the robot stationary. This changes localization. Verify it on the controller before moving.',
                { op: 'apply', id: f.id, key: f.key, stamp: f.stamp },
                parent,
              ),
            '',
          ),
        )
      else if (f.active) options.append(el('strong', 'Active map'))
      body.append(options)
      if (meta?.paths?.length)
        body.append(
          el(
            'p',
            meta.paths.reduce((n, p) => n + p.count, 0) +
              ' poses · ' +
              Math.round(meta.paths.reduce((n, p) => n + p.distance, 0)) +
              ' m estimated' +
              (meta.warning ? ' · unreliable' : ''),
          ),
        )
      await grid(f.id + '/occ_grid.pgm', run)
    })
  }
  function preview(f, parent) {
    view(f.name, parent, async (run) => {
      const download = el('a', 'Download original · ' + bytes(f.bytes), 'download')
      download.href = url('download', f.id)
      download.download = f.name
      body.append(download)
      if (f.type === 'grid') return grid(f.id, run)
      if (f.type === 'video') {
        const v = el('video')
        v.controls = v.playsInline = true
        v.preload = 'metadata'
        const mark = el('p')
        let pos = 0
        const play = (n) => {
          pos = Math.max(n, 0)
          mark.textContent = 'One-minute preview from ' + Math.floor(pos / 60) + ':00'
          v.src = url('play', f.id, pos)
          v.onerror = () => {
            mark.textContent =
              'No playable frames here. Try the previous minute or download the clip.'
          }
        }
        play(0)
        body.append(
          v,
          mark,
          line(
            button('− 1 min', () => play(pos - 60)),
            button('+ 1 min', () => play(pos + 60)),
          ),
        )
        return
      }
      if (f.type === 'path') {
        const route = await get('trace', f.id)
        if (run !== generation) return
        const pts = route.points
        if (!pts.length) throw Error('No usable map-frame poses in this file.')
        body.append(el('p', route.count + ' poses · ' + route.source))
        if (route.map) {
          const previous = here
          body.append(
            button('View on ' + route.map, () =>
              view(route.map, previous, (k) =>
                grid('maps/' + route.map + '/occ_grid.pgm', k, route),
              ),
            ),
          )
        }
        if (!route.map) body.append(el('p', 'No verified map link. Showing the path alone.'))
        const xs = pts.map((p) => p[0]),
          ys = pts.map((p) => p[1])
        const x = Math.min(...xs),
          y = Math.min(...ys)
        const width = Math.max(...xs) - x,
          height = Math.max(...ys) - y
        const scale = 900 / Math.max(width, height, 0.01)
        const canvas = el('canvas')
        canvas.width = canvas.height = 1000
        drawLines(canvas.getContext('2d'), [route], ([a, b]) => [
          500 + (a - x - width / 2) * scale,
          500 - (b - y - height / 2) * scale,
        ])
        body.append(el('p', 'Recorded path · Green start · Orange end'))
        zoomable(canvas)
        return
      }
      if (/\.(png|jpeg|jpg)$/i.test(f.name)) {
        const img = el('img')
        img.src = url('image', f.id)
        img.alt = f.name
        body.append(img)
        return
      }
      const info = await get('info', f.id)
      if (run === generation)
        body.append(
          el('pre', info.text || 'Preview unavailable. Download the original to inspect it.'),
        )
    })
  }

  function record() {
    view('Record', null, async (run) => {
      const place = el('div')
      body.append(place)
      let choice = 'both',
        layout = ''
      const step = async () => {
        if (run !== generation) return
        try {
          const s = await get('status')
          if (run !== generation) return
          const cams = s.cameras
          recording = s.tracking || cams.length > 0
          byId('recordButton').textContent = recording ? '● Recording' : 'Record'
          const pathText = s.tracking
            ? 'Recording · ' + (s.bytes ? bytes(s.bytes) : 'Waiting for data')
            : 'Ready'
          const nextLayout = JSON.stringify([
            s.folder,
            s.tracking,
            s.last,
            s.configured,
            cams.map((c) => [c.name, c.receiving]),
            state.phase,
          ])
          if (nextLayout === layout) {
            const bytesText = place.querySelector('[data-size]')
            if (bytesText) bytesText.textContent = pathText
            for (const image of place.querySelectorAll('img'))
              image.src = url('live', image.dataset.camera, Date.now())
            problem.hidden = true
            return
          }
          const pathOp = s.tracking ? 'stop' : 'start'
          const cameraOp = cams.length ? 'cameraStop' : 'cameraStart'
          const route = el('section')
          route.append(
            el('h3', 'Robot path'),
            el('p', pathText),
            button(
              s.tracking ? 'Stop path' : 'Record path',
              () =>
                confirmOp(
                  s.tracking ? 'Stop path' : 'Record path',
                  s.tracking
                    ? 'Close the current path log? Check the saved poses in Files.'
                    : 'Confirm the robot is localized on the correct map and the Wizard is idle. Field logs poses without driving the robot.',
                  { op: pathOp },
                  record,
                ),
              s.tracking ? 'danger' : '',
            ),
          )
          if (s.folder && !s.tracking)
            route.append(button('Open last path folder', () => list('tracks/' + s.folder, record)))
          if (state.phase === 'building' && !s.tracking)
            route.replaceChildren(
              el('h3', 'Mapping path'),
              el('p', 'Saved with the map. Review it in Files after you stop mapping.'),
            )
          if (state.phase !== 'building') route.querySelector('p').dataset.size = ''
          const cameras = el('section')
          cameras.append(el('h3', 'Robot cameras'))
          if (s.last) cameras.append(el('p', s.last))
          if (!cams.length) {
            const picker = el('select')
            picker.setAttribute('aria-label', 'Select cameras')
            for (const cam of s.configured.length === 2
              ? ['both', ...s.configured]
              : s.configured) {
              const option = el(
                'option',
                { front: 'Front', rear: 'Rear', both: 'Both cameras' }[cam],
              )
              option.value = cam
              picker.append(option)
            }
            if (!s.configured.length)
              cameras.append(el('p', 'Camera addresses are not configured.'))
            else {
              if (s.configured.length === 1) choice = s.configured[0]
              picker.value = choice
              picker.onchange = () => {
                choice = picker.value
              }
              cameras.append(picker)
            }
          }
          const feeds = el('div', '', 'feeds')
          for (const cam of cams) {
            const tile = el('div')
            feeds.append(tile)
            tile.append(
              el('p', cam.name + ' · ' + (cam.receiving ? 'Recording' : 'Waiting for frames')),
            )
            if (cam.receiving) {
              const image = el('img')
              image.dataset.camera = cam.name
              image.alt = cam.name + ' camera'
              image.src = url('live', cam.name, Date.now())
              tile.append(image)
            }
          }
          if (s.configured.length)
            cameras.append(
              button(
                cams.length ? 'Stop cameras' : 'Record cameras',
                () =>
                  confirmOp(
                    cams.length ? 'Stop cameras' : 'Record cameras',
                    cams.length
                      ? 'Finish and save the camera clips?'
                      : 'Record ' +
                          choice +
                          ' on the M20? Keep the Wizard idle. The low-rate preview does not set the recording quality.',
                    { op: cameraOp, choice },
                    record,
                  ),
                cams.length ? 'danger' : '',
              ),
            )
          cameras.append(feeds)
          cameras.append(button('Saved clips', () => list('cameras', record)))
          layout = nextLayout
          place.replaceChildren(route, cameras)
          problem.hidden = true
        } catch (e) {
          if (run === generation) error(e)
        }
        if (run === generation) timer = setTimeout(step, 2000)
      }
      await step()
    })
  }
  byId('filesButton').onclick = files
  byId('recordButton').onclick = record
  let healthKey
  function checkHealth(s) {
    if (!s || s.practice || !['idle', 'finished', 'connected'].includes(s.phase)) return
    const key = s.version + '/' + Math.floor(Date.now() / 30000)
    if (healthKey === key) return
    healthKey = key
    fetch(url('health'), { cache: 'no-store' })
      .then((r) => r.json())
      .then((info) => {
        if (healthKey !== key) return
        byId('health').hidden = !info.warning
        byId('health').textContent = info.warning
          ? 'Active map · ' + info.active + ' · ' + info.warning
          : ''
        if (s.phase === 'finished' && (!info.warning || s.result !== info.active)) {
          byId('phase').textContent = 'Map saved'
          byId('mapLabel').textContent = 'Last walk'
        }
        if (info.warning && s.result === info.active) {
          byId('phase').textContent = 'Check tracking'
          byId('mapLabel').textContent = 'Saved map'
        }
      })
      .catch(() => {})
  }
  window.fieldPanel = {
    update(s) {
      if (state?.phase !== s.phase && ['starting', 'building', 'checking'].includes(s.phase)) {
        healthKey = null
        byId('health').hidden = true
      }
      state = s
      byId('tools').hidden = s.practice
      if (!dialog.open) byId('recordButton').textContent = s.recording ? '● Recording' : 'Record'
      byId('recordButton').disabled =
        !s.recording && !['idle', 'connected', 'finished', 'building'].includes(s.phase)
      checkHealth(s)
    },
    reset() {
      clean()
      dialog.close()
      state = null
      healthKey = null
      byId('health').hidden = true
      notice = ''
      byId('tools').hidden = true
    },
  }
})()
