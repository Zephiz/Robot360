import { existsSync, readFileSync, readdirSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { bringSite, scanSite, validName } from '../../core/inspections.mjs'
import { plan } from '../../core/field.mjs'
import { DATA_ROOT, SESSIONS, shared } from '../lib/paths.mjs'

const config = join(DATA_ROOT, '.connection.json')
export const connection = !shared && existsSync(config) ? JSON.parse(readFileSync(config, 'utf8')) : null

// One active operation on this station. A late cancel must never hit its successor.
export function station(site, reload) {
  let current = null,
    controller = null
  const connected = connection && connection.site === site
  const staged = () =>
    !existsSync(SESSIONS)
      ? []
      : readdirSync(SESSIONS, { withFileTypes: true })
          .filter(
            (d) =>
              d.isDirectory() &&
              validName(d.name) &&
              existsSync(join(SESSIONS, d.name, '.source.json')) &&
              !existsSync(join(SESSIONS, d.name, 'viewer/data/track.js')),
          )
          .map((d) => d.name)
  async function status() {
    const disk = statfsSync(DATA_ROOT)
    return {
      site,
      root: DATA_ROOT,
      shared,
      free: disk.bavail * disk.bsize,
      source: connected ? connection.root : null,
      staged: staged(),
      job: current,
    }
  }
  async function execute(job, signal) {
    const { action, run } = job
    if (action === 'scan') {
      job.runs = (await scanSite(connection.root, DATA_ROOT, site)).runs
    } else if (action === 'copy') {
      const result = await bringSite(
        connection.root,
        DATA_ROOT,
        site,
        (step) => {
          job.progress = step
        },
        signal,
      )
      await reload(result.added > 0)
      job.message = `${result.added} new runs copied and verified. ${result.kept} local runs preserved.`
    } else if (action === 'check') {
      const report = await plan(join(SESSIONS, run))
      job.message = `${report.files.length} files · ${(report.bytes / 1e9).toFixed(2)} GB`
      job.warnings = report.warnings
    } else {
      const proc = spawn(
        process.execPath,
        [
          fileURLToPath(new URL('../process-session.mjs', import.meta.url)),
          join(SESSIONS, run),
          '--no-wait',
          '--stitch',
          'studio',
        ],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
      )
      const log = (buf) => {
        job.log = ((job.log || '') + buf.toString()).slice(-2500)
      }
      proc.stdout.on('data', log)
      proc.stderr.on('data', log)
      await new Promise((resolve, reject) => {
        proc.on('error', reject)
        proc.on('close', (code) =>
          code === 0
            ? resolve(code)
            : reject(
                new Error(
                  code === 2
                    ? 'Finish stitching in Studio, then retry.'
                    : 'Processing stopped. Check the log and retry.',
                ),
              ),
        )
      })
      if (!existsSync(join(SESSIONS, run, 'viewer/data/track.js')))
        throw new Error('Processing did not produce a walkthrough.')
      await reload(true)
      job.message = 'Processing complete. Review the quality checks before presenting.'
    }
  }
  function start({ action, run, id }) {
    if (
      action === 'cancel' &&
      current?.id === id &&
      current?.state === 'running' &&
      current.action === 'copy'
    ) {
      controller.abort()
      return current
    }
    if (current?.state === 'running') throw new Error('An operation is already running.')
    if (
      !(['scan', 'copy'].includes(action) && connected) &&
      !(['check', 'process'].includes(action) && staged().includes(run))
    )
      throw new Error('Select a connected source or a staged capture.')
    controller = new AbortController()
    const job = { id: randomUUID(), action, run, state: 'running' }
    current = job
    execute(job, controller.signal).then(
      () => {
        job.state = 'done'
      },
      (e) => {
        job.state = e.name === 'AbortError' ? 'cancelled' : 'failed'
        job.message =
          job.state === 'cancelled' ? 'Copy paused. Retry to reuse verified data.' : e.message
      },
    )
    return job
  }
  return { status, start, running:()=>current?.state==='running' }
}
