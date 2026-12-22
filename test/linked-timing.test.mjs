// How two visits are kept side by side (workshop/site-viewer/linked-timing.js), without a browser.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const window = {}
vm.runInNewContext(
  readFileSync(new URL('../workshop/site-viewer/linked-timing.js', import.meta.url), 'utf8'),
  { window, Math },
)
const { matchFrame, matchPass, newLink, linkTo, placeOf, keepUp } = window.R360Link

// A visit driven along a straight line: metres per second, with a pause of `hold` seconds at the start.
const drive = (speed, seconds, { fps = 10, hold = 0, from = 0 } = {}) => {
  const frames = seconds * fps,
    rows = []
  for (let i = 0; i < frames; i++)
    rows.push(Math.round((from + speed * Math.max(0, i / fps - hold)) * 100), 0, 0, 0)
  return { fps, frames, rows }
}
const none = () => null
const playing = (link, tl, tf, leadFrame, shown, now) => {
  linkTo(link, tl, tf, leadFrame, shown, none)
  return keepUp(link, now, { shown, loaded: true, leadRate: 1 })
}

test('a place passed twice stays on the pass being watched', () => {
  const out = drive(1, 40),
    back = [...Array(400).keys()].flatMap((i) => [Math.round((40 - i / 10) * 100), 0, 0, 0])
  const t = { fps: 10, frames: 800, rows: [...out.rows, ...back] }
  assert.equal(matchFrame(t, 10, 0, 90).frame, 100)
  assert.equal(matchFrame(t, 10, 0, 690).frame, 700)
  assert.ok(Math.abs(matchPass(t, 10, 0, 690).frame - 700) <= 3)
  assert.equal(matchPass(t, 10, 0, -1).frame, 100)
})

test('a follower that drove slower plays slower, and a wide gap is closed with a jump', () => {
  const fast = drive(1, 30),
    slow = drive(0.5, 60),
    link = newLink()
  let move
  for (let k = 0; k <= 10; k++) move = playing(link, fast, slow, k, 2 * k, 1000 + k * 100)
  assert.ok(
    Math.abs(move.rate - 2) < 0.05,
    `the slow visit runs at twice the speed, got ${move.rate}`,
  )
  assert.equal(playing(link, fast, slow, 12, 24, 2050), null, 'at most ten decisions a second')
  assert.deepEqual({ ...playing(link, fast, slow, 100, 24, 2200) }, { seek: 200 })
})

test('a follower waits for its jump to land, and aims where the leader will be by then', () => {
  const lead = drive(1, 30),
    follow = drive(0.5, 60),
    link = newLink()
  linkTo(link, lead, follow, 100, 20, none)
  const side = { shown: 20, loaded: true, leadRate: 1, seekTime: 0.8 }
  assert.equal(keepUp(link, 1000, { ...side, seeking: true }), null, 'never a second jump over the first')
  assert.deepEqual({ ...keepUp(link, 1000, side) }, { seek: 216 }, 'the leader is at 10.8 m after 0.8 s')
  assert.deepEqual({ ...keepUp(link, 1200, { ...side, leadRate: 2 }) }, { seek: 232 })
  const parked = drive(1, 30, { hold: 20 })
  linkTo(link, parked, follow, 50, 40, none)
  assert.deepEqual({ ...keepUp(link, 1400, side) }, { seek: 0 }, 'a leader standing still is not overtaken')
})

test('another date shows the nearest frame of the pass being watched, not one up to 25 cm behind', () => {
  const t = drive(0.5, 60)
  for (const prev of [180, 199, 200, 204, 220]) assert.equal(matchPass(t, 10, 0, prev).frame, 200)
  const held = drive(0.5, 60, { hold: 6 })
  assert.equal(matchPass(held, 0, 0, 30).frame, 30, 'a stop keeps the moment being watched')
})

test('a follower whose robot stood still holds instead of creeping', () => {
  const lead = drive(1, 30),
    held = drive(1, 30, { hold: 5 }),
    link = newLink()
  let move
  for (let k = 0; k < 8; k++) move = playing(link, lead, held, 0, 0, 1000 + k * 100)
  assert.deepEqual({ ...move }, { pause: true, seek: null })
})

test('visits of unequal length hold their last frame, and a real step back releases it', () => {
  const long = drive(1, 30),
    short = drive(1, 10),
    link = newLink()
  linkTo(link, long, short, 99, 95, none)
  assert.equal(placeOf(link, short, { frame: 95, ended: false }).notice, 'Last frame')
  linkTo(link, long, short, 96, 99, none)
  assert.equal(placeOf(link, short, { frame: 99, ended: true }).finished, true)
  linkTo(link, long, short, 60, 99, none)
  assert.equal(placeOf(link, short, { frame: 99, ended: true }).finished, false)
  linkTo(link, long, short, 250, 99, none)
  const past = placeOf(link, short, { frame: 99, ended: true })
  assert.match(past.notice, /This run was not here · 15\.1 m away/)
})

test('a missed first stop waits on the first frame until the leader has left it', () => {
  const lead = drive(1, 30, { hold: 4 }),
    follow = drive(1, 30),
    link = newLink(),
    stop = () => ({ n: 1, from: 0, to: 4 })
  linkTo(link, lead, follow, 20, 0, stop)
  assert.equal(
    placeOf(link, follow, { frame: 0, ended: false }).notice,
    'First frame · Waiting to sync',
  )
  linkTo(link, lead, follow, 41, 0, stop)
  assert.equal(placeOf(link, follow, { frame: 0, ended: false }).waiting, false)
})

test('another visit on either side forgets the last one', () => {
  const a = drive(1, 30),
    b = drive(1, 30),
    c = drive(1, 30, { from: 5 }),
    link = newLink()
  assert.equal(linkTo(link, a, b, 100, 100, none).frame, 100)
  assert.equal(linkTo(link, a, c, 100, 100, none).frame, 50)
  assert.equal(linkTo(link, c, b, 100, 100, none).frame, 150)
})
