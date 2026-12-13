import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { atomic } from '../../core/store.mjs'
import { DATA_CONF, checkWorkspace } from '../lib/paths.mjs'
import { actions, busyNow, INFLIGHT } from './operations.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const exec = promisify(execFile)
const git = async (...args) =>
  (
    await exec('git', args, {
      cwd: root,
      windowsHide: true,
      timeout: 90000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    })
  ).stdout.trim()

async function changes(since) {
  const read = async (range) =>
    (await git('log', '-30', '--format=%cs%x09%s', range))
      .split('\n')
      .filter(Boolean)
      .map((row) => ({ date: row.slice(0, 10), text: row.slice(11) }))
  const items = await read('HEAD').catch(() => [])
  const fresh = /^[a-f0-9]{7,40}$/.test(since || '')
    ? await read(since + '..HEAD').catch(() => [])
    : []
  return { ok: true, items, fresh }
}

async function update() {
  if (!process.env.R360_LAUNCHER)
    throw new Error('Start this workspace with Robot360.cmd to enable Update & restart.')
  if (await git('status', '--porcelain', '--untracked-files=no'))
    throw new Error('Save your local code changes in a commit before updating.')
  const from = await git('rev-parse', 'HEAD')
  await git('pull', '--ff-only')
  const to = await git('rev-parse', 'HEAD')
  return {
    ok: true,
    from,
    out: from === to ? 'Already up to date.' : 'Updated to ' + to.slice(0, 8),
  }
}

export function controller({ visits, openResult, active, shutdown, reload }) {
  let closing = false
  const blocked = () => busyNow() || active()
  async function invoke(name, body) {
    if (closing) throw new Error('The workspace is closing.')
    if (name === 'whatsNew') return changes(body.since)
    if (name === 'restart' || name === 'quit') {
      const reason = blocked()
      if (reason) throw new Error(reason + '. Wait until this finishes.')
      closing = true
      try {
        const reply = name === 'quit' ? { ok: true } : await update()
        setTimeout(() => shutdown(name === 'quit' ? 0 : 75), 300)
        return reply
      } catch (e) {
        closing = false
        throw e
      }
    }
    if (name === 'status')
      return { ...(await actions.status()), runs: visits(), restartBlock: blocked() }
    if (name === 'openResult') return openResult(body)
    if (name === 'setDataRoot') {
      const folder = resolve(
        String(body.path || '')
          .trim()
          .replace(/^"|"$/g, ''),
      )
      checkWorkspace(folder)
      if (!body.path || !(await stat(join(folder, 'sessions'))).isDirectory())
        throw new Error('Choose the workspace containing sessions.')
      await atomic(DATA_CONF, { root: folder })
      return { ok: true, out: 'Workspace saved. Quit and reopen Robot360.cmd to switch.' }
    }
    if (!Object.hasOwn(actions, name)) throw new Error('Unknown capture action.')
    if (name === 'processStart' && active()) throw new Error(active())
    if (INFLIGHT.has(name)) throw new Error('That operation is still running.')
    INFLIGHT.set(name, 1)
    try {
      const result = await actions[name](body)
      if (name === 'editSession' && result.ok) reload()
      return result
    } finally {
      INFLIGHT.delete(name)
    }
  }
  return { invoke, blocked, closing: () => closing }
}
