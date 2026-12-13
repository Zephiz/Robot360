// The private device kit (<workspace>/Tools/Robot360_DeviceKit, outside Git) must be self-contained: it may not read
// files from the original app's checkout (for example its wizard\x5.local.json) or any other fixed folder.
// kitOutside lists the absolute paths written in the kit's source that point outside the kit's own folder. A kit that
// reads the original app's files stops working when that app changes, so the Wizard's Check shows them.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve, win32, posix } from 'node:path'

// Paths in a user's folders (C:\\Users\\..., /home/..., /Users/...): where another app's checkout or data would be.
// Fixed tool installs (C:/ffmpeg/bin, Program Files) are fine.
const ABS = /["'`]((?:[A-Za-z]:(?:\\\\|\/)Users(?:\\\\|\/)|\/(?:home|Users)\/)[^"'`\r\n]*)["'`]/gi
const norm = (p) =>
  (/^[A-Za-z]:/.test(p)
    ? win32.normalize(p.replace(/\\\\/g, '\\'))
    : posix.normalize(p)
  ).toLowerCase()

export function kitOutside(dir) {
  if (!existsSync(join(dir, 'index.mjs'))) return { kit: false, outside: [] }
  const own = norm(resolve(dir))
  const outside = []
  for (const f of readdirSync(dir)) {
    if (!/\.(mjs|js|cjs|py)$/i.test(f)) continue
    const text = readFileSync(join(dir, f), 'utf8')
    for (const m of text.matchAll(ABS)) {
      const p = norm(m[1])
      if (!p.startsWith(own)) outside.push({ file: f, path: m[1].replace(/\\\\/g, '\\') })
    }
  }
  return { kit: true, outside }
}
