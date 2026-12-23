import { readBagPoses, queryRows } from '../workshop/lib/bag.mjs'
import { DatabaseSync } from 'node:sqlite'
import { nearby } from '../web/near.js'
import { plan, stageRaw } from '../core/field.mjs'
import test from 'node:test'
import { once } from 'node:events'
import { makeGate } from '../workshop/viewer-template/outside.mjs'
import { answerFeedback, deleteFeedback, editFeedback, listFeedback, saveFeedback } from '../workshop/viewer-template/feedback-store.mjs'
import { viewerRoute } from '../workshop/site-viewer/sharing.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, mkdir, readdir, rm, truncate, open } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { ESLint } from 'eslint'
import globals from 'globals'
import { fixture } from './fixtures.mjs'
import { ingest, inspect, library, lock, archive, verify } from '../core/store.mjs'
import { angle, legacyTour, sampleTrack, summarize } from '../core/track.mjs'
import { editor, findings } from '../core/findings.mjs'
import { readPcd } from '../workshop/lib/pcd.mjs'
import { RobotClient, Deframer, encode } from '../workshop/lib/robotproto.mjs'
import { bringSite, scanSite } from '../core/inspections.mjs'
import { buildSite, findStops, loadIssues } from '../workshop/lib/site.mjs'
import { buildTrack } from '../workshop/lib/track.mjs'
import {
  clipFilter,
  cutInputArgs,
  cutFrames,
  plannerSpan,
  navSpan,
  cutWindow,
} from '../workshop/lib/cut.mjs'

async function scratch(t) {
  const root = await mkdtemp(join(tmpdir(), 'r360-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))
  return root
}
test('feedback numbers survive replies, edits and deletion, including older and offline items', async (t) => {
  const dir = await scratch(t)
  const legacy = 'fb-20250101-000000-abcd'
  const original = JSON.stringify({ id: legacy, note: 'Earlier note', created: '2025-01-01' })
  await writeFile(join(dir, legacy + '.json'), original)
  const second = saveFeedback(dir, { note: 'Second note' })
  assert.equal(second.number, 2)
  assert.equal(answerFeedback(dir, legacy, { status: 'fixed', reply: 'Done' }).number, 1)
  assert.equal(await readFile(join(dir, legacy + '.json'), 'utf8'), original)
  deleteFeedback(dir, legacy)
  assert.equal(editFeedback(dir, second.id, { note: 'Edited' }).number, 2)
  assert.equal(saveFeedback(dir, { note: 'Third note' }).number, 3)
  const offline = { ...second, id: 'fb-20250102-000000-bbbb' }
  await writeFile(join(dir, offline.id + '.json'), JSON.stringify(offline))
  answerFeedback(dir, offline.id, { status: 'fixed', reply: 'Done' })
  const pair = listFeedback(dir).filter((item) => item.number === 2)
  assert.equal(new Set(pair.map((item) => item.numberSuffix)).size, 2)
  assert.ok(listFeedback(dir, { status: 'answered' })[0].numberSuffix)
})
test('legacy payloads are never executed, frame count, drift and nonfinite poses fail closed', () => {
  const data = { frames: 100, fps: 10, rows: Array(400).fill(0) }
  const source = 'window.TOUR = ' + JSON.stringify(data) + ';'
  const video = { ...data, duration: 10 }
  assert.throws(() => legacyTour(source + 'throw new Error()', video), /assignment/)
  assert.throws(() => legacyTour(source, { ...video, frames: 99 }), /differ/)
  assert.throws(() => legacyTour(source, { ...video, fps: 10.1 }), /drift/)
  assert.throws(() => legacyTour(source.replace('[0,', '[null,'), video), /packed/)
})
test('wrap at the seam, ordered seconds and unknown positions across clock gaps', () => {
  const row = (t) => [t, 1, 1, 179, -179]
  const track = (poses) => sampleTrack({ version: 1, poses }, { fps: 2, frames: 10 })
  const result = track([row(0), [1, 3, 3, -179, 179], row(3)])
  assert.deepEqual(result.points[1], [2, 2, 180, -180])
  assert.equal(angle(181), -179)
  assert.deepEqual(summarize(result, 2).gaps, [
    [3, 5],
    [7, 9],
  ])
  assert.throws(() => track([row(1), row(0)]), /increase/)
  assert.throws(() => track([row(0), row(0)]), /increase/)
  assert.throws(() => track([[0, 1, null, 1, 2]]))
  assert.equal(summarize(track([]), 2).located, 0)
})
test('read-only protocol ignores stale ids and handles fragmented frames', () => {
  const client = new RobotClient()
  assert.throws(() => client.send(0, 0), /telemetry/)
  let called = false
  client.pending.set(1, {
    type: 1007,
    command: 2,
    resolve: () => {
      called = true
    },
  })
  const bytes = encode(1007, 2, 2, { Yaw: 0, PosX: 2 })
  const df = new Deframer()
  assert.deepEqual(df.push(bytes.subarray(0, 9)), [])
  const [reply] = df.push(bytes.subarray(9))
  assert.equal(reply.ok, true)
  client._onFrame(reply, 3)
  assert.equal(called, false)
  client._onFrame({ ...reply, id: 1 }, 4)
  assert.equal(called, true)
})
test('map points, calibration input and point layout are checked before fitting', async (t) => {
  const path = join(await scratch(t), 'cloud.pcd')
  const header = Buffer.from(
    'FIELDS y z x intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH 2\nHEIGHT 1\nPOINTS 2\nDATA binary\n',
  )
  const block = Buffer.from(new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer)
  const save = () => writeFile(path, Buffer.concat([header, block]))
  await save()
  const cloud = readPcd(path)
  assert.deepEqual([...cloud.xyz], [3, 1, 2, 7, 5, 6])
  assert.deepEqual(cloud.qa.intensity, [4, 8])
  assert.deepEqual(readPcd(path, { inspectOnly: true }).qa, cloud.qa)
  await truncate(path, header.length + 31)
  assert.throws(() => readPcd(path), /length/)
  block.writeFloatLE(NaN, 0)
  await save()
  assert.throws(() => readPcd(path), /non-finite/)
  await writeFile(path, header.toString().replace('binary', 'ascii') + '1 2 3 4\n5 6 7 8\n')
  assert.deepEqual(readPcd(path).qa, cloud.qa)
})
test('pose cursor crosses endpoints, heading wraps and bad inputs fail', () => {
  const args = {
    imu: { T: [0, 1, 2] },
    W: [0, 0, 0],
    k: 1,
    D: 0,
    E: -0.5,
    act: [{ t: 0, sd: 0 }],
    poses: [
      { t: 0, x: 0, y: 1, yaw: 179 },
      { t: 1, x: 1, y: 1, yaw: -179 },
    ],
    frames: 5,
    fps: 2,
  }
  const { rows } = buildTrack(args)
  assert.deepEqual(
    rows.map((r) => r[0]),
    [0, 0, 0.5, 1, 1],
  )
  assert.equal(rows[2][2], 180)
  assert.throws(() => buildTrack({ ...args, poses: args.poses.reverse() }), /ordered/)
  assert.equal(plannerSpan({ start: 9, end: 4 }), null)
  // exact ends: the frame shown at `from` is the first kept, the frame shown at `to` the last kept
  const cut = cutFrames({ from: 2, to: 8 }, { R: 0, fps: 10, frames: 100 })
  assert.equal(cut.c0, 20)
  assert.equal(cut.c1, 81)
  const between = cutFrames({ from: 2.07, to: 7.95 }, { R: 0, fps: 10, frames: 100 })
  assert.equal(between.c0, 20)
  assert.equal(between.c1 - 1, 79)
})
test('kill mid-copy, damage prefix, resume, lose acknowledgement, restart, archive and restore', async (t) => {
  const root = await scratch(t),
    home = join(root, 'store')
  const { dir, t: tour, media } = await fixture(root, 'synthetic', true)
  const original = await readFile(media)
  const run = (crash) =>
    spawnSync(process.execPath, ['test/recovery.mjs', home, dir, crash], {
      encoding: 'utf8',
      timeout: 30000,
    })
  const die = run('copy')
  assert.equal(die.status, 33, die.stderr)
  assert.equal((await library(home)).captures.length, 0)
  const part = (await readdir(home)).find((s) => s.startsWith('.partial-'))
  const handle = await open(join(home, part, 'pano.mp4'), 'r+')
  await handle.write(Buffer.from([255]), 0, 1, 0)
  await handle.close()
  const lost = run('reply')
  assert.equal(lost.status, 35, lost.stderr)
  const retried = run('')
  assert.equal(retried.status, 0, retried.stderr)
  const { id, duplicate, data } = JSON.parse(retried.stdout)
  assert.ok(duplicate)
  assert.equal((await library(home)).captures.length, 1)
  assert.deepEqual(await readFile(media), original)
  assert.deepEqual(await readFile(join(home, id, 'pano.mp4')), original)
  assert.deepEqual(
    data.stops.map((s) => s.frame),
    findStops(tour).map((s) => s.frame),
  )
  assert.equal(data.stops[0].tp, 1)
  assert.equal(data.stops[0].x, 3)
  assert.deepEqual(JSON.parse(await readFile(join(home, id, 'stops.json'))), data.stops)
  assert.equal((await readFile(join(home, id, data.stops[0].still))).readUInt16BE(0), 0xffd8)
  const edit = editor(home),
    draft = { id, key: randomUUID(), text: 'Review seal', frame: 2, yaw: 90, pitch: -20 }
  await edit(draft)
  await edit(draft)
  assert.equal((await findings(home, id)).length, 1)
  await assert.rejects(edit({ ...draft, text: 'changed' }), /already used/)
  await edit({ ...draft, revision: 1, done: true })
  await assert.rejects(edit({ ...draft, revision: 1, done: false }), /changed/)
  await archive(home, id, true)
  assert.ok((await library(home)).captures[0].archived)
  await archive(home, id, false)
  assert.equal((await findings(home, id))[0].done, true)
  assert.equal((await library(home)).captures[0].archived, false)
  assert.deepEqual(await readFile(media), original)
})
test('a second owner, low disk, cancellation, restart and corruption are explicit', async (t) => {
  const root = await scratch(t),
    home = join(root, 'store')
  const { dir, media } = await fixture(root)
  const close = await lock(home)
  await assert.rejects(lock(home), /already in use/)
  close()
  await assert.rejects(ingest(home, dir, { space: async () => ({ bsize: 1, bavail: 1 }) }), /space/)
  assert.equal((await readdir(home)).filter((x) => x.startsWith('.partial')).length, 0)
  const ctl = new AbortController()
  await assert.rejects(
    ingest(home, dir, {
      signal: ctl.signal,
      progress: (phase) => {
        if (phase === 'Extracting stills') ctl.abort()
      },
    }),
    { name: 'AbortError' },
  )
  assert.equal((await library(home)).captures.length, 0)
  const { id, reused, data } = await ingest(home, dir)
  assert.equal(reused, data.bytes)
  const path = join(home, id, 'stop-0.jpg')
  assert.equal((await verify(home, id)).id, id)
  await writeFile(path, 'damage')
  await assert.rejects(verify(home, id), /changed/)
  await assert.rejects(ingest(home, dir), /changed/)
  await truncate(join(home, id, 'pano.mp4'), 100)
  assert.deepEqual((await library(home)).damaged, [id])
  await assert.rejects(ingest(home, dir), /incomplete/)
  const untracked = join(root, 'video')
  await mkdir(untracked)
  await writeFile(join(untracked, 'pano.mp4'), await readFile(media))
  assert.equal((await inspect(untracked)).data.located, 0)
  await truncate(join(untracked, 'pano.mp4'), 300)
  await assert.rejects(ingest(home, untracked))
})

test('raw copy dry run, integrity receipts, editing isolation and conflict', async (t) => {
  const root = await scratch(t),
    session = join(root, 'capture'),
    sessions = join(root, 'project', 'sessions')
  await mkdir(join(session, 'x5'), { recursive: true })
  const file = join(session, 'x5', 'test.insv')
  await writeFile(file, 'artificial bytes, never a real device file')
  await writeFile(join(session, 'x5', 'ignored.exe'), 'skipped')
  const cfg = join(session, 'session.json')
  await writeFile(cfg, JSON.stringify({ inputs: { insv: '../external' } }))
  await assert.rejects(plan(session), /relative/)
  await writeFile(cfg, JSON.stringify({ inputs: { insv: 'x5/test.insv' } }))
  const preview = await plan(session)
  assert.ok(preview.warnings.includes('Incomplete map or lidar'))
  assert.equal(preview.skipped.length, 1)
  assert.deepEqual(await readdir(root), ['capture'])
  const { target } = await stageRaw(session, sessions)
  await writeFile(join(target, 'session.json'), '{}')
  assert.notEqual(await readFile(cfg, 'utf8'), '{}')
  assert.equal((await stageRaw(session, sessions)).duplicate, true)
  await writeFile(file, 'different')
  await assert.rejects(stageRaw(session, sessions), /different session/)
  assert.match(await readFile(join(target, 'x5', 'test.insv'), 'utf8'), /artificial/)
})

test('clock zone and exact route ends: point 1 reached to the stop at the last point, no margins', async (t) => {
  const path = join(await scratch(t), 'navstate.jsonl')
  const epoch = Date.UTC(2026, 0, 1) / 1000
  const events = [
    [2, 1, 3],
    [5, 1, 4],
    [8, 2, 3],
    [12, 2, 4],
  ].map(([sec, point, status]) =>
    JSON.stringify({
      ev: 'nav',
      point,
      status,
      t: epoch + sec + 0.25,
      rt: '2026-01-01 08:00:' + String(sec).padStart(2, '0'),
    }),
  )
  await writeFile(path, events.join('\n'))
  const nav = navSpan(path)
  assert.equal(nav.zone.offset, 8 * 3600)
  const samples = Array.from({ length: 21 }, (_, i) => ({ t: epoch + i, x: i, y: 0, yaw: 0 }))
  const window = cutWindow({ samples, nav })
  // point 1 reached at 08:00:05 robot time, last point reached at 08:00:12: nothing kept before or after
  assert.equal(nav.start, epoch + 5)
  assert.equal(nav.end, epoch + 12)
  assert.equal(window.from, epoch + 5)
  assert.equal(window.to, epoch + 12)
  assert.match(window.how.start, /point 1 reached/)
  assert.match(window.how.end, /last point reached/)
  // without the navigation log the movement alone sets the ends, also with no margins
  const still = Array.from({ length: 21 }, (_, i) => ({ t: epoch + i, x: i < 3 ? 0 : i > 15 ? 12 : i - 3, y: 0, yaw: 0 }))
  const moved = cutWindow({ samples: still })
  assert.equal(moved.from, moved.start)
  assert.equal(moved.to, moved.end)
})
test('a damaged issues document cannot silently become an empty site', async (t) => {
  const dir = await scratch(t)
  assert.equal(loadIssues(dir).items.length, 0)
  await writeFile(join(dir, 'issues.json'), '{')
  assert.throws(() => loadIssues(dir))
  await writeFile(join(dir, 'issues.json'), '{"items":"bad"}')
  assert.throws(() => loadIssues(dir))
})

test('repeat visits respect radius, cell boundaries, no-location and ties', () => {
  const find = nearby([null, [-0.5, 0], [0.5, 0], [0, 1]], 1)
  assert.equal(find(null, 2).j, -1)
  assert.equal(find([0, 0], 2).j, 2)
  assert.equal(find([0, 0], 1.5).j, 1)
  assert.equal(find([0, 1.5001], 3).j, -1)
  assert.equal(find([0.01, 0], 0).j, 2)
})

test('onboard odometry is read in timestamp order and rejects bad frames and rotations', async (t) => {
  const file = join(await scratch(t), 'test.db3')
  const db = new DatabaseSync(file)
  db.exec(
    "CREATE TABLE topics(id,name); INSERT INTO topics VALUES (1,'/ODOM'); CREATE TABLE messages(timestamp,topic_id,data)",
  )
  const put = db.prepare('INSERT INTO messages VALUES (?,1,?)')
  for (const sec of [4, 1, 2, 3]) {
    const buf = Buffer.alloc(4 + 32 + 56)
    buf[1] = 1
    buf.writeInt32LE(sec, 4)
    buf.writeUInt32LE(4, 12)
    buf.write(sec === 3 ? 'bad' : 'map', 16)
    buf.writeUInt32LE(10, 20)
    buf.write('base_link', 24)
    buf.writeDoubleLE(sec * 2, 36)
    if (sec !== 2) {
      buf.writeDoubleLE(Math.SQRT1_2, 76)
      buf.writeDoubleLE(Math.SQRT1_2, 84)
    }
    put.run(sec, buf)
  }
  db.close()
  const result = await readBagPoses(file)
  assert.deepEqual(
    result.samples.map((p) => p.x),
    [2, 8],
  )
  assert.ok(Math.abs(result.samples[0].yaw - 90) < 0.001)
  assert.equal(result.bad, 2)
  // Node 22.5-22.12 StatementSync lacks .iterate(); queryRows must fall back to .all()
  assert.deepEqual([...queryRows({ all: (id) => [{ id }] }, 7)], [{ id: 7 }])
  assert.deepEqual(
    [
      ...queryRows(
        {
          *iterate(id) {
            yield { id }
          },
          all() {
            throw new Error('should prefer iterate when available')
          },
        },
        9,
      ),
    ],
    [{ id: 9 }],
  )
})

// checkWorkspace itself: test/independence.test.mjs
test('the shared workspace can sit beside an original archive without writing into it', async (t) => {
  const dir = await scratch(t)
  const original = join(dir, 'Legacy', 'Robot360_Data')
  await mkdir(join(original, 'sessions'), { recursive: true })
  await mkdir(join(dir, 'sessions'))
  const env = { ...process.env, R360_HOME: join(dir, 'home'), R360_PROJECT: '', R360_SHARED: '' }
  const choose = (folder) =>
    spawnSync(process.execPath, ['app.mjs', 'workspace', folder], { env, encoding: 'utf8' })
  assert.equal(choose(dir).status, 0)
  const refused = choose(original)
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /original app/)
  assert.equal(JSON.parse(await readFile(join(env.R360_HOME, 'workspace.json'), 'utf8')).root, dir)
})

test('a paused site copy resumes, respects local edits and ignores viewer programs', async (t) => {
  const root = await scratch(t)
  const source = join(root, 'source'),
    work = join(root, 'local')
  const sessionsDir = join(source, 'sessions'),
    sitesDir = join(source, 'sites')
  const { dir } = await fixture(sessionsDir)
  await writeFile(join(dir, 'viewer/data/helper.js'), 'throw new Error()')
  const pictures = join(dir, 'viewer/data/thumbs')
  await mkdir(pictures)
  await mkdir(pictures + ' (1)')
  await writeFile(join(pictures, '00000.jpg'), 'original')
  await writeFile(join(pictures + ' (1)', '00000.jpg'), 'duplicate')
  await writeFile(join(pictures + ' (1)', '00001.jpg'), 'extra')
  const site = buildSite('training', { sessionsDir, sitesDir, log: () => {} })
  assert.equal(site.runs.length, 1)
  const controller = new AbortController()
  await assert.rejects(
    bringSite(source, work, 'training', () => controller.abort(), controller.signal),
    { name: 'AbortError' },
  )
  assert.equal((await scanSite(source, work, 'training')).runs[0].state, 'available')
  assert.equal((await bringSite(source, work, 'training')).added, 1)
  const importedPictures = join(work, 'sessions/visit/viewer/data/thumbs')
  assert.equal(await readFile(join(importedPictures, '00000.jpg'), 'utf8'), 'original')
  assert.equal(await readFile(join(importedPictures, '00001.jpg'), 'utf8'), 'extra')
  const local = join(work, 'sites/training/site.json')
  const saved = JSON.parse(await readFile(local, 'utf8'))
  const imported = join(root, 'local/sessions/visit/session.json')
  const meta = JSON.parse(await readFile(imported, 'utf8'))
  meta.start = '2026-01-01T01:00:00'
  await writeFile(imported, JSON.stringify(meta))
  const rebuilt = buildSite('training', {
    sessionsDir: join(work, 'sessions'),
    sitesDir: join(work, 'sites'),
    log: () => {},
  })
  assert.equal(rebuilt.runs[0].start, saved.runs[0].start)
  saved.name = 'Local changes'
  await writeFile(local, JSON.stringify(saved))
  assert.equal((await bringSite(source, work, 'training')).kept, 1)
  assert.equal(JSON.parse(await readFile(local, 'utf8')).name, saved.name)
  assert.notEqual(
    JSON.parse(await readFile(join(sitesDir, 'training/site.json'), 'utf8')).name,
    saved.name,
  )
  await assert.rejects(readFile(join(work, 'sessions/visit/viewer/data/helper.js')), {
    code: 'ENOENT',
  })
  await assert.rejects(bringSite(source, source, 'training'), /separate/)
  await assert.rejects(scanSite(source, work, '..'), /valid site/)
})

test('cut video and motion samples share a zero-based clock and exclusive end frame', async (t) => {
  const root = await scratch(t)
  const { media } = await fixture(root)
  const cut = { c0: 13, c1: 64 }
  const result = join(root, 'cut.mp4'),
    raw = join(root, 'motion.gray')
  const run = (name, args) => {
    const r = spawnSync(name, ['-v', 'error', ...args], { windowsHide: true, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stderr, '')
    return r.stdout
  }
  run('ffmpeg', [
    ...cutInputArgs(cut, 10),
    '-i',
    media,
    '-filter_complex',
    '[0:v]' + clipFilter(cut) + 'split=2[v][m];[m]scale=64:32,format=gray[g]',
    '-map',
    '[v]',
    '-fps_mode',
    'passthrough',
    '-c:v',
    'libx264',
    result,
    '-map',
    '[g]',
    '-fps_mode',
    'passthrough',
    '-threads',
    '1',
    '-f',
    'rawvideo',
    raw,
  ])
  run('ffmpeg', ['-xerror', '-i', result, '-f', 'null', '-'])
  const video = JSON.parse(run('ffprobe', ['-show_streams', '-of', 'json', result])).streams[0]
  assert.equal(Number(video.start_time), 0)
  assert.equal(Number(video.nb_frames), 51)
  assert.equal((await readFile(raw)).length, 51 * 64 * 32)
})

test('guest links keep operator controls private even with edit access', async (t) => {
  for (const path of [
    '/api/capture/status',
    '/api/capture/quit',
    '/api/outside',
    '/api/station',
    '/run/First/api/stops',
    '/run/First/session/qa/report.html',
    '/run/First/../../wizard.html',
  ]) {
    assert.equal(viewerRoute(path, 'GET', true), false, path)
    assert.equal(viewerRoute(path, 'POST', true), false, path)
  }
  assert.equal(viewerRoute('/api/feedback', 'GET', false), false)
  assert.equal(viewerRoute('/api/feedback', 'POST', false), false)
  assert.equal(viewerRoute('/api/feedback', 'GET', true), false)
  assert.equal(viewerRoute('/api/feedback', 'POST', true), true)
  assert.equal(viewerRoute('/run/First/api/notes', 'PUT', false), false)
  assert.equal(viewerRoute('/run/First/api/notes', 'PUT', true), true)
  const password = randomUUID()
  const gate = makeGate({
    password,
    edit: true,
    target: (req, res, edit) => res.end(edit ? 'edit' : 'read'),
  })
  gate.listen(0, '127.0.0.1')
  await once(gate, 'listening')
  t.after(() => gate.close())
  const url = 'http://127.0.0.1:' + gate.address().port
  const login = await fetch(url, { headers: { accept: 'text/html' } })
  assert.equal(login.status, 401)
  assert.match(await login.text(), /password/i)
  const response = await fetch(url + '/__robot360/login', {
    method: 'POST',
    redirect: 'manual',
    body: new URLSearchParams({ password, next: '/run/First/' }),
  })
  assert.equal(response.status, 303)
  assert.equal(response.headers.get('location'), '/run/First/')
  const headers = { cookie: response.headers.get('set-cookie').split(';')[0] }
  assert.equal(await fetch(url, { headers }).then((r) => r.text()), 'edit')
})

test('Process and its stages import only names that exist and have no undefined identifiers', async () => {
  const stages = (await readdir(resolve('workshop/process'))).map((name) => 'workshop/process/' + name)
  const files = ['workshop/process-session.mjs', ...stages].map((name) => resolve(name))
  for (const file of files) {
    const source = await readFile(file, 'utf8')
    for (const [, block, spec] of source.matchAll(
      /^import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/gm,
    )) {
      const names = block
        .split(',')
        .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
        .filter(Boolean)
      const target = spec.startsWith('.') ? pathToFileURL(resolve(dirname(file), spec)).href : spec
      const mod = await import(target)
      for (const name of names) assert.ok(name in mod, `${spec} must export ${name}`)
    }
  }
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [
      {
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
        rules: { 'no-undef': 'error' },
      },
    ],
  })
  const results = await eslint.lintFiles(files)
  assert.deepEqual(
    results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.ruleId}: ${m.message}`)),
    [],
  )
})
