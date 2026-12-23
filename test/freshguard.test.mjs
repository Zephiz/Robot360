// Start today fresh: nothing is deleted before a verified copy exists (workshop/lib/freshguard.mjs).
// The robot side runs the real read-only bash script against a made-up robot home folder.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  robotPrintScript,
  parseRobotPrints,
  x5Copy,
  robotCopy,
  sessionCopy,
  sessionExtras,
  sessionNeeds,
} from '../workshop/lib/freshguard.mjs'
import { dataPlace } from '../workshop/lib/paths.mjs'

// Git Bash can inherit Windows find.exe ahead of GNU find on the developer PC.
function robotBash(script, env = process.env) {
  const prefix = process.platform === 'win32' ? 'export PATH=/usr/bin:/bin:$PATH\n' : ''
  return spawnSync('bash', ['-c', prefix + script], { env, encoding: 'utf8' })
}
const hasBash = robotBash('md5sum --version && stat --version && find --version').status === 0

async function world(t) {
  const root = await mkdtemp(join(tmpdir(), 'r360-fresh-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const robot = join(root, 'robothome'), sessions = join(root, 'sessions'), downloads = join(root, 'Downloads')
  const put = async (file, body) => {
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, body)
  }
  // on the robot: one path recording, one camera part, the recorder's log (never copied)
  await put(join(robot, 'robot360_bags', '2026-12-14_run', '2026-12-14_run_0.db3'), 'pose data '.repeat(50))
  await put(join(robot, 'robot360_bags', '2026-12-14_run', 'metadata.yaml'), 'rosbag2: 1\n')
  await put(join(robot, 'robot360_bags', '2026-12-14_run.log'), 'recorder log\n')
  await put(join(robot, 'robot360_cams', 'front_t1765670400_p00.mkv'), 'front camera bytes')
  // the session Collect made: copies of all of it, plus the X5 clip and the controller's front camera
  const s = join(sessions, '2026-12-14_run')
  await put(join(s, 'robot', '2026-12-14_run', '2026-12-14_run_0.db3'), 'pose data '.repeat(50))
  await put(join(s, 'robot', '2026-12-14_run', 'metadata.yaml'), 'rosbag2: 1\n')
  await put(join(s, 'frontcam', 'front_t1765670400_p00.mkv'), 'front camera bytes')
  await put(join(s, 'x5', 'VID_20261214_091500_00_007.insv'), 'x'.repeat(1000))
  await put(join(s, 'x5', 'LRV_20261214_091500_01_007.lrv'), 'y'.repeat(100))
  await put(join(s, 'robot', 'navstate.jsonl'), '{}\n')
  return { root, robot, sessions, downloads, s, put, kept: [{ name: '2026-12-14_run', dir: s }] }
}
const prints = (robot, paths, md5 = true) => {
  const r = robotBash(robotPrintScript(paths, { md5 }), { ...process.env, HOME: robot })
  assert.equal(r.status, 0, r.stderr)
  return parseRobotPrints(r.stdout)
}

test('robot print script only accepts Robot360 recording paths', () => {
  for (const bad of ['/etc/passwd', '~/robot360_bags/../x', '~/robot360_bags/a b', '/home/user/robot360_bags/x;rm', '~/maps/x'])
    assert.throws(() => robotPrintScript([bad]), /Not a Robot360 recording path/, bad)
  assert.doesNotThrow(() => robotPrintScript(['/home/user/robot360_cams/discarded/front_t1_p00.mkv', '~/robot360_bags/2026-12-14_run']))
})

test('a robot file is deleted only with a copy of the same size and MD5 in a session that stays', { skip: !hasBash }, async (t) => {
  const w = await world(t)
  const bag = '~/robot360_bags/2026-12-14_run', cam = '/home/user/robot360_cams/front_t1765670400_p00.mkv'.replace('/home/user', '~'), log = '~/robot360_bags/2026-12-14_run.log'
  const p = prints(w.robot, [bag, cam, log, '~/robot360_bags/gone'])
  assert.equal(p.get(bag).kind, 'dir')
  assert.deepEqual(p.get(bag).files.map((f) => f.rel), ['2026-12-14_run_0.db3', 'metadata.yaml'])
  assert.match(p.get(bag).files[0].md5, /^[0-9a-f]{32}$/)
  assert.equal(p.get('~/robot360_bags/gone').kind, null)

  assert.equal((await robotCopy(p.get(bag), w.kept)).ok, true)
  assert.equal((await robotCopy(p.get(cam), w.kept)).copy, '2026-12-14_run/frontcam/front_t1765670400_p00.mkv')
  // the recorder log was never copied; a file no longer on the robot is not deleted either
  assert.match((await robotCopy(p.get(log), w.kept)).why, /no copy/)
  assert.equal((await robotCopy(p.get('~/robot360_bags/gone'), w.kept)).ok, false)
  // no session that stays: no delete
  assert.equal((await robotCopy(p.get(bag), [])).ok, false)
  // same size, different content: refused on MD5; a missing file in the copied folder: refused
  await writeFile(join(w.s, 'frontcam', 'front_t1765670400_p00.mkv'), 'front camera bytez')
  assert.match((await robotCopy(p.get(cam), w.kept)).why, /different content \(MD5\)/)
  await rm(join(w.s, 'robot', '2026-12-14_run', 'metadata.yaml'))
  assert.match((await robotCopy(p.get(bag), w.kept)).why, /metadata\.yaml: missing/)
  // the delete never accepts a size-only answer
  const quick = prints(w.robot, [cam], false)
  assert.equal(quick.get(cam).files[0].md5, null)
  assert.match((await robotCopy(quick.get(cam), w.kept)).why, /no MD5/)
})

test('an X5 card clip is deleted only with a same-name, same-size copy in a session that stays', async (t) => {
  const w = await world(t)
  const clip = { name: 'VID_20261214_091500_00_007.insv', size: 1000 }
  assert.deepEqual(x5Copy(clip, w.kept), { ok: true, copy: '2026-12-14_run/x5/VID_20261214_091500_00_007.insv', how: 'same name and size' })
  assert.match(x5Copy({ ...clip, size: 1001 }, w.kept).why, /1000 bytes, the card has 1001/)
  assert.match(x5Copy({ name: 'VID_20261214_101500_00_008.insv', size: 5 }, w.kept).why, /no copy/)
  assert.equal(x5Copy({ name: clip.name }, w.kept).ok, false)
  assert.equal(x5Copy(clip, []).ok, false)
  // an unfinished copy (.part) does not count
  await rm(join(w.s, 'x5', clip.name))
  await writeFile(join(w.s, 'x5', clip.name + '.part'), 'x'.repeat(1000))
  assert.equal(x5Copy(clip, w.kept).ok, false)
})

test('a session folder is deleted only while its recordings stay on the card and the robot', { skip: !hasBash }, async (t) => {
  const w = await world(t)
  const need = sessionNeeds(w.s)
  assert.deepEqual(need.robot.sort(), ['~/robot360_bags/2026-12-14_run', '~/robot360_cams/front_t1765670400_p00.mkv'])
  assert.deepEqual(need.x5.sort(), ['LRV_20261214_091500_01_007.lrv', 'VID_20261214_091500_00_007.insv'])
  const robot = prints(w.robot, need.robot)
  const card = new Map([['VID_20261214_091500_00_007.insv', 1000], ['LRV_20261214_091500_01_007.lrv', 100]])
  assert.deepEqual(await sessionCopy(w.s, { card, robot }), { ok: true, state: 'safe', count: 4, places: ['the X5 card', 'the robot'] })
  // the card was not listed, or the robot not reached: refused
  assert.match((await sessionCopy(w.s, { card: null, robot })).why, /X5 card was not listed/)
  assert.match((await sessionCopy(w.s, { card, robot: null })).why, /robot was not reached/)
  assert.equal((await sessionCopy(w.s, { card, robot: null })).state, 'unchecked')
  // the card copy is gone or is being deleted in the same go: the session holds the only copy
  card.delete('LRV_20261214_091500_01_007.lrv')
  assert.match((await sessionCopy(w.s, { card, robot })).why, /x5\/LRV_20261214_091500_01_007\.lrv: not on the X5 card any more/)
  assert.equal((await sessionCopy(w.s, { card, robot })).state, 'only')
  card.set('LRV_20261214_091500_01_007.lrv', 100)
  assert.match((await sessionCopy(w.s, { card, robot, going: new Set(['x5:VID_20261214_091500_00_007.insv']) })).why, /card copy is ticked too/)
  assert.match((await sessionCopy(w.s, { card, robot, going: new Set(['~/robot360_bags/2026-12-14_run']) })).why, /robot copy is ticked too/)
  // Collect deletes the robot's camera part after its checked copy: the session then holds the only copy
  await rm(join(w.robot, 'robot360_cams', 'front_t1765670400_p00.mkv'))
  assert.match((await sessionCopy(w.s, { card, robot: prints(w.robot, need.robot) })).why, /frontcam\/front_t1765670400_p00\.mkv: not on the robot any more/)
  // a controller front camera video counts while Downloads still has it
  await w.put(join(w.robot, 'robot360_cams', 'front_t1765670400_p00.mkv'), 'front camera bytes')
  await w.put(join(w.s, 'frontcam', '2026-12-14-09-15-00.mp4'), 'controller video')
  const robot2 = prints(w.robot, need.robot)
  assert.match((await sessionCopy(w.s, { card, robot: robot2, downloads: w.downloads })).why, /2026-12-14-09-15-00\.mp4: not in Downloads/)
  await w.put(join(w.downloads, '2026-12-14-09-15-00.mp4'), 'controller video')
  assert.equal((await sessionCopy(w.s, { card, robot: robot2, downloads: w.downloads })).ok, true)
  // a session with no recordings (made, never recorded) can go
  const empty = join(w.sessions, '2026-12-14_empty')
  await w.put(join(empty, 'session.json'), '{}')
  assert.deepEqual(await sessionCopy(empty, {}), { ok: true, state: 'safe', count: 0, places: [] })
  assert.equal(await readFile(join(w.s, 'x5', 'VID_20261214_091500_00_007.insv'), 'utf8'), 'x'.repeat(1000))
})

test('notes, maps and other files without a copy keep a session', async (t) => {
  const w = await world(t)
  const s = join(w.sessions, '2026-12-14_noted'), extras = (o) => sessionExtras(s, o)
  // what every new session, Collect and Process make is not counted
  for (const f of ['session.json', 'processing.json', 'README.txt', 'x5/WHERE FILES GO.txt', 'desktop.ini', 'robot/navstate.jsonl', 'robot/cams.json', 'viewer/index.html', 'export/stitched.mp4', 'qa/report.html', 'x5/clip.insv.part'])
    await w.put(join(s, f), 'made')
  await w.put(join(s, 'extras', 'notes.txt'), 'Notes - 2026-12-14_noted\n')
  await w.put(join(s, 'extras', 'staged_changes.txt'), '# what | where | nearest stop | photo\n')
  await w.put(join(s, 'viewer', 'data', 'annotations.json'), '{"items":[]}')
  assert.deepEqual(await extras(), [])
  // its own recordings are checked by sessionCopy, not here
  await w.put(join(s, 'robot', '2026-12-14_noted', 'run_0.db3'), 'pose')
  await w.put(join(s, 'x5', 'VID_20261214_091500_00_007.insv'), 'x')
  assert.deepEqual(await extras(), [])

  await w.put(join(s, 'extras', 'notes.txt'), 'Notes - 2026-12-14_noted\n\nStop 3 blocked\n')
  await w.put(join(s, 'extras', 'door.jpg'), 'photo')
  await w.put(join(s, 'viewer', 'data', 'measurements.json'), '{"items":[{"num":1}]}')
  assert.deepEqual(await extras(), ['notes', 'measurements', '1 other file (extras/door.jpg)'])
  const kept = await sessionCopy(s, { extras: await extras(), card: new Map([['VID_20261214_091500_00_007.insv', 1]]) })
  assert.equal(kept.ok, false)
  assert.equal(kept.state, 'only')
  assert.match(kept.why, /no other copy of notes, measurements/)

  // a map counts as copied only when every file of it is there with the same content
  const map = 'office-l3-20261214-080000', library = join(w.root, 'maps', 'office', 'L3', map), maps = () => [library]
  await rm(join(s, 'extras'), { recursive: true })
  await rm(join(s, 'viewer'), { recursive: true })
  for (const [f, body] of [['occ_grid.yaml', 'grid'], ['.sessions/session_0/poses.txt', '1 2 3']]) await w.put(join(s, 'robot', map, f), body)
  assert.deepEqual(await extras(), ['map ' + map])
  assert.deepEqual(await extras({ maps }), ['map ' + map])
  await w.put(join(library, 'occ_grid.yaml'), 'grid')
  assert.deepEqual(await extras({ maps }), ['map ' + map], 'its path is missing in the copy')
  await w.put(join(library, '.sessions/session_0/poses.txt'), '1 2 4')
  assert.deepEqual(await extras({ maps }), ['map ' + map], 'same size, other content')
  assert.deepEqual(await extras({ maps, needMd5: false }), [], 'the quick list compares sizes')
  await w.put(join(library, '.sessions/session_0/poses.txt'), '1 2 3')
  await w.put(join(library, 'map.json'), '{}')
  assert.deepEqual(await extras({ maps }), [])
})

test('the list names the real place of the sessions', () => {
  assert.equal(dataPlace('G:\\My Drive\\Sync_Workspace', true), 'Google Drive')
  assert.equal(dataPlace('H:\\.shortcut-targets-by-id\\1a2b\\Sync_Workspace', true), 'Google Drive')
  assert.equal(dataPlace('\\\\office-nas\\Sync_Workspace', true), 'Shared folder')
  assert.equal(dataPlace('C:\\Users\\team\\.robot360\\workshop', false), 'This PC')
})
