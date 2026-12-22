// The X5 as Field sees it. How a command reaches the camera is the link's business, so the robot's Bluetooth
// adapter can later be swapped for a USB cable. A link has a name and three calls:
//   status() -> { recording: true | false | null, battery: percent or null }
//   start()
//   stop() -> { file: name on the camera, or '' }
// and, where the link can do it,
//   wake() for a sleeping camera, which answers like status()
//   details() -> { battery, card, free, total } for a camera that gives these only over its Wi-Fi (bytes)
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { FieldError } from './storage.mjs'

const NO_CONTACT =
  'No contact with the X5. Check that it is on, near the robot and not in use by a phone.'

export function x5Camera(
  link,
  { staleMs = 8000, answerMs = 45000, wakeMs = 120000, detailsMs = 200000, settleMs = 500 } = {},
) {
  let last = { contact: null, recording: null, battery: null, checkedAt: 0, problem: '' }
  let tail = Promise.resolve()
  let checking = null
  let waking = null
  let reading = null
  let details = null

  // The camera takes one command at a time. A command without an answer must not block Stop for good.
  function ask(command, limit = answerMs) {
    const answer = tail.then(async () => {
      const timer = new AbortController()
      try {
        return await Promise.race([
          command(),
          delay(limit, null, { signal: timer.signal, ref: false }).then(() => {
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

  async function check(command = link.status, limit = answerMs) {
    try {
      const now = await ask(command, limit)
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
    if (refresh && !checking && !waking && !reading && Date.now() - last.checkedAt > staleMs)
      checking = check()
        .catch(() => {})
        .finally(() => (checking = null))
    return {
      ...last,
      link: link.name,
      waking: !!waking,
      canWake: !!link.wake,
      reading: !!reading,
      canRead: !!link.details,
      details,
    }
  }

  // Battery and card space, kept with the time they were read. Can take a minute or two.
  function readDetails() {
    if (!link.details) throw new FieldError('This X5 link cannot read the battery and card.')
    return (reading ||= ask(link.details, detailsMs)
      .then(
        ({ battery, card, free, total, back }) =>
          (details = {
            battery: Number.isFinite(battery) ? battery : null,
            card: typeof card === 'string' ? card : '',
            free: Number.isFinite(free) ? free : null,
            total: Number.isFinite(total) ? total : null,
            at: Date.now(),
            problem: back === false ? 'The robot did not get back on the office Wi-Fi.' : '',
          }),
      )
      .catch((e) => {
        const problem = e instanceof FieldError ? e.message : NO_CONTACT
        details = { battery: null, card: '', free: null, total: null, at: Date.now(), problem }
      })
      .finally(() => (reading = null)))
  }

  // Can take over a minute. A camera that is already awake answers at once.
  function wake() {
    if (!link.wake) return check()
    return (waking ||= check(link.wake, wakeMs).finally(() => (waking = null)))
  }

  // `sent` runs just before the start command. From then on the clip belongs to the caller.
  async function start(sent, signal) {
    // Nothing has been sent to the camera yet, so Stop does not have to wait for it to wake up.
    const stopped = new Promise((resolve) =>
      signal?.addEventListener('abort', () => resolve(null), { once: true }),
    )
    const now = await Promise.race([wake(), stopped])
    if (!now) return 0
    if (now.recording)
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

  return { snapshot, check, wake, readDetails, start, stop, close: () => link.close?.() }
}

// A helper program that reads one JSON request per line and answers with one JSON line, as workshop/lib/x5ble.py
// does. On the robot it runs on the computer that has the Bluetooth adapter.
export function helperLink({
  command,
  name = 'Bluetooth',
  canWake = false,
  canRead = false,
  answerMs = 40000,
  wakeMs = 110000,
  detailsMs = 190000,
}) {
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

  async function ask(op, { again = false, limit = answerMs } = {}) {
    const id = next++
    const p = open()
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false }), limit)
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
    status: () => ask('status', { again: true }),
    ...(canWake ? { wake: () => ask('wake', { limit: wakeMs }) } : {}),
    ...(canRead ? { details: () => ask('details', { limit: detailsMs }) } : {}),
    start: () => ask('start'),
    stop: () => ask('stop'),
    close: () => child?.kill(),
  }
}

// Stands in for the camera in practice mode and in tests.
export function practiceX5({ battery = 98, details = null } = {}) {
  let recording = false
  let count = 0
  let reach = true
  let asleep = false
  const answer = (value) => {
    if (!reach || asleep) throw new FieldError(NO_CONTACT)
    return value
  }
  return {
    name: 'Simulation',
    status: async () => answer({ recording, battery }),
    async wake() {
      if (asleep) await delay(300)
      asleep = false
      return answer({ recording, battery })
    },
    ...(details
      ? {
          async details() {
            await delay(300)
            return answer(details)
          },
        }
      : {}),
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
      asleep = state.asleep ?? asleep
    },
  }
}
