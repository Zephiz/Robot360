// Site viewer: every run of a site, by floor and start time, compared at its stops, with issues that persist
// across runs and a printable report per run (project notes).
//   robot360 view --site <site> [--port N] [--open] [--no-build] [--local-only (this PC only; by default
//   phones, tablets and laptops on the same network can open it too: the console shows the link and a QR code)]
// Serves on http://127.0.0.1:8370 (or the next free port):
//   /                       site page (site.html)            /compare.html  two runs side by side (or reveal), both can play
//   /run/<run>/             that run's 360 viewer (the viewer template, with the session's data and media; its notes
//                           are the site's issues, see lib/site.mjs notesForRun / applyNotesFromRun)
//   /report/<run>           printable run report             /thumb/<run>/<frame>.jpg  small still for contact sheets
//   /api/site, /api/track?run=, /api/issues, /api/issues/<id>/observe|close|reopen, /api/stop-name, /api/floor-name, /api/build
//   /api/feedback           the Feedback button on every page (viewer-template/feedback.js): <data folder>/feedback

// Videos and stills are read from each run's own session folder: nothing large is copied.
import http from 'node:http';
import { createReadStream, statSync, existsSync, mkdirSync, readdirSync, unlinkSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import { join, extname, normalize, dirname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { SESSIONS, SITES, DATA_ROOT } from '../lib/paths.mjs';

import { feedbackApi, feedbackDir, codeVersion } from '../viewer-template/feedback-store.mjs';

import { buildSite, listSites, loadIssues, readTour, stillSource, notesForRun, applyNotesFromRun, observe, closeIssue, reopenIssue, addComment,
  issueSummary, issueInRun, renderReport, writeJsonAtomic, nearestFrame, camAt, applyCameraHeight, SAME_SPOT_M } from '../lib/site.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), TEMPLATE = join(HERE, '..', 'viewer-template');
const arg = n => { const i = process.argv.indexOf(n), v = i > 0 ? process.argv[i + 1] : undefined; return v && !v.startsWith('--') ? v : undefined; };
const sites = listSites(SESSIONS, SITES);
const SITE = arg('--site') || process.env.ROBOT360_SITE || (sites.length === 1 ? sites[0] : null);
if (!SITE) { console.log(sites.length ? `Which site? robot360 view --site <name>   (${sites.join(', ')})` : 'No sites yet. Add "site": "<name>" to the session.json of processed runs, then robot360 view --site <name>.'); process.exit(1); }
const SDIR = join(SITES, SITE), PORT = Number(arg('--port') || process.env.PORT || 8370);
const HOST = '127.0.0.1';

// ---------------------------------------------------------------- state
let site = null, runs = new Map();   // run id -> { R, dir, viewer, T, src }
function load(build = true) {
  if (build || !existsSync(join(SDIR, 'site.json'))) site = buildSite(SITE, { sessionsDir: SESSIONS, sitesDir: SITES });
  else site = JSON.parse(readFileSync(join(SDIR, 'site.json'), 'utf8'));
  runs = new Map();
  for (const R of site.runs) {
    const dir = join(SESSIONS, R.id); let sess = {}; try { sess = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')); } catch { }
    const viewer = join(dir, (sess.processed && sess.processed.viewer) || 'viewer'), T = readTour(viewer);
    let vj = {}; try { vj = JSON.parse(readFileSync(join(viewer, 'data', 'viewer.json'), 'utf8')); } catch { }
    runs.set(R.id, { R, dir, viewer, T, vj, src: stillSource(viewer, vj, T) });
  }
}
load(!process.argv.includes('--no-build'));
const issuesFile = join(SDIR, 'issues.json'), SNAPS = join(SDIR, 'snapshots');
mkdirSync(SNAPS, { recursive: true });
let saving = Promise.resolve();
function withIssues(fn) {   // one change at a time; atomic write with the previous version kept as issues.bak.json
  const p = saving.then(() => { const doc = loadIssues(SDIR); const out = fn(doc); writeJsonAtomic(issuesFile, doc, { backup: true }); return out; });
  saving = p.catch(() => { }); return p;
}
function saveSite() { writeJsonAtomic(join(SDIR, 'site.json'), site); }

// ---------------------------------------------------------------- http helpers
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.bin': 'application/octet-stream', '.las': 'application/vnd.las' };
function sendFile(req, res, file, type) {
  let size; try { size = statSync(file).size; } catch { res.writeHead(404); return res.end('not found'); }
  const headers = { 'Content-Type': type || TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]), end = m[1] && m[2] ? Number(m[2]) : size - 1;
    if (start < 0) start = 0; if (end >= size) end = size - 1;
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
const html = (res, code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(text); };
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks))); req.on('error', reject);
  });
}
const bodyJson = async req => JSON.parse((await readBody(req, 20e6)).toString('utf8') || '{}');
const inside = (base, rel) => { const f = join(base, normalize(rel).replace(/^[\\/]+/, '')); return f.startsWith(base + sep) || f === base ? f : null; };

// ---------------------------------------------------------------- stills (8K export if there, else the run's video)
const CACHE = join(os.tmpdir(), 'robot360_stills', 'site_' + createHash('sha1').update(SDIR).digest('hex').slice(0, 10));
mkdirSync(CACHE, { recursive: true });
const jobs = new Map(); let running = 0; const queue = [];
function extract(run, f, w) {   // -> Promise<file>; at most 2 ffmpeg at a time, the same request shared
  const r = runs.get(run), src = r.src.master || r.src.video;
  if (!src) return Promise.reject(new Error('no export or video for ' + run));
  const F0 = src === r.src.master ? (r.vj.masterFrame0 || 0) : 0;   // a run cut to its route: viewer frame f = export frame f + F0
  const key = `${createHash('sha1').update(`${src}|${statSync(src).size}`).digest('hex').slice(0, 10)}_${f + F0}_${w || 'full'}`, out = join(CACHE, key + '.jpg');
  if (existsSync(out)) return Promise.resolve(out);
  if (jobs.has(key)) return jobs.get(key);
  const fps = (r.vj.fps || r.T.fps), ss = Math.max(0, (f + F0 - 0.3) / fps).toFixed(4);
  const vf = (w ? `scale=${w}:-2,` : '') + 'scale=in_color_matrix=bt709:out_color_matrix=bt601:in_range=full:out_range=full,format=yuvj420p';
  const p = new Promise((resolve, reject) => {
    const go = () => {
      running++; const tmp = out + '.part.jpg';
      const proc = spawn('ffmpeg', ['-v', 'error', '-y', '-ss', ss, '-i', src, '-frames:v', '1', '-vf', vf, '-q:v', w ? '5' : '3', tmp], { windowsHide: true });
      proc.on('close', code => {
        running--; jobs.delete(key); if (queue.length) queue.shift()();
        if (code !== 0 || !existsSync(tmp)) return reject(new Error('decode failed'));
        try { renameSync(tmp, out); } catch { } prune(); resolve(out);
      });
    };
    running < 2 ? go() : queue.push(go);
  });
  jobs.set(key, p); return p;
}
function prune() {
  const files = readdirSync(CACHE).filter(n => n.endsWith('.jpg') && !n.includes('.part')).map(n => ({ n, t: statSync(join(CACHE, n)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const { n } of files.slice(400)) try { unlinkSync(join(CACHE, n)); } catch { }
}

// ---------------------------------------------------------------- the site's data for the pages
function siteView() {
  const doc = loadIssues(SDIR);
  return { ...site, categories: doc.categories,
    runs: site.runs.map(R => ({ ...R, stops: R.stops.map(q => ({ ...q, K: +camAt(runs.get(R.id).T, q.frame).K.toFixed(2) })), issues: issueSummary(site, doc.items, R), video: runs.get(R.id).T.video, fps: runs.get(R.id).T.fps,
      frames: runs.get(R.id).T.frames, still: runs.get(R.id).src.master ? '8K export' : runs.get(R.id).src.video ? 'video' : null, camera: runs.get(R.id).T.camera || null })),
    floors: site.floors.map(F => ({ ...F, openIssues: doc.items.filter(it => it.floor === F.id && !it.closed).length })) };
}
function issuesView(floor) {
  const doc = loadIssues(SDIR), latest = {};
  for (const R of site.runs) latest[R.floor] = R;
  return { categories: doc.categories, items: doc.items.filter(it => !floor || it.floor === floor).map(it => {
    const per = site.runs.filter(R => R.floor === it.floor).map(R => { const v = issueInRun(site, it, R); return v ? { run: R.id, label: R.label, state: v.state, by: v.obs ? v.obs.by : null, note: v.obs ? v.obs.note : '' } : null; }).filter(Boolean);
    const first = site.runs.find(R => R.id === it.firstRun);
    const seen = per.filter(p => p.state === 'new' || p.state === 'present');
    return { ...it, firstLabel: first ? first.label : it.firstRun, lastSeen: seen.length ? seen.at(-1).label : null, perRun: per,
      latestRun: latest[it.floor] && latest[it.floor].id };
  }) };
}

// ---------------------------------------------------------------- api
const FEEDBACK = feedbackDir(DATA_ROOT), CODE = codeVersion(HERE);
async function api(req, res, url) {
  const p = url.pathname, M = req.method;

  if (await feedbackApi(req, res, url, { dir: FEEDBACK, server: () => ({ app: 'site viewer', site: SITE, code: CODE }) })) return;
  if (p === '/api/site' && M === 'GET') return json(res, 200, siteView());

  if (p === '/api/build' && M === 'POST') { load(true); return json(res, 200, siteView()); }
  if (p === '/api/issues' && M === 'GET') return json(res, 200, issuesView(url.searchParams.get('floor')));
  let m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/(observe|close|reopen)$/.exec(p);
  if (m && M === 'POST') {
    const b = await bodyJson(req);
    if (!site.runs.some(R => R.id === b.run)) return json(res, 400, { error: 'unknown run' });
    const it = await withIssues(doc => {
      const it = doc.items.find(x => x.id === m[1]); if (!it) throw Object.assign(new Error('no such issue'), { code: 404 });
      if (!issueInRun(site, it, site.runs.find(R => R.id === b.run))) throw new Error('this issue is not on that run (other floor, or raised later)');
      ({ observe, close: closeIssue, reopen: reopenIssue })[m[2]](it, b); return it;
    });
    return json(res, 200, { ok: true, item: it });
  }
  m = /^\/api\/issues\/([A-Za-z0-9_-]{1,64})\/comment$/.exec(p);
  if (m && M === 'POST') {
    const b = await bodyJson(req);
    if (b.run && !site.runs.some(R => R.id === b.run)) return json(res, 400, { error: 'unknown run' });
    const out = await withIssues(doc => {
      const it = doc.items.find(x => x.id === m[1]); if (!it) throw Object.assign(new Error('no such issue'), { code: 404 });
      const comment = addComment(it, { run: b.run || null, by: b.by, text: b.text });
      return { comment, item: it };
    });
    return json(res, 200, { ok: true, ...out });
  }
  if (p === '/api/stop-name' && M === 'POST') {
    const b = await bodyJson(req), F = site.floors.find(f => f.id === b.floor), Rt = F && F.routes.find(x => x.id === b.route), s = Rt && Rt.stops.find(q => q.n === +b.stop);
    if (!s) return json(res, 404, { error: 'no such stop' });
    s.name = String(b.name || '').trim().slice(0, 80); saveSite(); return json(res, 200, { ok: true });
  }
  if (p === '/api/floor-name' && M === 'POST') {
    const b = await bodyJson(req), F = site.floors.find(f => f.id === b.floor); if (!F) return json(res, 404, { error: 'no such floor' });
    if (b.route) { const Rt = F.routes.find(x => x.id === b.route); if (!Rt) return json(res, 404, { error: 'no such route' }); Rt.name = String(b.name || '').trim().slice(0, 60) || Rt.id; }
    else F.name = String(b.name || '').trim().slice(0, 60) || F.id;
    saveSite(); return json(res, 200, { ok: true });
  }
  // a run's path for the compare page's playback: per frame x cm, y cm, heading 0.1 deg, robot-forward longitude 0.1 deg
  if (p === '/api/track' && M === 'GET') {
    const r = runs.get(url.searchParams.get('run')); if (!r || !r.T) return json(res, 404, { error: 'unknown run' });
    const T = r.T, cam = T.camera || {};
    return json(res, 200, { run: r.R.id, fps: T.fps, frames: T.frames, rows: T.rows, dyaw: cam.dyaw || 0, video: T.video ? `run/${r.R.id}/${T.video}` : null });
  }
  // same spot in other runs: nearest frame within 0.5 m of a map position (or a stop's frame)
  if (p === '/api/spot' && M === 'GET') {
    const x = +url.searchParams.get('x'), y = +url.searchParams.get('y'), floor = url.searchParams.get('floor'), max = +url.searchParams.get('max') || SAME_SPOT_M;
    return json(res, 200, { items: site.runs.filter(R => R.floor === floor).map(R => { const T = runs.get(R.id).T, nf = nearestFrame(T, x, y, max); return { run: R.id, frame: nf.frame, dist: nf.dist, K: nf.frame >= 0 ? +camAt(T, nf.frame).K.toFixed(2) : null, heading: nf.frame >= 0 ? T.rows[4 * nf.frame + 2] / 10 : null }; }) });
  }
  return json(res, 404, { error: 'unknown api' });
}

// ---------------------------------------------------------------- a run's 360 viewer
const RUN_PANEL = '<link rel="stylesheet" href="/site.css"><script src="/run-panel.js"></script>';
async function runRoute(req, res, url, id, rest) {
  const r = runs.get(id); if (!r) { res.writeHead(404); return res.end('unknown run'); }
  if (rest === '' || rest === 'index.html') {
    const page = readFileSync(join(TEMPLATE, 'index.html'), 'utf8').replace('</body>', RUN_PANEL + '\n</body>');
    return html(res, 200, page);
  }
  if (rest === 'api/notes' && req.method === 'GET') return json(res, 200, notesForRun(site, loadIssues(SDIR), r.R, r.T));
  if (rest === 'api/notes' && req.method === 'PUT') {
    const body = await bodyJson(req); if (!body || !Array.isArray(body.items)) return json(res, 400, { error: 'expected {items: [...]}' });
    const out = await withIssues(doc => applyNotesFromRun(site, doc, r.R, body));
    return json(res, 200, { ok: true, count: body.items.length, ...out });
  }
  const cm = /^api\/notes\/([A-Za-z0-9_-]{1,64})\/comment$/.exec(rest);
  if (cm && req.method === 'POST') {
    const b = await bodyJson(req);
    const out = await withIssues(doc => {
      const it = doc.items.find(x => x.id === cm[1]); if (!it) throw Object.assign(new Error('no such note'), { code: 404 });
      const comment = addComment(it, { run: r.R.id, by: b.by, text: b.text });
      return { comment, item: it };
    });
    return json(res, 200, { ok: true, ...out });
  }
  if (rest === 'api/measurements') {   // measurements stay with their run (viewer/data/measurements.json), as in a single-run viewer
    const F = join(r.viewer, 'data', 'measurements.json');
    if (req.method === 'GET') return existsSync(F) ? sendFile(req, res, F, 'application/json') : json(res, 200, { version: 1, items: [] });
    if (req.method === 'PUT') {
      const data = await bodyJson(req); if (!data || !Array.isArray(data.items)) return json(res, 400, { error: 'expected {items: [...]}' });
      writeJsonAtomic(F, data, { backup: true }); return json(res, 200, { ok: true, count: data.items.length });
    }
  }
  if (rest === 'api/camera') {   // camera height set by hand in the run's viewer (Display menu): viewer/data/camera.json
    const F = join(r.viewer, 'data', 'camera.json');
    if (req.method === 'GET') return existsSync(F) ? sendFile(req, res, F, 'application/json') : json(res, 200, {});
    if (req.method === 'PUT') {
      const data = await bodyJson(req), h = data && data.height_m;
      if (h !== null && !(Number.isFinite(h) && h >= 0.2 && h <= 3)) return json(res, 400, { error: 'height_m: metres (0.2 - 3) or null' });
      if (h === null) { try { unlinkSync(F); } catch { } }
      else writeJsonAtomic(F, { version: 1, height_m: h, fitted_m: Number.isFinite(data.fitted_m) ? data.fitted_m : null, set: new Date().toISOString() });
      if (r.T) applyCameraHeight(r.T, r.viewer);
      return json(res, 200, { ok: true, height_m: h });
    }
  }
  if (rest === 'api/rooms') {   // named rooms are per floor, shared by every run on it (site.json)
    const F = site.floors.find(f => f.id === r.R.floor); if (!F) return json(res, 404, { error: 'no floor' });
    if (req.method === 'GET') return json(res, 200, { version: 1, floor: F.id, items: F.rooms || [] });
    if (req.method === 'PUT') {
      const data = await bodyJson(req); if (!data || !Array.isArray(data.items)) return json(res, 400, { error: 'expected {items: [...]}' });
      F.rooms = data.items.filter(q => q && q.id && Array.isArray(q.pts) && q.pts.length >= 3).map(q => ({ id: String(q.id).slice(0, 32), name: String(q.name || '').trim().slice(0, 60), pts: q.pts.map(p => [+p[0], +p[1]]) }));
      saveSite(); return json(res, 200, { ok: true, count: F.rooms.length });
    }
  }
  // BIM compare: the floor's design model, its placement on the map and the design measurements (sites/<site>/bim/<floor>/)
  const bimF = /^(?:data\/bim\/(model\.json|model\.bin)|api\/bim\/(align|measurements))$/.exec(rest);
  if (bimF) {
    const dir = join(SDIR, 'bim', String(r.R.floor || '_')), own = join(r.viewer, 'data', 'bim'), D = existsSync(join(dir, 'model.json')) || !existsSync(join(own, 'model.json')) ? dir : own;
    if (bimF[1]) return existsSync(join(D, bimF[1])) ? sendFile(req, res, join(D, bimF[1])) : json(res, 404, { error: 'no design model for this floor' });
    const F = join(D, bimF[2] + '.json');
    if (req.method === 'GET') return existsSync(F) ? sendFile(req, res, F, 'application/json') : json(res, 200, bimF[2] === 'align' ? {} : { version: 1, items: [] });
    if (req.method === 'PUT') {
      const data = await bodyJson(req);
      if (bimF[2] === 'align' ? !(data && ['theta', 'tx', 'ty', 'tz'].every(k => Number.isFinite(data[k]))) : !(data && Array.isArray(data.items))) return json(res, 400, { error: 'bad ' + bimF[2] });
      if (!existsSync(join(D, 'model.json'))) return json(res, 404, { error: 'no design model for this floor' });
      writeJsonAtomic(F, data, { backup: true }); return json(res, 200, { ok: true });
    }
  }
  if (rest === 'thumb') {   // floor-plan hover preview for runs processed before data/thumbs existed: one frame per second
    const s = Math.max(0, Math.floor(+url.searchParams.get('s') || 0)), f = Math.min(r.T.frames - 1, Math.round(s * r.T.fps));
    try { return sendFile(req, res, await extract(id, f, 768), 'image/jpeg'); } catch (e) { res.writeHead(500); return res.end(String(e.message)); }
  }
  let m = /^api\/snapshot\/([A-Za-z0-9_-]{1,64})\.jpg$/.exec(rest);
  if (m && req.method === 'PUT') { writeFileSync(join(SNAPS, m[1] + '.jpg'), await readBody(req, 8e6)); return json(res, 200, { ok: true }); }
  if (m && req.method === 'DELETE') { try { unlinkSync(join(SNAPS, m[1] + '.jpg')); } catch { } return json(res, 200, { ok: true }); }
  m = /^data\/snapshots\/([A-Za-z0-9_-]{1,64}\.jpg)$/.exec(rest);
  if (m) return sendFile(req, res, join(SNAPS, m[1]), 'image/jpeg');
  if (rest === 'still/info') return json(res, 200, { available: !!r.src.master, width: r.vj.width || 7680, height: r.vj.height || 3840 });
  if (rest === 'still') {
    const f = Math.max(0, Math.min(r.T.frames - 1, Math.floor(Number(url.searchParams.get('f')) || 0)));
    try { return sendFile(req, res, await extract(id, f, url.searchParams.get('w') ? Math.min(7680, +url.searchParams.get('w')) : 0), 'image/jpeg'); }
    catch (e) { res.writeHead(500); return res.end(String(e.message)); }
  }
  if (rest === 'viewer/id') return json(res, 200, { root: SDIR, title: r.T.title });
  if (/^(data|media)\//.test(rest)) { const f = inside(r.viewer, rest); if (!f) { res.writeHead(403); return res.end(); } return sendFile(req, res, f); }
  if (rest.startsWith('session/qa/')) { const f = inside(r.dir, rest.slice(8)); if (!f) { res.writeHead(403); return res.end(); } return sendFile(req, res, f); }
  const f = inside(TEMPLATE, rest); if (!f || !/\.(js|css|png|svg)$/.test(f)) { res.writeHead(404); return res.end('not found'); }
  return sendFile(req, res, f);
}

// The Robot360 bar (viewer-template/nav.js) on a served run report: ‹ Back · Wizard · Site · 360 · Compare · Report,
// top left like every other page. The saved copy in sites\<site>\reports keeps its own row of links instead.
function withNav(page, id) {
  const R = site.runs.find(r => r.id === id); if (!R) return page;
  const same = site.runs.filter(r => r.floor === R.floor && r.route === R.route), e = encodeURIComponent;
  const links = {
    site: { href: `/?floor=${e(R.floor)}&run=${e(R.id)}`, tip: `${site.name}: every run, compare at the stops, issues across runs` },
    '360': { href: `/run/${e(R.id)}/`, tip: `${R.label} in the 360 view` },
    compare: same.length > 1 && R.stops.length ? { href: `/compare.html?run=${e(R.id)}&stop=${R.stops[0].n}`, tip: `${R.label} side by side with another run, at its first stop` } : { off: 'Only one run of this route so far: nothing to compare yet' },
  };
  // a white bar across the top like the wizard's: the Robot360 bar on the left, Print on the right (the report's own
  // Print link, moved there); the report's other links are the bar's places, so they are hidden
  const js = `<script src="/nav.js"></script><script>(() => { if (!window.R360Nav) return; const top = document.createElement('header'); top.className = 'navrow'; document.body.prepend(top);
  R360Nav.mount(top, { page: 'report', theme: 'light', label: () => ${JSON.stringify(R.label)}, links: ${JSON.stringify(links).replace(/</g, '\\u003c')} });
  const bar = document.querySelector('.bar'); if (bar) { const g = document.createElement('span'); g.className = 'grow'; top.append(g, bar); } document.body.classList.add('has-nav'); })();
  window.feedbackContext = () => (${JSON.stringify({ site: site.name, run: R.id, where: R.label + ' · run report' }).replace(/</g, '\\u003c')});</script><script src="/feedback.js"></script>`;
  const css = '<link rel="stylesheet" href="/feedback.css"><link rel="stylesheet" href="/nav.css"><style>.navrow { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 12px; margin: -32px calc(50% - 50vw) 24px; padding: 10px 14px; background: #fff; border-bottom: 1px solid #dde1e8; } .navrow .grow { flex: 1; } .navrow .bar { margin: 0; } .navrow .bar a[href^="javascript"] { background: #1f7a52; border-color: #1f7a52; color: #fff; font-weight: 600; } .navrow .bar a[href^="javascript"]:hover { background: #196644; } .has-nav .bar a:not([href^="javascript"]) { display: none; } @media (max-width: 640px) { .navrow { margin-top: -16px; padding: 8px 14px; } } @media print { .navrow { display: none; } }</style>';
  return page.replace('</head>', css + '</head>').replace('</body>', js + '</body>');
}

const server = http.createServer(async (req, res) => {
  const origin = 'http://127.0.0.1:' + port;
  if (req.headers['x-robot360-outside'] || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))) {
    res.writeHead(403); res.end(); return;
  }
  const url = new URL(req.url, 'http://x');
  try {
    const p = decodeURIComponent(url.pathname);
    if (p.startsWith('/api/')) return await api(req, res, url);
    let m = /^\/run\/([^/]+)\/?(.*)$/.exec(p);
    if (m) { if (!p.endsWith('/') && m[2] === '') { res.writeHead(302, { Location: p + '/' + url.search + url.hash }); return res.end(); } return await runRoute(req, res, url, m[1], m[2]); }
    m = /^\/report\/([^/]+?)(?:\.html)?$/.exec(p);
    if (m) { const page = renderReport(site, loadIssues(SDIR), m[1]); return page ? html(res, 200, withNav(page, m[1])) : html(res, 404, 'unknown run'); }
    m = /^\/thumb\/([^/]+)\/(\d+)\.jpg$/.exec(p);
    if (m && runs.has(m[1])) { try { return sendFile(req, res, await extract(m[1], Math.min(+m[2], runs.get(m[1]).T.frames - 1), 480), 'image/jpeg'); } catch (e) { res.writeHead(500); return res.end(String(e.message)); } }
    if (p === '/viewer/id') return json(res, 200, { root: SDIR, title: site.name });

    if (['/feedback.js', '/feedback.css', '/nav.js', '/nav.css'].includes(p)) return sendFile(req, res, join(TEMPLATE, p.slice(1)));   // the Feedback button, the Robot360 bar
    const rel = p === '/' ? 'site.html' : p.slice(1), f = inside(HERE, rel);
    if (!f || f.endsWith('.mjs')) { res.writeHead(404); return res.end('not found'); }
    return sendFile(req, res, f);
  } catch (e) { return json(res, e.code === 404 ? 404 : e.code === 400 ? 400 : 500, { error: String(e.message || e) }); }
});
const openUrl = u => { if (process.argv.includes('--open')) spawn(process.platform === 'win32' ? 'cmd' : 'xdg-open', process.platform === 'win32' ? ['/c', 'start', '', u] : [u], { windowsHide: true, detached: true, stdio: 'ignore' }).unref(); };
let port = PORT;
server.on('error', async err => {
  if (err.code !== 'EADDRINUSE') throw err;
  const u = `http://127.0.0.1:${port}/`;
  let same = false; try { const r = await fetch(u + 'viewer/id'); same = r.ok && (await r.json()).root === SDIR; } catch { }
  if (same) { console.log(`This site is already open at ${u}`); openUrl(u); setTimeout(() => process.exit(0), 1500); return; }
  if (port >= PORT + 9) { console.log(`Ports ${PORT}-${port} are all in use.`); process.exit(1); }
  port++; server.listen(port, HOST);
});
server.on('listening', () => {
  const u = `http://127.0.0.1:${port}/`;
  console.log(`${site.name}: ${u}`);
  console.log(`  ${site.runs.length} runs on ${site.floors.length} floor(s); data ${SDIR}`);

  console.log('Close this window to stop the viewer.');
  openUrl(u);
});
server.listen(port, HOST);
