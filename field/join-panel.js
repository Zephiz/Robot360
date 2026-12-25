import { body, button, byId, control, el, error, line, panel, view } from './panel-view.js'
import { joinedMap } from './join-map.js'

const STEPS = [
  ['copy', 'Copying the walks'],
  ['place', 'Looking for the place on the map'],
  ['match', 'Matching the walk with the map'],
  ['check', 'Checking the result'],
  ['gone', 'Looking for objects that are gone'],
  ['save', 'Saving the result'],
]
const STATE = {
  waiting: 'Waiting to join',
  running: 'Joining the new part',
  ready: 'Ready for your answer',
  outdated: 'Out of date',
  failed: 'Could not join',
  kept: 'Draft, not used',
}
// What a finished join says about the match. A person decides in every case.
const MATCH = {
  good: ['Lines up with the map', 'join-good'],
  weak: ['Not sure', 'join-weak'],
  poor: ['Poor match', 'join-weak'],
}
const far = (cm) => (cm < 100 ? `${Math.round(cm)} cm` : `${(cm / 100).toFixed(1)} m`)
const when = (time) => new Date(time).toLocaleString()

async function read(session) {
  const query = new URLSearchParams({ op: 'view', session })
  const reply = await fetch('/joins?' + query, { cache: 'no-store', signal: panel.abort.signal })
  const data = await reply.json()
  if (!reply.ok) throw Error(data.error)
  return data
}
// Returns the answer, or nothing when it failed and the screen says why.
async function send(command) {
  if (panel.pending) return
  const run = panel.generation
  panel.pending = true
  byId('dismiss').disabled = byId('up').disabled = body.inert = true
  try {
    const reply = await fetch('/joins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Field': 'mapping' },
      body: JSON.stringify(command),
    })
    const data = await reply.json()
    if (!reply.ok) throw Error(data.error)
    return data
  } catch (e) {
    if (run === panel.generation) error(e)
  } finally {
    panel.pending = false
    byId('dismiss').disabled = byId('up').disabled = body.inert = false
  }
}
// Keeps a screen up to date while it is open, and draws it again only when something changed.
async function follow(run, session, show) {
  let shown = ''
  const step = async () => {
    try {
      const data = await read(session)
      if (run !== panel.generation) return
      const key = JSON.stringify(data)
      if (key !== shown) {
        shown = key
        show(data)
      }
    } catch (e) {
      if (run !== panel.generation) return
      if (!shown) throw e
    }
    panel.timer = setTimeout(step, 2000)
  }
  await step()
}

/**
 * The joined map in the Session screen. `site` is { id, title, walk, parent }: walk() starts a new section and
 * parent() shows the session again.
 */
export async function joinBlock(site, run) {
  const host = el('section', '', 'joined')
  body.append(host)
  await follow(run, site.id, (data) => {
    host.replaceChildren(el('h3', 'Joined map'))
    const current = data.versions.find((v) => v.number === data.current)
    host.append(
      el(
        'p',
        current
          ? `Version ${current.number}: ${current.sections.join(', ')}. For viewing only. The robot keeps its own active map.`
          : 'Field can join the sections of this session into one map. The original maps are not changed.',
      ),
    )
    const actions = line()
    if (current) actions.append(button('Open the map', () => mapScreen(site), 'secondary'))
    actions.append(control(button('Continue this map', () => continueScreen(site), 'secondary')))
    host.append(actions)
    if (data.expecting)
      host.append(el('p', 'The next section you map joins this map by itself.', 'notice'))
    const open = data.jobs.filter((j) => j.state !== 'accepted')
    for (const job of open) {
      const row = button(job.label, () => joinScreen(site, job.id), 'item join-job ' + job.state)
      row.append(el('small', job.kind === 'rebuild' ? 'Making it again' : STATE[job.state]))
      host.append(row)
    }
    const left = data.missing.filter((m) => !open.some((j) => j.walk === m.map))
    for (const { map, label } of left)
      host.append(
        line(
          el('span', label + (current ? ' is not in the map yet' : '')),
          control(button('Join', () => startScreen(site, data, map, label), 'secondary')),
        ),
      )
  })
}

function startScreen(site, data, walk, label) {
  view('Join ' + label, site.parent, () => {
    const first = el('select')
    body.append(
      el(
        'p',
        'Field looks for the place where this walk meets the map. The map itself does not move, and nothing changes until you accept the result.',
      ),
    )
    if (!data.current) {
      first.setAttribute('aria-label', 'Section to start the map from')
      for (const m of data.missing) if (m.map !== walk) first.add(new Option(m.label, m.map))
      const active = data.missing.find((m) => m.map === panel.state.activeMap && m.map !== walk)
      if (active) first.value = active.map
      const name = el('label', 'Start the map from')
      name.append(first)
      body.append(name)
    }
    body.append(
      control(
        button(
          'Join',
          async () => {
            const reply = await send({ op: 'start', session: site.id, walk, first: first.value })
            if (reply) joinScreen(site, reply.job)
          },
          '',
        ),
      ),
    )
  })
}

function continueScreen(site) {
  view('Continue this map', site.parent, async (run) => {
    const data = await read(site.id)
    if (run !== panel.generation) return
    if (data.current) {
      const host = el('div')
      body.append(host)
      await joinedMap(host, {
        session: site.id,
        version: data.current,
        signal: panel.abort.signal,
      })
      if (run !== panel.generation) return
    }
    const tips = el('ol')
    for (const text of [
      'Start the walk somewhere the map already covers.',
      'Walk the part that is missing.',
      'Meet the map again in a second place, at least 8 m from the first, and end there.',
    ])
      tips.append(el('li', text))
    body.append(
      tips,
      el(
        'p',
        'After you save the walk, Field joins it to the map by itself. You then decide whether to use the result.',
      ),
      control(
        button(
          'Set up the walk',
          async () => {
            if (!(await send({ op: 'expect', session: site.id }))) return
            if (!(await site.walk())) {
              await send({ op: 'forget', session: site.id })
              error(Error('Finish the current walk first.'))
            }
          },
          '',
        ),
      ),
    )
  })
}

function list(items, cls = '') {
  const box = el('ul', '', cls)
  for (const item of items) box.append(el('li', item))
  return box
}
const objectSize = ({ size }) => size.map((n) => n.toFixed(1)).join(' × ') + ' m'

// One join from start to answer. Every device shows the same, because the robot keeps the state.
export function joinScreen(site, id) {
  view('Join', site.parent, async (run) => {
    const host = el('div')
    body.append(host)
    let state = ''
    await follow(run, site.id, (data) => {
      const job = data.jobs.find((j) => j.id === id)
      if (!job) {
        host.replaceChildren(el('p', 'This join was stopped or replaced.'))
        return
      }
      byId('panelTitle').textContent = job.label
      // Someone may be choosing objects. Only a new state replaces that.
      const key = job.state + job.version
      if (['ready', 'outdated', 'kept'].includes(job.state) && key === state) return
      state = key
      host.replaceChildren()
      const again = () => joinScreen(site, id)
      const act =
        (op, values = {}, after = again) =>
        async () => {
          const reply = await send({ op, session: site.id, job: id, ...values })
          if (reply) after(reply)
        }
      const retry = (label, look = '') =>
        control(
          button(
            label,
            act('retry', {}, (reply) => joinScreen(site, reply.job)),
            look,
          ),
        )
      const walkAgain = (look = 'secondary') =>
        control(button('Walk it again', () => continueScreen(site), look))
      if (job.problem) host.append(el('p', job.problem, 'caution'))
      if (job.state === 'waiting' || job.state === 'running') {
        progress(host, job)
        host.append(
          control(
            button(
              'Stop',
              act('stop', {}, job.kind === 'remove' ? again : site.parent),
              'secondary',
            ),
          ),
        )
      } else if (job.state === 'accepted') {
        host.append(
          el('h3', 'This is now the map'),
          el('p', 'The version before it is kept, so you can go back at any time.'),
          button('Open the map', () => mapScreen(site), ''),
        )
      } else if (job.state === 'failed') {
        host.append(
          el('h3', 'Could not join'),
          el('p', 'The map was not changed.'),
          retry('Try again'),
        )
      } else return review(host, site, job, { act, retry, walkAgain, run })
    })
  })
}

function progress(host, job) {
  const waiting = job.state === 'waiting'
  host.append(el('h3', waiting ? 'Waiting to join' : 'Joining the new part'))
  if (job.reason)
    host.append(
      el(
        'p',
        waiting
          ? job.reason + ' The join starts by itself.'
          : job.reason + ' The join waits and then goes on.',
        'notice',
      ),
    )
  if (!waiting) {
    const at = STEPS.findIndex(([key]) => key === job.step)
    const steps =
      job.kind === 'join' ? STEPS : STEPS.filter(([key]) => ['copy', 'save'].includes(key))
    const rows = el('ol', '', 'join-steps')
    for (const [key, text] of steps) {
      const index = STEPS.findIndex(([k]) => k === key)
      const row = el('li', text, index < at ? 'done' : index === at ? 'now' : '')
      if (index === at) row.setAttribute('aria-current', 'step')
      rows.append(row)
    }
    host.append(rows)
  }
  host.append(
    el('p', 'You can close this page or carry on from another device. Keep the robot on.'),
  )
}

function review(host, site, job, { act, retry, walkAgain, run }) {
  const { report } = job
  const good = report.verdict === 'good',
    poor = report.verdict === 'poor'
  const [heading, look] = MATCH[report.verdict]
  const outdated = job.state === 'outdated'
  host.append(el('h3', outdated ? 'Out of date' : heading, outdated ? 'join-weak' : look))
  if (outdated)
    host.append(
      el('p', 'The map or this session changed after this join was made. Run it again to use it.'),
    )
  if (poor)
    host.append(
      el(
        'p',
        'The new walk may be in the wrong place. Look at the picture before you decide.',
        'caution',
      ),
    )
  host.append(
    el(
      'p',
      report.expected_error_cm == null
        ? 'Field cannot tell how far off the new walk could be.'
        : `The least certain part of the new walk could be about ${far(report.expected_error_cm)} off.`,
    ),
  )
  if (!good)
    host.append(
      list(report.reasons),
      el(
        'p',
        poor
          ? 'You can still use it. The map you have now is kept, so you can go back at any time.'
          : 'Check the picture closely before you use it.',
      ),
    )
  const picture = el('div')
  host.append(picture)
  let mark = () => {}
  joinedMap(picture, {
    session: site.id,
    version: job.version,
    before: job.base,
    objects: job.objects,
    signal: panel.abort.signal,
  })
    .then((draw) => {
      mark = draw
      mark(removed)
    })
    .catch((e) => run === panel.generation && error(e))
  const removed = new Set()
  const open = job.state === 'ready'
  if (job.objects.length) {
    const box = el('section')
    box.append(
      el('h3', 'Objects that seem to be gone'),
      el(
        'p',
        'They stay in the map unless you tick them to be removed. The original walks always keep them.',
      ),
    )
    const ticks = job.objects.map((o, index) => {
      const tick = control(el('input'))
      tick.type = 'checkbox'
      const row = el('label', '', 'tick')
      tick.onchange = () => {
        if (tick.checked) removed.add(o.id)
        else removed.delete(o.id)
        mark(removed)
      }
      row.append(tick, el('span', `${index + 1}: ${objectSize(o)}, from ${o.walk}`))
      box.append(row)
      return tick
    })
    if (ticks.length > 1)
      box.append(
        control(
          button('Tick all', () => {
            for (const tick of ticks) {
              tick.checked = true
              tick.onchange()
            }
          }),
        ),
      )
    if (open) host.append(box)
  }
  const details = el('details')
  details.append(
    el('summary', 'Details'),
    list([
      `${report.matched_pieces} of the ${report.pieces_on_map} pieces on the map match it. The whole walk has ${report.pieces}.`,
      `Largest bend ${report.largest_bend_deg}°, largest stretch ${report.largest_stretch_cm} cm`,
      ...(report.removal_notes || []),
    ]),
  )
  host.append(details)
  if (outdated) {
    host.append(retry('Run it again'))
    return
  }
  if (job.state === 'kept') {
    host.append(
      el('p', 'This draft is not used. Deleting it does not delete the walk.'),
      control(button('Look at it again', act('reopen'), 'secondary')),
      control(button('Delete draft', act('drop', {}, site.parent), 'danger')),
    )
    return
  }
  const use = control(
    button(
      poor ? 'Use it anyway' : 'Use the new map',
      () => act('accept', { remove: [...removed] })(),
      good ? '' : 'secondary',
    ),
  )
  const keep = control(button('Keep the old map', act('keep', {}, site.parent), 'secondary'))
  host.append(...(good ? [use, walkAgain(), keep] : [walkAgain(''), use, keep]))
}

function mapScreen(site) {
  view('Joined map', site.parent, async (run) => {
    const data = await read(site.id)
    if (run !== panel.generation) return
    const self = () => mapScreen(site)
    const picture = el('div')
    body.append(el('p', site.title + ' · Version ' + data.current), picture)
    await joinedMap(picture, {
      session: site.id,
      version: data.current,
      signal: panel.abort.signal,
    })
    if (run !== panel.generation) return
    if (!panel.state.practice) {
      const link = el('a', 'Download the 3D points', 'download')
      link.href =
        '/joins?' + new URLSearchParams({ op: 'cloud', session: site.id, version: data.current })
      body.append(link)
    }
    body.append(el('h3', 'Versions', 'join-versions'))
    const rows = el('div', '', 'rows')
    for (const v of data.versions) {
      const text = button(`Version ${v.number}`, () => versionScreen(site, v, self), 'item')
      const doubt = v.match && v.match !== 'good' ? ' · ' + MATCH[v.match][0] : ''
      text.append(el('small', `${when(v.created)} · ${v.sections.join(', ')}${doubt}`))
      const row = line(text)
      if (v.number === data.current) row.append(el('strong', 'In use'))
      rows.append(row)
    }
    body.append(rows)
  })
}

function versionScreen(site, version, parent) {
  view('Version ' + version.number, parent, async (run) => {
    const picture = el('div')
    body.append(el('p', version.sections.join(', ')), picture)
    const { current } = await read(site.id)
    if (run !== panel.generation) return
    const wanted = { session: site.id, version: version.number }
    await joinedMap(picture, { ...wanted, signal: panel.abort.signal }).catch(error)
    if (run !== panel.generation || version.number === current) return
    const use = button(
      'Use this version',
      async () => {
        const reply = await send({ op: 'use', ...wanted })
        if (!reply) return
        if (!reply.damaged) return mapScreen(site)
        use.replaceWith(
          el(
            'p',
            'A file of this version is missing or changed. Field can make it again from the original walks.',
            'caution',
          ),
          control(
            button(
              'Make it again',
              async () => {
                const made = await send({ op: 'rebuild', ...wanted })
                if (made) joinScreen(site, made.job)
              },
              '',
            ),
          ),
        )
      },
      '',
    )
    body.append(control(use))
  })
}
