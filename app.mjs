import { plan, stageRaw } from './core/field.mjs'
import { SESSIONS } from './workshop/lib/paths.mjs'
import { spawn } from 'node:child_process'
import { sample } from './core/sample.mjs'
import { resolve, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { serve, message } from './server.mjs'
import { lock, inspect, ingest, archive, library, verify } from './core/store.mjs'

const [action = 'serve', input] = process.argv.slice(2)
const home = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
async function run() {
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
    for (const warning of result.warnings) console.warn(warning)
    return
  }
  if (action === 'cloud' && input) {
    const { readPcd } = await import('./workshop/lib/pcd.mjs')
    return console.log(readPcd(input, { inspectOnly: true }).qa)
  }
  if (action === 'preview' && input) return console.log((await inspect(input)).data)
  const close = await lock(home)
  if (action === 'serve') {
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
    else if (action === 'import' && input) console.log((await ingest(home, input)).id)
    else if (['archive', 'restore'].includes(action) && input)
      await archive(home, input, action === 'archive')
    else
      throw new Error(
        'Use serve, sample, plan FOLDER, stage FOLDER, cloud FILE, preview FOLDER, import FOLDER, verify ID, archive ID or restore ID.',
      )
  } finally {
    close()
  }
}
run().catch((err) => {
  console.error(message(err))
  process.exitCode = 1
})
