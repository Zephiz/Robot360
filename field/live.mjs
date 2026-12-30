// The live previews: what the LiDAR and the two cameras see now. Nothing here is saved, and nothing is sent to the
// robot. A source runs only while a screen asks for its pictures. A screen asks for one picture at a time, so a slow
// connection gets fewer of them and never a queue of old ones that would hold up Stop.
import { spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { FieldError, location } from './storage.mjs'

// A source ends this long after the last screen asked. On a slow connection a screen takes up to 12 s to get a picture
// and then waits 2 s, and its source must not end meanwhile.
const IDLE_MS = 15000
const CLOSED_MS = 2500 // the same after the last screen was closed
const WAIT_MS = 4000 // how long a screen waits for the next picture before it asks again
const RETRY_MS = 2000
const SILENT_MS = 10000 // a camera without a picture for this long is started again
const MOST_WAITING = 24
const MOST_OF_ONE = 4 // one device cannot take all the places
const FAILED_MS = 60000 // a saved map that could not be read is not tried again for this long
const LEFT_MS = 5000 // the same after everybody left while a map was being prepared
const HOLD_MS = 4000 // a recording gets this long to take a camera
const FRESH_MS = 3000 // the screen calls an older picture late
const AI_MS = 1000 // a screen hears this often from the AI, also when the camera gives nothing
const WANTED_MS = 5000 // a screen that is still open has asked within this time
const STARTS_MS = 3000 // the AI gets this long for its first picture, before the camera's own preview starts
const STEADY_MS = 2000 // after this long with pictures from the AI, the camera's own preview ends
const GAP_MS = 1000 // pictures that come further apart are not steady
const BROKE_MS = 60000 // and for this long after a source ended by itself, it takes five times as long
// Runs a program after everything else on the robot. Linux may share the processor between groups of programs first, and
// Field and what it starts are one group. So the program gets a group of its own, which also comes last. Linux takes one
// such change in a tenth of a second and refuses the others, so each program tries again.
const LAST = [
  '/bin/sh',
  '-c',
  'i=0; while [ $i -lt 20 ] && [ -e /proc/self/autogroup ] && ! echo 19 >/proc/self/autogroup; do i=$((i+1)); ' +
    'sleep 0.06; done; exec nice -n 19 "$0" "$@"',
]
const runLast = (command, args, stdio, options) =>
  run(LAST[0], [...LAST.slice(1), command, ...args], { stdio, detached: true, ...options })
// Throws at once when the computer cannot start a program
function run(...how) {
  const child = spawn(...how)
  child.on('error', () => {})
  if (!child.pid) throw new Error('not started')
  return child
}

// How long to wait from one picture to the next: five a second, and fewer while the robot's computer is busy
const load = { read: 0, ticks: [0, 0], gap: 190 }
function gap() {
  if (performance.now() - load.read > 1000) {
    const times = cpus().map((c) => c.times)
    const all = times.reduce((t, c) => t + c.user + c.nice + c.sys + c.idle + c.irq, 0)
    const idle = times.reduce((t, c) => t + c.idle, 0)
    const busy = 1 - (idle - load.ticks[1]) / Math.max(1, all - load.ticks[0])
    Object.assign(load, { read: performance.now(), ticks: [all, idle] })
    load.gap = busy < 0.6 ? 190 : busy < 0.8 ? 490 : 990
  }
  return load.gap
}

// One source and its newest picture. `open(put, ended)` starts it and returns the function that ends it. `blocked()`
// says why it must not run now, if it must not. The pictures count up from `first`.
export function source(
  open,
  {
    idleMs = IDLE_MS,
    waitMs = WAIT_MS,
    retryMs = RETRY_MS,
    startsMs = STARTS_MS,
    blocked = () => '',
    first = 0,
  } = {},
) {
  let n = first
  let latest = null
  let problem = ''
  let end = null
  let ending = null
  let asked = -Infinity // nobody yet
  let bye = false // a screen has left, and no other one has asked since
  let retry = 0
  let began = 0 // when it was started
  let since = 0 // since when its pictures come without a gap
  let came = 0
  let broke = -Infinity // when it last ended by itself
  const waiting = new Map() // what wakes each screen, and its device
  const wake = () => {
    for (const go of [...waiting.keys()]) go()
  }
  const put = (picture) => {
    const now = performance.now()
    if (!latest || now - came > GAP_MS) since = now
    came = now
    latest = { at: now, ...picture, n: ++n }
    problem = ''
    wake()
  }
  function start() {
    if (end || ending || performance.now() < retry) return
    let over
    let on = true
    ending = null
    began = performance.now()
    const gone = new Promise((done) => (over = done))
    // A picture that arrives after the end would look like a new one to the next screen
    const take = (picture) => on && put(picture)
    // `waitMs` is the time until the next try
    const ended = (why = '', waitMs = retryMs) => {
      on = false
      if (end !== stop) return over()
      broke = performance.now()
      end = null
      latest = null
      problem = why || 'No picture. Trying again.'
      retry = performance.now() + waitMs
      over()
      wake()
    }
    let close = () => {}
    const stop = () => {
      on = false
      end = null
      latest = null
      ending = gone.finally(() => (ending = null))
      close()
      // They ask again, and may get their picture from elsewhere
      wake()
      return gone
    }
    end = stop
    try {
      close = open(take, ended)
    } catch {
      ended('The program for this preview could not start. Trying again.')
    }
  }
  let paused = ''
  function stopped() {
    const why = blocked()
    // The reason of a pause ends with it
    if (problem === paused) problem = why
    paused = why
    if (!why) return false
    end?.()
    problem = why
    wake()
    return true
  }
  // Ends the source when nobody looks any more, and starts it again when it ended by itself
  const timer = setInterval(() => {
    const kept = [...waiting.values()].some((w) => !w.looks)
    if (!kept && performance.now() - asked > idleMs) end?.()
    else if (!stopped() && (kept || !bye)) start()
  }, 250)
  timer.unref()
  const keep = () => {
    bye = false
    asked = performance.now()
    if (!stopped()) start()
  }
  // A screen says so when it goes. One that goes away while it waits was closed, or leaves the line to Stop for two
  // seconds. Another screen that goes on asks again in time.
  const left = () => {
    bye = true
    if (![...waiting.values()].some((w) => !w.looks))
      asked = Math.min(asked, performance.now() - idleMs + CLOSED_MS)
  }
  return {
    // Runs on for a while, as if a screen had asked
    keep,
    left,
    // `device` is who asks. `guest` is one that came in with the watch code. Guests share the places, and never take one
    // from the operator. One that only `looks` takes what there is and does not keep the source running. `within` is the
    // longest wait of a screen that wants to hear something also without a new picture.
    async next(after, { gone, device, guest = true, looks = false, within = waitMs } = {}) {
      const own = [...waiting.values()].filter((w) => device && w.device === device).length
      if (own >= MOST_OF_ONE || (guest && waiting.size >= MOST_WAITING))
        throw new FieldError('Too many screens are open.')
      if (!looks) keep()
      // Between two tries there is nothing to wait for, so the screen hears the reason at once
      if (!latest && problem && !end) return { waiting: problem }
      if (!latest || latest.n === after) {
        await new Promise((done) => {
          const go = () => {
            clearTimeout(timeout)
            waiting.delete(go)
            gone?.removeEventListener('abort', go)
            done()
          }
          const timeout = setTimeout(go, Math.min(within, waitMs))
          waiting.set(go, { device, looks })
          gone?.addEventListener('abort', go)
        })
      }
      if (gone?.aborted) {
        if (!looks) left()
        return null
      }
      if (end && !looks) asked = performance.now() - (bye ? Math.max(0, idleMs - CLOSED_MS) : 0)
      return latest && latest.n !== after
        ? { ...latest, age: performance.now() - latest.at }
        : { waiting: problem || (latest ? 'No new picture.' : 'Waiting for the first picture.') }
    },
    // Ends the source until a screen asks again. Resolves when it has ended.
    stop() {
      asked = -Infinity
      return (end ? end() : ending) || Promise.resolve()
    },
    // The same for a recording that wants the camera. It stays free for a moment.
    release() {
      retry = performance.now() + HOLD_MS
      return this.stop()
    },
    running: () => !!end,
    // Whether somebody still wants it, and not only looks
    wanted: () => performance.now() - asked < WANTED_MS,
    // It has a picture that still passes for a live one
    fresh: () => !!latest && performance.now() - latest.at < FRESH_MS,
    // Its pictures have come without a gap for `ms`
    steady: (ms) => came - since >= (performance.now() - broke < BROKE_MS ? 5 * ms : ms),
    // Its first picture can come any moment. After a try that failed nobody waits for it.
    starting: () => !!end && !latest && !problem && performance.now() - began < startsMs,
    problem: () => problem,
    close() {
      clearInterval(timer)
      return this.release()
    },
  }
}

// Two lengths, a line of JSON about the picture, and the picture. The LiDAR helper and the detection program send this.
export function readFrames(onFrame, most = 1 << 24) {
  const lengths = Buffer.alloc(8)
  let head = 0
  // Made once in the right size. Kept as they come, very small pieces would take many times the memory.
  let frame = null
  let filled = 0
  return (chunk) => {
    while (chunk.length) {
      const into = frame || lengths
      const taken = chunk.copy(into, filled)
      filled += taken
      chunk = chunk.subarray(taken)
      if (filled < into.length) return
      filled = 0
      if (!frame) {
        head = lengths.readUInt32LE(0)
        const data = lengths.readUInt32LE(4)
        if (!head || head > 65536 || data > most)
          throw new Error('Unexpected data for a live picture.')
        frame = Buffer.allocUnsafe(head + data)
        continue
      }
      const whole = frame
      frame = null
      onFrame(JSON.parse(whole.toString('utf8', 0, head)), whole.subarray(head))
    }
  }
}

export function lidarSource(command, options) {
  return source((put, ended) => {
    const child = run(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] })
    let said = ''
    child.stdin.on('error', () => {})
    child.stderr.on('data', (d) => (said = (said + d).slice(-2000)))
    const read = readFrames((about, data) => put({ about, data, type: 'points' }))
    child.stdout.on('data', (d) => {
      try {
        read(d)
      } catch {
        child.stdin.end()
      }
    })
    child.once('close', () => {
      const why = [...said.matchAll(/^LIVE: (.+)$/gm)].at(-1)?.[1]
      ended(why || 'The LiDAR gave no picture. Trying again.')
    })
    // The helper runs as root, so Field cannot stop it with a signal. It ends when its input closes.
    return () => child.stdin.end()
  }, options)
}

// Finds the pictures in FFmpeg's "mpjpeg" output, which gives the length of each one
export function readJpegs(onPicture) {
  let rest = Buffer.alloc(0)
  let need = 0
  return (chunk) => {
    rest = Buffer.concat([rest, chunk])
    for (;;) {
      if (!need) {
        const end = rest.indexOf('\r\n\r\n')
        if (end < 0) {
          if (rest.length > 4096) throw new Error('Unexpected data from the camera.')
          return
        }
        need = Number(/content-length: *(\d+)/i.exec(rest.toString('latin1', 0, end))?.[1])
        if (!(need > 0 && need < 1 << 23)) throw new Error('Unexpected data from the camera.')
        rest = rest.subarray(end + 4)
      }
      if (rest.length < need) return
      onPicture(Buffer.from(rest.subarray(0, need)))
      rest = rest.subarray(need)
      need = 0
    }
  }
}

// Tells the converter that a picture is complete, so that it does not wait for the next one
const NEXT = Buffer.from('00000001460150', 'hex')
// Finds the pictures in H.265 that are complete by themselves
export function wholePictures(onPicture) {
  let rest = Buffer.alloc(0)
  let at = 0 // looked through up to here
  let from = -1 // where the next picture starts, with what belongs to it
  let whole = false // it is there and complete by itself
  return (chunk) => {
    rest = Buffer.concat([rest, chunk])
    for (;;) {
      const i = rest.indexOf('000001', at, 'hex')
      if (i < 0 || i + 6 > rest.length) break
      const begin = i && !rest[i - 1] ? i - 1 : i
      const kind = (rest[i + 3] >> 1) & 63
      const isPicture = kind < 32
      const another = !isPicture || rest[i + 5] & 0x80 // not one more part of the same picture
      if (whole && another) {
        onPicture(rest.subarray(from, begin))
        whole = false
        from = -1
      }
      if (from < 0) from = begin
      if (isPicture && another) {
        whole = kind >= 16 && kind <= 23
        if (!whole) from = -1
      }
      at = i + 3
    }
    const keep = from < 0 ? Math.max(at, rest.length - 6) : from
    if (rest.length - keep > 1 << 22) throw new Error('Unexpected data from the camera.')
    rest = Buffer.from(rest.subarray(keep))
    at = Math.max(0, at - keep)
    from = from < 0 ? -1 : 0
  }
}

// `walks()` says so while the robot walks as far as Field knows. Then nothing is converted, because nobody has measured
// yet what that does to a robot that walks.
export function cameraSource(
  name,
  url,
  { recording, walks = () => '', ffmpeg = '/usr/bin/ffmpeg', silentMs = SILENT_MS, ...options },
) {
  const recorded = () => !!recording?.feeds().some((f) => f.name === name)
  // While Field records this camera, its own small picture is shown. The recording stays the camera's only reader.
  function follow(put, ended) {
    let seen = 0
    let over = false
    const timer = setInterval(async () => {
      try {
        const file = recording.live(name)
        const { mtimeMs } = await stat(file)
        if (over || mtimeMs === seen || Date.now() - mtimeMs > 6000) return
        const data = await readFile(file)
        seen = mtimeMs
        const at = performance.now() - Math.max(0, Date.now() - mtimeMs)
        if (!over) put({ about: { recording: true }, data, type: 'image/jpeg', at })
      } catch {
        if (!recorded()) finish()
      }
    }, 200)
    const finish = () => {
      if (over) return
      over = true
      clearInterval(timer)
      ended()
    }
    return finish
  }
  // The camera takes turns: a picture that is complete by itself, then one that only holds what changed. One program
  // hands the video on as it is. Of the complete pictures, Field gives a few each second to a second program, which
  // turns them into JPEG. Converting everything kept a whole core of the robot's computer busy.
  function read(put, ended) {
    const quiet = ['-nostdin', '-hide_banner', '-nostats', '-loglevel', 'error']
    const programs = []
    let force
    // The converter does not hear the signal while it waits for a picture, but it notices the end of its input
    const end = () => {
      programs[1]?.stdin.end()
      for (const p of programs) p.kill('SIGTERM')
      force ??= setTimeout(() => programs.forEach((p) => p.kill('SIGKILL')), 1500)
    }
    const begin = (stdio, ...args) => {
      const program = runLast(ffmpeg, [...quiet, ...args.flat()], stdio)
      programs.push(program)
      return program
    }
    const camera = begin(
      ['ignore', 'pipe', 'ignore'],
      ['-stimeout', '5000000', '-rtsp_transport', 'tcp', '-fflags', 'nobuffer', '-i', url],
      ['-map', '0:v:0', '-c', 'copy', '-flush_packets', '1', '-f', 'hevc', 'pipe:1'],
    )
    let converter
    // Not with `nobuffer`, as above: it would lose the first picture
    try {
      converter = begin(
        ['pipe', 'pipe', 'ignore'],
        ['-threads', '1', '-flags', 'low_delay'],
        ['-probesize', '32', '-analyzeduration', '0', '-f', 'hevc', '-i', 'pipe:0'],
        ['-vsync', 'passthrough', '-c:v', 'mjpeg', '-q:v', '6', '-threads', '1'],
        ['-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'],
      )
    } catch (e) {
      end()
      throw e
    }
    const guard = (work) => (data) => {
      try {
        work(data)
      } catch {
        end()
      }
    }
    let last = -Infinity
    const inside = [] // when the pictures came that the converter still has
    const pick = wholePictures((picture) => {
      const now = performance.now()
      // The converter is behind, so this one is left out. Waiting pictures would only get old.
      if (now - last < gap() || inside.length > 1) return
      last = now
      inside.push(now)
      converter.stdin.write(Buffer.concat([picture, NEXT]))
    })
    camera.stdout.on('data', guard(pick))
    converter.stdin.on('error', () => {})
    const silent = setTimeout(end, silentMs)
    const show = readJpegs((data) => {
      silent.refresh()
      put({ about: {}, data, type: 'image/jpeg', at: inside.shift() ?? performance.now() })
    })
    converter.stdout.on('data', guard(show))
    // One doesn't go on without the other, and both have to be gone before a recording takes the camera
    let left = programs.length
    for (const program of programs)
      program.once('close', () => {
        end()
        if (--left) return
        clearTimeout(force)
        clearTimeout(silent)
        ended('The camera gives no picture. Trying again.')
      })
    return end
  }
  const blocked = () => (recorded() ? '' : walks())
  const camera = source((put, ended) => (recorded() ? follow : read)(put, ended), {
    ...options,
    blocked,
  })
  return { ...camera, recorded, walks }
}

// The points of a saved map, thinned to what a phone can turn. The last map stays in memory, not on the disk. One map is
// thinned at a time, and only for as long as somebody waits for it.
const THIN = fileURLToPath(new URL('host/map-points.py', import.meta.url))
export function savedMap({
  dirs,
  python = '/usr/bin/python3',
  failedMs = FAILED_MS,
  leftMs = LEFT_MS,
}) {
  let job = null
  let rest = 0
  function thin(key, path) {
    const now = { key, screens: 0, state: 'works', until: Infinity }
    now.points = new Promise((done, failed) => {
      const over = () => {
        if (now.state === 'left') job = null
        if (now.state === 'works')
          Object.assign(now, { state: 'failed', until: performance.now() + failedMs })
        failed(new FieldError('The points of this map could not be read.'))
      }
      let child
      try {
        child = runLast(python, ['-I', THIN, path], ['ignore', 'pipe', 'ignore'], {
          timeout: 120000,
          killSignal: 'SIGKILL',
        })
      } catch {
        return over()
      }
      now.end = () => child.kill('SIGKILL')
      const read = readFrames((about, data) => {
        now.state = 'ready'
        done({ about, data })
      })
      child.stdout.on('data', (d) => {
        try {
          read(d)
        } catch {
          now.end()
        }
      })
      child.once('error', over)
      child.once('close', over)
    })
    now.points.catch(() => {})
    return now
  }
  // `gone` ends the wait of a screen that went away
  return async (name, gone) => {
    const { path, s } = await location(`maps/${name}/full_cloud.pcd`, dirs)
    const key = [path, s.size, s.mtimeMs].join()
    if (gone?.aborted) return null
    const kept = job?.key === key
    if (job?.state === 'left' || (!kept && (job?.state === 'works' || performance.now() < rest)))
      return {
        waiting: `The robot is still preparing ${job?.state === 'works' ? 'another' : 'the'} map. Trying again.`,
      }
    if (!kept || performance.now() > job.until) job = thin(key, path)
    const mine = job
    mine.screens++
    let leave
    const left = new Promise((done) => gone?.addEventListener('abort', (leave = () => done(null))))
    try {
      return await Promise.race([mine.points, left])
    } finally {
      gone?.removeEventListener('abort', leave)
      if (!--mine.screens && mine.state === 'works') {
        mine.state = 'left'
        rest = performance.now() + leftMs
        mine.end()
      }
    }
  }
}

const NAMES = { lidar: 'LiDAR', front: 'Front camera', rear: 'Rear camera' }
// Set while the Wizard records this camera, and different for every recording
function wizardRecords(name) {
  try {
    return statSync(`/home/user/robot360_cams/${name}.run`).mtimeMs
  } catch {
    return 0
  }
}

// `sources` holds what this robot has: lidar, front, rear. `map(name)` gives the thinned points of a saved map.
// `ai(name, options)` is what the detection program sees in a camera, on a robot that has one.
export function liveViews({ sources, map, ai, wizard = wizardRecords, steadyMs = STEADY_MS }) {
  const allowed = {} // the recording of the Wizard that somebody said yes to, for each camera
  const taken = {} // until when a recording that starts has each camera for itself
  const eyes = {}
  const near = { at: -Infinity } // what one camera of the AI sees counts for the decision in both
  const screens = {} // how many open requests want the AI to watch each camera
  for (const name of ai ? ['front', 'rear'].filter((n) => sources[n]) : []) {
    // Nobody has measured yet what a second reader of the camera does to a recording or to a robot that walks
    const { recorded, walks } = sources[name]
    const blocked = () => {
      // First, because a walk switches the AI off on every screen
      if (walks?.()) return 'Robot may be walking.'
      const taking = recorded?.() || wizard(name) || performance.now() < taken[name]
      return taking ? 'Camera is recorded.' : ''
    }
    eyes[name] = ai(name, { blocked, near })
    screens[name] = 0
  }
  // The next picture of a camera. While the AI watches it, its picture is the one that everybody gets, because its boxes
  // fit no other one and the camera then has one reader only. `mine` says whether this screen wants the AI.
  async function look(name, after, mine, who) {
    const own = sources[name]
    const seen = eyes[name]
    const how = { ...who, looks: !mine }
    const wanted = mine || seen?.wanted()
    if (wanted && seen.starting() && !own.running()) {
      const first = await seen.next(after, how)
      if (!first || first.data || seen.starting()) return first
    }
    if (!seen?.fresh() || (!wanted && own.fresh())) return own.next(after, who)
    // The camera's own preview takes over when nobody wants the AI any more
    if (!wanted) own.keep()
    else if (seen.steady(steadyMs) && own.running()) void own.stop()
    return seen.next(after, how)
  }
  return {
    list: () => Object.keys(NAMES).filter((name) => sources[name]),
    hasMap: !!map,
    watched: Object.keys(eyes), // the cameras that the AI can watch
    map,
    // `who` is the device that asks. Only the one in control may answer the question about the Wizard.
    // `watch` names the cameras that this screen wants the AI to watch. What it says about them comes with every answer.
    async next(name, after, { anyway, controls, watch = [], ...who } = {}) {
      const from = Object.hasOwn(sources, name) && sources[name]
      if (!from) throw new FieldError(`${NAMES[name] || 'This view'} is not set up on this robot.`)
      const watched = Object.keys(eyes).filter((n) => watch.includes(n))
      for (const n of watched) eyes[n].keep()
      const says = (answer) =>
        answer && watched.length
          ? { ...answer, ai: Object.fromEntries(watched.map((n) => [n, eyes[n].now()])) }
          : answer
      // The operator decides, because nobody knows whether the camera serves two readers without a fault
      const recording = name !== 'lidar' && !from.recorded?.() && wizard(name)
      // Its yes opens the camera. Others may look on, but not open it again after that device has closed it.
      const allowedNow = allowed[name] === recording && (controls || from.running())
      if (recording && !allowedNow) {
        if (!anyway || !controls) {
          void from.stop()
          return says({
            waiting:
              `The Wizard is recording the ${NAMES[name].toLowerCase()}. A live picture could disturb that.` +
              (controls ? '' : ' Only the device in control can show it anyway.'),
            ask: !!controls,
          })
        }
        allowed[name] = recording
      }
      const quick = watched.length ? { within: AI_MS } : {}
      for (const n of watched) screens[n]++
      try {
        return says(await look(name, after, watched.includes(name), { ...who, ...quick }))
      } finally {
        // The AI lets go of a camera soon after the last screen was closed, whatever that screen showed
        for (const n of watched) if (!--screens[n] && who.gone?.aborted) eyes[n].left()
      }
    },
    // A screen has closed these previews, or switched the AI off for these cameras
    leave(names, watched) {
      for (const n of Object.keys(sources)) if (names.includes(n)) sources[n].left()
      for (const n of Object.keys(eyes)) if (watched.includes(n)) eyes[n].left()
    },
    // A recording goes first. It waits for the camera for a moment only.
    async release(names) {
      for (const n of names) taken[n] = performance.now() + HOLD_MS
      const all = Promise.all(names.flatMap((n) => [sources[n]?.release(), eyes[n]?.release()]))
      await Promise.race([all, new Promise((done) => setTimeout(done, 2000))])
    },
    close: () =>
      Promise.all([sources, eyes].flatMap((s) => Object.values(s)).map((s) => s.close())),
  }
}
