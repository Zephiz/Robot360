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
    body.append(el('div', panel.notice, 'notice'))
    panel.notice = ''
  }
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
  problem,
  NO_ANSWER,
  error,
  dialog,
  clean,
}
