// Marks tapped on this device. Each one goes to the robot at once. Without a connection it waits here, also when the
// page is closed, and is sent as soon as the robot answers again. The robot then looks up where it was at that moment.
import { postRouteApi, within } from './route-api.js'

const KEY = 'field-marks'
const read = () => {
  try {
    const found = JSON.parse(localStorage.getItem(KEY))
    return Array.isArray(found) ? found : []
  } catch {
    return []
  }
}
let waiting = read()
let sending = ''
let onChange = () => {}

function keep() {
  try {
    if (waiting.length) localStorage.setItem(KEY, JSON.stringify(waiting))
    else localStorage.removeItem(KEY)
  } catch {
    // A private window has no storage. The marks then wait as long as the page is open.
  }
  onChange()
}

export const waitingMarks = (run) => waiting.filter((m) => !run || m.run === run)

// Runs whenever the number of waiting marks changes. `lost` names a mark that the robot will never take.
export function watchMarks(fn) {
  onChange = fn
  fn()
}

// Returns the mark as the robot saved it, or as it waits on this device.
export async function addMark(run) {
  const mark = { run, id: crypto.randomUUID(), t: Date.now(), note: '' }
  waiting.push(mark)
  keep()
  const { saved, lost } = await sendMarks()
  const no = lost.find((l) => l.id === mark.id)
  if (no) throw Error(no.reason)
  return saved.find((m) => m.id === mark.id) || { ...mark, pose: null, waiting: true }
}

// A mark that is already on its way to the robot can no longer be changed here
export function changeWaiting(id, note) {
  const mark = waiting.find((m) => m.id === id)
  if (!mark || (note === null && sending === id)) return false
  if (note === null) waiting = waiting.filter((m) => m !== mark)
  else mark.note = note
  keep()
  if (note !== null) void sendMarks()
  return true
}

// Sends them in the order of the taps. Stops at the first one that gets no answer.
let round = null
export const sendMarks = () => (round ||= send().finally(() => (round = null)))
async function send() {
  const saved = []
  const lost = []
  while (waiting.length) {
    const mark = waiting[0]
    const { run, id, t, note } = mark
    sending = id
    try {
      const body = { op: 'mark', id: run, mark: id, ago: Date.now() - t, note }
      const answer = await within(6000, (signal) => postRouteApi(body, signal))
      // A description that was typed in the meantime goes in the next round
      if (mark.note !== note) continue
      saved.push(answer.mark)
    } catch (e) {
      // No connection, not signed in, not in control or a full disk can all change, so the mark waits
      if (e.status !== 409) break
      lost.push({ id, reason: e.message })
      onChange({ lost: mark, reason: e.message })
    } finally {
      sending = ''
    }
    waiting = waiting.filter((m) => m !== mark)
    keep()
  }
  return { saved, lost }
}
