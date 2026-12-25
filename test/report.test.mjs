// The run report a client reads: what it puts first, what it leaves out, and the floor plan with its numbered pins.
// Made-up floor and visits. The report is only written here; test/sharing.test.mjs serves and downloads it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderReport, reportComments } from '../workshop/lib/site.mjs'
import { reportPlan, spread } from '../workshop/lib/report-plan.mjs'

const visit = (id, start, more = {}) => ({
  ...{ id, start, label: start.slice(8, 10) + ' Dec', kind: 'Route', floor: 'L1', route: 'loop' },
  ...{ end: start, duration: 60, map: 'old', verdict: 'pass', stopsReached: 1, stopsTotal: 2 },
  ...{ stops: [{ n: 1, t: 1, d: 0, frame: 3 }] },
  ...more,
})
// The second visit ran on a map that is turned a quarter: x there is y on the plan.
const link = { theta: 90, tx: 10, ty: 0, dz: 0 }
const site = {
  name: 'Harbour Block',
  runs: [
    visit('first', '2026-12-01T10:00:00'),
    visit('second', '2026-12-10T10:05:00', { map: 'new' }),
    visit('third', '2027-01-04T09:00:00'),
  ],
  floors: [
    {
      ...{ id: 'L1', name: 'Level 1', map: 'old', planRun: 'first' },
      maps: { old: { link: { theta: 0, tx: 0, ty: 0, dz: 0 } }, new: { link } },
      plan: { png: 'run/first/data/occ_grid.png', res: 0.05, origin: [-5, -5], w: 500, h: 400 },
      routes: [
        {
          ...{ id: 'loop', name: 'Weekly loop' },
          stops: [
            { n: 1, name: 'Pump room', x: 2, y: 3, map: 'old' },
            { n: 2, name: 'Store', x: 8, y: 3, map: 'old' },
          ],
        },
      ],
    },
  ],
}
const issue = (num, fields) => ({
  ...{ id: 'n' + num, num, category: 'Leak', status: 'Open', severity: 3, floor: 'L1' },
  ...{ firstRun: 'second', map: 'old', world: { c: [num, 4, 1] }, observations: [], comments: [] },
  ...fields,
})
const closedIn = (run) => ({ status: 'Closed', closed: { run, by: 'Aida', note: 'Fixed' } })
const doc = {
  items: [
    issue(1, { severity: 2 }),
    issue(2, { severity: 5, assignee: 'Contractor Lim', due: '2027-01-08' }),
    issue(3, { severity: 5, notes: '<b>Wet</b>', map: 'new', world: { c: [4, -2, 1] } }),
    issue(4, { firstRun: 'first', severity: 4, due: '2026-12-03', status: 'In progress' }),
    issue(5, { firstRun: 'first', ...closedIn('second'), due: '2026-12-04' }),
    issue(6, { firstRun: 'first', severity: 1, ...closedIn('third') }),
    issue(7, { firstRun: 'gone', world: undefined }),
  ],
}
const track = {
  frames: 3,
  rows: [0, 0, 0, 0, 0, -400, 0, 0, 0, -800, 0, 0],
  cloudInfo: { map: 'new' },
}
const report = (run, options) => renderReport(site, doc, run, { track, ...options })
const cells = (html, num) => new RegExp(`<tr id="i${num}">.*?</tr>`, 's').exec(html)[0]

test('findings come first, the most severe on top, and the technical details last', () => {
  const html = report('second')
  const order = [
    'Floor plan',
    'New this run',
    'Still open',
    'Closed this run',
    'Stops',
    'Technical details',
  ]
  const at = order.map((h) => html.indexOf('<h2>' + h))
  assert.ok(
    at.every((v, i) => v > (at[i - 1] ?? 0)),
    at.join(),
  )
  const rows = [...html.matchAll(/<tr id="i(\d+)"/g)].map((m) => +m[1])
  assert.deepEqual(rows, [2, 3, 1, /* still open */ 4, 7, 6, /* closed */ 5])
  assert.match(html, /Thu 10 Dec 2026, 10:05/)
  assert.match(cells(html, 2), /5 Critical/)
  assert.match(cells(html, 3), /&lt;b&gt;Wet/)
})

test('a report says when an issue is due but never who it is assigned to', () => {
  const html = report('second')
  assert.match(cells(html, 2), /Due 8 Jan 2027/)
  assert.match(cells(html, 4), /In progress.*Due 3 Dec 2026.*open 9 days, since 1 Dec 2026/s)
  assert.doesNotMatch(cells(html, 5), /Due/, 'closed')
  assert.doesNotMatch(html, /Contractor Lim/)
  assert.doesNotMatch(html, /null|undefined|NaN/)
  // An issue closed on a later visit was still open on this one.
  assert.match(cells(html, 6), /Closed later, 4 Jan 2027/)
})

test('comments go in as chosen, and only those of issues in the report are counted', () => {
  const said = (n) => Array.from({ length: n }, (_, i) => ({ by: 'Ben', text: `Word ${i + 1}.` }))
  const items = [
    issue(1, { comments: said(5) }),
    issue(2, { firstRun: 'first', ...closedIn('second'), comments: said(1) }),
    // closed on the visit before, so not in this report
    issue(3, { firstRun: 'first', ...closedIn('first'), comments: said(4) }),
  ]
  const words = (comments) =>
    (renderReport(site, { items }, 'second', { track, comments }).match(/Word \d/g) || []).length
  assert.equal(reportComments(site, { items }, 'second'), 6)
  assert.deepEqual([words('all'), words('none'), words()], [6, 0, 4])
  assert.equal(reportComments(site, { items: doc.items }, 'second'), 0)
})

test('the plan has a pin for every issue, moved onto the map of the plan', () => {
  const html = report('second')
  const plan = /<svg class="wide".*?<\/svg>/s.exec(html)[0]
  const pins = [...plan.matchAll(/href="#i(\d+)"/g)].map((m) => +m[1]).sort()
  assert.deepEqual(pins, [1, 2, 3, 4, 5, 6])
  assert.match(html, /Without a place on the plan: #7\./)
  assert.match(html, /<img src="\/run\/first\/data\/occ_grid\.png"/)
  assert.match(plan, /class="stop missed"/)
  assert.match(plan, />Pump room</)
  // Issue 3 was saved at 4, -2 on the turned map: 12, 4 on the plan, 11 m from issue 1.
  const x = (n) => +new RegExp(`cx="([\\d.]+)" cy="[\\d.]+" r="11"/><text[^>]*>${n}<`).exec(plan)[1]
  const metre = x(2) - x(1)
  assert.ok(Math.abs((x(3) - x(1)) / metre - 11) < 0.2, `${(x(3) - x(1)) / metre} m`)
  // The route went 8 m down the turned map: 8 m to the right on the plan.
  const line = /<polyline class="route" points="([^"]+)"/.exec(plan)[1].split(' ')
  const [from, to] = [line[0], line.at(-1)].map((p) => p.split(',').map(Number))
  assert.ok(Math.abs((to[0] - from[0]) / metre - 8) < 0.1 && from[1] === to[1], line.join(' '))
  assert.doesNotMatch(report('second', { track: null }), /<polyline|>Route</)
})

test('without the picture of the floor the report still shows the route and says why', () => {
  const html = report('second', { plan: false })
  assert.doesNotMatch(html, /occ_grid/)
  assert.match(html, /picture of this floor plan is missing/)
  assert.match(html, /<polyline class="route"/)
})

test('a crowded plan numbers the most severe issues and draws the rest as dots', () => {
  const items = Array.from({ length: 300 }, (_, i) =>
    issue(i + 1, { severity: 1 + (i % 5), world: { c: [5, 5, 1] } }),
  )
  const plan = /<svg class="phone".*?<\/svg>/s.exec(renderReport(site, { items }, 'second'))[0]
  assert.equal(plan.match(/<a href="#i/g).length, 300)
  const numbered = [...plan.matchAll(/<title>Leak, (\d)[^<]*<\/title><circle [^>]*r="11"/g)].map(
    (m) => +m[1],
  )
  assert.ok(numbered.length > 20 && numbered.length <= 80, numbered.length + ' numbers')
  assert.equal(numbered.filter((severity) => severity === 5).length, 60, 'every critical one')
  assert.ok(Math.min(...numbered) >= 4)
})

test('a long corridor keeps room for its pins, whichever way it runs', () => {
  const plan = { res: 0.05, origin: [0, 0], w: 100, h: 100 }
  const along = (turn) =>
    reportPlan({
      plan,
      path: [
        [0, 0],
        [60, 0],
      ].map(turn),
      pins: [{ num: 1, x: 0, y: 0, severity: 1 }],
    })
  const size = (html) =>
    /class="wide" viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(html).slice(1).map(Number)
  const [w, h] = size(along((p) => p)),
    [tallW, tallH] = size(along(([x, y]) => [y, x]))
  assert.ok(w <= 800 && h > 250, `${w} by ${h}`)
  assert.ok(tallW > 250 && tallH <= 420, `${tallW} by ${tallH}`)
})

test('pins on one spot are pushed apart and stay inside the drawing', () => {
  const pins = spread(
    Array.from({ length: 12 }, () => ({ x: 3, y: 3 })),
    300,
    200,
  )
  for (const [i, p] of pins.entries()) {
    assert.ok(p.px >= 11 && p.px <= 289 && p.py >= 11 && p.py <= 189, `${p.px}, ${p.py}`)
    for (const q of pins.slice(i + 1)) assert.ok(Math.hypot(p.px - q.px, p.py - q.py) > 20)
  }
})
