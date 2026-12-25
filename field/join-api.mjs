// What a screen can read about joined maps. Watching devices may read all of it.
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { gridReply } from './api.mjs'
import { readGrid } from './plan.mjs'
import { FieldError } from './storage.mjs'

async function gridPlace(path) {
  const yaml = await readFile(path, 'utf8')
  const resolution = Number(/resolution:\s*([\d.eE+-]+)/.exec(yaml)?.[1])
  const origin = /origin:\s*\[([^\]]+)\]/.exec(yaml)?.[1].split(',').slice(0, 2).map(Number)
  if (!(resolution > 0) || origin?.length !== 2 || !origin.every(Number.isFinite))
    throw new FieldError('Missing map coordinates.')
  return { resolution, origin }
}

export async function readJoins(joins, req, res, send) {
  const query = new URL(req.url, 'https://field.invalid').searchParams
  const op = query.get('op'),
    session = query.get('session'),
    version = Number(query.get('version'))
  if (op === 'view') return send(200, joins.view(session))
  if (op === 'grid') {
    const { resolution, origin } = await gridPlace(joins.file(session, version, 'occ_grid.yaml'))
    const grid = await readGrid(joins.file(session, version, 'occ_grid.pgm'))
    res.setHeader('X-Grid-Resolution', String(resolution))
    res.setHeader('X-Grid-Origin', origin.join(','))
    return gridReply(grid, res, send)
  }
  if (op === 'cloud') {
    const path = joins.file(session, version, 'stitched.pcd')
    const { size } = await stat(path)
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': size,
      'Content-Disposition': `attachment; filename="joined-map-version-${version}.pcd"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    return pipeline(createReadStream(path), res).catch(() => {})
  }
  throw new FieldError('Unknown request.')
}
