import { runRecord } from './run-record.mjs'
import { readFileSync } from 'node:fs'
import { createAccess, createTries, same } from './access.mjs'
import { examplePlan, readGrid, readPlan } from './plan.mjs'
import { library, gridReply } from './api.mjs'
import { activeMap, FieldError, location, mapTrace, roots } from './storage.mjs'
import { createRouteRunner, PRACTICE_META } from './routes.mjs'
import { practiceCapture } from './capture.mjs'
import { practiceX5, x5Camera } from './x5.mjs'
import { clipPlayer } from './clips.mjs'
import { practiceNavClient } from './nav.mjs'
import http from 'node:http'
import https from 'node:https'

const assets = new Map(
  [
    ['/', ['text/html', 'index.html']],
    ['/field.css', ['text/css', 'field.css']],
    ['/panel.css', ['text/css', 'panel.css']],
    ['/panel-view.js', ['text/javascript', 'panel-view.js']],
    ['/route-panel.js', ['text/javascript', 'route-panel.js']],
    ['/route-api.js', ['text/javascript', 'route-api.js']],
    ['/run-view.js', ['text/javascript', 'run-view.js']],
    ['/run-time.js', ['text/javascript', 'run-time.js']],
    ['/capture-panel.js', ['text/javascript', 'capture-panel.js']],
    ['/x5-panel.js', ['text/javascript', 'x5-panel.js']],
    ['/run-panel.js', ['text/javascript', 'run-panel.js']],
    ['/watch-code.js', ['text/javascript', 'watch-code.js']],
    ['/marks.js', ['text/javascript', 'marks.js']],
    ['/stop-button.js', ['text/javascript', 'stop-button.js']],
    ['/locate.js', ['text/javascript', 'locate.js']],
    ['/route-map.js', ['text/javascript', 'route-map.js']],
    ['/panel.js', ['text/javascript', 'panel.js']],
    ['/live.css', ['text/css', 'live.css']],
    ['/live-ai.css', ['text/css', 'live-ai.css']],
    ['/live-panel.js', ['text/javascript', 'live-panel.js']],
    ['/live-ai.js', ['text/javascript', 'live-ai.js']],
    ['/live-cloud.js', ['text/javascript', 'live-cloud.js']],
    ['/field.js', ['text/javascript', 'field.js']],
  ].map(([path, [type, name]]) => [path, [type, readFileSync(new URL(name, import.meta.url))]]),
)

export function serveField({
  sessions,
  field,
  host,
  extraHosts = [],
  port,
  tls,
  code,
  mapRoot,
  recording,
  routes,
  live,
  login,
  signIns,
  dirs,
  command,
}) {
  const practice = field.state().practice
  const mapDirs = dirs || (mapRoot ? { ...roots, maps: mapRoot } : roots)
  const routeService =
    routes ||
    (practice
      ? createRouteRunner({
          practice: true,
          nav: practiceNavClient(),
          capture: practiceCapture({ x5: x5Camera(practiceX5()) }),
          field,
          dirs,
        })
      : null)
  const api =
    recording && !practice
      ? library({ field, recording, sessions, routes: routeService, dirs: mapDirs, command })
      : null
  const clips = clipPlayer({ dirs: mapDirs })
  if (!practice && (!tls?.cert || !tls?.key || (!code && !login)))
    throw new Error('Live mode requires TLS and pairing.')
  if (practice && host !== '127.0.0.1') throw new Error('Practice is local only.')
  const access = createAccess({ keep: signIns })
  const tries = createTries()
  const signingIn = new Set()
  // Several screens can ask at once. The robot is asked once for all of them.
  let reading = null
  const overview = () =>
    (reading ??= routeService.overview().finally(() => {
      reading = null
    }))
  const currentMap = (s) =>
    !practice && ['idle', 'connected', 'finished'].includes(s.phase) ? activeMap(mapDirs) : null
  // The stop that the screen offers this device now. One that is not in control cannot end a recording.
  const stopFor = (device) => {
    const r = routeService?.statusSnapshot()
    if (!r || (!r.active && !r.run.unconfirmed && !r.stray)) return ''
    if (!r.active) return 'robot'
    if ((r.launching || r.run.kind) !== 'manual') return 'route'
    const walks = r.run.unconfirmed || r.stray
    if (!practice && !access.controls(device)) return walks ? 'robot' : ''
    return walks ? 'all' : 'recording'
  }
  const status = async (device) => {
    const snapshot = field.state()
    const active = await currentMap(snapshot)
    const r = routeService?.statusSnapshot()
    return {
      ...snapshot,
      control: practice ? { mine: true } : access.view(device),
      activeMap: active,
      recording: !!(recording?.busy() || recording?.tracking?.()),
      hasLibrary: !!api,
      hasSessions: !!(api && sessions),
      hasRoutes: !!routeService,
      live: live && {
        ...{ views: live.list(), map: live.hasMap },
        ...{ ai: live.watched, aiOn: live.aiOn() },
      },
      routing: !!r?.active,
      stop: stopFor(device),
      // The robot walks, and not for a route of Field
      stray: !!r?.stray,
      routeStatus: r
        ? {
            status: r.run.status,
            manual: r.run.kind === 'manual',
            routeName: r.run.routeName,
            startedAt: r.run.startedAt,
            endedAt: r.run.endedAt,
            elapsedSec: r.run.elapsedSec,
            canContinue: r.run.canContinue,
            unconfirmed: r.run.unconfirmed || '',
            currentIndex: r.run.currentIndex,
            total: r.run.total,
            pointStatus: r.run.pointStatus,
            // Seconds since the robot last said where it is
            silent: r.active ? (r.pose?.age ?? 0) : 0,
          }
        : null,
    }
  }
  const server = tls ? https.createServer(tls) : http.createServer()
  server.requestTimeout = 10000
  server.on('request', async (req, res) => {
    const scheme = tls ? 'https://' : 'http://'
    const listenPort = server.address().port
    const allowedHosts = new Set(
      [host, ...extraHosts].filter(Boolean).map((h) => h + ':' + listenPort),
    )
    const reqHost = req.headers.host || ''
    const origin = scheme + reqHost
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type':
          type === 'application/octet-stream' || type.startsWith('image/')
            ? type
            : type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
      })
      res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body))
    }
    const fail = (status, error) => send(status, { error })
    try {
      if (!allowedHosts.has(reqHost) || (req.headers.origin && req.headers.origin !== origin))
        return fail(403, 'Use the local Field address.')
      const asset = assets.get(req.url)
      if (asset && req.method === 'GET') {
        if (req.url === '/' && login)
          return send(
            200,
            Buffer.from(asset[1].toString().replace('Pairing code', 'Robot account password')),
            asset[0],
          )
        return send(200, asset[1], asset[0])
      }
      const cookie = /(?:^|; *)__Host-field=([a-f0-9]+)(?:;|$)/.exec(req.headers.cookie || '')?.[1]
      const device = practice ? null : access.find(cookie)
      const known = practice ? null : access.known(cookie)
      const paired = () => practice || !!access.find(cookie)
      const controls = () => practice || access.controls(access.find(cookie))
      // A device whose sign-in ended still learns whether there is something to stop
      const signIn = (error = 'Pair this device to continue.') =>
        send(401, { error, ...(known ? { stop: stopFor(null) } : {}) })
      if (api && req.method === 'GET' && req.url.startsWith('/library?')) {
        if (!paired()) return signIn()
        try {
          return await api.get(req, res, send, paired)
        } catch (e) {
          return fail(
            422,
            e instanceof FieldError
              ? e.message
              : 'Cannot open this item. Check the file and permissions.',
          )
        }
      }
      if (
        routeService &&
        req.method === 'GET' &&
        (req.url === '/routes' || req.url.startsWith('/routes?'))
      ) {
        if (!paired()) return signIn()
        // The sign-in can end while the answer is being prepared
        const answer = (data) => (paired() ? send(200, data) : signIn())
        try {
          const query = new URL(req.url, 'https://field.invalid').searchParams
          const op = query.get('op') || 'overview'
          if (op === 'overview') return answer(await overview())
          if (op === 'status') {
            const info = await overview()
            return answer({
              rev: info.rev,
              activeMap: info.activeMap,
              mapWarning: info.mapWarning,
              run: info.run,
              pose: info.pose,
              active: info.active,
              saving: info.saving,
              unsaved: info.unsaved,
              recorders: info.recorders,
            })
          }
          if (op === 'start') return answer(await routeService.previewStart(query.get('id')))
          if (op === 'recorders')
            return answer({ recorders: await routeService.recorders(controls()) })
          if (op === 'x5clips') return answer(await routeService.x5Clips(controls()))
          if (op === 'runs')
            return answer({ runs: routeService.listRuns(), rev: routeService.revision() })
          if (op === 'record')
            return answer(runRecord((await routeService.runDetail(query.get('id'))).run))
          if (op === 'view') return answer(await routeService.viewRun(query.get('id')))
          if (op === 'clip')
            return answer(await clips.prepare(query.get('id'), query.get('format')))
          if (op === 'video')
            return await clips.send(query.get('id'), query.get('format'), req, res)
          if (op === 'run') return answer(await routeService.runDetail(query.get('id')))
          if (op === 'resume')
            return answer(await routeService.previewContinue(query.get('id'), controls()))
          if (op === 'sources') {
            const mapName = query.get('map') || ''
            return answer({ sources: await routeService.importSources(mapName) })
          }
          if (op === 'grid') {
            if (practice) {
              const grid = examplePlan()
              res.setHeader('X-Grid-Resolution', String(PRACTICE_META.resolution))
              res.setHeader('X-Grid-Origin', PRACTICE_META.origin.join(','))
              return gridReply(grid, res, send)
            }
            const mapName = query.get('map') || ''
            const mapId = 'maps/' + mapName
            const meta = await mapTrace(mapId, mapDirs)
            const { path } = await location(mapId + '/occ_grid.pgm', mapDirs)
            const grid = await readGrid(path)
            if (!paired()) return signIn()
            res.setHeader('X-Grid-Resolution', String(meta.resolution))
            res.setHeader('X-Grid-Origin', meta.origin.join(','))
            return gridReply(grid, res, send)
          }
          return fail(400, 'Unknown routes request.')
        } catch (e) {
          return fail(422, e instanceof FieldError ? e.message : 'Could not read route data.')
        }
      }
      // The live previews only look. They have no way to send the robot anything, so a device that watches gets them too.
      if (live && req.method === 'GET' && req.url.startsWith('/live?')) {
        if (!paired()) return signIn()
        const query = new URL(req.url, 'https://field.invalid').searchParams
        const watch = (query.get('ai') || '').split(',')
        // The page that asks, and the number of its question
        const page = (query.get('by') || '').slice(0, 40)
        const who = { device, page, no: Number(query.get('no')) || 0 }
        if (query.has('left')) {
          live.leave(query.get('left').split(','), watch, who)
          return send(200, {})
        }
        const gone = new AbortController()
        res.once('close', () => gone.abort())
        const began = performance.now()
        // How long the question waited here. What the screen measures beyond that was the way.
        const held = () => Math.round(performance.now() - began)
        try {
          const name = query.get('view')
          const picture =
            name === 'map' && live.map
              ? await live.map(query.get('map') || '', gone.signal)
              : await live.next(name, Number(query.get('after')) || 0, {
                  anyway: query.get('anyway') === '1',
                  controls: controls(),
                  watch,
                  tapped: query.get('tapped') === '1',
                  gone: gone.signal,
                  ...who,
                  guest: !practice && !!device.viewer,
                })
          if (gone.signal.aborted) return
          if (!paired()) return signIn()
          const { about, data, type, n, age, ai } = picture
          if (!about) return send(200, { ...picture, held: held() })
          // A header holds plain letters only
          const said = JSON.stringify({ ...about, n, age: Math.round(age) || 0, ai, held: held() })
          res.setHeader(
            'X-Live',
            said.replace(/[^ -~]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')),
          )
          if (type?.startsWith('image/')) return send(200, data, type)
          res.setHeader('Content-Encoding', 'deflate')
          return send(200, data, 'application/octet-stream')
        } catch (e) {
          return fail(422, e instanceof FieldError ? e.message : 'The live view does not answer.')
        }
      }
      if (req.url === '/status' && req.method === 'GET') {
        if (!paired()) return signIn()
        const snapshot = await status(device)
        return paired() ? send(200, snapshot) : signIn()
      }
      if (req.url === '/plan' && req.method === 'GET') {
        if (!paired()) return signIn()
        const s = field.state()
        const active = await currentMap(s)
        const name = active || (s.phase === 'finished' && s.result)
        if (
          !name ||
          req.headers['x-field-version'] !== s.version ||
          (req.headers['x-field-map'] || null) !== active
        )
          return fail(409, 'Map changed. Refresh the preview.')
        try {
          const grid = practice ? examplePlan() : await readPlan(name, mapDirs.maps)
          if ((await currentMap(s)) !== active || !paired() || field.state().version !== s.version)
            return fail(409, 'Map or session changed.')
          return gridReply(grid, res, send)
        } catch {
          return fail(422, 'The saved grid could not be displayed.')
        }
      }
      if (
        req.method !== 'POST' ||
        !['/pair', '/control', '/watch', '/action', '/unpair', '/library', '/routes'].includes(
          req.url,
        )
      )
        return fail(404, 'Unknown route.')
      if (
        req.headers.origin !== origin ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['x-field'] !== 'mapping'
      )
        return fail(403, 'Use the Field page.')
      const limit = req.url === '/routes' ? 32768 : 1024
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > limit) return fail(413, 'Request too large.')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString())
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return fail(400, 'Invalid request.')
      if (req.url === '/pair' && !practice) {
        // Only a device that came in with the password has its own tries
        const own = !!known && !known.viewer
        const who = own ? known.hash : req.socket.remoteAddress
        if (tries.wait(who, own)) return fail(429, 'Wait a minute before trying again.')
        if (signingIn.has(who) || (!own && signingIn.size >= 3))
          return fail(429, 'Another sign-in is being checked. Try again in a few seconds.')
        signingIn.add(who)
        const viewer = access.opensWatching(body.code)
        let ok = viewer
        try {
          if (!viewer) ok = login ? await login(body.code) : same(body.code, code)
        } finally {
          signingIn.delete(who)
        }
        if (!ok) {
          tries.failed(who, own)
          return signIn(
            login
              ? 'Check the robot account password or the watch code.'
              : 'Check the pairing code or the watch code.',
          )
        }
        if (!viewer) tries.passed(who)
        const added = access.signIn({ watch: body.watch === true, viewer, before: known })
        res.setHeader(
          'Set-Cookie',
          '__Host-field=' +
            added.token +
            '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=129600',
        )
        return send(200, await status(added.device))
      }
      // Every device that is or was signed in can stop the robot. The others lose nothing by it, and nobody has to
      // take control or type a password first.
      if (req.url === '/routes' && routeService && body.op === 'stop' && (practice || known)) {
        const inControl = controls()
        try {
          const info = await routeService.stopRoute({ inControl, age: Number(body.age) || 0 })
          return send(200, paired() ? info : { stopped: !info.run.unconfirmed && !info.stray })
        } catch (e) {
          const error = e instanceof FieldError ? e.message : 'Check robot status and refresh.'
          return send(409, { error, late: e.late, open: e.open })
        }
      }
      if (!paired()) return signIn()
      if (req.url === '/unpair') {
        // The browser keeps the cookie. It is only good for a stop now.
        const kept = !device || access.signOut(device)
        return send(200, {
          stop: stopFor(null),
          ...(!kept && {
            error:
              'This device is signed out, but the robot could not save that. If the robot restarts now, this device is signed in again.',
          }),
        })
      }
      if (req.url === '/control') {
        if (practice) return fail(404, 'Unknown route.')
        if (body.confirmed !== true) return fail(409, 'Confirm before taking control.')
        if (device.viewer)
          return fail(
            403,
            'This device came in with the watch code, so it can only watch. Unpair it and sign in to control the robot.',
          )
        const before = access.view(device).id
        if (!access.take(device, body.id))
          return fail(
            409,
            'Another device took control in the meantime. Check the screen and try again.',
          )
        if (access.view(device).id !== before) routeService?.note('Another device took control.')
        return send(200, await status(device))
      }
      if (!controls())
        return send(403, {
          error: 'This device is only watching. Take control first.',
          watching: true,
        })
      if (req.url === '/watch') {
        if (practice) return fail(404, 'Unknown route.')
        if (!['show', 'new', 'off'].includes(body.op)) return fail(400, 'Unknown request.')
        const unsaved = body.op !== 'show' && !access.setWatchCode(body.op === 'new')
        return send(200, { code: access.watchCode(), viewers: access.viewers(), unsaved })
      }
      if (req.url === '/library' && api) {
        try {
          return send(200, await api.mutate(body, controls))
        } catch (e) {
          return fail(409, e instanceof FieldError ? e.message : 'Check robot status and refresh.')
        }
      }
      if (req.url === '/routes' && routeService) {
        try {
          const { op } = body
          // Stop is never refused. The rest needs a screen that shows the run as it is now.
          if (
            ['start', 'manual', 'continue', 'clear'].includes(op) &&
            body.rev !== undefined &&
            body.rev !== routeService.revision()
          )
            return fail(
              409,
              'The run changed since this screen was opened. Check it and try again.',
            )
          if (op === 'save') return send(200, { route: routeService.saveRoute(body.route) })
          if (op === 'delete') return send(200, routeService.deleteRoute(body.id))
          if (op === 'localize') return send(200, await routeService.localize(body))
          if (op === 'ready') return send(200, routeService.ready())
          if (op === 'start' || op === 'continue') {
            routeService.usePass(body.pass, op === 'continue' && body.id)
            if (body.version && body.version !== field.state().version)
              return fail(409, 'Status changed. Refresh and review before starting.')
            const { confirmed, acceptWarning, acceptUnconfirmed, acceptOffRoute, record } = body
            const options = { confirmed, acceptWarning, acceptUnconfirmed, acceptOffRoute, record }
            return send(
              200,
              op === 'start'
                ? await routeService.startRoute(body.id, options)
                : await routeService.continueRun(body.id, options),
            )
          }
          if (op === 'manual') return send(200, await routeService.startManual(body))
          if (op === 'wakeX5') return send(200, routeService.wakeX5())
          if (op === 'readX5') return send(200, routeService.readX5())
          if (op === 'mark') return send(200, await routeService.mark(body))
          if (op === 'describeMark')
            return send(200, routeService.describeMark(body.id, body.mark, body.note))
          if (op === 'removeMark') return send(200, routeService.removeMark(body.id, body.mark))
          if (op === 'estop') return send(200, await routeService.emergencyStop())
          if (op === 'endRecording') return send(200, await routeService.endRecording())
          if (op === 'clear') return send(200, await routeService.clearHistory())
          return fail(400, 'Unknown route action.')
        } catch (e) {
          // 409 is a no. After 503 the same request can still work later, so a waiting mark is kept.
          if (e instanceof FieldError) return send(409, { error: e.message, open: e.open })
          return fail(503, 'Check robot status and refresh.')
        }
      }
      if (body.op === 'start' && (api?.blocked() || routeService?.active()))
        return fail(409, 'Finish active routes, file operations and recording first.')
      if (req.url !== '/action') return fail(404, 'Unknown route.')
      try {
        field.act(body)
        return send(200, await status(device))
      } catch (e) {
        return fail(409, e.message)
      }
    } catch {
      return fail(400, 'Invalid request.')
    }
  })
  return server.listen(port, host)
}
