import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { atomic } from '../../core/store.mjs'
import { sourceSites } from '../../core/inspections.mjs'
import {
  HOME,
  DATA_CONF,
  DATA_ROOT,
  checkWorkspace,
  markWorkspace,
  findWorkspaces,
} from '../lib/paths.mjs'
import { actions, busyNow, INFLIGHT, mappingBusy } from './operations.mjs'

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

function entries(markdown) {
  const items = []
  let date
  for (const line of markdown.split(/\r?\n/)) {
    if (line.startsWith('## ')) date = line.slice(3).trim()
    if (date && line.startsWith('- ')) items.push({ date, text: line.slice(2).trim() })
  }
  return items
}

async function changes(since) {
  const notes = await readFile(join(root, 'WHATS_NEW.md'), 'utf8')
  const [current, archive = ''] = notes.split(/^# Original version\r?$/m)
  const items = entries(current)
  const commits = await git('log', '-30', '--format=%cs%x09%s', 'HEAD')
    .then((log) =>
      log
        .split('\n')
        .filter(Boolean)
        .map((row) => ({ date: row.slice(0, 10), text: row.slice(11) })),
    )
    .catch(() => [])
  let fresh = []
  if (/^[0-9a-f]{7,40}$/.test(since || '')) {
    const old = await git('show', `${since}:WHATS_NEW.md`).catch(() => '')
    // The first update from a build without release notes should only show the latest day.
    const seen = new Set(entries(old).map((entry) => entry.text))
    fresh = items.filter((entry) => (old ? !seen.has(entry.text) : entry.date === items[0].date))
  }
  return { ok: true, items, archive: entries(archive), commits, fresh }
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

async function pickFolder(startDir) {
  if (process.platform !== 'win32') return { ok: false, unsupported: true }
  const initial = startDir && existsSync(startDir) ? startDir.replace(/'/g, "''") : ''
  const script =
    'Add-Type -AssemblyName System.Windows.Forms; ' +
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog; ' +
    "$d.Description = 'Select the Robot360 shared workspace folder (containing sessions)'; " +
    '$d.ShowNewFolderButton = $false; ' +
    (initial ? `$d.SelectedPath = '${initial}'; ` : '') +
    '$f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; ' +
    'if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }'
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-STA', '-Command', script], {
    windowsHide: true,
    timeout: 600000,
  })
  const picked = stdout.trim()
  return picked ? { ok: true, path: picked } : { ok: false, cancelled: true }
}

export function controller({ visits, openResult, active, shutdown, reload }) {
  let closing = false
  const blocked = () => busyNow() || active()
  async function invoke(name, body) {
    if (closing) throw new Error('The workspace is closing.')
    if (mappingBusy() && ['runStart', 'bagStart', 'camsStart', 'x5', 'collect', 'copyMap', 'freshList', 'freshDelete', 'setDataRoot'].includes(name))
      throw new Error('Finish mapping before recording, collecting or switching workspaces.')
    if (name === 'whatsNew') return changes(body.since)
    if (name === 'findWorkspaces')
      return { ok: true, current: DATA_ROOT, candidates: findWorkspaces() }
    if (name === 'pickWorkspace') return pickFolder(DATA_ROOT)
    if (name === 'restart' || name === 'quit' || name === 'relaunch') {
      const reason = blocked()
      if (reason) throw new Error(reason + '. Wait until this finishes.')
      if (name === 'relaunch' && !process.env.R360_LAUNCHER)
        throw new Error('Close this terminal and reopen Robot360.cmd to switch workspace.')
      closing = true
      try {
        const reply = name === 'quit' || name === 'relaunch' ? { ok: true } : await update()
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
      const sites = await sourceSites(folder).catch((e) => {
        if (e.code === 'ENOENT') return []
        throw e
      })
      const site = sites.length === 1 ? sites[0] : null
      await mkdir(HOME, { recursive: true })
      await atomic(DATA_CONF, { root: folder, site })
      try {
        markWorkspace(folder)
      } catch {
        // Non-fatal if Drive is briefly busy; serve will mark on next start.
      }
      const canRestart = !!process.env.R360_LAUNCHER
      return {
        ok: true,
        root: folder,
        canRestart,
        out: canRestart
          ? 'Workspace saved. Click Restart now to switch.'
          : 'Workspace saved. Quit and reopen Robot360.cmd to switch.',
      }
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
