// Tells the robot where it stands on the map. Every way ends with an arrow on the map and a yes, because a wrong
// position sends the robot along the wrong path.
import { button, control, el, error, problem, steady } from './panel-view.js'
import { poseSummary, postRouteApi } from './route-api.js'
import { startPointPose } from './route-map.js'

// `points` returns the points of the route, `allowed` whether the position can be set now. `redraw` runs when the
// arrow on the map changes. `onPose` gets the position after the robot took it.
export function locator({ host, points, hasMap, allowed, redraw, onPose = () => {} }) {
  let open = false
  let step = '' // '', 'place', 'heading' or 'check'
  let pin = null
  let busy = false
  let note = ''
  let pose = null
  let shown = ''

  const go = (nextStep, nextPin = null, nextOpen = open) => {
    step = nextStep
    pin = nextPin
    open = nextOpen
    note = ''
    show()
    redraw()
  }

  async function send() {
    const { x, y, z = 0, yaw } = pin
    busy = true
    note = 'Sending the position to the robot…'
    step = ''
    show()
    try {
      problem.hidden = true
      const answer = await postRouteApi({ op: 'localize', x, y, z, yaw })
      if (answer.pose) onPose((pose = answer.pose))
      note = 'Position sent. Waiting for the robot to find itself on the map…'
      open = false
    } catch (e) {
      note = ''
      error(e)
    } finally {
      busy = false
      pin = null
      show()
      redraw()
    }
  }

  const question = () => {
    const place = pin.point ? 'Is the robot at point 1' : 'Is the robot at the orange arrow'
    return hasMap()
      ? `${place}, facing the way the ${pin.point ? 'orange ' : ''}arrow points?`
      : `${place} (x ${pin.x.toFixed(1)} m, y ${pin.y.toFixed(1)} m), facing point 2?`
  }

  function show() {
    const ps = poseSummary(pose)
    if (ps.ok) note = ''
    const text =
      step === 'place'
        ? 'Tap where the robot stands on the map'
        : step === 'heading'
          ? 'Tap the direction the robot faces'
          : step === 'check'
            ? question()
            : note || ps.text
    const can = !busy && allowed()
    const key = JSON.stringify([text, can, ps.ok, open, step, !!points().length, hasMap()])
    if (key === shown) return
    shown = key
    const bar = el('div', '', 'loc-bar ' + (ps.ok ? 'ok' : 'lost'))
    bar.append(el('strong', text))
    if (can) {
      const actions = control(el('div', '', 'loc-actions'))
      const first = startPointPose(points())
      if (step === 'heading')
        actions.append(button('It faces right on the map', () => go('check', { ...pin, yaw: 0 })))
      if (step === 'check') {
        const yes = button('Yes, set position', send, '')
        steady(yes)(false)
        actions.append(yes)
      }
      if (!step && ps.ok && !open)
        actions.append(button('Change position', () => go('', null, true)))
      else if (!step) {
        if (hasMap()) actions.append(button('Show on the map', () => go('place')))
        if (first)
          actions.append(
            button('Set position to point 1', () => go('check', { ...first, point: true })),
          )
      }
      if (step || (open && ps.ok)) actions.append(button('Cancel', () => go('', null, false)))
      bar.append(actions)
    }
    host.replaceChildren(bar)
  }

  return {
    pin: () => pin,
    // Taps on the map belong to the position now, not to the route
    taps: () => !!step,
    update(now) {
      pose = now
      show()
    },
    tap([x, y]) {
      if (step === 'place') return go('heading', { x: +x.toFixed(3), y: +y.toFixed(3) })
      if (step === 'heading')
        go('check', { ...pin, yaw: +Math.atan2(y - pin.y, x - pin.x).toFixed(4) })
    },
  }
}
