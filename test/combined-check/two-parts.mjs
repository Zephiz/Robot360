import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
const repo = process.argv[2]
const { processFixture } = await import(pathToFileURL(join(repo, 'test/process-fixture.mjs')))
const root = mkdtempSync('/tmp/r360-parts-'), GAP = 180
const env = { ...process.env, TZ: 'UTC', R360_PROJECT: root, R360_HOME: join(root, 'home'), R360_TEMP: join(root, 'tmp'), R360_OFFLINE: '1' }
const v = await processFixture(join(root, 'sessions'), 'visit', { kind: 'route', cameras: 'robot' })
// part 2, three minutes later: a longer path and front camera, a shorter X5 clip
mkdirSync(join(v, 'robot/run2')); copyFileSync(join(v, 'robot/run/run_0.db3'), join(v, 'robot/run2/run2_0.db3'))
{ const db = new DatabaseSync(join(v, 'robot/run2/run2_0.db3')), rows = db.prepare('SELECT id,data FROM messages ORDER BY id').all(), n = rows.length
  const up = db.prepare('UPDATE messages SET data=? WHERE id=?'), ins = db.prepare('INSERT INTO messages VALUES (?,1,?,?)'); db.exec('BEGIN')
  for (const r of rows) { const b = Buffer.from(r.data), s = b.readInt32LE(4); b.writeInt32LE(s + GAP, 4); up.run(b, r.id); const c = Buffer.from(b); c.writeInt32LE(s + GAP + 44, 4); ins.run(r.id + n, r.id + n, c) }
  db.exec('COMMIT'); db.close() }
const x5 = join(v, 'x5'), one = 'VID_20260105_100000_00_001.insv'
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', join(x5, one), '-t', '20', '-c', 'copy', '-f', 'mp4', join(x5, 'VID_20260105_100300_00_002.insv')])
execFileSync('ffmpeg', ['-v', 'error', '-y', '-stream_loop', '1', '-i', join(v, 'frontcam/front.mkv'), '-c', 'copy', join(v, 'frontcam/front-2.mkv')])
const cj = join(v, 'robot/cams.json'), c = JSON.parse(readFileSync(cj)); c.files.push({ file: 'front-2.mkv', first_frame_epoch: c.files[0].first_frame_epoch + GAP }); writeFileSync(cj, JSON.stringify(c))
const r = spawnSync(process.execPath, ['workshop/process-session.mjs', v, '--no-wait'], { cwd: repo, env, encoding: 'utf8' })
console.log('exit', r.status); console.log(r.stdout.slice(0, 9000)); console.log('....', (r.stdout + r.stderr).slice(-4500))
