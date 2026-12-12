// The wizard's free-space check before Process (lib/space.mjs), on made-up Windows drives: the temp folder and the
// session folder are each measured on their own drive (feedback field report: "this is currently looking at
// my C:/ drive but my D:/ drive has enough space"), added up on one drive, and Google Drive streaming warns about
// Drive's cache. Also lib/paths.mjs workDir (the temp folder setting). No fixtures, no disk access beyond a temp folder.
//   node Robot360/pipeline/test/space-synthetic.mjs        (npm run test:space; also the start of test:quick)
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spacePlan } from '../lib/space.mjs';
import { driveOf, onDriveStream } from '../lib/paths.mjs';

const results = []; const check = (what, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what.padEnd(52)} ${detail}`); };
const GB = 1e9, disks = { 'C:': 6.6 * GB, 'D:': 400 * GB, 'G:': 9 * GB };
const freeOf = p => disks[driveOf(p)] ?? null;
const X5 = 3 * GB;                                     // a 3 GB X5 file, not stitched yet: temp 7 GB, results 8 GB
const TMP_C = 'C:\\Training\\AppData\\Local\\Temp', TMP_D = 'D:\\Robot360_temp', CACHE = 'C:\\Training\\AppData\\Local\\Google\\DriveFS';
const SESS_G = 'G:\\My Drive\\Sample\\TrainingData\\sessions\\example_aisle';
const SESS_C = 'C:\\Training\\My Drive\\Sample\\TrainingData\\sessions\\x', SESS_D = 'D:\\My Drive\\Sample\\TrainingData\\sessions\\x';
const show = rows => rows.map(r => `${r.ok ? 'ok' : r.need ? 'STOP' : 'warn'} ${r.name}`).join(' | ');

check('drive letters', driveOf(TMP_D) === 'D:' && driveOf('c:\\x') === 'C:' && driveOf('/tmp') === '/');
check('Google Drive streaming is recognised', onDriveStream(SESS_G, true) && onDriveStream('G:\\.shortcut-targets-by-id\\1x\\R', true)
  && onDriveStream('G:\\Shared drives\\S', true) && !onDriveStream(SESS_C, true) && !onDriveStream(TMP_D, true) && !onDriveStream(SESS_G, false));

// the laptop in the feedback: session on G: (stream), temp on C: with 6.6 GB
let r = spacePlan({ tmp: TMP_C, dir: SESS_G, x5Bytes: X5, cacheDir: CACHE, freeOf, stream: true });
check('C: temp, 6.6 GB: temp row stops Process, names C:', r[0].name === 'Free space for temp files (C:)' && !r[0].ok && r[0].need && r[0].action === 'workdir', show(r));
check('  and Drive cache on C: warns, does not stop', r[1].name === "Google Drive's cache (C:)" && !r[1].ok && !r[1].need && /Local cached files directory/.test(r[1].detail));
check('  never measures G: as this computer\'s disk', !r.some(x => /\(G:\)$/.test(x.name)));
// the fix: temp folder on D:
r = spacePlan({ tmp: TMP_D, tmpSource: 'setting', dir: SESS_G, x5Bytes: X5, cacheDir: CACHE, freeOf, stream: true });
check('temp on D: (setting): passes, says set on this computer', r[0].name === 'Free space for temp files (D:)' && r[0].ok && /set on this computer/.test(r[0].detail), show(r));
check('  Drive cache on C: still warned about (8 GB > 6.6 GB)', !r[1].ok && !r[1].need && /6\.6 GB free, not enough\./.test(r[1].detail));
r = spacePlan({ tmp: TMP_D, dir: SESS_G, x5Bytes: X5, cacheDir: 'D:\\DriveFS_cache', freeOf, stream: true });
check('  Drive cache moved to D: too: all fine', r.every(x => x.ok), show(r));
// mirror mode, all on C: (adds up: 7 + 8 GB)
r = spacePlan({ tmp: TMP_C, dir: SESS_C, x5Bytes: X5, freeOf, stream: false });
check('mirror on C:, temp on C: one row, needs both together', r.length === 1 && r[0].name === 'Free space (C:)' && !r[0].ok && /15\.0 GB/.test(r[0].detail), r[0].detail);
r = spacePlan({ tmp: TMP_D, dir: SESS_C, x5Bytes: X5, freeOf, stream: false });
check('mirror on C:, temp on D: two rows, results on C: stop', r.length === 2 && r[0].ok && r[1].name === 'Free space for the results (C:)' && !r[1].ok && r[1].need && !r[1].action && /move the My Drive folder/.test(r[1].detail), show(r));
r = spacePlan({ tmp: TMP_D, dir: SESS_D, x5Bytes: X5, freeOf, stream: false });
check('mirror on D:, temp on D: passes', r.length === 1 && r[0].ok && r[0].name === 'Free space (D:)', r[0].detail);
// already stitched: the temp folder needs only about 3 GB
r = spacePlan({ tmp: TMP_C, dir: SESS_G, x5Bytes: X5, exported: true, cacheDir: null, freeOf, stream: true });
check('export already made: temp needs 3 GB, passes on C:', r[0].ok && /about 3\.0 GB/.test(r[0].detail), r[0].detail);
check('  no Drive cache folder found: says C: unless moved', r[1].ok && /on C: unless it was moved\./.test(r[1].detail));
// a temp folder set on a drive that is not plugged in
r = spacePlan({ tmp: TMP_C, tmpSource: 'missing', tmpWanted: 'E:\\R360', dir: SESS_G, x5Bytes: X5, freeOf, stream: true });
check('chosen temp drive missing: says so, uses C:', /E:\\R360, is not there now/.test(r[0].detail), r[0].detail);
check('unknown free space never stops Process', spacePlan({ tmp: 'Z:\\t', dir: 'Y:\\s', freeOf, stream: false }).every(x => x.ok));

// the setting itself: R360_TEMP wins, partDir is inside it
const D = mkdtempSync(join(tmpdir(), 'r360_space_'));
try {
  process.env.R360_TEMP = D;
  const { workDir, partDir } = await import('../lib/paths.mjs');
  check('R360_TEMP sets the temp folder', workDir().dir === D && workDir().source === 'env' && partDir() === join(D, 'robot360_part'));
} finally { delete process.env.R360_TEMP; rmSync(D, { recursive: true, force: true }); }

const bad = results.filter(x => !x).length;
console.log(bad ? `${bad} of ${results.length} space checks FAILED` : `all ${results.length} space checks passed`);
process.exit(bad ? 1 : 0);
