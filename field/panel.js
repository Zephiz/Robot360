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
            if (command.op === 'apply') window.dispatchEvent(new Event('field-map-changed'))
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
          const kind = f.map ? 'Map' : f.type === 'folder' ? 'Folder' : bytes(f.bytes)
          main.append(
            el('strong', (f.active ? '● ' : '') + f.name),
            el(
              'small',
              (f.linked ? 'Session · ' : '') +
                (f.restriction ? 'Preview only' : kind) +
                ' · ' +
                d.toLocaleString(),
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
  async function grid(id, run, route = null, mapInfo) {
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
    const meta =
      mapInfo === undefined
        ? await get('mapTrace', id.slice(0, id.lastIndexOf('/'))).catch(() => null)
        : mapInfo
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
      if (f.restriction) body.append(el('p', f.restriction, 'notice'))
      else if (!meta)
        body.append(
          el('p', 'Cannot verify map coordinates. Check the map files before loading.', 'caution'),
        )
      if (!f.active && !f.restriction && meta && !meta.warning)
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
      await grid(f.id + '/occ_grid.pgm', run, null, meta)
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
  byId('sessionsButton').onclick = sessions
  function input(placeholder, maxLength = 24) {
    const node = el('input')
    node.maxLength = maxLength
    node.placeholder = placeholder
    node.setAttribute('aria-label', placeholder)
    return node
  }
  async function saveSession(command) {
    if (pending) return
    const run = generation
    pending = true
    byId('dismiss').disabled = byId('up').disabled = body.inert = true
    try {
      const response = await fetch('/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
        body: JSON.stringify({ ...command, confirmed: true, version: state.version }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error)
      if (run === generation) return data.session.id
    } catch (e) {
      if (run === generation) error(e)
    } finally {
      pending = false
      byId('dismiss').disabled = byId('up').disabled = body.inert = false
    }
  }
  const groupTitle = (g) => [g.site, g.floor].filter(Boolean).join(' · ')
  function sessions() {
    view('Mapping sessions', null, async (run) => {
      const groups = await get('sessions')
      if (run !== generation) return
      body.append(
        el('p', 'Group walks by site. Add another section now or come back later.'),
        button(
          'New session',
          () => {
            view('New session', sessions, () => {
              const site = input('Site'),
                floor = input('Floor (optional)')
              body.append(
                site,
                floor,
                button(
                  'Create session',
                  async () => {
                    const id = await saveSession({
                      op: 'createSession',
                      site: site.value,
                      floor: floor.value,
                    })
                    if (id) sessionView(id)
                  },
                  '',
                ),
              )
            })
          },
          '',
        ),
      )
      for (const g of groups) {
        const b = button(groupTitle(g), () => sessionView(g.id), 'item')
        b.append(
          el(
            'small',
            new Date(g.created).toLocaleString() +
              ' · ' +
              g.sections.length +
              ' sections' +
              (g.preview ? ' · Preview' : ''),
          ),
        )
        body.append(b)
      }
    })
  }
  function sessionView(id) {
    view('Session', sessions, async (run) => {
      const reload = here
      const [groups, { files }] = await Promise.all([get('sessions'), get('list', 'maps')])
      if (run !== generation) return
      const group = groups.find((g) => g.id === id)
      if (!group) throw Error('Reopen the session list.')
      byId('panelTitle').textContent = groupTitle(group)
      const edit = async (op, map, label, extra = {}) => {
        if (await saveSession({ op, map, label, id, revision: group.revision, ...extra })) reload()
      }
      const start = button(
        'New section',
        async () => {
          if (await window.beginSection(group)) {
            dialog.close()
            byId('section').focus()
          } else error(Error('Finish the current walk first.'))
        },
        '',
      )
      start.disabled = !['finished', 'idle'].includes(state.phase) || state.busy
      body.append(
        line(
          start,
          button('Add saved map', () => {
            view('Add saved map', reload, () => {
              const select = el('select'),
                label = input('Section name (optional)', 60)
              select.setAttribute('aria-label', 'Saved map')
              const maps = files.filter(
                (f) => f.map && !f.restriction && !group.sections.some((s) => s.map === f.name),
              )
              if (!maps.length) return body.append(el('p', 'No other saved maps available.'))
              for (const f of maps) select.add(new Option(f.name))
              body.append(
                select,
                label,
                button(
                  'Add to session',
                  () => {
                    const f = maps[select.selectedIndex]
                    edit('addSection', f.name, label.value, { key: f.key, stamp: f.stamp })
                  },
                  '',
                ),
              )
            })
          }),
        ),
      )
      if (group.preview)
        body.append(
          button('Combined preview', () => {
            view('Combined preview', reload, () => {
              const img = el('img')
              img.alt = 'Session overview for review only'
              img.onerror = () => {
                if (img.isConnected) error(Error('Preview unavailable. Reopen this session.'))
              }
              img.src = url('sessionPreview', id)
              body.append(
                el('p', group.preview),
                el(
                  'small',
                  'Saved snapshot for review only. Changes to sections do not update it.',
                ),
              )
              zoomable(img)
              const a = el('a', 'Open full size', 'download')
              a.href = img.src
              a.target = '_blank'
              a.rel = 'noopener'
              body.append(a)
            })
          }),
        )
      body.append(el('p', 'Sections link to original maps. Tap a name to inspect it.'))
      const rows = el('div', '', 'rows')
      for (const { map, label } of group.sections) {
        const file = files.find((f) => f.map && f.name === map)
        const main = button(label, () => mapView(file, reload), 'item')
        main.disabled = !file
        main.append(el('small', (file ? '' : 'Unavailable · ') + map))
        rows.append(
          line(
            main,
            button('Edit', () => {
              view('Edit section', reload, () => {
                const name = input('Section name', 60)
                name.value = label
                body.append(
                  el('p', map),
                  name,
                  button('Save name', () => edit('renameSection', map, name.value), ''),
                  button('Unlink section', () => {
                    view('Unlink section?', here, () => {
                      body.append(
                        el(
                          'p',
                          'Remove ' +
                            label +
                            ' from this session? The original map stays in Files.',
                        ),
                        button('Unlink', () => edit('unlinkSection', map, ''), 'danger'),
                      )
                    })
                  }),
                )
              })
            }),
          ),
        )
      }
      body.append(rows)
    })
  }
  byId('recordButton').onclick = record

  // ---------------- Autonomous onboard Routes ----------------
  const routeUrl = (op = 'overview', extra = {}) =>
    '/routes?' + new URLSearchParams({ op, ...extra })
  async function getRouteApi(op = 'overview', extra = {}) {
    const r = await fetch(routeUrl(op, extra), { cache: 'no-store', signal: abort.signal })
    if (!r.ok) throw Error((await r.json()).error || 'Could not load routes.')
    return op === 'grid' ? r : r.json()
  }
  async function postRouteApi(payload) {
    const r = await fetch('/routes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
      body: JSON.stringify(payload),
    })
    const data = await r.json()
    if (!r.ok) throw Error(data.error || 'Route action failed.')
    return data
  }
  const fmtElapsed = (sec) => {
    const s = Math.max(0, Number(sec) || 0)
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0')
  }
  const routeLengthM = (pts) => {
    let d = 0
    for (let i = 1; i < pts.length; i++)
      d += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    return d
  }
  const kindLabel = (pt) => {
    if (pt.kind === 3) return 'Charge'
    if (pt.kind === 1) return pt.dwellSec ? `Stop ${pt.dwellSec}s` : 'Stop'
    return 'Pass'
  }
  const runStatusLabel = (st) =>
    ({
      starting: 'Starting',
      running: 'Running onboard',
      stopping: 'Stopping',
      completed: 'Completed',
      stopped: 'Stopped',
      failed: 'Failed',
      interrupted: 'Interrupted',
    })[st] || st

  async function loadRouteGrid(mapName, run) {
    const r = await getRouteApi('grid', { map: mapName })
    const data = new Uint8Array(await r.arrayBuffer())
    if (run !== generation) return null
    const width = +r.headers.get('X-Grid-Width')
    const height = +r.headers.get('X-Grid-Height')
    const step = +r.headers.get('X-Grid-Step') || 1
    const sourceHeight = +r.headers.get('X-Source-Height') || height
    const resolution = +r.headers.get('X-Grid-Resolution')
    const origin = (r.headers.get('X-Grid-Origin') || '0,0').split(',').map(Number)
    const canvas = el('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    const img = ctx.createImageData(width, height)
    for (let i = 0; i < data.length; i++) {
      const j = i * 4
      img.data[j] = img.data[j + 1] = img.data[j + 2] = data[i]
      img.data[j + 3] = 255
    }
    const worldToPx = (x, y) => [
      (x - origin[0]) / resolution / step,
      (sourceHeight - (y - origin[1]) / resolution) / step,
    ]
    const pxToWorld = (px, py) => [
      origin[0] + px * step * resolution,
      origin[1] + (sourceHeight - py * step) * resolution,
    ]
    return {
      canvas,
      ctx,
      img,
      width,
      height,
      step,
      sourceHeight,
      resolution,
      origin,
      worldToPx,
      pxToWorld,
    }
  }

  function poseSummary(pose) {
    if (!pose) return { ok: false, text: 'Waiting for robot pose…' }
    if (pose.reloc === 0) return { ok: false, text: 'Relocalizing on map…' }
    if (pose.loc === 0) {
      const pct = Number.isFinite(pose.conf) ? ` · ${Math.round(pose.conf * 100)}%` : ''
      return { ok: true, text: `Localized${pct}` }
    }
    return { ok: false, text: 'Localization lost' }
  }

  function mapClickWorld(ev, g) {
    const r = g.canvas.getBoundingClientRect()
    if (!r.width || !r.height) return null
    const arC = g.width / g.height
    const arR = r.width / r.height
    let drawW = r.width,
      drawH = r.height,
      offX = 0,
      offY = 0
    if (arR > arC) {
      drawW = r.height * arC
      offX = (r.width - drawW) / 2
    } else {
      drawH = r.width / arC
      offY = (r.height - drawH) / 2
    }
    const lx = ev.clientX - r.left - offX
    const ly = ev.clientY - r.top - offY
    if (lx < 0 || ly < 0 || lx > drawW || ly > drawH) return null
    const px = (lx / drawW) * g.width
    const py = (ly / drawH) * g.height
    return g.pxToWorld(px, py)
  }

  function startPointPose(points) {
    if (!points?.length) return null
    const p0 = points[0]
    const p1 = points[1]
    const yaw = p1 ? Math.atan2(p1.y - p0.y, p1.x - p0.x) : Number.isFinite(p0.yaw) ? p0.yaw : 0
    return { x: p0.x, y: p0.y, z: p0.z || 0, yaw }
  }

  function drawRouteOverlay(
    g,
    points,
    { pose = null, currentIndex = -1, running = false, locPin = null } = {},
  ) {
    const { ctx, img, width, worldToPx } = g
    ctx.putImageData(img, 0, 0)
    const lw = Math.max(2, width / 160)
    if (points.length > 1) {
      ctx.lineWidth = lw
      ctx.strokeStyle = '#0d72b8'
      ctx.beginPath()
      points.forEach((pt, i) => {
        const [x, y] = worldToPx(pt.x, pt.y)
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
      })
      ctx.stroke()
    }
    const rad = Math.max(6, width / 38)
    points.forEach((pt, i) => {
      const [x, y] = worldToPx(pt.x, pt.y)
      const activePt = running && i === currentIndex
      const donePt = running && i < currentIndex
      ctx.fillStyle = activePt
        ? '#f07c19'
        : donePt
          ? '#14866d'
          : pt.kind === 3
            ? '#c98a00'
            : pt.kind === 1
              ? '#7b4cc9'
              : i === 0
                ? '#0f8a6c'
                : '#0d72b8'
      ctx.beginPath()
      ctx.arc(x, y, activePt ? rad * 1.25 : rad, 0, Math.PI * 2)
      ctx.fill()
      ctx.lineWidth = Math.max(1.5, rad / 4.5)
      ctx.strokeStyle = '#ffffff'
      ctx.stroke()
      ctx.fillStyle = '#ffffff'
      ctx.font = `700 ${Math.round(rad * 1.15)}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(String(i + 1), x, y + 0.5)
    })
    if (locPin && Number.isFinite(locPin.x) && Number.isFinite(locPin.y)) {
      const [lx, ly] = worldToPx(locPin.x, locPin.y)
      const r2 = Math.max(9, width / 26)
      ctx.save()
      ctx.strokeStyle = '#f07c19'
      ctx.lineWidth = Math.max(2.5, r2 / 4)
      ctx.beginPath()
      ctx.arc(lx, ly, r2, 0, Math.PI * 2)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(lx - r2 * 1.4, ly)
      ctx.lineTo(lx + r2 * 1.4, ly)
      ctx.moveTo(lx, ly - r2 * 1.4)
      ctx.lineTo(lx, ly + r2 * 1.4)
      ctx.stroke()
      ctx.restore()
    }
    if (pose && Number.isFinite(pose.x) && Number.isFinite(pose.y)) {
      const [rx, ry] = worldToPx(pose.x, pose.y)
      const yaw = Number(pose.yaw) || 0
      const sz = Math.max(8, width / 26)
      ctx.save()
      ctx.translate(rx, ry)
      // Canvas Y increases downward while map Y increases upward
      ctx.rotate(-yaw)
      ctx.fillStyle = pose.loc === 0 ? '#00c49a' : '#d93d32'
      ctx.strokeStyle = '#0a1c2b'
      ctx.lineWidth = Math.max(1.5, sz / 6)
      ctx.beginPath()
      ctx.moveTo(sz, 0)
      ctx.lineTo(-sz * 0.7, -sz * 0.65)
      ctx.lineTo(-sz * 0.35, 0)
      ctx.lineTo(-sz * 0.7, sz * 0.65)
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
  }

  function renderRunBanner(info, { onOpenRoute, onRefresh }) {
    const { run, pose } = info
    if (!run || run.status === 'idle') return null
    const isAct = ['starting', 'running', 'stopping'].includes(run.status)
    const card = el('div', '', 'route-card ' + (isAct ? 'running' : run.status))
    card.append(el('span', runStatusLabel(run.status), 'route-pill'))
    card.append(el('h3', run.routeName || 'Active route'))
    const progress =
      run.total > 0
        ? `Point ${Math.min(run.total, Math.max(1, run.currentIndex + 1))} of ${run.total}` +
          (run.pointStatus ? ` · ${run.pointStatus}` : '') +
          ` · ${fmtElapsed(run.elapsedSec)}`
        : ''
    if (progress) card.append(el('p', progress))
    if (pose) {
      card.append(
        el(
          'small',
          pose.loc === 0
            ? `Robot localized · x ${pose.x.toFixed(2)} m, y ${pose.y.toFixed(2)} m`
            : 'Robot localization lost — check controller',
        ),
      )
    }
    if (run.lastError) card.append(el('p', run.lastError, 'caution'))
    const actions = line()
    if (isAct) {
      const stopBtn = button(
        'Stop route',
        async () => {
          stopBtn.disabled = true
          stopBtn.textContent = 'Stopping…'
          try {
            await postRouteApi({ op: 'stop' })
          } catch (e) {
            error(e)
          }
          onRefresh()
        },
        'danger',
      )
      const estopBtn = button(
        'Soft E-stop',
        async () => {
          estopBtn.disabled = true
          try {
            await postRouteApi({ op: 'estop' })
          } catch (e) {
            error(e)
          }
          onRefresh()
        },
        'remove',
      )
      actions.append(stopBtn, estopBtn)
      if (onOpenRoute && run.routeId) {
        actions.append(button('Live map', () => onOpenRoute(run.routeId)))
      }
    } else {
      if (onOpenRoute && run.routeId) {
        actions.append(button('Open route', () => onOpenRoute(run.routeId)))
      }
      actions.append(
        button('Clear', async () => {
          try {
            await postRouteApi({ op: 'clear' })
          } catch (e) {
            error(e)
          }
          onRefresh()
        }),
      )
    }
    card.append(actions)
    if (run.log?.length) {
      const box = el('div', '', 'route-log')
      for (const entry of [...run.log].reverse().slice(0, 8)) {
        box.append(el('div', new Date(entry.t).toLocaleTimeString() + ' · ' + entry.text))
      }
      card.append(box)
    }
    return card
  }

  function routesHome() {
    view('Routes', null, async (runToken) => {
      const host = el('div')
      body.append(host)
      let layoutKey = ''
      const refresh = async () => {
        if (runToken !== generation) return
        try {
          const info = await getRouteApi('overview')
          if (runToken !== generation) return
          const key = JSON.stringify([
            info.activeMap,
            info.mapWarning,
            info.run,
            info.pose?.loc,
            info.pose ? [Math.round(info.pose.x * 10), Math.round(info.pose.y * 10)] : null,
            info.routes.map((r) => [r.id, r.updated, r.points.length]),
          ])
          if (key !== layoutKey) {
            layoutKey = key
            const frag = document.createDocumentFragment()
            const banner = renderRunBanner(info, {
              onOpenRoute: (id) => {
                const hit = info.routes.find((r) => r.id === id)
                if (hit) routeDetail(hit, routesHome)
              },
              onRefresh: () => {
                layoutKey = ''
                refresh()
              },
            })
            if (banner) frag.append(banner)
            if (info.mapWarning) {
              frag.append(el('p', 'Active map warning · ' + info.mapWarning, 'caution'))
            }
            const metaText = info.activeMap
              ? `Active map · ${info.activeMap}` +
                (info.pose ? (info.pose.loc === 0 ? ' · Localized' : ' · Localization lost') : '')
              : 'No active map on robot. Load a map in Files first.'
            frag.append(el('div', metaText, 'notice'))
            frag.append(
              el(
                'p',
                'Routes run directly on the robot. Once started, the robot keeps moving through all waypoints even if this browser disconnects.',
              ),
            )
            const topBar = line(
              button(
                '+ New route',
                () => routeEditor(null, info, routesHome),
                info.activeMap ? '' : 'secondary',
              ),
              button('Refresh', () => {
                layoutKey = ''
                refresh()
              }),
            )
            if (!info.activeMap) topBar.firstChild.disabled = true
            frag.append(topBar)

            const rows = el('div', '', 'rows')
            const sorted = [...info.routes].sort(
              (a, b) => Number(b.map === info.activeMap) - Number(a.map === info.activeMap),
            )
            for (const r of sorted) {
              const matching = r.map === info.activeMap
              const main = button('', () => routeDetail(r, routesHome), 'item')
              main.append(
                el('strong', (info.active && info.run.routeId === r.id ? '● ' : '') + r.name),
                el(
                  'small',
                  `${r.points.length} pts · ${Math.round(routeLengthM(r.points))} m · ` +
                    (matching ? 'Active map' : r.map),
                ),
              )
              rows.append(line(main))
            }
            if (!sorted.length) {
              rows.append(
                el(
                  'p',
                  'No saved routes yet. Tap “+ New route” to tap waypoints on the map or import a recorded walk.',
                ),
              )
            }
            frag.append(rows)
            host.replaceChildren(frag)
            problem.hidden = true
          }
        } catch (e) {
          if (runToken === generation) error(e)
        }
        if (runToken === generation) timer = setTimeout(refresh, 1500)
      }
      await refresh()
    })
  }

  function confirmRouteStart(route, mapName, pose, parent) {
    view('Start route', parent, () => {
      const go = button('Start route now', async () => {
        if (pending) return
        pending = true
        go.disabled = byId('dismiss').disabled = byId('up').disabled = true
        go.textContent = 'Starting on robot…'
        const runToken = generation
        try {
          await postRouteApi({
            op: 'start',
            id: route.id,
            confirmed: true,
            version: state?.version,
          })
          if (runToken !== generation) return
          notice = `Route "${route.name}" started onboard. The robot will continue even if this device disconnects.`
        } catch (e) {
          if (runToken !== generation) return
          notice = e.message
        } finally {
          pending = false
          byId('dismiss').disabled = byId('up').disabled = false
          if (runToken === generation) routeDetail(route, routesHome)
        }
      })
      const ps = poseSummary(pose)
      body.append(
        el('div', ps.text, 'loc-bar ' + (ps.ok ? 'ok' : 'lost')),
        el(
          'p',
          `Start autonomous route “${route.name}” (${route.points.length} waypoints, ${Math.round(routeLengthM(route.points))} m) on active map “${mapName}”?`,
        ),
        el(
          'p',
          'Confirm the path is clear and robot position matches the map. Keep the physical E-stop ready. Once started, the robot keeps executing onboard even if this browser disconnects.',
          'caution',
        ),
        go,
        button('Cancel', parent),
      )
    })
  }

  function routeDetail(route, parent) {
    view(route.name, parent, async (runToken) => {
      const statusHost = el('div')
      const locHost = el('div')
      const mapHost = el('div')
      const controlsHost = el('div')
      body.append(statusHost, locHost, mapHost, controlsHost)

      const info0 = await getRouteApi('overview')
      if (runToken !== generation) return
      const fresh = info0.routes.find((r) => r.id === route.id) || route
      let gridData = null
      try {
        gridData = await loadRouteGrid(fresh.map, runToken)
      } catch {
        gridData = null
      }
      if (runToken !== generation) return

      let locMode = false
      let locPin = null
      let locBusy = false
      let locNote = ''
      let latestSt = info0

      const redrawMap = () => {
        if (!gridData) return
        gridData.canvas.classList.toggle('pickable', locMode)
        drawRouteOverlay(gridData, fresh.points, {
          pose: latestSt.pose,
          currentIndex: latestSt.run.currentIndex,
          running: latestSt.active && latestSt.run.routeId === fresh.id,
          locPin,
        })
      }

      const sendLocalize = async (target) => {
        if (locBusy) return
        locBusy = true
        locNote = 'Sending localization to robot…'
        renderLocBar()
        try {
          problem.hidden = true
          await postRouteApi({ op: 'localize', ...target })
          locMode = false
          locPin = null
          locNote = 'Localization sent — waiting for robot lock…'
        } catch (e) {
          locNote = ''
          error(e)
        } finally {
          locBusy = false
          lastRender = ''
          renderLocBar()
          redrawMap()
        }
      }

      const renderLocBar = () => {
        const st = latestSt
        const isThisRunning = st.active && st.run.routeId === fresh.id
        const ps = poseSummary(st.pose)
        if (ps.ok && locNote) locNote = ''
        const bar = el('div', '', 'loc-bar ' + (ps.ok ? 'ok' : 'lost'))
        const msg = locMode
          ? locPin
            ? 'Tap the direction the robot is facing'
            : 'Tap where the robot is standing on the map'
          : locNote || ps.text
        bar.append(el('strong', msg))
        const canLoc =
          !st.active &&
          !isThisRunning &&
          st.activeMap === fresh.map &&
          !st.mapWarning &&
          ['idle', 'connected', 'finished'].includes(state?.phase || 'idle')
        if (canLoc && !locBusy) {
          const actions = el('div', '', 'loc-actions')
          if (locMode) {
            if (locPin) {
              actions.append(
                button('Apply (0°)', () => sendLocalize({ x: locPin.x, y: locPin.y, yaw: 0 })),
              )
            }
            actions.append(
              button('Cancel', () => {
                locMode = false
                locPin = null
                renderLocBar()
                redrawMap()
              }),
            )
          } else {
            if (gridData) {
              actions.append(
                button('Localize robot', () => {
                  locMode = true
                  locPin = null
                  locNote = ''
                  renderLocBar()
                  redrawMap()
                }),
              )
            }
            const sp = startPointPose(fresh.points)
            if (sp) {
              actions.append(button('Localize at #1', () => sendLocalize(sp)))
            }
          }
          bar.append(actions)
        }
        locHost.replaceChildren(bar)
      }

      if (gridData) {
        gridData.canvas.addEventListener('click', (ev) => {
          if (!locMode || locBusy) return
          const w = mapClickWorld(ev, gridData)
          if (!w) return
          const [wx, wy] = w
          if (!locPin) {
            locPin = { x: +wx.toFixed(3), y: +wy.toFixed(3) }
            renderLocBar()
            redrawMap()
          } else {
            const yaw = Math.atan2(wy - locPin.y, wx - locPin.x)
            sendLocalize({ x: locPin.x, y: locPin.y, yaw: +yaw.toFixed(4) })
          }
        })
        redrawMap()
        // Render zoomable frame inside mapHost
        const frame = el('div', '', 'imagebox')
        frame.append(gridData.canvas)
        let scale = 1
        const change = (n) => {
          const x = (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth
          const y = (frame.scrollTop + frame.clientHeight / 2) / frame.scrollHeight
          scale = Math.max(1, Math.min(8, n))
          gridData.canvas.style.width = gridData.canvas.style.height = scale * 100 + '%'
          frame.scrollLeft = x * frame.scrollWidth - frame.clientWidth / 2
          frame.scrollTop = y * frame.scrollHeight - frame.clientHeight / 2
        }
        mapHost.append(
          frame,
          line(
            button('−', () => change(scale / 2)),
            button('Fit', () => change(1)),
            button('+', () => change(scale * 2)),
          ),
          el('small', 'Green start · Blue pass · Purple stop · Teal/Red arrow = robot'),
        )
      } else {
        mapHost.append(el('p', `Map preview unavailable for ${fresh.map}.`))
      }

      const wpSection = el('section')
      wpSection.append(
        el(
          'h3',
          `Waypoints (${fresh.points.length} · ${Math.round(routeLengthM(fresh.points))} m)`,
        ),
      )
      const listEl = el('div', '', 'wp-list')
      fresh.points.forEach((pt, idx) => {
        const row = el('div', '', 'wp-row')
        row.append(
          el('strong', '#' + (idx + 1)),
          el(
            'span',
            `${kindLabel(pt)} · (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)} m)` +
              (pt.label ? ' · ' + pt.label : ''),
          ),
        )
        listEl.append(row)
      })
      wpSection.append(listEl)

      let lastRender = ''
      const tick = async () => {
        if (runToken !== generation) return
        try {
          const st = await getRouteApi('status')
          if (runToken !== generation) return
          latestSt = st
          const isThisRunning = st.active && st.run.routeId === fresh.id
          redrawMap()
          const sig = JSON.stringify([
            st.activeMap,
            st.mapWarning,
            st.run,
            st.pose?.loc,
            st.pose?.reloc,
            st.pose?.conf ? Math.round(st.pose.conf * 100) : null,
          ])
          if (sig !== lastRender) {
            lastRender = sig
            renderLocBar()
            statusHost.replaceChildren()
            const banner = renderRunBanner(st, {
              onRefresh: () => {
                lastRender = ''
                tick()
              },
            })
            if (banner) statusHost.append(banner)

            controlsHost.replaceChildren()
            const locOk = !st.pose || st.pose.loc === 0
            const canStart =
              !st.active &&
              st.activeMap === fresh.map &&
              !st.mapWarning &&
              locOk &&
              ['idle', 'connected', 'finished'].includes(state?.phase || 'idle')
            if (!isThisRunning) {
              const startBtn = button(
                'Start route',
                () =>
                  confirmRouteStart(fresh, st.activeMap, st.pose, () => routeDetail(fresh, parent)),
                '',
              )
              startBtn.disabled = !canStart
              controlsHost.append(startBtn)
              if (!canStart) {
                const reason = st.active
                  ? 'Another route is currently running.'
                  : st.mapWarning
                    ? 'Blocked: ' + st.mapWarning
                    : st.activeMap !== fresh.map
                      ? `Load map “${fresh.map}” in Files first (active: ${st.activeMap || 'none'}).`
                      : !locOk
                        ? 'Localization lost — tap Localize robot or Localize at #1 above first.'
                        : 'Finish mapping first.'
                controlsHost.append(el('p', reason, 'caution'))
              }
              controlsHost.append(
                line(
                  button('Edit route', () =>
                    routeEditor(fresh, { activeMap: fresh.map, pose: st.pose }, () =>
                      routeDetail(fresh, parent),
                    ),
                  ),
                  button('Reverse', async () => {
                    const rev = [...fresh.points].reverse().map((p, i, arr) => {
                      const next = arr[i + 1]
                      const prev = arr[i - 1]
                      const yaw = next
                        ? Math.atan2(next.y - p.y, next.x - p.x)
                        : prev
                          ? Math.atan2(p.y - prev.y, p.x - prev.x)
                          : 0
                      return { ...p, yaw: +yaw.toFixed(4) }
                    })
                    const saved = await postRouteApi({
                      op: 'save',
                      route: { ...fresh, points: rev },
                    })
                    notice = 'Waypoint order reversed.'
                    routeDetail(saved.route, parent)
                  }),
                  button(
                    'Delete',
                    () => {
                      const prev = () => routeDetail(fresh, parent)
                      view('Delete route', prev, () => {
                        body.append(
                          el('p', `Delete saved route “${fresh.name}”?`),
                          button(
                            'Delete route',
                            async () => {
                              await postRouteApi({ op: 'delete', id: fresh.id })
                              notice = `Deleted route “${fresh.name}”.`
                              routesHome()
                            },
                            'danger',
                          ),
                          button('Cancel', prev),
                        )
                      })
                    },
                    'remove',
                  ),
                ),
              )
            }
            controlsHost.append(wpSection)
          }
        } catch (e) {
          if (runToken === generation) error(e)
        }
        if (runToken === generation) timer = setTimeout(tick, 1200)
      }
      await tick()
    })
  }

  function routeEditor(existing, info, parent) {
    const mapName = existing?.map || info.activeMap
    view(existing ? 'Edit · ' + existing.name : 'New route', parent, async (runToken) => {
      let points = existing ? existing.points.map((p) => ({ ...p })) : []
      const defaults = {
        speed: existing?.defaults?.speed ?? 0,
        gait: existing?.defaults?.gait ?? 0x3002,
        navMode: existing?.defaults?.navMode ?? 0,
        obsMode: existing?.defaults?.obsMode ?? 0,
        dwellSec: existing?.defaults?.dwellSec ?? 0,
      }

      const nameInput = el('input')
      nameInput.id = 'routeName'
      nameInput.placeholder = 'Route name (e.g. L3 Patrol)'
      nameInput.maxLength = 48
      nameInput.value = existing?.name || ''
      nameInput.setAttribute('aria-label', 'Route name')

      const gridRow = el('div', '', 'form-grid')
      const mkSel = (labelText, opts, cur, onChange) => {
        const wrap = el('div')
        const lbl = el('label', labelText)
        const s = el('select')
        for (const [v, t] of opts) {
          const o = el('option', t)
          o.value = String(v)
          s.append(o)
        }
        s.value = String(cur)
        s.onchange = () => onChange(Number(s.value))
        wrap.append(lbl, s)
        return wrap
      }
      gridRow.append(
        mkSel(
          'Speed',
          [
            [0, 'Normal'],
            [1, 'Low'],
            [2, 'High'],
          ],
          defaults.speed,
          (v) => (defaults.speed = v),
        ),
        mkSel(
          'Navigation',
          [
            [0, 'Straight'],
            [1, 'Auto (slow)'],
          ],
          defaults.navMode,
          (v) => (defaults.navMode = v),
        ),
      )

      const locHost = el('div')
      const modeHost = el('div', '', 'mode-bar')
      const importHost = el('div')
      const mapHost = el('div')
      const wpHost = el('div', '', 'wp-list')
      const summaryEl = el('p', '')

      let gridData = null
      let livePose = info.pose || null
      let mapMode = 'waypoint' // 'waypoint' | 'localize'
      let locPin = null
      let locBusy = false
      let locNote = ''

      const renderLocBar = () => {
        const ps = poseSummary(livePose)
        if (ps.ok && locNote) locNote = ''
        const bar = el('div', '', 'loc-bar ' + (ps.ok ? 'ok' : 'lost'))
        const msg =
          mapMode === 'localize'
            ? locPin
              ? 'Tap the direction the robot is facing'
              : 'Tap where the robot is standing on the map'
            : locNote || ps.text
        bar.append(el('strong', msg))
        if (!locBusy) {
          const actions = el('div', '', 'loc-actions')
          if (mapMode === 'localize') {
            if (locPin) {
              actions.append(
                button('Apply (0°)', () => sendLocalize({ x: locPin.x, y: locPin.y, yaw: 0 })),
              )
            }
            actions.append(
              button('Cancel', () => {
                mapMode = 'waypoint'
                locPin = null
                redraw()
              }),
            )
          } else {
            const sp = startPointPose(points)
            if (sp) actions.append(button('Localize at #1', () => sendLocalize(sp)))
          }
          if (actions.childNodes.length) bar.append(actions)
        }
        locHost.replaceChildren(bar)
      }

      const sendLocalize = async (target) => {
        if (locBusy) return
        locBusy = true
        locNote = 'Sending localization to robot…'
        renderLocBar()
        try {
          problem.hidden = true
          const res = await postRouteApi({ op: 'localize', ...target })
          if (res?.pose) livePose = res.pose
          mapMode = 'waypoint'
          locPin = null
          locNote = 'Localization sent — waiting for robot lock…'
        } catch (e) {
          locNote = ''
          error(e)
        } finally {
          locBusy = false
          redraw()
        }
      }

      const renderModeBar = () => {
        const wpBtn = button(
          'Add waypoints',
          () => {
            mapMode = 'waypoint'
            locPin = null
            redraw()
          },
          mapMode === 'waypoint' ? 'active' : '',
        )
        const lcBtn = button(
          'Localize robot',
          () => {
            mapMode = 'localize'
            locPin = null
            locNote = ''
            redraw()
          },
          mapMode === 'localize' ? 'active' : '',
        )
        modeHost.replaceChildren(wpBtn, lcBtn)
      }

      const redraw = () => {
        renderLocBar()
        renderModeBar()
        if (gridData) drawRouteOverlay(gridData, points, { pose: livePose, locPin })
        summaryEl.textContent =
          mapMode === 'localize'
            ? locPin
              ? 'Localize step 2: tap the direction the robot is facing (or tap Apply above).'
              : 'Localize step 1: tap where the robot is currently standing on the floor plan.'
            : points.length
              ? `${points.length} waypoints · ${Math.round(routeLengthM(points))} m · Tap map to add more`
              : 'Tap the floor plan below to place waypoints in order, or import from a recorded walk.'
        wpHost.replaceChildren()
        points.forEach((pt, idx) => {
          const row = el('div', '', 'wp-row')
          row.append(
            el('strong', '#' + (idx + 1)),
            el('span', `(${pt.x.toFixed(2)}, ${pt.y.toFixed(2)} m)`),
            button(kindLabel(pt), () => {
              // Cycle Pass -> Stop -> Stop 3s -> Stop 5s -> Charge -> Pass
              if (pt.kind === 0) {
                pt.kind = 1
                pt.dwellSec = 0
              } else if (pt.kind === 1 && !pt.dwellSec) {
                pt.dwellSec = 3
              } else if (pt.kind === 1 && pt.dwellSec === 3) {
                pt.dwellSec = 5
              } else if (pt.kind === 1) {
                pt.kind = 3
                pt.dwellSec = 0
              } else {
                pt.kind = 0
                pt.dwellSec = 0
              }
              redraw()
            }),
            button(
              '×',
              () => {
                points.splice(idx, 1)
                redraw()
              },
              'remove',
            ),
          )
          wpHost.append(row)
        })
      }

      const saveBtn = button('Save route', async () => {
        try {
          problem.hidden = true
          const saved = await postRouteApi({
            op: 'save',
            route: {
              id: existing?.id,
              name: nameInput.value,
              map: mapName,
              defaults,
              points,
            },
          })
          notice = `Saved route “${saved.route.name}”.`
          routeDetail(saved.route, routesHome)
        } catch (e) {
          error(e)
        }
      })

      body.append(
        el('small', `Map · ${mapName}`),
        locHost,
        nameInput,
        gridRow,
        importHost,
        modeHost,
        summaryEl,
        mapHost,
        line(
          button('Undo', () => {
            points.pop()
            redraw()
          }),
          button('Reverse', () => {
            points.reverse()
            redraw()
          }),
          button('Clear', () => {
            points = []
            redraw()
          }),
        ),
        wpHost,
        saveBtn,
      )

      // Load interactive floor plan
      gridData = await loadRouteGrid(mapName, runToken).catch(() => null)
      if (runToken !== generation) return
      if (gridData) {
        gridData.canvas.classList.add('pickable')
        gridData.canvas.addEventListener('click', (ev) => {
          const w = mapClickWorld(ev, gridData)
          if (!w) return
          const [wx, wy] = w
          if (mapMode === 'localize') {
            if (locBusy) return
            if (!locPin) {
              locPin = { x: +wx.toFixed(3), y: +wy.toFixed(3) }
              redraw()
            } else {
              const yaw = Math.atan2(wy - locPin.y, wx - locPin.x)
              sendLocalize({ x: locPin.x, y: locPin.y, yaw: +yaw.toFixed(4) })
            }
            return
          }
          points.push({
            x: +wx.toFixed(3),
            y: +wy.toFixed(3),
            z: 0,
            kind: 0,
            dwellSec: 0,
            label: '',
          })
          redraw()
        })
        const frame = el('div', '', 'imagebox')
        frame.append(gridData.canvas)
        let scale = 1
        const change = (n) => {
          const x = (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth
          const y = (frame.scrollTop + frame.clientHeight / 2) / frame.scrollHeight
          scale = Math.max(1, Math.min(8, n))
          gridData.canvas.style.width = gridData.canvas.style.height = scale * 100 + '%'
          frame.scrollLeft = x * frame.scrollWidth - frame.clientWidth / 2
          frame.scrollTop = y * frame.scrollHeight - frame.clientHeight / 2
        }
        mapHost.append(
          frame,
          line(
            button('−', () => change(scale / 2)),
            button('Fit', () => change(1)),
            button('+', () => change(scale * 2)),
          ),
        )
      } else {
        mapHost.append(el('p', 'Floor plan grid unavailable. Import a recorded path below.'))
      }

      // Load importable recorded walks for this map
      getRouteApi('sources', { map: mapName })
        .then(({ sources }) => {
          if (runToken !== generation || !sources?.length) return
          const sel = el('select')
          sel.setAttribute('aria-label', 'Import recorded walk')
          sources.forEach((src, i) => {
            const o = el('option', src.label)
            o.value = String(i)
            sel.append(o)
          })
          const btn = button('Import path', () => {
            const picked = sources[Number(sel.value)]
            if (!picked) return
            points = picked.points.map((p) => ({ ...p }))
            if (!nameInput.value.trim()) nameInput.value = picked.label.split(' (')[0].slice(0, 48)
            redraw()
          })
          importHost.replaceChildren(line(sel, btn))
        })
        .catch(() => {})

      redraw()
      // Poll live pose while editing so localization lock & robot arrow update automatically
      const pollPose = async () => {
        if (runToken !== generation) return
        try {
          const st = await getRouteApi('status')
          if (runToken !== generation) return
          livePose = st.pose
          renderLocBar()
          if (gridData) drawRouteOverlay(gridData, points, { pose: livePose, locPin })
        } catch {
          /* ignore transient poll error */
        }
        if (runToken === generation) timer = setTimeout(pollPose, 1500)
      }
      timer = setTimeout(pollPose, 1500)
    })
  }

  byId('routesButton').onclick = routesHome
  let healthKey
  function checkHealth(s) {
    if (!s || s.practice || !['idle', 'finished', 'connected'].includes(s.phase)) return
    const key = s.version + '/' + s.activeMap + '/' + Math.floor(Date.now() / 30000)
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
        if (s.phase === 'finished' && s.result === info.active)
          byId('phase').textContent = info.warning ? 'Check tracking' : 'Map saved'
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
      const hasLib = s.hasLibrary !== undefined ? s.hasLibrary : !s.practice
      const hasRoutes = !!s.hasRoutes
      byId('tools').hidden = !hasLib && !hasRoutes
      byId('filesButton').hidden = !hasLib
      byId('sessionsButton').hidden = !s.hasSessions
      byId('recordButton').hidden = !hasLib
      byId('routesButton').hidden = !hasRoutes
      if (!dialog.open) byId('recordButton').textContent = s.recording ? '● Recording' : 'Record'
      byId('recordButton').disabled =
        !s.recording && !['idle', 'connected', 'finished', 'building'].includes(s.phase)
      const rs = s.routeStatus
      byId('routesButton').classList.toggle('active-route', !!s.routing)
      byId('routesButton').textContent = s.routing
        ? `● Routing (${Math.min(rs.total, Math.max(1, rs.currentIndex + 1))}/${rs.total})`
        : 'Routes'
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
