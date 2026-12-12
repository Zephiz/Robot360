import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import {
  open,
  readFile,
  stat,
  lstat,
  mkdir,
  readdir,
  rename,
  writeFile,
  statfs,
  realpath,
  rm,
} from 'node:fs/promises'
import { join, basename, relative, isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { legacyTour, sampleTrack, summarize, check } from './track.mjs'
import { probe, verifyVideo, still } from './media.mjs'

export const validId = (id) => /^[a-f0-9]{64}$/.test(id)

export async function lock(home) {
  await mkdir(home, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(home, 'owner.sqlite'))
  try {
    db.exec('BEGIN IMMEDIATE')
  } catch {
    db.close()
    throw new Error('Library already in use. Close the other Robot360 process.')
  }
  return () => db.close()
}

export async function atomic(path, data) {
  const temp = path + '.' + randomUUID() + '.part'
  await writeFile(temp, JSON.stringify(data), { flush: true })
  await rename(temp, path)
}

async function sourcePath(root, name) {
  const path = join(root, name)
  const rel = relative(root, await realpath(path))
  check(
    !isAbsolute(rel) && !rel.startsWith('..') && (await lstat(path)).isFile(),
    'Expected a regular file inside the selected folder.',
  )
  return path
}

async function small(root, name, max = 1024 * 1024) {
  const path = await sourcePath(root, name)
  check((await stat(path)).size <= max, 'Metadata exceeds size limit.')
  return readFile(path, 'utf8')
}

const label = (value) => (typeof value === 'string' ? value.trim().slice(0, 100) : '')

export async function inspect(folder, signal) {
  const root = await realpath(folder)
  const legacy = existsSync(join(root, 'viewer/media/pano_4k.mp4'))
  const file = await sourcePath(root, legacy ? 'viewer/media/pano_4k.mp4' : 'pano.mp4')
  const info = await stat(file)
  const video = await probe(file, signal)
  const metadata = existsSync(join(root, 'session.json'))
    ? JSON.parse(await small(root, 'session.json'))
    : {}
  const track = legacy
    ? legacyTour(await small(root, 'viewer/data/track.js', 32 * 1024 * 1024), video)
    : sampleTrack(
        existsSync(join(root, 'poses.json'))
          ? JSON.parse(await small(root, 'poses.json', 32 * 1024 * 1024))
          : { version: 1, poses: [] },
        video,
      )
  const { points } = track
  const summary = summarize(track, video.fps)
  const data = {
    version: 1,
    legacy,
    sample: metadata.synthetic === true,
    title: label(metadata.name) || basename(root),
    site: label(metadata.site),
    floor: label(metadata.floor),
    route: label(metadata.route),
    start: label(metadata.start),
    map: label(metadata.map),
    bytes: info.size,
    ...video,
    ...summary,
  }
  return { file, info, points, data }
}

async function digest(file, signal, progress = () => {}) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024, signal })) {
    hash.update(chunk)
    progress((bytes += chunk.length))
  }
  return hash.digest('hex')
}

async function resume(src, dest, size, signal, progress) {
  const input = await open(src, 'r')
  try {
    const output = await open(dest, existsSync(dest) ? 'r+' : 'w+')
    try {
      const length = (await output.stat()).size
      let copied = 0
      const block = Buffer.alloc(2 ** 20),
        existing = Buffer.alloc(block.length)
      for (let pos = 0; pos < size;) {
        signal?.throwIfAborted()
        const { bytesRead: n } = await input.read(block, 0, Math.min(size - pos, block.length), pos)
        check(n > 0, 'Source changed during copy.')
        if (
          pos + n <= length &&
          (await output.read(existing, 0, n, pos)).bytesRead === n &&
          block.compare(existing, 0, n, 0, n) === 0
        ) {
          copied += n
        } else {
          let done = 0
          while (done < n) {
            const { bytesWritten } = await output.write(block, done, n - done, pos + done)
            check(bytesWritten > 0, 'Disk stopped accepting writes.')
            done += bytesWritten
          }
        }
        progress((pos += n))
      }
      await output.truncate(size)
      await output.sync()
      return copied
    } finally {
      await output.close()
    }
  } finally {
    await input.close()
  }
}

async function load(folder) {
  const data = JSON.parse(await readFile(join(folder, 'capture.json'), 'utf8'))
  check(
    data.version === 1 && validId(data.id) && data.id === basename(folder),
    'Damaged capture record.',
  )
  check(
    (await stat(join(folder, 'pano.mp4'))).size === data.bytes,
    'Recording incomplete. Restore from backup.',
  )
  return data
}

export async function library(home) {
  const captures = [],
    damaged = []
  for (const id of await readdir(home)) {
    if (!validId(id)) continue
    try {
      const { gaps, stops, ...data } = await load(join(home, id))
      captures.push({
        ...data,
        stops: stops.length,
        gaps: gaps.length,
        archived: existsSync(join(home, id, 'archived.json')),
      })
    } catch {
      damaged.push(id)
    }
  }
  return { captures: captures.sort((a, b) => b.added.localeCompare(a.added)), damaged }
}

export async function ingest(
  home,
  folder,
  { signal, progress = (_phase, _fraction) => {}, space = statfs } = {},
) {
  progress('Inspecting', 0)
  const { file, info, points, data } = await inspect(folder, signal)
  const hash = await digest(file, signal, (n) => progress('Identifying', n / info.size))
  const track = JSON.stringify(points)
  const id = createHash('sha256')
    .update(hash)
    .update(JSON.stringify(data))
    .update(track)
    .digest('hex')
  const final = join(home, id),
    stage = join(home, '.partial-' + id),
    media = join(stage, 'pano.mp4')
  if (existsSync(final)) {
    const existing = await load(final)
    check(
      (await digest(join(final, 'pano.mp4'), signal)) === hash &&
        (await readFile(join(final, 'track.json'), 'utf8')) === track,
      'Saved copy is damaged. Restore from backup.',
    )
    return {
      id,
      duplicate: true,
      archived: existsSync(join(final, 'archived.json')),
      data: existing,
    }
  }
  const { bavail, bsize } = await space(home)
  const used = existsSync(media) ? (await stat(media)).size : 0
  check(
    bavail * bsize > info.size - used + track.length + (32 + data.stops.length * 5) * 1024 ** 2,
    'Insufficient free space. Free storage and retry.',
  )
  await mkdir(stage, { recursive: true })
  const reused = await resume(file, media, info.size, signal, (n) =>
    progress('Copying', n / info.size),
  )
  const after = await stat(file)
  check(
    info.mtimeMs === after.mtimeMs &&
      info.size === after.size &&
      (await digest(media, signal, (n) => progress('Verifying', n / info.size))) === hash,
    'Copy differs from source. Retry from a stable copy.',
  )
  progress('Decoding', 0)
  await verifyVideo(media, data, signal, (n) => progress('Decoding', n))
  for (const [i, stop] of data.stops.entries()) {
    progress('Extracting stills', i / data.stops.length)
    stop.still = 'stop-' + i + '.jpg'
    const path = join(stage, stop.still)
    await still(media, stop.t, path, signal)
    check((await stat(path)).size > 0, 'Missing still.')
  }
  Object.assign(data, { id, hash, added: new Date().toISOString() })
  await writeFile(join(stage, 'track.json'), track, { flush: true })
  await atomic(join(stage, 'stops.json'), data.stops)
  await atomic(join(stage, 'capture.json'), data)
  signal?.throwIfAborted()
  await rename(stage, final)
  return { id, reused, data }
}

export async function archive(home, id, hidden) {
  check(validId(id), 'Invalid capture ID.')
  const folder = join(home, id)
  await load(folder)
  const path = join(folder, 'archived.json')
  if (hidden) await atomic(path, true)
  else await rm(path, { force: true })
}
