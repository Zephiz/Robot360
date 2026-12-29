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
// Why the last tap stopped nothing. It stays beside Stop until the next tap or until there is something else to stop.
let refused = ''
let current = null
let report = () => {}

function draw() {
  for (const b of document.querySelectorAll('.stop-now')) {
    b.hidden = !what
    b.disabled = !!current
    b.textContent = current ? 'Stopping…' : what === 'all' ? 'Stop all' : NAMES[what]
    b.setAttribute('aria-label', current ? 'Stopping…' : NAMES[what] || 'Stop')
  }
  for (const note of document.querySelectorAll('.not-stopped')) {
    note.textContent = refused || MAY_WALK
    note.hidden = !refused && what !== 'robot' && what !== 'all'
    note.classList.toggle('late', !!refused)
  }
  document.body.classList.toggle('can-stop', !!what)
}

export function showStop(kind) {
  if (kind === what) return
  what = kind
  refused = ''
  draw()
}

async function stop() {
  const own = (current = {})
  refused = ''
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
      const walks = info.run?.unconfirmed || info.stray || info.stopped === false
      what = walks ? 'robot' : ''
    }
  } catch (e) {
    if (!showRefused(e)) report(e)
  } finally {
    free()
    draw()
  }
}

// True for a stop that came too late and was meant for an earlier run
export function showRefused(e) {
  if (!e.late) return false
  refused = e.message
  draw()
  return true
}

// `onProblem` shows what the robot answered when it could not stop
export function connectStop(onProblem) {
  report = onProblem
  for (const b of document.querySelectorAll('.stop-now')) {
    b.onclick = stop
    // While another finger rests on the screen, a browser makes no click from a tap
    b.ontouchend = (e) => {
      const { clientX, clientY } = e.changedTouches[0]
      if (b.disabled || document.elementFromPoint(clientX, clientY) !== b) return
      if (e.cancelable) e.preventDefault()
      stop()
    }
  }
}
