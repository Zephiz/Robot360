import { join } from 'node:path'
import { mkdir, stat } from 'node:fs/promises'
import { atomic, digest, resume } from '../../core/store.mjs'
import { existsSync } from 'node:fs'

// The manifest is the commit point. A failed export leaves earlier manifests
// valid because the JPEG names include the digest of the actual image.
export async function saveStops(site, run, extract) {
  const { R, T, src, dir, vj } = run
  const floor = site.floors.find((f) => f.id === R.floor)
  const route = floor.routes.find((t) => t.id === R.route)
  const target = join(dir, 'stop-stills')
  await mkdir(target, { recursive: true })
  const stops = []
  for (const stop of route.stops) {
    const q = R.stops.find((s) => s.n === stop.n)
    const item = { number: stop.n, name: stop.name, reached: !!q }
    if (!q) {
      stops.push(item)
      continue
    }
    if (!Number.isInteger(q.frame) || q.frame < 0 || q.frame >= T.frames)
      throw new Error('Stop is outside the recorded track.')
    const file = await extract(R.id, q.frame, 0)
    const sha256 = await digest(file)
    const name = 'stop-' + stop.n + '-' + sha256.slice(0, 16) + '.jpg'
    if (!Number.isSafeInteger(stop.n)) throw new Error('Invalid stop number.')
    const out = join(target, name)
    if (!existsSync(out) || (await digest(out)) !== sha256) {
      await resume(file, out, (await stat(file)).size, undefined, () => {})
      if ((await digest(out)) !== sha256) throw new Error('Could not verify stop photograph.')
    }
    stops.push({
      ...item,
      frame: q.frame,
      timeSeconds: q.frame / T.fps,
      sourceFrame: q.frame + (src.master ? vj.masterFrame0 || 0 : 0),
      headingDegrees: q.heading,
      distanceFromStopMetres: q.d,
      image: 'stop-stills/' + name,
      sha256,
    })
  }
  const index = {
    version: 1,
    site: site.id,
    run: R.id,
    started: R.start,
    floor: R.floor,
    route: R.route,
    map: R.map || T.cloudInfo?.map || null,
    fps: T.fps,
    source: src.master ? 'master' : 'playback',
    stops,
  }
  const file = join(dir, 'stops.json')
  await atomic(file, index)
  return { file, saved: stops.filter((s) => s.reached).length, total: stops.length }
}
