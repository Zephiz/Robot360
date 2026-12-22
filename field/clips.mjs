// Turns a robot camera clip into an MP4 the browser can play and jump around in.
// The original stays as it is. Playback copies live in a hidden folder beside the clips.
import { spawn } from 'node:child_process'
import { mkdir, readdir, rename, rm, stat, statfs, utimes } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { constants, setPriority } from 'node:os'
import { FieldError, location, openRegular, roots } from './storage.mjs'

const KEEP_BYTES = 4 * 1024 ** 3
const RESERVE_BYTES = 1024 ** 3

// The robot cameras send H.265. `copy` only repacks it, which takes seconds. `h264` converts it for
// browsers without H.265, which can take minutes.
const FORMATS = {
  copy: ['-c:v', 'copy'],
  h264: [
    ...['-vf', 'fps=10,scale=min(640\\,iw):-2', '-c:v', 'libx264', '-preset', 'ultrafast'],
    ...['-crf', '26', '-g', '10', '-pix_fmt', 'yuv420p'],
  ],
}

const seconds = (text) => {
  const m = /(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(text || '')
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0
}

export function clipPlayer({ dirs = roots, ffmpeg = 'ffmpeg' } = {}) {
  const jobs = new Map()
  let queue = Promise.resolve()
  const folder = join(dirs.cameras, '.playback')

  async function locate(id, format) {
    if (!Object.hasOwn(FORMATS, format)) throw new FieldError('Unknown video format.')
    const { path, group, trash } = await location(id, dirs)
    if (group !== 'cameras' || trash || !path.endsWith('.mkv'))
      throw new FieldError('Choose a finished camera clip.')
    return { path, out: join(folder, `${basename(path, '.mkv')}.${format}.mp4`) }
  }

  const codecs = new Map()
  async function codecOf(path) {
    if (!codecs.has(path)) {
      const log = await new Promise((resolve) => {
        let text = ''
        const child = spawn(
          ffmpeg,
          ['-nostdin', '-hide_banner', '-protocol_whitelist', 'file,pipe', '-i', path],
          { stdio: ['ignore', 'ignore', 'pipe'], timeout: 20000 },
        )
        child.stderr.on('data', (data) => (text += data))
        child.on('error', () => resolve(''))
        child.on('close', () => resolve(text))
      })
      codecs.set(path, /Video: (\w+)/.exec(log)?.[1] || '')
    }
    return codecs.get(path)
  }

  async function makeRoom(needed) {
    const files = []
    for (const name of await readdir(folder)) {
      const info = await stat(join(folder, name)).catch(() => null)
      if (info) files.push({ path: join(folder, name), size: info.size, used: info.mtimeMs })
    }
    let total = files.reduce((n, f) => n + f.size, needed)
    for (const f of files.sort((a, b) => a.used - b.used)) {
      if (total <= KEEP_BYTES) break
      await rm(f.path, { force: true })
      total -= f.size
    }
    const space = await statfs(folder)
    if (space.bavail * space.bsize - needed < RESERVE_BYTES)
      throw new FieldError('Not enough free space on the robot to prepare this clip.')
  }

  async function convert(path, out, format, job) {
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await makeRoom((await stat(path)).size)
    const codec = await codecOf(path)
    const part = out + '.part'
    const code = await new Promise((resolve) => {
      const child = spawn(
        ffmpeg,
        [
          ...['-nostdin', '-hide_banner', '-loglevel', 'info', '-stats', '-y'],
          ...['-protocol_whitelist', 'file,pipe', '-threads', '1', '-i', path],
          ...['-map', '0:v:0', '-an', ...FORMATS[format], '-threads', '1'],
          // Safari only plays H.265 with this tag
          ...(format === 'copy' && codec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
          ...['-movflags', '+faststart', '-f', 'mp4', part],
        ],
        { stdio: ['ignore', 'ignore', 'pipe'] },
      )
      try {
        // Navigation on the same computer comes first
        setPriority(child.pid, constants.priority.PRIORITY_LOW)
      } catch {
        /* already finished */
      }
      let total = 0
      child.stderr.on('data', (data) => {
        const text = String(data)
        total ||= seconds(/Duration: (\S+)/.exec(text)?.[1])
        const at = seconds(/.*time=(\S+)/s.exec(text)?.[1])
        if (total && at) job.progress = Math.min(0.99, at / total)
      })
      child.on('error', () => resolve(-1))
      child.on('close', resolve)
    })
    if (code !== 0) {
      await rm(part, { force: true })
      throw new FieldError('This clip could not be prepared. Download the original from Files.')
    }
    await rename(part, out)
  }

  // Starts the work if needed and says how far it is. The page asks again until it is ready.
  // `auto` is for browsers without H.265. It converts only the clips that need it.
  async function prepare(id, wanted) {
    let format = wanted
    if (wanted === 'auto')
      format = (await codecOf((await locate(id, 'copy')).path)) === 'h264' ? 'copy' : 'h264'
    const { path, out } = await locate(id, format)
    if (await stat(out).catch(() => null)) {
      const now = new Date()
      await utimes(out, now, now).catch(() => {})
      return { ready: true, format }
    }
    let job = jobs.get(out)
    if (!job) {
      job = { progress: 0, error: '' }
      jobs.set(out, job)
      queue = queue
        .then(() => convert(path, out, format, job))
        .then(
          () => jobs.delete(out),
          (e) => {
            job.error = e instanceof FieldError ? e.message : 'This clip could not be prepared.'
          },
        )
    }
    if (job.error) {
      // The next request tries again
      jobs.delete(out)
      throw new FieldError(job.error)
    }
    return { ready: false, format, progress: job.progress }
  }

  async function send(id, format, req, res) {
    const { out } = await locate(id, format)
    const file = await openRegular(out).catch(() => {
      throw new FieldError('Prepare this clip first.')
    })
    const { size } = await file.stat()
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
    let start = 0
    let end = size - 1
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1])
        if (range[2]) end = Math.min(end, Number(range[2]))
      } else start = Math.max(0, size - Number(range[2]))
      if (start > end) {
        await file.close()
        res.writeHead(416, { 'Content-Range': 'bytes */' + size })
        res.end()
        return
      }
    }
    res.writeHead(range ? 206 : 200, {
      'Content-Type': 'video/mp4',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
    })
    const input = file.createReadStream({ start, end })
    res.on('close', () => input.destroy())
    input.on('error', () => res.destroy())
    input.pipe(res)
  }
  return { prepare, send }
}
