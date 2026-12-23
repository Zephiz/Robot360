import {
  panel,
  view,
  button,
  control,
  byId,
  body,
  el,
  line,
  gridImage,
  zoomable,
  problem,
  NO_ANSWER,
  error,
  dialog,
  clean,
} from './panel-view.js'
import { routeDetail, routesHome } from './route-panel.js'
import { captureHome } from './capture-panel.js'
import { joinBlock } from './join-panel.js'

// The public launcher never loads this module. All data comes from the paired M20.
export function createPanel(beginSection) {
  const groups = {
    maps: 'Maps',
    tracks: 'Paths',
    cameras: 'Camera clips',
    bags: 'Wizard paths',
    clips: 'Wizard cameras',
    record: 'Robot recordings',
    localization: 'Localization data',
  }
  let recording = false
  const bytes = (n) =>
    n >= 1073741824
      ? (n / 1073741824).toFixed(1) + ' GiB'
      : n >= 1048576
        ? (n / 1048576).toFixed(1) + ' MiB'
        : Math.ceil(n / 1024) + ' KiB'
  const url = (op, id = '', start = 0) => '/library?' + new URLSearchParams({ op, id, start })
  async function get(op, id) {
    const r = await fetch(url(op, id), { cache: 'no-store', signal: panel.abort.signal })
    if (!r.ok) throw Error((await r.json()).error)
    return op === 'grid' ? r : r.json()
  }
  function confirmOp(label, detail, command, after) {
    const prev = panel.here
    view(label, prev, () => {
      const go = button(
        label,
        async () => {
          if (panel.pending) return
          panel.pending = true
          go.disabled = byId('dismiss').disabled = byId('up').disabled = true
          go.textContent = 'Checking robot…'
          const run = panel.generation
          try {
            const r = await fetch('/library', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
              body: JSON.stringify({ ...command, version: panel.state.version, confirmed: true }),
            })
            const data = await r.json()
            if (run !== panel.generation) return
            panel.notice = data.message || data.error
            if (command.op === 'apply') window.dispatchEvent(new Event('field-map-changed'))
          } catch {
            panel.notice = 'Could not confirm the result. Check robot status before retrying.'
          } finally {
            panel.pending = false
            byId('dismiss').disabled = byId('up').disabled = false
            if (run === panel.generation) after()
          }
        },
        ['trash', 'stop', 'cameraStop'].includes(command.op) ? 'danger' : '',
      )
      body.append(el('p', detail), control(go), button('Cancel', prev))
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
      const reload = panel.here
      const { files: items, free, current } = await get('list', id)
      if (panel.generation !== run) return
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
              control(
                button(
                  f.restore ? 'Restore' : 'Delete',
                  () => move(f, reload),
                  f.restore ? 'secondary' : 'remove',
                ),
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
  async function grid(id, run, route = null, mapInfo) {
    const result = await get('grid', id)
    const data = new Uint8Array(await result.arrayBuffer())
    if (run !== panel.generation) return
    const { canvas, ctx, img } = gridImage(result, data)
    ctx.putImageData(img, 0, 0)
    const info = result.headers.get('X-Grid-Original')
    body.append(el('p', info || canvas.width + ' × ' + canvas.height + ' px · full grid'))
    zoomable(canvas)
    if (!/^maps\/[^/]+\/occ_grid\.pgm$/.test(id)) return
    const meta =
      mapInfo === undefined
        ? await get('mapTrace', id.slice(0, id.lastIndexOf('/'))).catch(() => null)
        : mapInfo
    if (!meta || run !== panel.generation) return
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
      const self = panel.here
      const options = line(button('Browse files', () => list(f.id, self)))
      const meta = await get('mapTrace', f.id).catch(() => null)
      if (panel.generation !== run) return
      if (meta?.warning) body.append(el('p', meta.warning, 'caution'))
      if (f.restriction) body.append(el('p', f.restriction, 'notice'))
      else if (!meta)
        body.append(
          el('p', 'Cannot verify map coordinates. Check the map files before loading.', 'caution'),
        )
      if (!f.active && !f.restriction && meta)
        options.append(
          control(
            button(
              'Load map',
              () =>
                confirmOp(
                  'Load map',
                  'Use ' +
                    f.name +
                    ' for navigation? Keep the robot stationary. This changes localization. Verify it on the controller before moving.' +
                    (meta.warning ? ' ' + meta.warning : ''),
                  { op: 'apply', id: f.id, key: f.key, stamp: f.stamp },
                  parent,
                ),
              '',
            ),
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
        if (run !== panel.generation) return
        const pts = route.points
        if (!pts.length) throw Error('No usable map-frame poses in this file.')
        body.append(el('p', route.count + ' poses · ' + route.source))
        if (route.map) {
          const previous = panel.here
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
      if (run === panel.generation)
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
        if (run !== panel.generation) return
        try {
          const s = await get('status')
          if (run !== panel.generation) return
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
            panel.state.phase,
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
            control(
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
            ),
          )
          if (s.folder && !s.tracking)
            route.append(button('Open last path folder', () => list('tracks/' + s.folder, record)))
          if (panel.state.phase === 'building' && !s.tracking)
            route.replaceChildren(
              el('h3', 'Mapping path'),
              el('p', 'Saved with the map. Review it in Files after you stop mapping.'),
            )
          if (panel.state.phase !== 'building') route.querySelector('p').dataset.size = ''
          const cameras = el('section')
          cameras.append(el('h3', 'Robot cameras'))
          if (s.last) cameras.append(el('p', s.last))
          if (!cams.length) {
            const picker = control(el('select'))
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
              control(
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
              ),
            )
          cameras.append(feeds)
          cameras.append(button('Saved clips', () => list('cameras', record)))
          layout = nextLayout
          place.replaceChildren(route, cameras)
          problem.hidden = true
        } catch (e) {
          if (run === panel.generation) error(e)
        }
        if (run === panel.generation) panel.timer = setTimeout(step, 2000)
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
    if (panel.pending) return
    const run = panel.generation
    panel.pending = true
    byId('dismiss').disabled = byId('up').disabled = body.inert = true
    try {
      const response = await fetch('/library', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
        body: JSON.stringify({ ...command, confirmed: true, version: panel.state.version }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error)
      if (run === panel.generation) return data.session.id
    } catch (e) {
      if (run === panel.generation) error(e)
    } finally {
      panel.pending = false
      byId('dismiss').disabled = byId('up').disabled = body.inert = false
    }
  }
  const groupTitle = (g) => [g.site, g.floor].filter(Boolean).join(' · ')
  function sessions() {
    view('Mapping sessions', null, async (run) => {
      const groups = await get('sessions')
      if (run !== panel.generation) return
      body.append(
        el('p', 'Group walks by site. Add another section now or come back later.'),
        control(
          button(
            'New session',
            () => {
              view('New session', sessions, () => {
                const site = input('Site'),
                  floor = input('Floor (optional)')
                body.append(
                  site,
                  floor,
                  control(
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
                  ),
                )
              })
            },
            '',
          ),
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
      const reload = panel.here
      const [groups, { files }] = await Promise.all([get('sessions'), get('list', 'maps')])
      if (run !== panel.generation) return
      const group = groups.find((g) => g.id === id)
      if (!group) throw Error('Reopen the session list.')
      byId('panelTitle').textContent = groupTitle(group)
      const edit = async (op, map, label, extra = {}) => {
        if (await saveSession({ op, map, label, id, revision: group.revision, ...extra })) reload()
      }
      const walk = async () => {
        if (!(await beginSection(group))) return false
        dialog.close()
        byId('section').focus()
        return true
      }
      const start = control(
        button(
          'New section',
          async () => {
            if (!(await walk())) error(Error('Finish the current walk first.'))
          },
          '',
        ),
      )
      start.disabled = !['finished', 'idle'].includes(panel.state.phase) || panel.state.busy
      body.append(
        line(
          start,
          control(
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
                  control(
                    button(
                      'Add to session',
                      () => {
                        const f = maps[select.selectedIndex]
                        edit('addSection', f.name, label.value, { key: f.key, stamp: f.stamp })
                      },
                      '',
                    ),
                  ),
                )
              })
            }),
          ),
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
            control(
              button('Edit', () => {
                view('Edit section', reload, () => {
                  const name = input('Section name', 60)
                  name.value = label
                  body.append(
                    el('p', map),
                    name,
                    control(button('Save name', () => edit('renameSection', map, name.value), '')),
                    button('Unlink section', () => {
                      view('Unlink section?', panel.here, () => {
                        body.append(
                          el(
                            'p',
                            'Remove ' +
                              label +
                              ' from this session? The original map stays in Files.',
                          ),
                          control(button('Unlink', () => edit('unlinkSection', map, ''), 'danger')),
                        )
                      })
                    }),
                  )
                })
              }),
            ),
          ),
        )
      }
      body.append(rows)
      if (panel.state.hasJoins && group.sections.length)
        await joinBlock({ id, title: groupTitle(group), walk, parent: reload }, run)
    })
  }
  byId('recordButton').onclick = record

  byId('routesButton').onclick = routesHome
  byId('captureButton').onclick = () => captureHome(routeDetail)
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
  return {
    openRun: () => captureHome(routeDetail),
    offline(text) {
      byId('panelOffline').hidden = false
      if (problem.textContent === NO_ANSWER) problem.hidden = true
      const route = panel.state?.routing && !panel.state.routeStatus?.manual
      byId('panelOffline').textContent =
        (route
          ? 'No connection. The robot carries on with the route, and Stop on this screen may not reach it. To stop it now, use the controller. '
          : 'No connection to the robot. What you see may be out of date, and the robot carries on by itself. ') +
        text
    },
    update(s) {
      if (!byId('panelOffline').hidden) {
        byId('panelOffline').hidden = true
        problem.hidden = true
        // A screen that never loaded has nothing to keep
        if (dialog.open && panel.broken) panel.here()
      }
      if (
        panel.state?.phase !== s.phase &&
        ['starting', 'building', 'checking'].includes(s.phase)
      ) {
        healthKey = null
        byId('health').hidden = true
      }
      const gained = panel.state?.control.mine === false && s.control.mine
      panel.state = s
      // Shows what this device may do now. Losing control keeps the screen, so nothing typed is lost.
      if (gained && dialog.open) panel.here()
      const hasLib = s.hasLibrary !== undefined ? s.hasLibrary : !s.practice
      const hasRoutes = !!s.hasRoutes
      byId('tools').hidden = !hasLib && !hasRoutes
      byId('filesButton').hidden = !hasLib
      byId('sessionsButton').hidden = !s.hasSessions
      byId('recordButton').hidden = !hasLib
      byId('routesButton').hidden = byId('captureButton').hidden = !hasRoutes
      if (!dialog.open) byId('recordButton').textContent = s.recording ? '● Recording' : 'Record'
      byId('recordButton').disabled =
        !s.recording && !['idle', 'connected', 'finished', 'building'].includes(s.phase)
      const rs = s.routeStatus
      const manual = s.routing && rs.manual
      byId('captureButton').classList.toggle('active-route', !!manual)
      byId('captureButton').textContent = manual ? '● Capture' : 'Capture'
      byId('routesButton').classList.toggle('active-route', s.routing && !manual)
      byId('routesButton').textContent =
        s.routing && !manual
          ? `● Routing (${Math.min(rs.total, Math.max(1, rs.currentIndex + 1))}/${rs.total})`
          : 'Routes'
      checkHealth(s)
    },
    reset() {
      clean()
      dialog.close()
      byId('panelOffline').hidden = true
      panel.state = null
      healthKey = null
      byId('health').hidden = true
      panel.notice = ''
      byId('tools').hidden = true
    },
  }
}
