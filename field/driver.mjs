import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { inventory, proof } from '../workshop/capture/mapping.mjs'

const start = /^SU drmap mapping -n ([a-z0-9]+(?:-[a-z0-9]+)+)$/
const stop = 'SU drmap stop_mapping'

// Only the Wizard's two constant read-only scripts can reach the shell.
// Mapping commands always use an absolute executable and separate arguments.
export function localDriver(binary) {
  return async (script, { onOutput, timeoutMs = 30000 } = {}) => {
    const prefix = start.exec(script)?.[1]
    let file, args
    if (script === inventory || script === proof) {
      file = '/bin/sh'
      args = ['-c', script]
    } else if (prefix || script === stop) {
      file = '/usr/bin/sudo'
      args = ['-n', '--', binary, ...(prefix ? ['mapping', '-n', prefix] : ['stop_mapping'])]
    } else throw new Error('Unknown operation')
    return new Promise((resolve, reject) => {
      const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs })
      let out = '',
        truncated = false
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8')
        stream.on('data', (chunk) => {
          out += chunk
          if (out.length > 65536) {
            truncated = true
            out = out.slice(-65536)
          }
          onOutput?.(out)
        })
      }
      child.once('error', reject)
      child.once('close', (code) => {
        // A partial inventory could make an old map look new. An unexpected
        // exit of the long-running start command also needs human review.
        const unknown = prefix || (truncated && script === inventory)
        resolve({ code: unknown ? 255 : (code ?? 255), out })
      })
    })
  }
}

// This path never opens a socket to a robot, spawns a command or writes a map.
export function practiceDriver() {
  let name, finish
  return async (script, opts) => {
    if (script === inventory) return { code: 0, out: 'active\n' }
    if (script === proof) return { code: 0, out: 'ACTIVE=' + name + '\n1 1\n2 2\n3 3\n' }
    if (script === stop) {
      await delay(500)
      finish?.({ code: 0, out: '' })
      return { code: 0, out: '' }
    }
    const match = start.exec(script)
    if (!match) throw new Error('Unexpected practice action')
    name = match[1] + '-practice'
    await delay(700)
    opts.onOutput('Building map\n')
    return new Promise((resolve) => {
      finish = resolve
    })
  }
}
