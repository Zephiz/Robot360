import { statSync } from 'node:fs'
import { join } from 'node:path'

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
