// Shipped with each standalone viewer. Callers decide access and resolve trusted files.
import { createReadStream, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { pipeline } from 'node:stream'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

// Phones and people outside read scripts, tracks and lists over a slower link, so those go to them compressed.
// sharing.mjs marks their requests. This PC's own browser gets plain files, which is faster without a network.
const zip = promisify(gzip),
  zipped = new Map() // key -> compressed bytes (a promise), the last 100
const canZip = (req, type, size) =>
  !!req?.overNetwork &&
  size > 1000 &&
  /^(?:text\/|application\/json)/.test(type) &&
  /\bgzip\b/.test(req.headers['accept-encoding'] || '')
async function sendZipped(res, code, headers, key, read) {
  try {
    let bytes = key && zipped.get(key)
    if (!bytes) {
      bytes = Promise.resolve(read()).then((data) => zip(data))
      if (key) {
        bytes.catch(() => zipped.delete(key))
        zipped.set(key, bytes)
        if (zipped.size > 100) zipped.delete(zipped.keys().next().value)
      }
    }
    const body = await bytes
    res.writeHead(code, {
      ...headers,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
      'Content-Length': body.length,
    })
    res.end(body)
  } catch {
    res.destroy()
  }
}
// key: names this exact text, so that it is compressed once
export function sendText(res, code, headers, text, key) {
  if (canZip(res.req, headers['Content-Type'], text.length)) {
    void sendZipped(res, code, headers, key, () => text)
    return
  }
  res.writeHead(code, headers)
  res.end(text)
}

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
  if (req.method === 'GET' && canZip(req, headers['Content-Type'], size) && size < 2e7)
    return sendZipped(res, 200, headers, file + etag, () => readFile(file))
  res.writeHead(200, { ...headers, 'Content-Length': size })
  if (req.method === 'HEAD') return res.end()
  pipeline(createReadStream(file), res, () => {})
}

export const json = (res, code, obj) => {
  sendText(res, code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, JSON.stringify(obj))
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
