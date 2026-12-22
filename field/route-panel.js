import {
  panel,
  view,
  button,
  byId,
  body,
  el,
  line,
  gridImage,
  zoomable,
  problem,
  error,
} from './panel-view.js'
import { routeGrid, drawRouteOverlay, startPointPose, mapClickWorld } from './route-map.js'

const routeUrl = (op = 'overview', extra = {}) => '/routes?' + new URLSearchParams({ op, ...extra })
async function getRouteApi(op = 'overview', extra = {}) {
  const r = await fetch(routeUrl(op, extra), { cache: 'no-store', signal: panel.abort.signal })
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
  if (run !== panel.generation) return null
  return routeGrid(r.headers, gridImage(r, data))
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

export function routesHome() {
  view('Routes', null, async (runToken) => {
    const host = el('div')
    body.append(host)
    let layoutKey = ''
    const refresh = async () => {
      if (runToken !== panel.generation) return
      try {
        const info = await getRouteApi('overview')
        if (runToken !== panel.generation) return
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
        if (runToken === panel.generation) error(e)
      }
      if (runToken === panel.generation) panel.timer = setTimeout(refresh, 1500)
    }
    await refresh()
  })
}

function confirmRouteStart(route, mapName, mapWarning, pose, parent) {
  view('Start route', parent, () => {
    const go = button(mapWarning ? 'Start route anyway' : 'Start route now', async () => {
      if (panel.pending) return
      panel.pending = true
      go.disabled = byId('dismiss').disabled = byId('up').disabled = true
      go.textContent = 'Starting on robot…'
      const runToken = panel.generation
      try {
        await postRouteApi({
          op: 'start',
          id: route.id,
          confirmed: true,
          acceptWarning: !!mapWarning,
          version: panel.state?.version,
        })
        if (runToken !== panel.generation) return
        panel.notice = `Route "${route.name}" started onboard. The robot will continue even if this device disconnects.`
      } catch (e) {
        if (runToken !== panel.generation) return
        panel.notice = e.message
      } finally {
        panel.pending = false
        byId('dismiss').disabled = byId('up').disabled = false
        if (runToken === panel.generation) routeDetail(route, routesHome)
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
      ...(mapWarning
        ? [
            el(
              'p',
              mapWarning +
                ' The robot will move by itself on this map and could leave the planned path.',
              'caution',
            ),
          ]
        : []),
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
    if (runToken !== panel.generation) return
    const fresh = info0.routes.find((r) => r.id === route.id) || route
    let gridData = null
    try {
      gridData = await loadRouteGrid(fresh.map, runToken)
    } catch {
      gridData = null
    }
    if (runToken !== panel.generation) return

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
        ['idle', 'connected', 'finished'].includes(panel.state?.phase || 'idle')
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
            locOk &&
            ['idle', 'connected', 'finished'].includes(panel.state?.phase || 'idle')
          if (!isThisRunning) {
            const startBtn = button(
              'Start route',
              () =>
                confirmRouteStart(fresh, st.activeMap, st.mapWarning, st.pose, () =>
                  routeDetail(fresh, parent),
                ),
              '',
            )
            startBtn.disabled = !canStart
            controlsHost.append(startBtn)
            if (st.mapWarning && st.activeMap === fresh.map)
              controlsHost.append(el('p', st.mapWarning, 'caution'))
            if (!canStart) {
              const reason = st.active
                ? 'Another route is currently running.'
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
                        button(
                          'Delete route',
                          async () => {
                            await postRouteApi({ op: 'delete', id: fresh.id })
                            panel.notice = `Deleted route “${fresh.name}”.`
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
    if (runToken !== panel.generation) return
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
        renderLocBar()
        if (gridData) drawRouteOverlay(gridData, points, { pose: livePose, locPin })
      } catch {
        /* ignore transient poll error */
      }
      if (runToken === panel.generation) panel.timer = setTimeout(pollPose, 1500)
    }
    panel.timer = setTimeout(pollPose, 1500)
  })
}
