import { statSync } from 'node:fs'
import { join } from 'node:path'

// The start of an ffmpeg filter that turns a frame of the export like the viewer's own video. A recording of several X5
// files is stitched file by file, and each one starts facing its own way (masterParts in data/viewer.json).
export function turnPart(parts, frame, width) {
  const turn = parts?.findLast((p) => p.frame <= frame)?.turn || 0,
    px = (Math.round((turn * width) / 2) * 2) % width
  return px ? `scroll=hpos=${((width - px) / width).toFixed(9)},` : ''
}

// A synced visit can have only "thumbs (1)" or be split across both folders.
// Keep the original URL so shared viewers and existing track files work unchanged.
export function previewFile(viewer, relative) {
  const match = /^data[\\/]thumbs[\\/](\d{5,}\.jpg)$/.exec(relative)
  if (!match) return null
  for (const folder of ['thumbs', 'thumbs (1)']) {
    const file = join(viewer, 'data', folder, match[1])
    try {
      const info = statSync(file, { throwIfNoEntry: false })
      if (info?.isFile() && info.size) return file
    } catch {
      // A sync provider can temporarily make one folder unavailable.
    }
  }
  return null
}
