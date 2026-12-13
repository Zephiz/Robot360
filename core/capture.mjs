import { spawn } from 'node:child_process'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { atomic } from './store.mjs'

const home = process.env.R360_HOME || join(homedir(), '.robot360')
const isWizard = (html) =>
  html.includes('<title>Robot360 capture wizard</title>') && html.includes('id="quitPill"')
const settings = (dir) => join(dir, 'capture-station.json')

async function installation(root) {
  if (!isAbsolute(root)) throw new Error('Expected an absolute path to the Capture Wizard.')
  const script = join(root, 'pipeline', 'wizard', 'server.mjs')
  const html = await readFile(join(root, 'pipeline', 'wizard', 'index.html'), 'utf8')
  if (!isWizard(html) || !(await stat(script)).isFile())
    throw new Error('Expected a Robot360 Capture Wizard installation.')
  return script
}

// This binding can only be written from the CLI, never from a site import or a browser request.
export async function linkCapture(folder, dir = home) {
  const root = await realpath(folder)
  await installation(root)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await atomic(settings(dir), { root })
}

export function captureStation({ dir = home, port = 8377 } = {}) {
  const url = `http://127.0.0.1:${port}/`
  let opening, child

  async function probe() {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(1500) })
      if (
        response.status !== 200 ||
        !response.headers.get('content-type')?.startsWith('text/html')
      ) {
        await response.body?.cancel()
        return 'blocked'
      }
      const reader = response.body.getReader()
      const chunks = []
      let bytes = 0
      while (bytes < 512 * 1024) {
        const { value, done } = await reader.read()
        if (done) return isWizard(Buffer.concat(chunks).toString()) ? 'ready' : 'blocked'
        bytes += value.length
        chunks.push(value)
      }
      await reader.cancel()
      return 'blocked'
    } catch (e) {
      return e.cause?.code === 'ECONNREFUSED' ? 'offline' : 'blocked'
    }
  }

  async function inspect(launch) {
    const state = await probe()
    if (state === 'ready') return { state, url }
    if (state === 'blocked') return { state }
    if (child) return { state: 'starting' }
    let root, script
    try {
      const config = JSON.parse(await readFile(settings(dir), 'utf8'))
      root = config.root
      script = await installation(root)
    } catch (e) {
      return { state: !root && e.code === 'ENOENT' ? 'manual' : 'invalid' }
    }
    if (!launch) return { state: 'linked' }
    // The private wizard owns its session. Closing the review window must not interrupt a capture.
    child = spawn(process.execPath, [script, '--port', String(port), '--no-open'], {
      cwd: root,
      windowsHide: true,
      stdio: 'ignore',
      detached: true,
    })
    const proc = child
    const clear = () => {
      if (child === proc) child = null
    }
    proc.once('error', clear)
    proc.once('exit', clear)
    proc.unref()
    return { state: 'starting' }
  }

  async function start() {
    const before = await inspect(true)
    if (before.state !== 'starting') return before

    const deadline = Date.now() + 12000
    while (Date.now() < deadline) {
      await delay(200)
      const state = await probe()
      if (state === 'ready') return { state, url }
      if (!child) return { state: state === 'blocked' ? 'blocked' : 'failed' }
    }
    return { state: 'timeout' }
  }
  function open() {
    opening ??= start()
      .catch(() => ({ state: 'failed' }))
      .finally(() => {
        opening = undefined
      })
    return opening
  }
  return { status: () => inspect(false), open }
}
