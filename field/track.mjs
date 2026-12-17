import { readBagPoses } from '../workshop/lib/bag.mjs'
import { readFileSync, copyFileSync, existsSync, mkdtempSync, lstatSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { MAPS } from '../workshop/capture/mapping.mjs'
import { homedir } from 'node:os'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
const path = process.argv[2]
// ROS uses SQLite WAL. Even a read-only open can require sidecar files.
// Use a private snapshot of a closed bag, never write beside the original.
if (['-wal', '-journal'].some((s) => existsSync(path + s)))
  throw Error('Wait for the bag to close.')
const scratch = mkdtempSync(
  join(process.platform === 'linux' ? '/dev/shm' : tmpdir(), 'field-route-'),
)
let poses,
  linked = null
try {
  const copy = join(scratch, 'snapshot.db3')
  copyFileSync(path, copy)
  poses = await readBagPoses(copy)
  // Old bags do not contain a map name. Only match against the exact
  // recording, occupancy grid and metadata from the collected Wizard run.
  const index = join(homedir(), '.robot360-field', 'route-links.json')
  if (existsSync(index)) {
    try {
      const digest = (filename) => createHash('sha256').update(readFileSync(filename)).digest('hex')
      const pair = JSON.parse(readFileSync(index, 'utf8'))[digest(copy)]
      if (pair && /^[a-z0-9_-][a-z0-9._-]*$/i.test(pair.map)) {
        const folder = join(MAPS, pair.map)
        const grid = join(folder, 'occ_grid.pgm'),
          yaml = join(folder, 'occ_grid.yaml')
        const regular = (f) => lstatSync(f).isFile() && lstatSync(f).size < 32 * 1024 * 1024
        if (
          lstatSync(folder).isDirectory() &&
          regular(grid) &&
          regular(yaml) &&
          digest(grid) === pair.grid &&
          digest(yaml) === pair.yaml
        )
          linked = pair.map
      }
    } catch {
      /* A missing or changed map leaves the standalone route available. */
    }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
const { samples, source } = poses
const stride = Math.max(1, Math.ceil(samples.length / 3000))
const points = samples
  .filter((_, i) => i % stride === 0 || i === samples.length - 1)
  .map((s) => [s.x, s.y])
let map = linked
try {
  const file = join(dirname(path), 'field-map.txt')
  const s = lstatSync(file)
  if (!linked && s.isFile() && s.size < 200) map = readFileSync(file, 'utf8').trim()
} catch {
  /* Older Wizard log. */
}
console.log(JSON.stringify({ points, count: samples.length, source, map }))
