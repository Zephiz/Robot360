// Small helpers shared by the site server's handlers.
import { dirname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBody, sendText } from '../viewer-template/http.mjs'

export const HERE = dirname(fileURLToPath(import.meta.url)),
  TEMPLATE = join(HERE, '..', 'viewer-template')
export const html = (res, code, text) => {
  sendText(
    res,
    code,
    { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    text,
  )
}
export const bodyJson = async (req) =>
  JSON.parse((await readBody(req, 20e6)).toString('utf8') || '{}')
export const inside = (base, rel) => {
  const f = join(base, normalize(rel).replace(/^[\\/]+/, ''))
  return f.startsWith(base + sep) || f === base ? f : null
}
