import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, readFileSync } from 'node:fs'
import { statfs, stat, rename, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { roots, FieldError } from './storage.mjs'

const exec = promisify(execFile)
const tool = '/usr/local/sbin/robot360-field-tools'
export async function hostAction(...args) {
  try {
    const { stdout } = await exec('/usr/bin/sudo', ['-n', '--', tool, ...args], {
      timeout: 150000,
      maxBuffer: 4096,
    })
    return stdout.trim()
  } catch (e) {
    throw new FieldError(
      e.stdout?.trim() || 'The robot could not confirm this action. Check its status.',
    )
  }
}

// The M20's regular, unprivileged su checks the same Linux account used by
// the Wizard. No interactive shell, password argument, stored copy or root login.
export function robotLogin(password) {
  if (
    typeof password !== 'string' ||
    !password ||
    password.length > 256 ||
    /[\0\r\n]/.test(password) ||
    process.getuid?.() === 0
  )
    return false
  return new Promise((resolve) => {
    const p = spawn('/usr/bin/su', ['--shell', '/bin/true', 'user'], {
      env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
      stdio: ['pipe', 'ignore', 'pipe'],
      timeout: 5500,
    })
    let prompted = false
    p.on('error', () => resolve(false))
    p.stdin.on('error', () => {})
    p.stderr.on('data', (data) => {
      if (!prompted && String(data).includes('Password:')) {
        prompted = true
        p.stdin.end(password + '\n')
      }
    })
    p.on('close', (code) => resolve(prompted && code === 0))
  })
}

// FFmpeg names the robot clock time of the first frame once, when it opens the stream.
export function firstFrame(log) {
  const seconds = Number(/\bstart: (\d{10}\.\d+)/.exec(log)?.[1])
  return seconds ? Math.round(seconds * 1000) : 0
}

async function property(unit, key) {
  const { stdout } = await exec('/usr/bin/systemctl', ['show', unit, '-p', key, '--value'], {
    timeout: 4000,
  })
  return stdout.trim()
}

// `before` frees the cameras for a recording. It must not hold the recording up.
export function recorder(config, { before } = {}) {
  const path = join(config, 'camera.json')
  const urls = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {}
  const feeds = new Map()
  let last = ''
  const live = (name) => join(config, name + '.jpg')
  const configured = ['front', 'rear'].filter(
    (n) => typeof urls[n] === 'string' && urls[n].startsWith('rtsp://'),
  )
  async function status() {
    const state = await property('robot360-path.service', 'ActiveState')
    const row = await readFile('/run/robot360-path.json', 'utf8')
      .then(JSON.parse)
      .catch(() => null)
    let bytes = 0
    if (row && /^route-[0-9]{8}-[0-9]{6}$/.test(row.folder)) {
      bytes = await stat(join(roots.tracks, row.folder, row.folder + '_0.db3'))
        .then((s) => s.size)
        .catch(() => 0)
    }
    const cameras = []
    for (const [name, r] of feeds) {
      const age = await stat(live(name))
        .then((s) => Date.now() - s.mtimeMs)
        .catch(() => Infinity)
      cameras.push({ name, receiving: age < 6000 && r.receiving })
    }
    return {
      state,
      tracking: state !== 'inactive' && state !== 'failed',
      folder: row?.folder,
      bytes,
      configured,
      cameras,
      last,
    }
  }
  async function capture(name, r) {
    r.receiving = false
    const base = name + '_t' + r.epoch + '_p' + String(++r.part).padStart(2, '0') + '.mkv'
    const file = join(roots.cameras, base)
    const child = spawn(
      '/usr/bin/ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-nostats',
        '-loglevel',
        'info',
        '-stimeout',
        '5000000',
        '-rtsp_transport',
        'tcp',
        '-use_wallclock_as_timestamps',
        '1',
        '-i',
        urls[name],
        '-map',
        '0:v:0',
        '-c:v',
        'copy',
        '-f',
        'matroska',
        '-cluster_time_limit',
        '1000',
        file + '.part',
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        'fps=1,scale=480:-2',
        '-threads',
        '1',
        '-update',
        '1',
        '-atomic_writing',
        '1',
        '-f',
        'image2',
        '-y',
        live(name),
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    r.child = child
    let log = ''
    child.stderr.on('data', (data) => {
      if (log.length < 16384) log += data
    })
    await new Promise((done) => {
      child.once('error', done)
      child.once('close', done)
    })
    r.child = null
    const size = await stat(file + '.part')
      .then((s) => s.size)
      .catch(() => 0)
    if (size > 1024) {
      await rename(file + '.part', file)
      r.saved++
      // Lines the video up with the path. The video itself only counts from its first frame.
      const start = firstFrame(log)
      if (start) await writeFile(file.replace(/\.mkv$/, '.start'), String(start)).catch(() => {})
    } else if (size === 0) await unlink(file + '.part').catch(() => {})
  }
  async function loop(name, r) {
    try {
      while (!r.stop) {
        const space = await statfs(roots.cameras)
        if (space.bavail * space.bsize < 1024 ** 3) throw Error()
        await unlink(live(name)).catch(() => {})
        if (r.stop) break
        await capture(name, r)
        if (!r.stop) await pause(2000)
      }
    } catch {
      last = 'Camera stopped. Check storage and the saved clips.'
    } finally {
      feeds.delete(name)
      await unlink(live(name)).catch(() => {})
    }
  }
  const timer = setInterval(async () => {
    if (!feeds.size) return
    const free = await statfs(roots.cameras)
      .then((s) => s.bavail * s.bsize)
      .catch(() => 0)
    for (const r of feeds.values()) {
      if (free < 1024 ** 3) {
        last = 'Camera recording stopped to protect free space.'
        r.stop = true
        r.child?.kill('SIGINT')
      } else r.receiving = true
    }
  }, 2000)
  timer.unref()
  async function startCameras(names, mapping) {
    if (feeds.size) throw new FieldError('Cameras are already recording.')
    if (names.some((name) => !configured.includes(name)))
      throw new FieldError('Camera is not configured.')
    if (!mapping && (await property('mapping.service', 'ActiveState')) !== 'inactive')
      throw new FieldError('Finish mapping first.')
    if (names.some((n) => existsSync('/home/user/robot360_cams/' + n + '.run')))
      throw new FieldError('Wizard recording is active.')
    const space = await statfs(roots.cameras)
    if (space.bavail * space.bsize < 1024 ** 3) throw new FieldError('Less than 1 GiB free.')
    await before?.(names)
    if (feeds.size) throw new FieldError('Cameras are already recording.')
    last = ''
    const epoch = Date.now()
    for (const name of names) {
      const r = { epoch, part: 0, saved: 0, stop: false }
      feeds.set(name, r)
      r.done = loop(name, r)
    }
    return epoch
  }
  // With an epoch, only that recording stops. A later one started by hand keeps running.
  async function stopCameras(epoch) {
    const rows = [...feeds.values()].filter((r) => epoch === undefined || r.epoch === epoch)
    for (const r of rows) {
      r.stop = true
      r.child?.kill('SIGINT')
    }
    await Promise.all(rows.map((r) => r.done))
    return rows
  }
  async function operate(op, choice, mapping) {
    if (op === 'start' || op === 'stop') return hostAction(op)
    if (op === 'cameraStart') {
      await startCameras(choice === 'both' ? ['front', 'rear'] : [choice], mapping)
      return 'Connecting to cameras. Check for fresh frames.'
    }
    if (op !== 'cameraStop' || !feeds.size) throw new FieldError('No camera recording to stop.')
    const rows = await stopCameras()
    return rows.every((r) => r.saved)
      ? 'Camera files closed. Review them in Files.'
      : 'Check Files. At least one camera produced no complete clip.'
  }
  return {
    configured,
    urls,
    status,
    operate,
    startCameras,
    stopCameras,
    live(name) {
      if (!feeds.has(name)) throw new FieldError('No camera preview.')
      return live(name)
    },
    feeds: () => [...feeds].map(([name, r]) => ({ name, epoch: r.epoch })),
    busy: () => feeds.size > 0,
    tracking: () => existsSync('/run/systemd/transient/robot360-path.service'),
  }
}
