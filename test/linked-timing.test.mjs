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
const { matchFrame, matchPass, newLink, linkTo, placeOf, lastFrame, keepUp, trailOf, JUMP_S, newPace, restPace, paceLeader, slowedTo, newNote, steadyNote } =
  window.R360Link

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
  assert.deepEqual({ ...keepUp(link, 1000, side) }, { seek: 210 }, `the leader plays on for ${JUMP_S} s and then at half speed, to 10.5 m`)
  assert.deepEqual({ ...keepUp(link, 1200, { ...side, leadRate: 2 }) }, { seek: 222 })
  const parked = drive(1, 30, { hold: 20 })
  linkTo(link, parked, follow, 50, 40, none)
  assert.deepEqual({ ...keepUp(link, 1400, side) }, { seek: 0 }, 'a leader standing still is not overtaken')
})

test('both start together, before the leader has moved', () => {
  const lead = drive(1, 30),
    slow = drive(0.5, 60),
    link = newLink()
  linkTo(link, lead, slow, 50, 100, none)
  assert.equal(keepUp(link, 1000, { shown: 100, loaded: true, leadRate: 1 }).rate, 2)
})

// A PC that decodes `budget` seconds of video per second, shared by both sides. The follower gets what is left.
const playOn = (budget, chosen, seconds) => {
  const pace = newPace(),
    gaps = []
  let lead = 0,
    follow = 0,
    rate = chosen,
    now = 1000
  for (let i = 0; i < seconds * 20; i++) {
    now += 50
    lead += rate * 0.05
    const want = Math.max(0, rate + 1.5 * (lead - follow))
    follow += Math.min(want, Math.max(0, budget - rate)) * 0.05
    gaps.push(lead - follow)
    rate = paceLeader(pace, now, {
      chosen,
      trail: lead - follow,
      seeking: false,
      loaded: true,
      followRate: want,
      followTime: follow,
      leadTime: lead
    })
  }
  return { gap: Math.max(...gaps), lead, told: slowedTo(pace, chosen) }
}

test('a PC that keeps up plays at the chosen speed and says nothing', () => {
  for (const speed of [0.5, 1, 2]) {
    const { gap, lead, told } = playOn(3 * speed, speed, 20)
    assert.ok(gap < 0.15 && Math.abs(lead - 20 * speed) < 0.2, `${speed}: ${gap} ${lead}`)
    assert.equal(told, null)
  }
})

test('a PC that keeps up is not slowed where the other robot waited', () => {
  const lead = drive(1, 30),
    follow = drive(1, 32),
    pace = newPace(),
    link = newLink()
  for (let i = 0; i < 4 * 120; i += 4) follow.rows[i] = Math.min(follow.rows[i], 1000) // reaches 10 m, then waits 2 s
  for (let i = 4 * 120; i < follow.rows.length; i += 4) follow.rows[i] = 1000 + (i / 4 - 120) * 10
  let shown = 0,
    widest = 0
  for (let ms = 0; ms < 20000; ms += 50) {
    const frame = Math.floor(ms / 100)
    linkTo(link, lead, follow, frame, Math.floor(shown), none)
    const next = keepUp(link, 1000 + ms, { shown: Math.floor(shown), loaded: true, leadRate: 1 }),
      rate = next?.rate ?? (next ? 0 : (link.rate ?? 1))
    link.rate = rate
    if (next?.seek != null) shown = next.seek
    shown += (rate * 50) / 100
    const trail = trailOf(link, Math.floor(shown))
    widest = Math.max(widest, trail)
    const side = { chosen: 1, trail, seeking: false, loaded: true, followRate: rate, followTime: shown / 10 }
    assert.equal(paceLeader(pace, 1000 + ms, { ...side, leadTime: frame / 10 }), 1, `at ${ms} ms, ${trail} m`)
  }
  assert.ok(widest < 0.5, `${widest} m`)
  assert.ok(shown > 215, 'it did pass the wait')
})

test('a PC that cannot keep up plays both slower, stays together and says how fast it really is', () => {
  for (const budget of [1.6, 1, 0.5]) {
    const { gap, lead, told } = playOn(budget, 1, 40)
    assert.ok(gap < 0.6, `never ${gap} m apart with ${budget}`)
    assert.ok(lead > 40 * 0.3 * budget, `it still gets somewhere: ${lead} s with ${budget}`)
    assert.ok(told > 0 && told < 0.85, `${told}`)
  }
})

test('the leader slows down for a slow jump, and a move by hand does not count as speed', () => {
  const pace = newPace(),
    side = { chosen: 1, trail: 0, seeking: false, loaded: true, followRate: 1, followTime: 5, leadTime: 5 },
    jump = { ...side, trail: 0.3, seeking: true }
  assert.equal(paceLeader(pace, 1000, side), 1)
  assert.equal(paceLeader(pace, 1100, jump), 1)
  assert.equal(paceLeader(pace, 1400, jump), 0.5)
  // a jump that ends with nothing to show is tried again: the wait goes on, slower once the gap is wide
  assert.equal(paceLeader(pace, 1450, { ...jump, seeking: false, loaded: false }), 0.5)
  assert.equal(paceLeader(pace, 1500, { ...jump, trail: 0.6 }), 0.25)
  assert.equal(paceLeader(pace, 1550, { ...jump, trail: 0.8 }), 0)
  assert.equal(paceLeader(pace, 1600, jump), 0.25)
  for (let now = 1700; now < 3200; now += 100) paceLeader(pace, now, jump)
  assert.equal(paceLeader(pace, 3200, jump), 0, 'after 2 seconds it stops and waits')
  assert.ok(paceLeader(pace, 3300, side) > 0)
  paceLeader(pace, 3400, { ...side, leadTime: 2 })
  assert.equal(slowedTo(pace, 1), null)
  // once the other side has ended nothing slows the leader, and nothing says so
  pace.actual = 0.5
  assert.equal(slowedTo(pace, 1), 0.5)
  assert.equal(slowedTo(restPace(pace), 1), null)
  // a side with nothing to show yet is waited for at once
  assert.equal(paceLeader(newPace(), 1000, { ...side, loaded: false }), 0)
})

test('no speed is one that Chrome refuses', () => {
  const pace = newPace(),
    side = { chosen: 0.25, loaded: true, followRate: 0.25, followTime: 5 }
  for (let i = 0; i < 400; i++) {
    const rate = paceLeader(pace, 1000 + i * 50, { ...side, trail: i < 200 ? 0.3 : [0.3, 0.6, 0.8][i % 3], seeking: i > 200 && i % 2 > 0, leadTime: 5 + i / 100 })
    assert.ok(rate === 0 || rate >= 0.0625, `${rate}`)
  }
  assert.ok(pace.share < 0.25, 'it was slow enough to ask for less')
})

test('a wait is told as a wait, and does not count in the speed after it', () => {
  const pace = newPace(),
    note = newNote(),
    said = []
  let lead = 0
  for (let ms = 0; ms < 12000; ms += 50) {
    const stop = ms >= 5000 && ms < 8000
    if (!stop) lead += 0.05
    const trail = stop ? 0.8 : 0
    paceLeader(pace, 1000 + ms, { chosen: 1, trail, seeking: stop, loaded: true, followRate: 1, followTime: lead, leadTime: lead })
    const to = steadyNote(note, 1000 + ms, slowedTo(pace, 1), false)
    if (to !== (said.at(-1)?.to ?? null)) said.push({ ms, to })
  }
  assert.deepEqual(
    said.map(({ to }) => to),
    [0, null],
  )
  assert.ok(said[0].ms <= 6200 && said[1].ms <= 9200, JSON.stringify(said))
  assert.equal(pace.waited, true)
  for (let ms = 12000; ms < 14000; ms += 50) paceLeader(pace, 1000 + ms, { chosen: 1, trail: 0, seeking: false, loaded: true, followRate: 1, followTime: lead, leadTime: lead })
  assert.equal(slowedTo(pace, 1), 0)
  assert.equal(pace.waited, false, 'nothing held the leader, so its own video is loading')
})

test('a follower waits beside a leader whose own video is loading', () => {
  const lead = drive(1, 30),
    follow = drive(1, 30),
    link = newLink()
  linkTo(link, lead, follow, 50, 50, none)
  const side = { loaded: true, leadRate: 1, stalled: true }
  assert.deepEqual({ ...keepUp(link, 1000, { ...side, shown: 53 }) }, { pause: true, seek: null }, 'it does not jump back')
  assert.ok(keepUp(link, 1200, { ...side, shown: 47 }).rate > 0, 'one that is behind still comes up')
})

test('the speed message moves in steps', () => {
  const about = (actual, chosen) => slowedTo({ actual }, chosen)
  assert.deepEqual(
    [3.1, 2.7, 1.9, 0.72, 0.31, 0.06].map((v) => about(v, 4)),
    [3, 2.5, 2, 0.75, 0.25, 0.25],
  )
  assert.deepEqual([about(0.02, 1), about(0.9, 1), about(null, 1), about(0.42, 0.5), about(0.14, 0.25)], [0, null, null, null, 0.15])
})

test('the speed message does not blink', () => {
  // two minutes of a PC around the line between slow and not slow, asked 8 times a second
  const note = newNote(),
    turns = []
  let last = null
  for (let i = 0; i < 960; i++) {
    const now = 1000 + i * 125,
      shown = steadyNote(note, now, i % 5 < 3 || i % 90 < 20 ? [0.75, 0.5][i % 2] : null, false)
    if (shown !== last) turns.push(now)
    last = shown
  }
  assert.ok(turns.length > 1, 'it does show')
  for (let i = 1; i < turns.length; i++) assert.ok(turns[i] - turns[i - 1] >= 3000, `${turns}`)
  assert.equal(steadyNote(note, 121000, 0.75, true), null, 'gone at once when the other visit has ended')
})

test('a short dip in speed says nothing, and a message goes 3 seconds after the PC keeps up again', () => {
  const note = newNote(),
    say = (from, to, value) => {
      let shown
      for (let now = from; now <= to; now += 100) shown = steadyNote(note, now, value, false)
      return shown
    }
  assert.equal(say(1000, 1800, 0.75), null)
  assert.equal(say(1900, 2500, null), null)
  assert.equal(say(2600, 3700, 0.75), 0.75)
  assert.equal(say(3800, 6700, null), 0.75)
  assert.equal(say(6800, 6900, null), null)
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

test('a video file shorter than its route ends at its own last frame', () => {
  const long = drive(1, 30),
    cut = drive(1, 30),
    link = newLink(),
    side = { frame: 199, ended: true, duration: 20 }
  assert.equal(lastFrame(cut, NaN), 299)
  assert.equal(lastFrame(cut, 30.03), 299)
  linkTo(link, long, cut, 250, 199, none)
  const past = placeOf(link, cut, side)
  assert.deepEqual([past.finished, past.last, past.notice], [true, 199, 'Last frame'])
  linkTo(link, long, cut, 100, 199, none)
  assert.equal(placeOf(link, cut, side).finished, false)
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
