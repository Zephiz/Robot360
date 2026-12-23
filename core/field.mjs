import { join, relative, resolve, basename, isAbsolute, dirname } from 'node:path'
import { statfs, realpath, mkdir, rename, readdir, lstat, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { check } from './track.mjs'
import { digest, resume, atomic, lock } from './store.mjs'

const media = /\.(?:insv|lrv|mp4|mov|mkv|db3|yaml|pgm|pcd|txt|jsonl|json|bag|bin|png)$/i
const inside = (parent, file) => {
  const rel = relative(parent, file)
  return !isAbsolute(rel) && !rel.startsWith('..')
}
export async function plan(source) {
  const root = await realpath(source)
  const name = basename(root)
  check(
    /^[a-z0-9][\w.-]{0,119}$/i.test(name),
    'Use a short run folder name with letters, digits, dots, hyphens and underscores.',
  )
  const files = [],
    skipped = []
  async function walk(folder, depth) {
    check(depth <= 10, 'Unexpected folder depth.')
    for (const item of await readdir(folder, { withFileTypes: true })) {
      check(files.length + skipped.length < 20000, 'Session exceeds 20000 entries.')
      const path = join(folder, item.name)
      const key = relative(root, path)
      check(
        !item.isSymbolicLink() && inside(root, await realpath(path)),
        'Links are not accepted in raw sessions.',
      )
      if (item.isDirectory()) await walk(path, depth + 1)
      else if (item.isFile() && media.test(key) && !key.endsWith('.local.json')) {
        const info = await stat(path)
        files.push({ key, bytes: info.size, modified: info.mtimeMs })
      } else skipped.push(key)
    }
  }
  for (const dir of ['x5', 'robot', 'frontcam', 'rearcam', 'export']) {
    const folder = join(root, dir)
    if (!existsSync(folder)) continue
    check(
      (await lstat(folder)).isDirectory() && inside(root, await realpath(folder)),
      'Expected local recording folders.',
    )
    await walk(folder, 1)
  }
  const path = join(root, 'session.json')
  if (existsSync(path)) {
    const info = await lstat(path)
    check(info.isFile() && info.size <= 1048576, 'Expected a small session.json.')
    const session = JSON.parse(await readFile(path, 'utf8'))
    for (const value of Object.values(session.inputs ?? {}).flat()) {
      if (!value) continue
      check(
        typeof value === 'string' &&
          !isAbsolute(value) &&
          files.some((f) => resolve(root, f.key) === resolve(root, value)),
        'Make inputs relative to files in the copied session before staging.',
      )
    }
    files.push({ key: 'session.json', bytes: info.size, modified: info.mtimeMs })
  }
  const has = (pattern) => files.some((f) => pattern.test(f.key.replaceAll('\\', '/')))
  const warnings = []
  if (!has(/^x5\/.*(?:\.insv|VID_.*_00_.*\.mp4)$/i)) warnings.push('Original X5 recording missing')
  if (!has(/full_cloud\.pcd$/i) || !has(/occ_grid\.yaml$/i) || !has(/\.pgm$/i))
    warnings.push('Incomplete map or lidar')
  if (!has(/(?:\.db3|poses\.txt|pose_log.*\.jsonl)$/i))
    warnings.push('No onboard bag, poses or pose log')
  if (!has(/^export\/.*\.mp4$/i)) warnings.push('Stitching required')
  if (!has(/navstate\.jsonl$/i)) warnings.push('No navigation log. Verify any automatic route cut')
  check(
    files.some((f) => f.key !== 'session.json'),
    'No raw media found in this session.',
  )
  files.sort((a, b) => a.key.localeCompare(b.key))
  return { name, files, bytes: files.reduce((n, f) => n + f.bytes, 0), skipped, warnings }
}

export async function stageRaw(source, sessions, progress = (_done, _total) => {}) {
  const start = performance.now()
  const root = await realpath(source)
  const report = await plan(root)
  const timing = { hashMs: 0, copyMs: 0, verifyMs: 0, totalMs: 0, reusedBytes: 0, writtenBytes: 0 }
  const target = join(sessions, report.name)
  check(!inside(root, resolve(target)), 'Keep the workshop outside your source session.')
  await mkdir(sessions, { recursive: true })
  check(!inside(root, await realpath(sessions)), 'Workshop points inside the source.')
  const release = await lock(sessions)
  try {
    if (existsSync(target)) {
      const beforeHash = performance.now()
      const entries = []
      for (const f of report.files)
        entries.push({ key: f.key, hash: await digest(join(root, f.key)) })
      const hash = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
      timing.hashMs = performance.now() - beforeHash
      const beforeVerify = performance.now()
      const receipt = join(target, '.source.json')
      check(
        existsSync(receipt) && JSON.parse(await readFile(receipt, 'utf8')).hash === hash,
        'A different session already uses this name. Choose a new name.',
      )
      for (const f of entries) {
        if (f.key === 'session.json') continue // Processing adds results to the working metadata.
        check(
          (await digest(join(target, f.key))) === f.hash,
          'Working inputs changed. Use another session name.',
        )
      }
      timing.verifyMs = performance.now() - beforeVerify
      timing.totalMs = performance.now() - start
      timing.reusedBytes = report.bytes
      return { ...report, target, duplicate: true, timing }
    }
    // Named after the file list, so an interrupted copy is found again. resume() compares every block it keeps.
    const list = createHash('sha256').update(JSON.stringify(report.files)).digest('hex')
    const entries = []
    const temp = join(sessions, '.incoming-' + list)
    const disk = await statfs(sessions)
    let missing = report.bytes
    for (const f of report.files) {
      const path = join(temp, f.key)
      if (existsSync(path)) missing -= Math.min(f.bytes, (await stat(path)).size)
    }
    check(
      disk.bavail * disk.bsize > missing + 32 * 1024 ** 2,
      'Free space for the local copy and retry.',
    )
    let done = 0
    // The source is hashed as it is copied. Each finished copy is read back while the next file is copied.
    let reading = Promise.resolve()
    for (const f of report.files) {
      const dest = join(temp, f.key)
      await mkdir(dirname(dest), { recursive: true })
      const beforeCopy = performance.now()
      const sum = createHash('sha256')
      const reused = await resume(
        join(root, f.key),
        dest,
        f.bytes,
        undefined,
        (n) => progress(done + n, report.bytes),
        sum,
      )
      timing.copyMs += performance.now() - beforeCopy
      timing.reusedBytes += reused
      timing.writtenBytes += f.bytes - reused
      const hash = sum.digest('hex')
      entries.push({ key: f.key, hash })
      reading = reading.then(async () => {
        const beforeVerify = performance.now()
        check((await digest(dest)) === hash, 'Raw recording changed or transfer damaged.')
        timing.verifyMs += performance.now() - beforeVerify
      })
      reading.catch(() => {}) // thrown below
      done += f.bytes
    }
    await reading
    const hash = createHash('sha256').update(JSON.stringify(entries)).digest('hex')
    check(
      JSON.stringify((await plan(root)).files) === JSON.stringify(report.files),
      'Source still recording or changing. Retry once stable.',
    )
    await atomic(join(temp, '.source.json'), { version: 1, entries, hash })
    await rename(temp, target)
    timing.totalMs = performance.now() - start
    return { ...report, target, duplicate: false, timing }
  } finally {
    release()
  }
}
