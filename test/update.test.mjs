// Update & restart (workshop/lib/update.mjs): a plain git pull like the original wizard. A local edit to a file the
// update does not touch is kept and the update goes ahead; one the update would overwrite stops it, changing nothing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitIn, pullUpdate } from '../workshop/lib/update.mjs'

async function repos(t) {
  const dir = await mkdtemp(join(tmpdir(), 'r360-update-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const origin = join(dir, 'origin.git'), team = join(dir, 'team'), laptop = join(dir, 'laptop')
  const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false']
  await gitIn(dir, 'init', '-q', '--bare', '-b', 'main', origin)
  await gitIn(dir, 'clone', '-q', '--config', 'core.autocrlf=false', origin, team)
  await writeFile(join(team, 'tools.js'), 'tools v1\n')
  await writeFile(join(team, 'wizard.js'), 'wizard v1\n')
  await gitIn(team, 'add', '.')
  await gitIn(team, ...id, 'commit', '-q', '-m', 'v1')
  await gitIn(team, 'push', '-q', 'origin', 'HEAD:main')
  await gitIn(dir, 'clone', '-q', '--config', 'core.autocrlf=false', origin, laptop)
  const publish = async (file, body) => {
    await writeFile(join(team, file), body)
    await gitIn(team, ...id, 'commit', '-q', '-am', 'change ' + file)
    await gitIn(team, 'push', '-q', 'origin', 'HEAD:main')
  }
  return { laptop, publish, id }
}

test('nothing new: already up to date, even with a local edit', async (t) => {
  const { laptop } = await repos(t)
  await writeFile(join(laptop, 'tools.js'), 'my local edit\n')
  const r = await pullUpdate(laptop)
  assert.equal(r.out, 'Already up to date.')
  assert.equal(await readFile(join(laptop, 'tools.js'), 'utf8'), 'my local edit\n')
})

test('local edit in a file the update does not touch: pulls and keeps the edit', async (t) => {
  const { laptop, publish } = await repos(t)
  await publish('wizard.js', 'wizard v2\n')
  await writeFile(join(laptop, 'tools.js'), 'my local edit\n')
  const r = await pullUpdate(laptop)
  assert.match(r.out, /^Updated to [0-9a-f]{8}$/)
  assert.equal(await readFile(join(laptop, 'wizard.js'), 'utf8'), 'wizard v2\n')
  assert.equal(await readFile(join(laptop, 'tools.js'), 'utf8'), 'my local edit\n')
})

test('local edit in a file the update changes: refuses, names the file, changes nothing', async (t) => {
  const { laptop, publish } = await repos(t)
  await publish('tools.js', 'tools v2\n')
  await writeFile(join(laptop, 'tools.js'), 'my local edit\n')
  const before = await gitIn(laptop, 'rev-parse', 'HEAD')
  await assert.rejects(pullUpdate(laptop), (e) => {
    assert.match(e.message, /^Update failed, nothing was changed/)
    assert.match(e.message, /tools\.js/)
    return true
  })
  assert.equal(await gitIn(laptop, 'rev-parse', 'HEAD'), before)
  assert.equal(await readFile(join(laptop, 'tools.js'), 'utf8'), 'my local edit\n')
})

test('commit made and pushed from this folder: reports the update since the running code', async (t) => {
  const { laptop, id } = await repos(t)
  const running = await gitIn(laptop, 'rev-parse', 'HEAD')
  await writeFile(join(laptop, 'wizard.js'), 'wizard v2\n')
  await gitIn(laptop, ...id, 'commit', '-q', '-am', 'fix made on the laptop')
  await gitIn(laptop, 'push', '-q', 'origin', 'HEAD:main')
  const r = await pullUpdate(laptop, running)
  assert.equal(r.from, running)
  assert.match(r.out, /^Updated to [0-9a-f]{8}$/)
  assert.equal(r.out.slice(11), (await gitIn(laptop, 'rev-parse', 'HEAD')).slice(0, 8))
})