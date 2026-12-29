// What the AI says in the live view: a row for each camera, its decision in one line, and boxes on the camera pictures.
// It is only shown and never moves or stops the robot. The rows keep their place and height, so nothing jumps, and
// they never say that the way is free.
import { byId, button, el } from './panel-view.js'

const strip = byId('liveAi')
const spoken = byId('liveAiSay')
const decision = strip.querySelector('.ai-decision')
const NAMES = { front: 'Front', rear: 'Rear' }
const KEEP = 'robot360-boxes'
const OLD_MS = 3000 // like a picture that is late
const LINGER_MS = 2000 // a warning that comes and goes with every picture stays readable
const AGAIN_MS = 10000 // the same warning is read out again only when it was gone for this long
const SIGNS = {
  now: ['M10 1.5 19.3 18H.7z', 'M10 7v5.4M10 14.2v2'],
  look: ['M1.5 10a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0', 'M10 5v6M10 13v2.2'],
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

// ---- The switch for the boxes
let boxesOn = true
try {
  boxesOn = localStorage.getItem(KEEP) !== 'off'
} catch {
  // Private windows can refuse it
}
export const boxSwitch = button(
  '',
  () => {
    boxesOn = !boxesOn
    paintSwitch()
    try {
      localStorage.setItem(KEEP, boxesOn ? 'on' : 'off')
    } catch {
      // as above
    }
  },
  'ai-switch',
)
boxSwitch.append(el('i'), 'Boxes')
boxSwitch.setAttribute('role', 'switch')
function paintSwitch() {
  boxSwitch.setAttribute('aria-checked', String(boxesOn))
  byId('live').classList.toggle('no-boxes', !boxesOn)
}
paintSwitch()

// ---- The boxes. They belong to one picture, and are drawn together with it.
export function createBoxes(view) {
  const lay = el('div', '', 'live-boxes')
  // The rows say in words what matters
  lay.setAttribute('aria-hidden', 'true')
  const frame = el('div')
  lay.append(frame)
  view.querySelector('canvas').after(lay)
  return (boxes = [], shape = 1) => {
    frame.style.setProperty('--shape', shape)
    frame.replaceChildren(
      ...boxes.map(({ box: [x0, y0, x1, y1], name, more, level }) => {
        const mark = el('i', '', level)
        mark.append(el('span', more ? `${name}, ${more}` : name))
        mark.style.cssText = `left:${x0 * 100}%;top:${y0 * 100}%;width:${(x1 - x0) * 100}%;height:${(y1 - y0) * 100}%`
        return mark
      }),
    )
    if (boxes.length && boxesOn) placeNames(view, frame)
  }
}
// A name lies above its box, unless something else is there
function placeNames(view, frame) {
  const tile = view.getBoundingClientRect()
  const taken = [...view.querySelector('.live-top').children].map((e) => e.getBoundingClientRect())
  const places = [...frame.children].map((mark) => {
    const name = mark.firstChild.getBoundingClientRect()
    const free =
      name.top >= tile.top &&
      !taken.some(
        (t) =>
          name.right > t.left && name.left < t.right && name.bottom > t.top && name.top < t.bottom,
      )
    const below = mark.getBoundingClientRect().bottom + name.height < tile.bottom
    return [!free && (below ? 'below' : 'inside'), name.right > tile.right && 'leftwards']
  })
  places.forEach((names, i) => frame.children[i].classList.add(...names.filter(Boolean)))
}

// ---- The rows
let cameras = []
let timer = 0
let watching = () => true
const rows = new Map()

export function openAi(names, isWatching) {
  closeAi()
  cameras = names || []
  watching = isWatching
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
    rows.set(name, { row, says: null, at: -Infinity, kept: new Map(), told: new Map(), was: '' })
  }
  strip.prepend(...[...rows.values()].map((r) => r.row))
  timer = setInterval(paint, 250)
  paint()
}
export function closeAi() {
  clearInterval(timer)
  for (const { row } of rows.values()) row.remove()
  rows.clear()
  spoken.textContent = ''
}
// The cameras that the AI watches while this screen is open
export const aiWatches = () => cameras.join()

// Comes with every answer for a preview. `age` says how old the picture is that it is about.
export function hearAi(says) {
  const now = performance.now()
  for (const [name, r] of rows) {
    if (!says[name]) continue
    r.says = says[name]
    r.at = now - (r.says.age || 0)
    for (const { title, level } of r.says.warnings) r.kept.set(title, { title, level, last: now })
  }
  if (rows.size) paint()
}

function paint() {
  const now = performance.now()
  const news = []
  let says = null
  for (const [name, r] of rows) {
    const old = now - r.at > OLD_MS
    const why = !watching()
      ? 'No preview is open.'
      : old
        ? 'Waiting for an answer.'
        : r.says.why.replace(/([^.])$/, '$1.')
    if (old || !watching()) r.kept.clear()
    for (const [title, w] of r.kept) if (now - w.last > LINGER_MS) r.kept.delete(title)
    const reds = [...r.kept.values()].filter((w) => w.level === 'now')
    const rest = [...r.kept.values()].filter((w) => w.level !== 'now')
    const [first] = [...reds, ...rest]
    const more = reds.length > 1 ? `+${reds.length - 1} red` : `+${r.kept.size - 1}`
    const kind = first ? first.level : why ? 'off' : 'checking'
    const [mark, , text, count] = r.row.children
    if (r.row.className !== 'ai-row ' + kind) {
      r.row.className = 'ai-row ' + kind
      SIGNS[kind].forEach((d, i) => mark.children[i].setAttribute('d', d))
    }
    write(text, first ? first.title : why ? 'Not checking. ' + why : 'Checking. Look yourself too.')
    write(count, r.kept.size > 1 ? more : '')

    // Read out: a new red warning, and that the AI stopped checking
    const camera = NAMES[name] + ' camera: '
    for (const { title } of reds) {
      if (!(now - r.told.get(title) < AGAIN_MS)) news.push(camera + title + '.')
      r.told.set(title, now)
    }
    if (r.says && kind === 'off' && r.was !== 'off') news.push(camera + text.textContent)
    if (r.says) r.was = kind
    if (!why && r.says.decision && !(says?.at > r.at)) says = { at: r.at, ...r.says }
  }
  // A new element, so that the same words are read out again
  if (news.length) spoken.replaceChildren(el('span', news.join(' ')))
  const { text, sure, age } = says?.decision || {}
  const seconds = says && Math.round((age + now - says.at - (says.age || 0)) / 1000)
  write(
    decision.lastElementChild,
    says ? `${text}, ${Math.round(sure * 100)}% sure, ${seconds} s old` : 'none now',
  )
}
