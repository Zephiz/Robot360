// Two runs were recorded one after the other before either was collected: each gets its own path recording and camera
// files. ssh and scp are small stand-ins that work on a made-up robot home folder (not on Windows).
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'r360-own-'))
after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
const robot = join(root, 'robothome'), data = join(root, 'data')
const put = async (file, body = 'fixture') => {
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, body)
}
// /home/robot on the robot is that folder here
await put(join(root, 'bin/ssh'), `#!${process.execPath}
const { spawnSync } = require('child_process'), robot = ${JSON.stringify(robot)}
const last = process.argv.at(-1), script = /^echo (\\S+) \\| base64 -d \\| bash$/.exec(last)
const cmd = script ? Buffer.from(script[1], 'base64').toString() : last
const r = spawnSync('bash', ['-c', cmd.replaceAll('/home/robot/', robot + '/')], { env: { ...process.env, HOME: robot }, encoding: 'utf8' })
process.stdout.write((r.stdout + r.stderr).replaceAll(robot, '/home/robot'))
process.exitCode = r.status
`)
await put(join(root, 'bin/scp'), `#!${process.execPath}
const from = process.argv.at(-2).split(':')[1].replace(/^(~|[/]home[/]robot)/, ${JSON.stringify(robot)})
require('fs').cpSync(from, require('path').basename(from), { recursive: true })
`)
for (const f of ['ssh', 'scp']) await chmod(join(root, 'bin', f), 0o755)
Object.assign(process.env, {
  PATH: join(root, 'bin') + delimiter + process.env.PATH,
  R360_HOME: join(root, 'home'),
  R360_PROJECT: data,
  R360_TEMP: join(root, 'tmp'),
  R360_OFFLINE: '',
})
const bags = '/home/robot/robot360_bags'
const session = (name, run) => put(join(data, 'sessions', name, 'session.json'), JSON.stringify({ site: 'office', floor: 'L1', route: 'loop', run: { cams: ['front', 'rear'], ...run } }))

test('a run collected after the next one was recorded gets its own files', { skip: process.platform === 'win32' }, async () => {
  const { robotConf } = await import('../workshop/lib/setup.mjs')
  await put(robotConf(data), JSON.stringify({ host: '192.0.2.1', protocolHost: '192.0.2.1', user: 'robot', password: 'made-up' }))
  const { actions } = await import('../workshop/capture/operations.mjs')
  // the stand-in robot keeps its recordings under its own home folder
  const own = (name) => join(robot, 'robot360_bags', name)
  for (const name of ['first', 'second']) await put(join(own(name), name + '_0.db3'), name)
  await put(join(robot, 'robot360_bags/current.dir'), own('second'))
  for (const [t, name] of [['1766000100', 'first'], ['1766000900', 'second'], ['1766000500', 'nobody']]) await put(join(robot, `robot360_cams/front_t${t}_p01.mkv`), name)
  await session('first', { bagDir: bags + '/first', camsT: '1766000100' })
  await session('second', { bagDir: bags + '/second', camsT: '1766000900' })
  await session('third', {})

  // no recording of its own is known: the newest one belongs to the second run
  const third = await actions.bagCopy({ session: 'third' })
  assert.equal(third.ok, false)
  assert.match(third.out, /started in session second/)
  assert.deepEqual(await readdir(join(data, 'sessions/third/robot')), [])

  await actions.collect({ session: 'first' })
  assert.deepEqual(await readdir(join(data, 'sessions/first/robot/first')), ['first_0.db3'])
  assert.deepEqual(await readdir(join(data, 'sessions/first/frontcam')), ['front_t1766000100_p01.mkv', 'front_t1766000500_p01.mkv'], 'and the file nobody else started')
  assert.ok((await readdir(join(robot, 'robot360_cams'))).includes('front_t1766000900_p01.mkv'), 'the next run is still on the robot')
})
