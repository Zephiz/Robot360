// Reads what the robot reports about itself, and notices when somebody stops it: the red button, the emergency stop,
// the controller, another program. The reports have a connection of their own, because answers on the one that carries
// the stops would hide that the robot no longer takes any (see `asked` in nav.mjs).
import { setImmediate as turn, setTimeout as delay } from 'node:timers/promises'
import { createNavClient, num } from './nav.mjs'

// Motion states of the guide (1.3.1.1). A robot that was ready and then stands up was down in between, even if it lay
// for less time than there is between two reports.
const [STANDS_UP, READY] = [1, 17]
const DOWN = { 0: 'that it lies down', 4: 'that it sits' }
const STOPPED = { 2: 'a soft emergency stop', 3: 'a soft stop (damping)' }
const MODES = { 0: 'manual mode', 2: 'assist mode' }
const NAVIGATION = 1

const [IDLE, LEAVES_DOCK, PREPARES, WALKS, REACHED, ENTERS_DOCK] = [0, 1, 2, 3, 4, 5]
export const RESTING = [IDLE, REACHED]
export const MOVING = [LEAVES_DOCK, PREPARES, WALKS, ENTERS_DOCK]
export const PAUSED = 255
const [NO_ERROR, ARRIVED, CANCELLED] = [0, 0x2300, 0x2302]
// Ends of a point that come from the robot or the person beside it
export const STOPPED_BY = {
  [CANCELLED]: 'the task was cancelled at the robot',
  0xa301: 'the robot reported a soft stop or a fall',
  0xa328: 'the robot was not in navigation mode',
}
const OTHER_POINT = 'the robot got a point that is not from this route'
// The robot still works on this point
export const underWay = (task, number) =>
  task?.point === number && [...MOVING, PAUSED].includes(task.status)

// At rest the position wanders by about 4 cm, and the robot settles by about 10 cm after it arrived
const MOVED_M = 0.5

function readReport({ BasicStatus: s } = {}) {
  const found = { motion: num(s?.MotionState), hes: num(s?.HES), mode: num(s?.ControlUsageMode) }
  return Object.values(found).includes(null) ? null : { ...found, sleep: num(s.Sleep) || 0 }
}

// Lets Node read what has already arrived. The second turn covers what came in during the first one.
async function catchUp() {
  await turn()
  await turn()
}

export function createRobotWatch({
  host,
  port,
  beatMs = 500,
  // The reports come twice a second. After this long without one, Field no longer knows what happens at the robot.
  silentMs = 2000,
  // Nothing older than this decides whether a point goes out
  freshMs = 1000,
  // The robot may need this long after an arrival before its task and its position have settled
  settleMs = 2000,
  // How long the reports go on after a screen last asked for them
  keepMs = 30000,
} = {}) {
  let latest = null
  let guard = null
  let keepUntil = 0
  let beating = null
  let heardAt = 0
  let openedAt = 0
  const link = createNavClient({
    host,
    port,
    onFrame({ type, command, items }) {
      heardAt = performance.now()
      if (type !== 1002 || command !== 6) return
      const report = readReport(items)
      if (!report) return
      latest = { ...report, at: heardAt }
      guard?.hear(latest)
    },
  })
  const fresh = () => !!latest && performance.now() - latest.at <= freshMs

  function open() {
    if (beating) return
    openedAt = heardAt = performance.now()
    const beat = () => {
      const now = performance.now()
      if (!guard && now > keepUntil) return close()
      // A connection without any answer is dead, even if nothing closed it. The next heartbeat opens a new one.
      if (now - heardAt > silentMs + beatMs) {
        heardAt = now
        link.close()
      }
      link.heartbeat().catch(() => {})
    }
    beating = setInterval(beat, beatMs)
    beating.unref()
    beat()
  }

  function close() {
    clearInterval(beating)
    beating = latest = null
    link.close()
  }

  // What the robot reports now: 'ok', 'lying', 'estop', 'unknown' for a state that is not in the guide, or 'silent'.
  // Waits for a report that is due, but not each time for a robot that sends none.
  async function state() {
    keepUntil = performance.now() + keepMs
    open()
    const due = Math.max(openedAt, latest?.at || 0) + silentMs + beatMs
    while (!fresh() && performance.now() < due) await delay(50)
    if (!fresh()) return 'silent'
    const { motion, hes, sleep } = latest
    if (hes) return 'estop'
    if (sleep || motion in DOWN || motion in STOPPED) return 'lying'
    return [STANDS_UP, READY].includes(motion) ? 'ok' : 'unknown'
  }

  // Watches one part of a route, from the tap to its end. Keeps the first stop that it sees, because a robot that
  // looks fine again a second later was still stopped. What the robot already showed at the tap is not a new stop.
  // `cancels` tells whether Field itself still cancels an older point.
  function watchRoute({ task: before, pose: startedAt, cancels, onStop, onHeard }) {
    const tap = fresh() ? latest : null
    let phase = 'start'
    let number = 0
    let place = startedAt
    let arrivedAt = 0
    let navigates = tap?.mode === NAVIGATION
    let heard = !!tap
    let last = tap?.at || 0
    let bunchedAt = 0
    let longest = 0
    // From the way into the charging dock until the robot has stood up on its way out it may lie down. One that takes
    // the next point before it goes into the dock lies down after that.
    let dock = ''
    let lay = false
    let ready = tap?.motion === READY
    let cancelling = cancels()
    let stop = null
    let ended = false

    const own = {
      get stop() {
        return stop
      },
      get heard() {
        return heard
      },
      get longest() {
        return longest
      },
      hear,
      see,
      look,
      hold,
      navigationMode,
      walk,
      arrive,
      end,
    }

    function fail(why, more = {}) {
      if (stop || ended) return
      stop = { why, at: Date.now(), ...more }
      onStop(stop)
    }

    function hear(report) {
      if (ended) return
      const { at, motion, hes, mode, sleep } = report
      if (last) {
        longest = Math.max(longest, at - last)
        // Late reports arrive in a bunch, and the first of them only look new
        if (at - last > freshMs) bunchedAt = at
      }
      last = at
      if (!heard) {
        heard = true
        onHeard()
      }
      if (mode === NAVIGATION) navigates = true
      const stands = [STANDS_UP, READY].includes(motion)
      if (dock === 'out' && lay && stands && !sleep) dock = ''
      else if (dock) ready = false
      if (motion in DOWN || sleep) lay = true
      if (motion === READY && !dock) ready = true
      if (hes) fail('the emergency stop button on the robot was pressed in')
      else if (motion in STOPPED) fail(`the robot reported ${STOPPED[motion]}`)
      else if (motion in DOWN || sleep)
        dock || fail(`the robot reported ${motion in DOWN ? DOWN[motion] : 'that it sleeps'}`)
      else if (motion === STANDS_UP && ready) fail('the robot reported that it stood up again')
      else if (!stands && motion !== tap?.motion)
        fail(`the robot reported a state that Field does not know (${motion})`)
      if (navigates && mode !== NAVIGATION)
        fail(`the robot reported ${MODES[mode] || 'mode ' + mode}`, { manual: true })
    }

    const settling = () => performance.now() - arrivedAt < settleMs

    function readTask(task) {
      if (phase === 'start') {
        const moves = MOVING.includes(task.status) || task.status === PAUSED
        if (!moves) before ||= task
        const same = ['point', 'status', 'errorCode'].every((key) => task[key] === before?.[key])
        cancelling ||= cancels()
        if (same) return
        if (moves) fail(OTHER_POINT)
        else if (task.errorCode === CANCELLED && !cancelling) fail(STOPPED_BY[CANCELLED])
        return
      }
      const { status, errorCode } = task
      if (task.point !== number) fail(OTHER_POINT)
      else if (RESTING.includes(status) && [NO_ERROR, ARRIVED].includes(errorCode)) return
      else if (dock && [LEAVES_DOCK, ENTERS_DOCK].includes(status)) return
      else if (MOVING.includes(status) && settling()) return
      else if (underWay(task, number))
        fail('the robot had not finished its last point', { open: true })
      else fail(STOPPED_BY[errorCode] || `the robot reported “${task.errorName}”`)
    }

    // The place counts from the moment the robot has settled
    function see(pose) {
      if (ended || pose?.loc !== 0 || dock || (phase === 'point' && settling())) return
      if (!place) return void (phase === 'point' && (place = pose))
      const moved = Math.hypot(pose.x - place.x, pose.y - place.y)
      if (moved > MOVED_M) fail(`the robot was ${moved.toFixed(1)} m from where it stood`)
    }

    async function ask() {
      while (!ended) {
        const [at, now] = [phase, number]
        if (at !== 'walk') {
          const [task, pose] = await Promise.all([
            link.queryNavState(1500).catch(() => null),
            link.queryPose(1500).catch(() => null),
          ])
          // An answer from before the last command says nothing about the time after it
          if (!ended && phase === at && number === now) {
            if (task) readTask(task)
            see(pose)
          }
        }
        await delay(beatMs, null, { ref: false })
      }
    }

    const silent = () =>
      heard &&
      phase !== 'walk' &&
      performance.now() - last > silentMs &&
      !(phase === 'point' && settling())

    async function listen() {
      while (!ended) {
        await delay(100, null, { ref: false })
        if (!silent()) continue
        // Field itself may have been busy
        await catchUp()
        if (silent()) fail('the robot sent no reports', { silent: true })
      }
    }

    // Decides in one step whether a point may go out now: '' for yes, 'wait' until the reports are fresh again
    function look() {
      if (stop) return 'stop'
      if (!heard) return ''
      const now = performance.now()
      return now - last > freshMs || now - bunchedAt < freshMs ? 'wait' : ''
    }

    // Waits until `look` can decide. Returns true if that took time, because then other answers may be old too.
    async function hold(given) {
      await catchUp()
      if (look() !== 'wait') return false
      while (look() === 'wait' && !given()) await delay(50)
      return true
    }

    // False if the robot does not show navigation mode in time after Field has switched it
    async function navigationMode(ms, given) {
      for (const until = performance.now() + ms; heard && !navigates && !stop && !given();) {
        if (performance.now() > until) return false
        await delay(20)
      }
      // Without reports so far, Field's own switch has to do
      navigates = true
      return true
    }

    function walk(to, charges) {
      phase = 'walk'
      number = to
      place = null
      dock = charges ? 'in' : dock && 'out'
      if (charges) lay = false
    }

    function arrive() {
      phase = 'point'
      arrivedAt = performance.now()
      if (dock === 'out') dock = ''
    }

    function end() {
      ended = true
      if (guard === own) guard = null
    }

    guard = own
    open()
    void ask()
    void listen()
    return own
  }

  return { state, watchRoute, close }
}
