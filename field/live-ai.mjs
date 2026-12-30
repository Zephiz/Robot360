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
const PROMISED_MS = 1000 // it answers a new connection within this time
const LATE_MS = 10000 // frames that all came too late for this long mean that the program's clock can't be right
const LET_GO_MS = 500 // it needs this long to let go of a camera
const AGAIN_MS = 30000 // after nonsense, Field leaves the program alone for this long
const MOST_PICTURE = 1 << 20
const MOST_PIXELS = 4e6
// In a second. The agreement is 5 pictures of about 40 KB, and all of Field shares one thread with this.
const MOST = { frames: 30, bytes: 3 << 20, pieces: 6000 }

const GONE = 'No answer from the AI.'
const NONSENSE = 'Unreadable AI answer.'
const CLOSE = /\bclos/i
const words = (value, most) =>
  typeof value === 'string' ? value.slice(0, most).replace(/\p{C}/gu, '').trim() : ''
const list = (value, most) => (Array.isArray(value) ? value.slice(0, most) : [])
const level = (value) => (value === 'now' || value === 'look' ? value : '')
const isPart = (value) => typeof value === 'number' && value >= 0 && value <= 1
const isAge = (value) => Number.isFinite(value) && value >= 0

// Only what the screen shows, and only in the form that it expects
export function readAbout({ age_ms: age, why, boxes, warnings, decision }) {
  const { sure, age_ms: decided } = decision || {}
  const answer = words(decision?.text, 120)
  const blind = why === null ? '' : words(why, 120) || GONE
  const said = list(warnings, 8)
    .map((w) => ({
      level: level(w?.level),
      title: words(w?.title, 120),
      more: words(w?.more, 120),
    }))
    .filter((w) => w.level && w.title)
  // A camera that can't see has a warning with the reason behind it. The others stay: somebody close in front can cover a
  // part of the view.
  // Its words can be a second behind the reason, so one with the camera in its title counts too. Until it comes, every
  // warning keeps its name.
  const named = said.findIndex((w) => w.more === blind)
  const camera = said.findIndex((w) => /\bcamera\b/i.test(w.title))
  const reason = !blind ? -1 : named < 0 ? camera : named
  // "Dog in view" says only behind that that it is close
  const titled = ({ title, more, ...w }, i) => {
    if (i === reason)
      return { ...w, title: `Not checking. ${blind.replace(/[^.]$/, '$&.')}`, more: '' }
    const isClose = /^close$/i.test(more) && !CLOSE.test(title)
    return { ...w, title: isClose ? title + ', close' : title, more: isClose ? '' : more }
  }
  return {
    age: isAge(age) ? age : Infinity, // it has no picture yet
    why: blind,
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
    warnings: said
      .map(titled)
      // A yellow one can also say that somebody is close
      .map((w) => ({ ...w, near: w.level === 'now' || CLOSE.test(w.title) })),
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
  for (
    let at = 2;
    at + 9 <= data.length && data[at] === 0xff;
    at += 2 + data.readUInt16BE(at + 2)
  ) {
    const kind = data[at + 1]
    // The kinds that every browser shows
    if (kind >= 0xc0 && kind <= 0xc2) return [data.readUInt16BE(at + 7), data.readUInt16BE(at + 5)]
    // What programs write before the size. A browser finds its way past other parts too, and may see another size then.
    if (!(kind >= 0xe0 && kind <= 0xef) && ![0xc4, 0xdb, 0xdd, 0xfe].includes(kind)) return null
  }
  return null
}

// `address` is where the detection program answers, such as 10.21.31.104:8091
export function aiCamera(
  name,
  address,
  {
    silentMs = SILENT_MS,
    letGoMs = LET_GO_MS,
    againMs = AGAIN_MS,
    lateMs = LATE_MS,
    near = { at: -Infinity }, // when somebody or something was last close, in one of the cameras
    ...options
  } = {},
) {
  const url = `http://${address}/live?camera=${name}`
  let said = null
  let over = '' // why the program's last connection ended, when it wasn't Field that ended it
  let slow = false // its pictures came too late
  let slowAt = 0
  function open(put, ended) {
    over = ''
    slow = false
    let closed = false
    let again
    // The smallest difference between the program's clock and this one belongs to a frame that didn't wait on its way.
    // Two clocks run slightly apart, so it rises a little.
    const asked = performance.now()
    // Nobody looked before that
    near.at = asked
    const clock = { least: Infinity, at: 0, good: asked }
    // A way that was long from the first frame on shows only in how late the answer itself came
    let way = 0
    function waited(sent, now) {
      if (!isAge(sent)) return way
      clock.least = Math.min(now - sent, clock.least + (now - clock.at) / 1000)
      clock.at = now
      return now - sent - clock.least + way
    }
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
      if (closed) return
      if (++got.frames > MOST.frames) throw new Error('Too much.')
      silent.refresh()
      const { boxes, age, ...rest } = readAbout(about)
      const now = performance.now()
      const late = waited(about.clock_ms, now)
      if (late < OLD_MS) clock.good = now
      if (now - clock.good > lateMs) return end('No new picture.')
      const sent = now - late
      const at = sent - age
      if (data.length) {
        const [width, height] = jpegSize(data) || []
        if (!(width * height > 0 && width * height <= MOST_PIXELS))
          throw new Error('This is no picture.')
      }
      said = { ...rest, at, sent }
      if (rest.warnings.some((w) => w.near)) near.at = Math.max(near.at, sent)
      if (data.length && age < Infinity) put({ about: { boxes }, data, type: 'image/jpeg', at })
    }, MOST_PICTURE)
    request.once('response', (answer) => {
      if (answer.statusCode !== 200) return end(GONE)
      way = Math.max(0, performance.now() - asked - PROMISED_MS)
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
    // Answers that only ask to wait bring no data, so nothing above counts them
    request.once('information', () => end(NONSENSE, againMs))
    request.once('close', () => {
      end(GONE)
      clearTimeout(silent)
      setTimeout(ended, letGoMs, over || GONE, again)
    })
    return () => end()
  }
  // Its pictures are not counted like the camera's own ones, so that a screen can go from one to the other
  const camera = source(open, { first: 1e9, freshMs: OLD_MS, ...options })
  return {
    ...camera,
    fresh: () => !!said && camera.fresh(),
    // What it says about now, or why it says nothing. `age` is how old the picture is, and `ago` how old the words are.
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
      if (slow && (why || age > OLD_MS)) return { why: 'No new picture.', ...nothing }
      const decided = decision && Math.round(decision.age + now - sent)
      // Only "Wait" makes sense for a question from before somebody was close
      const counts =
        decision &&
        decided < OLD_DECISION_MS &&
        (decision.text === 'Wait' || now - decided > near.at)
      return {
        // The row waits until the pictures come steadily again. A warning doesn't.
        ...{ why: slow ? 'No new picture.' : why, warnings, age, ago: Math.round(now - sent) },
        decision: counts ? { ...decision, age: decided } : null,
      }
    },
  }
}
