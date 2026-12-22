// Saving outputs without losing the old ones (lib/safemove.mjs): Google Drive's refusals are simulated by making the
// file operations fail, so this runs anywhere, without Drive or fixtures. node test/safemove.mjs   Exit 0 = all PASS.
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fs, replaceFile, replaceDir } from '../lib/safemove.mjs';

const real = { ...fs }, results = [];
const check = (name, detail, ok) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(34)} ${detail}`); };
const busy = code => Object.assign(new Error(`${code}: operation not permitted`), { code });
// fail(op, n, code, when): the next n calls of fs[op] that match `when` throw code; others run as usual
const fail = (op, n, code, when = () => true) => { let left = n; fs[op] = (...a) => { if (left > 0 && when(...a)) { left--; throw busy(code); } return real[op](...a); }; };
const reset = () => Object.assign(fs, real);
const O = { tries: 3, waitMs: 1 }, read = f => existsSync(f) ? readFileSync(f, 'utf8') : '(missing)';
const tmp = mkdtempSync(join(tmpdir(), 'r360-safemove-'));
const setup = name => { const d = join(tmp, name), t = join(d, 'temp'), v = join(d, 'viewer'); mkdirSync(t, { recursive: true }); mkdirSync(v, { recursive: true });
  writeFileSync(join(v, 'pano_4k.mp4'), 'old'); writeFileSync(join(t, 'pano_4k.mp4'), 'new'); return { src: join(t, 'pano_4k.mp4'), dest: join(v, 'pano_4k.mp4') }; };
const tryIt = fn => { try { fn(); return null; } catch (e) { return e; } };

try {
  { const { src, dest } = setup('a'); replaceFile(src, dest, O);
    check('replace', `${read(dest)}; temp copy ${existsSync(src) ? 'left' : 'gone'}`, read(dest) === 'new' && !existsSync(src)); }

  { const { src, dest } = setup('b'), said = []; fail('renameSync', 2, 'EPERM');
    replaceFile(src, dest, { ...O, onRetry: m => said.push(m) }); reset();
    check('Drive busy twice, then free', `${read(dest)} after ${said.length} retries ("${said[0]}")`, read(dest) === 'new' && said.length === 2); }

  { const { src, dest } = setup('c'); fail('renameSync', 99, 'EPERM'); const e = tryIt(() => replaceFile(src, dest, O)); reset();
    check('Drive busy throughout', `old file: ${read(dest)}; new one kept in temp: ${read(src)}; "${e && e.message}"`, e && read(dest) === 'old' && read(src) === 'new' && /old one is still there/.test(e.message)); }

  { const { src, dest } = setup('d'); fail('renameSync', 1, 'EXDEV', a => a === src); replaceFile(src, dest, O); reset();
    check('other drive (copy, then swap)', `${read(dest)}; ${readdirSync(join(tmp, 'd', 'viewer')).join(', ')}; temp copy ${existsSync(src) ? 'left' : 'gone'}`,
      read(dest) === 'new' && !existsSync(dest + '.new') && !existsSync(src)); }

  { const { src, dest } = setup('e'); fail('renameSync', 1, 'EXDEV', a => a === src); fail('copyFileSync', 99, 'EPERM'); const e = tryIt(() => replaceFile(src, dest, O)); reset();
    check('other drive, copy refused (11 Dec)', `old file: ${read(dest)}; "${e && e.message}"`, e && read(dest) === 'old' && e.code === 'EPERM'); }

  { const { src, dest } = setup('f'); let n = 0; fs.renameSync = (a, b) => { if (a === src) throw busy('EXDEV'); if (n++ < 99) throw busy('EBUSY'); return real.renameSync(a, b); };
    const e = tryIt(() => replaceFile(src, dest, O)); reset();
    check('other drive, swap refused', `old file: ${read(dest)}; new one beside it: ${read(dest + '.new')}`, e && read(dest) === 'old' && read(dest + '.new') === 'new' && /waits beside it/.test(e.message)); }

  { const { src, dest } = setup('full'); fail('renameSync', 1, 'EXDEV', a => a === src);
    fs.copyFileSync = (a, b) => { writeFileSync(b, 'n'); throw busy('ENOSPC'); }; const e = tryIt(() => replaceFile(src, dest, O)); reset();
    check('other drive, disk full', `old file: ${read(dest)}; "${e && e.message}"`, e && e.code === 'ENOSPC' && read(dest) === 'old' && read(src) === 'new' && !existsSync(dest + '.new') && /old one is still there/.test(e.message)); }

  const dirs = name => { const d = join(tmp, name), s = join(d, 'thumbs.tmp'), v = join(d, 'thumbs'); mkdirSync(s, { recursive: true }); mkdirSync(v, { recursive: true });
    for (const i of [1, 2, 3]) { writeFileSync(join(v, `${i}.jpg`), 'old'); writeFileSync(join(s, `${i}.jpg`), 'new'); } return { s, v }; };
  const all = v => existsSync(v) ? readdirSync(v).map(f => read(join(v, f))).join(',') : '(missing)';

  { const { s, v } = dirs('g'); replaceDir(s, v, O);
    check('replace folder', `${all(v)}; ${readdirSync(join(tmp, 'g')).join(', ')}`, all(v) === 'new,new,new' && readdirSync(join(tmp, 'g')).join() === 'thumbs'); }

  { const { s, v } = dirs('h'); fail('renameSync', 99, 'EPERM', a => a === v); const e = tryIt(() => replaceDir(s, v, O)); reset();
    check('folder busy: old kept', `${all(v)}; new waits: ${all(v + '.new')}`, e && all(v) === 'old,old,old' && all(v + '.new') === 'new,new,new'); }

  { const { s, v } = dirs('i'); fail('renameSync', 99, 'EPERM', a => a === v + '.new'); const e = tryIt(() => replaceDir(s, v, O)); reset();
    check('folder swap refused: put back', `${all(v)}; "${e && e.message.slice(0, 80)}..."`, e && all(v) === 'old,old,old' && !existsSync(v + '.old')); }

  { const { s, v } = dirs('j'); fail('renameSync', 1, 'EXDEV', a => a === s);
    fs.cpSync = (a, b) => { mkdirSync(b); writeFileSync(join(b, '1.jpg'), 'n'); throw busy('ENOSPC'); }; const e = tryIt(() => replaceDir(s, v, O)); reset();
    check('folder, disk full', `${all(v)}; "${e && e.message.slice(0, 80)}..."`, e && e.code === 'ENOSPC' && all(v) === 'old,old,old' && all(s) === 'new,new,new' && !existsSync(v + '.new')); }
} finally { reset(); rmSync(tmp, { recursive: true, force: true }); }
const fails = results.filter(r => !r).length;
console.log(`\n${fails ? `${fails} of ${results.length} checks FAILED` : `all ${results.length} checks passed`}`);
process.exitCode = fails ? 1 : 0;
