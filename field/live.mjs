// The live previews: what the LiDAR and the two cameras see now. Nothing here is saved, and nothing is sent to the
// robot. A source runs only while a screen asks for its pictures. A screen asks for one picture at a time, so a slow
// connection gets fewer of them and never a queue of old ones that would hold up Stop.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { cpus } from 'node:os'
import { fileURLToPath } from 'node:url'
import { FieldError, location } from './storage.mjs'

const IDLE_MS = 5000 // a source ends this long after the last screen asked
const WAIT_MS = 4000 // how long a screen waits for the next picture before it asks again
const RETRY_MS = 2000
const SILENT_MS = 10000 // a camera without a picture for this long is started again
const MOST_WAITING = 24
const HOLD_MS = 4000 // a recording gets this long to take a camera
// Runs a program after everything else on the robot. Linux may share the processor between groups of programs first, and
// Field and what it starts are one group. So the program gets a group of its own, which also comes last. Linux takes one
// such change in a tenth of a second and refuses the others, so each program tries again.
const LAST = [
  '/bin/sh',
  '-c',
  'for i in 1 2 3 4 5 6 7 8 9 10; do echo 19 >/proc/self/autogroup && break; sleep 0.1; done; exec nice -n 19 "$0" "$@"',
]
const runLast = (command, args, stdio, options) =>
  spawn(LAST[0], [...LAST.slice(1), command, ...args], { stdio, detached: true, ...options })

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
// says why it must not run now, if it must not.
export function source(
  open,
  { idleMs = IDLE_MS, waitMs = WAIT_MS, retryMs = RETRY_MS, blocked = () => '' } = {},
) {
  let n = 0
  let latest = null
  let problem = ''
  let end = null
  let ending = null
  let asked = -Infinity // nobody yet
  let retry = 0
  const waiting = new Set()
  const wake = () => {
    for (const go of [...waiting]) go()
  }
  const put = (picture) => {
    latest = { ...picture, n: ++n, at: performance.now() }
    problem = ''
    wake()
  }
  function start() {
    if (end || ending || performance.now() < retry) return
    let over
    let on = true
    ending = null
    const gone = new Promise((done) => (over = done))
    // A picture that arrives after the end would look like a new one to the next screen
    const take = (picture) => on && put(picture)
    const close = open(take, (why = '') => {
      on = false
      if (end !== stop) return over()
      end = null
      latest = null
      problem = why || 'No picture. Trying again.'
      retry = performance.now() + retryMs
      over()
      wake()
    })
    const stop = () => {
      on = false
      end = null
      latest = null
      ending = gone.finally(() => (ending = null))
      close()
      return gone
    }
    end = stop
  }
  function stopped() {
    const why = blocked()
    if (!why) return false
    end?.()
    problem = why
    wake()
    return true
  }
  // Ends the source when nobody looks any more, and starts it again when it ended by itself
  const timer = setInterval(() => {
    if (performance.now() - asked > idleMs) end?.()
    else if (!stopped()) start()
  }, 250)
  timer.unref()
  return {
    async next(after, gone) {
      if (waiting.size >= MOST_WAITING) throw new FieldError('Too many screens are open.')
      asked = performance.now()
      if (!stopped()) start()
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
          const timeout = setTimeout(go, waitMs)
          waiting.add(go)
          gone?.addEventListener('abort', go)
        })
      }
      if (gone?.aborted) return null
      asked = performance.now()
      return latest && latest.n !== after
        ? { ...latest, age: performance.now() - latest.at }
        : { waiting: problem || 'Waiting for the first picture.' }
    },
    // Resolves when the source has ended, so that a recording finds the camera free. It stays free for a moment.
    release() {
      retry = performance.now() + HOLD_MS
      return (end ? end() : ending) || Promise.resolve()
    },
    running: () => !!end,
    close() {
      clearInterval(timer)
      return this.release()
    },
  }
}

// The LiDAR helper writes two lengths, a line of JSON about the picture and the packed points
export function readFrames(onFrame) {
  let chunks = []
  let size = 0
  return (chunk) => {
    chunks.push(chunk)
    size += chunk.length
    for (;;) {
      if (size < 8) return
      if (chunks[0].length < 8) chunks = [Buffer.concat(chunks)]
      const head = chunks[0].readUInt32LE(0)
      const data = chunks[0].readUInt32LE(4)
      if (head > 65536 || data > 1 << 24) throw new Error('Unexpected data from the LiDAR helper.')
      const all = 8 + head + data
      if (size < all) return
      const whole = chunks.length > 1 ? Buffer.concat(chunks) : chunks[0]
      onFrame(JSON.parse(whole.toString('utf8', 8, 8 + head)), whole.subarray(8 + head, all))
      size -= all
      chunks = size ? [whole.subarray(all)] : []
    }
  }
}

export function lidarSource(command, options) {
  return source((put, ended) => {
    const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] })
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
    child.once('error', () => ended('The LiDAR helper could not start.'))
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

// `walks()` is true while Field knows that the robot walks. Then nothing is converted, because nobody has measured yet
// what that does to a robot that walks.
const WALKS = 'Paused while the robot walks. The picture comes back when it stands still.'
export function cameraSource(
  name,
  url,
  { recording, walks = () => false, ffmpeg = '/usr/bin/ffmpeg', silentMs = SILENT_MS, ...options },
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
        if (!over) put({ about: { recording: true }, data, type: 'image/jpeg' })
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
    const camera = runLast(
      ffmpeg,
      [
        ...[...quiet, '-stimeout', '5000000', '-rtsp_transport', 'tcp', '-fflags', 'nobuffer'],
        ...[
          '-i',
          url,
          '-map',
          '0:v:0',
          '-c',
          'copy',
          '-flush_packets',
          '1',
          '-f',
          'hevc',
          'pipe:1',
        ],
      ],
      ['ignore', 'pipe', 'ignore'],
    )
    const converter = runLast(
      ffmpeg,
      [
        ...[...quiet, '-threads', '1', '-flags', 'low_delay', '-fflags', 'nobuffer'],
        ...['-probesize', '32', '-analyzeduration', '0', '-f', 'hevc', '-i', 'pipe:0'],
        ...['-vsync', 'passthrough', '-c:v', 'mjpeg', '-q:v', '6', '-threads', '1'],
        ...['-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'],
      ],
      ['pipe', 'pipe', 'ignore'],
    )
    const programs = [camera, converter]
    let force
    // The converter does not hear the signal while it waits for a picture, but it notices the end of its input
    const end = () => {
      converter.stdin.end()
      for (const p of programs) p.kill('SIGTERM')
      force ??= setTimeout(() => programs.forEach((p) => p.kill('SIGKILL')), 1500)
    }
    const guard = (work) => (data) => {
      try {
        work(data)
      } catch {
        end()
      }
    }
    let last = -Infinity
    const pick = wholePictures((picture) => {
      // The converter is behind, so this one is left out
      if (performance.now() - last < gap() || converter.stdin.writableLength) return
      last = performance.now()
      converter.stdin.write(Buffer.concat([picture, NEXT]))
    })
    camera.stdout.on('data', guard(pick))
    converter.stdin.on('error', () => {})
    const silent = setTimeout(end, silentMs)
    const show = readJpegs((data) => {
      silent.refresh()
      put({ about: {}, data, type: 'image/jpeg' })
    })
    converter.stdout.on('data', guard(show))
    // One doesn't go on without the other, and both have to be gone before a recording takes the camera
    let left = programs.length
    let why = 'The camera gives no picture. Trying again.'
    for (const program of programs) {
      let over = false
      const gone = () => {
        if (over) return
        over = true
        end()
        if (--left) return
        clearTimeout(force)
        clearTimeout(silent)
        ended(why)
      }
      program.once('error', () => {
        why = 'The camera program could not start.'
        gone()
      })
      program.once('close', gone)
    }
    return end
  }
  const blocked = () => (walks() && !recorded() ? WALKS : '')
  return source((put, ended) => (recorded() ? follow : read)(put, ended), { ...options, blocked })
}

// The points of a saved map, thinned to what a phone can turn. The last map stays in memory, not on the disk.
const THIN = fileURLToPath(new URL('host/map-points.py', import.meta.url))
export function savedMap({ dirs, python = '/usr/bin/python3' }) {
  let kept = null
  return async (name) => {
    const { path, s } = await location(`maps/${name}/full_cloud.pcd`, dirs)
    const key = [path, s.size, s.mtimeMs].join()
    if (kept?.key !== key) {
      const work = new Promise((done, failed) => {
        const child = runLast(python, ['-I', THIN, path], ['ignore', 'pipe', 'ignore'], {
          timeout: 120000,
        })
        const read = readFrames((about, data) => done({ about, data }))
        child.stdout.on('data', (d) => {
          try {
            read(d)
          } catch {
            child.kill()
          }
        })
        child.once('error', failed)
        child.once('close', () => failed(new Error('no points')))
      })
      kept = { key, work }
    }
    try {
      return await kept.work
    } catch {
      if (kept?.key === key) kept = null
      throw new FieldError('The points of this map could not be read.')
    }
  }
}

const NAMES = { lidar: 'LiDAR', front: 'Front camera', rear: 'Rear camera' }
const wizardFile = (name) => `/home/user/robot360_cams/${name}.run`

// `sources` holds what this robot has: lidar, front, rear. `map(name)` gives the thinned points of a saved map.
export function liveViews({ sources, map, wizard = (name) => existsSync(wizardFile(name)) }) {
  return {
    list: () => Object.keys(NAMES).filter((name) => sources[name]),
    hasMap: !!map,
    map,
    async next(name, after, { anyway, gone } = {}) {
      const from = Object.hasOwn(sources, name) && sources[name]
      if (!from) throw new FieldError(`${NAMES[name] || 'This view'} is not set up on this robot.`)
      // The operator decides, because nobody knows whether the camera serves two readers without a fault
      if (!anyway && name !== 'lidar' && !from.running() && wizard(name))
        return {
          waiting:
            'The Wizard is recording this camera. A live picture at the same time could disturb the recording.',
          ask: true,
        }
      return from.next(after, gone)
    },
    // A recording goes first. It waits for the camera for a moment only.
    async release(names) {
      const all = Promise.all(names.map((name) => sources[name]?.release()))
      await Promise.race([all, new Promise((done) => setTimeout(done, 2000))])
    },
    close: () => Promise.all(Object.values(sources).map((s) => s.close())),
  }
}
