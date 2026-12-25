// Import indexed inspections only. Raw captures stay with the capture station.
import { join, relative, resolve, isAbsolute } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, lstat, realpath, rename, statfs } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { atomic, digest, lock, resume } from './store.mjs'
import { check } from './track.mjs'

export const validName = (id) =>
  typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,126}$/i.test(id) && !id.endsWith('.')
// A site name is also a folder name and part of a web address.
export const siteProblem = (id) =>
  validName(id)
    ? null
    : `The site name "${id}" can't be used. Use letters, digits, dots, dashes and underscores, for example Warehouse_A.`
const json = async (file) => JSON.parse(await readFile(file, 'utf8'))
function outside(root, path) {
  const rel = relative(root, path)
  return isAbsolute(rel) || rel === '..' || /^\.\.[\\/]/.test(rel)
}
async function local(root, name, folder = false) {
  const file = join(root, name)
  const info = await lstat(file)
  check(
    (folder ? info.isDirectory() : info.isFile()) && !outside(root, await realpath(file)),
    'Expected a regular file or folder inside the data folder.',
  )
  return { file, size: info.size, time: info.mtimeMs }
}
export async function sourceSites(root) {
  const { file } = await local(await realpath(root), 'sites', true)
  return (await readdir(file, { withFileTypes: true }))
    .filter(
      (d) => d.isDirectory() && validName(d.name) && existsSync(join(file, d.name, 'site.json')),
    )
    .map((d) => d.name)
}

export async function scanSite(source, target, id) {
  const root = await realpath(source)
  check(validName(id), 'Choose a valid site.')
  const site = await json((await local(root, `sites/${id}/site.json`)).file)
  check(
    site.id === id &&
      site.runs?.length &&
      site.runs.every(
        (r) =>
          validName(r.id) && typeof r.start === 'string' && Number.isFinite(Date.parse(r.start)),
      ) &&
      new Set(site.runs.map((r) => r.id.toLowerCase())).size === site.runs.length,
    'Invalid or empty site index.',
  )
  const runs = []
  for (const { id: name, label, start } of site.runs) {
    const dest = join(target, 'sessions', name)
    const state = existsSync(join(dest, 'viewer/data/track.js'))
      ? 'local'
      : existsSync(dest)
        ? 'conflict'
        : existsSync(join(root, 'sessions', name, 'viewer/data/track.js'))
          ? 'available'
          : 'missing'
    runs.push({ name, label, start, state })
  }
  return { id, runs }
}

async function runFiles(root, prefix, site) {
  const session = await json((await local(root, prefix + '/session.json')).file)
  check(
    session.site === site && (session.processed?.viewer || 'viewer') === 'viewer',
    'Unexpected site or viewer folder.',
  )
  const track = (await local(root, prefix + '/viewer/data/track.js')).file
  const tour = JSON.parse(
    (await readFile(track, 'utf8'))
      .replace(/^[\s\S]*?window\.TOUR\s*=\s*/, '')
      .replace(/;\s*$/, ''),
  )
  check(
    Number.isSafeInteger(tour.frames) &&
      tour.frames > 0 &&
      Number.isFinite(tour.fps) &&
      tour.fps > 0 &&
      tour.rows?.length === 4 * tour.frames &&
      tour.rows.every(Number.isFinite) &&
      /^media\/[\w .-]+\.mp4$/i.test(tour.video),
    'Missing panorama or path.',
  )
  await local(root, prefix + '/viewer/' + tour.video)
  const meta = await json((await local(root, prefix + '/viewer/data/viewer.json')).file)
  const master = meta.master?.replaceAll('\\', '/')
  if (master)
    check(
      /^\.\.\/(?:export|viewer\/media)\/[\w .-]+\.mp4$/i.test(master) ||
        /^media\/[\w .-]+\.mp4$/i.test(master),
      'Expected an export inside the run.',
    )
  if (meta.masterName) check(/^[\w .-]+\.mp4$/i.test(meta.masterName), 'Invalid export name.')
  const files = [{ from: 'session.json', to: 'session.json' }]
  if (master?.startsWith('../export/') && existsSync(join(root, prefix, master.slice(3)))) {
    files.push({ from: master.slice(3), to: master.slice(3) })
  }
  for (const dir of [
    'viewer/data',
    'viewer/media',
    'viewer/data/snapshots',
    'viewer/data/thumbs',
    'viewer/data/thumbs (1)',
    'viewer/data/bim',
    'qa',
  ]) {
    await collect(
      root,
      prefix,
      dir,
      files,
      dir === 'qa'
        ? /\.(?:png|jpg|html|json)$/i
        : /^(?:track\.js|[\w .-]+\.(?:mp4|json|png|jpg|las|bin))$/i,
    )
  }
  return files
}
async function collect(root, prefix, dir, files, allow) {
  if (!existsSync(join(root, prefix, dir))) return
  const { file } = await local(root, prefix + '/' + dir, true)
  // A synced visit can have some previews in each folder. Keep the standard copy on overlap.
  const existing = dir === 'viewer/data/thumbs (1)' ? new Set(files.map((item) => item.to)) : null
  for (const child of await readdir(file, { withFileTypes: true })) {
    if (!child.isFile() || !allow.test(child.name) || child.name.endsWith('.local.json')) continue
    const to = dir.replace('thumbs (1)', 'thumbs') + '/' + child.name
    if (!existing?.has(to)) files.push({ from: dir + '/' + child.name, to })
  }
}
export async function bringSite(source, target, id, progress = (_step) => {}, signal = undefined) {
  const root = await realpath(source)
  check(
    outside(root, resolve(target)) && outside(resolve(target), root),
    'Keep the working copy separate from the source.',
  )
  await mkdir(target, { recursive: true })
  const work = await realpath(target)
  check(outside(root, work) && outside(work, root), 'The data folders overlap.')
  const release = await lock(join(work, '.incoming'))
  try {
    const { runs } = await scanSite(root, work, id)
    check(
      !runs.some((r) => r.state === 'missing' || r.state === 'conflict'),
      'A run is missing or has a local folder conflict. Check the source before copying.',
    )
    const units = []
    for (const r of runs) {
      if (r.state === 'local') {
        check(
          (await json(join(work, 'sessions', r.name, 'session.json'))).site === id,
          'Another site uses this run name.',
        )
        continue
      }
      const prefix = 'sessions/' + r.name
      units.push({ prefix, start: r.start, files: await runFiles(root, prefix, id) })
    }
    const prefix = 'sites/' + id
    if (!existsSync(join(work, prefix))) {
      const files = [{ from: 'site.json', to: 'site.json' }]
      if (existsSync(join(root, prefix, 'issues.json')))
        files.push({ from: 'issues.json', to: 'issues.json' })
      await collect(root, prefix, 'snapshots', files, /^[\w-]+\.jpg$/i)
      units.push({ prefix, files })
    }
    let total = 0,
      done = 0
    const entries = []
    for (const unit of units) {
      for (const item of unit.files) {
        signal?.throwIfAborted()
        const src = await local(root, unit.prefix + '/' + item.from)
        total += src.size
        entries.push({ ...src, unit, to: item.to })
      }
    }
    const disk = await statfs(work)
    check(
      !total || disk.bavail * disk.bsize > total + 32 * 1024 * 1024,
      'Free up space for the inspection and retry.',
    )
    const receipts = new Map()
    const stage = join(
      work,
      '.incoming',
      createHash('sha256')
        .update(JSON.stringify(entries.map((e) => [e.file, e.size, e.time])))
        .digest('hex'),
    )
    for (const e of entries) {
      signal?.throwIfAborted()
      const dest = join(stage, e.unit.prefix, e.to)
      await mkdir(join(dest, '..'), { recursive: true })
      const update = (n) => progress({ run: e.unit.prefix, done: done + n, total })
      await resume(e.file, dest, e.size, signal, update)
      const hash = await digest(dest, signal)
      check(
        hash === (await digest(e.file, signal)),
        'Verification failed. Retry to repair the partial copy.',
      )
      if (!receipts.has(e.unit)) receipts.set(e.unit, {})
      receipts.get(e.unit)[e.to] = hash
      done += e.size
    }
    for (const e of entries) {
      const info = await lstat(e.file)
      check(
        info.size === e.size && info.mtimeMs === e.time,
        'Source changed during copy. Retry when processing is finished.',
      )
    }
    signal?.throwIfAborted()
    for (const unit of units) {
      const dir = join(stage, unit.prefix)
      await atomic(join(dir, '.inspection.json'), { start: unit.start, hashes: receipts.get(unit) })
      const dest = join(work, unit.prefix)
      await mkdir(join(dest, '..'), { recursive: true })
      check(!existsSync(dest), 'Local data already exists. Rescan the source.')
      await rename(dir, dest)
    }
    return {
      site: id,
      added: runs.filter((r) => r.state === 'available').length,
      kept: runs.filter((r) => r.state === 'local').length,
    }
  } finally {
    release()
  }
}
