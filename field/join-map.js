import { el, zoomable } from './panel-view.js'

const NEW_FLOOR = [186, 222, 247],
  NEW_WALL = [0, 98, 190]

async function load(session, version, signal) {
  const query = new URLSearchParams({ op: 'grid', session, version })
  const reply = await fetch('/joins?' + query, { cache: 'no-store', signal })
  if (!reply.ok) throw Error((await reply.json()).error)
  const get = (name) => reply.headers.get(name)
  const width = +get('X-Grid-Width'),
    height = +get('X-Grid-Height'),
    // Metres per picture dot. A large map is sent with fewer dots.
    step = +get('X-Grid-Resolution') * (+get('X-Grid-Step') || 1)
  const [left, bottom] = get('X-Grid-Origin').split(',').map(Number)
  const top = bottom + (+get('X-Source-Height') || height) * +get('X-Grid-Resolution')
  const cells = new Uint8Array(await reply.arrayBuffer())
  if (cells.length !== width * height) throw Error('Incomplete map preview.')
  return {
    width,
    height,
    cells,
    x: (metres) => (metres - left) / step,
    y: (metres) => (top - metres) / step,
    metres: (i, j) => [left + (i + 0.5) * step, top - (j + 0.5) * step],
  }
}

// The floor plan of one version. With `before`, everything that version did not know yet is blue, and so are walls that
// stand in its open floor. Those show a walk that is in the wrong place.
// `objects` are drawn as numbered boxes. Returns a function that marks the ones to be removed.
export async function joinedMap(host, { session, version, before, objects = [], signal }) {
  const [now, old] = await Promise.all([
    load(session, version, signal),
    before ? load(session, before, signal) : null,
  ])
  const canvas = el('canvas')
  canvas.width = now.width
  canvas.height = now.height
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', old ? 'Floor plan with the new part in blue' : 'Floor plan')
  const ctx = canvas.getContext('2d'),
    img = ctx.createImageData(now.width, now.height)
  const same = (i, j, wall) => {
    const [x, y] = now.metres(i, j),
      u = Math.floor(old.x(x)),
      v = Math.floor(old.y(y))
    if (u < 0 || v < 0 || u >= old.width || v >= old.height) return false
    const was = old.cells[v * old.width + u]
    return was !== 128 && !(wall && was > 128)
  }
  for (let j = 0, at = 0; j < now.height; j++)
    for (let i = 0; i < now.width; i++, at++) {
      const value = now.cells[at]
      const colour =
        old && value !== 128 && !same(i, j, value < 128)
          ? value < 128
            ? NEW_WALL
            : NEW_FLOOR
          : [value, value, value]
      img.data.set([...colour, 255], at * 4)
    }
  function draw(removed = new Set()) {
    ctx.putImageData(img, 0, 0)
    const size = Math.max(9, now.width / 26)
    ctx.lineWidth = Math.max(1, now.width / 220)
    ctx.font = `700 ${size}px system-ui, sans-serif`
    objects.forEach(({ id, centre, size: [w, d] }, index) => {
      const x0 = now.x(centre[0] - w / 2),
        x1 = now.x(centre[0] + w / 2),
        y0 = now.y(centre[1] + d / 2),
        y1 = now.y(centre[1] - d / 2),
        room = ctx.lineWidth * 2
      ctx.strokeStyle = ctx.fillStyle = '#b5261e'
      if (removed.has(id)) {
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(x0 - room, y0 - room, x1 - x0 + 2 * room, y1 - y0 + 2 * room)
        ctx.fillStyle = '#b5261e'
        ctx.setLineDash([ctx.lineWidth * 2, ctx.lineWidth * 2])
      }
      ctx.strokeRect(x0 - room, y0 - room, x1 - x0 + 2 * room, y1 - y0 + 2 * room)
      ctx.setLineDash([])
      ctx.fillText(String(index + 1), x1 + 2 * room, y0 + size / 2)
    })
  }
  draw()
  zoomable(canvas, host)
  if (old) {
    const legend = el('p', '', 'join-legend')
    legend.append(el('span', 'The map as it was', 'was'), el('span', 'The new part', 'new'))
    if (objects.length) legend.append(el('span', 'Seems to be gone', 'gone'))
    host.append(legend)
  }
  return draw
}
