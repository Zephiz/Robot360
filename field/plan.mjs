import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { MAPS } from '../workshop/capture/mapping.mjs'

const invalid = () => new Error('Unsupported or incomplete PGM')
const maxSide = 2048
const maxBytes = 4 * 1024 ** 3

// After the max value there is exactly one separator. The first binary pixel
// can itself be whitespace or '#'.
function gridHeader(data, size) {
  const header = data.subarray(0, 4096).toString('latin1')
  const tokens = /(?:[ \t\r\n]|#[^\n]*\n)*([^\s#]+)/y
  const next = () => {
    const token = tokens.exec(header)
    if (!token) throw invalid()
    return token[1]
  }
  if (next() !== 'P5') throw invalid()
  const dimension = () => {
    const n = next()
    if (!/^[1-9]\d{0,5}$/.test(n)) throw invalid()
    return Number(n)
  }
  const width = dimension(),
    height = dimension()
  if (next() !== '255') throw invalid()
  const end = tokens.lastIndex
  const offset = end + (header.startsWith('\r\n', end) && size - end === width * height + 2 ? 2 : 1)
  if (
    !/[ \r\n\t]/.test(header.charAt(end)) ||
    size - offset !== width * height ||
    width * height > maxBytes
  )
    throw invalid()
  return { width, height, offset }
}

export function parseGrid(data) {
  const { width, height, offset } = gridHeader(data, data.length)
  return { width, height, pixels: data.subarray(offset) }
}

async function readBlock(file, buffer, bytes, offset) {
  for (let used = 0; used < bytes;) {
    const { bytesRead } = await file.read(buffer, used, bytes - used, offset + used)
    if (!bytesRead) throw invalid()
    used += bytesRead
  }
}

// Scan strips rather than allocating a full-size phone canvas or a second raw map.
// Keep thin dark walls visible. A free cell takes precedence over unknown space.
let last
export async function readGrid(path) {
  const info = await lstat(path)
  if (!info.isFile()) throw invalid()
  const key = [path, info.dev, info.ino, info.size, info.ctimeMs].join(':')
  if (last?.key === key) return last.task
  const task = decodeGrid(path)
  last = { key, task }
  try {
    return await task
  } catch (err) {
    if (last?.task === task) last = null
    throw err
  }
}
async function decodeGrid(path) {
  if (!(await lstat(path)).isFile()) throw invalid()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = await file.stat()
    if (!s.isFile() || s.size > maxBytes + 4096) throw invalid()
    const head = Buffer.alloc(Math.min(4096, s.size))
    await readBlock(file, head, head.length, 0)
    const { width: w, height: h, offset } = gridHeader(head, s.size)
    const step = Math.ceil(Math.max(w, h) / maxSide)
    const width = Math.ceil(w / step),
      height = Math.ceil(h / step)
    const pixels = Buffer.alloc(width * height, 128)
    if (step === 1) await readBlock(file, pixels, pixels.length, offset)
    else {
      const rows = Math.max(1, Math.floor(1048576 / w))
      const block = Buffer.alloc(rows * w)
      for (let y = 0; y < h; y += rows) {
        const n = Math.min(rows, h - y)
        await readBlock(file, block, n * w, offset + y * w)
        for (let j = 0; j < n; j++) {
          let to = Math.floor((y + j) / step) * width
          for (let x = 0; x < w; x += step, to++) {
            if (pixels[to] === 0) continue
            const stop = j * w + Math.min(x + step, w)
            for (let i = j * w + x; i < stop; i++) {
              if (block[i] < 128) {
                pixels[to] = 0
                break
              }
              if (block[i] > 128) pixels[to] = 255
            }
          }
        }
      }
    }
    const after = await file.stat()
    if (after.size !== s.size || after.mtimeMs !== s.mtimeMs) throw invalid()
    return { width, height, pixels, originalWidth: w, originalHeight: h, step }
  } finally {
    await file.close()
  }
}

export async function readPlan(name, root = MAPS) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-][.a-zA-Z0-9_-]*$/.test(name)) throw invalid()
  const folder = join(root, name)
  if (!(await lstat(folder)).isDirectory()) throw invalid()
  return readGrid(join(folder, 'occ_grid.pgm'))
}

// A synthetic grid keeps practice independent of site files and robot access.
export function examplePlan() {
  const width = 168,
    height = 116
  const pixels = Buffer.alloc(width * height, 128)
  function rect(x, y, w, h, value = 0) {
    for (let row = y; row < y + h; row++) {
      const i = row * width + x
      pixels.fill(value, i, i + w)
    }
  }
  rect(8, 8, 152, 100)
  rect(10, 10, 148, 96, 255)
  rect(8, 8, 46, 27, 128)
  rect(52, 8, 2, 27)
  rect(8, 33, 46, 2)
  rect(52, 34, 2, 11)
  rect(52, 55, 2, 17)
  rect(52, 72, 28, 2)
  rect(90, 72, 28, 2)
  rect(116, 8, 2, 34)
  rect(116, 52, 2, 37)
  rect(116, 99, 2, 8)
  rect(118, 63, 22, 2)
  rect(150, 63, 8, 2)
  rect(83, 8, 2, 25)
  rect(84, 33, 16, 2)
  rect(110, 33, 7, 2)
  rect(25, 60, 7, 7)
  rect(25, 88, 7, 7)
  rect(77, 51, 6, 6)
  return { width, height, pixels }
}
