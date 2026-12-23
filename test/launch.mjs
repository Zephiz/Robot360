// The two things every browser check starts: a browser, and one of the servers on a made-up workspace.
import { chromium } from 'playwright'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import assert from 'node:assert/strict'

// BROWSER_PATH: a Chromium binary to use instead of an installed Chrome or Edge (a cloud container)
export const launchBrowser = () =>
  chromium.launch({
    ...(process.env.BROWSER_PATH
      ? { executablePath: process.env.BROWSER_PATH }
      : {
          channel:
            process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome'),
        }),
    args: ['--enable-unsafe-swiftshader'],
  })

// Runs file (app.mjs or a viewer's serve.mjs) on root and home, then stops it when run() has finished.
export async function withServer({ root, home }, file, args, run, env = {}) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')
  const child = spawn(
    process.execPath,
    [file, ...(file === 'app.mjs' ? ['serve'] : []), '--port', String(port), ...args],
    {
      env: {
        ...process.env,
        R360_PROJECT: root,
        R360_HOME: home,
        R360_FEEDBACK: join(root, 'feedback'),
        R360_OFFLINE: '1',
        R360_SHARE_TEST: '1',
        ...env,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const exited = once(child, 'exit')
  try {
    let log = ''
    // Keep draining terminal output after startup. Closing the pipe breaks the next collection log.
    for await (const b of child.stdout.iterator({ destroyOnReturn: false })) {
      log += b.toString()
      if (log.includes('http://127.0.0.1:' + port)) break
    }
    assert.ok(log.includes('http://127.0.0.1:' + port), log)
    child.stdout.on('data', (chunk) => {
      log = (log + chunk).slice(-32768)
    })
    await run('http://127.0.0.1:' + port, () => log)
  } finally {
    child.kill()
    await exited
  }
}
