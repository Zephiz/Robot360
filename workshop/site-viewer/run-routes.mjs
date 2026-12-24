// Everything under /run/<run>/: that run's 360 viewer page, its data and media, and what people save on it.
// serve.mjs has already decided that the request is allowed.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { command } from '../../core/media.mjs'
import { mobilePath } from '../lib/mobile-video.mjs'
import { linksTo } from '../lib/mapframe.mjs'
import { fitReport } from '../lib/qa.mjs'
import {
  addComment,
  applyCameraHeight,
  applyNotesFromRun,
  applyRoomsFromRun,
  loadIssues,
  mapOfRun,
  notesForRun,
  placementForRun,
  roomsForRun,
  writeJsonAtomic,
} from '../lib/site.mjs'
import { APP, appHome } from '../viewer-template/feedback-store.mjs'
import { json, readBody, sendFile } from '../viewer-template/http.mjs'
import { previewFile } from '../viewer-template/preview.mjs'
import { TEMPLATE, bodyJson, html, inside } from './respond.mjs'
import { saveStops } from './stops.mjs'

export function mobileVideo(r) {
  if (r.T.video !== 'media/pano_4k.mp4') return null
  const file = mobilePath(appHome(), join(r.viewer, r.T.video))
  return file && existsSync(file) ? file : null
}
const RUN_PANEL =
  '<link rel="stylesheet" href="/site.css"><script src="/_tpl/reveal.js"></script><script src="/linked-timing.js"></script><script src="/date-split.js"></script><script src="/run-panel.js"></script>'
// The picture waits for these, so they travel inside the page. Fetching each one took a phone on a slow link up to
// half a second longer to show the first preview.
const CORE = new Set(['viewer-state.js', 'pano.js', 'playback.js', 'floorplan.js', 'controls.js'])
const inline = (file) =>
  `<script>\n${readFileSync(join(TEMPLATE, file), 'utf8')}//# sourceURL=/_tpl/${file}\n</script>`
export function runRoutes({ state, extract }) {
  return async function runRoute(req, res, url, id, rest) {
    const r = state.runs.get(id)
    if (!r) {
      res.writeHead(404)
      return res.end('unknown run')
    }
    if (rest === '' || rest === 'index.html') {
      // Resolve date links against this run's actual stops before the first media request.
      // Only emit numbers, map names and known local paths in the inline script.
      const on = mapOfRun(r.R, r.T),
        floor = state.site.floors.find((f) => f.id === r.R.floor)
      const opening = {
        maps: on ? { on, links: linksTo(floor, on) } : null, // where an earlier map's measurements go on this one
        mobile: mobileVideo(r) ? 'media/pano_mobile.mp4' : null,
        video: r.T.video === 'media/pano_4k.mp4' ? r.T.video : null,
        thumbs: r.T.thumbs?.dir === 'data/thumbs',
        stops: r.R.stops.map((q) => [Number(q.x), Number(q.y), Number(q.frame)]),
      }
      const page = readFileSync(join(TEMPLATE, 'index.html'), 'utf8')
        .replace('/* site opening */ null', () =>
          JSON.stringify(opening).replaceAll('<', '\\u003c'),
        )
        .replace(/<script src="([a-z0-9_-]+\.js)"><\/script>/g, (_, file) =>
          CORE.has(file) ? inline(file) : `<script src="/_tpl/${file}"></script>`,
        )
        .replace(
          /<link rel="stylesheet" href="([a-z0-9_-]+\.css)">/g,
          '<link rel="stylesheet" href="/_tpl/$1">',
        )
        .replace('</body>', RUN_PANEL + '\n</body>')
      return html(res, 200, page)
    }
    if (rest === 'media/pano_mobile.mp4') {
      const file = mobileVideo(r)
      if (!file) return json(res, 404, { error: 'Mobile copy unavailable' })
      return sendFile(req, res, file, 'video/mp4', 'private, max-age=300, must-revalidate')
    }
    if (rest === 'api/stops' && req.method === 'POST') {
      if (!r.savingStops)
        r.savingStops = saveStops(state.site, r, extract).finally(() => {
          r.savingStops = null
        })
      return json(res, 200, await r.savingStops)
    }
    if (rest === 'api/timing' && req.method === 'GET') {
      if (!r.src.video) return json(res, 404, { error: 'Panorama missing.' })
      if (!r.timing)
        r.timing = command(
          'ffprobe',
          [
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-f',
            'mov',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=nb_frames,start_time',
            '-of',
            'json',
            r.src.video,
          ],
          AbortSignal.timeout(10000),
          undefined,
        )
          .then((text) => {
            const stream = JSON.parse(text).streams[0]
            const encoded = Number(stream.nb_frames),
              start = Number(stream.start_time)
            return {
              encoded,
              start,
              track: r.T.frames,
              expected: r.T.cut ? r.T.cut.c1 - r.T.cut.c0 : r.T.frames,
              consistent:
                encoded === r.T.frames &&
                Math.abs(start) * r.T.fps < 0.5 &&
                (!r.T.cut || r.T.cut.c1 - r.T.cut.c0 === encoded),
            }
          })
          .catch((e) => {
            r.timing = null
            throw e
          })
      return json(res, 200, await r.timing)
    }
    if (rest === 'api/notes' && req.method === 'GET')
      return json(res, 200, notesForRun(state.site, loadIssues(state.dir), r.R, r.T))
    if (rest === 'api/notes' && req.method === 'PUT') {
      const body = await bodyJson(req)
      if (!body || !Array.isArray(body.items))
        return json(res, 400, { error: 'expected {items: [...]}' })
      const out = await state.withIssues((doc) => applyNotesFromRun(state.site, doc, r.R, body))
      // The picture goes with its issue, and only once the issue is gone for every visit.
      for (const id of out.removed)
        if (/^[\w-]{1,64}$/.test(id)) rmSync(join(state.snapshots, id + '.jpg'), { force: true })
      // A page that says what it changed gets the notes back as they are now, with everyone's changes.
      const now = body.edited && notesForRun(state.site, loadIssues(state.dir), r.R, r.T)
      return json(res, 200, { ok: true, count: body.items.length, ...out, notes: now || undefined })
    }
    const cm = /^api\/notes\/([A-Za-z0-9_-]{1,64})\/comment$/.exec(rest)
    if (cm && req.method === 'POST') {
      const b = await bodyJson(req)
      const out = await state.withIssues((doc) => {
        const it = doc.items.find((x) => x.id === cm[1])
        if (!it) throw Object.assign(new Error('no such note'), { code: 404 })
        const comment = addComment(it, { run: r.R.id, by: b.by, text: b.text, id: b.id })
        return { comment, item: it }
      })
      return json(res, 200, { ok: true, ...out })
    }
    if (rest === 'api/measurements') {
      // measurements stay with their run (viewer/data/measurements.json), as in a single-run viewer
      const F = join(r.viewer, 'data', 'measurements.json')
      const etag = () =>
        '"' +
        createHash('sha256')
          .update(existsSync(F) ? readFileSync(F) : '')
          .digest('hex') +
        '"'
      if (req.method === 'GET') {
        res.setHeader('ETag', etag())
        return existsSync(F)
          ? sendFile(req, res, F, 'application/json', 'no-store', false) // this route's ETag, not the file's
          : json(res, 200, { version: 1, items: [] })
      }
      if (req.method === 'PUT') {
        const data = await bodyJson(req)
        if (!data || !Array.isArray(data.items))
          return json(res, 400, { error: 'expected {items: [...]}' })
        if (req.headers['if-match'] && req.headers['if-match'] !== etag())
          return json(res, 412, { error: 'Measurements changed in another tab.' })
        writeJsonAtomic(F, data, { backup: true })
        res.setHeader('ETag', etag())
        return json(res, 200, { ok: true, count: data.items.length })
      }
    }
    if (rest === 'api/camera') {
      // camera height set by hand in the run's viewer (Display menu): viewer/data/camera.json
      const F = join(r.viewer, 'data', 'camera.json')
      if (req.method === 'GET')
        return existsSync(F) ? sendFile(req, res, F, 'application/json') : json(res, 200, {})
      if (req.method === 'PUT') {
        const data = await bodyJson(req),
          h = data && data.height_m
        if (h !== null && !(Number.isFinite(h) && h >= 0.2 && h <= 3))
          return json(res, 400, { error: 'height_m: metres (0.2 - 3) or null' })
        if (h === null) {
          try {
            unlinkSync(F)
          } catch {}
        } else
          writeJsonAtomic(F, {
            version: 1,
            height_m: h,
            fitted_m: Number.isFinite(data.fitted_m) ? data.fitted_m : null,
            set: new Date().toISOString(),
          })
        if (r.T) {
          applyCameraHeight(r.T, r.viewer)
          r.trackBody = r.trackEtag = null
        }
        return json(res, 200, { ok: true, height_m: h })
      }
    }
    if (rest === 'api/rooms') {
      // named rooms are per floor, shared by every run on it (site.json)
      const F = state.site.floors.find((f) => f.id === r.R.floor)
      if (!F) return json(res, 404, { error: 'no floor' })
      if (req.method === 'GET')
        return json(res, 200, { version: 1, floor: F.id, items: roomsForRun(F, r.R) })
      if (req.method === 'PUT') {
        const data = await bodyJson(req)
        if (!data || !Array.isArray(data.items))
          return json(res, 400, { error: 'expected {items: [...]}' })
        applyRoomsFromRun(F, r.R, data.items)
        state.saveSite()
        return json(res, 200, { ok: true, count: F.rooms.length })
      }
    }
    // BIM compare: the floor's design model, its placement on the map and the design measurements (sites/<site>/bim/<floor>/)
    const bimF = /^(?:data\/bim\/(model\.json|model\.bin)|api\/bim\/(align|measurements))$/.exec(
      rest,
    )
    if (bimF) {
      const dir = join(state.dir, 'bim', String(r.R.floor || '_')),
        own = join(r.viewer, 'data', 'bim'),
        D = existsSync(join(dir, 'model.json')) || !existsSync(join(own, 'model.json')) ? dir : own
      if (bimF[1])
        return existsSync(join(D, bimF[1]))
          ? sendFile(req, res, join(D, bimF[1]))
          : json(res, 404, { error: 'no design model for this floor' })
      const F = join(D, bimF[2] + '.json')
      const floor = state.site.floors.find((f) => f.id === r.R.floor)
      if (req.method === 'GET' && bimF[2] === 'align' && floor && existsSync(F))
        return json(
          res,
          200,
          placementForRun(floor, r.R, JSON.parse(readFileSync(F, 'utf8'))) || {},
        )
      if (req.method === 'GET')
        return existsSync(F)
          ? sendFile(req, res, F, 'application/json')
          : json(res, 200, bimF[2] === 'align' ? {} : { version: 1, items: [] })
      if (req.method === 'PUT') {
        const data = await bodyJson(req)
        if (
          bimF[2] === 'align'
            ? !(data && ['theta', 'tx', 'ty', 'tz'].every((k) => Number.isFinite(data[k])))
            : !(data && Array.isArray(data.items))
        )
          return json(res, 400, { error: 'bad ' + bimF[2] })
        if (!existsSync(join(D, 'model.json')))
          return json(res, 404, { error: 'no design model for this floor' })
        if (bimF[2] === 'align') data.map = r.R.map
        writeJsonAtomic(F, data, { backup: true })
        return json(res, 200, { ok: true })
      }
    }
    if (rest === 'thumb') {
      const s = Math.max(0, Number(url.searchParams.get('s')) || 0)
      const f = Math.min(r.T.frames - 1, Math.round(s * r.T.fps))
      if (r.T.thumbs && !url.searchParams.has('decode')) {
        const k = Math.min(r.T.thumbs.n - 1, Math.round(s * (r.T.thumbs.fps || 1)))
        const file = previewFile(r.viewer, 'data/thumbs/' + String(k).padStart(5, '0') + '.jpg')
        if (file)
          return sendFile(req, res, file, undefined, 'private, max-age=300, must-revalidate')
      }
      try {
        return sendFile(
          req,
          res,
          await extract(id, f, 768, true),
          'image/jpeg',
          'private, max-age=3600',
        )
      } catch (e) {
        if (res.headersSent || res.destroyed) return res.destroy()
        res.writeHead(500)
        return res.end(String(e.message))
      }
    }
    const preview = previewFile(r.viewer, rest)
    if (preview)
      return sendFile(req, res, preview, undefined, 'private, max-age=300, must-revalidate')
    let m = /^api\/snapshot\/([A-Za-z0-9_-]{1,64})\.jpg$/.exec(rest)
    if (m && ['PUT', 'DELETE'].includes(req.method)) {
      // An issue has one picture, taken in the visit that raised it. Another visit may fill in a missing one, but never
      // replaces it, and nobody removes it while the issue is there.
      const issue = loadIssues(state.dir).items.find((it) => it.id === m[1])
      if (req.method === 'DELETE') {
        if (!issue) rmSync(join(state.snapshots, m[1] + '.jpg'), { force: true })
        return json(res, 200, { ok: true, kept: !!issue })
      }
      const body = await readBody(req, 8e6)
      const kept =
        !!issue && issue.firstRun !== r.R.id && existsSync(state.snapFile(r, m[1] + '.jpg'))
      if (!kept) {
        mkdirSync(state.snapshots, { recursive: true })
        writeFileSync(join(state.snapshots, m[1] + '.jpg'), body)
      }
      return json(res, 200, { ok: true, kept })
    }
    m = /^data\/snapshots\/([A-Za-z0-9_-]{1,64}\.jpg)$/.exec(rest)
    if (m) return sendFile(req, res, state.snapFile(r, m[1]), 'image/jpeg')
    if (rest === 'still/info')
      return json(res, 200, {
        available: !!r.src.master,
        width: r.vj.width || 7680,
        height: r.vj.height || 3840,
      })
    if (rest === 'still') {
      const f = Math.max(
        0,
        Math.min(r.T.frames - 1, Math.floor(Number(url.searchParams.get('f')) || 0)),
      )
      // look=<image longitude>,<pitch>,<field of view>: a flat picture of one direction
      const look = /^(-?\d{1,3}(?:\.\d)?),(-?\d{1,2}(?:\.\d)?),(\d{2,3})$/.exec(
        url.searchParams.get('look') || '',
      )
      const [lon, pitch, fov] = look ? look.slice(1).map(Number) : []
      try {
        return sendFile(
          req,
          res,
          look
            ? await extract(id, f, 640, true, {
                lon: Math.max(-180, Math.min(180, lon)),
                pitch,
                fov: Math.max(30, Math.min(120, fov)),
              })
            : await extract(
                id,
                f,
                url.searchParams.get('w') ? Math.min(7680, +url.searchParams.get('w')) : 0,
              ),
          'image/jpeg',
          'private, max-age=3600',
        )
      } catch (e) {
        if (res.headersSent || res.destroyed) return res.destroy()
        res.writeHead(500)
        return res.end(String(e.message))
      }
    }
    if (rest === 'viewer/id') return json(res, 200, { app: APP, root: state.dir, title: r.T.title })
    if (rest === 'data/track.js') {
      if (!r.trackBody) {
        r.trackBody = 'window.TOUR = ' + JSON.stringify(r.T) + ';'
        r.trackEtag = '"' + createHash('sha1').update(r.trackBody).digest('hex').slice(0, 16) + '"'
      }
      const headers = {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
        ETag: r.trackEtag,
      }
      if (
        req.headers['if-none-match'] === r.trackEtag &&
        (req.method === 'GET' || req.method === 'HEAD')
      ) {
        res.writeHead(304, headers)
        return res.end()
      }
      res.writeHead(200, headers)
      return res.end(req.method === 'HEAD' ? undefined : r.trackBody)
    }
    if (/^(data|media)\/.*\.(?:html?|m?js|svg)$/i.test(rest))
      return json(res, 403, { error: 'Unsupported data file.' })
    if (/^(data|media)\//.test(rest)) {
      const f = inside(r.viewer, rest)
      if (!f) {
        res.writeHead(403)
        return res.end()
      }
      return sendFile(
        req,
        res,
        f,
        undefined,
        rest.startsWith('media/') ? 'private, max-age=300, must-revalidate' : undefined,
      )
    }
    // The QA report: no scripts, no forms, pictures only from its own qa folder. Not 'sandbox': that gives the page a
    // null origin, so this server and the browser refused every picture as cross-site (broken pictures since 13 Dec).
    // Reports written before 14 Dec get the newer column layout as they are served (fitReport).
    if (rest.startsWith('session/qa/')) {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
      )
      const f = inside(join(r.dir, 'qa'), rest.slice(11))
      if (!f) {
        res.writeHead(403)
        return res.end()
      }
      if (/\.html?$/i.test(f)) {
        let page
        try {
          page = await readFile(f, 'utf8')
        } catch {
          res.writeHead(404)
          return res.end('not found')
        }
        return html(res, 200, fitReport(page))
      }
      return sendFile(req, res, f)
    }
    const f = inside(TEMPLATE, rest)
    if (!f || !/\.(js|css|png|svg)$/.test(f)) {
      res.writeHead(404)
      return res.end('not found')
    }
    return sendFile(req, res, f)
  }
}
