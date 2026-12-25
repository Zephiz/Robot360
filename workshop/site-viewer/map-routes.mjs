// Lining two maps of a floor up from the Site page (/api/maps/...): fit, look at the picture, accept, or take it back.
// The result goes to the map library, the same place the Wizard keeps it. Only on the host computer.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { SAFE, acceptAlign, floorDir, readFloor, takeBackAlign } from '../lib/maplib.mjs'
import { MAPS } from '../lib/paths.mjs'
import { json, sendFile } from '../viewer-template/http.mjs'
import { HERE, bodyJson } from './respond.mjs'

export function mapRoutes(state) {
  const fits = new Map() // one at a time for the same two maps
  // a minute of arithmetic, so it runs beside the server
  function fit(site, floor, from, to) {
    const key = JSON.stringify([site, floor, from, to])
    if (!fits.has(key))
      fits.set(
        key,
        new Promise((done, fail) => {
          const script = join(HERE, '..', 'maps.mjs')
          execFile(
            process.execPath,
            [script, 'align', site, floor, '--from', from, '--to', to],
            { timeout: 600000, windowsHide: true },
            (error, out, err) =>
              error ? fail(new Error(err.trim() || 'Lining up took too long.')) : done(out),
          )
        }).finally(() => fits.delete(key)),
      )
    return fits.get(key)
  }
  // the newest result for two maps, whichever of them was laid on the other
  const proposal = (site, floor, from, to) =>
    readFloor(MAPS, site, floor).aligns.findLast(
      (a) => (a.from === from && a.to === to) || (a.from === to && a.to === from),
    ) || null

  return async function maps(req, res, url) {
    const what = url.pathname.slice('/api/maps/'.length),
      post = req.method === 'POST',
      { floor, from, to } = post
        ? await bodyJson(req)
        : Object.fromEntries(url.searchParams.entries())
    if (post && !req.headers['content-type']?.startsWith('application/json'))
      return json(res, 400, { error: 'expected JSON' })
    const F = state.site.floors.find((f) => f.id === floor)
    if (!F || !F.maps?.[from] || !F.maps[to]) return json(res, 404, { error: 'unknown map' })
    if (![state.id, floor, from, to].every((name) => SAFE.test(name)))
      return json(res, 400, {
        error:
          'Maps can only be lined up when the site, floor and map names have no spaces or special characters.',
      })
    try {
      if (!post && what === 'align')
        return json(res, 200, { align: proposal(state.id, floor, from, to) })
      if (!post && what === 'picture') {
        const file = join(floorDir(MAPS, state.id, floor), `align_${from}__${to}.png`)
        if (!existsSync(file)) return json(res, 404, { error: 'no picture yet' })
        return sendFile(req, res, file, 'image/png', 'no-store')
      }
      if (post && what === 'align') {
        await fit(state.id, floor, from, to)
        return json(res, 200, { align: proposal(state.id, floor, from, to) })
      }
      if (post && (what === 'accept' || what === 'undo')) {
        const change = what === 'accept' ? acceptAlign : takeBackAlign
        change(MAPS, state.id, floor, from, to)
        state.load(true)
        return json(res, 200, { ok: true })
      }
    } catch (e) {
      return json(res, 409, { error: e.message })
    }
    return json(res, 404, { error: 'unknown api' })
  }
}
