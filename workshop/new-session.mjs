// Robot360 - make a new session folder:  node new-session.mjs ["short name"] [--site office --floor L3 --route l3-loop]
// Creates sessions\YYYY-MM-DD_<name>\ as a copy of sessions\_template (folders for each recording, READMEs saying
// what goes where, session.json), fills in the name and date, then opens it. Without a template it makes the folders itself.
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { SESSIONS, TEMPLATE_SESSION } from './lib/paths.mjs';
import { copyTree, withRetry } from './lib/drivecopy.mjs';
import { siteProblem } from '../core/inspections.mjs';

const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
if (opt('--site') && siteProblem(opt('--site'))) { console.error(siteProblem(opt('--site'))); process.exit(1); }
let name = argv.filter((a, i) => !a.startsWith('--') && !['--site', '--floor', '--route'].includes(argv[i - 1])).join(' ').trim();
if (!name) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  name = (await rl.question('Short name for this run (for example: hallway run 004): ')).trim(); rl.close();
}
const slug = (name || 'run').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'run';
const d = new Date(), date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// a folder an earlier New session left half made (Google Drive dropped the copy, feedback d976) is finished, not passed
// over for a _2 beside it: only the template's own files in it, and no session.json of a made session. Nothing is deleted.
function halfMade(f) {
  let sj = null; try { sj = JSON.parse(readFileSync(join(f, 'session.json'), 'utf8')); } catch { }
  if (sj && sj.created && !sj._help) return false;
  const ok = new Set(['README.txt', 'WHERE FILES GO.txt', 'session.json']);
  try { return readdirSync(f, { recursive: true, withFileTypes: true }).every(e => e.isDirectory() || ok.has(e.name)); } catch { return false; }
}
let dir = join(SESSIONS, `${date}_${slug}`); for (let i = 2; existsSync(dir) && !halfMade(dir); i++) dir = join(SESSIONS, `${date}_${slug}_${i}`);
if (existsSync(dir)) console.log(`Finished the session folder an earlier New session left half made (${dir}).`);
const meta = { name: name || slug, created: d.toISOString(), location: '', operator: '', notes: '', inputs: {} };
// repeat inspections: which site, floor and route this run belongs to (robot360 view --site <site>)
for (const k of ['site', 'floor', 'route']) if (opt('--' + k)) meta[k] = opt('--' + k);
if (existsSync(TEMPLATE_SESSION)) {
  // Google Drive sometimes resets a copy (feedback d976): each file is tried again, and a template file that still
  // will not copy (a README) is reported, not fatal: the folders and session.json are what the run needs
  const c = copyTree(TEMPLATE_SESSION, dir);
  for (const sub of ['robot', 'x5', 'frontcam', 'rearcam', 'export']) mkdirSync(join(dir, sub), { recursive: true });
  let tpl = {}; try { tpl = JSON.parse(withRetry(() => readFileSync(join(TEMPLATE_SESSION, 'session.json'), 'utf8'))); } catch { }
  delete tpl._help;
  withRetry(() => writeFileSync(join(dir, 'session.json'), JSON.stringify({ ...tpl, ...meta, location: tpl.location || '', operator: tpl.operator || '' }, null, 1)));
  const missed = c.failed.filter(f => f.path !== 'session.json');
  if (missed.length) console.log(`Note: Google Drive did not let ${missed.length} template file(s) be copied (${[...new Set(missed.map(f => f.code))].join(', ')}): ${missed.map(f => f.path).join(', ')}. The session is made without them; nothing else is needed.`);
} else {
  for (const sub of ['robot', 'x5', 'frontcam', 'rearcam', 'export']) mkdirSync(join(dir, sub), { recursive: true });
  writeFileSync(join(dir, 'session.json'), JSON.stringify(meta, null, 1));
  writeFileSync(join(dir, 'WHERE FILES GO.txt'), `WHERE FILES GO - ${name || slug}
==============================================

The Capture Wizard's Collect step fills these by itself. By hand:
robot\\      the map folder from the robot (keep the hidden .sessions folder) and the run's on-board recording (.db3)
x5\\         from the X5 card: VID_..._00_....insv and the matching LRV_..._01_....lrv (originals, not edited)
frontcam\\   front camera recorded on the robot (.mkv); rearcam\\ the rear one
export\\     leave empty: Process stitches the 360 video with the Insta360 MediaSDK (4K)

Then press Process in the Robot360 Wizard.\n
The viewer appears in viewer\\ and the checks in qa\\report.html.

Files somewhere else? Put their full paths in session.json "inputs" instead of copying them:
  "inputs": { "map": "C:/...", "bag": "C:/....db3", "insv": "C:/...", "lrv": "C:/...", "frontcam": "C:/...", "rearcam": "C:/...", "export": "C:/..." }
  `);
}
console.log(`New session: ${dir}`);
if (!process.argv.includes('--no-open')) spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
