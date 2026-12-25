import {
  panel,
  view,
  button,
  control,
  body,
  el,
  line,
  zoomable,
  problem,
  error,
  steady,
} from './panel-view.js'
import { drawRouteOverlay, mapClickWorld } from './route-map.js'
import { locator } from './locate.js'
import {
  getRouteApi,
  kindLabel,
  loadRouteGrid,
  poseSummary,
  postRouteApi,
  routeLengthM,
} from './route-api.js'
import {
  caution,
  notStill,
  notStopped,
  aiChoice,
  recordChoice,
  robotWarnings,
  runBanner,
  runsList,
  sendStart,
  unfinished,
} from './run-panel.js'
import { liveRun } from './capture-panel.js'

export function routesHome() {
  view('Routes', null, async (runToken) => {
    const host = el('div')
    body.append(host)
    let layoutKey = ''
    let failed = false
    const refresh = async () => {
      if (runToken !== panel.generation) return
      try {
        const info = await getRouteApi('overview')
        if (runToken !== panel.generation) return
        const key = JSON.stringify([
          info.activeMap,
          info.mapWarning,
          info.run,
          info.saving,
          info.unsaved,
          poseSummary(info.pose),
          info.pose ? [Math.round(info.pose.x * 10), Math.round(info.pose.y * 10)] : null,
          info.routes.map((r) => [r.id, r.updated, r.points.length]),
        ])
        if (key !== layoutKey) {
          layoutKey = key
          const frag = document.createDocumentFragment()
          const banner = runBanner(info, {
            parent: routesHome,
            onLive: () => liveRun(routeDetail),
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
              (info.pose ? ' · ' + poseSummary(info.pose).text : '')
            : 'No active map on robot. Load a map in Files first.'
          frag.append(el('div', metaText, 'notice'))
          frag.append(
            el(
              'p',
              'Routes run directly on the robot. Once started, the robot keeps moving through all waypoints even if this browser disconnects.',
            ),
          )
          const topBar = line(
            control(
              button(
                '+ New route',
                () => routeEditor(null, info, routesHome),
                info.activeMap ? '' : 'secondary',
              ),
            ),
            button('Runs', () => runsList(routesHome)),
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
        }
        if (failed) problem.hidden = true
        failed = false
      } catch (e) {
        if (runToken === panel.generation) error(e)
        failed = true
      }
      if (runToken === panel.generation) panel.timer = setTimeout(refresh, 1500)
    }
    await refresh()
  })
}

function confirmRouteStart(route, parent) {
  view('Start route', parent, async (token) => {
    let info = await getRouteApi('start', { id: route.id })
    if (token !== panel.generation) return
    const status = el('div')
    // Right above the button, so that nobody can tap it with a new warning out of sight
    const warned = el('div')
    const mapHost = el('div', '', 'small-map')
    const record = recordChoice(info.recorders)
    const ai = aiChoice(info.ai)
    const go = button('Start route now', start, '')
    const block = steady(go)
    const cancel = button('Cancel', parent)
    body.append(
      status,
      ...unfinished(info.run, parent),
      mapHost,
      ...[record.box, ai.box].map(control),
      warned,
      control(go),
      cancel,
    )
    let grid = null
    draw()
    panel.timer = setTimeout(tick, 1500)
    grid = await loadRouteGrid(route.map, token).catch(() => null)
    if (token !== panel.generation || !grid) return
    const frame = el('div', '', 'imagebox')
    frame.append(grid.canvas)
    mapHost.append(frame)
    draw()

    function start() {
      const { plan, mapWarning, run, task } = info
      const payload = {
        op: 'start',
        id: route.id,
        confirmed: true,
        acceptWarning: !!mapWarning,
        acceptUnconfirmed: !!run.unconfirmed || !!notStill(task),
        acceptOffRoute: !!plan?.offRoute,
        acceptRobot: info.robot?.shows,
        record: record.value(),
        ai: ai.value(),
        version: panel.state?.version,
      }
      return sendStart(payload, {
        ...{ go, cancel, name: route.name, busyText: 'Starting on robot…' },
        notice: `Route “${route.name}” started. The robot keeps going if this device disconnects.`,
        next: () => routeDetail(route, routesHome),
      })
    }

    function draw() {
      const { plan, pose, mapWarning, run, task } = info
      const ps = poseSummary(pose)
      const blocked = info.active
        ? 'Another run is active.'
        : info.saving
          ? 'Saving the last recordings.'
          : info.activeMap !== route.map
            ? `Load map “${route.map}” in Files first (active: ${info.activeMap || 'none'}).`
            : !ps.ok
              ? ps.silent
                ? 'The robot does not answer.'
                : 'Set the robot’s position on the route’s screen first.'
              : task === 'moving'
                ? 'The robot is still moving to a point. Wait for it to arrive or stop it.'
                : info.robot?.refused || ''
      const warnings = [
        plan?.offRoute &&
          `The robot is ${plan.away.toFixed(1)} m from point 1 and walks there first, without following the route. Check that way too, or drive it closer with the controller.`,
        run.unconfirmed ? notStopped : notStill(task),
        ...robotWarnings(info),
        mapWarning &&
          mapWarning +
            ' The robot will move by itself on this map and could leave the planned path.',
      ].filter(Boolean)
      status.replaceChildren(
        el('div', ps.text, 'loc-bar ' + (ps.ok ? 'ok' : 'lost')),
        el('h3', route.name),
        el(
          'p',
          `${route.points.length} points, ${Math.round(routeLengthM(route.points))} m. Check that the way is clear and that the arrow on the map is where the robot stands. Keep the physical E-stop ready.`,
        ),
      )
      warned.replaceChildren(...[blocked, ...warnings].filter(Boolean).map(caution))
      go.textContent = warnings.length ? 'Start route anyway' : 'Start route now'
      block(!!blocked)
      record.update(info.recorders)
      ai.update(info.ai)
      if (grid)
        drawRouteOverlay(grid, route.points, { pose, back: plan?.offRoute && route.points[0] })
    }

    async function tick() {
      if (token !== panel.generation) return
      if (!panel.pending) {
        try {
          const now = await getRouteApi('start', { id: route.id })
          if (token !== panel.generation || panel.pending) return
          info = now
          draw()
        } catch (e) {
          if (token === panel.generation) error(e)
        }
      }
      if (token === panel.generation) panel.timer = setTimeout(tick, 1500)
    }
  })
}

export function routeDetail(route, parent) {
  view(route.name, parent, async (runToken) => {
    const statusHost = el('div')
    const locHost = el('div')
    const mapHost = el('div')
    const controlsHost = el('div')
    body.append(statusHost, locHost, mapHost, controlsHost)

    const info0 = await getRouteApi('overview')
    if (runToken !== panel.generation) return
    const fresh = info0.routes.find((r) => r.id === route.id) || route
    let gridData = null
    try {
      gridData = await loadRouteGrid(fresh.map, runToken)
    } catch {
      gridData = null
    }
    if (runToken !== panel.generation) return

    let latestSt = info0

    const redrawMap = () => {
      if (!gridData) return
      gridData.canvas.classList.toggle('pickable', place.taps())
      drawRouteOverlay(gridData, fresh.points, {
        pose: latestSt.pose,
        currentIndex: latestSt.run.currentIndex,
        running: latestSt.active && latestSt.run.routeId === fresh.id,
        locPin: place.pin(),
      })
    }
    const place = locator({
      host: locHost,
      points: () => fresh.points,
      hasMap: () => !!gridData,
      allowed: () =>
        !latestSt.active &&
        latestSt.activeMap === fresh.map &&
        ['idle', 'connected', 'finished'].includes(panel.state?.phase || 'idle'),
      redraw: redrawMap,
    })

    if (gridData) {
      gridData.canvas.addEventListener('click', (ev) => {
        const at = place.taps() && mapClickWorld(ev, gridData)
        if (at) place.tap(at)
      })
      redrawMap()
      zoomable(gridData.canvas, mapHost)
      mapHost.append(el('small', 'Green start · Blue pass · Purple stop · Teal/Red arrow = robot'))
    } else {
      mapHost.append(el('p', `Map preview unavailable for ${fresh.map}.`))
    }

    const wpSection = el('section')
    wpSection.append(
      el('h3', `Waypoints (${fresh.points.length} · ${Math.round(routeLengthM(fresh.points))} m)`),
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
      if (runToken !== panel.generation) return
      try {
        const st = await getRouteApi('status')
        if (runToken !== panel.generation) return
        latestSt = st
        const isThisRunning = st.active && st.run.routeId === fresh.id
        redrawMap()
        const sig = JSON.stringify([
          st.activeMap,
          st.mapWarning,
          st.run,
          st.saving,
          st.unsaved,
          poseSummary(st.pose),
        ])
        place.update(st.pose)
        if (sig !== lastRender) {
          lastRender = sig
          statusHost.replaceChildren()
          const banner = runBanner(st, {
            parent: () => routeDetail(fresh, parent),
            onLive: () => liveRun(routeDetail),
            onRefresh: () => {
              lastRender = ''
              tick()
            },
          })
          if (banner) statusHost.append(banner)

          controlsHost.replaceChildren()
          const ps = poseSummary(st.pose)
          const locOk = !st.pose || ps.ok
          const canStart =
            !st.active &&
            !st.saving &&
            st.activeMap === fresh.map &&
            locOk &&
            ['idle', 'connected', 'finished'].includes(panel.state?.phase || 'idle')
          if (!isThisRunning) {
            const startBtn = button(
              'Start route',
              () => confirmRouteStart(fresh, () => routeDetail(fresh, parent)),
              '',
            )
            startBtn.disabled = !canStart
            controlsHost.append(control(startBtn))
            if (st.mapWarning && st.activeMap === fresh.map)
              controlsHost.append(el('p', st.mapWarning, 'caution'))
            if (!canStart) {
              const reason = st.active
                ? 'Another run is active.'
                : st.saving
                  ? 'Saving the last recordings.'
                  : st.activeMap !== fresh.map
                    ? `Load map “${fresh.map}” in Files first (active: ${st.activeMap || 'none'}).`
                    : !locOk
                      ? ps.silent
                        ? 'The robot does not answer.'
                        : 'The robot does not know where it is on the map. Set its position above first.'
                      : 'Finish mapping first.'
              controlsHost.append(control(el('p', reason, 'caution')))
            }
            controlsHost.append(
              control(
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
                    panel.notice = 'Waypoint order reversed.'
                    routeDetail(saved.route, parent)
                  }),
                  button(
                    'Delete',
                    () => {
                      const prev = () => routeDetail(fresh, parent)
                      view('Delete route', prev, () => {
                        body.append(
                          el('p', `Delete saved route “${fresh.name}”?`),
                          control(
                            button(
                              'Delete route',
                              async () => {
                                await postRouteApi({ op: 'delete', id: fresh.id })
                                panel.notice = `Deleted route “${fresh.name}”.`
                                routesHome()
                              },
                              'danger',
                            ),
                          ),
                          button('Cancel', prev),
                        )
                      })
                    },
                    'remove',
                  ),
                ),
              ),
            )
          }
          controlsHost.append(wpSection)
        }
      } catch (e) {
        if (runToken === panel.generation) error(e)
      }
      if (runToken === panel.generation) panel.timer = setTimeout(tick, 1200)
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
    const importHost = el('div')
    const mapHost = el('div')
    const wpHost = el('div', '', 'wp-list')
    const summaryEl = el('p', '')

    let gridData = null
    let livePose = info.pose || null
    const place = locator({
      host: locHost,
      points: () => points,
      hasMap: () => !!gridData,
      allowed: () => !panel.state?.routing,
      redraw: () => redraw(),
      onPose: (pose) => (livePose = pose),
    })

    const redraw = () => {
      place.update(livePose)
      if (gridData) drawRouteOverlay(gridData, points, { pose: livePose, locPin: place.pin() })
      summaryEl.textContent = points.length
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
        panel.notice = `Saved route “${saved.route.name}”.`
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
      control(saveBtn),
    )

    // Load interactive floor plan
    gridData = await loadRouteGrid(mapName, runToken).catch(() => null)
    if (runToken !== panel.generation) return
    if (gridData) {
      gridData.canvas.classList.add('pickable')
      gridData.canvas.addEventListener('click', (ev) => {
        const w = mapClickWorld(ev, gridData)
        if (!w) return
        if (place.taps()) return place.tap(w)
        const [wx, wy] = w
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
      zoomable(gridData.canvas, mapHost)
    } else {
      mapHost.append(el('p', 'Floor plan grid unavailable. Import a recorded path below.'))
    }

    // Load importable recorded walks for this map
    getRouteApi('sources', { map: mapName })
      .then(({ sources }) => {
        if (runToken !== panel.generation || !sources?.length) return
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
      if (runToken !== panel.generation) return
      try {
        const st = await getRouteApi('status')
        if (runToken !== panel.generation) return
        livePose = st.pose
        place.update(livePose)
        if (gridData) drawRouteOverlay(gridData, points, { pose: livePose, locPin: place.pin() })
      } catch {
        /* ignore transient poll error */
      }
      if (runToken === panel.generation) panel.timer = setTimeout(pollPose, 1500)
    }
    panel.timer = setTimeout(pollPose, 1500)
  })
}
