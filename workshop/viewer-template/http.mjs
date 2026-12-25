// Shipped with each standalone viewer. Callers decide access and resolve trusted files.
import { createReadStream, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { pipeline } from 'node:stream'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

// Phones and people outside read scripts, tracks and lists over a slower link, so those go to them compressed. The
// sharing servers mark their requests (overNetwork). This computer's own browser gets plain files: without a network
// between them that is faster.
const zip = promisify(gzip),
  ROOM = 50e6, // bytes of compressed files kept in memory
  AT_ONCE = 16, // more than this at the same time go out plain, so no guest can fill the memory with waiting answers
  zipped = new Map() // key -> { bytes (a promise), size }
let kept = 0,
  busy = 0
const forget = (key) => {
  kept -= zipped.get(key)?.size || 0
  zipped.delete(key)
}
async function compressed(key, read) {
  let entry = zipped.get(key)
  if (!entry) {
    entry = { bytes: Promise.resolve(read()).then((data) => zip(data)), size: 0 }
    if (key) zipped.set(key, entry)
    try {
      const { length } = await entry.bytes
      if (key && zipped.get(key) === entry) {
        entry.size = length
        kept += length
        for (const old of zipped.keys()) if (kept > ROOM && old !== key) forget(old)
      }
    } catch (e) {
      if (zipped.get(key) === entry) forget(key)
      throw e
    }
  }
  return entry.bytes
}
const canZip = (req, type, size) =>
  !!req?.overNetwork &&
  busy < AT_ONCE &&
  req.method === 'GET' &&
  size > 1000 &&
  size < 20e6 &&
  /^(?:text\/|application\/json|image\/svg)/.test(type) &&
  /\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/.test(String(req.headers['accept-encoding'] || ''))
// A compressed answer has a name of its own. A tunnel may mark the name as weak (W/).
const packed = (etag) => etag.slice(0, -1) + '-gz"'
async function sendZipped(res, code, { 'Accept-Ranges': _, ...headers }, key, read) {
  busy++
  try {
    const body = await compressed(key, read)
    if (headers.ETag) headers.ETag = packed(headers.ETag)
    res.writeHead(code, {
      ...headers,
      'Content-Encoding': 'gzip',
      Vary: 'Accept-Encoding',
      'Content-Length': body.length,
    })
    res.end(body)
  } catch {
    res.destroy()
  } finally {
    busy--
  }
}
// key: names this exact text, so that it is compressed once
export function sendText(res, code, headers, text, key = '') {
  if (canZip(res.req, headers['Content-Type'], text.length))
    return void sendZipped(res, code, headers, key, () => text)
  res.writeHead(code, headers)
  res.end(res.req?.method === 'HEAD' ? undefined : text)
}
// The name of the copy that the browser has, when it is still the right one. The answer is then 304 with that name.
export function heldCopy(req, etag) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return ''
  const has = String(req.headers['if-none-match'] || '')
    .split(',')
    .map((tag) => tag.trim().replace(/^W\//, ''))
  return [etag, packed(etag)].find((tag) => has.includes(tag)) || ''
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
  const held = useEtag && heldCopy(req, etag)
  if (held) {
    res.writeHead(304, { ...headers, ETag: held })
    return res.end()
  }
  if (canZip(req, headers['Content-Type'], size)) {
    // Size and time can miss a second save right after the first, so a file is only kept once it is a few seconds old.
    const key = useEtag && Date.now() - entry.mtimeMs > 5000 ? file + etag : ''
    return void sendZipped(res, 200, headers, key, () => readFile(file))
  }
  res.writeHead(200, { ...headers, 'Content-Length': size })
  if (req.method === 'HEAD') return res.end()
  pipeline(createReadStream(file), res, () => {})
}

export const json = (res, code, obj) => {
  sendText(
    res,
    code,
    { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    JSON.stringify(obj),
  )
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
