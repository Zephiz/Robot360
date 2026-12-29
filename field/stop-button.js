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
let current = null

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
  if (kind === what) return
  // A run that only ends, or a robot that is seen walking, does not answer whether the last stop worked
  const open = kind === 'robot' || (!kind && !walks(what))
  if (!open || refused?.late || refused?.status !== 409) refused = null
  what = kind
  draw()
}

async function stop() {
  const own = (current = {})
  refused = null
  const free = () => {
    if (current !== own) return
    current = null
    draw()
  }
  draw()
  try {
    // Without an answer the button works again, so the operator can go on tapping it
    const info = await sendStop('stop', { mayWalk: what !== 'recording', onSilence: free })
    if (info && !info.active) {
      const open = info.run?.unconfirmed || info.stray || info.stopped === false
      what = open ? 'robot' : ''
    }
  } catch (e) {
    refused = e
  } finally {
    free()
    draw()
  }
}

// True for a stop that came too late and was meant for an earlier run
export function showRefused(e) {
  if (!e.late) return false
  refused = e
  draw()
  return true
}

const TAP_PX = 15 // a finger that moves further scrolls
export function connectStop() {
  for (const b of document.querySelectorAll('.stop-now')) {
    b.onclick = stop
    // While another finger rests on the screen, a browser makes no click from a tap. So the taps are counted here.
    const fingers = new Map()
    const follow = ({ changedTouches }) => {
      for (const { identifier, clientX, clientY } of changedTouches) {
        const from = fingers.get(identifier)
        if (from && Math.hypot(clientX - from.x, clientY - from.y) > TAP_PX)
          fingers.delete(identifier)
      }
    }
    b.ontouchstart = ({ changedTouches }) => {
      for (const { target, identifier, clientX: x, clientY: y } of changedTouches)
        if (target === b) fingers.set(identifier, { x, y })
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
