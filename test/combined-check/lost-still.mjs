import { spawnSync, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const repo = process.argv[2], lost = process.argv[3]
const { processFixture } = await import(pathToFileURL(join(repo, 'test/process-fixture.mjs')))
const root = mkdtempSync('/tmp/r360-lost-')
const env = { ...process.env, TZ: 'UTC', R360_PROJECT: root, R360_HOME: join(root, 'home'), R360_TEMP: join(root, 'tmp'), R360_OFFLINE: '1' }
const v = await processFixture(join(root, 'sessions'), 'visit', { split: 20, stop: 300 })
for (const f of readdirSync(join(v, 'x5'))) if (f.includes('00' + lost + '.')) rmSync(join(v, 'x5', f))
const e = join(v, 'export', readdirSync(join(v, 'export'))[0])
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', e, ...(lost === '2' ? ['-t', '20'] : ['-ss', '20']), '-c:v', 'libx264', '-crf', '14', '-c:a', 'aac', e + '.tmp.mp4']); renameSync(e + '.tmp.mp4', e)
if (process.argv[4]) { const { DatabaseSync } = await import('node:sqlite'); const d = 'run_part' + (3 - lost), db = new DatabaseSync(join(v, 'robot', d, d + '_0.db3')), up = db.prepare('UPDATE messages SET data=? WHERE rowid=?'); for (const m of db.prepare('SELECT rowid AS r, data FROM messages').all()) { const b = Buffer.from(m.data); b.writeDoubleLE(0, 76); b.writeDoubleLE(1, 84); up.run(b, m.r) } db.close() }
const r = spawnSync(process.execPath, ['workshop/process-session.mjs', v, '--no-wait'], { cwd: repo, env, encoding: 'utf8' })
console.log('lost part', lost, 'exit', r.status); console.log((r.stdout + r.stderr).split(/[\n\r]/).filter((l) => /robot path from|not used|front camera|X5 original|match |FAILED|ERROR|Stopped and| {2}! /.test(l)).join('\n'))
console.log(r.stdout.slice(-600)); const q = readdirSync(join(v, "qa")); console.log(q.join(" ")); for (const m of readFileSync(join(v, "qa/report.html"), "utf8").replace(/<[^>]+>/g, "|").matchAll(/[^\n]*(Stopped and continued|robot timing|unambiguous)[^\n]*/g)) console.log("QA", m[0].slice(0, 400))
