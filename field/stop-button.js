// The one Stop. It has the same place at the top of every screen, so it stays in reach above the keyboard, on a
// question and while a screen is still loading. One tap, no question.
import { sendStop } from './route-api.js'

const NAMES = {
  route: 'Stop route',
  recording: 'Stop recording',
  robot: 'Stop robot',
  all: 'Stop robot and recording',
}
const MAY_WALK = 'The robot may still be walking. Use the controller or the physical E-stop.'
// What there is to stop now, as the robot last said it. An empty text hides the button.
let what = ''
const walks = (kind) => kind === 'robot' || kind === 'all'
// Why the last tap did not stop the robot. It stays beside Stop, on every screen, until the next tap, until the robot
// has confirmed after all or until there is something else to stop.
let refused = null
let refusedAt = 0
const READ_MS = 8000
function refuse(e) {
  refused = e
  refusedAt = performance.now()
}
let current = null
// The newest stop that the robot has not answered. The button can be tapped again before that.
let sent = null

function draw() {
  for (const b of document.querySelectorAll('.stop-now')) {
    b.hidden = !what
    b.disabled = !!current
    b.textContent = current ? 'Stopping…' : what === 'all' ? 'Stop all' : NAMES[what]
    b.setAttribute('aria-label', current ? 'Stopping…' : NAMES[what] || 'Stop')
  }
  for (const note of document.querySelectorAll('.not-stopped')) {
    note.textContent = refused?.message || MAY_WALK
    note.hidden = !refused && !walks(what)
    note.classList.toggle('refused', !!refused)
  }
  document.body.classList.toggle('can-stop', !!what)
}

export function showStop(kind) {
  // As long as a stop has no answer, somebody may want to tap it again
  if (!kind && sent) return
  const before = refused
  // An open stop is over once the robot has confirmed. Every other answer belongs to what there was to stop then. With
  // nothing to stop, no next tap clears it, so it goes once it has been read. A stop that came too late for its run was
  // refused because of what goes on now, so that is said as long as it goes on.
  const over = refused?.late
    ? !kind || walks(kind)
    : kind !== what && (!refused?.open || (walks(what) && !walks(kind)))
  if (over || (!kind && performance.now() - refusedAt > READ_MS)) refused = null
  if (kind === what && refused === before) return
  what = kind
  draw()
}

async function stop() {
  const own = (current = sent = {})
  refused = null
  const free = () => {
    if (current !== own) return
    current = null
    draw()
  }
  draw()
  try {
    // Without an answer the button works again, so the operator can go on tapping it
    const info = await sendStop('stop', {
      mayWalk: () => what !== 'recording',
      onSilence: free,
    })
    if (info && !info.active) {
      const open = info.run?.unconfirmed || info.stray || info.stopped === false
      what = open ? 'robot' : ''
    }
  } catch (e) {
    if (e.open) what = 'robot'
    refuse(e)
  } finally {
    if (sent === own) sent = null
    free()
    draw()
  }
}

// True for a stop that came too late and was meant for an earlier run
export function showRefused(e) {
  if (!e.late && !e.open) return false
  refuse(e)
  draw()
  return true
}

const TAP_PX = 15 // a finger that moves further scrolls
// On the glass: an enlarged page moves along with the finger
const glass = ({ clientX, clientY }) => {
  const { offsetLeft, offsetTop, scale } = visualViewport
  return { x: (clientX - offsetLeft) * scale, y: (clientY - offsetTop) * scale }
}
export function connectStop() {
  for (const b of document.querySelectorAll('.stop-now')) {
    b.onclick = stop
    // While another finger rests on the screen, a browser makes no click from a tap. So the taps are counted here.
    const fingers = new Map()
    const follow = ({ changedTouches }) => {
      for (const t of changedTouches) {
        const from = fingers.get(t.identifier)
        const { x, y } = glass(t)
        if (from && Math.hypot(x - from.x, y - from.y) > TAP_PX) fingers.delete(t.identifier)
      }
    }
    b.ontouchstart = ({ changedTouches }) => {
      for (const t of changedTouches) if (t.target === b) fingers.set(t.identifier, glass(t))
    }
    b.ontouchmove = follow
    b.ontouchcancel = () => fingers.clear()
    b.ontouchend = (e) => {
      follow(e)
      const taps = [...e.changedTouches].filter((t) => fingers.delete(t.identifier))
      if (!taps.length || b.disabled || b.hidden) return
      if (e.cancelable) e.preventDefault()
      stop()
    }
  }
}
