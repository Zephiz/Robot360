// A whole join with the real joining tool, on walks recorded in a made-up building. Needs Python 3.10 or newer with
// numpy, scipy and small_gicp. Run with `node test/join-real.mjs [python]`.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { joinerLink } from '../field/join-link.mjs'
import { createJoins } from '../field/joins.mjs'
import { mappingSessions } from '../field/sessions.mjs'

const python = process.argv[2] || 'python3'
const root = fileURLToPath(new URL('..', import.meta.url))
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'robot360-join-')))
const maps = join(dir, 'maps')
mkdirSync(maps)
const WALKS = `
import sys, numpy as np
from pathlib import Path
from scipy.spatial.transform import Rotation
from mapstitch.test_mapstitch import BOX, FAR, WALLS, record
maps, start = Path(sys.argv[1]), np.eye(4)
start[:3, :3] = Rotation.from_euler('z', 100, degrees=True).as_matrix()
start[:3, 3] = 23, 6, 0
record(maps / 'lobby', [(1.5, 9), (1.5, 1.8), (12, 1.8), (22.5, 1.8), (22.5, 7)], WALLS + BOX, np.eye(4), seed=1)
record(maps / 'ring', [(20, 1.6), (22.7, 2), (23, 16.5), (12, 16.5), (1.5, 16.5), (1.5, 2), (8, 1.7)], WALLS, start, 1.0, 5000.0, 2)
record(maps / 'elsewhere', [(1.5, 1.5), (7.5, 1.5), (2.5, 2), (2.5, 7.5), (1.2, 4)], FAR, np.eye(4), when=6000.0, seed=3)
`
const say = (text) =>
  console.log(`${((Date.now() - began) / 1000).toFixed(0).padStart(4)} s  ${text}`)
const began = Date.now()
let joins
try {
  execFileSync(python, ['-c', WALKS, maps], { cwd: join(root, 'workshop'), stdio: 'inherit' })
  // The floor grid of every saved map also has this file. Joining only copies it.
  for (const name of ['lobby', 'ring', 'elsewhere'])
    writeFileSync(join(maps, name, 'occ_grid_id_map.toml'), '\n')
  const sessions = mappingSessions(dir)
  const { id } = sessions.create({ site: 'Made-up building', floor: '' })
  for (const [name, label] of [
    ['lobby', 'Lobby'],
    ['ring', 'Ring corridor'],
    ['elsewhere', 'Another building'],
  ])
    sessions.attach(id, name, label)
  let busy = ''
  joins = createJoins({
    dir: join(dir, 'joined'),
    maps,
    sessions,
    joiner: joinerLink({
      command: [
        python,
        '-I',
        join(root, 'field/host/robot360-join'),
        '--tool',
        join(root, 'workshop'),
        '--work',
        join(dir, 'second-computer'),
      ],
      checkMs: 100,
    }),
    busy: () => busy,
    tickMs: 100,
  })
  const job = (name) => joins.view(id).jobs.find((j) => j.walk === name)
  async function until(name, states) {
    let shown = ''
    for (;;) {
      const now = job(name)
      const text = now.step || now.state
      if (text !== shown) say(`${now.label}: ${(shown = text)}`)
      if (states.includes(now.state)) return now
      assert.ok(!['failed'].includes(now.state), now.problem)
      assert.ok(Date.now() - began < 9 * 60000, 'took too long')
      await delay(100)
    }
  }

  await joins.act({ op: 'start', session: id, walk: 'ring', first: 'lobby' })
  await joins.act({ op: 'start', session: id, walk: 'elsewhere' })
  while (job('ring').step !== 'match') await delay(50)
  busy = 'The robot is mapping.'
  await delay(3000)
  const before = job('ring').step
  await delay(4000)
  assert.equal(job('ring').step, before, 'a paused join stands still')
  assert.equal(job('ring').reason, busy)
  busy = ''
  const good = await until('ring', ['ready'])
  assert.equal(good.report.verdict, 'good', JSON.stringify(good.report))
  assert.equal(good.objects.length, 1)
  assert.equal(joins.view(id).current, 1, 'nothing changes before somebody accepts')
  assert.match(job('elsewhere').reason, /your answer/)

  await joins.act({ op: 'accept', session: id, job: good.id, remove: [good.objects[0].id] })
  await until('ring', ['accepted'])
  let view = joins.view(id)
  assert.deepEqual(
    view.versions.map((v) => v.number),
    [3, 1],
  )
  const recipe = JSON.parse(
    readFileSync(joins.file(id, 3, 'stitched.pcd').replace('stitched.pcd', 'recipe.json'), 'utf8'),
  )
  assert.deepEqual([recipe.removed[0].restored, recipe.based_on], [false, 1])
  say(`accepted version ${view.current} without the object that is gone`)

  const poor = await until('elsewhere', ['ready'])
  assert.equal(poor.report.verdict, 'poor', JSON.stringify(poor.report))
  assert.equal(joins.view(id).current, 3)
  await joins.act({ op: 'accept', session: id, job: poor.id })
  assert.deepEqual([joins.view(id).current, joins.view(id).versions[0].match], [4, 'poor'])
  await joins.act({ op: 'use', session: id, version: 3 })
  assert.equal(joins.view(id).current, 3)
  say('warned about a poor match, used it anyway and went back')

  await joins.act({ op: 'use', session: id, version: 1 })
  assert.equal(joins.view(id).current, 1)
  writeFileSync(joins.file(id, 3, 'occ_grid.pgm'), 'damaged')
  assert.deepEqual(await joins.act({ op: 'use', session: id, version: 3 }), { damaged: true })
  await joins.act({ op: 'rebuild', session: id, version: 3 })
  while (joins.view(id).jobs.find((j) => j.kind === 'rebuild').state !== 'accepted') {
    assert.notEqual(joins.view(id).jobs.find((j) => j.kind === 'rebuild').state, 'failed')
    await delay(200)
  }
  assert.deepEqual(await joins.act({ op: 'use', session: id, version: 3 }), {})
  say('went back to version 1, repaired version 3 and used it again')
  assert.ok(
    !existsSync(join(dir, 'second-computer', 'now')),
    'nothing is left on the second computer',
  )
  console.log(
    'Joined, paused, warned, accepted, went back and repaired with the real joining tool.',
  )
} finally {
  joins?.close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
}
