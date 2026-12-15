import { plan, stageRaw } from './core/field.mjs'
import { sourceSites, bringSite } from './core/inspections.mjs'
import {
  SESSIONS,
  DATA_ROOT,
  DATA_CONF,
  checkWorkspace,
  markWorkspace,
  shared,
  workspaceMissing,
} from './workshop/lib/paths.mjs'
import { spawn } from 'node:child_process'
import { sample } from './core/sample.mjs'
import { resolve, join } from 'node:path'
import { mkdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { serve, message } from './server.mjs'
import { atomic, lock, inspect, ingest, archive, library, verify } from './core/store.mjs'

async function relaunchWithSqlite() {
  try {
    await import('node:sqlite')
    return false
  } catch {
    if (process.execArgv.includes('--experimental-sqlite')) return false
    const child = spawn(
      process.execPath,
      ['--experimental-sqlite', '--no-warnings', ...process.execArgv, ...process.argv.slice(1)],
      { stdio: 'inherit' },
    )
    await new Promise((done, fail) => {
      child.on('error', fail)
      child.on('exit', (code, sig) => {
        process.exitCode = code ?? (sig ? 1 : 0)
        done(undefined)
      })
    })
    return true
  }
}

const [action = 'serve', input] = process.argv.slice(2)
const home = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
async function run() {
  if (action === 'workspace' && input) {
    const root = resolve(input)
    checkWorkspace(root)
    if (!(await stat(join(root, 'sessions'))).isDirectory())
      throw new Error('Choose the data folder containing sessions.')
    const sites = await sourceSites(root).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    const site = process.argv[4] || (sites.length === 1 ? sites[0] : null)
    if ((site && !sites.includes(site)) || (!site && sites.length > 1))
      throw new Error('Choose a site after the folder. Available sites: ' + sites.join(', '))
    await mkdir(home, { recursive: true })
    await atomic(DATA_CONF, { root, site })
    markWorkspace(root)
    console.log('Shared workspace selected. Site edits and feedback will use this folder.')
    return
  }
  if (action === 'plan' && input) return console.log(await plan(input))
  if (action === 'stage' && input) {
    let last = -1
    const result = await stageRaw(input, SESSIONS, (done, total) => {
      const percent = Math.floor((done / total) * 100)
      if (percent > last) {
        last = percent
        console.log('Copying', percent + '%')
      }
    })
    console.log(result.duplicate ? 'Already staged' : 'Verified copy', result.target)
    const { hashMs, copyMs, verifyMs, totalMs, reusedBytes, writtenBytes } = result.timing
    console.log('Stage timing (ms)', {
      hash: Math.round(hashMs), copy: Math.round(copyMs), verify: Math.round(verifyMs),
      total: Math.round(totalMs), reusedBytes, writtenBytes,
      writtenMBps: copyMs > 0 ? +(writtenBytes / copyMs / 1000).toFixed(1) : null,
    })
    for (const warning of result.warnings) console.warn(warning)
    return
  }
  if (action === 'cloud' && input) {
    const { readPcd } = await import('./workshop/lib/pcd.mjs')
    return console.log(readPcd(input, { inspectOnly: true }).qa)
  }
  if (action === 'preview' && input) return console.log((await inspect(input)).data)
  if (action === 'connect' && input) {
    const root = resolve(input)
    const sites = await sourceSites(root)
    const site = process.argv[4] || (sites.length === 1 ? sites[0] : null)
    if (!site || !sites.includes(site))
      throw new Error('Choose a site after the folder. Available sites: ' + sites.join(', '))
    let last = -1
    const result = await bringSite(root, DATA_ROOT, site, ({ done, total }) => {
      const percent = Math.floor((done * 100) / total)
      if (percent >= last + 10) {
        console.log('Copying inspections', percent + '%')
        last = percent
      }
    })
    await atomic(join(DATA_ROOT, '.connection.json'), { root, site })
    console.log('Connected', result, DATA_ROOT)
    return
  }
  if (action === 'serve') {
    // Mark the shared workspace as this app's (once), so the original app refuses it.
    if (shared && !workspaceMissing())
      try {
        markWorkspace(DATA_ROOT)
      } catch (err) {
        console.warn('Could not mark the workspace:', message(err))
      }
    await import('./workshop/site-viewer/serve.mjs')
    return
  }
  if (await relaunchWithSqlite()) return
  const close = await lock(home)
  if (action === 'review') {
    const inbox = resolve(process.env.R360_INBOX || SESSIONS)
    await mkdir(inbox, { recursive: true })
    if (!process.env.R360_NO_SAMPLE && !(await library(home)).captures.length) {
      console.log('Rendering a synthetic training run…')
      try {
        await sample(home)
      } catch (err) {
        console.warn(message(err))
      }
    }
    const { origin, server } = await serve(home, inbox)
    server.once('close', close)
    if (input === '--open' && process.platform === 'win32') {
      spawn('rundll32.exe', ['url.dll,FileProtocolHandler', origin], {
        windowsHide: true,
        stdio: 'ignore',
      }).on('error', () => console.warn('Open the address manually.'))
    }
    console.log('Open', origin, '\nInbox', inbox, '\nPress Ctrl+C to close Robot360.')
    return
  }
  try {
    if (action === 'verify' && input) console.log('Verified', (await verify(home, input)).id)
    else if (action === 'sample') console.log((await sample(home, input === 'return')).id)
    else if (action === 'import' && input) {
      const start = performance.now()
      console.log((await ingest(home, input)).id)
      console.error('Import time (ms)', Math.round(performance.now() - start))
    }
    else if (['archive', 'restore'].includes(action) && input)
      await archive(home, input, action === 'archive')
    else
      throw new Error(
        'Use serve, workspace DATA_FOLDER [SITE], connect DATA_FOLDER [SITE], review, sample, plan FOLDER, stage FOLDER, cloud FILE, preview FOLDER, import FOLDER, verify ID, archive ID or restore ID.',
      )
  } finally {
    close()
  }
}
run().catch((err) => {
  console.error(message(err))
  process.exitCode = 1
})
