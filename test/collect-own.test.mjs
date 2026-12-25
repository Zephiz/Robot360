// Two runs were recorded one after the other before either was collected: each gets its own path recording and camera
// files. ssh and scp are small stand-ins that work on a made-up robot home folder (not on Windows).
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import net from 'node:net'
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
// a lost answer: the robot did it, but the laptop never hears back. The file names a word of the command, with ! when
// the robot never got it.
const lose = ${JSON.stringify(join(root, 'lose'))}, word = require('fs').existsSync(lose) && require('fs').readFileSync(lose, 'utf8')
if (word && word[0] === '!' && cmd.includes(word.slice(1))) { console.log('ssh: no route'); process.exit(255) }
const r = spawnSync('bash', ['-c', here], { env: { ...process.env, HOME: robot, PATH: ${JSON.stringify(join(root, 'robotbin') + ':')} + process.env.PATH }, input: process.stdin.isTTY ? '' : require('fs').readFileSync(0), encoding: 'utf8' })
if (word && cmd.includes(word)) { console.log('ssh: connection lost'); process.exit(255) }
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
// the X5 over Bluetooth: each recording is a file on the card, drive D: of this made-up PC
const card = join(root, 'pc', 'D:\\', 'DCIM/Camera01')
await mkdir(card, { recursive: true })
await put(join(root, 'bin/py'), `#!${process.execPath}
if (process.argv[2] === '-c') process.exit(0)
let clip = null, n = 100
require('readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, op } = JSON.parse(line), d = new Date(), p = (v) => String(v).padStart(2, '0'), done = op === 'stop' && clip
  if (op === 'start') clip = 'VID_' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '_00_' + ++n + '.insv'
  if (done) { require('fs').writeFileSync(${JSON.stringify(card + '/')} + done, done); clip = null }
  console.log(JSON.stringify({ id, ok: true, recording: !!clip, out: op, ...(done && { file: done }) }))
  if (op === 'disconnect') process.exit(0)
})
`)
for (const f of ['ssh', 'scp', 'py']) await chmod(join(root, 'bin', f), 0o755)
Object.assign(process.env, {
  PATH: join(root, 'bin') + delimiter + process.env.PATH,
  R360_PYTHON: join(root, 'bin/py'),
  R360_HOME: join(root, 'home'),
  R360_PROJECT: data,
  R360_TEMP: join(root, 'tmp'),
  R360_OFFLINE: '',
})
const bags = '/home/robot/robot360_bags'
const session = (name, run) => put(join(data, 'sessions', name, 'session.json'), JSON.stringify({ site: 'office', floor: 'L1', route: 'loop', run: { cams: ['front', 'rear'], ...run } }))

// the login port answers, nothing else of the robot does. The PC's drives are under pc/.
async function field(t, actions) {
  const port22 = net.createServer((s) => s.destroy()), real = net.connect, here = process.cwd()
  await new Promise((done) => port22.listen(0, '127.0.0.1', () => done()))
  t.mock.method(net, 'connect', (/** @type {any} */ o) => real({ host: '127.0.0.1', port: o.port === 22 ? port22.address().port : 1 }))
  process.chdir(join(root, 'pc'))
  t.after(async () => { await lose(''); await actions.runStop({ session: 'after', x5: false }); process.chdir(here); port22.close() })
}
const second = () => new Promise((r) => setTimeout(r, 1100)) // camera files are named by the second they start
const lose = (word) => put(join(root, 'lose'), word)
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

test('a lost answer, a start by mistake and a missing Stop do not mix up runs', { skip: process.platform !== 'linux', timeout: 180000 }, async (t) => {
  const actions = await load(), active = join(maps, 'active')
  const open = async (map) => { await rm(active, { force: true }); await symlink(join(maps, map), active) }
  for (const map of ['office-l1', 'office-l2']) await put(join(maps, map, 'occ_grid.yaml'), map)
  await open('office-l1')
  for (const name of ['lost', 'twice', 'open', 'after']) await session(name, {})
  await field(t, actions)
  const x5 = false
  const start = (session) => actions.runStart({ session, x5 })
  const stop = async (session) => { const r = await actions.runStop({ session, x5 }); await second(); return r }
  const files = (session, ...p) => readdir(join(data, 'sessions', session, ...p))
  const robotDirs = async (session) => (await files(session, 'robot')).filter((f) => !/\.(json|jsonl|txt)$/.test(f)).sort()

  // the robot starts a second time, but the laptop doesn't hear it: Stop says which files they are
  assert.equal((await start('lost')).ok, true)
  assert.equal((await stop('lost')).ok, true)
  const first = await run('lost')
  await lose('robot360_bags; mkdir')
  const again = await start('lost')
  assert.equal(again.parts.bag, false)
  await lose('')
  assert.equal((await run('lost')).unsure, true)
  assert.equal((await stop('lost')).ok, true)
  const found = await run('lost')
  assert.equal(found.bagDir, bags + '/lost_2')
  assert.equal(found.map, 'office-l1')
  assert.deepEqual(found.before.map((b) => [b.bagDir, b.camsT]), [[first.bagDir, first.camsT]])

  // Start pressed once more after a good run, then Start over: the good run counts again, with its own map
  assert.equal((await start('twice')).ok, true)
  assert.equal((await stop('twice')).ok, true)
  const good = await run('twice')
  await start('twice')
  assert.equal((await run('twice')).bagDir, bags + '/twice_2')
  await second()
  assert.equal((await actions.runDiscard({ session: 'twice', del: true })).ok, true)
  const back = await run('twice')
  for (const k of ['started', 'stopped', 'bagDir', 'camsT', 'map']) assert.equal(back[k], good[k], k)
  assert.deepEqual([back.bagDirs, back.camsTs], [good.bagDirs, good.camsTs])

  // the answer to Stop is lost and nobody presses it again
  assert.equal((await start('open')).ok, true)
  await lose('case "stop" in')
  assert.equal((await stop('open')).ok, false)
  await lose('')
  assert.equal((await run('open')).stopped, null)
  await open('office-l2')
  assert.equal((await start('after')).ok, true)
  // the clips start right after the path; the next run's clip is the longer one
  const clip = (iso, n) => { const d = new Date(Date.parse(iso) + 5000), p = (v) => String(v).padStart(2, '0'); return `VID_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_00_00${n}.insv` }
  // the run without a Stop was 20 minutes earlier
  const meta = join(data, 'sessions/open/session.json'), m = JSON.parse(await readFile(meta, 'utf8'))
  m.run.started = new Date(Date.parse(m.run.started) - 1200000).toISOString()
  await writeFile(meta, JSON.stringify(m))
  const own = clip(m.run.started, 1), next = clip((await run('after')).started, 2)
  await put(join(card, own), 'short')
  await put(join(card, next), 'the longer clip')
  await stop('after')
  for (const name of ['lost', 'twice', 'open']) await actions.collect({ session: name })
  await second()
  assert.deepEqual(await robotDirs('lost'), ['lost_2', 'office-l1'])
  assert.deepEqual(await files('lost', 'frontcam'), found.camsTs.map((t) => `front_t${t}_p01.mkv`))
  assert.deepEqual(await robotDirs('twice'), ['office-l1', 'twice'])
  assert.deepEqual(await files('twice', 'frontcam'), [`front_t${good.camsT}_p01.mkv`])
  assert.deepEqual(await robotDirs('open'), ['office-l1', 'open'])
  assert.deepEqual(await files('open', 'x5'), [own])

  // the X5 said at Stop which clip it closed: that one is taken, also when a longer one is on the card
  const later = join(data, 'sessions/after/session.json'), a = JSON.parse(await readFile(later, 'utf8'))
  a.run.x5File = next
  await writeFile(later, JSON.stringify(a))
  await put(join(card, clip(a.run.started, 3)), 'a clip that is longer still')
  await actions.collect({ session: 'after' })
  await second()
  assert.deepEqual(await files('after', 'x5'), [next])
  assert.deepEqual(await robotDirs('after'), ['after', 'office-l2'])
})

test('parts started one by one, tries after the run and lost answers leave the run as it was', { skip: process.platform !== 'linux', timeout: 180000 }, async (t) => {
  const actions = await load(), active = join(maps, 'active')
  const { sessionExtras } = await import('../workshop/lib/freshguard.mjs')
  const open = async (map) => { await rm(active, { force: true }); await symlink(join(maps, map), active) }
  for (const map of ['office-l1', 'office-l2']) await put(join(maps, map, 'occ_grid.yaml'), map)
  for (const name of ['parts', 'tried', 'over', 'deaf', 'dropped', 'after']) await session(name, { cams: undefined })
  await field(t, actions)
  t.after(async () => (await import('../workshop/lib/x5ble.mjs')).op('disconnect'))
  const files = async (session, ...p) => (await readdir(join(data, 'sessions', session, ...p)).catch(() => [])).filter((f) => !/\.(json|jsonl|txt)$/.test(f)).sort()
  const collect = async (session) => { await actions.collect({ session }); await second(); await actions.collect({ session }) }
  const waiting = async (session) => (await sessionExtras(join(data, 'sessions', session))).waiting
  const all = async (action, session) => { const r = await actions[action]({ session }); assert.equal(r.ok, true, r.out || r.error); await second() }

  // one part after the other; the next floor's map is loaded before the files are collected
  await open('office-l1')
  await all('bagStart', 'parts')
  await all('bagStop', 'parts')
  await all('camsStart', 'parts')
  await all('camsStop', 'parts')
  for (const op of ['start', 'stop']) assert.equal((await actions.x5({ op, session: 'parts' })).ok, true)
  const clip = (await run('parts')).x5File
  assert.match(clip, /^VID_/)
  await open('office-l2')
  await collect('parts')
  assert.deepEqual([await files('parts', 'robot'), await files('parts', 'x5')], [['office-l1', 'parts'], [clip]])
  assert.equal((await files('parts', 'rearcam')).length, 1)
  assert.deepEqual(await waiting('parts'), [])

  // the X5 and the cameras are tried once more after a whole run: the run keeps its clip, path and map
  await all('runStart', 'tried')
  await all('runStop', 'tried')
  const whole = await run('tried')
  await all('camsStart', 'tried')
  await all('camsStop', 'tried')
  for (const op of ['start', 'stop']) assert.equal((await actions.x5({ op, session: 'tried' })).ok, true)
  const now = await run('tried')
  for (const k of ['started', 'stopped', 'bagDir', 'camsT', 'map', 'x5File', 'x5Started']) assert.equal(now[k], whole[k], k)
  assert.equal(now.camsTs.length, 2)
  await collect('tried')
  assert.deepEqual([await files('tried', 'robot'), await files('tried', 'x5')], [['office-l2', 'tried'], [whole.x5File]])
  assert.deepEqual(await waiting('tried'), [])

  // Stop once more after Start over: there is no recording left to wait for
  await all('runStart', 'over')
  assert.equal((await actions.runDiscard({ session: 'over', del: true })).ok, true)
  await actions.runStop({ session: 'over', x5: false })
  assert.equal((await run('over')).bagDir, null)
  assert.deepEqual(await waiting('over'), [])
  // two attempts set aside: the robot names both folders after the session
  for (let i = 0; i < 2; i++) {
    await all('runStart', 'over')
    assert.equal((await actions.runDiscard({ session: 'over' })).ok, true)
  }
  assert.deepEqual((await readdir(join(robot, 'robot360_bags/discarded'))).filter((f) => f.startsWith('over') && !f.endsWith('.log')).sort(), ['over', 'over_2'])
  assert.ok(!(await readdir(join(robot, 'robot360_bags'))).includes('over'))

  // the cameras record, but their answer is lost: Stop finds the files and Collect copies both
  await lose('rec.sh front')
  assert.equal((await actions.runStart({ session: 'deaf', x5: false })).parts.cams, false)
  await lose('')
  await second()
  assert.equal((await run('deaf')).cams, undefined)
  await all('runStop', 'deaf')
  await collect('deaf')
  assert.deepEqual([(await files('deaf', 'frontcam')).length, (await files('deaf', 'rearcam')).length], [1, 1])
  assert.deepEqual(await waiting('deaf'), [])

  // a second start reaches the X5 but not the robot: the first one counts again, with its own clip
  await all('runStart', 'dropped')
  await all('runStop', 'dropped')
  const kept = await run('dropped')
  await lose('!robot360_')
  assert.deepEqual((await actions.runStart({ session: 'dropped' })).parts, { bag: false, cams: false, x5: true })
  await lose('')
  await second()
  await all('runStop', 'dropped')
  assert.notEqual((await run('dropped')).x5File, kept.x5File)
  await collect('dropped')
  assert.deepEqual([await files('dropped', 'x5'), (await run('dropped')).bagDir], [[kept.x5File], kept.bagDir])

  // only the path is started again, the cameras go on: Start over deletes the new path and nothing else
  await all('runStart', 'after')
  const both = await run('after')
  await actions.bagStop({ session: 'after' })
  await actions.bagStart({ session: 'after' })
  const asked = await actions.runAttempt({ session: 'after' })
  assert.notEqual(asked.bagDir, both.bagDir)
  assert.deepEqual([asked.camsT, asked.x5File || asked.x5Started], [null, null])
  const gone = await actions.runDiscard({ session: 'after', del: true })
  assert.match(gone.out, /stays on the X5 card/)
  assert.deepEqual((await readdir(join(robot, 'robot360_cams'))).filter((f) => f.includes(`_t${both.camsT}_`) && f.endsWith('.mkv')).length, 2)
  assert.deepEqual([(await run('after')).bagDir, (await run('after')).camsTs], [both.bagDir, both.camsTs])
})
