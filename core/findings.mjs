import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validId, atomic } from './store.mjs'
import { check } from './track.mjs'

export async function findings(home, id) {
  check(validId(id), 'Invalid run.')
  try {
    return JSON.parse(await readFile(join(home, id, 'findings.json'), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}

// A single owner serializes short read-modify-write operations, independent of video work.
export function editor(home) {
  let active = false
  return async function edit({ id, key, text, frame, yaw, pitch, done, revision }) {
    check(!active, 'Another edit is saving. Retry.')
    active = true
    try {
      const list = await findings(home, id)
      const folder = join(home, id)
      const data = JSON.parse(await readFile(join(folder, 'capture.json'), 'utf8'))
      check(typeof key === 'string' && /^[a-f0-9-]{36}$/.test(key), 'Invalid finding key.')
      const item = list.find((x) => x.key === key)
      if (revision === undefined) {
        check(
          Number.isInteger(frame) &&
            frame >= 0 &&
            frame < data.frames &&
            Number.isFinite(yaw) &&
            Number.isFinite(pitch),
          'Invalid viewpoint.',
        )
        check(
          typeof text === 'string' && text.trim() && text.length <= 1000,
          'Enter a finding of up to 1000 characters.',
        )
        if (item) {
          check(
            item.text === text && item.frame === frame && item.yaw === yaw && item.pitch === pitch,
            'Finding ID already used.',
          )
          return list
        }
        check(list.length < 1000, 'Run has reached 1000 findings.')
        list.push({
          key,
          frame,
          yaw,
          pitch,
          text,
          done: false,
          revision: 1,
          created: new Date().toISOString(),
        })
      } else {
        check(item && typeof done === 'boolean', 'Unknown finding.')
        if (item.done === done) return list
        check(revision === item.revision, 'The finding changed. Reload and review it.')
        item.done = done
        item.revision++
      }
      await atomic(join(folder, 'findings.json'), list)
      return list
    } finally {
      active = false
    }
  }
}
