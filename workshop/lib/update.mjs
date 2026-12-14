// Update & restart is a plain `git pull --ff-only`, as in the original wizard. Local edits are kept: git
// carries them over when the update does not touch those files, and refuses (changing nothing) when it would
// have to overwrite one, so only that case stops the update, with git's own list of the files.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

export const gitIn = async (cwd, ...args) =>
  (
    await exec('git', args, {
      cwd,
      windowsHide: true,
      timeout: 90000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
  ).stdout.trim()

// `running` is the commit the server started on. Sessions often commit in this same folder and push from it, so
// HEAD is already new before the pull: measuring from the running commit still reports (and lists) those changes.
export async function pullUpdate(cwd, running) {
  const g = (...args) => gitIn(cwd, ...args)
  const from = running || (await g('rev-parse', 'HEAD'))
  try {
    await g('pull', '--ff-only')
  } catch (e) {
    const out = `${e.stderr || ''}${e.stdout || ''}`.trim() || e.message
    throw new Error(`Update failed, nothing was changed and the wizard was not restarted:\n${out}`)
  }
  const to = await g('rev-parse', 'HEAD')
  return {
    ok: true,
    from,
    out: from === to ? 'Already up to date.' : 'Updated to ' + to.slice(0, 8),
  }
}
