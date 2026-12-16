import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { MAPS } from '../workshop/capture/mapping.mjs'

const maxBytes = 4 * 1024 * 1024
const invalid = () => new Error('Unsupported floor plan')

// The robot writes binary P5. The first pixel can itself be whitespace or '#'.
export function parseGrid(data) {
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
    if (!/^[1-9]\d{0,3}$/.test(n) || Number(n) > 8192) throw invalid()
    return Number(n)
  }
  const width = dimension(),
    height = dimension()
  if (next() !== '255') throw invalid()
  const offset = tokens.lastIndex
  const separator = /^(?:\r\n|[ \r\n\t])/.exec(header.slice(offset))
  if (!separator || width * height > maxBytes) throw invalid()
  const pixels = data.subarray(offset + separator[0].length)
  if (pixels.length !== width * height) throw invalid()
  return { width, height, pixels }
}

export async function readPlan(name, root = MAPS) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-][.a-zA-Z0-9_-]*$/.test(name)) throw invalid()
  const folder = join(root, name)
  if (!(await lstat(folder)).isDirectory()) throw invalid()
  const path = join(folder, 'occ_grid.pgm')
  if (!(await lstat(path)).isFile()) throw invalid()
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes + 4096) throw invalid()
    const bytes = Buffer.alloc(stat.size + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used !== stat.size) throw invalid()
    return parseGrid(bytes.subarray(0, used))
  } finally {
    await file.close()
  }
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
