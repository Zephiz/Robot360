import { readFileSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { examplePlan, readPlan } from './plan.mjs'
import http from 'node:http'
import https from 'node:https'

const assets = new Map(
  [
    ['/', ['text/html', 'index.html']],
    ['/field.css', ['text/css', 'field.css']],
    ['/field.js', ['text/javascript', 'field.js']],
  ].map(([path, [type, name]]) => [path, [type, readFileSync(new URL(name, import.meta.url))]]),
)

function same(a, b) {
  if (typeof a !== 'string' || !b) return false
  const bytes = Buffer.from(a)
  return bytes.length === Buffer.byteLength(b) && timingSafeEqual(bytes, Buffer.from(b))
}

export function serveField({ field, host, port, tls, code, mapRoot }) {
  const practice = field.state().practice
  if (!practice && (!tls?.cert || !tls?.key || !code))
    throw new Error('Live mode requires TLS and pairing.')
  if (practice && host !== '127.0.0.1') throw new Error('Practice is local only.')
  let token,
    expires = 0,
    failures = 0,
    retry = 0
  const server = tls ? https.createServer(tls) : http.createServer()
  server.requestTimeout = 10000
  server.on('request', async (req, res) => {
    const authority = host + ':' + server.address().port
    const origin = (tls ? 'https://' : 'http://') + authority
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'Content-Type': type === 'application/octet-stream' ? type : type + '; charset=utf-8',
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
      if (req.headers.host !== authority || (req.headers.origin && req.headers.origin !== origin))
        return fail(403, 'Use the local Field address.')
      const asset = assets.get(req.url)
      if (asset && req.method === 'GET') return send(200, asset[1], asset[0])
      const cookie = /(?:^|; *)__Host-field=([a-f0-9]+)(?:;|$)/.exec(req.headers.cookie || '')?.[1]
      const paired = () => practice || (Date.now() < expires && same(cookie, token))
      if (req.url === '/status' && req.method === 'GET') {
        return paired() ? send(200, field.state()) : fail(401, 'Pair this device to continue.')
      }
      if (req.url === '/plan' && req.method === 'GET') {
        if (!paired()) return fail(401, 'Pair this device to continue.')
        const s = field.state()
        if (s.phase !== 'finished' || !s.result || req.headers['x-field-version'] !== s.version)
          return fail(409, 'Review the latest session.')
        try {
          const grid = practice ? examplePlan() : await readPlan(s.result, mapRoot)
          if (!paired() || field.state().version !== s.version) return fail(409, 'Session changed.')
          res.setHeader('X-Grid-Width', grid.width)
          res.setHeader('X-Grid-Height', grid.height)
          return send(200, grid.pixels, 'application/octet-stream')
        } catch {
          return fail(422, 'The saved grid could not be displayed.')
        }
      }
      if (req.method !== 'POST' || !['/pair', '/action', '/unpair'].includes(req.url))
        return fail(404, 'Unknown route.')
      if (
        req.headers.origin !== origin ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['x-field'] !== 'mapping'
      )
        return fail(403, 'Use the Field page.')
      const chunks = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 1024) return fail(413, 'Request too large.')
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString())
      if (!body || typeof body !== 'object' || Array.isArray(body))
        return fail(400, 'Invalid request.')
      if (req.url === '/pair' && !practice) {
        if (Date.now() < retry) return fail(429, 'Wait a minute before trying again.')
        if (!same(body.code, code)) {
          if (++failures >= 5) {
            retry = Date.now() + 60000
            failures = 0
          }
          return fail(401, 'Check the pairing code.')
        }
        failures = 0
        token = randomBytes(32).toString('hex')
        expires = Date.now() + 12 * 3600000
        res.setHeader(
          'Set-Cookie',
          '__Host-field=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200',
        )
        return send(200, field.state())
      }
      if (!paired()) return fail(401, 'Pair this device to continue.')
      if (req.url === '/unpair') {
        token = null
        res.setHeader(
          'Set-Cookie',
          '__Host-field=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0',
        )
        return send(200, {})
      }
      if (req.url !== '/action') return fail(404, 'Unknown route.')
      try {
        return send(200, field.act(body))
      } catch (e) {
        return fail(409, e.message)
      }
    } catch {
      return fail(400, 'Invalid request.')
    }
  })
  return server.listen(port, host)
}
