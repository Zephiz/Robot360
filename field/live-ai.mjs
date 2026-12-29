// What the detection program on another computer of the robot sees in the front and rear camera, for the live view. It
// is only shown. Field asks for it and sends nothing else, and nothing here can move or stop the robot. The program
// looks at a camera only while Field keeps a connection open for it.
import http from 'node:http'
import { readFrames, source } from './live.mjs'

const OLD_MS = 1500 // what it saw longer ago says nothing about now
const OLD_DECISION_MS = 20000
const SILENT_MS = 3000 // no word for this long means that the program is gone
const LET_GO_MS = 500 // it needs this long to let go of a camera
const MOST_PICTURE = 1 << 20
const BURST_MS = 20

const GONE = 'The AI does not answer.'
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

// `address` is where the detection program answers, such as 10.21.31.104:8091
export function aiCamera(
  name,
  address,
  { silentMs = SILENT_MS, letGoMs = LET_GO_MS, ...options } = {},
) {
  const url = `http://${address}/live?camera=${name}`
  let said = null
  let lost = false
  function open(put, ended) {
    lost = false
    const request = http.get(url, { agent: false })
    const end = () => {
      said = null
      lost = true
      request.destroy()
    }
    const silent = setTimeout(end, silentMs)
    let heard = -Infinity
    const read = readFrames((about, data) => {
      const now = performance.now()
      const gap = now - heard
      heard = now
      // What was held up on the way comes after a gap and all at once, and it is older than it says. So the first word
      // after a gap doesn't count, and neither does one right behind another.
      if (gap < BURST_MS) return
      silent.refresh()
      if (gap > OLD_MS) return
      const { boxes, age, ...rest } = readAbout(about)
      const at = now - age
      if (data.length && data.readUInt16BE(0) !== 0xffd8)
        throw new Error('This is no JPEG picture.')
      said = { ...rest, at, heard: now }
      if (data.length && age < Infinity) put({ about: { boxes }, data, type: 'image/jpeg', at })
    }, MOST_PICTURE)
    request.once('response', (answer) => {
      if (answer.statusCode !== 200) return end()
      answer.on('error', () => {})
      answer.on('data', (d) => {
        try {
          read(d)
        } catch {
          end()
        }
      })
      answer.once('end', end)
    })
    request.on('error', () => {})
    request.once('close', () => {
      clearTimeout(silent)
      end()
      setTimeout(ended, letGoMs, GONE)
    })
    return end
  }
  // Its pictures are not counted like the camera's own ones, so that a screen can go from one to the other
  const camera = source(open, { first: 1e9, ...options })
  return {
    ...camera,
    fresh: () => !!said && camera.fresh(),
    // What it says about now, or why it says nothing
    now() {
      if (!said)
        return {
          why: camera.problem() || (lost ? GONE : 'The AI is starting.'),
          warnings: [],
          decision: null,
        }
      const now = performance.now()
      const { why, warnings, decision, at, heard } = said
      // With a reason, such as a camera that can't see, the picture may be old but the words are not
      const age = Math.round(now - (why ? heard : at))
      if (age > OLD_MS) return { why: 'The AI sees no new picture.', warnings: [], decision: null }
      const decided = decision && Math.round(decision.age + now - heard)
      return {
        ...{ why, warnings, age },
        decision: decision && decided < OLD_DECISION_MS ? { ...decision, age: decided } : null,
      }
    },
  }
}
