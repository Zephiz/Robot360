import { sample } from './core/sample.mjs'
import { resolve, join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { serve, message } from './server.mjs'
import { lock, inspect, ingest, archive, library } from './core/store.mjs'

const [action = 'serve', input] = process.argv.slice(2)
const home = resolve(process.env.R360_HOME || join(homedir(), '.robot360'))
async function run() {
  if (action === 'preview' && input) return console.log((await inspect(input)).data)
  const close = await lock(home)
  if (action === 'serve') {
    const inbox = resolve(process.env.R360_INBOX || join(home, 'inbox'))
    await mkdir(inbox, { recursive: true })
    if (!process.env.R360_NO_SAMPLE && !(await library(home)).captures.length) {
      console.log('Rendering a synthetic training run…')
      try {
        await sample(home)
      } catch (err) {
        console.warn(message(err))
      }
    }
    const { origin } = await serve(home, inbox)
    console.log('Open', origin, '\nInbox', inbox, '\nPress Ctrl+C to close Robot360.')
    return
  }
  try {
    if (action === 'sample') console.log((await sample(home, input === 'return')).id)
    else if (action === 'import' && input) console.log((await ingest(home, input)).id)
    else if (['archive', 'restore'].includes(action) && input)
      await archive(home, input, action === 'archive')
    else throw new Error('Use serve, preview FOLDER, import FOLDER, archive ID or restore ID.')
  } finally {
    close()
  }
}
run().catch((err) => {
  console.error(message(err))
  process.exitCode = 1
})
