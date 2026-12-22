import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createMapping, loadRobotMap, MAPS } from '../workshop/capture/mapping.mjs'

const result = (out, code = 0) => ({ code, out })
const map = (name, bytes = 300) => result('ACTIVE=' + name + '\n21 1\n100 2\n' + bytes + ' 3\n')

function fixture(proofs, options = {}) {
  let saved
  const calls = []
  const issued = Promise.withResolvers()
  const end = Promise.withResolvers()
  async function send(script, opts) {
    calls.push(script)
    if (script.startsWith('SU drmap mapping')) {
      assert.equal(opts.timeoutMs, 0)
      issued.resolve(opts.onOutput)
      return end.promise
    }
    if (script === 'SU drmap stop_mapping') return options.stop || result('')
    if (script.includes('readlink')) return proofs.shift() || result('', 255)
    return result('active\nsite-l1-old\n')
  }
  const control = createMapping({ connect: () => send, delay: async () => {}, ...options })
  const act = (op, session = 'visit') =>
    control.act({ session, prefix: 'site-l1', op, saved, save: value => { saved = value } })
  return { ...control, calls, act, issued: issued.promise, end, saved: () => saved }
}

test('mapping waits for a real start and two stable observations of a fresh active map', async () => {
  const f = fixture([map('site-l1-old'), map('site-l2-new'), map('site-l1-new', 0),
    map('site-l1-new', 100), map('site-l1-new'), map('site-l1-new')])
  await assert.rejects(f.act('start'), /Connect/)
  await f.act('connect')
  const start = f.act('start')
  const output = await f.issued
  output('Not Building map\nBuilding map failed\n正在建图，Build')
  assert.equal(f.status().phase, 'starting')
  await assert.rejects(f.act('stop'), /Wait/)
  output('正在建图，Building map')
  assert.equal((await start).phase, 'building')
  assert.equal(f.active(), true)
  await assert.rejects(f.act('connect', 'other'), /Finish mapping/)
  await assert.rejects(f.act('start'), /unavailable/)
  assert.equal((await f.act('stop')).phase, 'finished')
  assert.equal(f.calls.filter(s => s.includes('readlink')).length, 6)
  assert.deepEqual(f.saved(), { name: 'site-l1-new' })
  assert.equal(f.active(), false)
  f.end.resolve(result('', 255))
  await assert.rejects(f.act('start'), /Connect/)
  assert.equal(f.status().phase, 'finished')
})

test('lost SSH, a failed stop and an old map never confirm completion or retry Stop automatically', async () => {
  const f = fixture([map('site-l1-old'), map('site-l1-old'), map('site-l1-new'), map('site-l1-new')],
    { attempts: 2, stop: result('', 255) })
  await f.act('connect')
  const start = f.act('start')
  await f.issued
  f.end.resolve(result('', 255))
  assert.equal((await start).phase, 'uncertain')
  assert.equal((await f.act('stop')).phase, 'uncertain')
  assert.equal((await f.act('check')).phase, 'uncertain')
  assert.deepEqual(f.saved(), { before: ['site-l1-old'] })
  await f.act('release')
  assert.equal((await f.act('connect')).phase, 'uncertain')
  assert.equal((await f.act('check')).phase, 'finished')
  assert.equal(f.calls.filter(s => s === 'SU drmap stop_mapping').length, 1)
})

test('no confirmation on timeout or a late start message', async () => {
  const f = fixture([], { startWait: 5 })
  await f.act('connect')
  const start = f.act('start')
  const output = await f.issued
  assert.equal((await start).phase, 'uncertain')
  output('Building map')
  assert.equal(f.status().phase, 'uncertain')
  f.end.resolve(result(''))
})

test('loadRobotMap validates confirmation and map completeness, runs drmap apply, and verifies active symlink', async () => {
  await assert.rejects(loadRobotMap({ name: 'office-l3-2026', confirmed: false, connect: () => () => result('') }), /Confirm/)
  await assert.rejects(loadRobotMap({ name: '../bad', confirmed: true, connect: () => () => result('') }), /valid map/)
  await assert.rejects(loadRobotMap({ name: 'active', confirmed: true, connect: () => () => result('') }), /valid map/)

  const calls = []
  const okRes = await loadRobotMap({
    name: 'office-l3-2026',
    confirmed: true,
    connect: () => async (script, opts) => {
      calls.push({ script, elevated: !!opts?.elevated })
      if (script.includes('echo READY')) return result('READY\n')
      if (script === 'SU drmap apply /var/opt/robot/data/maps/office-l3-2026') return result('Applied map\n')
      if (script.includes('readlink -f')) return result('/var/opt/robot/data/maps/office-l3-2026\n')
      return result('', 1)
    },
  })
  assert.equal(okRes.ok, true)
  assert.equal(okRes.active, 'office-l3-2026')
  assert.equal(calls.length, 3)
  assert.equal(calls[1].elevated, true)
  assert.match(okRes.out, /Active map confirmed: office-l3-2026/)

  await assert.rejects(
    loadRobotMap({
      name: 'office-l2-missing',
      confirmed: true,
      connect: () => async () => result(''),
    }),
    /missing or incomplete/,
  )

  const mismatch = await loadRobotMap({
    name: 'office-l2-2026',
    confirmed: true,
    connect: () => async (script) => {
      if (script.includes('echo READY')) return result('READY\n')
      if (script.startsWith('SU drmap apply')) return result('ok\n')
      return result('/var/opt/robot/data/maps/office-l3-2026\n')
    },
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.active, 'office-l3-2026')
})

test('Wizard preflight rejects review-only maps before requesting a map change', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'robot360-map-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash'
  if (spawnSync(bash, ['--version']).error) return t.skip('Bash unavailable')
  for (const file of ['occ_grid.yaml', 'occ_grid.pgm', 'full_cloud.pcd'])
    writeFileSync(join(dir, file), 'ok')
  let script
  const preflight = async () =>
    loadRobotMap({
      name: 'sample',
      confirmed: true,
      connect: () => async (command, opts) => {
        assert.equal(opts?.elevated, undefined)
        assert.ok(command.includes(MAPS + '/sample'))
        script = command.replaceAll(MAPS + '/sample', '.')
        const run = spawnSync(bash, ['-s'], { cwd: dir, input: script, encoding: 'utf8' })
        return result(run.stdout, run.status)
      },
    })
  writeFileSync(join(dir, 'stitched.pcd'), 'cloud')
  await assert.rejects(preflight(), /Preview only/)
  rmSync(join(dir, 'stitched.pcd'))
  writeFileSync(
    join(dir, 'alignment.json'),
    JSON.stringify({ usage: 'Review only. Not a navigation map.' }),
  )
  await assert.rejects(preflight(), /Preview only/)
  writeFileSync(join(dir, 'alignment.json'), '{}')
  const ready = spawnSync(bash, ['-s'], { cwd: dir, input: script, encoding: 'utf8' })
  assert.equal(ready.status, 0)
  assert.equal(ready.stdout.trim(), 'READY')
  writeFileSync(join(dir, 'occ_grid.pgm'), '')
  await assert.rejects(preflight(), /missing or incomplete/)
})
