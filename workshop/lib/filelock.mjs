// Two programs on this computer can change the same file: the site page saves an issue while Process or the Wizard
// rebuilds the site. Each reads the file, changes it and writes it back, so without taking turns one of them loses its
// change. The lock lies in the computer's temp folder, because a lock inside Google Drive would be copied to other PCs.
import { createHash } from 'node:crypto'
import { closeSync, mkdirSync, openSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const STALE_MS = 15000 // a change takes milliseconds: an older lock was left by a program that was ended
const held = new Set()
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const lockOf = (file) => {
  const path = resolve(file)
  const key = process.platform === 'win32' ? path.toLowerCase() : path
  return join(
    tmpdir(),
    'robot360-locks',
    createHash('sha256').update(key).digest('hex').slice(0, 24),
  )
}

// Runs `change` (not async) while no other program changes `file`. Inside another change of the same file it just runs.
export function whileLocked(file, change, waitMs = 20000) {
  const lock = lockOf(file)
  if (held.has(lock)) return change()
  mkdirSync(join(tmpdir(), 'robot360-locks'), { recursive: true })
  for (const until = Date.now() + waitMs; ; pause(20)) {
    try {
      closeSync(openSync(lock, 'wx'))
      break
    } catch (e) {
      // Windows says EPERM while the other program is just removing it
      if (!['EEXIST', 'EPERM', 'EBUSY'].includes(e.code)) throw e
      const since = statSync(lock, { throwIfNoEntry: false })?.mtimeMs
      if (since && Date.now() - since > STALE_MS) rmSync(lock, { force: true })
      else if (Date.now() > until)
        throw new Error('Another Robot360 window is saving. Try again in a moment.')
    }
  }
  held.add(lock)
  try {
    return change()
  } finally {
    held.delete(lock)
    rmSync(lock, { force: true })
  }
}
