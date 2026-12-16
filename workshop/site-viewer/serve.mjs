// Site viewer: every run of a site, by floor and start time, compared at its stops, with issues that persist
// across runs and a printable report per run (project notes).
//   node app.mjs serve [--site NAME] [--port N] [--open] on this PC only.
//   /                       site page (site.html)            /compare.html  two runs side by side (or reveal), both can play
//   /run/<run>/             that run's 360 viewer (the viewer template, with the session's data and media; its notes
//                           are the site's issues, see lib/site.mjs notesForRun / applyNotesFromRun)
//   /report/<run>           printable run report             /thumb/<run>/<frame>.jpg  small still for contact sheets
//   /api/site, /api/track?run=, /api/issues, /api/issues/<id>/observe|close|reopen, /api/stop-name, /api/floor-name, /api/build
//   /api/feedback           the Feedback button on every page (viewer-template/feedback.js): <data folder>/feedback

// Originals stay in each session. Optional small videos live in the host PC's cache.
import { mobilePath } from '../lib/mobile-video.mjs';
import { command } from '../../core/media.mjs';
import { saveStops } from './stops.mjs';
import { controller } from '../capture/controller.mjs';
import { sharing } from './sharing.mjs';
import { station, connection } from './station.mjs';
import { validName } from '../../core/inspections.mjs';
import { pipeline } from 'node:stream';
import http from 'node:http';
import { createReadStream, statSync, existsSync, mkdirSync, readdirSync, unlinkSync, renameSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, extname, normalize, dirname, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { SESSIONS, SITES, DATA_ROOT, selectedSite, shared, workspaceMissing } from '../lib/paths.mjs';

import { previewFile } from '../viewer-template/preview.mjs';
import { fitReport } from '../lib/qa.mjs';
import { feedbackApi, feedbackDir, codeVersion, APP, appHome } from '../viewer-template/feedback-store.mjs';

import { buildSite, listSites, loadIssues, readTour, stillSource, notesForRun, applyNotesFromRun, observe, closeIssue, reopenIssue, addComment,
  issueSummary, issueInRun, renderReport, writeJsonAtomic, nearestFrame, camAt, applyCameraHeight, SAME_SPOT_M } from '../lib/site.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), TEMPLATE = join(HERE, '..', 'viewer-template');
const arg = n => { const i = process.argv.indexOf(n), v = i > 0 ? process.argv[i + 1] : undefined; return v && !v.startsWith('--') ? v : undefined; };
const sites = workspaceMissing() ? [] : listSites(SESSIONS, SITES);
let SITE = arg('--site') || process.env.R360_SITE || selectedSite || connection?.site || (sites.length === 1 ? sites[0] : null);
if (SITE && !validName(SITE)) throw new Error('Invalid site name.');
let SDIR = SITE ? join(SITES, SITE) : SITES;
const PORT = Number(arg('--port') || process.env.PORT || 8370);
const HOST = '127.0.0.1';

// ---------------------------------------------------------------- state
let site = null, runs = new Map(), indexTime = 0;   // run id -> { R, dir, viewer, T, src }
function load(build = true) {
  if (!SITE) return;
  const previous = site, previousRuns = runs;
  try {
  const index=join(SDIR,'site.json');
  if(!build && shared && !existsSync(index))return;
  const version=existsSync(index)?statSync(index).mtimeMs:0;
  if (build || !existsSync(index)) site = buildSite(SITE, { sessionsDir: SESSIONS, sitesDir: SITES });
  else site = JSON.parse(readFileSync(join(SDIR, 'site.json'), 'utf8'));
  runs = new Map();
  for (const R of site.runs) {
    if (!validName(R.id)) throw new Error('Invalid run id.');
    const dir = join(SESSIONS, R.id);
    const viewer = join(dir, 'viewer'), T = readTour(viewer);
    if (!T) throw new Error('Missing track for ' + R.id);
    let vj = {}; try { vj = JSON.parse(readFileSync(join(viewer, 'data', 'viewer.json'), 'utf8')); } catch { }
    const src = stillSource(viewer, vj, T);
    for (const path of [src.master, src.video]) if (path && !path.startsWith(dir + sep)) throw new Error('Expected video inside the run.');
    runs.set(R.id, { R, dir, viewer, T, vj, src });
  }
  indexTime=version;
  } catch (error) { site = previous; runs = previousRuns; throw error; }
}
try {if(!workspaceMissing())load(false)} catch(e) {if(!shared)throw e; console.warn('Waiting for site data:',e.message)}
const wizard = station(SITE,load);

let issuesFile = join(SDIR, 'issues.json'), SNAPS = join(SDIR, 'snapshots');
if (!shared) mkdirSync(SITE ? SNAPS : SITES, { recursive: true });
let saving = Promise.resolve();
function withIssues(fn) {   // one change at a time; atomic write with the previous version kept as issues.bak.json
  const p = saving.then(() => { const doc = loadIssues(SDIR); const out = fn(doc); writeJsonAtomic(issuesFile, doc, { backup: true }); return out; });
  saving = p.catch(() => { }); return p;
}
function saveSite() { writeJsonAtomic(join(SDIR, 'site.json'), site); }

// ---------------------------------------------------------------- http helpers
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.bin': 'application/octet-stream', '.las': 'application/vnd.las' };
function sendFile(req, res, file, type, cacheControl) {
  let entry; try { entry = statSync(file); if (!entry.isFile()) throw new Error(); } catch { res.writeHead(404); return res.end('not found'); }
  const size = entry.size;
  const etag = `"${size.toString(36)}-${Math.trunc(entry.mtimeMs).toString(36)}"`;
  const headers = { 'Content-Type': type || TYPES[extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'ETag': etag, 'Cache-Control': cacheControl || 'no-cache' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : size - Number(m[2]), end = m[1] && m[2] ? Number(m[2]) : size - 1;
    if (start < 0) start = 0; if (end >= size) end = size - 1;
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return pipeline(createReadStream(file, { start, end }), res, () => {});
  }
  if (req.headers['if-none-match'] === etag && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(304, headers);
    return res.end();
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  pipeline(createReadStream(file), res, () => {});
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
const CACHE = join(appHome(), 'cache', 'stills', 'site_' + createHash('sha1').update(SDIR).digest('hex').slice(0, 10));
mkdirSync(CACHE, { recursive: true });
const jobs = new Map(); let running = 0; const queue = [];
function extract(run, f, w, preferVideo = false) {   // -> Promise<file>; at most 2 ffmpeg at a time, the same request shared
  const r = runs.get(run), src = (preferVideo && r.src.video) || r.src.master || r.src.video;
  if (!src) return Promise.reject(new Error('no export or video for ' + run));
  const F0 = src === r.src.master ? (r.vj.masterFrame0 || 0) : 0;   // a run cut to its route: viewer frame f = export frame f + F0
  if (w && (!Number.isSafeInteger(w) || w < 1 || w > 7680)) return Promise.reject(new Error('Invalid still width'));
  const key = `${createHash('sha1').update(`${src}|${statSync(src).size}|${statSync(src).mtimeMs}`).digest('hex').slice(0, 10)}_${f + F0}_${w || 'full'}`, out = join(CACHE, key + '.jpg');
  if (existsSync(out)) return Promise.resolve(out);
  if (jobs.has(key)) return jobs.get(key);
  if (queue.length >= 12) return Promise.reject(new Error('Still queue full. Try again.'));
  const fps = src === r.src.video ? r.T.fps : (r.vj.fps || r.T.fps), ss = Math.max(0, (f + F0 - 0.3) / fps).toFixed(4);
  const vf = (w ? `scale=${w}:-2,` : '') + 'scale=in_color_matrix=bt709:out_color_matrix=bt601:in_range=full:out_range=full,format=yuvj420p';
  const p = new Promise((resolve, reject) => {
    const go = () => {
      running++; const tmp = out + '.part.jpg';
      const proc = spawn('ffmpeg', ['-v', 'error', '-y', '-ss', ss, '-i', src, '-frames:v', '1', '-vf', vf, '-q:v', w ? '5' : '3', tmp], { windowsHide: true });
      proc.stderr.resume();
      proc.once('error', reject);
      proc.on('close', code => {
        running--; jobs.delete(key); if (queue.length) queue.shift()();
        if (code !== 0 || !existsSync(tmp)) return reject(new Error('decode failed'));
        try { renameSync(tmp, out); prune(); resolve(out); } catch (e) { reject(e); }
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
function alignmentOf({R,T}) {
  const grid = T.map || {};
  const mapId = T.cloudInfo?.map || T.mapId || R.map;
  return mapId ? JSON.stringify([mapId,grid.res,grid.origin,grid.w,grid.h]) : 'unknown:'+R.id;
}
function evidence({src,T,vj,viewer,R}) {
  const file = join(viewer, 'data', 'measurements.json');
  const measurements = existsSync(file) ? JSON.parse(readFileSync(file,'utf8')) : {items:[]};
  const scale = measurements.calib?.on && Number.isFinite(measurements.calib.scale) ? measurements.calib.scale : 1;
  const lengths = measurements.items.filter(m => [m.a,m.b].every(p=>Array.isArray(p) && p.length===3 && p.every(Number.isFinite))).map(m => ({
    num: m.num, label: m.label, frame: m.frame, length: (Math.hypot(...m.a.map((x,i)=>x-m.b[i]))*scale).toFixed(2),
    error: Number.isFinite(m.ea) && Number.isFinite(m.eb) ? Math.round(100*Math.max(T.cloudInfo?.grid || 0.03,Math.hypot(m.ea,m.eb))) : null
  }));
  const alignment = alignmentOf({R,T});
  return {alignment, still: src.master ? (vj.width ? Math.round(vj.width/960)+'K export' : 'export') : src.video ? 'video' : null,
    masterWidth:src.master ? vj.width || null : null, hasMaster:!!src.master,
    previews: T.thumbs?.dir === 'data/thumbs' ? { fps: T.thumbs.fps || 1, n: T.thumbs.n } : null, lengths, mapSource:T.cloudInfo?.map, mapped:T.cloudInfo?.mapped,
    hasCloud: !!T.cloud && existsSync(join(viewer,'data/cloud.bin')), las:existsSync(join(viewer,'data/cloud_full.las')),
    cut: T.cut, front:!!T.controller && existsSync(join(viewer,T.controller)), rear:!!T.rear && existsSync(join(viewer,T.rear)) };
}
function siteView() {
  const doc = loadIssues(SDIR);
  return { ...site, app: APP, categories: doc.categories,
    runs: site.runs.map(R => ({ ...R, stops: R.stops.map(q => ({ ...q, K: +camAt(runs.get(R.id).T, q.frame).K.toFixed(2) })), issues: issueSummary(site, doc.items, R), video: runs.get(R.id).T.video, fps: runs.get(R.id).T.fps,
      frames: runs.get(R.id).T.frames, ...evidence(runs.get(R.id)), camera: runs.get(R.id).T.camera || null })),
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
const share = sharing(handle,'Robot360')
// The processor and the other Drive client can publish a new site while Wizard is open.
function syncSite(){
  if (!SITE && existsSync(SITES)){
    const found = readdirSync(SITES).filter(id=>validName(id)&&existsSync(join(SITES,id,'site.json')))
    if(found.length===1){
      SITE=found[0]; SDIR=join(SITES,SITE)
      issuesFile=join(SDIR,'issues.json');SNAPS=join(SDIR,'snapshots')
    }
  }
  if(!SITE)return
  const file=join(SDIR,'site.json')
  if(existsSync(file)&& (!site || statSync(file).mtimeMs!==indexTime))load(false)
}
function visits(){
  try{syncSite()}catch{ /* keep the last readable visits while Drive syncs */ }
  return (site?.runs || []).map(r=>{
    const peers=site.runs.filter(q=>q.id!==r.id && q.floor===r.floor && q.route===r.route && alignmentOf(runs.get(r.id))===alignmentOf(runs.get(q.id)))
    const stop=r.stops.find(q=>peers.some(p=>p.stops.some(x=>x.n===q.n)))||r.stops[0]
    const compare=peers.length?'/compare.html?run='+encodeURIComponent(r.id)+(stop?'&stop='+stop.n:''):null
    return {id:r.id,floor:r.floor,compare}
  })
}
const capture=controller({
  visits,
  active:()=>wizard.running()?'A workspace operation is in progress':Array.from(runs.values()).some(r=>r.savingStops)?'Saving stop pictures':null,
  shutdown:async code=>{await share.close();server.close();process.exit(code)},
  reload:()=>load(false),
  openResult({session,what}){
    if(!validName(session))throw new Error('Choose a session first.')
    if(what==='viewerFolder'){
      const dir=join(SESSIONS,session,'viewer')
      if(!existsSync(dir))throw new Error('Process the session first.')
      spawn('explorer.exe',[dir],{windowsHide:true,stdio:'ignore'}).on('error',()=>{}).unref()
      return {ok:true}
    }
    syncSite()
    if(!runs.has(session)&&!shared)load(true)
    if(!runs.has(session))throw new Error('Wait for this session to finish processing and syncing. Open its site and refresh runs.')
    const path='/run/'+encodeURIComponent(session)+'/'
    const url=what==='report'?path+'session/qa/report.html':what==='site'?'/?run='+encodeURIComponent(session)+'&floor='+encodeURIComponent(runs.get(session).R.floor):path
    return {ok:true,url}
  }
})
async function api(req, res, url, visitor) {
  const p = url.pathname, M = req.method;

  if (await feedbackApi(req, res, url, { dir: FEEDBACK, server: () => ({ app: 'site viewer', site: SITE, code: CODE }) })) return;
  if(p.startsWith('/api/capture/')){
    if(visitor || M!=='POST' || !req.headers.origin || req.headers['x-robot360-action']!=='capture') return json(res,403,{error:'Open Wizard on the host computer.'})
    try{return json(res,200,await capture.invoke(p.slice('/api/capture/'.length),await bodyJson(req)))}
    catch(e){return json(res,400,{ok:false,error:e.message})}
  }
  if(p==='/api/share'||p==='/api/outside'){
    if(visitor)return json(res,200,{visitor:'outside',edit:visitor.edit,urls:[],lan:false})
    const outside=p==='/api/outside'
    if(M==='GET')return json(res,200,outside?share.status().outside:share.status())
    if(M!=='POST'|| !req.headers.origin || !req.headers['content-type']?.startsWith('application/json'))return json(res,403,{error:'Use Share on the host computer.'})
    const body=await bodyJson(req)
    if(body.action!=='stop' && workspaceMissing())return json(res,503,{error:'Reconnect the shared folder before sharing.'})
    try{return json(res,200,outside?await share.outside(body):await share.phone(body.action))}
    catch(e){return json(res,400,{error:e.message})}
  }
  if (p === '/api/station' && M === 'GET') return json(res, 200, await wizard.status());
  if (p === '/api/station' && M === 'POST') {
    if(capture.blocked())return json(res,409,{error:capture.blocked()});
    try { return json(res, 202, wizard.start(await bodyJson(req))); }
    catch(e) { return json(res, 409, {error:e.message}); }
  }
  if (p==='/api/site' && M==='GET' && !visitor)syncSite()
  if (!site) return json(res, 404, {error:'Connect a site in Wizard.'});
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
    return json(res, 200, { run: r.R.id, fps: T.fps, frames: T.frames, rows: T.rows, dyaw: cam.dyaw || 0, mobile: mobileVideo(r) ? `run/${r.R.id}/media/pano_mobile.mp4` : null, video: T.video ? `run/${r.R.id}/${T.video}` : null });
  }
  // same spot in other runs: nearest frame within 0.5 m of a map position (or a stop's frame)
  if (p === '/api/spot' && M === 'GET') {
    const x = +url.searchParams.get('x'), y = +url.searchParams.get('y'), floor = url.searchParams.get('floor'), max = +url.searchParams.get('max') || SAME_SPOT_M;
    return json(res, 200, { items: site.runs.filter(R => R.floor === floor).map(R => { const T = runs.get(R.id).T, nf = nearestFrame(T, x, y, max); return { run: R.id, frame: nf.frame, dist: nf.dist, K: nf.frame >= 0 ? +camAt(T, nf.frame).K.toFixed(2) : null, heading: nf.frame >= 0 ? T.rows[4 * nf.frame + 2] / 10 : null }; }) });
  }
  return json(res, 404, { error: 'unknown api' });
}

// ---------------------------------------------------------------- a run's 360 viewer
function mobileVideo(r) {
  if (r.T.video !== 'media/pano_4k.mp4') return null;
  const file = mobilePath(appHome(), join(r.viewer, r.T.video));
  return file && existsSync(file) ? file : null;
}
const RUN_PANEL = '<link rel="stylesheet" href="/site.css"><script src="/_tpl/reveal.js"></script><script src="/run-panel.js"></script>';
async function runRoute(req, res, url, id, rest) {
  const r = runs.get(id); if (!r) { res.writeHead(404); return res.end('unknown run'); }
  if (rest === '' || rest === 'index.html') {
    // Resolve date links against this run's actual stops before the first media request.
    // Only emit numbers and known local paths in the inline script.
    const opening = {
      mobile: mobileVideo(r) ? 'media/pano_mobile.mp4' : null,
      video: r.T.video === 'media/pano_4k.mp4' ? r.T.video : null,
      thumbs: r.T.thumbs?.dir === 'data/thumbs',
      stops: r.R.stops.map(q => [Number(q.x), Number(q.y), Number(q.frame)]),
    };
    const page = readFileSync(join(TEMPLATE, 'index.html'), 'utf8')
      .replace('/* site opening */ null', () => JSON.stringify(opening))
      .replace(/<script src="([a-z0-9_-]+\.js)"><\/script>/g, '<script src="/_tpl/$1"></script>')
      .replace(/<link rel="stylesheet" href="([a-z0-9_-]+\.css)">/g, '<link rel="stylesheet" href="/_tpl/$1">')
      .replace('</body>', RUN_PANEL + '\n</body>');
    return html(res, 200, page);
  }
  if (rest === 'media/pano_mobile.mp4') {
    const file = mobileVideo(r);
    if (!file) return json(res, 404, { error: 'Mobile copy unavailable' });
    return sendFile(req, res, file, 'video/mp4', 'private, max-age=300, must-revalidate');
  }
  if (rest === 'api/stops' && req.method === 'POST') {
    if (!r.savingStops) r.savingStops = saveStops(site,r,extract).finally(()=>{r.savingStops=null;});
    return json(res,200,await r.savingStops);
  }
  if (rest === 'api/timing' && req.method === 'GET') {
    if(!r.src.video)return json(res,404,{error:'Panorama missing.'});
    if(!r.timing)r.timing=command('ffprobe',['-v','error','-protocol_whitelist','file','-f','mov','-select_streams','v:0','-show_entries','stream=nb_frames,start_time','-of','json',r.src.video],AbortSignal.timeout(10000),undefined)
      .then(text=>{
        const stream=JSON.parse(text).streams[0];
        const encoded=Number(stream.nb_frames), start=Number(stream.start_time);
        return {encoded,start,track:r.T.frames,expected:r.T.cut ? r.T.cut.c1-r.T.cut.c0 : r.T.frames,
          consistent:encoded===r.T.frames && Math.abs(start)*r.T.fps<0.5 && (!r.T.cut || r.T.cut.c1-r.T.cut.c0===encoded)};
      }).catch(e=>{r.timing=null;throw e;});
    return json(res,200,await r.timing);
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
    const etag = () => '"' + createHash('sha256').update(existsSync(F) ? readFileSync(F) : '').digest('hex') + '"';
    if (req.method === 'GET') {
      res.setHeader('ETag',etag());
      return existsSync(F) ? sendFile(req, res, F, 'application/json') : json(res, 200, { version: 1, items: [] });
    }
    if (req.method === 'PUT') {
      const data = await bodyJson(req); if (!data || !Array.isArray(data.items)) return json(res, 400, { error: 'expected {items: [...]}' });
      if (req.headers['if-match'] && req.headers['if-match'] !== etag()) return json(res,412,{error:'Measurements changed in another tab.'});
      writeJsonAtomic(F, data, { backup: true });
      res.setHeader('ETag',etag());
      return json(res, 200, { ok: true, count: data.items.length });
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
      if (r.T) { applyCameraHeight(r.T, r.viewer); r.trackBody = r.trackEtag = null; }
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
  if (rest === 'thumb') {
    const s = Math.max(0, Number(url.searchParams.get('s')) || 0);
    const f = Math.min(r.T.frames - 1, Math.round(s * r.T.fps));
    if (r.T.thumbs && !url.searchParams.has('decode')) {
      const k = Math.min(r.T.thumbs.n - 1, Math.round(s * (r.T.thumbs.fps || 1)));
      const file = previewFile(r.viewer, 'data/thumbs/' + String(k).padStart(5, '0') + '.jpg');
      if (file) return sendFile(req, res, file, undefined, 'private, max-age=300, must-revalidate');
    }
    try { return sendFile(req, res, await extract(id, f, 768, true), 'image/jpeg', 'private, max-age=3600'); } catch (e) { if (res.headersSent || res.destroyed) return res.destroy(); res.writeHead(500); return res.end(String(e.message)); }
  }
  const preview = previewFile(r.viewer, rest);
  if (preview) return sendFile(req, res, preview, undefined, 'private, max-age=300, must-revalidate');
  let m = /^api\/snapshot\/([A-Za-z0-9_-]{1,64})\.jpg$/.exec(rest);
  if (m && req.method === 'PUT') { mkdirSync(SNAPS,{recursive:true}); writeFileSync(join(SNAPS, m[1] + '.jpg'), await readBody(req, 8e6)); return json(res, 200, { ok: true }); }
  if (m && req.method === 'DELETE') { try { unlinkSync(join(SNAPS, m[1] + '.jpg')); } catch { } return json(res, 200, { ok: true }); }
  m = /^data\/snapshots\/([A-Za-z0-9_-]{1,64}\.jpg)$/.exec(rest);
  if (m) return sendFile(req, res, snapFile(r, m[1]), 'image/jpeg');
  if (rest === 'still/info') return json(res, 200, { available: !!r.src.master, width: r.vj.width || 7680, height: r.vj.height || 3840 });
  if (rest === 'still') {
    const f = Math.max(0, Math.min(r.T.frames - 1, Math.floor(Number(url.searchParams.get('f')) || 0)));
    try { return sendFile(req, res, await extract(id, f, url.searchParams.get('w') ? Math.min(7680, +url.searchParams.get('w')) : 0), 'image/jpeg', 'private, max-age=3600'); }
    catch (e) { if (res.headersSent || res.destroyed) return res.destroy(); res.writeHead(500); return res.end(String(e.message)); }
  }
  if (rest === 'viewer/id') return json(res, 200, { app: APP, root: SDIR, title: r.T.title });
  if (rest === 'data/track.js') {
    if (!r.trackBody) {
      r.trackBody = 'window.TOUR = ' + JSON.stringify(r.T) + ';';
      r.trackEtag = '"' + createHash('sha1').update(r.trackBody).digest('hex').slice(0, 16) + '"';
    }
    const headers = { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'ETag': r.trackEtag };
    if (req.headers['if-none-match'] === r.trackEtag && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(304, headers); return res.end();
    }
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : r.trackBody);
  }
  if (/^(data|media)\/.*\.(?:html?|m?js|svg)$/i.test(rest)) return json(res,403,{error:'Unsupported data file.'});
  if (/^(data|media)\//.test(rest)) { const f = inside(r.viewer, rest); if (!f) { res.writeHead(403); return res.end(); } return sendFile(req, res, f, undefined, rest.startsWith('media/') ? 'private, max-age=300, must-revalidate' : undefined); }
  // The QA report: no scripts, no forms, pictures only from its own qa folder. Not 'sandbox': that gives the page a
  // null origin, so this server and the browser refused every picture as cross-site (broken pictures since 13 Dec).
  // Reports written before 14 Dec get the newer column layout as they are served (fitReport).
  if (rest.startsWith('session/qa/')) {
    res.setHeader('Content-Security-Policy',"default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
    const f = inside(join(r.dir, 'qa'), rest.slice(11)); if (!f) { res.writeHead(403); return res.end(); }
    if (/\.html?$/i.test(f)) { let page; try { page = await readFile(f, 'utf8'); } catch { res.writeHead(404); return res.end('not found'); } return html(res, 200, fitReport(page)); }
    return sendFile(req, res, f);
  }
  const f = inside(TEMPLATE, rest); if (!f || !/\.(js|css|png|svg)$/.test(f)) { res.writeHead(404); return res.end('not found'); }
  return sendFile(req, res, f);
}

// An issue picture: the site's copy, else the one the run saved with its note (Feedback a932: after the 13 Dec move
// the site's snapshots folder held only the newest picture, and the list showed empty boxes).
function snapFile(r, name) {
  const own = join(SNAPS, name), run = r ? join(r.viewer, 'data', 'snapshots', name) : null;
  return !existsSync(own) && run && existsSync(run) ? run : own;
}

// The Robot360 bar (viewer-template/nav.js) on a served run report: ‹ Back · Wizard · Site · 360 · Compare · Report,
// top left like every other page. The saved copy in sites\<site>\reports keeps its own row of links instead.
// The downloaded report must work after this server closes. Only embed images the report owns.
async function portable(page, id) {
  let bytes = 0;
  page = page.replace(/<div class="bar">.*?<\/div>/g,'').replace(/<\/?a(?:\s[^>]*)?>/g,'');
  const urls = new Set([...page.matchAll(/<img [^>]*src="([^"]+)"/g)].map(m => m[1]));
  for (const url of urls) {
    const thumb = /^\/thumb\/([^/]+)\/(\d+)\.jpg$/.exec(url);
    const snap = /^\/run\/([^/]+)\/data\/snapshots\/([\w-]{1,64}\.jpg)$/.exec(url);
    const file = thumb?.[1] === id ? await extract(id, +thumb[2], 480) : snap?.[1] === id ? snapFile(runs.get(id), snap[2]) : null;
    if (!file || !existsSync(file)) throw new Error('Missing evidence. Restore the snapshot and retry.');
    bytes += statSync(file).size;
    if (bytes > 24*1024*1024) throw new Error('Report exceeds 24 MB of evidence. Print it to PDF instead.');
    page = page.replaceAll('src="'+url+'"','src="data:image/jpeg;base64,'+(await readFile(file)).toString('base64')+'"');
  }
  return page.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">');
}
function withNav(page, id) {
  const R = site.runs.find(r => r.id === id); if (!R) return page;
  const aligned = alignmentOf(runs.get(id));
  const same = site.runs.filter(r => r.floor === R.floor && r.route === R.route && alignmentOf(runs.get(r.id))===aligned), e = encodeURIComponent;
  const shared = R.stops.find(q=>same.some(r=>r!==R && r.stops.some(p=>p.n===q.n))) || R.stops[0];
  const links = {
    site: { href: `/?floor=${e(R.floor)}&run=${e(R.id)}`, tip: `${site.name}: every run, compare at the stops, issues across runs` },
    '360': { href: `/run/${e(R.id)}/`, tip: `${R.label} in the 360 view` },
    compare: same.length > 1 && R.stops.length ? { href: `/compare.html?run=${e(R.id)}&stop=${shared.n}`, tip: `${R.label} side by side with another run, at a common stop when possible` } : { off: 'Only one run of this route so far: nothing to compare yet' },
  };
  // a white bar across the top like the wizard's: the Robot360 bar on the left, Print on the right (the report's own
  // Print link, moved there); the report's other links are the bar's places, so they are hidden
  page = page.replace('<div class="bar">','<div class="bar"><a class="download" href="/report/'+e(id)+'.html?offline=1" title="Includes inspection photos and comments. Share only with authorized recipients.">Download offline report</a>');
  const js = `<script src="/nav.js"></script><script>(() => { if (!window.R360Nav) return; const top = document.createElement('header'); top.className = 'navrow'; document.body.prepend(top);
  R360Nav.mount(top, { page: 'report', theme: 'light', label: () => ${JSON.stringify(R.label).replace(/</g, '\\u003c')}, links: ${JSON.stringify(links).replace(/</g, '\\u003c')} });
  const bar = document.querySelector('.bar'); if (bar) { const g = document.createElement('span'); g.className = 'grow'; top.append(g, bar); } document.body.classList.add('has-nav'); })();
  window.feedbackContext = () => (${JSON.stringify({ site: site.name, run: R.id, where: R.label + ' · run report' }).replace(/</g, '\\u003c')});</script><script src="/feedback.js"></script>`;
  const css = '<link rel="stylesheet" href="/feedback.css"><link rel="stylesheet" href="/nav.css"><style>.navrow { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 12px; margin: -32px calc(50% - 50vw) 24px; padding: 10px 14px; background: #fff; border-bottom: 1px solid #dde1e8; } .navrow .grow { flex: 1; } .navrow .bar { margin: 0; } .navrow .bar a[href^="javascript"] { background: #1f7a52; border-color: #1f7a52; color: #fff; font-weight: 600; } .navrow .bar a[href^="javascript"]:hover { background: #196644; } .has-nav .bar a:not([href^="javascript"]):not(.download) { display: none; } .navrow .bar a.download { color:#185573; font-weight:600; } .navrow { flex-wrap:wrap; } @media (max-width: 640px) { .navrow { margin-top: -16px; padding: 8px 14px; } } @media print { .navrow { display: none; } }</style>';
  return page.replace('</head>', css + '</head>').replace('</body>', js + '</body>');
}

async function handle(req, res, visitor=null) {
  const origin = 'http://127.0.0.1:' + port;
  // An older local Wizard hands off with a cross-site, top-level navigation.
  // Only HTML entry points can be entered this way. API and file checks stay strict.
  const entry=req.method==='GET' && req.headers['sec-fetch-mode']==='navigate' &&
    req.headers['sec-fetch-dest']==='document' && /^\/(?:site\.html|compare\.html|wizard\.html|run\/[\w.-]+\/|report\/[\w.-]+)?(?:\?|$)/.test(req.url);
  if (!visitor && (req.headers['x-robot360-outside'] || 'http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin) || (!entry && req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site'])))) {
    res.writeHead(403); res.end(); return;
  }
  if(capture.closing() && !['GET','HEAD'].includes(req.method)) return json(res,503,{error:'Restarting Robot360…'});
  res.setHeader('X-Frame-Options','SAMEORIGIN');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy','same-origin');
  try {
    const url = new URL(req.url, 'http://x');
    const p = decodeURIComponent(url.pathname);
    const landing = p==='/' || p==='/wizard.html' || p==='/site.html' || p==='/compare.html';
    if ((landing || !['GET','HEAD'].includes(req.method)) && workspaceMissing()) {
      if (!visitor && landing && req.method==='GET' && !capture.blocked()) {
        const folder=DATA_ROOT.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        return html(res,200,readFileSync(join(HERE,'reconnect.html'),'utf8').replace('<!--folder-->',()=>folder));
      }
      // Keep controls for an ongoing recording or share available during a Drive interruption.
      if (visitor || !/^\/api\/(?:capture\/(?:status|quit|restart|relaunch|whatsNew|setDataRoot|findWorkspaces|pickWorkspace|processStop|runStop|camsStop|bagStop|runStatus|camsStatus|bagStatus)|share|outside)$/.test(url.pathname))
        return json(res,503,{error:'Shared folder unavailable. Check Drive sync and reopen Wizard.'});
    }
    if(visitor && !visitor.edit && (p==='/feedback.js'||p.endsWith('/feedback.js'))){
      res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});return res.end('window.__robot360Guest=true;')
    }
    if (p.startsWith('/api/')) return await api(req, res, url,visitor);
    let m = /^\/run\/([^/]+)\/?(.*)$/.exec(p);
    if (m) { if (!p.endsWith('/') && m[2] === '') { res.writeHead(302, { Location: p + '/' + url.search + url.hash }); return res.end(); } return await runRoute(req, res, url, m[1], m[2]); }
    m = /^\/report\/([^/]+?)(?:\.html)?$/.exec(p);
    if (m) {
      const run = runs.get(m[1]);
      if (!run) return html(res,404,'Unknown run');
      const page = renderReport(site,loadIssues(SDIR),m[1],{evidence:evidence(run)});
      if (url.searchParams.has('offline')) {
        const report = await portable(page,m[1]);
        res.setHeader('Content-Disposition','attachment; filename="'+m[1]+'-report.html"');
        return html(res,200,report);
      }
      return html(res,200,withNav(page,m[1]));
    }
    m = /^\/thumb\/([^/]+)\/(\d+)\.jpg$/.exec(p);
    if (m && runs.has(m[1])) { try { return sendFile(req, res, await extract(m[1], Math.min(+m[2], runs.get(m[1]).T.frames - 1), 480), 'image/jpeg', 'private, max-age=3600'); } catch (e) { if (res.headersSent || res.destroyed) return res.destroy(); res.writeHead(500); return res.end(String(e.message)); } }
    if (p === '/viewer/id') return json(res, 200, { app: APP, root: SDIR, title: site?.name || "Robot360", integrated:true });

    if (p.startsWith('/_tpl/')) {
      const f = inside(TEMPLATE, p.slice(6));
      if (!f || !/\.(js|css|png|svg)$/.test(f)) { res.writeHead(404); return res.end('not found'); }
      return sendFile(req, res, f);
    }
    if (['/feedback.js', '/feedback.css', '/nav.js', '/nav.css','/qr.js','/sharing.js','/outside-ui.js'].includes(p)) return sendFile(req, res, join(TEMPLATE, p.slice(1)));   // the Feedback button, the Robot360 bar
    const rel = p === '/' ? site?.runs.length || visitor ? 'site.html' : 'wizard.html' : p.slice(1), f = inside(HERE, rel);
    if (!f || f.endsWith('.mjs')) { res.writeHead(404); return res.end('not found'); }
    return sendFile(req, res, f);
  } catch (e) {
    if (res.headersSent || res.destroyed) {
      if (process.env.R360_DEBUG) console.warn(req.url,e);
      res.destroy(); return;
    }
    return json(res, e.code === 404 ? 404 : e.code === 400 ? 400 : 500, { error: String(e.message || e) }); }
}
const server=http.createServer((req,res)=>handle(req,res));
const openUrl = base => {const u=base+'wizard.html'; if (process.argv.includes('--open')) spawn(process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open', process.platform === 'win32' ? ['url.dll,FileProtocolHandler', u] : [u], { windowsHide: true, detached: true, stdio: 'ignore' }).on('error',()=>console.warn('Open the address above.')).unref(); };
let port = PORT;
server.on('error', async err => {
  if (!('code' in err) || err.code !== 'EADDRINUSE') throw err;
  const u = `http://127.0.0.1:${port}/`;
  let same = false; try { const r = await fetch(u + 'viewer/id', {signal:AbortSignal.timeout(1000),redirect:'error'}); if(r.ok){const info=await r.json();same=info.app===APP&&info.root===SDIR&&info.integrated===true;} } catch { }
  if (same) { console.log(`This site is already open at ${u}`); openUrl(u); setTimeout(() => process.exit(0), 1500); return; }
  if (port >= PORT + 9) { console.log(`Ports ${PORT}-${port} are all in use.`); process.exit(1); }
  port++; server.listen(port, HOST);
});
server.on('listening', () => {
  const u = `http://127.0.0.1:${port}/`;
  console.log(`${site?.name || "Robot360"}: ${u}`);
  if (site) console.log(`  ${site.runs.length} runs on ${site.floors.length} floor(s); data ${SDIR}`);

  console.log('Close this window to stop the viewer.');
  openUrl(u);
});
server.listen(port, HOST);
