import http from 'node:http'
import { networkInterfaces } from 'node:os'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { outsideStatus, startOutside, stopOutside } from '../viewer-template/outside.mjs'

// Guest listeners dispatch only viewer routes. No proxy into the host's capture APIs.
export function viewerRoute(path, method, edit) {
  if (/\\|%|[\x00-\x1f]|(?:^|\/)\.\.?(?:\/|$)/.test(path)) return false
  const read = method === 'GET' || method === 'HEAD'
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
  if (
    edit &&
    (/^\/api\/(?:stop-name|floor-name)$/.test(path) ||
      /^\/api\/feedback(?:\/(?:kept(?:\/k\d+(?:\.jpg)?)?|fb-[0-9a-z-]+(?:\.a[1-9]\d?)?(?:\.jpg)?))?$/.test(
        path,
      ))
  )
    return true
  const run = /^\/run\/[\w.-]+(?:\/(.*))?$/.exec(path)
  if (!run) return false
  const rest = run[1] || ''
  if (edit && method === 'POST' && /^api\/notes\/[\w-]{1,64}\/comment$/.test(rest)) return true
  if (/^api\/(?:notes|measurements|camera|rooms|snapshot\/[\w-]+\.jpg)$/.test(rest)) return true
  return (
    read &&
    /^(?:|index\.html|[\w.-]+\.(?:js|css|svg|png)|thumb|still(?:\/info)?|(?:data|media)\/[\w. /-]+\.(?:png|jpe?g|webp|json|mp4|las|bin)|data\/track\.js)$/.test(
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
    opening,
    hosts = [],
    linkTo = (_host) => '',
    urls = []
  const status = () => ({ lan: !!urls.length, urls, outside: outsideStatus() })
  const guest = (req, res, edit = false, scheme = 'https') => {
    const deny = () => {
      res.writeHead(403)
      res.end('Only the shared viewer is available here.')
    }
    let path
    try {
      path = decodeURIComponent(new URL(req.url, 'http://local').pathname)
    } catch {
      return deny()
    }
    if (!viewerRoute(path, req.method, edit)) return deny()
    if (
      !['GET', 'HEAD'].includes(req.method) &&
      (!req.headers.origin || req.headers.origin !== scheme + '://' + req.headers.host)
    )
      return deny()
    res.setHeader('X-Robots-Tag', 'noindex')
    req.overNetwork = true
    return handle(req, res, { edit })
  }
  async function startLan() {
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
      return guest(req, res, true, 'http')
    })
    server.listen(0, loopback ? '127.0.0.1' : '0.0.0.0')
    await once(server, 'listening')
    const bound = server.address()
    if (!bound || typeof bound === 'string') throw new Error('No phone sharing port available.')
    port = bound.port
    lan = server
    linkTo = (host) => 'http://' + host + ':' + port + '/?join=' + key
    urls = hosts.map(linkTo)
  }
  async function phone(action) {
    if (action === 'start') {
      if (!lan)
        await (opening ??= startLan().finally(() => {
          opening = null
        }))
      else {
        // This PC may have joined another network since. Show links that work now, with the same key.
        const now = findAddresses()
        if (now.length) {
          hosts = now
          urls = hosts.map(linkTo)
        }
      }
    } else if (action === 'stop') {
      await opening
      lan?.close()
      lan?.closeAllConnections()
      lan = null
      urls = []
    } else throw new Error('Choose start or stop.')
    return status()
  }
  async function outside({ action, password, edit }) {
    if (action === 'stop') return stopOutside()
    if (action !== 'start') throw new Error('Choose start or stop.')
    return startOutside({
      target: guest,
      title,
      password: String(password || ''),
      edit: edit === true,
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
