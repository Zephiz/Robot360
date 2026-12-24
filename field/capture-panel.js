import {
  panel,
  view,
  button,
  control,
  body,
  byId,
  el,
  line,
  zoomable,
  error,
} from './panel-view.js'
import { drawMarks, drawRobot, drawRouteOverlay, drawTrack } from './route-map.js'
import { getRouteApi, loadRouteGrid, poseSummary, postRouteApi } from './route-api.js'
import { addMark } from './marks.js'
import { RECORDER, markEditor, recordChoice, runBanner, runsList, unfinished } from './run-panel.js'
import { x5Clips } from './x5-panel.js'

const liveImage = (name) =>
  '/library?' + new URLSearchParams({ op: 'live', id: name, start: Date.now() })

// One screen for every capture. A route moves the robot, so it keeps its own screen with the confirmation.
export function captureHome(openRoute) {
  const here = () => captureHome(openRoute)
  view('Capture', null, async (token) => {
    const info = await getRouteApi('overview')
    if (token !== panel.generation) return
    if (info.active) return liveRun(openRoute)
    const host = el('div')
    let shown = ''
    let lastRun = info.run
    const showLast = (now) => {
      lastRun = now.run
      const key = JSON.stringify([now.run, now.saving, now.unsaved])
      if (key === shown) return
      shown = key
      const banner = runBanner(now, { parent: here, onRefresh: here })
      host.replaceChildren(...(banner ? [banner] : []))
    }
    showLast(info)
    body.append(host)

    const card = el('section')
    card.append(control(el('h3', 'New capture')))
    const { place } = info
    card.append(
      el(
        'p',
        [place?.site, place?.floor, info.activeMap].filter(Boolean).join(' · ') || 'No map loaded',
      ),
    )
    const route = el('select')
    route.setAttribute('aria-label', 'Route')
    route.add(new Option('No route. I drive the robot.', ''))
    const routes = info.routes.filter((r) => r.map === info.activeMap)
    for (const r of routes) route.add(new Option('Route: ' + r.name, r.id))
    const name = el('input')
    name.maxLength = 60
    name.placeholder = 'Name (optional)'
    name.setAttribute('aria-label', name.placeholder)
    const record = recordChoice(info.recorders)
    const note = el('p')
    for (const node of [route, name, record.box, note]) control(node)
    let go = control(button('Start recording', start, ''))
    let asked = false
    const describe = () => {
      const manual = !route.value
      name.hidden = record.box.hidden = !manual
      go.textContent = manual ? 'Start recording' : 'Review route'
      const lost = !poseSummary(info.pose).ok
      note.className = manual && lost ? 'caution' : ''
      note.textContent = !manual
        ? 'Choose the recordings and confirm on the next screen. The robot does not move yet.'
        : lost || !info.activeMap
          ? 'The robot does not know where it is on a map. You can record, but the path and marks may have no position.'
          : 'Drive with the controller. Field records and does not move the robot.'
    }
    route.onchange = describe
    describe()
    card.append(
      route,
      name,
      record.box,
      note,
      go,
      button('Runs', () => runsList(here)),
    )
    if (info.recorders?.x5) card.append(button('X5 clips', () => x5Clips(here)))
    body.append(card)

    async function start() {
      if (panel.pending) return
      if (route.value)
        return openRoute(
          routes.find((r) => r.id === route.value),
          here,
        )
      if (lastRun.canContinue && !asked) {
        asked = true
        const fresh = control(button('Start a new run', start))
        go.replaceWith(...unfinished(lastRun, here), fresh)
        go = fresh
        return
      }
      panel.pending = true
      go.disabled = byId('dismiss').disabled = byId('up').disabled = true
      go.textContent = 'Starting…'
      try {
        await postRouteApi({ op: 'manual', name: name.value, record: record.value() })
      } catch (e) {
        panel.alarm = e.answered
          ? 'Not recording. ' + e.message
          : 'No answer from the robot. Check on this screen whether it is recording.'
      } finally {
        panel.pending = false
        byId('dismiss').disabled = byId('up').disabled = false
        if (token === panel.generation) here()
      }
    }

    // The X5 takes a few seconds to answer
    async function tick() {
      if (token !== panel.generation) return
      const [now, last] = await Promise.all(
        ['recorders', 'status'].map((op) => getRouteApi(op).catch(() => null)),
      )
      if (token !== panel.generation || panel.pending) return
      // Another device may have started a run
      if (last?.active) return liveRun(openRoute)
      if (last) showLast(last)
      if (now && !last?.saving) record.update(now.recorders)
      panel.timer = setTimeout(tick, last?.saving ? 1000 : 3000)
    }
    await tick()
  })
}

// Follows a run while it is active: the recorders, the map with the walked path, and the marks.
// `kept` is this screen as it was before a description was typed. It comes back at once, also without a connection.
export function liveRun(openRoute, kept = null) {
  const home = () => captureHome(openRoute)
  view('Capture', null, async (token) => {
    let info = kept?.info || (await getRouteApi('status'))
    if (token !== panel.generation) return
    const { runId } = info.run
    if (!info.active || !runId) return home()
    const { run, track } = kept || (await getRouteApi('view', { id: runId }))
    if (token !== panel.generation) return
    const statusHost = el('div')
    const pictures = el('div', '', 'run-cameras')
    const mapHost = el('div')
    const last = el('p', '', 'mark-last')
    const mark = control(button('Mark location', tapMark, 'mark-button'))
    const describe = control(button('Add a description', null))
    describe.hidden = true
    const alert = el('p', '', 'recorder-alert')
    alert.setAttribute('role', 'alert')
    alert.hidden = true
    body.append(alert, mark, line(last, describe), statusHost, pictures, mapHost)
    const grid = kept
      ? kept.grid
      : run.map && (await loadRouteGrid(run.map, token).catch(() => null))
    if (token !== panel.generation) return
    if (grid) zoomable(grid.canvas, mapHost)
    else mapHost.append(el('p', 'No map to show for this run.'))

    // The tap counts from now on, whether the robot answers or not
    function tapMark() {
      last.textContent = `Marked at ${new Date().toLocaleTimeString()}. Sending it…`
      describe.hidden = true
      addMark(runId).then((saved) => {
        if (token !== panel.generation) return
        if (!saved.waiting) info.run.marks = [...info.run.marks, saved]
        sayMarked(saved)
        draw()
      }, notMarked)
    }

    function notMarked(e) {
      if (token !== panel.generation) return
      last.textContent = ''
      error(e)
    }

    let latest = null
    function sayMarked(saved) {
      latest = saved
      last.textContent =
        `Marked at ${new Date(saved.t).toLocaleTimeString()}` +
        (saved.waiting
          ? '. It waits on this device until the robot answers.'
          : saved.pose
            ? ''
            : '. The position is not known.')
      describe.hidden = false
      describe.onclick = () =>
        markEditor(runId, saved, () =>
          liveRun(openRoute, { info, run, track, grid, latest: saved }),
        )
    }
    if (kept?.latest) sayMarked(kept.latest)

    function draw() {
      if (!grid) return
      const { pose } = info
      drawRouteOverlay(grid, run.route?.points || [], {
        currentIndex: info.run.currentIndex,
        running: true,
        under: () => drawTrack(grid, track),
      })
      drawMarks(grid, info.run.marks)
      if (pose) drawRobot(grid, pose)
    }

    // The operator watches the robot, not the screen, so a recorder that drops out also makes the phone vibrate.
    let alerted = ''
    function warn(now) {
      const lost = now.live.filter((r) => r.ok === false)
      const gaps = now.parts.at(-1)?.gaps || []
      const text = lost
        .map(({ id, text: what }) => {
          const from = gaps.findLast((g) => g.id === id && !g.to)?.from
          const since = from ? `, ${new Date(from).toLocaleTimeString()}` : ''
          return `${RECORDER[id]}${since}: ${what.replace(/\.$/, '')}.`
        })
        .join(' ')
      const ids = lost.map((r) => r.id).join()
      if (ids && ids !== alerted) navigator.vibrate?.([300, 150, 300])
      alerted = ids
      const others = lost.length < now.live.length ? ' The others are still recording.' : ''
      // Without contact the recorder may be fine, so a restart is not the first thing to try.
      const restart = lost.some((r) => !/^No contact/.test(r.text))
        ? ' To record it again, stop and choose Continue.'
        : ''
      const message = text && text + others + restart
      if (alert.textContent !== message) alert.textContent = message
      alert.hidden = !message
    }

    let shown = ''
    function show() {
      const { pose, run: now } = info
      warn(now)
      const key = JSON.stringify([now, info.unsaved, info.stray, poseSummary(pose)])
      if (key !== shown) {
        shown = key
        statusHost.replaceChildren(
          runBanner(info, { parent: () => liveRun(openRoute), onRefresh: refresh }),
        )
      }
      const names = now.live.filter((r) => r.ok && ['front', 'rear'].includes(r.id))
      if (panel.state?.practice) names.length = 0
      for (const { id } of names) {
        let tile = pictures.querySelector(`[data-camera=${id}]`)
        if (!tile) {
          tile = el('figure', '', 'run-camera')
          tile.dataset.camera = id
          const image = el('img')
          image.alt = id + ' camera'
          tile.append(image, el('figcaption', id === 'front' ? 'Front' : 'Rear'))
          pictures.append(tile)
        }
        tile.querySelector('img').src = liveImage(id)
      }
      for (const tile of [...pictures.children])
        if (!names.some((r) => r.id === tile.dataset.camera)) tile.remove()
      draw()
    }

    async function refresh() {
      clearTimeout(panel.timer)
      if (token !== panel.generation) return
      try {
        const next = await getRouteApi('status')
        if (token !== panel.generation) return
        info = next
        if (!info.active || info.run.runId !== runId) return home()
        const sent = latest?.waiting && info.run.marks?.find((m) => m.id === latest.id)
        if (sent) sayMarked(sent)
        const { pose } = info
        if (pose && pose.t !== track.at(-1)?.[1])
          track.push([
            info.run.parts.length,
            pose.t,
            pose.x,
            pose.y,
            pose.yaw,
            pose.loc === 0 ? 0 : 1,
          ])
        show()
      } catch (e) {
        error(e)
      }
      if (token === panel.generation) panel.timer = setTimeout(refresh, 1200)
    }
    show()
    panel.timer = setTimeout(refresh, 1200)
  })
}
