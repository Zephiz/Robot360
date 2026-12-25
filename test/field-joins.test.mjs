// Joining maps in Field: the queue and its answers with the made-up practice site, and the program for the second
// computer with a stand-in for the joining tool. The real tool is covered by test/join-real.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { library } from '../field/api.mjs'
import { JoinLater, JoinStopped, joinerLink } from '../field/join-link.mjs'
import { practiceSite } from '../field/join-practice.mjs'
import { createJoins } from '../field/joins.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const [LOBBY, EAST, PLANT, PARK] = ['lift-lobby', 'east-rooms', 'plant-room', 'car-park'].map(
  (name) => 'office-l3-section-' + name,
)

function site(t, options = {}) {
  const example = practiceSite({ stepMs: options.stepMs ?? 0 })
  const state = { busy: '' }
  const open = (more = {}) => {
    const joins = createJoins({
      ...example,
      busy: () => state.busy,
      tickMs: 10,
      retryMs: 20,
      ...options,
      ...more,
    })
    t.after(() => joins.close())
    return joins
  }
  t.after(example.clear)
  const { id } = example.sessions.list()[0]
  return { example, state, open, id }
}
const jobOf = (joins, id, walk) => joins.view(id).jobs.find((j) => j.walk === walk)
async function until(joins, id, walk, ...states) {
  for (let i = 0; i < 800; i++) {
    const job = jobOf(joins, id, walk)
    if (states.includes(job?.state)) return job
    await delay(10)
  }
  assert.fail(`${walk} is ${JSON.stringify(jobOf(joins, id, walk))} and not ${states}`)
}
const numbers = (joins, id) => joins.view(id).versions.map((v) => v.number)

test('a joined map changes only when somebody accepts it, and old versions stay', async (t) => {
  const { open, id } = site(t)
  const joins = open()
  await assert.rejects(joins.act({ op: 'stop', session: '../' + id, job: 'x' }), /saved session/)
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await assert.rejects(joins.act({ op: 'start', session: id, walk: EAST }), /already being joined/)
  const good = await until(joins, id, EAST, 'ready')
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [1, [1]])
  assert.equal(good.report.verdict, 'good')
  assert.deepEqual(
    good.objects.map((o) => o.walk),
    ['Lift lobby'],
  )
  assert.throws(() => joins.file(id, 9, 'occ_grid.pgm'), /no longer there/)
  assert.throws(() => joins.file(id, 1, '../../joins.json'), /Choose a file/)

  // Keeping the old map leaves a draft that can be opened again
  await joins.act({ op: 'keep', session: id, job: good.id })
  await assert.rejects(
    joins.act({ op: 'accept', session: id, job: good.id }),
    /changed in the meantime/,
  )
  await joins.act({ op: 'reopen', session: id, job: good.id })
  await assert.rejects(
    joins.act({ op: 'accept', session: id, job: good.id, remove: ['R9'] }),
    /removed objects/,
  )
  await joins.act({ op: 'accept', session: id, job: good.id })
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [2, [2, 1]])
  assert.deepEqual(joins.view(id).versions[0].sections, ['Lift lobby', 'East rooms'])
  await assert.rejects(joins.act({ op: 'start', session: id, walk: EAST }), /already in the map/)

  await joins.act({ op: 'use', session: id, version: 1 })
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [1, [2, 1]])
  // Two taps at once: the second one is refused
  await joins.act({ op: 'use', session: id, version: 2 })
  await joins.act({ op: 'start', session: id, walk: PLANT })
  const weak = await until(joins, id, PLANT, 'ready')
  assert.equal(weak.report.verdict, 'weak')
  const taps = await Promise.allSettled(
    [1, 2].map(() => joins.act({ op: 'accept', session: id, job: weak.id })),
  )
  assert.deepEqual(
    taps.map((tap) => tap.status),
    ['fulfilled', 'rejected'],
  )
  await joins.act({ op: 'start', session: id, walk: PARK })
  await until(joins, id, PARK, 'ready')
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [3, [3, 2, 1]])
})

test('a poor match is a warning: no leaves the map as it was, and a yes can be undone', async (t) => {
  const { example, open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await joins.act({ op: 'accept', session: id, job: (await until(joins, id, EAST, 'ready')).id })
  const stored = () =>
    ['0001', '0002'].flatMap((number) => {
      const folder = join(example.dir, id, 'revisions', number)
      return readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), 'hex')])
    })
  const before = stored()
  await joins.act({ op: 'start', session: id, walk: PARK })
  const poor = await until(joins, id, PARK, 'ready')
  assert.equal(poor.report.verdict, 'poor')
  assert.ok(poor.report.reasons.length)
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [2, [2, 1]])

  await joins.act({ op: 'keep', session: id, job: poor.id })
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [2, [2, 1]])
  assert.deepEqual(stored(), before)

  await joins.act({ op: 'reopen', session: id, job: poor.id })
  await joins.act({ op: 'accept', session: id, job: poor.id })
  assert.equal(joins.view(id).current, 3)
  assert.deepEqual(
    joins.view(id).versions.map((v) => v.match),
    ['poor', 'good', ''],
  )
  await joins.act({ op: 'use', session: id, version: 2 })
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [2, [3, 2, 1]])
  assert.deepEqual(stored(), before)
})

test('chosen objects are left out in a new version', async (t) => {
  const { open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  const job = await until(joins, id, EAST, 'ready')
  await joins.act({ op: 'accept', session: id, job: job.id, remove: [job.objects[0].id] })
  await until(joins, id, EAST, 'accepted')
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [3, [3, 1]])
  const at = (version) => readFileSync(joins.file(id, version, 'occ_grid.pgm'))
  assert.notDeepEqual(at(3), at(1))
})

test('a waiting walk is joined to the map without the objects that were just removed', async (t) => {
  const { open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await joins.act({ op: 'start', session: id, walk: PLANT, first: LOBBY })
  const job = await until(joins, id, EAST, 'ready')
  await joins.act({ op: 'accept', session: id, job: job.id, remove: [job.objects[0].id] })
  const next = await until(joins, id, PLANT, 'ready', 'outdated')
  assert.deepEqual([next.state, next.base, joins.view(id).current], ['ready', 3, 3])
})

test('two joins for one map run one after the other, each on the newest version', async (t) => {
  const { open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await joins.act({ op: 'start', session: id, walk: PLANT, first: LOBBY })
  const first = await until(joins, id, EAST, 'ready')
  await delay(60)
  assert.equal(jobOf(joins, id, PLANT).state, 'waiting')
  assert.match(jobOf(joins, id, PLANT).reason, /your answer/)
  await joins.act({ op: 'accept', session: id, job: first.id })
  const second = await until(joins, id, PLANT, 'ready')
  assert.deepEqual([second.base, second.version], [2, 3])

  // Going back to an older version makes the open answer out of date
  await joins.act({ op: 'use', session: id, version: 1 })
  assert.equal(jobOf(joins, id, PLANT).state, 'outdated')
  await assert.rejects(
    joins.act({ op: 'accept', session: id, job: second.id }),
    /Run the join again/,
  )
  await joins.act({ op: 'retry', session: id, job: second.id })
  const again = await until(joins, id, PLANT, 'ready')
  assert.equal(again.base, 1)
  assert.ok(again.version > second.version, 'a number is never used twice')
})

test('renaming a section keeps an answer good, taking it out does not', async (t) => {
  const { example, open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await until(joins, id, EAST, 'ready')
  const edit = (op, label) =>
    example.sessions.edit({
      op,
      id,
      map: EAST,
      label,
      revision: example.sessions.read(id).revision,
    })
  edit('renameSection', 'East side')
  assert.deepEqual(
    [jobOf(joins, id, EAST).state, jobOf(joins, id, EAST).label],
    ['ready', 'East side'],
  )
  edit('unlinkSection', '')
  assert.equal(jobOf(joins, id, EAST).state, 'outdated')
})

test('a join waits while the robot is busy and starts again after a restart', async (t) => {
  const { state, open, id } = site(t, { stepMs: 60 })
  state.busy = 'The robot is mapping.'
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await delay(60)
  assert.deepEqual(
    [jobOf(joins, id, EAST).state, jobOf(joins, id, EAST).reason],
    ['waiting', state.busy],
  )
  state.busy = ''
  await until(joins, id, EAST, 'running')
  joins.close()
  // As after a power cut: the file says that it runs, and nothing does
  await delay(150)
  const next = open()
  const job = await until(next, id, EAST, 'ready')
  assert.equal(job.version, 2)
  assert.deepEqual(numbers(next, id), [1])
})

test('a walk started from the map is joined by itself', async (t) => {
  const { example, open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'expect', session: id })
  assert.equal(joins.view(id).expecting, true)
  await delay(40)
  assert.equal(joins.view(id).jobs.length, 0)
  example.sessions.attach(id, 'office-l3-section-new-practice', 'New')
  const job = await until(joins, id, 'office-l3-section-new-practice', 'ready')
  assert.equal(job.first, 'Lift lobby')
  assert.equal(joins.view(id).expecting, false)
})

test('a second computer that is gone, or half a copy, never leaves a half finished map', async (t) => {
  const { example, open, id } = site(t)
  let fault = 'off'
  const joiner = {
    async run(task) {
      if (fault === 'off') throw new JoinLater('The robot’s second computer does not answer.')
      const answer = await example.joiner.run(task)
      if (fault === 'half') answer.prints.set('revisions/0002/occ_grid.pgm', 'different')
      return answer
    },
  }
  const joins = open({ joiner })
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await delay(60)
  assert.match(jobOf(joins, id, EAST).reason, /does not answer/)
  fault = 'half'
  await delay(150)
  assert.match(jobOf(joins, id, EAST).reason, /occ_grid.pgm did not arrive whole|^$/)
  assert.deepEqual([joins.view(id).current, numbers(joins, id)], [0, []])
  fault = ''
  await until(joins, id, EAST, 'ready')
  while (existsSync(join(example.dir, id, 'incoming'))) await delay(10)

  // A damaged version is not used
  await joins.act({ op: 'accept', session: id, job: jobOf(joins, id, EAST).id })
  writeFileSync(joins.file(id, 1, 'occ_grid.pgm'), 'damaged')
  assert.deepEqual(await joins.act({ op: 'use', session: id, version: 1 }), { damaged: true })
  assert.equal(joins.view(id).current, 2)
})

test('stopping a join leaves the map and the walks alone', async (t) => {
  const { example, open, id } = site(t, { stepMs: 100 })
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  const job = await until(joins, id, EAST, 'running')
  await joins.act({ op: 'stop', session: id, job: job.id })
  await delay(300)
  assert.deepEqual([joins.view(id).jobs, joins.view(id).current], [[], 0])
  assert.equal(readdirSync(example.maps).length, 4)
})

test('a map that a joined map is made from cannot be deleted', async (t) => {
  const { example, open, id } = site(t)
  const joins = open()
  await joins.act({ op: 'start', session: id, walk: EAST, first: LOBBY })
  await until(joins, id, EAST, 'ready')
  for (const map of [LOBBY, EAST])
    example.sessions.edit({
      op: 'unlinkSection',
      id,
      map,
      label: '',
      revision: example.sessions.read(id).revision,
    })
  assert.deepEqual([...joins.protectedMaps()].sort(), [EAST, LOBBY])
  mkdirSync(join(example.dirs.maps, 'other'))
  const field = { state: () => ({ phase: 'idle', version: 'v' }) }
  const api = library({ ...example, field, joins })
  const item = { op: 'trash', id: 'maps/' + LOBBY, version: 'v', confirmed: true }
  await assert.rejects(api.mutate(item, () => true))
  assert.ok(existsSync(join(example.maps, LOBBY)))
})

// ---- The program on the second computer ----

const skip =
  process.platform !== 'linux' || spawnSync('python3', ['--version']).status !== 0
    ? 'needs Python on Linux'
    : false
const TOOL = `
import json, os, resource, sys, time
from pathlib import Path
words = sys.argv[2:]
store = Path(words[1])
mode = (Path(__file__).parent / 'mode').read_text()
def step(key): print(json.dumps(dict(step=key)), flush=True)
step('place')
if mode == 'memory': raise MemoryError
if mode == 'crash': os.abort()
if mode == 'refuse': print(json.dumps(dict(error='Tracking broke.'))); sys.exit(1)
if mode == 'slow':
    for n in range(2000):
        (Path(__file__).parent / 'part').write_text(str(n)); os.replace(Path(__file__).parent / 'part', Path(__file__).parent / 'count'); time.sleep(0.01)
folder = store / 'revisions' / '0002'
folder.mkdir(parents=True)
(folder / 'recipe.json').write_bytes((Path(words[2]) / 'full_cloud.pcd').read_bytes())
facts = dict(words=[Path(w).name for w in words], idle=os.sched_getscheduler(0) == os.SCHED_IDLE,
             cores=len(os.sched_getaffinity(0)), limited=resource.getrlimit(resource.RLIMIT_DATA)[0] > 0)
print(json.dumps(dict(result=dict(verdict='good', **facts))))
`
function second(t, mode) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-second-')))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  mkdirSync(join(dir, 'mapstitch'))
  mkdirSync(join(dir, 'into'))
  writeFileSync(join(dir, 'mapstitch', '__main__.py'), TOOL)
  writeFileSync(join(dir, 'mapstitch', 'mode'), mode)
  writeFileSync(join(dir, 'walk.pcd'), Buffer.alloc(3 << 20, 7))
  const command = [
    'python3',
    '-I',
    join(root, 'field/host/robot360-join'),
    '--tool',
    dir,
    '--work',
    join(dir, 'work'),
  ]
  const steps = []
  const state = { busy: false }
  const stop = new AbortController()
  const run = (files, how = command) =>
    joinerLink({ command: how, checkMs: 20 }).run({
      order: { kind: 'join', walk: 'new', bytes: 3 << 20 },
      files: files || [
        { name: 'map/map.json', data: '{}' },
        { name: 'new/new/full_cloud.pcd', path: join(dir, 'walk.pcd') },
      ],
      into: join(dir, 'into'),
      step: (key) => steps.push(key),
      busy: () => state.busy,
      signal: stop.signal,
    })
  return { dir, run, steps, state, stop, empty: () => !existsSync(join(dir, 'work', 'now')) }
}

test(
  'files go to the second computer and back unchanged, at the lowest priority',
  { skip },
  async (t) => {
    const { dir, run, steps, empty } = second(t, 'good')
    const { result, prints } = await run()
    assert.deepEqual(result.words, ['add', 'map', 'new'])
    assert.deepEqual([result.idle, result.limited, result.cores <= 2], [true, true, true])
    assert.deepEqual(steps, ['copy', 'place'])
    assert.deepEqual([...prints.keys()], ['revisions/0002/recipe.json'])
    assert.deepEqual(
      readFileSync(join(dir, 'into/revisions/0002/recipe.json')),
      readFileSync(join(dir, 'walk.pcd')),
    )
    assert.ok(empty())
  },
)

test('the second computer says plainly why a join ended', { skip }, async (t) => {
  for (const [mode, text] of [
    ['memory', /needs more than the [\d.]+ GB of memory/],
    ['crash', /stopped unexpectedly/],
    ['refuse', /^Tracking broke\.$/],
  ]) {
    const { run, empty } = second(t, mode)
    await assert.rejects(run(), (e) => text.test(e.message) && !(e instanceof JoinLater), mode)
    assert.ok(empty())
  }
  const { run, dir } = second(t, 'good')
  await assert.rejects(run([{ name: 'map/../../escape', data: 'x' }]), /not allowed/)
  await assert.rejects(
    run(null, ['false']),
    (e) => e instanceof JoinLater && /does not answer/.test(e.message),
  )
  await assert.rejects(run(null, [join(dir, 'nothing')]), JoinLater)
})

test('a join pauses, goes on and stops when it is told to', { skip }, async (t) => {
  const { dir, run, steps, state, stop, empty } = second(t, 'slow')
  const file = join(dir, 'mapstitch', 'count')
  const count = () => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0)
  const done = run()
  done.catch(() => {})
  while (!steps.includes('place')) await delay(20)
  while (!count()) await delay(20)
  state.busy = true
  await delay(200)
  const still = count()
  await delay(200)
  assert.equal(count(), still)
  state.busy = false
  for (let i = 0; i < 500 && count() <= still; i++) await delay(20)
  assert.ok(count() > still)
  stop.abort()
  await assert.rejects(done, JoinStopped)
  assert.ok(empty())
  const last = count()
  await delay(100)
  assert.equal(count(), last)
})
