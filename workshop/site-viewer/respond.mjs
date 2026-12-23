// Small helpers shared by the site server's handlers.
import { dirname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readBody } from '../viewer-template/http.mjs'

export const HERE = dirname(fileURLToPath(import.meta.url)),
  TEMPLATE = join(HERE, '..', 'viewer-template')
export const html = (res, code, text) => {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(text)
}
export const bodyJson = async (req) =>
  JSON.parse((await readBody(req, 20e6)).toString('utf8') || '{}')
// What a page says when something fails. Someone on a shared link gets our own messages only. Anything else (a missing
// file, a broken one) can name folders, so its details stay in this computer's window.
/** @param {any} error @param {any} visitor */
export const problem = (error, visitor) => {
  const text = String(error?.message || error)
  const ours = error?.constructor === Error && typeof error.code !== 'string' && !/[\\/]/.test(text)
  if (!visitor || ours) return text
  console.warn('Shared link:', text)
  return 'This is not available right now. Ask the person who shared the link.'
}
export const inside = (base, rel) => {
  const f = join(base, normalize(rel).replace(/^[\\/]+/, ''))
  return f.startsWith(base + sep) || f === base ? f : null
}
