// Starts and stops the recordings that belong to one part of a run, and reports what is on disk.
// A part keeps small handles (path folder, camera start time). The files are looked up from those,
// so a run can still find its recordings after Field restarts.
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { FieldError, roots } from './storage.mjs'

const CAMERAS = ['front', 'rear']

export function captureChoice(input) {
  return {
    path: input?.path === true,
    cameras: CAMERAS.filter((name) => input?.cameras?.includes?.(name)),
  }
}

export function fieldCapture({ recording, dirs = roots, readyMs = 15000, pollMs = 1000 }) {
  async function options() {
    return { path: true, cameras: recording.configured }
  }

  async function start(choice, handles, save, signal) {
    if (choice.path) {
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
    if (!choice.cameras.length || signal.aborted) return
    handles.cameras = {
      names: choice.cameras,
      epoch: await recording.startCameras(choice.cameras, false),
    }
    save()
    const until = Date.now() + readyMs
    while (!signal.aborted) {
      const { cameras } = await recording.status()
      const waiting = choice.cameras.filter(
        (n) => !cameras.some((c) => c.name === n && c.receiving),
      )
      if (!waiting.length) return
      if (Date.now() >= until)
        throw new FieldError(`The ${waiting.join(' and ')} camera is not sending pictures.`)
      await delay(pollMs, null, { signal }).catch(() => {})
    }
  }

  async function stop(handles) {
    const results = await Promise.allSettled([
      (async () => {
        if (!handles.path) return
        const now = await recording.status()
        if (now.tracking && now.folder === handles.path.folder) await recording.operate('stop')
      })(),
      handles.cameras && recording.stopCameras(handles.cameras.epoch),
    ])
    return results
      .filter((r) => r.status === 'rejected')
      .map((r) =>
        r.reason instanceof FieldError ? r.reason.message : 'Could not close a recording.',
      )
      .join(' ')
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
    return files
  }
  return { options, start, stop, inspect }
}

// Practice mode writes nothing. The names say so.
export function practiceCapture({ fail = () => '' } = {}) {
  const open = new Set()
  let count = 0
  return {
    options: async () => ({ path: true, cameras: CAMERAS }),
    async start(choice, handles, save) {
      const id = ++count
      const problem = fail(choice)
      if (choice.path) handles.path = { folder: 'example-path-' + id }
      if (choice.cameras.length) handles.cameras = { names: choice.cameras, epoch: id }
      handles.practice = id
      open.add(id)
      save()
      if (problem) throw new FieldError(problem)
    },
    async stop(handles) {
      open.delete(handles.practice)
      return ''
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
      ]
    },
  }
}
