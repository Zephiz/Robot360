// Local server for the 360 viewer.
// - serves this folder on http://127.0.0.1:8360 (or the next free port) - video needs HTTP range requests for seeking
// - /still?f=<frame> returns that frame of the full-size export as a JPEG (used when the viewer is paused);
//   which export is named in data/viewer.json (written by the Robot360 pipeline)
// - /api/notes, /api/snapshot/<id>.jpg store the viewer's notes in data/annotations.json and data/snapshots/
// - /api/measurements stores the viewer's measurements in data/measurements.json
// - /api/camera stores the camera height set by hand in the viewer (Display menu) in data/camera.json
// - in the template folder (pipeline\viewer-template, which has no data of its own) it previews a recorded session:
//   the page, script and styles come from the template, data\ and media\ from the session's viewer. So a change to the
//   template can be tried on real data before the next "Process Session". The session is the first recording in the
//   sessions folder, or the one given with --session <name or folder> (env PREVIEW_SESSION).
// - /api/rooms stores named rooms drawn on the floor plan in data/rooms.json; /thumb?s=<second> is a small 360 frame
//   for the floor-plan hover preview when the pipeline has not written data/thumbs
// - /site opens this run's site in the site viewer ("‹ Site" top left; /api/site-link says whether it can); ?back=
//   (the page and moment it left) goes on to the site page, whose "‹ Back to run" returns there
// - data/bim/* is the design model for BIM compare (bim.js): this session's own (data/bim/model.json, from
//   "robot360 bim import --session") or else its floor's, shared by every run on it
//   (<data>/sites/<site>/bim/<floor>/, from session.json "site" and "floor"); /api/bim/align and
//   /api/bim/measurements store the model's placement on the map and the design measurements beside the model

//   folder is the one this session is in (<data>/sessions/<run>/viewer), else R360_PROJECT / the usual one
// usage: node serve.mjs [--open] [--local-only] [--port N] [--notes-dir DIR] [--session NAME]   env: PORT, MASTER_8K (path to the 8K export), NOTES_DIR
import http from 'node:http';
import { createReadStream, statSync, existsSync, mkdirSync, readdirSync, unlinkSync, renameSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, dirname, sep, isAbsolute, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sendFile as streamFile, json, readBody } from './http.mjs';

import { mergeNotes } from './notes-merge.mjs';
import { previewFile, turnPart } from './preview.mjs';
import { feedbackApi, feedbackDir, codeVersion, APP, appHome } from './feedback-store.mjs';


const ROOT = dirname(fileURLToPath(import.meta.url));
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const PORT = Number(arg('--port') || process.env.PORT || 8360);


const HOST = '127.0.0.1';
// Template preview: find a session viewer to borrow data\ and media\ from (null = this folder has its own data).
async function previewDir() {
  if (existsSync(join(ROOT, 'data', 'track.js'))) return null;
  const want = arg('--session') || process.env.PREVIEW_SESSION;
  const paths = join(ROOT, '..', 'lib', 'paths.mjs');
  const sessions = existsSync(paths) ? (await import(pathToFileURL(paths).href)).SESSIONS : null;
  const cands = want ? [isAbsolute(want) || !sessions ? want : join(sessions, want)]
    : sessions && existsSync(sessions) ? readdirSync(sessions).filter(n => !n.startsWith('_') && !n.startsWith('.')).sort().map(n => join(sessions, n)) : [];
  for (const c of cands) for (const v of [join(c, 'viewer'), c]) if (existsSync(join(v, 'data', 'track.js'))) return v;
  return undefined;
}
const PREVIEW = await previewDir();
const DATA = PREVIEW || ROOT;   // folder that holds data\ and media\
let VIEW = {}; try { VIEW = JSON.parse(readFileSync(join(DATA, 'data', 'viewer.json'), 'utf8')); } catch { }
const NAME = VIEW.masterName || 'master.mp4';
const MASTER = [process.env.MASTER_8K, VIEW.master && (isAbsolute(VIEW.master) ? VIEW.master : join(DATA, VIEW.master)),
  join(DATA, 'media', NAME), join(DATA, '..', NAME)].find(p => p && existsSync(p));
const MW = VIEW.width || 7680, MH = VIEW.height || 3840, FRAME_DUR = VIEW.fps ? 1 / VIEW.fps : 1001 / 30000;
const F0 = VIEW.masterFrame0 || 0;   // a run cut to its route: frame 0 of the viewer video is export frame F0 (lib/cut.mjs)
const TITLE = VIEW.title || 'Hallway 360 viewer';
// paused-frame cache, one per export: the same frame number is a different picture in another run
const CACHE = join(appHome(), 'cache', 'stills', createHash('sha1').update(`${MASTER}|${MASTER ? statSync(MASTER).size : 0}${F0 ? `|${F0}` : ''}`).digest('hex').slice(0, 12));
mkdirSync(CACHE, { recursive: true });

// Standalone visits can be edited in place. Always read the current file.
const sendFile = (req, res, file, type) => streamFile(req, res, file, type, 'no-cache', false);

let job = null; // only the latest frame is decoded; another frame cancels it, the same frame asked again shares it
function still(req, res, f) {
  if (!MASTER) { res.writeHead(404); return res.end('8K export not found'); }
  const out = join(CACHE, `f_${f}.jpg`);
  if (existsSync(out)) return sendFile(req, res, out, 'image/jpeg');
  if (job && job.f !== f) { job.proc.kill(); job = null; }
  const me = job ??= decodeStill(f, out);
  me.waiting.set(res, req);
  res.on('close', () => {
    if (!me.waiting.delete(res) || me.waiting.size) return;
    me.proc.kill(); if (job === me) job = null;   // nobody waits for this frame any more
  });
}
function decodeStill(f, out) {
  const tmp = out + '.part.jpg', waiting = new Map();   // response -> its request
  const ss = Math.max(0, (f + F0 - 0.3) * FRAME_DUR).toFixed(4);
  const proc = spawn('ffmpeg', ['-v', 'error', '-y', '-ss', ss, '-i', MASTER, '-frames:v', '1',
    '-vf', turnPart(VIEW.masterParts, f + F0, MW) + 'scale=in_color_matrix=bt709:out_color_matrix=bt601:in_range=full:out_range=full,format=yuvj420p', '-q:v', '3', tmp], { windowsHide: true });
  const me = { f, proc, waiting };
  proc.stderr.resume();
  proc.on('error', e => console.log(`Full-size paused frames need ffmpeg: ${e.message}`));   // 'close' follows and answers
  proc.on('close', code => {
    if (job === me) job = null;
    const all = [...waiting]; waiting.clear();
    if (code !== 0 || !existsSync(tmp)) { for (const [res] of all) { res.writeHead(500); res.end('decode failed'); } return; }
    try { renameSync(tmp, out); } catch { /* another request finished first */ }
    prune(); for (const [res, req] of all) sendFile(req, res, existsSync(out) ? out : tmp, 'image/jpeg');
  });
  return me;
}
// floor-plan hover preview for sessions processed before data/thumbs existed: one 768 x 384 frame per second of the
// 4K video, made on demand (at most 2 ffmpeg at once) and kept in the stills cache
const VIDEO = (() => { const d = join(DATA, 'media'); if (!existsSync(d)) return null; const v = readdirSync(d).filter(n => /\.mp4$/i.test(n)).sort((a, b) => (b.includes('4k') ? 1 : 0) - (a.includes('4k') ? 1 : 0))[0]; return v ? join(d, v) : null; })();
const THUMB_KEY = VIDEO ? createHash('sha1').update(`${VIDEO}|${statSync(VIDEO).size}|${statSync(VIDEO).mtimeMs}`).digest('hex').slice(0, 8) : '';
const thumbJobs = new Map(); let thumbRunning = 0; const thumbQueue = [];
function thumb(req, res, s) {
  if (!VIDEO) { res.writeHead(404); return res.end('no video'); }
  const out = join(CACHE, `thumb_${THUMB_KEY}_${s}.jpg`);
  if (existsSync(out)) return sendFile(req, res, out, 'image/jpeg');
  let p = thumbJobs.get(s);
  if (!p) {
    if (thumbQueue.length >= 12) { res.writeHead(503); return res.end('Preview queue full'); }
    p = new Promise((resolve, reject) => {
      const go = () => {
        thumbRunning++; const tmp = out + '.part.jpg';
        const proc = spawn('ffmpeg', ['-v', 'error', '-y', '-ss', String(s), '-i', VIDEO, '-frames:v', '1', '-vf', 'scale=768:384', '-q:v', '5', tmp], { windowsHide: true });
        proc.stderr.resume();
        proc.once('error', reject);
        proc.on('close', code => {
          thumbRunning--; thumbJobs.delete(s); if (thumbQueue.length) thumbQueue.shift()();
          if (code !== 0 || !existsSync(tmp)) return reject(new Error('decode failed'));
          try { renameSync(tmp, out); } catch { } resolve(out);
        });
      };
      if (thumbRunning < 2) go(); else thumbQueue.push(go);
    });
    thumbJobs.set(s, p);
  }
  p.then(f => sendFile(req, res, f, 'image/jpeg'), e => { res.writeHead(500); res.end(String(e.message)); });
}
function prune() {
  const files = readdirSync(CACHE).filter(n => n.startsWith('f_') && n.endsWith('.jpg') && !n.includes('.part'))
    .map(n => ({ n, t: statSync(join(CACHE, n)).mtimeMs })).sort((a, b) => b.t - a.t);
  for (const { n } of files.slice(60)) try { unlinkSync(join(CACHE, n)); } catch { }
}

// ---- notes (annotations) : data/annotations.json + data/snapshots/<id>.jpg ----
const NOTES_DIR = arg('--notes-dir') || process.env.NOTES_DIR || join(DATA, 'data');
const NOTES = join(NOTES_DIR, 'annotations.json'), SNAPS = join(NOTES_DIR, 'snapshots');
mkdirSync(SNAPS, { recursive: true });
// ---- BIM compare: where the design model is (this session's own, else its floor's in the site folder) ----
function bimDir() {
  const own = join(DATA, 'data', 'bim');
  if (existsSync(join(own, 'model.json'))) return own;
  try {
    const s = JSON.parse(readFileSync(join(DATA, '..', 'session.json'), 'utf8'));
    if (s.site && s.floor) { const f = join(DATA, '..', '..', '..', 'sites', String(s.site), 'bim', String(s.floor)); if (existsSync(join(f, 'model.json'))) return f; }
  } catch { }
  return own;
}
// ---------- "‹ Site" (was "All runs"): this run's site in the site viewer () ----------
// The session's site and floor come from its session.json (the folder above the viewer). The site viewer is the
// pipeline's site-viewer/serve.mjs: found next to the template, at the path the pipeline wrote into viewer.json, or in
// the usual Robot360 folders. If one already runs for this site it is reused, else it is started (minimised
// window on Windows, like Open Site.cmd) with this session's data folder, and the browser is sent there.
function siteOf() {
  try { const s = JSON.parse(readFileSync(join(DATA, '..', 'session.json'), 'utf8')); return s.site ? { site: String(s.site), floor: s.floor ? String(s.floor) : '' } : null; } catch { return null; }
}
function siteServer() {
  const c = [join(ROOT, '..', 'site-viewer', 'serve.mjs')];

  return c.find(f => f && existsSync(f)) || null;
}
async function runningSite(site) {      // the port of this app's site viewer already showing this site (8370-8379), or 0.
  // Matched on app as well as site: the original app may serve a site with the same name (its ports are 8460-8479,
  // but a copy not yet updated still uses 8370).
  for (let p = 8370; p < 8380; p++) {
    try { const r = await fetch(`http://127.0.0.1:${p}/api/site`, { signal: AbortSignal.timeout(800) }); if (r.ok) { const j = await r.json(); if (j.app === APP && j.id === site) return p; } } catch { }
  }
  return 0;
}
async function openSite(req, res) {
  const S = siteOf(), page = (code, msg) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta charset="utf-8"><title>Site</title><body style="font:15px/1.5 system-ui,sans-serif;max-width:560px;margin:60px auto">${msg}<p><a href="/">Back to the 360 view</a></p>`); };
  if (!S) return page(404, '<h3>This run is not part of a site.</h3><p>Add "site" and "floor" to its session.json, then process it again.</p>');
  // "‹ Back to run" on the site page (): the viewer sends where it was (?back=<this page>#view=...); the site
  // page gets it with this run's id (its session folder), to offer the way back to the same moment and direction
  // The Robot360 bar (nav.js) also opens this run's Compare (?go=compare&x=&y=&az=: this spot) and Report (?go=report)
  // here, and its way back (bk, bl: which page, which run and moment) goes along.
  const Q = new URL(req.url, 'http://x').searchParams, q = new URLSearchParams(), back = Q.get('back'), run = basename(join(DATA, '..'));
  let path = '/';
  if (Q.get('go') === 'compare') { path = '/compare.html'; q.set('run', run); for (const k of ['x', 'y', 'az']) if (Number.isFinite(+Q.get(k)) && Q.get(k) !== null) q.set(k, Q.get(k)); }
  else if (Q.get('go') === 'report') path = `/report/${encodeURIComponent(run)}`;
  else { if (S.floor) q.set('floor', S.floor); q.set('run', run); }
  if (back) q.set('back', back);
  for (const k of ['bk', 'bl']) if (Q.get(k)) q.set(k, Q.get(k));
  const host = String(req.headers.host || '127.0.0.1').replace(/:\d+$/, ''), go = p => { res.writeHead(302, { Location: `http://${host}:${p}${path}${q.toString() ? '?' + q : ''}` }); res.end(); };
  let p = await runningSite(S.site); if (p) return go(p);
  const srv = siteServer();
  if (!srv) return page(404, `<h3>The site viewer is not on this computer.</h3><p>Open <b>Open Site.cmd</b> in the Robot360 folder (site <b>${S.site.replace(/[<&]/g, '')}</b>).</p>`);
  const dataRoot = join(DATA, '..', '..', '..'), env = { ...process.env };
  if (existsSync(join(dataRoot, 'sessions'))) env.R360_PROJECT = dataRoot;     // the data folder this run was opened from
  const args = [srv, '--site', S.site, '--no-build', ...(HOST === '127.0.0.1' ? ['--local-only'] : [])];
  if (process.platform === 'win32') spawn('cmd', ['/c', 'start', 'Robot360 - site viewer', '/min', process.execPath, ...args], { env, detached: true, stdio: 'ignore', windowsHide: true }).unref();
  else spawn(process.execPath, args, { env, detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 40 && !p; i++) { await new Promise(r => setTimeout(r, 750)); p = await runningSite(S.site); }
  return p ? go(p) : page(504, '<h3>The site viewer did not start.</h3><p>Open <b>Open Site.cmd</b> in the Robot360 folder instead.</p>');
}

// ---------- Feedback (): <data folder>/feedback ----------
// The data folder: the one this session sits in (<data>/sessions/<run>/viewer), else the pipeline's (template preview
// of a session elsewhere, R360_PROJECT), else none (a viewer copied out on its own: nothing is saved, the page says so)
const FEEDBACK = await (async () => {
  const up = join(DATA, '..', '..', '..');
  if (existsSync(join(up, 'sessions')) && existsSync(join(DATA, '..', 'session.json'))) return feedbackDir(up);
  const paths = join(ROOT, '..', 'lib', 'paths.mjs');
  if (existsSync(paths)) { const P = await import(pathToFileURL(paths).href); if (P.DATA_SOURCE !== 'none' && P.DATA_SOURCE !== 'choose') return feedbackDir(P.DATA_ROOT); }
  return process.env.R360_FEEDBACK || null;
})();
const CODE = codeVersion(VIEW.pipeline && existsSync(VIEW.pipeline) ? VIEW.pipeline : ROOT);
const feedbackServer = () => ({ app: '360 viewer', session: (() => { try { return basename(dirname(DATA)); } catch { return ''; } })(), viewer: DATA, code: CODE, template: ROOT });

const notesOnDisk = () => existsSync(NOTES) ? JSON.parse(readFileSync(NOTES, 'utf8')) : null;
function writeNotes(doc) {   // the previous version is kept as .bak.json
  if (existsSync(NOTES)) writeFileSync(NOTES.replace(/\.json$/, '.bak.json'), readFileSync(NOTES));
  const tmp = NOTES + '.tmp'; writeFileSync(tmp, JSON.stringify(doc, null, 1)); renameSync(tmp, NOTES);
}
const dropPicture = id => { if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) rmSync(join(SNAPS, id + '.jpg'), { force: true }); };
async function notesApi(req, res, url) {
  try {

    if (await feedbackApi(req, res, url, { dir: FEEDBACK, server: feedbackServer })) return;
    if (url.pathname === '/api/notes' && req.method === 'GET') {
      if (!existsSync(NOTES)) return json(res, 200, { version: 1, items: [] });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return createReadStream(NOTES).pipe(res);
    }
    if (url.pathname === '/api/notes' && req.method === 'PUT') {
      const body = await readBody(req, 20e6); const data = JSON.parse(body.toString('utf8'));
      if (!data || !Array.isArray(data.items)) return json(res, 400, { error: 'expected {items: [...]}' });
      const merged = mergeNotes(notesOnDisk(), data);
      writeNotes(merged.doc); merged.removed.forEach(dropPicture);
      return json(res, 200, { ok: true, count: data.items.length, removed: merged.removed, kept: merged.kept, lost: merged.lost, replaced: merged.replaced, ...(data.edited ? { notes: merged.doc } : {}) });
    }
    const nc = /^\/api\/notes\/([A-Za-z0-9_-]{1,64})\/comment$/.exec(url.pathname);
    if (nc && req.method === 'POST') {
      const data = JSON.parse((await readBody(req, 1e5)).toString('utf8') || '{}');
      const by = String(data.by || '').trim(), text = String(data.text || '').trim();
      if (!by) return json(res, 400, { error: 'type your name (it is never filled in for you)' });
      if (!text) return json(res, 400, { error: 'write a comment first' });
      if (!existsSync(NOTES)) return json(res, 404, { error: 'no such note' });
      const doc = JSON.parse(readFileSync(NOTES, 'utf8'));
      const it = Array.isArray(doc.items) ? doc.items.find(x => x.id === nc[1]) : null;
      if (!it) return json(res, 404, { error: 'no such note' });
      const own = /^c[a-z0-9]{8,40}$/.test(data.id || '') ? data.id : null, had = own && (it.comments || []).find(c => c.id === own);
      if (had) return json(res, 200, { ok: true, comment: had, item: it });   // sent again after a lost answer
      const at = new Date().toISOString();
      const comment = { id: own || 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at, by: by.slice(0, 80), text: text.slice(0, 2000) };
      (it.comments = Array.isArray(it.comments) ? it.comments : []).push(comment);
      it.updated = at; doc.updated = at;
      writeNotes(doc);
      return json(res, 200, { ok: true, comment, item: it });
    }
    if (url.pathname === '/api/measurements' || url.pathname === '/api/rooms') {   // same file handling as the notes: previous version kept as .bak.json
      const F = join(NOTES_DIR, url.pathname === '/api/rooms' ? 'rooms.json' : 'measurements.json');
      const etag = () => '"' + createHash('sha256').update(existsSync(F) ? readFileSync(F) : '').digest('hex') + '"';
      if (req.method === 'GET') { res.setHeader('ETag', etag()); return existsSync(F) ? (res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }), createReadStream(F).pipe(res)) : json(res, 200, { version: 1, items: [] }); }
      if (req.method === 'PUT') {
        const data = JSON.parse((await readBody(req, 5e6)).toString('utf8'));
        if (!data || !Array.isArray(data.items)) return json(res, 400, { error: 'expected {items: [...]}' });
        if (req.headers['if-match'] && req.headers['if-match'] !== etag()) return json(res, 412, { error: 'Changed in another tab.' });
        if (existsSync(F)) writeFileSync(F.replace(/\.json$/, '.bak.json'), readFileSync(F));
        const tmp = F + '.tmp'; writeFileSync(tmp, JSON.stringify(data, null, 1)); renameSync(tmp, F);
        res.setHeader('ETag', etag());
        return json(res, 200, { ok: true, count: data.items.length });
      }
    }
    if (url.pathname === '/api/camera') {   // camera height set by hand in the viewer (Display menu): data/camera.json
      const F = join(NOTES_DIR, 'camera.json');
      if (req.method === 'GET') return existsSync(F) ? (res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }), createReadStream(F).pipe(res)) : json(res, 200, {});
      if (req.method === 'PUT') {
        const data = JSON.parse((await readBody(req, 1e4)).toString('utf8')), h = data && data.height_m;
        if (h !== null && !(Number.isFinite(h) && h >= 0.2 && h <= 3)) return json(res, 400, { error: 'height_m: metres (0.2 - 3) or null' });
        if (h === null) { try { unlinkSync(F); } catch { } return json(res, 200, { ok: true, height_m: null }); }   // back to the pipeline's fit
        const tmp = F + '.tmp'; writeFileSync(tmp, JSON.stringify({ version: 1, height_m: h, fitted_m: Number.isFinite(data.fitted_m) ? data.fitted_m : null, set: new Date().toISOString() }, null, 1)); renameSync(tmp, F);
        return json(res, 200, { ok: true, height_m: h });
      }
    }
    const b = /^\/api\/bim\/(align|measurements)$/.exec(url.pathname);
    if (b) {   // the model's placement on the map, design measurements: next to the model (shared by the floor's runs)
      const dir = bimDir(), F = join(dir, b[1] + '.json');
      if (req.method === 'GET') return existsSync(F) ? (res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }), createReadStream(F).pipe(res)) : json(res, 200, b[1] === 'align' ? {} : { version: 1, items: [] });
      if (req.method === 'PUT') {
        const data = JSON.parse((await readBody(req, 5e6)).toString('utf8'));
        if (b[1] === 'align' ? !(data && Number.isFinite(data.theta) && Number.isFinite(data.tx) && Number.isFinite(data.ty) && Number.isFinite(data.tz)) : !(data && Array.isArray(data.items))) return json(res, 400, { error: 'bad ' + b[1] });
        if (!existsSync(join(dir, 'model.json'))) return json(res, 404, { error: 'no design model here' });
        if (existsSync(F)) writeFileSync(F.replace(/\.json$/, '.bak.json'), readFileSync(F));
        const tmp = F + '.tmp'; writeFileSync(tmp, JSON.stringify(data, null, 1)); renameSync(tmp, F);
        return json(res, 200, { ok: true });
      }
    }

    if (url.pathname === '/api/site-link' && req.method === 'GET') {   // "‹ Site" shows only when this can open

      const S = siteOf(); return json(res, 200, S && (siteServer() || await runningSite(S.site)) ? S : {});
    }
    const m = /^\/api\/snapshot\/([A-Za-z0-9_-]{1,64})\.jpg$/.exec(url.pathname);
    if (m && req.method === 'PUT') { const body = await readBody(req, 8e6); writeFileSync(join(SNAPS, m[1] + '.jpg'), body); return json(res, 200, { ok: true }); }
    if (m && req.method === 'DELETE') {   // the picture stays as long as its note does
      const kept = (notesOnDisk()?.items || []).some(n => n && n.id === m[1]);
      if (!kept) dropPicture(m[1]);
      return json(res, 200, { ok: true, kept });
    }
    return json(res, 404, { error: 'unknown api' });
  } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
}

const server = http.createServer((req, res) => {
  const origin = 'http://127.0.0.1:' + port;
  if (req.headers['x-robot360-outside'] || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin) || (req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))) {
    res.writeHead(403); res.end(); return;
  }
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/')) return notesApi(req, res, url);
  const snap = /^\/data\/snapshots\/([A-Za-z0-9_-]{1,64}\.jpg)$/.exec(url.pathname);
  if (snap) return sendFile(req, res, join(SNAPS, snap[1]), 'image/jpeg');
  if (url.pathname === '/still/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ available: !!MASTER, width: MW, height: MH }));
  }
  if (url.pathname === '/viewer/id') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify({ app: APP, root: ROOT, data: DATA, title: TITLE }));
  }
  if (url.pathname === '/site') return openSite(req, res);
  if (url.pathname === '/thumb') return thumb(req, res, Math.max(0, Number(url.searchParams.get('s')) || 0));
  if (url.pathname === '/still') {
    const f = Math.max(0, Math.floor(Number(url.searchParams.get('f')) || 0));
    return still(req, res, f);
  }
  const rel = normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)).replace(/^[\\/]+/, '');
  const preview = previewFile(DATA, rel);
  if (preview) return sendFile(req, res, preview);
  const bm = /^data[\\/]bim[\\/](model\.json|model\.bin)$/.exec(rel);
  if (bm) return sendFile(req, res, join(bimDir(), bm[1]));
  const base = /^(data|media)[\\/]/.test(rel) ? DATA : ROOT;   // page files from here, recordings from the session
  const file = join(base, rel);
  if (!file.startsWith(base + sep)) { res.writeHead(403); return res.end(); }
  sendFile(req, res, file);
});
const openUrl = url => { if (process.argv.includes('--open')) spawn('cmd', ['/c', 'start', '', url], { windowsHide: true, detached: true }).unref(); };
let port = PORT;
server.on('error', async err => {
  if (err.code !== 'EADDRINUSE') throw err;
  const url = `http://127.0.0.1:${port}/`;
  let same = false; try { const r = await fetch(url + 'viewer/id'); if (r.ok) { const j = await r.json(); same = j.app === APP && j.root === ROOT && (j.data || j.root) === DATA; } } catch { }
  if (same) { console.log(`This viewer is already running at ${url} - opening it.`); openUrl(url); setTimeout(() => process.exit(0), 1500); return; }
  if (port >= PORT + 9) { console.log(`Ports ${PORT}-${port} are all in use - close another viewer and try again.`); setTimeout(() => process.exit(1), 4000); return; }
  port++; server.listen(port, HOST);   // another session's viewer has this port: use the next one
});
server.on('listening', () => {
  const url = `http://127.0.0.1:${port}/`;
  if (PREVIEW) console.log(`Template preview with the data of ${PREVIEW}`);
  if (PREVIEW === undefined) console.log('This is the viewer template and there is no processed session to preview yet - run "Process Session" first.');
  console.log(`${TITLE}: ${url}`);

  console.log(FEEDBACK ? `Feedback goes to ${FEEDBACK}` : 'Feedback: no data folder here, so the Feedback button cannot save');
  console.log(MASTER ? `Full-size paused frames from: ${MASTER}` : `Export ${NAME} not found - paused frames will use the 4K video`);
  console.log('Close this window to stop the viewer.');
  openUrl(url);
});
server.listen(port, HOST);
