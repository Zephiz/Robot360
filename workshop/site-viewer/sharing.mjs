import http from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { json } from '../viewer-template/http.mjs'
import { forgetGuests } from '../viewer-template/feedback-store.mjs'
import { network, outsideStatus, startOutside, stopOutside } from '../viewer-template/outside.mjs'

// Guest listeners dispatch only viewer routes. No proxy into the host's capture APIs.
// Guests may send feedback and keep their own unsent pictures. What the team sent stays on the host.
export function viewerRoute(path, method, edit) {
  if (/\\|%|[\x00-\x1f]|(?:^|\/)\.\.?(?:\/|$)/.test(path)) return false
  const read = method === 'GET' || method === 'HEAD'
  if (/^\/api\/feedback(?:\/|$)/.test(path))
    return path === '/api/feedback'
      ? method === 'POST'
      : /^\/api\/feedback\/kept(?:\/k\d+(?:\.jpg)?)?$/.test(path)
  if (!read && !edit) return false
  if (
    read &&
    (/^\/(?:|site\.html|compare\.html|(?:site|field|nav|feedback)\.css|(?:feedback|nav|run-panel|date-split|linked-timing|qr|sharing|outside-ui)\.js)$/.test(
      path,
    ) ||
      /^\/(?:_tpl\/[\w.-]+\.(?:js|css|svg|png)|report\/[\w.-]+|thumb\/[\w.-]+\/\d+\.jpg|api\/(?:site|track|spot|share))$/.test(path))
  )
    return true
  if (/^\/api\/issues(?:\/[\w-]+\/(?:observe|close|reopen|comment))?$/.test(path)) return true
  if (edit && /^\/api\/(?:stop-name|floor-name)$/.test(path)) return true
  const run = /^\/run\/[\w.-]+(?:\/(.*))?$/.exec(path)
  if (!run) return false
  const rest = run[1] || ''
  if (edit && method === 'POST' && /^api\/notes\/[\w-]{1,64}\/comment$/.test(rest)) return true
  if (/^api\/(?:notes|measurements|camera|rooms|snapshot\/[\w-]+\.jpg)$/.test(rest)) return true
  // The design model's saved position and measurements: anyone on a link can see them, only this computer changes them.
  if (/^api\/bim\/(?:align|measurements)$/.test(rest)) return read
  // Of the visit's JSON files, only the ones the viewer loads. The others are the team's own records.
  return (
    read &&
    /^(?:|index\.html|[\w.-]+\.(?:js|css|svg|png)|thumb|still(?:\/info)?|(?:data|media)\/[\w. /-]+\.(?:png|jpe?g|webp|mp4|las|bin)|data\/(?:track\.js|edges\.json|bim\/model\.json))$/.test(
      rest,
    )
  )
}

const loopback = process.env.R360_SHARE_TEST === '1'
const addresses = () =>
  loopback
    ? ['127.0.0.1']
    : Object.values(networkInterfaces())
        .flat()
        .filter((n) => n && n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.'))
        .map((n) => n.address)

export function sharing(handle, title, findAddresses = addresses) {
  let lan,
    hosts = [],
    linkTo = (_host) => '',
    lanEdit = false,
    turn = Promise.resolve(),
    urls = []
  // Unsent pictures belong to one browser on one link: people in one office can share an address.
  const mark = randomBytes(4).toString('hex')
  const wifi = `wifi-${mark}-`
  const away = `outside-${mark}-`
  const status = () => ({ lan: !!urls.length, lanEdit, urls, outside: outsideStatus() })
  const guest = (req, res, { edit, link, from, scheme }) => {
    const deny = (viewOnly = false) => {
      if (viewOnly) {
        req.resume()
        return json(res, 403, { error: 'This link is view only, so nothing was saved.' })
      }
      res.writeHead(403)
      res.end('Only the shared viewer is available here.')
    }
    let path
    try {
      path = decodeURIComponent(new URL(req.url, 'http://local').pathname)
    } catch {
      return deny()
    }
    if (!viewerRoute(path, req.method, edit))
      return deny(!edit && viewerRoute(path, req.method, true))
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (!req.headers.origin || req.headers.origin !== scheme + '://' + req.headers.host)
    )
      return deny()
    res.setHeader('X-Robots-Tag', 'noindex')
    let browser = /(?:^|;\s*)r360me=([0-9a-f]{32})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
    if (!browser) {
      browser = randomBytes(16).toString('hex')
      // Only on pages and feedback, never on a file that something on the way could store for others.
      if (/(?:\/|\.html)$|^\/api\/feedback/.test(path))
        res.setHeader(
          'Set-Cookie',
          `r360me=${browser}; Path=/; HttpOnly; SameSite=Lax${scheme === 'https' ? '; Secure' : ''}`,
        )
    }
    return handle(req, res, {
      edit,
      device: link + browser,
      network: network(from),
      via: link === wifi ? 'Wi-Fi link' : 'outside link',
    })
  }
  async function startLan(edit) {
    hosts = findAddresses()
    if (!hosts.length) throw new Error('Connect this computer to Wi-Fi and try again.')
    const key = randomBytes(18).toString('base64url')
    const cookie = 'r360guest=' + key
    let port
    const server = http.createServer((req, res) => {
      let url
      try {
        url = new URL(req.url, 'http://local')
      } catch {
        res.writeHead(400)
        return res.end()
      }
      if (!hosts.some((ip) => req.headers.host === ip + ':' + port)) {
        res.writeHead(403)
        return res.end()
      }
      if (req.method === 'GET' && url.searchParams.get('join') === key) {
        url.searchParams.delete('join')
        res.writeHead(303, {
          'Set-Cookie': cookie + '; Path=/; HttpOnly; SameSite=Lax',
          Location: url.pathname.replace(/^\/+/, '/') + url.search,
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        })
        return res.end()
      }
      if (!String(req.headers.cookie).split(/;\s*/).includes(cookie)) {
        res.writeHead(401)
        return res.end('Scan the current QR code in Robot360.')
      }
      const from = String(req.socket.remoteAddress)
      return guest(req, res, { edit, link: wifi, from, scheme: 'http' })
    })
    server.listen(0, loopback ? '127.0.0.1' : '0.0.0.0')
    await once(server, 'listening')
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw new Error('No phone sharing port available.')
    port = bound.port
    lan = server
    lanEdit = edit
    linkTo = (host) => 'http://' + host + ':' + port + '/?join=' + key
    urls = hosts.map(linkTo)
  }
  function stopLan() {
    lan?.close()
    lan?.closeAllConnections()
    if (lan) forgetGuests(wifi)
    lan = null
    lanEdit = false
    urls = []
  }
  // One change at a time. Without a choice of access, a running link is kept and a new one is view only.
  const phone = (action, edit) => {
    const done = turn.then(() => change(action, edit))
    turn = done.then(
      () => {},
      () => {},
    )
    return done
  }
  async function change(action, edit) {
    if (action === 'start') {
      // Other access means another link, so nobody holding the old one gains or keeps editing.
      if (lan && typeof edit === 'boolean' && edit !== lanEdit) stopLan()
      if (!lan) await startLan(edit === true)
      else {
        // This PC may have joined another network since. Show links that work now, with the same key.
        const now = findAddresses()
        if (now.length) {
          hosts = now
          urls = hosts.map(linkTo)
        }
      }
    } else if (action === 'stop') {
      stopLan()
    } else throw new Error('Choose start or stop.')
    return status()
  }
  async function outside({ action, password, edit }) {
    if (action === 'stop') return stopOutside()
    if (action !== 'start') throw new Error('Choose start or stop.')
    return startOutside({
      target: (req, res, canEdit) => {
        const from = String(req.headers['cf-connecting-ip'] || 'unknown')
        return guest(req, res, { edit: canEdit, link: away, from, scheme: 'https' })
      },
      title,
      password: String(password || ''),
      edit: edit === true,
      onStop: () => forgetGuests(away),
    })
  }
  return {
    status,
    phone,
    outside,
    close: async () => {
      stopOutside()
      await phone('stop')
    },
  }
}
