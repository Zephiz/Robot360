// The one Stop. It has the same place at the top of every screen, so it stays in reach above the keyboard, on a
// question and while a screen is still loading. One tap, no question.
import { sendStop } from './route-api.js'

const NAMES = {
  route: 'Stop route',
  recording: 'Stop recording',
  robot: 'Stop robot',
  all: 'Stop robot and recording',
}
// What there is to stop now, as the robot last said it. An empty text hides the button.
let what = ''
let current = null
let report = () => {}

function draw() {
  for (const b of document.querySelectorAll('.stop-now')) {
    b.hidden = !what
    b.disabled = !!current
    b.textContent = current ? 'Stopping…' : what === 'all' ? 'Stop all' : NAMES[what]
    b.setAttribute('aria-label', current ? 'Stopping…' : NAMES[what] || 'Stop')
  }
  // The other screens say this in their own way
  for (const note of document.querySelectorAll('.not-stopped'))
    note.hidden = what !== 'robot' && what !== 'all'
  document.body.classList.toggle('can-stop', !!what)
}

export function showStop(kind) {
  if (kind === what) return
  what = kind
  draw()
}

async function stop() {
  const own = (current = {})
  const free = () => {
    if (current !== own) return
    current = null
    draw()
  }
  draw()
  try {
    // Without an answer the button works again, so the operator can go on tapping it
    const info = await sendStop('stop', { mayWalk: what !== 'recording', onSilence: free })
    if (info && !info.active) what = info.run?.unconfirmed || info.stopped === false ? 'robot' : ''
  } catch (e) {
    report(e)
  } finally {
    free()
    draw()
  }
}

// `onProblem` shows what the robot answered when it could not stop
export function connectStop(onProblem) {
  report = onProblem
  for (const b of document.querySelectorAll('.stop-now')) b.onclick = stop
}
