// Site viewer: every run of a site, by floor and start time, compared at its stops, with issues that persist
// across runs and a printable report per run (project notes).
//   node app.mjs serve [--site NAME] [--port N] [--open] on this PC only.
//   /                       site page (site.html)            /compare.html  two runs side by side (or reveal), both can play
//   /run/<run>/             that run's 360 viewer (the viewer template, with the session's data and media; its notes
//                           are the site's issues, see lib/site.mjs notesForRun / applyNotesFromRun)
//   /report/<run>           printable run report             /thumb/<run>/<frame>.jpg  small still for contact sheets
//   /api/site, /api/track?run=, /api/issues, /api/issues/<id>/observe|close|reopen, /api/stop-name, /api/floor-name, /api/build
//   /api/feedback           the Feedback button on every page (viewer-template/feedback.js): <data folder>/feedback

// This file decides who may ask for what. site-data.mjs owns the loaded site, run-routes.mjs answers under /run/<run>/,
// stills.mjs cuts pictures and report-page.mjs finishes reports.
// Originals stay in each session. Optional small videos live in the host PC's cache.
import http from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validName } from '../../core/inspections.mjs'
import { controller } from '../capture/controller.mjs'
import {
  DATA_ROOT,
  SESSIONS,
  SITES,
  selectedSite,
  shared,
  workspaceMissing,
} from '../lib/paths.mjs'
import {
  SAME_SPOT_M,
  addComment,
  assignIssue,
  camAt,
  closeIssue,
  issueInRun,
  listSites,
  loadIssues,
  nearestFrame,
  spotOnRun,
  observe,
  renderReport,
  reopenIssue,
} from '../lib/site.mjs'
import { APP, codeVersion, feedbackApi, feedbackDir } from '../viewer-template/feedback-store.mjs'
import { json, sendFile } from '../viewer-template/http.mjs'
import { notReady, portable, withNav } from './report-page.mjs'
import { HERE, TEMPLATE, bodyJson, html, inside } from './respond.mjs'
import { mobileVideo, runRoutes } from './run-routes.mjs'
import { sharing } from './sharing.mjs'
import { openSite } from './site-data.mjs'
import { connection, station } from './station.mjs'
import { stillStore } from './stills.mjs'

const arg = (n) => {
  const i = process.argv.indexOf(n),
    v = i > 0 ? process.argv[i + 1] : undefined
  return v && !v.startsWith('--') ? v : undefined
}
const sites = workspaceMissing() ? [] : listSites(SESSIONS, SITES)
const SITE =
  arg('--site') ||
  process.env.R360_SITE ||
  selectedSite ||
  connection?.site ||
  (sites.length === 1 ? sites[0] : null)
if (SITE && !validName(SITE)) throw new Error('Invalid site name.')
const PORT = Number(arg('--port') || process.env.PORT || 8370)
const HOST = '127.0.0.1'

// ---------------------------------------------------------------- state
const state = openSite(SITE)
try {
  if (!workspaceMissing()) state.load(false)
} catch (e) {
  if (!shared) throw e
  console.warn('Waiting for site data:', e.message)
}
const wizard = station(SITE, state.load)

if (!shared) mkdirSync(state.id ? state.snapshots : SITES, { recursive: true })
const extract = stillStore(state.dir, (id) => state.runs.get(id))
const runRoute = runRoutes({ state, extract })

// ---------------------------------------------------------------- api
const FEEDBACK = feedbackDir(DATA_ROOT),
  CODE = codeVersion(HERE)
const share = sharing(handle, 'Robot360')
const capture = controller({
  visits: state.visits,
  active: () =>
    wizard.running()
      ? 'A workspace operation is in progress'
      : Array.from(state.runs.values()).some((r) => r.savingStops)
        ? 'Saving stop pictures'
        : null,
  shutdown: async (code) => {
    await share.close()
    server.close()
    process.exit(code)
  },
  reload: () => state.load(false),
  openResult({ session, what }) {
    if (!validName(session)) throw new Error('Choose a session first.')
    if (what === 'viewerFolder') {
      const dir = join(SESSIONS, session, 'viewer')
      if (!existsSync(dir)) throw new Error('Process the session first.')
      spawn('explorer.exe', [dir], { windowsHide: true, stdio: 'ignore' })
        .on('error', () => {})
        .unref()
      return { ok: true }
    }
    state.syncSite()
    if (!state.runs.has(session) && !shared) state.load(true)
    if (!state.runs.has(session))
      throw new Error(
        'Wait for this session to finish processing and syncing. Open its site and refresh runs.',
      )
    const path = '/run/' + encodeURIComponent(session) + '/'
    const url =
      what === 'report'
        ? path + 'session/qa/report.html'
        : what === 'site'
          ? '/?run=' +
            encodeURIComponent(session) +
            '&floor=' +
            encodeURIComponent(state.runs.get(session).R.floor)
          : path
    return { ok: true, url }
  },
})
async function api(req, res, url, visitor) {
  const p = url.pathname,
    M = req.method

  if (
    await feedbackApi(req, res, url, {
      dir: FEEDBACK,
      server: () => ({ app: 'site viewer', site: state.id, code: CODE }),
      guest: visitor?.device,
    })
  )
    return
  if (p.startsWith('/api/capture/')) {
    if (
      visitor ||
      M !== 'POST' ||
      !req.headers.origin ||
      req.headers['x-robot360-action'] !== 'capture'
    )
      return json(res, 403, { error: 'Open Wizard on the host computer.' })
    try {
      return json(
        res,
        200,
        await capture.invoke(p.slice('/api/capture/'.length), await bodyJson(req)),
      )
    } catch (e) {
      return json(res, 400, { ok: false, error: e.message })
    }
  }
  if (p === '/api/share' || p === '/api/outside') {
    if (visitor)
      return json(res, 200, { visitor: 'outside', edit: visitor.edit, urls: [], lan: false })
    const outside = p === '/api/outside'
    if (M === 'GET') return json(res, 200, outside ? share.status().outside : share.status())
    if (
      M !== 'POST' ||
      !req.headers.origin ||
      !req.headers['content-type']?.startsWith('application/json')
    )
      return json(res, 403, { error: 'Use Share on the host computer.' })
    const body = await bodyJson(req)
    if (body.action !== 'stop' && workspaceMissing())
      return json(res, 503, { error: 'Reconnect the shared folder before sharing.' })
    try {
      return json(res, 200, outside ? await share.outside(body) : await share.phone(body.action, body.edit))
    } catch (e) {
      return json(res, 400, { error: e.message })
    }
  }
  if (p === '/api/station' && M === 'GET') return json(res, 200, await wizard.status())
  if (p === '/api/station' && M === 'POST') {
    if (capture.blocked()) return json(res, 409, { error: capture.blocked() })
    try {
      return json(res, 202, wizard.start(await bodyJson(req)))
    } catch (e) {
      return json(res, 409, { error: e.message })
    }
  }
  if (p === '/api/site' && M === 'GET' && !visitor) state.syncSite()
  if (!state.site) return json(res, 404, { error: 'Connect a site in Wizard.' })
  if (p === '/api/site' && M === 'GET') {
    const view = state.siteView()
    // The QA report names folders on this computer, so a shared link gets no link to it.
    if (visitor) view.runs = view.runs.map((r) => ({ ...r, report: null }))
    return json(res, 200, view)
  }

  if (p === '/api/build' && M === 'POST') {
    state.load(true)
    return json(res, 200, state.siteView())
  }
  if (p === '/api/issues' && M === 'GET')
    return json(res, 200, state.issuesView(url.searchParams.get('floor')))
  let m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/(observe|close|reopen)$/.exec(p)
  if (m && M === 'POST') {
    const b = await bodyJson(req)
    if (!state.site.runs.some((R) => R.id === b.run))
      return json(res, 400, { error: 'unknown run' })
    const it = await state.withIssues((doc) => {
      const it = doc.items.find((x) => x.id === m[1])
      if (!it) throw Object.assign(new Error('no such issue'), { code: 404 })
      if (
        !issueInRun(
          state.site,
          it,
          state.site.runs.find((R) => R.id === b.run),
        )
      )
        throw new Error('this issue is not on that run (other floor, or raised later)')
      ;({ observe, close: closeIssue, reopen: reopenIssue })[m[2]](it, b)
      return it
    })
    return json(res, 200, { ok: true, item: it })
  }
  m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/comment$/.exec(p)
  if (m && M === 'POST') {
    const b = await bodyJson(req)
    if (b.run && !state.site.runs.some((R) => R.id === b.run))
      return json(res, 400, { error: 'unknown run' })
    const out = await state.withIssues((doc) => {
      const it = doc.items.find((x) => x.id === m[1])
      if (!it) throw Object.assign(new Error('no such issue'), { code: 404 })
      const comment = addComment(it, { run: b.run || null, by: b.by, text: b.text })
      return { comment, item: it }
    })
    return json(res, 200, { ok: true, ...out })
  }
  m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/assign$/.exec(p)
  if (m && M === 'POST') {
    const b = await bodyJson(req)
    const it = await state.withIssues((doc) => {
      const it = doc.items.find((x) => x.id === m[1])
      if (!it) throw Object.assign(new Error('no such issue'), { code: 404 })
      assignIssue(it, b)
      return it
    })
    return json(res, 200, { ok: true, item: it })
  }
  // where to look for an issue on the visit before it was found, the one that found it, and the newest one
  m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/places$/.exec(p)
  if (m && M === 'GET') {
    const places = state.issuePlaces(m[1])
    return places ? json(res, 200, places) : json(res, 404, { error: 'no such issue' })
  }
  if (p === '/api/stop-name' && M === 'POST') {
    const b = await bodyJson(req),
      F = state.site.floors.find((f) => f.id === b.floor),
      Rt = F && F.routes.find((x) => x.id === b.route),
      s = Rt && Rt.stops.find((q) => q.n === +b.stop)
    if (!s) return json(res, 404, { error: 'no such stop' })
    s.name = String(b.name || '')
      .trim()
      .slice(0, 80)
    state.saveSite()
    return json(res, 200, { ok: true })
  }
  if (p === '/api/floor-name' && M === 'POST') {
    const b = await bodyJson(req),
      F = state.site.floors.find((f) => f.id === b.floor)
    if (!F) return json(res, 404, { error: 'no such floor' })
    if (b.route) {
      const Rt = F.routes.find((x) => x.id === b.route)
      if (!Rt) return json(res, 404, { error: 'no such route' })
      Rt.name =
        String(b.name || '')
          .trim()
          .slice(0, 60) || Rt.id
    } else
      F.name =
        String(b.name || '')
          .trim()
          .slice(0, 60) || F.id
    state.saveSite()
    return json(res, 200, { ok: true })
  }
  // a run's path for the compare page's playback: per frame x cm, y cm, heading 0.1 deg, robot-forward longitude 0.1 deg
  if (p === '/api/track' && M === 'GET') {
    const r = state.runs.get(url.searchParams.get('run'))
    if (!r || !r.T) return json(res, 404, { error: 'unknown run' })
    const T = r.T,
      cam = T.camera || {}
    return json(res, 200, {
      run: r.R.id,
      fps: T.fps,
      frames: T.frames,
      rows: T.rows,
      dyaw: cam.dyaw || 0,
      mobile: mobileVideo(r) ? `run/${r.R.id}/media/pano_mobile.mp4` : null,
      video: T.video ? `run/${r.R.id}/${T.video}` : null,
    })
  }
  // same spot in other runs: nearest frame within 0.5 m of a map position (or a stop's frame). from: the run whose map
  // the position is on, when that is not the floor's own map
  if (p === '/api/spot' && M === 'GET') {
    const x = +url.searchParams.get('x'),
      y = +url.searchParams.get('y'),
      floor = url.searchParams.get('floor'),
      from = state.runs.get(url.searchParams.get('from'))?.R || null,
      max = +url.searchParams.get('max') || SAME_SPOT_M
    return json(res, 200, {
      items: state.site.runs
        .filter((R) => R.floor === floor)
        .map((R) => {
          const { T, R: here } = state.runs.get(R.id),
            at = spotOnRun(state.site, here, [x, y], from),
            nf = at ? nearestFrame(T, at[0], at[1], max) : { frame: -1, dist: null }
          return {
            run: R.id,
            frame: nf.frame,
            dist: nf.dist,
            K: nf.frame >= 0 ? +camAt(T, nf.frame).K.toFixed(2) : null,
            heading: nf.frame >= 0 ? T.rows[4 * nf.frame + 2] / 10 : null,
          }
        }),
    })
  }
  return json(res, 404, { error: 'unknown api' })
}

async function handle(req, res, visitor = null) {
  const origin = 'http://127.0.0.1:' + port
  // An older local Wizard hands off with a cross-site, top-level navigation.
  // Only HTML entry points can be entered this way. API and file checks stay strict.
  const entry =
    req.method === 'GET' &&
    req.headers['sec-fetch-mode'] === 'navigate' &&
    req.headers['sec-fetch-dest'] === 'document' &&
    /^\/(?:site\.html|compare\.html|wizard\.html|run\/[\w.-]+\/|report\/[\w.-]+)?(?:\?|$)/.test(
      req.url,
    )
  if (
    !visitor &&
    (req.headers['x-robot360-outside'] ||
      'http://' + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (!entry &&
        req.headers['sec-fetch-site'] &&
        !['none', 'same-origin'].includes(req.headers['sec-fetch-site'])))
  ) {
    res.writeHead(403)
    res.end()
    return
  }
  if (capture.closing() && !['GET', 'HEAD'].includes(req.method))
    return json(res, 503, { error: 'Restarting Robot360…' })
  res.setHeader('X-Frame-Options', 'SAMEORIGIN')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  try {
    const url = new URL(req.url, 'http://x')
    const p = decodeURIComponent(url.pathname)
    const landing = p === '/' || p === '/wizard.html' || p === '/site.html' || p === '/compare.html'
    if ((landing || !['GET', 'HEAD'].includes(req.method)) && workspaceMissing()) {
      if (!visitor && landing && req.method === 'GET' && !capture.blocked()) {
        const folder = DATA_ROOT.replaceAll('&', '&amp;')
          .replaceAll('<', '&lt;')
          .replaceAll('>', '&gt;')
        return html(
          res,
          200,
          readFileSync(join(HERE, 'reconnect.html'), 'utf8').replace('<!--folder-->', () => folder),
        )
      }
      // Keep controls for an ongoing recording or share available during a Drive interruption.
      if (
        visitor ||
        !/^\/api\/(?:capture\/(?:status|quit|restart|relaunch|whatsNew|setDataRoot|findWorkspaces|pickWorkspace|processStop|runStop|camsStop|bagStop|runStatus|camsStatus|bagStatus)|share|outside)$/.test(
          url.pathname,
        )
      )
        return json(res, 503, {
          error: 'Shared folder unavailable. Check Drive sync and reopen Wizard.',
        })
    }
    if (visitor && (p === '/feedback.js' || p.endsWith('/feedback.js'))) {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      const flags = `window.__robot360ViewOnly=${!visitor.edit};window.__robot360Guest=${visitor.feedback ? "'send'" : true};`
      return res.end(
        flags + (visitor.feedback ? readFileSync(join(TEMPLATE, 'feedback.js'), 'utf8') : ''),
      )
    }
    if (p.startsWith('/api/')) return await api(req, res, url, visitor)
    let m = /^\/run\/([^/]+)\/?(.*)$/.exec(p)
    if (m) {
      if (!p.endsWith('/') && m[2] === '') {
        res.writeHead(302, { Location: p + '/' + url.search + url.hash })
        return res.end()
      }
      return await runRoute(req, res, url, m[1], m[2])
    }
    m = /^\/report\/([^/]+?)(?:\.html)?$/.exec(p)
    if (m) {
      const run = state.runs.get(m[1])
      if (!run) return html(res, 404, 'Unknown run')
      const page = renderReport(state.site, loadIssues(state.dir), m[1], {
        evidence: state.evidence(run),
        complete: url.searchParams.has('offline'),
        qa: !visitor,
      })
      if (url.searchParams.has('offline')) {
        let report
        try {
          report = await portable(page, m[1], { state, extract })
        } catch (e) {
          return html(res, 500, notReady(m[1], e))
        }
        res.setHeader('Content-Disposition', 'attachment; filename="' + m[1] + '-report.html"')
        return html(res, 200, report)
      }
      return html(res, 200, withNav(page, m[1], state))
    }
    m = /^\/thumb\/([^/]+)\/(\d+)\.jpg$/.exec(p)
    if (m && state.runs.has(m[1])) {
      try {
        return sendFile(
          req,
          res,
          await extract(m[1], Math.min(+m[2], state.runs.get(m[1]).T.frames - 1), 480),
          'image/jpeg',
          'private, max-age=3600',
        )
      } catch (e) {
        if (res.headersSent || res.destroyed) return res.destroy()
        res.writeHead(500)
        return res.end(String(e.message))
      }
    }
    if (p === '/viewer/id')
      return json(res, 200, {
        app: APP,
        root: state.dir,
        title: state.site?.name || 'Robot360',
        integrated: true,
      })

    if (p.startsWith('/_tpl/')) {
      const f = inside(TEMPLATE, p.slice(6))
      if (!f || !/\.(js|css|png|svg)$/.test(f)) {
        res.writeHead(404)
        return res.end('not found')
      }
      return sendFile(req, res, f)
    }
    if (
      [
        '/feedback.js',
        '/feedback.css',
        '/nav.js',
        '/nav.css',
        '/qr.js',
        '/sharing.js',
        '/outside-ui.js',
      ].includes(p)
    )
      return sendFile(req, res, join(TEMPLATE, p.slice(1))) // the Feedback button, the Robot360 bar
    const rel =
        p === '/' ? (state.site?.runs.length || visitor ? 'site.html' : 'wizard.html') : p.slice(1),
      f = inside(HERE, rel)
    if (!f || f.endsWith('.mjs')) {
      res.writeHead(404)
      return res.end('not found')
    }
    return sendFile(req, res, f)
  } catch (e) {
    if (res.headersSent || res.destroyed) {
      if (process.env.R360_DEBUG) console.warn(req.url, e)
      res.destroy()
      return
    }
    return json(res, e.code === 404 ? 404 : e.code === 400 ? 400 : 500, {
      error: String(e.message || e),
    })
  }
}
const server = http.createServer((req, res) => handle(req, res))
const openUrl = (base) => {
  const u = base + 'wizard.html'
  if (process.argv.includes('--open'))
    spawn(
      process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open',
      process.platform === 'win32' ? ['url.dll,FileProtocolHandler', u] : [u],
      { windowsHide: true, detached: true, stdio: 'ignore' },
    )
      .on('error', () => console.warn('Open the address above.'))
      .unref()
}
let port = PORT
server.on('error', async (err) => {
  if (!('code' in err) || err.code !== 'EADDRINUSE') throw err
  const u = `http://127.0.0.1:${port}/`
  let same = false
  try {
    const r = await fetch(u + 'viewer/id', { signal: AbortSignal.timeout(1000), redirect: 'error' })
    if (r.ok) {
      const info = await r.json()
      same = info.app === APP && info.root === state.dir && info.integrated === true
    }
  } catch {}
  if (same) {
    console.log(`This site is already open at ${u}`)
    openUrl(u)
    setTimeout(() => process.exit(0), 1500)
    return
  }
  if (port >= PORT + 9) {
    console.log(`Ports ${PORT}-${port} are all in use.`)
    process.exit(1)
  }
  port++
  server.listen(port, HOST)
})
server.on('listening', () => {
  const u = `http://127.0.0.1:${port}/`
  console.log(`${state.site?.name || 'Robot360'}: ${u}`)
  if (state.site)
    console.log(
      `  ${state.site.runs.length} runs on ${state.site.floors.length} floor(s); data ${state.dir}`,
    )

  console.log('Close this window to stop the viewer.')
  openUrl(u)
})
server.listen(port, HOST)
