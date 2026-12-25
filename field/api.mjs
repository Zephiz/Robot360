import { spawn } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  FieldError,
  location,
  catalog,
  mapTrace,
  activeMap,
  trace,
  excerpt,
  openRegular,
  roots,
} from './storage.mjs'
import { readGrid } from './plan.mjs'
import { hostAction } from './record.mjs'

export function gridReply(grid, res, send) {
  res.setHeader('X-Grid-Width', grid.width)
  res.setHeader('X-Grid-Height', grid.height)
  if (grid.step > 1) {
    res.setHeader('X-Grid-Step', grid.step)
    res.setHeader('X-Source-Height', grid.originalHeight)
  }
  if (grid.step > 1)
    res.setHeader(
      'X-Grid-Original',
      grid.originalWidth + ' x ' + grid.originalHeight + ' - full extent, reduced detail',
    )
  return send(200, grid.pixels, 'application/octet-stream')
}

export function library({
  field,
  recording,
  routes,
  sessions,
  joins,
  dirs = roots,
  command = hostAction,
}) {
  let busy = false,
    previewing = false,
    stream = null
  let report
  const inUse = () => new Set([...sessions.protectedMaps(), ...(joins?.protectedMaps() || [])])
  async function health() {
    const active = await activeMap(dirs)
    if (!active) return { active: null }
    if (active === report?.active && report.until > Date.now()) return report
    const meta = await mapTrace('maps/' + active, dirs).catch(() => null)
    report = { active, warning: meta?.warning || '', until: Date.now() + 30000 }
    return report
  }
  async function get(req, res, send, paired) {
    const query = new URL(req.url, 'https://field.invalid').searchParams
    const op = query.get('op'),
      id = query.get('id')
    const reply = (data) => (paired() ? send(200, data) : send(401, { error: 'Pair again.' }))
    if (sessions && op === 'sessions') return reply(sessions.list())
    if (sessions && op === 'sessionPreview') {
      const image = await sessions.preview(id)
      if (!paired()) return send(401, { error: 'Pair again.' })
      return send(200, image, 'image/png')
    }
    if (op === 'list') {
      try {
        const listing = await catalog(id, dirs)
        if (sessions && id === 'maps') {
          const protectedMaps = inUse()
          for (const f of listing.files)
            if (f.map && protectedMaps.has(f.name)) {
              f.mutable = false
              f.linked = true
            }
        }
        return reply(listing)
      } catch (e) {
        if (e.code === 'ENOENT' && /^[a-z]+\/Trash$/.test(id)) return reply({ files: [] })
        throw e
      }
    }
    if (op === 'trace') return reply(await trace(id, dirs))
    if (op === 'mapTrace') return reply(await mapTrace(id, dirs))
    if (op === 'health') return reply(await health())
    if (op === 'status') return reply(await recording.status())
    if (op === 'live') {
      const file = recording.live(id)
      if (Date.now() - (await stat(file)).mtimeMs > 6000)
        throw new FieldError('Waiting for camera.')
      return send(200, await readFile(file), 'image/jpeg')
    }
    const { path, s } = await location(id, dirs)
    if (!s.isFile()) throw new FieldError('Select a file.')
    if (op === 'grid' && /\.pgm$/i.test(path)) {
      if (previewing) throw new FieldError('A map is still loading. Try again shortly.')
      previewing = true
      try {
        const grid = await readGrid(path)
        if (!paired()) return send(401, { error: 'Pair again.' })
        return gridReply(grid, res, send)
      } finally {
        previewing = false
      }
    }
    if (op === 'info') {
      let text = ''
      if (/\.pcd$/i.test(path)) text = (await excerpt(path, 2048)).split(/\r?\nDATA /)[0]
      if (/\.(txt|jsonl?|ya?ml|csv)$/i.test(path)) text = await excerpt(path)
      return reply({ bytes: s.size, stamp: s.mtimeMs, text })
    }
    if (op === 'download' || (op === 'image' && /\.(jpe?g|png)$/i.test(path))) {
      const file = await openRegular(path)
      const headers = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Length': (await file.stat()).size,
        'Content-Type':
          op === 'download'
            ? 'application/octet-stream'
            : path.endsWith('.png')
              ? 'image/png'
              : 'image/jpeg',
      }
      if (op === 'download')
        headers['Content-Disposition'] = 'attachment; filename="' + basename(path) + '"'
      const input = file.createReadStream()
      res.writeHead(200, headers)
      res.on('close', () => input.destroy())
      input.on('error', () => res.destroy())
      input.pipe(res)
      return
    }
    if (op === 'play' && /\.(mkv|mp4|mov|h26[45]|avi)$/i.test(path)) {
      if (stream) throw new FieldError('Close the other video first.')
      const start = Number(query.get('start') || 0)
      if (!Number.isSafeInteger(start) || start < 0 || start > 86400)
        throw new FieldError('Invalid playback position.')
      const ff = spawn(
        'ffmpeg',
        [
          '-nostdin',
          '-loglevel',
          'error',
          '-threads',
          '1',
          '-ss',
          String(start),
          '-protocol_whitelist',
          'file,pipe',
          '-i',
          path,
          '-t',
          '60',
          '-map',
          '0:v:0',
          '-an',
          '-vf',
          'fps=12,scale=min(640\\,iw):-2',
          '-c:v',
          'libx264',
          '-threads',
          '1',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-g',
          '12',
          '-movflags',
          'frag_keyframe+empty_moov+default_base_moof',
          '-f',
          'mp4',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000 },
      )
      stream = ff
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'none',
      })
      ff.on('error', () => res.destroy())
      ff.on('close', () => {
        if (stream === ff) stream = null
      })
      res.on('close', () => {
        if (stream === ff) {
          stream = null
          ff.kill()
        }
      })
      ff.stdout.pipe(res)
      return
    }
    throw new FieldError('Unsupported preview.')
  }
  async function mutate(body, paired) {
    if (busy || body.confirmed !== true)
      throw new FieldError('Wait for the current action and confirm.')
    const { phase, version } = field.state()
    const { op, id, key, stamp } = body
    if (
      version !== body.version ||
      (op !== 'cameraStop' &&
        !(op === 'cameraStart' && phase === 'building') &&
        !['idle', 'connected', 'finished'].includes(phase))
    )
      throw new FieldError('Finish mapping or refresh the page.')
    busy = true
    try {
      if (
        sessions &&
        ['createSession', 'addSection', 'renameSection', 'unlinkSection'].includes(op)
      ) {
        if (op === 'addSection') {
          const item = (await catalog('maps', dirs)).files.find((f) => f.map && f.name === body.map)
          if (
            !item ||
            item.key !== key ||
            item.stamp !== stamp ||
            item.restriction ||
            !paired() ||
            version !== field.state().version
          )
            throw new FieldError('Choose an available original map and try again.')
        }
        return { session: op === 'createSession' ? sessions.create(body) : sessions.edit(body) }
      }
      if (['cameraStart', 'cameraStop', 'start', 'stop'].includes(op)) {
        const result = await recording.operate(op, body.choice, phase === 'building')
        return {
          message:
            op === 'start'
              ? 'Recorder started. Check that the bag grows.'
              : op === 'stop'
                ? 'Recorder stopped. Open Paths to inspect the route.'
                : result,
        }
      }
      if (!['apply', 'trash', 'restore'].includes(op)) throw new FieldError('Unknown action.')
      if (op === 'apply' && routes?.active?.())
        throw new FieldError('Stop the active run before loading another map.')
      const rec = await recording.status()
      if (rec.tracking || rec.cameras.length) throw new FieldError('Stop recording first.')
      const { group, parts, trash } = await location(id, dirs)
      if (parts.length !== 1 || trash !== (op === 'restore'))
        throw new FieldError('Select a complete item.')
      const item = (await catalog(group + (trash ? '/Trash' : ''), dirs)).files.find(
        (f) => f.id === id,
      )
      if (
        !item ||
        item.key !== key ||
        item.stamp !== stamp ||
        !paired() ||
        version !== field.state().version
      )
        throw new FieldError('Selection has changed. Refresh the list.')
      if (
        op === 'apply' ? !item.map || item.active : op === 'trash' ? !item.mutable : !item.restore
      )
        throw new FieldError('This item is protected.')
      if (op === 'trash' && item.map && joins?.protectedMaps().has(item.name))
        throw new FieldError('A joined map is made from this map, so it cannot be deleted.')
      if (op === 'trash' && item.map && sessions?.protectedMaps().has(item.name))
        throw new FieldError('Unlink this map from its mapping sessions first.')
      if (op === 'apply') {
        if (item.restriction) throw new FieldError(item.restriction)
        // A tracking jump is a warning the operator sees before confirming. Unreadable coordinates still stop here.
        await mapTrace(id, dirs)
        await readGrid((await location(id + '/occ_grid.pgm', dirs)).path)
        if (!paired() || version !== field.state().version) throw new FieldError('Session changed.')
      }
      await command(op, group, parts[0], key, String(stamp))
      return {
        message:
          op === 'apply'
            ? 'Active map verified on robot. Check the controller before moving.'
            : op === 'trash'
              ? 'Moved to Trash. You can restore it here.'
              : 'Restored.',
      }
    } finally {
      busy = false
    }
  }
  return { get, mutate, blocked: () => busy || recording.tracking?.() }
}
