// lib/navlog.mjs against test/fake-robot.mjs with a made-up navigation timeline (no robot, no fixtures):
// a stop wait, an obstacle error, a walk out of range, then the end. Checks what the log and its summary say.
// It tests the logger only; what the real robot sends during a controller route is what phase 0 finds out.
//   node Robot360/pipeline/test/navlog-fake.mjs
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { startNavLog, summarise, navText } from '../lib/navlog.mjs';

const here = dirname(fileURLToPath(import.meta.url)), PORT = 30400 + Math.floor(Math.random() * 500);
// 0-1 s idle, point 1 navigating, reached at 2 s, waits 1.5 s, point 2 navigating, stuck at an obstacle at 4.5 s,
// no answers 5-8.5 s, then point 2 navigating again and point 2 (last) reached at 9.5 s
const NAV = '0:0:0,1:1:3,2:1:4:0x2300,3.5:2:3,4.5:2:3:0xA34B,8.6:2:3,9.5:2:4:0x2300';
const fake = spawn(process.execPath, [join(here, 'fake-robot.mjs'), '--port', String(PORT), '--nav', NAV, '--silent', '5-8.5'], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise(r => fake.stdout.once('data', r));
const dir = mkdtempSync(join(os.tmpdir(), 'navlog-')), file = join(dir, 'robot', 'navstate.jsonl');
let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); cond ? pass++ : fail++; };
try {
  const log = await startNavLog(file, { host: '127.0.0.1', port: PORT });
  await new Promise(r => setTimeout(r, 2600));
  ok('live state for the wizard', /^point 1, navigation complete \(point reached\)$/.test(navText(log.state())), navText(log.state()));
  await new Promise(r => setTimeout(r, 5400));
  ok('stale state unavailable during silence', log.state()===null);
  await new Promise(r => setTimeout(r, 2600));
  await log.stop();
  const L = readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const nav = L.filter(l => l.ev === 'nav');
  console.log(nav.map(n => `  ${n.point} ${n.statusName}${n.error ? ' ' + n.error + ' ' + n.errorName : ''}`).join('\n'));
  ok('start and stop lines', L[0].ev === 'start' && L.at(-1).ev === 'stop');
  ok('every change logged once, in order', nav.map(n => `${n.point}/${n.status}/${n.error || ''}`).join(' ') === '0/0/ 1/3/ 1/4/0x2300 2/3/ 2/3/0xA34B 2/3/ 2/4/0x2300', nav.length + ' changes');
  ok('obstacle error named', nav.some(n => n.error === '0xA34B' && n.errorName === 'stopped at an obstacle'));
  ok('poses about once a second', L.filter(l => l.ev === 'pose').length >= 6, L.filter(l => l.ev === 'pose').length + ' poses');
  const s = summarise(file);
  console.log(JSON.stringify(s));
  ok('gap found', s.gaps === 1 && s.longestGapS >= 3 && s.longestGapS <= 5, `${s.longestGapS} s`);
  ok('stop wait measured', s.waits.length === 1 && s.waits[0].point === 1 && s.waits[0].s >= 1 && s.waits[0].s <= 2, JSON.stringify(s.waits));
  ok('points and end', s.sawNavigation && s.points.join() === '0,1,2' && s.end && s.end.point === 2 && s.end.error === 'point reached', JSON.stringify(s.end));
} finally { fake.kill(); rmSync(dir, { recursive: true, force: true }); }
console.log(`\nnavlog-fake: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
