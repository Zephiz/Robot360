// The X5 as Field sees it. How a command reaches the camera is the link's business, so the robot's Bluetooth
// adapter can later be swapped for a USB cable. A link has a name and three calls:
//   status() -> { recording: true | false | null, battery: percent or null }
//   start()
//   stop() -> { file: name on the camera, or '' }
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { FieldError } from './storage.mjs'

const NO_CONTACT =
  'No contact with the X5. Check that it is on, near the robot and not in use by a phone.'

export function x5Camera(link, { staleMs = 8000, answerMs = 45000, settleMs = 500 } = {}) {
  let last = { contact: null, recording: null, battery: null, checkedAt: 0, problem: '' }
  let tail = Promise.resolve()
  let checking = null

  // The camera takes one command at a time. A command without an answer must not block Stop for good.
  function ask(command) {
    const answer = tail.then(async () => {
      const timer = new AbortController()
      try {
        return await Promise.race([
          command(),
          delay(answerMs, null, { signal: timer.signal, ref: false }).then(() => {
            throw new FieldError('The X5 did not answer in time.')
          }),
        ])
      } finally {
        timer.abort()
      }
    })
    tail = answer.catch(() => {})
    return answer
  }

  async function check() {
    try {
      const now = await ask(() => link.status())
      last = {
        contact: true,
        recording: now.recording ?? null,
        battery: Number.isFinite(now.battery) ? now.battery : null,
        checkedAt: Date.now(),
        problem: '',
      }
    } catch (e) {
      last = {
        ...last,
        contact: false,
        recording: null,
        checkedAt: Date.now(),
        problem: e instanceof FieldError ? e.message : NO_CONTACT,
      }
      throw new FieldError(last.problem)
    }
    return last
  }

  // Answers at once with the last known state. With `refresh`, the camera is asked again in the background.
  // The X5 takes one Bluetooth device at a time, so Field only asks while a screen or a recording needs it.
  function snapshot(refresh = false) {
    if (refresh && !checking && Date.now() - last.checkedAt > staleMs)
      checking = check()
        .catch(() => {})
        .finally(() => (checking = null))
    return { ...last, link: link.name }
  }

  // `sent` runs just before the start command. From then on the clip belongs to the caller.
  async function start(sent, signal) {
    if ((await check()).recording)
      throw new FieldError('The X5 is already recording. Stop it on the camera first.')
    if (signal?.aborted) return 0
    sent()
    await ask(() => link.start())
    const startedAt = Date.now()
    if (settleMs) await delay(settleMs)
    if ((await check()).recording === false) throw new FieldError('The X5 did not start recording.')
    return startedAt
  }

  async function stop() {
    if ((await check()).recording === false) return { file: '', early: true }
    const { file } = await ask(() => link.stop())
    const stoppedAt = Date.now()
    if (settleMs) await delay(settleMs)
    if ((await check()).recording) throw new FieldError('The X5 is still recording.')
    return {
      file: String(file || '')
        .split('/')
        .at(-1)
        .trim(),
      stoppedAt,
    }
  }

  return { snapshot, check, start, stop, close: () => link.close?.() }
}

// A helper program that reads one JSON request per line and answers with one JSON line, as workshop/lib/x5ble.py
// does. On the robot it runs on the computer that has the Bluetooth adapter.
export function helperLink({ command, name = 'Bluetooth', answerMs = 40000 }) {
  let child = null
  let next = 1
  const waiting = new Map()

  function open() {
    if (child) return child
    const p = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] })
    let text = ''
    p.stdout.on('data', (data) => {
      text += data
      let end
      while ((end = text.indexOf('\n')) >= 0) {
        const row = text.slice(0, end)
        text = text.slice(end + 1)
        try {
          const reply = JSON.parse(row)
          waiting.get(reply.id)?.(reply)
        } catch {
          // Not an answer, for example a login banner
        }
      }
      if (text.length > 65536) text = ''
    })
    const gone = () => {
      if (child === p) child = null
      for (const answer of [...waiting.values()]) answer({ ok: false, ended: true })
    }
    p.on('error', gone)
    p.on('exit', gone)
    p.stdin.on('error', () => {})
    return (child = p)
  }

  async function ask(op, again = false) {
    const id = next++
    const p = open()
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false }), answerMs)
      waiting.set(id, (r) => {
        clearTimeout(timer)
        resolve(r)
      })
      p.stdin.write(JSON.stringify({ id, op }) + '\n')
    })
    waiting.delete(id)
    // The program ended on its own. Asking for the state twice is harmless, unlike a second start or stop.
    if (reply.ended && again) return ask(op)
    if (!reply.ok)
      throw new FieldError(typeof reply.error === 'string' ? reply.error.slice(0, 300) : NO_CONTACT)
    return reply
  }

  return {
    name,
    status: () => ask('status', true),
    start: () => ask('start'),
    stop: () => ask('stop'),
    close: () => child?.kill(),
  }
}

// Stands in for the camera in practice mode and in tests.
export function practiceX5({ battery = 98 } = {}) {
  let recording = false
  let count = 0
  let reach = true
  const answer = (value) => {
    if (!reach) throw new FieldError(NO_CONTACT)
    return value
  }
  return {
    name: 'Simulation',
    status: async () => answer({ recording, battery }),
    async start() {
      answer()
      recording = true
    },
    async stop() {
      answer()
      recording = false
      return { file: `example-x5-${++count}.insv` }
    },
    // For tests: the camera stops by itself or goes out of reach
    set: (state) => {
      recording = state.recording ?? recording
      reach = state.reach ?? reach
    },
  }
}
