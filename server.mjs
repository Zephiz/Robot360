import { findings, editor } from './core/findings.mjs'
import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { archive, library, inspect, ingest } from './core/store.mjs'
import { check } from './core/track.mjs'

const assets = fileURLToPath(new URL('./web/', import.meta.url))
const mime = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  mp4: 'video/mp4',
  jpg: 'image/jpeg',
  json: 'application/json',
  svg: 'image/svg+xml',
}
async function stream(req, res, file) {
  const { size } = await stat(file)
  const headers = { 'Content-Type': mime[file.split('.').pop()], 'Accept-Ranges': 'bytes' }
  let start = 0,
    end = size - 1
  if (req.headers.range) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
    if (m) {
      start = +m[1]
      if (m[2]) end = Math.min(end, +m[2])
    }
    if (!m || end < start || start >= size)
      return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`
  }
  res.writeHead(req.headers.range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 })
  if (req.method === 'HEAD') return res.end()
  const reader = createReadStream(file, { start, end })
  res.on('close', () => reader.destroy())
  reader.on('error', () => res.destroy())
  reader.pipe(res)
}

export function message(err) {
  if (err.name === 'AbortError') return 'Stopped. Retry the same source to resume.'
  if (err.code === 'ENOENT') return 'Missing file or tool. Check the source, FFmpeg and FFprobe.'
  if (err.code === 'ENOSPC') return 'Storage full. Free space and retry.'
  if (err.code || err instanceof SyntaxError || err instanceof TypeError)
    return 'Cannot read the recording. Check permissions and metadata.'
  return err.message
}

async function folders(root) {
  const entries = await readdir(root, { withFileTypes: true })
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort()
}

async function body(req) {
  const chunks = []
  let size = 0
  for await (const part of req) {
    check((size += part.length) <= 8192, 'Request too large.')
    chunks.push(part)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export async function serve(home, inbox, port = 0) {
  let job = { phase: 'Idle' },
    abort,
    origin
  const edit = editor(home)
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    )
    const json = (value, status = 200) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    if (
      'http://' + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers['sec-fetch-site'] &&
        !['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
    )
      return json({ error: 'Local requests only.' }, 403)
    try {
      const path = req.url.split('?')[0]
      if (req.method === 'POST') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return json({ error: 'Local JSON required.' }, 403)
        const input = await body(req)
        if (path === '/api/stop') {
          abort?.abort()
          return json({ stopping: !!abort })
        }
        if (path === '/api/findings') return json(await edit(input))
        if (path === '/api/archive') {
          check(typeof input.hidden === 'boolean', 'Select archive or restore.')
          await archive(home, input.id, input.hidden)
          return json({ ok: true })
        }
        if (path === '/api/sample') {
          if (abort) return json({ error: 'Another import is active.' }, 409)
          abort = new AbortController()
          job = { phase: 'Rendering return visit', busy: true }
          try {
            const { sample } = await import('./core/sample.mjs')
            const result = await sample(home, true, abort.signal)
            job = { phase: result.archived ? 'Already archived' : 'Saved', id: result.id }
            return json(job)
          } finally {
            abort = null
            if (job.busy) job = { phase: 'Sample stopped' }
          }
        }
        if (path === '/api/import' || path === '/api/preview') {
          if (abort) return json({ error: 'Another import is active.' }, 409)
          const names = await folders(inbox)
          check(names.includes(input.name), 'Choose a folder from the inbox.')
          if (abort) return json({ error: 'Another import is active.' }, 409)
          const source = join(inbox, input.name)
          abort = new AbortController()
          const { signal } = abort
          job = { name: input.name, phase: 'Inspecting', fraction: 0, busy: true }
          try {
            if (path === '/api/preview') {
              const { data } = await inspect(source, signal)
              job = { phase: 'Preview ready' }
              return json(data)
            }
            const result = await ingest(home, source, {
              signal,
              progress: (phase, fraction) => Object.assign(job, { phase, fraction }),
            })
            job = {
              phase: result.archived
                ? 'Already archived'
                : result.duplicate
                  ? 'Already saved'
                  : 'Saved',
              id: result.id,
            }
            return json(job)
          } catch (err) {
            job = { phase: message(err), failed: true }
            throw err
          } finally {
            abort = null
          }
        }
      }
      if (['GET', 'HEAD'].includes(req.method)) {
        if (path === '/api/status') return json(job)
        if (path === '/api/library')
          return json({
            ...(await library(home)),
            inbox,
            folders: await folders(inbox),
            partial: (await readdir(home)).filter((p) => p.startsWith('.partial-')).length,
          })
        if (/^\/(?:index\.html|style\.css|app\.js|near\.js|panorama\.js|icon\.svg)?$/.test(path))
          return await stream(req, res, join(assets, path === '/' ? 'index.html' : path.slice(1)))
        if (/^\/api\/findings\/[a-f0-9]{64}$/.test(path))
          return json(await findings(home, path.split('/').pop()))
        const media =
          /^\/data\/([a-f0-9]{64})\/(capture\.json|pano\.mp4|track\.json|stops\.json|stop-\d+\.jpg)$/.exec(
            path,
          )
        if (media) return await stream(req, res, join(home, media[1], media[2]))
      }
      json({ error: 'Unknown resource.' }, 404)
    } catch (err) {
      if (!res.headersSent) json({ error: message(err) }, 400)
      else res.destroy()
    }
  })
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', () => resolve(true)),
  )
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Local TCP port required.')
  origin = 'http://127.0.0.1:' + address.port
  return { server, origin }
}
