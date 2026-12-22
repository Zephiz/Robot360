// Starts and stops the recordings that belong to one part of a run, and reports what is on disk.
// A part keeps small handles (path folder, camera start time, X5 clip). The files are looked up from
// those, so a run can still find its recordings after Field restarts.
import { readdir, readFile, stat, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { FieldError, roots } from './storage.mjs'
import { inSeveralFiles } from './x5.mjs'

const CAMERAS = ['front', 'rear']
const NAMES = { path: 'path', front: 'front camera', rear: 'rear camera', x5: 'X5' }

export function captureChoice(input) {
  return {
    path: input?.path === true,
    cameras: CAMERAS.filter((name) => input?.cameras?.includes?.(name)),
    x5: input?.x5 === true,
  }
}

export const records = (choice) => choice.path || choice.x5 || choice.cameras.length > 0

// Starts every chosen recorder at the same time. Returns what went wrong, one entry per recorder.
async function startAll(jobs) {
  const results = await Promise.allSettled(jobs.map(([, job]) => job()))
  return results.flatMap((r, i) => {
    if (r.status === 'fulfilled') return r.value || []
    const ids = jobs[i][0]
    const names = ids.map((id) => NAMES[id]).join(' and ')
    return [
      {
        id: ids[0],
        text: r.reason instanceof FieldError ? r.reason.message : `Could not start the ${names}.`,
      },
    ]
  })
}

const x5Job = (x5, handles, save, signal) => [
  ['x5'],
  async () => {
    if (!x5) throw new FieldError('The X5 is not set up on this robot.')
    try {
      const startedAt = await x5.start(() => {
        handles.x5 = { sentAt: Date.now(), startedAt: 0, stoppedAt: 0, file: '' }
        save()
      }, signal)
      if (handles.x5) handles.x5.startedAt = startedAt
    } finally {
      save()
    }
  },
]

async function stopX5(x5, handles) {
  if (!handles.x5 || handles.x5.stoppedAt) return
  if (!x5) throw new FieldError('The X5 is not set up on this robot. Check it by hand.')
  try {
    const { file, early, stoppedAt } = await x5.stop()
    Object.assign(handles.x5, { file, early: !!early, stoppedAt: stoppedAt || Date.now() })
  } catch (e) {
    throw new FieldError(`Could not confirm that the X5 stopped. ${e.message}`)
  }
}

function x5File({ x5: clip }, now) {
  const { clips, at } = now?.details || {}
  // A list from before the clip ended says nothing about it
  const listed = clips && clip.file && clip.stoppedAt && at > clip.stoppedAt
  const found = listed && clips.find((c) => c.name === clip.file)
  const several = inSeveralFiles(clip)
  return {
    kind: 'x5',
    name: clip.file || 'X5 clip',
    bytes: found?.bytes || 0,
    start: clip.startedAt || clip.sentAt,
    end: clip.stoppedAt,
    note: clip.early
      ? 'The X5 had already stopped by itself, so Field does not know the clip name. Look for it under X5 clips.'
      : several
        ? 'The X5 starts a new file every 30 minutes, and Field knows the name of only one. Look for the others under X5 clips.'
        : '',
    state: !clip.stoppedAt
      ? now?.recording
        ? 'recording'
        : 'unconfirmed'
      : !listed
        ? 'oncamera'
        : found?.bytes
          ? several
            ? 'oncamera'
            : 'oncard'
          : 'notoncard',
  }
}

function watchX5(x5, clip) {
  const now = x5?.snapshot(true)
  const battery = now?.battery == null ? '' : ` · battery ${now.battery}%`
  return {
    id: 'x5',
    since: clip.startedAt || clip.sentAt,
    ok: now?.contact ? now.recording !== false : now?.contact === null ? null : false,
    text: now?.contact
      ? (now.recording === false ? 'Stopped by itself' : 'Recording') + battery
      : now?.contact === null
        ? 'Checking…'
        : 'No contact. It may still be recording.',
  }
}

// Field answers at once and shows the progress. Both can take over a minute.
function wakeX5(x5) {
  if (!x5) throw new FieldError('The X5 is not set up on this robot.')
  x5.wake().catch(() => {})
  return x5.snapshot()
}
function readX5(x5) {
  if (!x5) throw new FieldError('The X5 is not set up on this robot.')
  x5.readDetails()
  return x5.snapshot()
}

export function fieldCapture({
  recording,
  x5 = null,
  dirs = roots,
  readyMs = 15000,
  pollMs = 1000,
}) {
  async function options(refresh) {
    const free = await statfs(dirs.cameras).then(
      (s) => s.bavail * s.bsize,
      () => null,
    )
    return { path: true, cameras: recording.configured, x5: x5?.snapshot(refresh) || null, free }
  }

  async function startPath(handles, save) {
    if ((await recording.status()).tracking)
      throw new FieldError('A path recording is already running. Stop it in Record first.')
    try {
      handles.path = { folder: await recording.operate('start') }
    } catch (e) {
      // The recorder can be running even when its start was not confirmed. Keep it so it gets closed.
      const now = await recording.status().catch(() => null)
      if (now?.tracking && now.folder) handles.path = { folder: now.folder }
      throw e
    } finally {
      save()
    }
  }

  async function startCameras(names, handles, save, signal) {
    handles.cameras = { names, epoch: await recording.startCameras(names, false) }
    save()
    const until = Date.now() + readyMs
    while (!signal.aborted) {
      const { cameras } = await recording.status()
      const waiting = names.filter((n) => !cameras.some((c) => c.name === n && c.receiving))
      if (!waiting.length) return
      if (Date.now() >= until)
        return waiting.map((id) => ({ id, text: `The ${id} camera is not sending pictures.` }))
      await delay(pollMs, null, { signal }).catch(() => {})
    }
  }

  function start(choice, handles, save, signal) {
    const { path, cameras } = choice
    return startAll([
      ...(path ? [[['path'], () => startPath(handles, save)]] : []),
      ...(cameras.length ? [[cameras, () => startCameras(cameras, handles, save, signal)]] : []),
      ...(choice.x5 ? [x5Job(x5, handles, save, signal)] : []),
    ])
  }

  async function stop(handles) {
    const results = await Promise.allSettled([
      (async () => {
        if (!handles.path) return
        const now = await recording.status()
        if (now.tracking && now.folder === handles.path.folder) await recording.operate('stop')
      })(),
      handles.cameras && recording.stopCameras(handles.cameras.epoch),
      stopX5(x5, handles),
    ])
    return results
      .filter((r) => r.status === 'rejected')
      .map((r) =>
        r.reason instanceof FieldError ? r.reason.message : 'Could not close a recording.',
      )
      .join(' ')
  }

  // What each recorder of the part is doing now. `ok` is null while that is not known yet.
  async function watch(choice, handles) {
    const now = await recording.status()
    const rows = []
    if (choice.path) {
      const ok = !!handles.path && now.tracking && now.folder === handles.path.folder
      rows.push({ id: 'path', ok, text: ok ? 'Recording' : 'Not recording', bytes: now.bytes })
    }
    for (const id of choice.cameras) {
      const ok = now.cameras.some((c) => c.name === id && c.receiving)
      rows.push({ id, ok, text: ok ? 'Recording' : 'No pictures' })
    }
    if (choice.x5)
      rows.push(handles.x5 ? watchX5(x5, handles.x5) : { id: 'x5', ok: false, text: 'Not started' })
    return rows
  }

  async function inspect(handles) {
    const files = []
    const now = await recording.status().catch(() => null)
    if (handles.path) {
      const { folder } = handles.path
      const names = await readdir(join(dirs.tracks, folder)).catch(() => null)
      let bytes = 0
      for (const name of names?.filter((n) => n.endsWith('.db3')) || [])
        bytes += await stat(join(dirs.tracks, folder, name)).then(
          (s) => s.size,
          () => 0,
        )
      files.push({
        kind: 'path',
        id: 'tracks/' + folder,
        name: folder,
        bytes,
        state:
          now?.tracking && now.folder === folder
            ? 'recording'
            : !names
              ? 'missing'
              : names.includes('metadata.yaml') && bytes
                ? 'saved'
                : 'incomplete',
      })
    }
    if (handles.cameras) {
      const names = await readdir(dirs.cameras).catch(() => [])
      const live = recording.feeds?.() || []
      for (const camera of handles.cameras.names) {
        const prefix = `${camera}_t${handles.cameras.epoch}_p`
        const active = live.some((f) => f.name === camera && f.epoch === handles.cameras.epoch)
        const found = names.filter((n) => n.startsWith(prefix) && /\.mkv(\.part)?$/.test(n)).sort()
        for (const name of found) {
          const open = name.endsWith('.part')
          const info = await stat(join(dirs.cameras, name)).catch(() => null)
          const start = Number(
            await readFile(
              join(dirs.cameras, name.replace(/\.mkv(\.part)?$/, '.start')),
              'utf8',
            ).catch(() => 0),
          )
          files.push({
            kind: 'camera',
            camera,
            id: 'cameras/' + name,
            name,
            bytes: info?.size || 0,
            // Robot clock at the first frame. Without it, the end of the file gives an estimate.
            start: start || 0,
            end: Math.round(info?.mtimeMs || 0),
            state: !open ? 'saved' : active ? 'recording' : 'incomplete',
          })
        }
        if (!found.length)
          files.push({
            kind: 'camera',
            camera,
            name: `${camera} camera`,
            bytes: 0,
            state: active ? 'recording' : 'missing',
          })
      }
    }
    if (handles.x5) files.push(x5File(handles, x5?.snapshot()))
    return files
  }
  return {
    options,
    start,
    stop,
    watch,
    inspect,
    wakeX5: () => wakeX5(x5),
    readX5: () => readX5(x5),
  }
}

// Practice mode writes nothing. The names say so.
export function practiceCapture({ fail = () => [], x5 = null } = {}) {
  const open = new Set()
  let count = 0
  return {
    async options(refresh) {
      return { path: true, cameras: CAMERAS, x5: x5?.snapshot(refresh) || null, free: null }
    },
    async start(choice, handles, save, signal) {
      const id = ++count
      const problems = fail(choice)
      const works = (name) => !problems.some((p) => p.id === name)
      const cameras = choice.cameras.filter(works)
      if (choice.path && works('path')) handles.path = { folder: 'example-path-' + id }
      if (cameras.length) handles.cameras = { names: cameras, epoch: id }
      handles.practice = id
      open.add(id)
      save()
      return [...problems, ...(await startAll(choice.x5 ? [x5Job(x5, handles, save, signal)] : []))]
    },
    wakeX5: () => wakeX5(x5),
    readX5: () => readX5(x5),
    async stop(handles) {
      open.delete(handles.practice)
      return stopX5(x5, handles).then(
        () => '',
        (e) => e.message,
      )
    },
    async watch(choice, handles) {
      const row = (id, ok) => ({ id, ok, text: ok ? 'Recording' : 'Not recording' })
      return [
        ...(choice.path ? [row('path', !!handles.path)] : []),
        ...choice.cameras.map((id) => row(id, !!handles.cameras?.names.includes(id))),
        ...(choice.x5 ? [handles.x5 ? watchX5(x5, handles.x5) : row('x5', false)] : []),
      ]
    },
    async inspect(handles) {
      const state = open.has(handles.practice) ? 'recording' : 'saved'
      return [
        ...(handles.path ? [{ kind: 'path', name: handles.path.folder, bytes: 0, state }] : []),
        ...(handles.cameras?.names || []).map((camera) => ({
          kind: 'camera',
          camera,
          name: `example-${camera}-${handles.cameras.epoch}`,
          bytes: 0,
          state,
        })),
        ...(handles.x5 ? [x5File(handles, x5?.snapshot())] : []),
      ]
    },
  }
}
