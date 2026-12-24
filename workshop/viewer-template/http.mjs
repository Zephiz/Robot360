// Shipped with each standalone viewer. Callers decide access and resolve trusted files.
import { createReadStream, statSync } from 'node:fs'
import { extname } from 'node:path'
import { pipeline } from 'node:stream'

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.las': 'application/vnd.las',
}
export function sendFile(req, res, file, type, cacheControl, useEtag = true) {
  let entry
  try {
    entry = statSync(file)
    if (!entry.isFile()) throw new Error()
  } catch {
    res.writeHead(404)
    return res.end('not found')
  }
  const size = entry.size
  const etag = `"${size.toString(36)}-${Math.trunc(entry.mtimeMs).toString(36)}"`
  const headers = {
    'Content-Type': type || TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl || 'no-cache',
  }
  if (useEtag) headers.ETag = etag
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]),
      end = m[1] && m[2] ? Number(m[2]) : size - 1
    if (start < 0) start = 0
    if (end >= size) end = size - 1
    if (start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` })
      return res.end()
    }
    res.writeHead(206, {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
    })
    if (req.method === 'HEAD') return res.end()
    return pipeline(createReadStream(file, { start, end }), res, () => {})
  }
  if (
    useEtag &&
    req.headers['if-none-match'] === etag &&
    (req.method === 'GET' || req.method === 'HEAD')
  ) {
    res.writeHead(304, headers)
    return res.end()
  }
  res.writeHead(200, { ...headers, 'Content-Length': size })
  if (req.method === 'HEAD' || !size) return res.end()
  // Never more than announced: a file that grows meanwhile would spill into the next answer on this connection.
  pipeline(createReadStream(file, { end: size - 1 }), res, () => {})
}

export const json = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(obj))
}

export function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let n = 0
    req.on('data', (c) => {
      n += c.length
      if (n > limit) {
        reject(new Error('too large'))
        req.destroy()
      } else chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}
