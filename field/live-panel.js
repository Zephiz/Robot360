// The live previews: LiDAR, front camera and rear camera. Each one is opened, closed and enlarged on its own, and
// nothing is saved. Every preview asks for one picture at a time, so a slow connection shows fewer pictures and
// leaves room for Stop.
import { byId, button, el } from './panel-view.js'
import { LEVEL, createCloud, unpack } from './live-cloud.js'
import { aiElsewhere, aiWatches, closeAi, createBoxes } from './live-ai.js'
import { hearAi, openAi, paintAi } from './live-ai.js'

const dialog = byId('live')
const choice = byId('liveChoice')
const views = byId('liveViews')
const NAMES = { lidar: 'LiDAR', front: 'Front camera', rear: 'Rear camera' }
const OPEN = 'robot360-live'
const LATE_MS = 3000
let available = []
let state = null
const tiles = new Map()

// A stop goes first. A browser has few connections to one address, and they are shared by all of its windows, so every
// window drops its requests and asks for no picture for a moment.
const QUIET_MS = 2000
const windows = new BroadcastChannel('robot360-stop')
let room = new AbortController()
let quietUntil = 0
function makeRoom() {
  quietUntil = performance.now() + QUIET_MS
  room.abort()
  room = new AbortController()
}
addEventListener('robot360-stop', () => {
  makeRoom()
  windows.postMessage('')
})
windows.onmessage = makeRoom

const wait = (ms, stop) =>
  new Promise((done) => {
    const timer = setTimeout(done, ms)
    stop.addEventListener('abort', () => {
      clearTimeout(timer)
      done()
    })
  })
const awake = () =>
  document.hidden
    ? new Promise((done) =>
        document.addEventListener('visibilitychange', done, { once: true }),
      ).then(awake)
    : null
// On a dead line, every new request keeps one of the browser's few connections busy, and Stop needs one. So nothing is
// asked here until something has been answered again. The page asks for the robot's status all the time.
const DEAD_MS = 4000
let heardAt = 0
let awokeAt = 0
const isFree = () => performance.now() > quietUntil && performance.now() - heardAt < DEAD_MS
const isDead = () => performance.now() - Math.max(heardAt, awokeAt) > DEAD_MS + 1000
async function free(stop) {
  while (!stop.aborted && !isFree()) await wait(100, stop)
}

// Every question carries the name of this page and a number. One that hung on its way can arrive after the page has said
// that it needs a preview no longer, and the robot then knows that it is old.
const page = Math.random().toString(36).slice(2)
let no = 0
// The AI: the last question from before it was switched on, and whether the robot still has to hear of that tap
const tap = { after: 0, isNew: false }

// The usual way there and back makes no answer older. It rises slowly, for a phone that goes further away.
const MOST_USUAL_MS = 500
const usual = { ms: MOST_USUAL_MS, at: 0 }
function delayed(way) {
  const now = performance.now()
  usual.ms = Math.min(way, usual.ms + (now - usual.at) / 200, MOST_USUAL_MS)
  usual.at = now
  return way - usual.ms
}

// Asks, and reads the answer to its end. It gives up after `limit`, when `stop` aborts and when a stop drops all requests.
async function get(path, stop, limit, read, options) {
  const { signal: dropped } = room
  const abort = new AbortController()
  const end = () => abort.abort()
  const signals = [stop, dropped]
  for (const s of signals) s.addEventListener('abort', end)
  if (signals.some((s) => s.aborted)) end()
  await free(abort.signal)
  const timer = setTimeout(end, limit)
  try {
    const began = performance.now()
    const answer = await fetch(path, { cache: 'no-store', signal: abort.signal, ...options })
    heardAt = performance.now()
    return await read(answer, performance.now() - began)
  } catch (e) {
    throw dropped.aborted ? Object.assign(Error(), { dropped: true }) : e
  } finally {
    clearTimeout(timer)
    for (const s of signals) s.removeEventListener('abort', end)
  }
}
const ask = (params, stop, { limit = 12000, rest = 0 } = {}) => {
  const mine = ++no
  const hear = (says, late) => {
    // What was asked before the tap is about the time before it
    if (!says || mine <= tap.after) return
    tap.isNew = false
    hearAi(says, late, rest)
  }
  const read = async (r, waited) => {
    if (r.status === 401) throw Object.assign(Error('Sign in again to go on.'), { signedOut: true })
    const about = JSON.parse(r.headers.get('X-Live'))
    // What the robot's computer didn't need itself was the way
    const way = (held) => delayed(Math.max(0, waited - (held ?? waited)))
    if (about) {
      const late = way(about.held)
      // It comes ahead of the picture, which can take a while
      hear(about.ai, late)
      const began = performance.now()
      const data = await r.arrayBuffer()
      return { about, data, late, took: performance.now() - began }
    }
    const answer = await r.json()
    if (answer.ai) hear(answer.ai, way(answer.held))
    if (!r.ok) throw Object.assign(Error(answer.error), { answered: true })
    return answer
  }
  return get('/live?' + new URLSearchParams({ ...params, by: page, no: mine }), stop, limit, read)
}

// The robot can be wrong about its place without a word in its live positions. Its navigation tells, and both have to
// say the same place.
async function located([x, y], stop) {
  const { pose } = await get('/routes?op=status', stop, 8000, (r) => (r.ok ? r.json() : {}))
  return pose?.loc === 0 && !(pose.age > 5) && Math.hypot(pose.x - x, pose.y - y) < 2
}

// Follows one source for as long as its preview is open
async function follow(tile, stop) {
  let after = 0
  while (!stop.aborted) {
    await awake()
    // What to ask for is decided after that
    if (!isFree()) {
      if (isDead()) tile.say('No connection to the robot. Trying again.')
      await wait(100, stop)
      continue
    }
    // Behind a preview that fills the screen
    if (tile.covered) {
      await wait(200, stop)
      continue
    }
    // One yes counts for the recording that goes on now. The robot remembers it.
    const { anyway } = tile
    try {
      const {
        about,
        data,
        late,
        took,
        waiting,
        ask: question,
      } = await ask(
        {
          ...{ view: tile.name, after, ai: aiWatches() },
          ...(anyway && { anyway: 1 }),
          ...(tap.isNew && { tapped: 1 }),
        },
        ...[stop, { rest: tile.rest }],
      )
      if (anyway) tile.anyway = false
      if (!about) {
        if (waiting === 'No new picture.') tile.isStill()
        else tile.say(waiting, question && !tile.anyway)
        // It asks on meanwhile, for the AI and because the recording can end
        if (question && !tile.anyway) await Promise.race([tile.allowed(stop), wait(1000, stop)])
        else await wait(300, stop)
        continue
      }
      try {
        await tile.show(about, data)
      } catch {
        // The connection is fine
        throw Object.assign(Error('This picture cannot be shown. Trying again.'), {
          answered: true,
        })
      }
      if (stop.aborted) return
      after = about.n
      // On a weak connection the line is left free for as long as a picture filled it, so that Stop gets through
      tile.rest = took > 20 ? Math.min(took, 2000) : 0
      tile.seen({ ...about, age: about.age + late + took })
      if (tile.rest) await wait(tile.rest, stop)
    } catch (e) {
      if (stop.aborted) return
      if (e.dropped) continue
      if (e.signedOut) return tile.say(e.message)
      tile.say(e.answered ? e.message : 'No connection to the robot. Trying again.')
      await wait(1500, stop)
    }
  }
}

function makeTile(name) {
  const box = el('section', '', 'live-view')
  box.dataset.view = name
  box.setAttribute('aria-label', NAMES[name])
  const canvas = el('canvas')
  const note = el('p', 'Connecting…', 'live-note')
  note.setAttribute('role', 'status')
  const label = el('span', NAMES[name], 'live-label')
  const anyway = button('Show anyway', () => {
    tile.anyway = true
    anyway.hidden = true
    tile.go?.()
  })
  anyway.hidden = true
  const message = el('div', '', 'live-message')
  message.append(note, anyway)
  const enlarge = button(
    '',
    () => setFull(box.classList.contains('full') ? null : name),
    'live-full',
  )
  const top = el('div', '', 'live-top')
  top.append(label, enlarge)
  box.append(canvas, message, top)
  let lastAt = 0
  let slept = false
  const close = new AbortController()
  const tile = {
    ...{ name, box, canvas, anyway: false, rest: 0 },
    say(text, question = false) {
      // The same words again would be read out again
      if (note.textContent !== text) note.textContent = text
      message.hidden = !text
      anyway.hidden = !question
      if (text) tile.mark?.()
    },
    isLate,
    // The robot answers, but has no new picture. So any other message is over.
    isStill() {
      if (!saysLate()) tile.say('')
      isLate()
    },
    allowed: (stop) =>
      new Promise((done) => {
        tile.go = done
        stop.addEventListener('abort', done)
      }),
    // After a sleep, the last picture is not one of now
    wake() {
      slept = true
      isLate()
    },
    seen({ recording, n, age }) {
      lastAt = performance.now() - age
      slept = false
      tile.say('')
      isLate()
      box.dataset.n = n
      label.textContent = NAMES[name] + (recording ? ' · recording, 1 picture a second' : '')
    },
    cover(on) {
      // What it showed before that is not a picture of now either
      if (tile.covered && !on) slept = true
      tile.covered = on
      isLate()
    },
    full(on) {
      box.classList.toggle('full', on)
      enlarge.textContent = on ? 'Smaller' : 'Full screen'
      enlarge.setAttribute('aria-pressed', String(on))
    },
    close() {
      close.abort()
      clearInterval(timer)
      tile.end?.()
      box.remove()
    },
  }
  tile.full(false)
  const saysLate = () => /^(No new|Waiting for a new) picture/.test(note.textContent)
  // An old picture must not look like a live one
  function isLate() {
    const age = performance.now() - lastAt
    const late = !!lastAt && (tile.covered || slept || age > LATE_MS + tile.rest)
    box.classList.toggle('late', late)
    if (!late || !(message.hidden || saysLate())) return
    // Behind a preview that fills the screen, nothing is asked for
    if (tile.covered || slept) tile.say('Waiting for a new picture.')
    else tile.say(`No new picture for ${Math.round(age / 1000)} s.`)
  }
  const timer = setInterval(isLate, 250)
  if (name === 'lidar') lidar(tile, close.signal)
  else camera(tile)
  void follow(tile, close.signal)
  return tile
}

function camera(tile) {
  const draw = tile.canvas.getContext('2d')
  tile.mark = createBoxes(tile.box)
  tile.canvas.setAttribute('role', 'img')
  tile.canvas.setAttribute('aria-label', NAMES[tile.name] + ', live picture')
  tile.show = async (about, data) => {
    const picture = await createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
    if (tile.canvas.width !== picture.width) tile.canvas.width = picture.width
    if (tile.canvas.height !== picture.height) tile.canvas.height = picture.height
    draw.drawImage(picture, 0, 0)
    tile.mark(about.boxes, picture.width / picture.height)
    picture.close()
  }
}

function lidar(tile, stop) {
  let cloud
  try {
    cloud = createCloud(tile.canvas)
  } catch (e) {
    tile.show = async () => {}
    tile.seen = () => tile.say(e.message)
    return
  }
  tile.cloud = cloud
  tile.canvas.tabIndex = 0
  tile.canvas.setAttribute('role', 'img')
  tile.canvas.setAttribute(
    'aria-label',
    'Live LiDAR points. Drag to look around. In the free view, the arrow keys move you.',
  )
  const tools = el('div', '', 'live-tools')
  const pick = (id, text) => {
    const b = button(text, () => cloud.setView(id))
    b.dataset.look = id
    return b
  }
  const looks = [pick('robot', 'Robot'), pick('free', 'Free'), pick('top', 'Top')]
  let noCeiling = true
  const toggle = (text, on, change) => {
    const b = button(text, () => {
      on = !on
      b.setAttribute('aria-pressed', String(on))
      change(on)
    })
    b.setAttribute('aria-pressed', String(on))
    return b
  }
  const ceiling = toggle('No ceiling', noCeiling, (on) => cloud.setNoCeiling((noCeiling = on)))
  const saved = toggle('Saved map', false, showMap)
  saved.hidden = !state.live.map
  tools.append(...looks, el('i'), ceiling, saved)
  tile.box.append(tools)
  const paint = () => {
    for (const b of looks) b.setAttribute('aria-pressed', String(b.dataset.look === cloud.view))
    looks[2].textContent = cloud.away ? 'Top · back to robot' : 'Top'
  }
  cloud.onChange(paint)
  paint()
  tile.end = () => cloud.close()
  let latest = null
  tile.show = async (about, data) => {
    if (stop.aborted) return
    latest = about
    cloud.add(unpack(data), about)
  }

  // ---- The saved map, faintly behind the live points
  let wanted = null // changes with every tap
  let loaded = ''
  const problem = el('p', '', 'live-hint')
  problem.hidden = true
  tile.box.append(problem)
  const tell = (text) => {
    problem.textContent = text
    problem.hidden = !text
  }
  async function showMap(on) {
    wanted = on && {}
    cloud.showMap(on)
    tell('')
    if (on) await place(wanted)
  }
  async function place(own) {
    while (wanted === own && !stop.aborted) {
      const { activeMap } = state
      try {
        if (!activeMap) tell('No map is loaded on the robot.')
        else if (activeMap !== loaded) {
          // The map before it belongs to another place
          cloud.placeMap(null)
          tell('Loading the saved map…')
          const { about, data, waiting } = await ask(
            { view: 'map', map: activeMap },
            // Preparing it can take a while
            ...[stop, { limit: 130000 }],
          )
          if (wanted !== own) return
          if (!about) tell(waiting)
          else {
            cloud.setMap({ ...about, points: unpack(data) })
            loaded = activeMap
          }
        }
        if (activeMap && loaded === activeMap) {
          // The live points and the map share one frame, but only while the robot knows its place on the map
          const known = latest?.frame === 'map' && (await located(latest.pose, stop))
          cloud.placeMap(known ? LEVEL : null)
          tell(
            known || !latest
              ? ''
              : 'The robot does not know where it is on this map, so the map stays hidden.',
          )
        } else cloud.placeMap(null)
      } catch (e) {
        if (stop.aborted || wanted !== own) return
        if (e.dropped) continue
        tell(e.answered ? e.message : 'The saved map could not be loaded. Trying again.')
      }
      await wait(1000, stop)
    }
  }
}

// ---- The screen
const opened = () => [...tiles.keys()]
function remember() {
  try {
    localStorage.setItem(OPEN, opened().join())
  } catch {
    // Private windows can refuse it. The screen then starts with the LiDAR.
  }
}
function setFull(name) {
  for (const [id, tile] of tiles) {
    tile.full(id === name)
    tile.cover(!!name && id !== name)
  }
  views.classList.toggle('one-full', !!name)
  dialog.classList.toggle('full', !!name)
  placeAi(name)
  // The whole screen is enlarged, not the picture alone, so Stop stays on it. A browser refuses this for the dialog
  // itself. An iPhone has no such mode for pages: there the preview fills the page.
  if (name && !document.fullscreenElement)
    byId('liveScreen')
      .requestFullscreen?.()
      .catch(() => {})
  if (!name && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
}
document.addEventListener('fullscreenchange', () => {
  const full = dialog.classList.contains('full')
  if (!document.fullscreenElement && full) setFull(null)
  // Somebody was faster than the browser. Left like this, the closed screen would take every tap on the page.
  if (!full && document.fullscreenElement === byId('liveScreen'))
    document.exitFullscreen().catch(() => {})
})

// ---- The AI. It is off whenever this screen opens, and while it is off on every screen, nothing of it runs on the robot.
// The robot switches it off too, on every screen.
const ENDED = {
  walk: 'AI off, the robot may be walking. Tap AI again when it stands.',
  record: 'AI off during a recording. Tap AI again after it.',
  away: 'AI off after a break. Tap AI to start it again.',
}
const aiButton = button('AI', () => (aiWatches() ? endAi() : setAi(true)))
aiButton.setAttribute('aria-label', 'AI detection and decision')
function endAi(why) {
  setAi(false, ENDED[why])
  void leave('ai')
}
function setAi(on, why) {
  if (on) openAi(state.live.ai, () => tiles.size > 0, endAi)
  else closeAi(why)
  Object.assign(tap, { after: no, isNew: on })
  aiButton.setAttribute('aria-pressed', String(on))
  dialog.classList.toggle('ai-on', on)
}
// What this page no longer needs ends on the robot within three seconds, unless another page wants it. Without this,
// the robot only notices later that nobody asks any more. On a dead line every request keeps one of the browser's few
// connections busy, and Stop needs one. So only one of these is under way at a time, and a stop ends it.
const LEAVE_MS = 3000
const over = new Set()
let leaving = false
async function leave(...names) {
  for (const n of names) over.add(n)
  if (leaving) return
  leaving = true
  while (over.size) {
    const isOpen = (n) =>
      !document.hidden && tiles.size && (n === 'ai' ? aiWatches() : tiles.has(n))
    // Somebody can have opened it again meanwhile
    const left = [...over].filter((n) => !isOpen(n))
    over.clear()
    if (!left.length) break
    const params = {
      left: left.filter((n) => n !== 'ai'),
      ai: left.includes('ai') ? state.live.ai : '',
    }
    const path = '/live?' + new URLSearchParams({ ...params, by: page, no: ++no })
    try {
      await get(path, new AbortController().signal, LEAVE_MS, () => {}, { keepalive: true })
    } catch (e) {
      if (e.dropped) for (const n of left) over.add(n)
    }
  }
  leaving = false
}
// Beside the previews, and beside Smaller when one fills the screen
function placeAi(full) {
  if (!state?.live?.ai.length) return aiButton.remove()
  const focused = document.activeElement === aiButton
  if (full) tiles.get(full).box.querySelector('.live-full').before(aiButton)
  else choice.append(aiButton)
  if (focused) aiButton.focus({ preventScroll: true })
}
// A closed or sleeping screen keeps nothing running, and what it showed before is not about now
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return tiles.size && void leave(...tiles.keys(), 'ai')
  awokeAt = performance.now()
  for (const tile of tiles.values()) tile.wake()
})
function toggle(name) {
  if (tiles.has(name)) {
    if (tiles.get(name).box.classList.contains('full')) setFull(null)
    tiles.get(name).close()
    tiles.delete(name)
    void leave(name, ...(tiles.size ? [] : ['ai']))
  } else {
    tiles.set(name, makeTile(name))
    // Always in the same order, whichever was opened first
    views.append(...available.filter((n) => tiles.has(n)).map((n) => tiles.get(n).box))
  }
  remember()
  paint()
}
function paint() {
  for (const b of choice.querySelectorAll('[data-view]'))
    b.setAttribute('aria-pressed', String(tiles.has(b.dataset.view)))
  views.dataset.count = tiles.size
  let empty = views.querySelector('.live-empty')
  if (!tiles.size && !empty) {
    empty = el('p', 'Choose what you want to see.', 'live-empty')
    views.append(empty)
  } else if (tiles.size) empty?.remove()
  paintAi()
}

export function openLive() {
  if (dialog.open || !state?.live) return
  clear()
  available = state.live.views
  dialog.showModal()
  choice.replaceChildren(
    ...available.map((name) => {
      const b = button(NAMES[name], () => toggle(name))
      b.dataset.view = name
      return b
    }),
  )
  const { ai } = state.live
  choice.hidden = available.length < 2 && !ai.length
  placeAi()
  setAi(false)
  let last = null
  try {
    last = localStorage.getItem(OPEN)
  } catch {
    // as above
  }
  // What the AI says belongs together with what the front camera sees
  const first = (last ?? (ai.length ? 'lidar,front' : 'lidar'))
    .split(',')
    .filter((n) => available.includes(n))
  for (const name of first.length ? first : available.slice(0, 1)) toggle(name)
}
export function closeLive() {
  if (dialog.open) dialog.close()
}
function clear() {
  const names = opened()
  setFull(null)
  for (const tile of tiles.values()) tile.close()
  tiles.clear()
  closeAi()
  if (names.length) void leave(...names, 'ai')
  views.replaceChildren()
}
// A busy phone says so late. By then the screen can be open again.
dialog.onclose = () => dialog.open || clear()
byId('liveDone').onclick = () => {
  if (dialog.classList.contains('full')) setFull(null)
  dialog.close()
}
// Escape and the phone's Back leave the large picture first
dialog.oncancel = (e) => {
  if (!dialog.classList.contains('full')) return
  e.preventDefault()
  setFull(null)
}
// What Field says every second or two
export function updateLive(s) {
  state = s
  heardAt = performance.now()
  byId('liveButton').hidden = !s.live
  if (dialog.open) aiElsewhere(!!s.live?.aiOn)
  byId('liveOffline').hidden = true
}
export function liveOffline(text) {
  byId('liveOffline').textContent = text
  byId('liveOffline').hidden = false
}
byId('liveButton').onclick = openLive
