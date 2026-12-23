// File checks for the site server. A synced folder can take milliseconds for each file, and a check on the main thread
// holds up everything else the server sends, the 360 video first. These run beside it, a few at a time: Node has four
// file threads and the video needs one of them.
import { access, readFile, readdir, stat } from 'node:fs/promises'

const LIMIT = Math.max(2, (Number(process.env.UV_THREADPOOL_SIZE) || 4) - 1)
let running = 0
const waiting = []
async function gently(fn) {
  if (running >= LIMIT) await new Promise((go) => waiting.push(go))
  else running++
  try {
    return await fn()
  } finally {
    if (waiting.length) waiting.shift()()
    else running--
  }
}
const absent = (e) => {
  if (e.code === 'ENOENT') return null
  throw e
}
export const here = (file) =>
  gently(() =>
    access(file).then(
      () => true,
      () => false,
    ),
  )
export const text = (file) => gently(() => readFile(file, 'utf8'))
export const textOrNull = (file) => text(file).catch(absent)
export const list = (dir) => gently(() => readdir(dir, { withFileTypes: true }))
export const listOrNull = (dir) => list(dir).catch(absent)
export const info = (file) => gently(() => stat(file))
export const infoOrNull = (file) => info(file).catch(absent)
