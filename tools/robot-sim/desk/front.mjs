// The operator's phone. It passes the PC's browser on to Field over one of the robot's two networks and checks the
// robot's certificate on the way, so the PC needs no certificate of its own. It also serves the control page.
//   8388  Field over the office Wi-Fi: this phone, GOS, NOS
//   8389  Field over the robot's hotspot: this phone, AOS, NOS
//   8390  the control page and its /api
import { readFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'

const CA = '/tmp/field-ca.pem' // public part of the pretend certificate, copied here by sim.mjs
const PAGE = new URL('control.html', import.meta.url)
const ROUTES = { 8388: '192.168.77.10', 8389: '10.21.41.1' }
const { ROBOT_CONTROL: robot, X5_CONTROL: x5, AI_CONTROL: ai } = process.env // compose.yaml has the addresses
const BOARDS = { robot, x5, ai }
const phone = { online: true }
const open = new Set()

function field(address) {
  const site = address + ':8388'
  return (req, res) => {
    if (!phone.online) return req.socket.destroy()
    const headers = { ...req.headers, host: site }
    // Only this page's own requests become requests from the Field page.
    if (headers.origin === 'http://' + req.headers.host) headers.origin = 'https://' + site
    delete headers.referer
    let ca
    try {
      ca = readFileSync(CA)
    } catch {
      return res.writeHead(503).end('Field is not installed yet.')
    }
    const options = { host: address, port: 8388, path: req.url, method: req.method, headers, ca }
    const onward = https.request({ ...options, agent: false, timeout: 60000 }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers)
      answer.pipe(res)
    })
    onward.on('timeout', () => onward.destroy(new Error('No answer in time.')))
    onward.on('error', (e) => {
      if (res.headersSent) return res.destroy()
      res.writeHead(502, { 'Content-Type': 'text/plain' }).end('No way to the robot: ' + e.message)
    })
    res.on('close', () => onward.destroy())
    req.pipe(onward)
  }
}

async function board(name, change) {
  const body = change && JSON.stringify(change)
  // The X5 and the AI answer their state to an empty change
  const options = {
    method: body || name !== 'robot' ? 'POST' : 'GET',
    body: body || (name === 'robot' ? undefined : '{}'),
  }
  const answer = await fetch(BOARDS[name], { ...options, signal: AbortSignal.timeout(3000) })
  return { status: answer.status, value: await answer.json() }
}

async function control(req, res) {
  const send = (status, value) =>
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
  try {
    if (req.method === 'GET' && req.url === '/')
      return res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(readFileSync(PAGE))
    const name = req.url.slice('/api/'.length)
    if (req.method === 'GET' && name === 'state') {
      const [robot, x5, ai] = await Promise.all(
        ['robot', 'x5', 'ai'].map((b) =>
          board(b)
            .then((r) => r.value)
            .catch(() => null),
        ),
      )
      return send(200, { robot, x5, ai, phone })
    }
    // Another website open in the same browser must not reach this.
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return send(404, {})
    let text = ''
    for await (const chunk of req) text += chunk
    const change = JSON.parse(text)
    if (name === 'phone') {
      phone.online = change.online !== false
      if (!phone.online) for (const socket of open) socket.destroy()
      return send(200, phone)
    }
    if (!Object.hasOwn(BOARDS, name)) return send(404, {})
    const { status, value } = await board(name, change)
    return send(status, value)
  } catch (e) {
    return send(502, { error: e.message })
  }
}

for (const [port, address] of Object.entries(ROUTES)) {
  const server = http.createServer(field(address)).listen(port)
  server.on('connection', (socket) => {
    open.add(socket)
    socket.on('close', () => open.delete(socket))
  })
}
http.createServer(control).listen(8390)
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0))
