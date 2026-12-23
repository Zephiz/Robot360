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
const { datePair, nearestPass, matchFrame, matchPass, newLink, linkTo, placeOf, keepUp, trailOf, JUMP_S, newPace, restPace, paceLeader, slowedTo } =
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
  assert.deepEqual({ ...keepUp(link, 1000, side) }, { seek: 206 }, `the leader plays on for ${JUMP_S} s, to 10.3 m, then waits`)
  assert.deepEqual({ ...keepUp(link, 1200, { ...side, leadRate: 2 }) }, { seek: 210 })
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

test('the leader waits for a slow jump, and a move by hand does not count as speed', () => {
  const pace = newPace(),
    side = { chosen: 1, trail: 0, seeking: false, loaded: true, followRate: 1, followTime: 5, leadTime: 5 },
    jump = { ...side, trail: 0.3, seeking: true }
  assert.equal(paceLeader(pace, 1000, side), 1)
  assert.ok(paceLeader(pace, 1100, jump) > 0)
  assert.equal(paceLeader(pace, 1400, jump), 0)
  // a jump that ends with nothing to show is tried again: the wait goes on
  assert.equal(paceLeader(pace, 1450, { ...jump, seeking: false, loaded: false }), 0)
  assert.equal(paceLeader(pace, 1500, jump), 0)
  assert.ok(paceLeader(pace, 1700, side) > 0)
  paceLeader(pace, 1800, { ...side, leadTime: 2 })
  assert.equal(slowedTo(pace, 1), null)
  // once the other side has ended nothing slows the leader, and nothing says so
  pace.actual = 0.5
  assert.equal(slowedTo(pace, 1), 0.5)
  assert.equal(slowedTo(restPace(pace), 1), null)
  // a side with nothing to show yet is waited for at once
  assert.equal(paceLeader(newPace(), 1000, { ...side, loaded: false }), 0)
})

test('a missed stop shows the pass nearest in time, and nothing beyond 3 m', () => {
  const there = drive(1, 20)
  for (let i = 0; i < 200; i++) there.rows[4 * i] = i < 100 ? i * 10 : (200 - i) * 10 // out to 10 m and back
  assert.equal(nearestPass(there, 4, 0.3, 30).frame, 40)
  assert.equal(nearestPass(there, 4, 0.3, 170).frame, 160)
  assert.ok(Math.abs(nearestPass(there, 4, 0.3, 30).d - 0.3) < 1e-9)
  const far = nearestPass(there, 16, 0, 100)
  assert.deepEqual([far.frame, far.closest, Math.round(far.d)], [-1, 100, 6])
})

test('the follower waits at its own picture of an opening stop it missed', () => {
  const lead = drive(0, 20, { from: 3 }),
    link = newLink()
  linkTo(link, lead, drive(1, 20), 5, 0, () => ({ from: 0, to: 4 }))
  assert.equal(link.waitAt, 30)
  linkTo(link, lead, drive(1, 20, { from: 9 }), 5, 0, () => ({ from: 0, to: 4 }))
  assert.equal(link.waitAt, 0, 'it never came near: its first frame')
})

test('the speed message moves in steps', () => {
  const about = (actual, chosen) => slowedTo({ actual }, chosen)
  assert.deepEqual([3.1, 2.7, 1.9, 0.72, 0.31, 0.06].map((v) => about(v, 4)), [3, 2.5, 2, 0.75, 0.25, 0.25])
  assert.deepEqual([about(0.02, 1), about(0.9, 1), about(null, 1), about(0.42, 0.5)], [0, null, null, null])
})

test('before and after follow the dates, whichever side they are on', () => {
  const nov = { start: '2026-11-04T10:00:00', label: '4 Nov 2026, 10:00' },
    dec = { start: '2026-12-10T10:00:00', label: '10 Dec 2026, 10:00' },
    later = { start: '2026-12-10T15:30:00', label: '10 Dec 2026, 15:30' },
    words = (a, b) => datePair(a, b)?.map((q) => q.text)
  assert.deepEqual(words(nov, dec), ['Before · 4 Nov 2026', 'After · 10 Dec 2026'])
  assert.deepEqual(words(dec, nov), ['After · 10 Dec 2026', 'Before · 4 Nov 2026'])
  assert.deepEqual(words(dec, later), ['Before · 10 Dec 2026, 10:00', 'After · 10 Dec 2026, 15:30'])
  assert.equal(words(dec, dec), undefined)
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
