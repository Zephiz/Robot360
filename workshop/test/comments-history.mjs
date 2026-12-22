// Unit + HTTP check for note/issue comments and change history (no fixtures, no browser, ~1 s).
//   node Robot360/pipeline/test/comments-history.mjs
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildSite, loadIssues, addComment, closeIssue, applyNotesFromRun, renderReport } from '../lib/site.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const D = mkdtempSync(join(tmpdir(), 'r360_comments_'));
const results = [];
const check = (what, ok, detail = '') => { results.push(!!ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what.padEnd(50)} ${detail}`); };
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

let srvProc = null;
try {
  // 1. addComment validation & storage
  const item = { id: 'i1', num: 1, status: 'Open' };
  check('addComment refuses empty name', throws(() => addComment(item, { by: '  ', text: 'hello' }), /type your name/));
  check('addComment refuses empty text', throws(() => addComment(item, { by: 'Test0', text: '   ' }), /write a comment/));
  const c1 = addComment(item, { run: 'r1', by: ' Test0 ', text: ' Check seal ' });
  check('addComment stores trimmed comment & bumps updated', c1.by === 'Test0' && c1.text === 'Check seal' && c1.run === 'r1' && item.comments.length === 1 && !!item.updated);

  // 2. closeIssue puts close note in history
  closeIssue(item, { run: 'r2', by: 'team', note: 'Repainted' });
  const closeHist = item.history.at(-1);
  check('closeIssue records close note in history', closeHist.field === 'status' && closeHist.to === 'Closed' && closeHist.note === 'Repainted' && closeHist.by === 'team');

  // 3. importNotes preserves standalone comments & history, plus applyNotesFromRun diffs
  const sessDir = join(D, 'sessions'), sitesDir = join(D, 'sites');
  const r1Dir = join(sessDir, '2026-12-08_1000_site_L3'), v1 = join(r1Dir, 'viewer');
  mkdirSync(join(v1, 'data'), { recursive: true });
  writeFileSync(join(r1Dir, 'session.json'), JSON.stringify({ site: 's1', floor: 'L3', route: 'loop', start: '2026-12-08T10:00:00', map: 'm1', processed: { viewer: 'viewer' } }));
  const tour = { id: 'r1', title: 'Run 1', kind: 'Route', fps: 10, frames: 20, duration: 2, mapId: 'm1', map: { w: 10, h: 10, res: 0.1, origin: [0, 0], png: 'data/map.png' }, camera: { cz: 1.2, floorZ: 0, dfwd: 0, dleft: 0, dyaw: 0 }, rows: new Array(80).fill(0) };
  writeFileSync(join(v1, 'data', 'track.js'), `window.TOUR = ${JSON.stringify(tour)};`);
  writeFileSync(join(v1, 'data', 'annotations.json'), JSON.stringify({
    version: 1,
    items: [{
      id: 'n_imp', num: 1, category: 'Crack', status: 'Open', severity: 2, notes: 'Wall crack', author: 'Test1',
      created: '2026-12-08T10:01:00.000Z', updated: '2026-12-08T10:02:00.000Z', frame: 0, t: 0, dirs: [[0, 0]],
      comments: [{ id: 'c0', at: '2026-12-08T10:02:00.000Z', by: 'Test1', text: 'Standalone note comment' }],
      history: [{ at: '2026-12-08T10:01:00.000Z', field: 'created', from: null, to: 'Open', by: 'Test1' }],
    }],
  }));
  const site = buildSite('s1', { sessionsDir: sessDir, sitesDir, log: () => {} });
  let doc = loadIssues(join(sitesDir, 's1'));
  const imp = doc.items.find(x => x.id === 'n_imp');
  check('importNotes keeps standalone comments and history', imp && imp.comments.length === 1 && imp.comments[0].text === 'Standalone note comment' && imp.history.length === 2 && imp.history[1].field === 'imported');

  // applyNotesFromRun: new note + field updates + points move + comments protected
  const R = site.runs[0];
  applyNotesFromRun(site, doc, R, {
    items: [
      { ...imp, updated: '2026-12-08T10:05:00.000Z', status: 'In progress', severity: 4, assignee: 'Site Team', due: '2026-12-15', comments: [], history: [], world: { c: [1, 2, 1], pts: [[1, 2, 1]] }, dirs: [[5, 0]] },
      { id: 'n_new', num: 2, category: 'Damage', status: 'Open', severity: 3, notes: 'Scuff', author: 'Test5', created: '2026-12-08T10:03:00.000Z', updated: '2026-12-08T10:03:00.000Z', frame: 0, t: 0, dirs: [[10, 0]], comments: [{ id: 'c_pre', at: '2026-12-08T10:03:00.000Z', by: 'Test5', text: 'Initial' }] },
    ],
  });
  const fieldsLogged = imp.history.map(h => h.field);
  check('applyNotesFromRun logs field edits & single points move', ['status', 'severity', 'assignee', 'due', 'points'].every(f => fieldsLogged.includes(f)) && fieldsLogged.filter(f => f === 'points').length === 1, fieldsLogged.join(', '));
  check('applyNotesFromRun never overwrites comments or history', imp.comments.length === 1 && imp.comments[0].text === 'Standalone note comment');
  const raised = doc.items.find(x => x.id === 'n_new');
  check('applyNotesFromRun creates raised history on new issue', raised && raised.history[0].field === 'raised' && raised.history[0].by === 'Test5' && raised.comments.length === 1);
  // no phantom diff when undefined becomes ''
  const beforeLen = imp.history.length;
  applyNotesFromRun(site, doc, R, { items: [{ ...imp, updated: '2026-12-08T10:06:00.000Z', title: undefined }, raised] });
  check('applyNotesFromRun ignores phantom empty diffs', imp.history.length === beforeLen);
  // a page opened before someone else added a note does not delete it; a page that says it removed one does
  applyNotesFromRun(site, doc, R, { items: [imp], removed: [] });
  check('a note the page never saw is kept', doc.items.some(x => x.id === 'n_new'));
  const out = applyNotesFromRun(site, doc, R, { items: [imp], removed: ['n_new'] });
  check('a note the page removed is deleted', out.removed.join() === 'n_new' && !doc.items.some(x => x.id === 'n_new'));

  // 4. renderReport includes escaped comments and caps at 3 latest
  addComment(imp, { run: R.id, by: 'Test2', text: '<script>alert(1)</script>' });
  addComment(imp, { run: R.id, by: 'Test3', text: 'Third comment' });
  addComment(imp, { run: R.id, by: 'Test4', text: 'Fourth comment' });
  const rep = renderReport(site, doc, R.id, { base: '/' });
  check('renderReport escapes HTML comments and shows latest 3', rep.includes('&lt;script&gt;alert(1)&lt;/script&gt;') && rep.includes('+1 earlier comment') && rep.includes('Fourth comment') && !rep.includes('Standalone note comment'));
  // every issue table names its picture column (Feedback #40)
  check('renderReport labels the picture column', !rep.includes('<tr><th></th>') && rep.includes('<tr><th>Picture</th><th>#</th>'));

  // 5. viewer-template/serve.mjs POST /api/notes/<id>/comment
  const standSess = join(D, 'standalone');
  mkdirSync(join(standSess, 'viewer', 'data'), { recursive: true });
  writeFileSync(join(standSess, 'viewer', 'data', 'track.js'), `window.TOUR = ${JSON.stringify(tour)};`);
  const annFile = join(standSess, 'viewer', 'data', 'annotations.json');
  writeFileSync(annFile, JSON.stringify({
    version: 1,
    items: [{ id: 'n_stand', num: 1, category: 'Crack', status: 'Open', severity: 2, notes: 'Crack', author: '', created: '2026-12-08T10:00:00.000Z', updated: '2026-12-08T10:00:00.000Z', frame: 0, t: 0, dirs: [[0, 0]] }],
  }));
  const port = await freePort();
  srvProc = spawn(process.execPath, [join(HERE, '..', 'viewer-template', 'serve.mjs'), '--session', standSess, '--local-only', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(base + '/api/notes'); if (r.ok) { up = true; break; } } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  check('standalone viewer server starts', up);
  const post = (p, b, hdr = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...hdr }, body: JSON.stringify(b) });
  check('HTTP comment: 400 when name missing', (await post('/api/notes/n_stand/comment', { by: ' ', text: 'hi' })).status === 400);
  check('HTTP comment: 400 when text missing', (await post('/api/notes/n_stand/comment', { by: 'Test0', text: '' })).status === 400);
  check('HTTP comment: 404 when note unknown', (await post('/api/notes/nope/comment', { by: 'Test0', text: 'hi' })).status === 404);
  check('HTTP comment: 403 from outside link', (await post('/api/notes/n_stand/comment', { by: 'Test0', text: 'hi' }, { 'x-robot360-outside': '1' })).status === 403);
  const okRes = await post('/api/notes/n_stand/comment', { by: 'team', text: 'Verify at next visit' });
  const okJson = await okRes.json();
  const saved = JSON.parse(readFileSync(annFile, 'utf8'));
  check('HTTP comment: 200 saves to annotations.json & .bak.json', okRes.ok && okJson.comment.by === 'team' && saved.items[0].comments.length === 1 && existsSync(annFile.replace(/\.json$/, '.bak.json')));
} finally {
  if (srvProc) srvProc.kill();
  rmSync(D, { recursive: true, force: true });
}

const fails = results.filter(r => !r).length;
console.log(`\n${fails ? `${fails} of ${results.length} checks FAILED` : `all ${results.length} checks passed`}`);
process.exitCode = fails ? 1 : 0;
