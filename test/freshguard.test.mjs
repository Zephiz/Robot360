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
  assert.deepEqual(await sessionCopy(w.s, { card, robot }), { ok: true, state: 'safe', count: 4, maps: 0, places: ['the X5 card', 'the robot'] })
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
  // a file someone put next to the path recording is nowhere else; what SQLite leaves there is not
  await w.put(join(w.s, 'robot', '2026-12-14_run', '2026-12-14_run_0.db3-shm'), '')
  assert.equal((await sessionCopy(w.s, { card, robot: robot2, downloads: w.downloads })).ok, true)
  await w.put(join(w.s, 'robot', '2026-12-14_run', 'stop 3 was blocked.txt'), 'pallet')
  assert.match((await sessionCopy(w.s, { card, robot: robot2, downloads: w.downloads })).why, /no other copy of robot\/2026-12-14_run\/stop 3 was blocked\.txt/)
  // a session with no recordings (made, never recorded) can go
  const empty = join(w.sessions, '2026-12-14_empty')
  await w.put(join(empty, 'session.json'), '{}')
  assert.deepEqual(await sessionCopy(empty, {}), { ok: true, state: 'safe', count: 0, maps: 0, places: [] })
  assert.equal(await readFile(join(w.s, 'x5', 'VID_20261214_091500_00_007.insv'), 'utf8'), 'x'.repeat(1000))
})

test('notes and other files without a copy keep a session', async (t) => {
  const w = await world(t)
  const s = join(w.sessions, '2026-12-14_noted'), only = async () => (await sessionExtras(s)).only
  const put = (file, body) => w.put(join(s, file), typeof body === 'string' ? body : JSON.stringify(body))
  // what every new session, Collect and Process make is not counted
  for (const f of ['session.json', 'processing.json', 'owner.sqlite', 'README.txt', 'x5/WHERE FILES GO.txt', 'x5/README.txt', 'desktop.ini', 'robot/navstate.jsonl', 'robot/cams.json', 'viewer/index.html', 'export/stitched.mp4', 'qa/report.html', 'x5/clip.insv.part'])
    await put(f, 'made')
  await put('extras/notes.txt', 'Notes - 2026-12-14_noted\n')
  await put('extras/staged_changes.txt', '# what | where | nearest stop | photo\n')
  await put('viewer/data/annotations.json', { items: [] })
  await put('viewer/data/measurements.json', { items: [], earlier: [] })
  assert.deepEqual(await only(), [])
  assert.deepEqual(sessionNeeds(s).x5, [], 'a README in x5 is not a recording')
  // its own recordings are checked by sessionCopy, not here
  await put('robot/2026-12-14_noted/run_0.db3', 'pose')
  await put('x5/VID_20261214_091500_00_007.insv', 'x')
  assert.deepEqual(await only(), [])

  // started over without a reason: the Wizard wrote these lines, nobody typed anything
  const again = '\n--- 14/12/2026, 09:20:00 (capture wizard) ---\nRun redone at: 09:20:00\n'
  await put('extras/notes.txt', again + 'Interrupted attempt: deleted\n')
  assert.deepEqual(await only(), [])
  for (const typed of [again + 'Reason: door closed\nInterrupted attempt: deleted\n', '\n--- 14/12/2026, 09:30:00 (capture wizard) ---\nRun: demo L1\nMap: m\nNotes: Stop 3 blocked\n', 'Stop 3 blocked\n']) {
    await put('extras/notes.txt', typed)
    assert.deepEqual(await only(), ['notes'])
  }
  await put('extras/door.jpg', 'photo')
  // measured on the map before this one
  await put('viewer/data/measurements.json', { items: [], earlier: [{ map: 'a', items: [{ num: 1 }] }] })
  assert.deepEqual(await only(), ['notes', 'measurements', '1 other file (extras/door.jpg)'])
  const kept = await sessionCopy(s, { extras: await sessionExtras(s), card: new Map([['VID_20261214_091500_00_007.insv', 1]]) })
  assert.equal(kept.ok, false)
  assert.equal(kept.state, 'only')
  assert.match(kept.why, /no other copy of notes, measurements/)

  await rm(join(s, 'extras'), { recursive: true })
  await put('viewer/data/measurements.json', { items: [] })
  for (const [file, body, what] of [
    ['camera.json', { height_m: 1.1 }, 'camera height set by hand'],
    ['bim/align.json', { points: [] }, 'design model placement'],
    ['bim/measurements.json', { items: [{}] }, 'design measurements'],
    ['rooms.json', '{"items":[{"na', 'rooms'],
  ]) {
    await put('viewer/data/' + file, body)
    assert.deepEqual(await only(), [what])
    await rm(join(s, 'viewer/data', file))
  }
})

test('a map keeps a session until the library, another session or the robot has all of it', { skip: !hasBash }, async (t) => {
  const w = await world(t)
  const map = 'office-l3-20261214-080000', s = join(w.sessions, '2026-12-14_mapped'), library = join(w.root, 'maps', 'office', 'L3', map)
  const files = [['occ_grid.yaml', 'grid'], ['.sessions/session_0/poses.txt', '1 2 3']]
  const maps = () => [{ dir: library, where: 'the map library' }]
  const check = async (o = {}, robot = null) => sessionCopy(s, { robot, extras: await sessionExtras(s, o), ...o })
  for (const [f, body] of files) await w.put(join(s, 'robot', map, f), body)
  assert.equal((await check()).state, 'unchecked')
  assert.match((await check()).why, /not checked: the robot was not reached/)
  assert.match((await check({}, new Map())).why, /no other copy of map office-l3/)
  // the library copy counts only when every file is there with the same content
  await w.put(join(library, 'occ_grid.yaml'), 'grid')
  assert.equal((await check({ maps })).ok, false, 'its path is missing in the copy')
  await w.put(join(library, '.sessions/session_0/poses.txt'), '1 2 4')
  assert.equal((await check({ maps })).ok, false, 'same size, other content')
  assert.equal((await check({ maps, needMd5: false })).ok, true, 'the quick list compares sizes')
  await w.put(join(library, '.sessions/session_0/poses.txt'), '1 2 3')
  await w.put(join(library, 'map.json'), '{}')
  assert.deepEqual(await check({ maps }), { ok: true, state: 'safe', count: 0, maps: 1, places: ['the map library'] })
  // the robot's own map folder, through the real script
  const there = join(w.robot, 'maps', map), id = '/var/opt/robot/data/maps/' + map
  const onRobot = () => {
    const r = robotBash(robotPrintScript([id]).replaceAll(`q="${id}"`, `q="${there}"`))
    assert.equal(r.status, 0, r.stderr)
    return parseRobotPrints(r.stdout)
  }
  assert.equal((await check({}, onRobot())).state, 'only')
  for (const [f, body] of files) await w.put(join(there, f), body)
  assert.deepEqual((await check({}, onRobot())).places, ['the robot'])
  // a copy that broke off, and a LAS file made from the map's point cloud: the robot still has all there is
  await w.put(join(there, 'full_cloud.pcd'), 'cloud')
  await w.put(join(s, 'robot', map, map + '.las'), 'made again any time')
  assert.deepEqual((await check({}, onRobot())).places, ['the robot'])
  assert.deepEqual((await check({ maps })).places, ['the map library'])
  await w.put(join(there, files[1][0]), '1 2 4')
  assert.match((await check({}, onRobot())).why, /map office-l3-\S+ \(it differs from the one on the robot\)/)
  await rm(join(there, '.sessions'), { recursive: true })
  assert.equal((await check({}, onRobot())).ok, false, 'a file is missing on the robot')
})

test('the list names the real place of the sessions', () => {
  assert.equal(dataPlace('G:\\My Drive\\Sync_Workspace', true), 'Google Drive')
  assert.equal(dataPlace('C:\\Users\\team\\My Drive (team@example.com)\\Sync_Workspace', true), 'Google Drive')
  assert.equal(dataPlace('H:\\.shortcut-targets-by-id\\1a2b\\Sync_Workspace', true), 'Google Drive')
  assert.equal(dataPlace('\\\\office-nas\\Sync_Workspace', true), 'Shared folder')
  assert.equal(dataPlace('C:\\Users\\team\\.robot360\\workshop', false), 'This PC')
})
