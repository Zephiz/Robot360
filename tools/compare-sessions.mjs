// Read-only comparison of two copies of a processed workshop session.
// Never evaluate track.js or follow paths supplied by the recording.
import { createReadStream, readFileSync, readdirSync, realpathSync, lstatSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fingerprints, readTour } from '../workshop/lib/performance.mjs'

async function digest(path) {
  const h = createHash('sha256')
  for await (const block of createReadStream(path)) h.update(block)
  return h.digest('hex')
}

function inventory(root) {
  const files = new Set()
  function walk(dir) {
    const folder = join(root, dir)
    if (!lstatSync(folder).isDirectory()) throw new Error('Expected a directory at ' + dir)
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const key = dir + '/' + item.name
      if (item.isDirectory()) walk(key)
      else if (item.isFile()) files.add(key)
      else throw new Error('Unexpected link or special file at ' + key)
    }
  }
  walk('media')
  walk('data')
  const tour = readTour(join(root, 'data/track.js'))
  const meta = JSON.parse(readFileSync(join(root, 'data/viewer.json'), 'utf8'))
  const fields = fingerprints(tour)
  fields.master = JSON.stringify([meta.masterFrame0 ?? 0, meta.width, meta.height, meta.fps])
  for (const required of ['media/pano_4k.mp4', 'data/cloud.bin', 'data/occ_grid.png',
    tour.controller, tour.rear, tour.edges, tour.cloudInfo?.las]) {
    if (!required) continue
    if (!files.has(required) || !lstatSync(join(root, required)).size)
      throw new Error('Missing or empty output ' + required)
  }
  files.delete('data/track.js')
  files.delete('data/viewer.json')
  return { fields, files }
}

export async function compareSessions(oldDir, newDir) {
  const [oldRoot, newRoot] = [oldDir, newDir].map(dir => realpathSync(join(dir, 'viewer')))
  if (oldRoot === newRoot) throw new Error('Select two distinct session copies')
  const a = inventory(oldRoot), b = inventory(newRoot)
  const differences = []
  for (const name of Object.keys(a.fields))
    if (a.fields[name] !== b.fields[name]) differences.push('Changed ' + name)
  const names = new Set([...a.files, ...b.files])
  for (const name of [...names].sort()) {
    if (!a.files.has(name)) differences.push('Added ' + name)
    else if (!b.files.has(name)) differences.push('Missing ' + name)
    else if ((await digest(join(oldRoot, name))) !== (await digest(join(newRoot, name))))
      differences.push('Changed ' + name)
  }
  return { files: names.size, differences }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node tools/compare-sessions.mjs OLD_SESSION NEW_SESSION')
    const { files, differences } = await compareSessions(...process.argv.slice(2))
    if (differences.length) {
      console.error(differences.join('\n'))
      process.exitCode = 1
    } else console.log('Matched track, master timing and', files, 'data and media files.')
  } catch (e) {
    console.error(e.message)
    process.exitCode = 1
  }
}
