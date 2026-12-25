// The way to the program that does the joining, field/host/robot360-join on the robot's second computer. Field sends
// the files and takes the result back over one connection, so that computer needs no way into this one.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import { mkdir, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { FieldError, openRegular } from './storage.mjs'

// Something that can go away by itself, such as a computer that is off. The join waits and is tried again.
export class JoinLater extends Error {}
export class JoinStopped extends Error {}

const NO_ANSWER = 'The robot’s second computer does not answer.'
const LOST = 'The connection to the robot’s second computer was lost.'
const SPARE = 1024 ** 3
const returned =
  /^map\/(revisions\/\d{4}\/(\.sessions\/session_\d+\/)?[A-Za-z0-9_][A-Za-z0-9_.-]*|removals\/R\d{4,}\.npy)$/

// Splits the answer into JSON lines and the bytes of files.
function reader(stream) {
  const source = stream[Symbol.asyncIterator]()
  let rest = Buffer.alloc(0)
  async function more() {
    const { value, done } = await source.next()
    if (done) throw new JoinLater(LOST)
    return value
  }
  return {
    async row() {
      let end
      while ((end = rest.indexOf(10)) < 0) {
        if (rest.length > 1 << 22)
          throw new FieldError('The second computer sent an answer Field cannot read.')
        rest = Buffer.concat([rest, await more()])
      }
      const line = rest.subarray(0, end)
      rest = rest.subarray(end + 1)
      return JSON.parse(line.toString())
    },
    async *bytes(size) {
      for (let left = size; left > 0;) {
        if (!rest.length) rest = await more()
        const part = rest.subarray(0, left)
        rest = rest.subarray(part.length)
        left -= part.length
        yield part
      }
    },
  }
}

const gigabytes = (n) => (n / 1024 ** 3).toFixed(1) + ' GB'

/**
 * @param {{ command: string[], checkMs?: number }} options `command` starts the program, usually through SSH.
 */
export function joinerLink({ command, checkMs = 1000 }) {
  /**
   * order: what to do, as robot360-join expects it. files: [{ name, path } or { name, data }].
   * busy(): true while the robot needs its time for something else. into: folder for the result.
   * Returns { result, prints: Map of returned file name to SHA-256 }.
   */
  async function run({ order, files, into, step, busy, signal }) {
    const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] })
    const gone = new Promise((resolve) => {
      child.once('error', () => resolve())
      child.once('exit', () => resolve())
    })
    // A closed connection ends the join there, and the work folder is emptied
    const stop = () => {
      child.stdin.end()
      child.stdout.destroy()
    }
    signal?.addEventListener('abort', stop, { once: true })
    child.stdin.on('error', () => {})
    child.stdout.on('error', () => {})
    const over = new AbortController()
    const answers = reader(child.stdout)
    let ready = false,
      paused = false
    const write = async (data) => {
      if (child.exitCode !== null || child.signalCode || signal?.aborted) return
      if (!child.stdin.write(data))
        await Promise.race([once(child.stdin, 'drain').catch(() => gone), gone])
    }
    const say = (row) => write(JSON.stringify(row) + '\n')
    const free = async () => {
      while (busy() && !signal?.aborted) await delay(checkMs)
    }
    async function next() {
      const row = await answers.row()
      if (row.error) throw new FieldError(String(row.error).slice(0, 400))
      if (row.later) throw new JoinLater(String(row.later).slice(0, 400))
      return row
    }
    async function sendAll() {
      for (const { name, path, data } of files) {
        const digest = createHash('sha256')
        if (data !== undefined) {
          const bytes = Buffer.from(data)
          await say({ file: name, size: bytes.length })
          await write(bytes)
          await say({ sha256: digest.update(bytes).digest('hex') })
          continue
        }
        const file = await openRegular(path)
        try {
          const { size, mtimeMs } = await file.stat()
          await say({ file: name, size })
          let sent = 0
          const input = file.createReadStream({ autoClose: false, highWaterMark: 1 << 20 })
          for await (const part of input) {
            await free()
            sent += part.length
            if (sent > size) break
            digest.update(part)
            await write(part)
          }
          const after = await file.stat()
          if (sent !== size || after.size !== size || after.mtimeMs !== mtimeMs)
            throw new FieldError(name.split('/').at(-1) + ' changed while it was copied.')
          await say({ sha256: digest.digest('hex') })
        } finally {
          await file.close()
        }
      }
      await say({ go: true })
    }
    async function take(name, size) {
      if (!returned.test(name) || !Number.isSafeInteger(size) || size < 0)
        throw new FieldError('The second computer sent a file Field does not expect.')
      const path = join(into, name.slice(4))
      await mkdir(dirname(path), { recursive: true })
      const digest = createHash('sha256'),
        out = createWriteStream(path, { flags: 'wx', mode: 0o644 })
      const saved = finished(out)
      saved.catch(() => {})
      for await (const part of answers.bytes(size)) {
        await free()
        digest.update(part)
        if (!out.write(part)) await Promise.race([once(out, 'drain'), saved])
      }
      out.end()
      await saved
      const sha256 = digest.digest('hex')
      if ((await next()).sha256 !== sha256)
        throw new JoinLater('A file was damaged on the way back from the second computer.')
      return sha256
    }
    // The robot's own work comes first. The program stands still until the robot is free again.
    async function watch() {
      while (!over.signal.aborted) {
        if (busy() !== paused) {
          paused = !paused
          await say({ pause: paused })
        }
        await delay(checkMs, null, { signal: over.signal })
      }
    }
    try {
      await say(order)
      if (!(await next()).ready) throw new FieldError('The second computer needs an update.')
      ready = true
      step('copy')
      const sending = sendAll()
      sending.catch(() => {})
      // The program can refuse before it has everything. Its last answer then says why.
      if ((await Promise.race([sending, gone.then(() => 'gone')])) === 'gone') await next()
      watch().catch(() => {})
      const prints = new Map()
      for (;;) {
        const row = await next()
        if (row.step) step(row.step)
        else if (row.returning !== undefined) {
          const space = await statfs(into)
          const left = space.bavail * space.bsize
          if (left < row.returning + SPARE)
            throw new FieldError(
              `The new map needs ${gigabytes(row.returning + SPARE)} of free space on the robot and ${gigabytes(left)} is left.`,
            )
        } else if (row.file !== undefined)
          prints.set(row.file.slice(4), await take(row.file, row.size))
        else if (row.done) return { result: row.done, prints }
      }
    } catch (e) {
      if (signal?.aborted) throw new JoinStopped('Stopped.')
      if (e instanceof JoinLater && e.message === LOST && !ready) throw new JoinLater(NO_ANSWER)
      throw e
    } finally {
      over.abort()
      signal?.removeEventListener('abort', stop)
      stop()
      const late = setTimeout(() => child.kill(), 5000)
      await gone
      clearTimeout(late)
    }
  }
  return { run }
}
