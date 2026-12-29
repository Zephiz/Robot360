// The live previews: LiDAR, front camera and rear camera. Each one is opened, closed and enlarged on its own, and
// nothing is saved. Every preview asks for one picture at a time, so a slow connection shows fewer pictures and
// leaves room for Stop.
import { byId, button, el } from './panel-view.js'
import { LEVEL, createCloud, unpack } from './live-cloud.js'

const dialog = byId('live')
const choice = byId('liveChoice')
const views = byId('liveViews')
const NAMES = { lidar: 'LiDAR', front: 'Front camera', rear: 'Rear camera' }
const OPEN = 'robot360-live'
const LATE_MS = 3000
let signal = null // ends every request of this screen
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

async function get(path, stop, limit) {
  for (let left; (left = quietUntil - performance.now()) > 0;) await wait(left, stop)
  return fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.any([stop, room.signal, AbortSignal.timeout(limit)]),
  })
}
async function ask(params, stop, limit = 12000) {
  const r = await get('/live?' + new URLSearchParams(params), stop, limit)
  if (r.status === 401) throw Object.assign(Error('Sign in again to go on.'), { signedOut: true })
  if (r.headers.get('X-Live')) return { about: JSON.parse(r.headers.get('X-Live')), r }
  const data = await r.json()
  if (!r.ok) throw Object.assign(Error(data.error), { answered: true })
  return data
}

// The robot can be wrong about its place without a word in its live positions. Its navigation tells, and both have to
// say the same place.
async function located([x, y], stop) {
  const r = await get('/routes?op=status', stop, 8000)
  const { pose } = r.ok ? await r.json() : {}
  return pose?.loc === 0 && !(pose.age > 5) && Math.hypot(pose.x - x, pose.y - y) < 2
}

// Follows one source for as long as its preview is open
async function follow(tile, stop) {
  let after = 0
  while (!stop.aborted) {
    await awake()
    // Behind a preview that fills the screen
    if (tile.covered) {
      await wait(200, stop)
      continue
    }
    try {
      const {
        about,
        r,
        waiting,
        ask: question,
      } = await ask({ view: tile.name, after, ...(tile.anyway && { anyway: 1 }) }, stop)
      if (!about) {
        tile.say(waiting, question)
        if (question) await tile.allowed(stop)
        else await wait(300, stop)
        continue
      }
      await tile.show(about, r)
      if (stop.aborted) return
      after = about.n
      tile.seen(about)
    } catch (e) {
      if (stop.aborted) return
      if (quietUntil > performance.now()) continue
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
  const close = new AbortController()
  const tile = {
    ...{ name, box, canvas, anyway: false },
    say(text, question = false) {
      note.textContent = text
      message.hidden = !text
      anyway.hidden = !question
    },
    allowed: (stop) =>
      new Promise((done) => {
        tile.go = done
        stop.addEventListener('abort', done)
      }),
    seen({ recording, n }) {
      lastAt = performance.now()
      tile.say('')
      box.dataset.n = n
      label.textContent = NAMES[name] + (recording ? ' · recording, 1 picture a second' : '')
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
  // An old picture must not look like a live one
  const timer = setInterval(() => {
    if (tile.covered) lastAt &&= performance.now()
    const late = lastAt && performance.now() - lastAt > LATE_MS
    box.classList.toggle('late', !!late)
    if (late && message.hidden)
      tile.say(`No new picture for ${Math.round((performance.now() - lastAt) / 1000)} s.`)
    else if (late && /^No new picture/.test(note.textContent))
      note.textContent = `No new picture for ${Math.round((performance.now() - lastAt) / 1000)} s.`
  }, 1000)
  if (name === 'lidar') lidar(tile, close.signal)
  else camera(tile)
  void follow(tile, AbortSignal.any([signal.signal, close.signal]))
  return tile
}

function camera(tile) {
  const draw = tile.canvas.getContext('2d')
  tile.canvas.setAttribute('role', 'img')
  tile.canvas.setAttribute('aria-label', NAMES[tile.name] + ', live picture')
  tile.show = async (about, r) => {
    const picture = await createImageBitmap(await r.blob())
    if (tile.canvas.width !== picture.width) tile.canvas.width = picture.width
    if (tile.canvas.height !== picture.height) tile.canvas.height = picture.height
    draw.drawImage(picture, 0, 0)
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
  tile.show = async (about, r) => {
    const data = unpack(await r.arrayBuffer())
    if (stop.aborted) return
    latest = about
    cloud.add(data, about)
  }

  // ---- The saved map, faintly behind the live points
  let wanted = false
  let loaded = ''
  const problem = el('p', '', 'live-hint')
  problem.hidden = true
  tile.box.append(problem)
  const tell = (text) => {
    problem.textContent = text
    problem.hidden = !text
  }
  async function showMap(on) {
    wanted = on
    cloud.showMap(on)
    tell('')
    if (on) await place()
  }
  async function place() {
    while (wanted && !stop.aborted) {
      const { activeMap } = state
      try {
        if (!activeMap) tell('No map is loaded on the robot.')
        else if (activeMap !== loaded) {
          tell('Loading the saved map…')
          const { about, r, waiting } = await ask({ view: 'map', map: activeMap }, stop, 130000)
          if (!about) tell(waiting)
          else {
            cloud.setMap({ points: unpack(await r.arrayBuffer()), ...about })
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
        if (stop.aborted) return
        if (quietUntil > performance.now()) continue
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
    tile.covered = !!name && id !== name
  }
  views.classList.toggle('one-full', !!name)
  dialog.classList.toggle('full', !!name)
  // The whole screen is enlarged, not the picture alone, so Stop stays on it. An iPhone has no such mode for pages:
  // there the preview fills the page.
  if (name && !document.fullscreenElement) dialog.requestFullscreen?.().catch(() => {})
  if (!name && document.fullscreenElement) document.exitFullscreen?.().catch(() => {})
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && dialog.classList.contains('full')) setFull(null)
})
function toggle(name) {
  if (tiles.has(name)) {
    if (tiles.get(name).box.classList.contains('full')) setFull(null)
    tiles.get(name).close()
    tiles.delete(name)
  } else {
    tiles.set(name, makeTile(name))
    // Always in the same order, whichever was opened first
    views.append(...available.filter((n) => tiles.has(n)).map((n) => tiles.get(n).box))
  }
  remember()
  paint()
}
function paint() {
  for (const b of choice.children) b.setAttribute('aria-pressed', String(tiles.has(b.dataset.view)))
  views.dataset.count = tiles.size
  let empty = views.querySelector('.live-empty')
  if (!tiles.size && !empty) {
    empty = el('p', 'Choose what you want to see.', 'live-empty')
    views.append(empty)
  } else if (tiles.size) empty?.remove()
}

export function openLive() {
  if (dialog.open || !state?.live) return
  available = state.live.views
  signal = new AbortController()
  dialog.showModal()
  choice.replaceChildren(
    ...available.map((name) => {
      const b = button(NAMES[name], () => toggle(name))
      b.dataset.view = name
      return b
    }),
  )
  choice.hidden = available.length < 2
  let last = null
  try {
    last = localStorage.getItem(OPEN)
  } catch {
    // as above
  }
  const first = (last ?? 'lidar').split(',').filter((n) => available.includes(n))
  for (const name of first.length ? first : available.slice(0, 1)) toggle(name)
  paint()
}
export function closeLive() {
  if (dialog.open) dialog.close()
}
dialog.onclose = () => {
  const keep = opened()
  setFull(null)
  signal?.abort()
  for (const tile of tiles.values()) tile.close()
  tiles.clear()
  views.replaceChildren()
  try {
    localStorage.setItem(OPEN, keep.join())
  } catch {
    // as above
  }
}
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
  byId('liveButton').hidden = !s.live
  byId('liveOffline').hidden = true
}
export function liveOffline(text) {
  byId('liveOffline').textContent = text && 'No connection to the robot. ' + text
  byId('liveOffline').hidden = !text
}
byId('liveButton').onclick = openLive
