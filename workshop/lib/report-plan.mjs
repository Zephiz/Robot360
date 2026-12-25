// The floor plan in a run report: the route walked, its stops, and a numbered pin for every issue in the report.
// It is part of a page that is printed, saved as one file and read on a phone, so it uses no script. The drawing is made
// twice, for a wide page and for a phone, because pins must stay readable and apart from each other on both.
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  )
const MARGIN_M = 2.5 // shown around the route and the issues
// a long corridor still gets room beside it for its pins, whichever way it runs
const WIDEST = 3,
  NARROWEST = 0.6
const SIZES = { wide: { w: 800, h: 420 }, phone: { w: 340, h: 380 } }
const PIN = 11
const GAP = 2 * PIN + 2
const MOST = 80 // numbered pins. A report is written for every visit each time a site is refreshed, so drawing stays quick
const n1 = (v) => +v.toFixed(1)

// The same three steps everywhere in the report: the label beside a picture and the pin on the plan match.
export const sevClass = (severity) => (severity >= 4 ? 's3' : severity === 3 ? 's2' : 's1')
const LEGEND = [
  ['s3', 'High or critical'],
  ['s2', 'Moderate'],
  ['s1', 'Low or minor'],
  ['done', 'Closed'],
]

// Pins sit on their issue. Where they would cover each other they are pushed apart, inside the drawing.
export function spread(pins, w, h, gap = GAP) {
  const at = pins.map((p, i) => ({
    ...p,
    px: p.x + 0.01 * Math.cos(i),
    py: p.y + 0.01 * Math.sin(i),
  }))
  for (let round = 0; round < 300; round++) {
    let moved = false
    for (let i = 0; i < at.length; i++)
      for (let j = i + 1; j < at.length; j++) {
        const dx = at[j].px - at[i].px,
          dy = at[j].py - at[i].py,
          d = Math.hypot(dx, dy) || 1e-6
        if (d >= gap - 0.5) continue
        const push = (gap - d) / 2 / d
        at[i].px -= dx * push
        at[i].py -= dy * push
        at[j].px += dx * push
        at[j].py += dy * push
        moved = true
      }
    for (const p of at) {
      p.px = Math.max(PIN + 2, Math.min(w - PIN - 2, p.px))
      p.py = Math.max(PIN + 2, Math.min(h - PIN - 2, p.py))
    }
    if (!moved) break
  }
  return at
}
// A stop's name goes beside its dot, clear of the route if it can. Without room it is left out: the stops are listed below.
function nameStops(stops, pins, w, h, bar, route) {
  const taken = [
    ...pins.map((p) => [p.px - PIN, p.py - PIN, p.px + PIN, p.py + PIN]),
    ...stops.map((s) => [s.x - 5, s.y - 5, s.x + 5, s.y + 5]),
    bar,
  ]
  const free = (b) =>
    b[0] > 2 &&
    b[1] > 2 &&
    b[2] < w - 2 &&
    b[3] < h - 2 &&
    taken.every((t) => b[2] < t[0] || b[0] > t[2] || b[3] < t[1] || b[1] > t[3])
  return stops.flatMap((s) => {
    if (!s.name) return []
    const len = s.name.length * 6.2
    const boxes = [
      [s.x + 8, s.y - 7],
      [s.x - 8 - len, s.y - 7],
      [s.x - len / 2, s.y - 22],
      [s.x - len / 2, s.y + 8],
    ]
      .map(([x, y]) => [x, y, x + len, y + 14])
      .filter(free)
    const crossed = (b) => route.some(([x, y]) => x > b[0] && x < b[2] && y > b[1] && y < b[3])
    const box = boxes.find((b) => !crossed(b)) || boxes[0]
    if (!box) return []
    taken.push(box)
    return `<text class="at" x="${n1(box[0])}" y="${n1(box[1] + 11)}">${esc(s.name)}</text>`
  })
}
// The most severe pins get their number while there is room; the rest are small dots on the same spot.
// plan: { res, origin, w, h } of the picture. path, stops and pins are in metres on that map.
export function reportPlan({ plan, src, path = [], stops = [], pins = [] }) {
  const all = [...path, ...stops.map((s) => [s.x, s.y]), ...pins.map((p) => [p.x, p.y])]
  if (!all.length) return ''
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity
  for (const [x, y] of all) {
    x0 = Math.min(x0, x - MARGIN_M)
    x1 = Math.max(x1, x + MARGIN_M)
    y0 = Math.min(y0, y - MARGIN_M)
    y1 = Math.max(y1, y + MARGIN_M)
  }
  const short = (x1 - x0) / WIDEST - (y1 - y0)
  if (short > 0) {
    y0 -= short / 2
    y1 += short / 2
  }
  const thin = (y1 - y0) * NARROWEST - (x1 - x0)
  if (thin > 0) {
    x0 -= thin / 2
    x1 += thin / 2
  }
  const W = x1 - x0,
    H = y1 - y0
  const step = Math.max(0.1, Math.hypot(W, H) / 400)
  let last = null
  const line = path.filter((p, i) => {
    if (last && i < path.length - 1 && Math.hypot(p[0] - last[0], p[1] - last[1]) < step)
      return false
    last = p
    return true
  })
  const ranked = [...pins].sort(
    (a, b) => Number(!!a.closed) - Number(!!b.closed) || b.severity - a.severity,
  )
  const draw = (kind) => {
    const k = Math.min(SIZES[kind].w / W, SIZES[kind].h / H),
      w = W * k,
      h = H * k,
      X = (x) => (x - x0) * k,
      Y = (y) => (y1 - y) * k
    const spots = ranked.map((p) => ({ ...p, x: X(p.x), y: Y(p.y) }))
    const room = Math.min(MOST, Math.floor((w * h) / (1.8 * GAP * GAP)))
    const placed = spread(spots.slice(0, room), w, h)
    const small = spots.slice(room)
    const dots = stops.map((s) => ({ ...s, x: X(s.x), y: Y(s.y) }))
    const metres = [50, 20, 10, 5, 2, 1].find((m) => m * k <= w / 4) || 1
    const bar = metres * k
    const route = line.map((p) => [X(p[0]), Y(p[1])])
    const lines = placed.filter((p) => Math.hypot(p.px - p.x, p.py - p.y) > 5)
    const link = (p, inner) =>
      `<a href="#i${esc(p.num)}"><g class="pin ${p.closed ? 'done' : sevClass(p.severity)}"><title>${esc(p.title)}</title>${inner}</g></a>`
    const dot = (p) => link(p, `<circle cx="${n1(p.x)}" cy="${n1(p.y)}" r="4"/>`)
    const pin = (p) =>
      link(
        p,
        `<circle cx="${n1(p.px)}" cy="${n1(p.py)}" r="${PIN}"/><text x="${n1(p.px)}" y="${n1(p.py + 4)}">${esc(p.num)}</text>`,
      )
    return {
      left: small.length,
      w: Math.round(w),
      svg: `<svg class="${kind}" viewBox="0 0 ${n1(w)} ${n1(h)}" role="group" aria-label="Floor plan">
${line.length > 1 ? `<polyline class="route" points="${route.map((p) => p.map(n1).join()).join(' ')}"/>` : ''}
${dots.map((s) => `<circle class="stop${s.missed ? ' missed' : ''}" cx="${n1(s.x)}" cy="${n1(s.y)}" r="4.5"/>`).join('')}
${lines.map((p) => `<path class="lead" d="M${n1(p.x)} ${n1(p.y)}L${n1(p.px)} ${n1(p.py)}"/><circle class="spot" cx="${n1(p.x)}" cy="${n1(p.y)}" r="2.5"/>`).join('')}
${nameStops(dots, placed, w, h, [6, h - 24, bar + 44, h], route).join('')}
<path class="scale" d="M10 ${n1(h - 14)}v5h${n1(bar)}v-5"/><text class="at" x="${n1(16 + bar)}" y="${n1(h - 8)}">${metres} m</text>
${small.map(dot).join('')}${placed.map(pin).reverse().join('')}</svg>`,
    }
  }
  const wide = draw('wide'),
    phone = draw('phone')
  const pct = (v) => +(100 * v).toFixed(3) + '%'
  const sheet = src
    ? `<img src="${esc(src)}" alt="" style="width:${pct((plan.w * plan.res) / W)};left:${pct((plan.origin[0] - x0) / W)};top:${pct((y1 - plan.origin[1] - plan.h * plan.res) / H)}">`
    : ''
  /** @type {Set<string>} */
  const kinds = new Set(pins.map((p) => (p.closed ? 'done' : sevClass(p.severity))))
  const key = [
    ...LEGEND.filter(([k]) => kinds.has(k)).map(
      ([k, text]) => `<span><i class="${k}"></i>${text}</span>`,
    ),
    line.length > 1 ? '<span><i class="walked"></i>Route</span>' : '',
    stops.some((s) => !s.missed) ? '<span><i class="reached"></i>Stop</span>' : '',
    stops.some((s) => s.missed) ? '<span><i class="reached missed"></i>Missed stop</span>' : '',
    ...Object.entries({ wide, phone }).map(([kind, { left }]) =>
      left
        ? `<span class="${kind}"><i class="few"></i>Issue without room for its number</span>`
        : '',
    ),
  ]
  return `<figure class="plan"><div class="sheet" style="--w:${wide.w}px;--p:${phone.w}px;aspect-ratio:${n1(W * 10)}/${n1(H * 10)}">${sheet}${wide.svg}${phone.svg}</div>
<figcaption>${key.join('')}</figcaption></figure>`
}
export const PLAN_CSS = ` .plan { margin: 0; break-inside: avoid; } .plan .sheet { position: relative; width: min(100%, calc(var(--w) * 1.14)); background: #f0f0f0; border-radius: 8px; overflow: hidden; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
 .plan img { position: absolute; display: block; max-width: none; filter: brightness(1.17); } .plan svg { position: absolute; inset: 0; width: 100%; height: 100%; } .plan svg.phone, .plan figcaption .phone { display: none; }
 .plan .route { fill: none; stroke: #2f7fd0; stroke-width: 2.5; stroke-linejoin: round; opacity: .75; } .plan .stop { fill: #fff; stroke: #2f7fd0; stroke-width: 2; } .plan .stop.missed { stroke: #b3261e; stroke-dasharray: 3 2; }
 .plan .lead { stroke: #1b1f27; stroke-width: 1; } .plan .spot { fill: #1b1f27; } .plan .scale { fill: none; stroke: #3c4350; stroke-width: 1.5; } .plan .at { font-size: 11px; fill: #3c4350; paint-order: stroke; stroke: #fff; stroke-width: 3px; stroke-linejoin: round; }
 .pin circle { stroke: #fff; stroke-width: 1.5; } .pin text { fill: #fff; font-size: 11px; font-weight: 700; text-anchor: middle; } .pin.s3 circle { fill: #b3261e; } .pin.s2 circle { fill: #a85a00; } .pin.s1 circle { fill: #56606f; } .pin.done circle { fill: #fff; stroke: #1f7a52; stroke-width: 2; } .pin.done text { fill: #1f7a52; } a:hover .pin circle, a:focus-visible .pin circle { stroke: #1b1f27; stroke-width: 2; }
 .plan figcaption { display: flex; flex-wrap: wrap; gap: 4px 16px; margin-top: 8px; color: #3c4350; font-size: 12px; } .plan figcaption span { display: inline-flex; align-items: center; gap: 6px; } .plan i { width: 11px; height: 11px; border-radius: 50%; box-sizing: border-box; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
 i.s3 { background: #b3261e; } i.s2 { background: #a85a00; } i.s1 { background: #56606f; } i.done { border: 2px solid #1f7a52; } .plan i.few { width: 7px; height: 7px; background: #56606f; } .plan i.walked { height: 3px; width: 16px; border-radius: 2px; background: #2f7fd0; } i.reached { border: 2px solid #2f7fd0; } i.reached.missed { border: 2px dashed #b3261e; }
 @media (max-width: 640px) { .plan .sheet { width: min(100%, calc(var(--p) * 1.5)); } .plan svg.wide, .plan figcaption .wide { display: none; } .plan svg.phone { display: block; } .plan figcaption .phone { display: inline-flex; } }
`
