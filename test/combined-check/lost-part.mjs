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
const r = spawnSync(process.execPath, ['workshop/process-session.mjs', v, '--no-wait'], { cwd: repo, env, encoding: 'utf8' })
console.log('lost part', lost, 'exit', r.status); console.log((r.stdout + r.stderr).split(/[\n\r]/).filter((l) => /robot path from|not used|front camera|X5 original|match |FAILED|ERROR|Stopped and| {2}! /.test(l)).join('\n'))
console.log('RUN', JSON.stringify(JSON.parse(readFileSync(join(v, 'session.json'))).run))
