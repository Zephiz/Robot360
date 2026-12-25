// Asks the program that watches the front camera whether the robot should walk slower. That program only answers, and
// Field decides what to do with it. No answer, or a bad one, changes nothing.
import { request } from 'node:http'
import { isIPv4 } from 'node:net'
import { GAIT, NAV_MODE, POINT_KIND, SPEED } from './nav.mjs'

// For the whole question, from connecting to the last byte
const ASK_MS = 300
const MAX_BYTES = 1024
// An older picture says nothing about what is in front of the robot now
const FRESH_MS = 1000
// Low speed goes on for this long after the last time the AI asked for it
const SLOW_MS = 10000
// The robot's real low speed is not known, so this is a slow guess, in metres per second
const SLOWEST = 0.2
const POINT_MS = 180000
const LONGEST_MS = 600000

// `address` is an IPv4 address and a port with a colon between them
export function aiWatch(address, { askMs = ASK_MS, slowMs = SLOW_MS } = {}) {
  const [host, port = '', more] = String(address).split(':')
  if (!isIPv4(host) || !/^\d{1,5}$/.test(port) || !(port > 0 && port < 65536) || more !== undefined)
    throw new Error('FIELD_AI must be an IPv4 address, a colon and a port.')

  // The text of the answer, or an empty one. Ends at the latest after `askMs`, and at once when `signal` says so.
  function read(signal) {
    return new Promise((resolve) => {
      let text = ''
      const asked = request({
        ...{ host, port, path: '/ask', agent: false, maxHeaderSize: MAX_BYTES },
        headers: { 'Accept-Encoding': 'identity', Connection: 'close' },
      })
      const end = (answer = '') => {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        resolve(answer)
        asked.destroy()
      }
      const stop = () => end()
      const timer = setTimeout(stop, askMs)
      signal.addEventListener('abort', stop)
      asked.on('error', stop)
      asked.on('close', stop)
      // No server needs that here, and an endless row of them would keep Field busy
      asked.on('information', stop)
      asked.on('response', (answer) => {
        if (answer.statusCode !== 200 || answer.headers['content-encoding']) return end()
        answer.on('data', (chunk) => {
          if (text.length + chunk.length > MAX_BYTES) return end()
          text += chunk.toString('latin1')
        })
        answer.on('end', () => end(answer.complete ? text : ''))
        answer.on('error', stop)
      })
      asked.end()
      if (signal.aborted) end()
    })
  }

  // For one part of a run. It remembers the last picture, and how long the robot goes on walking slowly.
  return function watch() {
    let last = null
    let slowUntil = 0

    // Returns what the AI said, or an empty text without a good answer, whether its picture was too old, and whether the
    // next point goes out at low speed
    return async function ask(signal) {
      const from = performance.now()
      const text = await read(signal)
      const now = performance.now()
      let said = now - from <= askMs ? understood(text, now - from) : null
      // The same picture again says nothing new. A new name means that the AI has started again.
      const old = !!said && (said.old || (said.name === last?.name && said.picture <= last.picture))
      if (old) said = null
      if (said) last = said
      // Field cannot wait for the AI yet, so it takes that as slower
      if (['slower', 'wait'].includes(said?.answer)) slowUntil = now + slowMs
      return { answer: said?.answer || '', old, slow: now < slowUntil }
    }
  }
}

function understood(text, took) {
  let said
  try {
    said = JSON.parse(text)
  } catch {
    return null
  }
  const { answer, name, picture, age_ms: age } = said ?? {}
  return ['slower', 'wait', 'clear', 'none'].includes(answer) &&
    typeof name === 'string' &&
    /^[\w-]{8,40}$/.test(name) &&
    Number.isSafeInteger(picture) &&
    picture >= 0 &&
    typeof age === 'number' &&
    age >= 0
    ? { answer, name, picture, old: age + took >= FRESH_MS }
    : null
}

// Why the AI stays off on this route, or an empty text
export function noAi({ points, defaults }) {
  if (defaults.gait === GAIT.STAIR) return 'This route is for stairs, so the AI stays off.'
  if (points.some((p) => p.kind === POINT_KIND.CHARGE))
    return 'This route has a Charge point, so the AI stays off.'
  if (defaults.navMode === NAV_MODE.AUTO || defaults.speed === SPEED.LOW)
    return 'This route is at low speed already, so the AI changes nothing.'
  return ''
}

// What the setting FIELD_AI means. One that Field cannot read must not keep it from starting, because Field has to stop
// the robot after a crash.
export function aiFrom(address = '') {
  if (['', 'off', '0'].includes(address.trim())) return null
  try {
    return { watch: aiWatch(address.trim()) }
  } catch (e) {
    return { off: 'The AI stays off. ' + e.message }
  }
}

// How long the robot may take for a point that the AI slowed down
export const slowLimitMs = (metres) =>
  Math.min(LONGEST_MS, Math.max(POINT_MS, 60000 + (metres / SLOWEST) * 1000))
