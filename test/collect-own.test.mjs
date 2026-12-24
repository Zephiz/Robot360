// Two runs were recorded one after the other before either was collected: each gets its own path recording and camera
// files. ssh and scp are small stand-ins that work on a made-up robot home folder (not on Windows).
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'r360-own-'))
after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
const robot = join(root, 'robothome'), data = join(root, 'data'), maps = join(root, 'robotmaps')
const put = async (file, body = 'fixture') => {
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, body)
}
// /home/robot and the map folder on the robot are folders here
await put(join(root, 'bin/ssh'), `#!${process.execPath}
const { spawnSync } = require('child_process'), robot = ${JSON.stringify(robot)}
const last = process.argv.at(-1), script = /^echo (\\S+) \\| base64 -d \\| bash$/.exec(last)
const cmd = script ? Buffer.from(script[1], 'base64').toString() : last
const here = cmd.replaceAll('/home/robot/', robot + '/').replaceAll('/var/opt/robot/data/maps', ${JSON.stringify(maps)})
const r = spawnSync('bash', ['-c', here], { env: { ...process.env, HOME: robot, PATH: ${JSON.stringify(join(root, 'robotbin') + ':')} + process.env.PATH }, input: process.stdin.isTTY ? '' : require('fs').readFileSync(0), encoding: 'utf8' })
process.stdout.write((r.stdout + r.stderr).replaceAll(robot, '/home/robot').replaceAll(${JSON.stringify(maps)}, '/var/opt/robot/data/maps'))
process.exitCode = r.status
`)
await put(join(root, 'bin/scp'), `#!${process.execPath}
const from = process.argv.at(-2).split(':')[1].replace(/^(~|[/]home[/]robot)/, ${JSON.stringify(robot)}).replace('/var/opt/robot/data/maps', ${JSON.stringify(maps)})
require('fs').cpSync(from, require('path').basename(from), { recursive: true })
`)
// the two recorders of the robot: they write a file and go on until they are interrupted
const recorder = (file) => `#!${process.execPath}
const fs = require('fs'), a = process.argv
${file}
process.on('SIGINT', () => process.exit(0)); setInterval(() => {}, 1000)
`
await put(join(root, 'robotbin/ros2'), recorder("const d = a[a.indexOf('-o') + 1]; if (a[3] !== 'record') process.exit(0); fs.mkdirSync(d); fs.writeFileSync(d + '/' + require('path').basename(d) + '_0.db3', d)"))
await put(join(root, 'robotbin/ffmpeg'), recorder("fs.writeFileSync(a.at(-1), a.at(-1))"))
await put(join(root, 'robotbin/sudo'), '#!/bin/bash\nwhile [[ $1 == -* ]]; do [[ $1 == -p ]] && shift; shift; done; exec "$@"\n')
await put(join(root, 'robotbin/sleep'), '#!/bin/bash\nexec /bin/sleep 0.2\n')
for (const f of ['ros2', 'ffmpeg', 'sudo', 'sleep']) await chmod(join(root, 'robotbin', f), 0o755)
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

const run = async (name) => JSON.parse(await readFile(join(data, 'sessions', name, 'session.json'), 'utf8')).run
const load = async () => {
  const { robotConf } = await import('../workshop/lib/setup.mjs')
  const cameras = { front: 'rtsp://192.0.2.1/front', rear: 'rtsp://192.0.2.1/rear' }
  await put(robotConf(data), JSON.stringify({ host: '192.0.2.1', protocolHost: '192.0.2.1', user: 'robot', password: 'made-up', cameras }))
  return (await import('../workshop/capture/operations.mjs')).actions
}

test('a run collected after the next one was recorded gets its own files', { skip: process.platform === 'win32' }, async () => {
  const actions = await load()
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
  assert.deepEqual(await readdir(join(data, 'sessions/first/frontcam')), ['front_t1766000100_p01.mkv'])
  const left = await readdir(join(robot, 'robot360_cams'))
  for (const t of ['1766000900', '1766000500']) assert.ok(left.includes(`front_t${t}_p01.mkv`), 'the files of other runs are still on the robot')
})

test('one run at a time, and each run keeps its map, its path and its cameras', { skip: process.platform !== 'linux', timeout: 120000 }, async (t) => {
  const actions = await load(), active = join(maps, 'active')
  const open = async (map) => { await rm(active, { force: true }); await symlink(join(maps, map), active) }
  for (const map of ['office-l1', 'office-l2']) await put(join(maps, map, 'occ_grid.yaml'), map)
  await open('office-l1')
  for (const name of ['one', 'two']) await session(name, {})
  t.after(async () => { await actions.bagStop(); await actions.camsStop() })
  const start = async (session) => [await actions.bagStart({ session }), await actions.camsStart({ session })]
  const stop = async (session) => {
    assert.deepEqual([(await actions.bagStop({ session })).ok, (await actions.camsStop()).ok], [true, true])
    await new Promise((r) => setTimeout(r, 1100)) // camera files are named by the second they start
  }

  assert.deepEqual((await start('one')).map((r) => r.ok), [true, true])
  const first = await run('one')
  assert.equal(first.map, 'office-l1')
  // pressed again: the same recording goes on
  assert.deepEqual((await start('one')).map((r) => r.ok), [true, true])
  assert.deepEqual(await run('one'), first)
  for (const r of await start('two')) assert.match(r.error, /still recording session one\. Nothing was started/)
  assert.equal((await run('two')).camsT, undefined)
  await stop('one')
  // a second recording in the same session, without starting over
  await start('one')
  await stop('one')
  const again = await run('one')
  assert.equal(again.bagDir, bags + '/one_2')
  assert.equal(again.camsTs.length, 2)

  await open('office-l2')
  await start('two')
  await stop('two')
  await actions.collect({ session: 'one' })
  const at = (...p) => readdir(join(data, 'sessions/one', ...p))
  assert.deepEqual((await at('robot')).filter((f) => !f.endsWith('.json')).sort(), ['office-l1', 'one_2'])
  assert.deepEqual(await at('frontcam'), again.camsTs.map((t) => `front_t${t}_p01.mkv`))
  // the second run is still on the robot only: Start today fresh keeps its session
  const { sessionExtras, sessionCopy } = await import('../workshop/lib/freshguard.mjs')
  const dir = join(data, 'sessions/two')
  const kept = await sessionCopy(dir, { extras: await sessionExtras(dir) })
  assert.equal(kept.ok, false)
  assert.equal(kept.why, 'not collected yet: the path recording, the robot cameras')
})
