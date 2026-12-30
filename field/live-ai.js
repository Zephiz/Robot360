// What the AI says in the live view: a row for each camera, its decision in one line, and boxes on the camera pictures.
// It is only shown and never moves or stops the robot. The rows keep their place and height, so nothing jumps, and
// they never say that the way is free. All of it is there only while somebody has switched the AI on.
import { byId, el } from './panel-view.js'

const strip = byId('liveAi')
const spoken = byId('liveAiSay')
const decision = strip.querySelector('.ai-decision')
const ended = strip.querySelector('.ai-ended')
const NAMES = { front: 'Front', rear: 'Rear' }
const OLD_MS = 3000 // like a picture that is late
const WAITED_MS = 2000 // a shorter gap in the answers is not read out
const LINGER_MS = 2000 // a warning that comes and goes with every picture stays readable
const ENDS_MS = 4000 // the robot takes this long to notice that this screen has switched it off
const AGAIN_MS = 10000 // the same warning is read out again only when it was gone for this long
const SIGNS = {
  now: ['M10 1.5 19.3 18H.7z', 'M10 7v5.4M10 14.2v2'],
  look: ['M1.5 10a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0', 'M10 5v6M10 13v2.2'],
  starts: ['', 'M5 10h.1M10 10h.1M15 10h.1'],
  checking: ['', 'M6 10a4 4 0 1 0 8 0a4 4 0 1 0-8 0'],
  off: ['', 'M2.5 10a7.5 7.5 0 1 0 15 0a7.5 7.5 0 1 0-15 0M4.8 4.8l10.4 10.4'],
}
function sign() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 20 20')
  svg.setAttribute('aria-hidden', 'true')
  for (let i = 0; i < 2; i++)
    svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'))
  return svg
}
const write = (node, text) => {
  if (node.textContent !== text) node.textContent = text
}

// ---- The boxes. They belong to one picture, and are drawn together with it.
export function createBoxes(view) {
  const lay = el('div', '', 'live-boxes')
  // The rows say in words what matters
  lay.setAttribute('aria-hidden', 'true')
  const frame = el('div')
  lay.append(frame)
  view.querySelector('canvas').after(lay)
  let shape = 1
  // The boxes take the place that the picture has in its preview
  const fit = () => {
    const width = Math.min(lay.clientWidth, lay.clientHeight * shape)
    frame.style.cssText = `width:${width}px;height:${width / shape}px`
    placeNames(view, frame)
  }
  // Also after they were hidden
  new ResizeObserver(fit).observe(lay)
  return (boxes = [], pictureShape = shape) => {
    shape = pictureShape
    frame.replaceChildren(
      ...boxes.map(({ box: [x0, y0, x1, y1], name, more, level }) => {
        const mark = el('i', '', level)
        mark.append(el('span', more ? `${name}, ${more}` : name))
        mark.style.cssText = `left:${x0 * 100}%;top:${y0 * 100}%;width:${(x1 - x0) * 100}%;height:${(y1 - y0) * 100}%`
        return mark
      }),
    )
    fit()
  }
}
// A name lies above its box, unless something else is there, and never reaches out of the preview
function placeNames(view, frame) {
  const marks = [...frame.children]
  if (!marks.length || !frame.clientWidth) return
  const tile = view.getBoundingClientRect()
  const taken = [...view.querySelector('.live-top').children].map((e) => e.getBoundingClientRect())
  for (const mark of marks) {
    mark.classList.remove('below', 'inside')
    mark.firstChild.style.cssText = `max-width:${tile.width}px`
  }
  const places = marks.map((mark) => {
    const name = mark.firstChild.getBoundingClientRect()
    const move = Math.max(tile.left - name.left, Math.min(0, tile.right - name.right))
    const [left, right] = [name.left + move, name.right + move]
    const free =
      name.top >= tile.top &&
      !taken.some(
        (t) => right > t.left && left < t.right && name.bottom > t.top && name.top < t.bottom,
      )
    const below = mark.getBoundingClientRect().bottom + name.height < tile.bottom
    return { move, where: free ? '' : below ? 'below' : 'inside' }
  })
  places.forEach(({ move, where }, i) => {
    if (where) marks[i].classList.add(where)
    marks[i].firstChild.style.marginLeft = move + 'px'
  })
}

// ---- The rows
let cameras = []
let timer = 0
let watching = () => true
let onEnd = () => {}
let closedAt = -Infinity
const rows = new Map()

// `whenOff` is called when the robot has switched the AI off, for a walk or a recording. It stays off until somebody
// wants it again, because it would load again in every pause of a walk.
export function openAi(names, isWatching, whenOff) {
  closeAi()
  cameras = names
  watching = isWatching
  onEnd = whenOff
  strip.hidden = !cameras.length
  if (!cameras.length) return
  for (const name of cameras) {
    const row = el('p', '', 'ai-row')
    row.dataset.camera = name
    row.append(
      sign(),
      el('span', NAMES[name]),
      el('span', '', 'ai-text'),
      el('span', '', 'ai-more'),
    )
    rows.set(name, {
      ...{ row, says: null, kept: new Map(), told: new Map() },
      ...{ opened: performance.now(), at: -Infinity, said: -Infinity, rest: 0 },
      ...{ on: performance.now(), toldOff: -Infinity }, // when it last checked, and when it was read out that it doesn't
    })
  }
  strip.prepend(...[...rows.values()].map((r) => r.row))
  timer = setInterval(paintAi, 250)
  paintAi()
}
// `why` stays there when it wasn't somebody at this screen who ended it
export function closeAi(why = '') {
  clearInterval(timer)
  for (const { row } of rows.values()) row.remove()
  rows.clear()
  cameras = []
  closedAt = performance.now()
  tell(why)
  spoken.textContent = why
}
function tell(text, isBrief = false) {
  strip.hidden = ended.hidden = !text
  strip.classList.toggle('brief', isBrief)
  decision.hidden = !!text
  ended.textContent = text
}
// Another device can have the AI on, and then it runs on the robot too
const ELSEWHERE = 'AI is on for another device.'
export function aiElsewhere(on) {
  const isTold = ended.textContent === ELSEWHERE
  if (rows.size || (on ? ended.textContent : !isTold)) return
  if (performance.now() - closedAt > ENDS_MS) tell(on ? ELSEWHERE : '', on)
}
// A phone's clock can stand still while it sleeps. What was said before that is not about now.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !rows.size) return
  for (const r of rows.values()) r.at = r.said = -Infinity
  paintAi()
})
// The cameras that the AI watches for this screen
export const aiWatches = () => cameras.join()

// Comes with every answer for a preview. `age` says how old the picture is that it is about, `ago` how old the words
// are, and `late` how much longer than usual the answer was on its way. The page leaves the line free for `rest`.
export function hearAi(says, late, rest) {
  const now = performance.now()
  if (rows.size && says.off) return onEnd(says.off)
  for (const [name, r] of rows) {
    const about = says[name]
    const said = now - late - (about?.ago || 0)
    // One that hung on its way can be older than what is there
    if (!about || said < r.said) continue
    Object.assign(r, { says: about, said, rest, at: now - late - (about.age || 0) })
    r.asked = about.decision ? now - late - about.decision.age : 0
    for (const w of about.warnings) r.kept.set(w.title, { ...w, last: now })
  }
  if (rows.size) paintAi()
}

export function paintAi() {
  const now = performance.now()
  const news = []
  let newest = null
  let near = false
  let blind = false
  for (const [name, r] of rows) {
    const old = now - r.at > OLD_MS + r.rest
    const quiet = old || !watching()
    const waits =
      r.says || now - r.opened > OLD_MS ? 'Waiting for an answer.' : 'The AI is starting.'
    const why = !watching() ? 'No preview is open.' : old ? waits : r.says.why
    // First what is true now, most urgent first, and behind it what was true a moment ago
    const current = quiet ? [] : r.says.warnings
    const isTrue = ({ title }) => current.some((w) => w.title === title)
    for (const [title, w] of r.kept)
      if (quiet || (!isTrue(w) && now - w.last > LINGER_MS)) r.kept.delete(title)
    const all = [...current, ...[...r.kept.values()].filter((w) => !isTrue(w))]
    const reds = all.filter((w) => w.level === 'now')
    const first = reds[0] || all[0]
    const others = current.filter((w) => w !== first)
    const red = others.filter((w) => w.level === 'now').length
    // Loading the AI can take a minute. That is no fault.
    const starts = /\bstarting\b/.test(why)
    const kind = first ? first.level : starts ? 'starts' : why ? 'off' : 'checking'
    near ||= all.some((w) => w.near)
    blind ||= !!why
    const [mark, , text, count] = r.row.children
    if (r.row.className !== 'ai-row ' + kind) {
      r.row.className = 'ai-row ' + kind
      SIGNS[kind].forEach((d, i) => mark.children[i].setAttribute('d', d))
    }
    write(
      text,
      first
        ? first.title
        : why
          ? (starts ? '' : 'Not checking. ') + why.replace(/([^.])$/, '$1.')
          : 'Checking. Look yourself too.',
    )
    write(count, red ? `+${red} red` : others.length ? `+${others.length}` : '')

    // Read out: a new red warning, and that the AI stopped checking
    const camera = NAMES[name] + ' camera: '
    for (const { title } of reds) {
      if (!(now - r.told.get(title) < AGAIN_MS)) news.push(camera + title + '.')
      r.told.set(title, now)
    }
    if (kind !== 'off') r.on = now
    const isNews = r.toldOff < r.on && now - r.toldOff > AGAIN_MS
    if (now - r.on > WAITED_MS && isNews) {
      news.push(camera + text.textContent)
      r.toldOff = now
    }
    // The program sends the same decision with both cameras. The newest word counts, also when it takes it back.
    if (!quiet && r.says.age !== undefined && !(newest?.said > r.said)) newest = r
  }
  // Each in an element of its own, so that the same words are read out again and one doesn't push out the other
  if (news.length) spoken.append(el('span', news.join(' ') + ' '))
  while (spoken.childElementCount > 5) spoken.firstChild.remove()
  const { text, sure } = newest?.says.decision || {}
  // Beside somebody who is close, and while a camera isn't checked, the only decision that makes sense is to wait. The
  // robot has left out a decision from before somebody was close.
  const isShown = text === 'Wait' || (text && !near && !blind)
  write(
    decision.lastElementChild,
    isShown
      ? `${text}, ${Math.round(sure * 100)}% sure, ${Math.round((now - newest.asked) / 1000)} s old`
      : 'none now',
  )
}
