const byId = (id) => document.getElementById(id)
const dialog = byId('panel'),
  body = byId('body'),
  problem = byId('panelError')

// Only one dialog can be open. Changing screens cancels its reads, media and polling.
const panel = {
  generation: 0,
  state: null,
  pending: false,
  timer: null,
  abort: null,
  here: null,
  back: null,
  notice: '',
  // The notice is about a run that goes on. It goes away with the run.
  noticeRun: false,
  // What went wrong, for the next screen
  alarm: '',
  broken: false,
}
function el(tag, text = '', cls = '') {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  e.textContent = text
  return e
}
function button(text, fn, cls = 'secondary') {
  const b = el('button', text, cls)
  b.onclick = fn
  return b
}
const HOLD_MS = 1000
// For a button that moves the robot or answers for it. It stays off for a moment after it appeared, moved, changed its
// words or was off, and after a tap in that time. So a tap that was meant for something else never moves the robot.
// Returns the switch for it.
function steady(b) {
  let blocked = true
  let before = ''
  let since = performance.now()
  const look = () => {
    if (panel.pending) return
    const place = Math.round(b.getBoundingClientRect().top + dialog.scrollTop)
    const now = [place, b.textContent, blocked].join('|')
    if (now !== before) since = performance.now()
    before = now
    b.disabled = blocked || performance.now() - since < HOLD_MS
  }
  b.disabled = true
  b.addEventListener(
    'click',
    (e) => {
      look()
      if (b.disabled) e.stopImmediatePropagation()
    },
    true,
  )
  // A button that is off gets no tap itself
  const touched = ({ clientX: x, clientY: y }) => {
    const { left, right, top, bottom } = b.getBoundingClientRect()
    if (b.disabled && x >= left && x <= right && y >= top && y <= bottom) since = performance.now()
  }
  dialog.addEventListener('pointerdown', touched, true)
  const timer = setInterval(() => {
    if (b.isConnected) return look()
    clearInterval(timer)
    dialog.removeEventListener('pointerdown', touched, true)
  }, 100)
  return (off) => {
    blocked = off
    look()
  }
}
// Marks what only the device in control may use. CSS hides it on a device that watches, and the robot refuses it too.
function control(node) {
  node.dataset.control = ''
  return node
}
const watching = () => panel.state?.control?.mine === false
function line(...nodes) {
  const box = el('div', '', 'line')
  box.append(...nodes)
  return box
}
const NO_ANSWER = 'No answer from the robot.'
function error(e) {
  if (e.name === 'AbortError') return
  // The browser's own words for a lost connection. The connection warning says it better.
  const lost = e instanceof TypeError && /fetch|network|load failed/i.test(e.message)
  // What the operator has not read yet is worth more than a lost connection
  if (lost && !problem.hidden && problem.textContent !== NO_ANSWER) return
  problem.hidden = lost && !byId('panelOffline').hidden
  problem.textContent = lost ? NO_ANSWER : e.message
}
function clean() {
  clearTimeout(panel.timer)
  panel.abort?.abort()
  panel.generation++
  body.querySelectorAll('video').forEach((v) => {
    v.pause()
    v.removeAttribute('src')
    v.load()
  })
  body.replaceChildren()
  problem.hidden = true
  panel.broken = false
}
function view(title, parent, render) {
  if (panel.pending) return
  clean()
  panel.here = () => view(title, parent, render)
  panel.back = parent
  const run = panel.generation
  panel.abort = new AbortController()
  byId('up').hidden = !parent
  byId('panelTitle').textContent = title
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  if (panel.notice) {
    const note = el('div', panel.notice, 'notice')
    if (panel.noticeRun) note.dataset.run = ''
    body.append(note)
  }
  panel.notice = ''
  panel.noticeRun = false
  problem.textContent = panel.alarm
  problem.hidden = !panel.alarm
  panel.alarm = ''
  const loading = el('p', 'Loading…')
  body.append(loading)
  Promise.resolve()
    .then(() => render(run))
    .catch((e) => {
      if (run !== panel.generation) return
      panel.broken = true
      error(e)
    })
    .finally(() => loading.remove())
}
byId('up').onclick = () => panel.back?.()
byId('dismiss').onclick = () => dialog.close()
dialog.oncancel = (e) => {
  if (panel.pending) e.preventDefault()
}
dialog.onclose = clean
// Some phones lay the keyboard over the page. The screen then shrinks to what is left, so its top stays in sight.
const seen = window.visualViewport
const fit = () => {
  const cut = seen.scale === 1 && window.innerHeight - seen.height > 80
  dialog.style.setProperty('--seen-height', cut ? seen.height + 'px' : '100%')
  dialog.style.setProperty('--seen-top', cut ? seen.offsetTop + 'px' : '0px')
}
seen?.addEventListener('resize', fit)
seen?.addEventListener('scroll', fit)
function zoomable(canvas, host = body) {
  const frame = el('div', '', 'imagebox')
  frame.append(canvas)
  let scale = 1
  const change = (n) => {
    const x = (frame.scrollLeft + frame.clientWidth / 2) / frame.scrollWidth
    const y = (frame.scrollTop + frame.clientHeight / 2) / frame.scrollHeight
    scale = Math.max(1, Math.min(8, n))
    canvas.style.width = canvas.style.height = scale * 100 + '%'
    frame.scrollLeft = x * frame.scrollWidth - frame.clientWidth / 2
    frame.scrollTop = y * frame.scrollHeight - frame.clientHeight / 2
  }
  host.append(
    frame,
    line(
      button('−', () => change(scale / 2)),
      button('Fit', () => change(1)),
      button('+', () => change(scale * 2)),
    ),
  )
}
function gridImage(result, data) {
  const canvas = el('canvas')
  canvas.width = +result.headers.get('X-Grid-Width')
  canvas.height = +result.headers.get('X-Grid-Height')
  if (data.length !== canvas.width * canvas.height) throw Error('Incomplete map preview.')
  const ctx = canvas.getContext('2d')
  const img = ctx.createImageData(canvas.width, canvas.height)
  for (let i = 0; i < data.length; i++) {
    const p = 4 * i
    img.data[p] = img.data[p + 1] = img.data[p + 2] = data[i]
    img.data[p + 3] = 255
  }
  return { canvas, ctx, img }
}

export {
  panel,
  view,
  button,
  control,
  watching,
  byId,
  body,
  el,
  line,
  gridImage,
  zoomable,
  steady,
  problem,
  NO_ANSWER,
  error,
  dialog,
  clean,
}
