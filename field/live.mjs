// The live previews: what the LiDAR and the two cameras see now. Nothing here is saved, and nothing is sent to the
// robot. A source runs only while a screen asks for its pictures. A screen asks for one picture at a time, so a slow
// connection gets fewer of them and never a queue of old ones that would hold up Stop.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { FieldError, location } from './storage.mjs'

const IDLE_MS = 5000 // a source ends this long after the last screen asked
const WAIT_MS = 4000 // how long a screen waits for the next picture before it asks again
const RETRY_MS = 2000
const MOST_WAITING = 24
const NICE = ['/usr/bin/nice', '-n', '19']

// One source and its newest picture. `open(put, ended)` starts it and returns the function that ends it.
export function source(open, { idleMs = IDLE_MS, waitMs = WAIT_MS, retryMs = RETRY_MS } = {}) {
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
    ending = null
    const gone = new Promise((done) => (over = done))
    const close = open(put, (why = '') => {
      if (end !== stop) return over()
      end = null
      latest = null
      problem = why || 'No picture. Trying again.'
      retry = performance.now() + retryMs
      over()
      wake()
    })
    const stop = () => {
      end = null
      latest = null
      ending = gone.finally(() => (ending = null))
      close()
      return gone
    }
    end = stop
  }
  // Ends the source when nobody looks any more, and starts it again when it ended by itself
  const timer = setInterval(() => {
    if (performance.now() - asked > idleMs) end?.()
    else start()
  }, 250)
  timer.unref()
  return {
    async next(after, gone) {
      if (waiting.size >= MOST_WAITING) throw new FieldError('Too many screens are open.')
      asked = performance.now()
      start()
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
    // Resolves when the source has ended, so that a recording finds the camera free
    release: () => (end ? end() : ending) || Promise.resolve(),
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

const CAMERA_FPS = 10
export function cameraSource(name, url, { recording, ffmpeg = '/usr/bin/ffmpeg', ...options }) {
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
  function read(put, ended) {
    const args = [
      ...['-nostdin', '-hide_banner', '-nostats', '-loglevel', 'error'],
      ...['-stimeout', '5000000', '-rtsp_transport', 'tcp'],
      ...['-fflags', 'nobuffer', '-flags', 'low_delay', '-i', url],
      ...['-map', '0:v:0', '-an', '-vf', `fps=${CAMERA_FPS}`, '-c:v', 'mjpeg', '-q:v', '6'],
      ...['-threads', '1', '-flush_packets', '1', '-f', 'mpjpeg', 'pipe:1'],
    ]
    const child = spawn(NICE[0], [...NICE.slice(1), ffmpeg, ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const pictures = readJpegs((data) => put({ about: {}, data, type: 'image/jpeg' }))
    child.stdout.on('data', (d) => {
      try {
        pictures(d)
      } catch {
        child.kill('SIGTERM')
      }
    })
    child.once('error', () => ended('The camera program could not start.'))
    child.once('close', () => ended('The camera gives no picture. Trying again.'))
    return () => {
      child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), 1500)
      child.once('close', () => clearTimeout(force))
    }
  }
  return source((put, ended) => (recorded() ? follow : read)(put, ended), options)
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
        const child = spawn(NICE[0], [...NICE.slice(1), python, '-I', THIN, path], {
          stdio: ['ignore', 'pipe', 'ignore'],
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
