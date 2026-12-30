// What the detection program on another computer of the robot sees in the front and rear camera, for the live view. It
// is only shown. Field asks for it and sends nothing else, and nothing here can move or stop the robot. The program
// looks at a camera only while Field keeps a connection open for it.
import http from 'node:http'
import { readFrames, source } from './live.mjs'

const OLD_MS = 1500 // what it saw longer ago says nothing about now
const FRESH_MS = 1200 // after an old picture it has to be newer than this for BACK_MS, so that a row doesn't jump
const BACK_MS = 1000
const OLD_DECISION_MS = 20000
const SILENT_MS = 3000 // no word for this long means that the program is gone
const LET_GO_MS = 500 // it needs this long to let go of a camera
const AGAIN_MS = 30000 // after nonsense, Field leaves the program alone for this long
const MOST_PICTURE = 1 << 20
const MOST_PIXELS = 4e6
// In a second. The agreement is 5 pictures of about 40 KB, and all of Field shares one thread with this.
const MOST = { frames: 30, bytes: 8 << 20, pieces: 6000 }

const GONE = 'No answer from the AI.'
const NONSENSE = 'Unreadable AI answer.'
const words = (value, most) =>
  typeof value === 'string' ? value.slice(0, most).replace(/\p{C}/gu, '').trim() : ''
const list = (value, most) => (Array.isArray(value) ? value.slice(0, most) : [])
const level = (value) => (value === 'now' || value === 'look' ? value : '')
const isPart = (value) => typeof value === 'number' && value >= 0 && value <= 1
const isAge = (value) => typeof value === 'number' && value >= 0

// Only what the screen shows, and only in the form that it expects
export function readAbout({ age_ms: age, why, boxes, warnings, decision }) {
  const { sure, age_ms: decided } = decision || {}
  const answer = words(decision?.text, 120)
  return {
    age: isAge(age) ? age : Infinity, // it has no picture yet
    why: why === null ? '' : words(why, 120) || GONE,
    boxes: list(boxes, 40)
      .map((b) => ({
        box: list(b?.box, 4),
        name: words(b?.name, 40),
        more: words(b?.more, 40),
        level: level(b?.level),
      }))
      .filter(
        ({ box: [x0, y0, x1, y1], name }) =>
          name && [x0, y0, x1, y1].every(isPart) && x1 > x0 && y1 > y0,
      ),
    warnings: list(warnings, 8)
      .map((w) => ({
        level: level(w?.level),
        title: words(w?.title, 120),
        more: words(w?.more, 120),
      }))
      .filter((w) => w.level && w.title),
    decision:
      answer && isPart(sure) && isAge(decided) ? { text: answer, sure, age: decided } : null,
  }
}

// Width and height as the picture itself says them, or null. A tiny file can ask for gigabytes of memory in the browser.
export function jpegSize(data) {
  if (
    data.length < 4 ||
    data.readUInt16BE(0) !== 0xffd8 ||
    data.readUInt16BE(data.length - 2) !== 0xffd9
  )
    return null
  for (let at = 2; at + 9 <= data.length && data[at] === 0xff; at += 2 + data.readUInt16BE(at + 2))
    // The kinds that every browser shows
    if (data[at + 1] >= 0xc0 && data[at + 1] <= 0xc2)
      return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)]
  return null
}

// `address` is where the detection program answers, such as 10.21.31.104:8091
export function aiCamera(
  name,
  address,
  { silentMs = SILENT_MS, letGoMs = LET_GO_MS, againMs = AGAIN_MS, ...options } = {},
) {
  const url = `http://${address}/live?camera=${name}`
  let said = null
  let over = '' // why the program's last connection ended, when it wasn't Field that ended it
  // The smallest difference between the program's clock and this one belongs to a frame that didn't wait on its way
  let clock = {}
  let slow = false // its pictures came too late
  let slowAt = 0
  function waited(program, sent, now) {
    if (!isAge(sent)) return 0
    const ahead = now - sent
    if (clock.program !== program) clock = { program, least: ahead, at: now }
    // Two clocks run slightly apart
    clock.least = Math.min(ahead, clock.least + (now - clock.at) / 1000)
    clock.at = now
    return ahead - clock.least
  }
  function open(put, ended) {
    over = ''
    slow = false
    let closed = false
    let again
    const request = http.get(url, { agent: false })
    const end = (why = '', wait) => {
      if (closed) return
      closed = true
      said = null
      over = why
      again = wait
      request.destroy()
    }
    const silent = setTimeout(end, silentMs, GONE)
    const got = { since: 0, frames: 0, bytes: 0, pieces: 0 }
    const read = readFrames((about, data) => {
      if (++got.frames > MOST.frames) throw new Error('Too much.')
      silent.refresh()
      const { boxes, age, ...rest } = readAbout(about)
      const now = performance.now()
      const sent = now - waited(about.name, about.clock_ms, now)
      const at = sent - age
      if (data.length) {
        const [width, height] = jpegSize(data) || []
        if (!(width * height > 0 && width * height <= MOST_PIXELS))
          throw new Error('This is no picture.')
      }
      said = { ...rest, at, sent }
      if (data.length && age < Infinity) put({ about: { boxes }, data, type: 'image/jpeg', at })
    }, MOST_PICTURE)
    request.once('response', (answer) => {
      if (answer.statusCode !== 200) return end(GONE)
      answer.on('error', () => {})
      answer.on('data', (d) => {
        if (closed) return
        const now = performance.now()
        if (now - got.since > 1000)
          Object.assign(got, { since: now, frames: 0, bytes: 0, pieces: 0 })
        got.bytes += d.length
        try {
          if (got.bytes > MOST.bytes || ++got.pieces > MOST.pieces) throw new Error('Too much.')
          read(d)
        } catch {
          end(NONSENSE, againMs)
        }
      })
      answer.once('end', () => end(GONE))
    })
    request.on('error', () => {})
    request.once('close', () => {
      end(GONE)
      clearTimeout(silent)
      setTimeout(ended, letGoMs, over || GONE, again)
    })
    return () => end()
  }
  // Its pictures are not counted like the camera's own ones, so that a screen can go from one to the other
  const camera = source(open, { first: 1e9, ...options })
  return {
    ...camera,
    fresh: (forMs) => !!said && camera.fresh(forMs),
    // What it says about now, or why it says nothing
    now() {
      const nothing = { warnings: [], decision: null }
      if (!said)
        return {
          why: options.blocked?.() || camera.problem() || over || 'The AI is starting.',
          ...nothing,
        }
      const now = performance.now()
      const { why, warnings, decision, at, sent } = said
      // With a reason, such as a camera that can't see, the picture may be old but the words are not
      const age = Math.round(now - (why ? sent : at))
      if (age > (slow && !why ? FRESH_MS : OLD_MS)) [slow, slowAt] = [true, now]
      else if (why || now - slowAt > BACK_MS) slow = false
      if (slow) return { why: 'No new picture.', ...nothing }
      const decided = decision && Math.round(decision.age + now - sent)
      return {
        ...{ why, warnings, age },
        decision: decision && decided < OLD_DECISION_MS ? { ...decision, age: decided } : null,
      }
    },
  }
}
