// Sites: every run of the same route becomes a dated capture of one site (project notes).
// A site is a light layer built from the sessions; nothing in a session changes shape.
//   sessions/<run>/session.json   "site", "floor", "route" (and optionally "start", "map") say where a run belongs
//   sites/<site>/site.json        floors, routes and their stops (names typed by a person), runs (derived each build)
//   sites/<site>/issues.json      issues that persist across runs, with what each run saw (observations)
//   sites/<site>/snapshots/       issue thumbnails
//   sites/<site>/reports/<run>.html  printable run report (static copy; the site viewer renders it live)
// Every issue, stop and room names the map its position was measured on (lib/mapframe.mjs). A floor mapped again keeps
// its older findings where they were: they are moved into another map only while they are read.
// Building is idempotent: a scheduled run can call it after processing.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, copyFileSync, renameSync } from 'node:fs';
import { join, basename, dirname, isAbsolute } from 'node:path';
import { whileLocked } from './filelock.mjs';
import { chain, invert, linkBetween, moveNote, movePoint, SAME } from './mapframe.mjs';
import { alignFor, mapDate, readFloor, SAFE } from './maplib.mjs';
import { coversFloor, keepPlan, readPlan } from './plan.mjs';
import { changedSince, editsOf, keepInline, latest, nextNum, noteSave, pickEdits, POSITION } from '../viewer-template/notes-merge.mjs';

export const STOP_MATCH_M = 0.5;   // a run's stop is the same stop as the route's when within this distance
export const SAME_SPOT_M = 0.5;    // "same spot" across runs anywhere on the path
const VISIT_GAP_H = 4;             // runs closer together than this form one inspection (one visit, across floors)
const wrap180 = a => ((a % 360) + 540) % 360 - 180;
const D2R = Math.PI / 180;

const readJson = (f, dflt) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { if(e.code==='ENOENT')return dflt; throw e; } };
export function writeJsonAtomic(file, obj, { backup = false } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  if (backup && existsSync(file)) writeFileSync(file.replace(/\.json$/, '.bak.json'), readFileSync(file));
  const tmp = file + '.'+crypto.randomUUID()+'.tmp'; writeFileSync(tmp, JSON.stringify(obj, null, 1), {flush:true}); renameSync(tmp, file);
}

// ---------------------------------------------------------------- runs
export function readTour(viewerDir) {
  const f = join(viewerDir, 'data', 'track.js'); if (!existsSync(f)) return null;
  return applyCameraHeight(JSON.parse(readFileSync(f, 'utf8').replace(/^[\s\S]*?window\.TOUR\s*=\s*/, '').replace(/;\s*$/, '')), viewerDir);
}
// camera height set by hand in the viewer (Display menu, viewer/data/camera.json { height_m }): moves camera.cz so
// that the camera is height_m above the floor, the same change the viewer makes (tools.js, V.camDz). Can be called
// again after the file changes: the pipeline's own fit is kept in camera.czFit.
export function applyCameraHeight(T, viewerDir) {
  const cam = T && T.camera; if (!cam || !Number.isFinite(cam.cz) || !Number.isFinite(cam.floorZ)) return T;
  if (!Number.isFinite(cam.czFit)) cam.czFit = cam.cz;
  const h = readJson(join(viewerDir, 'data', 'camera.json'), {}).height_m;
  cam.cz = Number.isFinite(h) && h >= 0.2 && h <= 3 ? +(cam.floorZ + h).toFixed(3) : cam.czFit;
  return T;
}
// "2000-01-01T12:00:00" (local clock of the X5, no zone) from session.json "start", the X5 file name, or "created"
export function runStart(sess, dir) {
  if (sess.start) return String(sess.start).slice(0, 19);
  const names = [sess.inputs && sess.inputs.insv, ...(existsSync(join(dir, 'x5')) ? readdirSync(join(dir, 'x5')) : [])].filter(Boolean);
  for (const n of names) { const m = /(?:VID|LRV)_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)/.exec(basename(String(n))); if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`; }
  if (sess.created) { const d = new Date(sess.created); if (Number.isFinite(d.getTime())) { const p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; } }
  return null;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const runLabel = start => start ? `${+start.slice(8, 10)} ${MON[+start.slice(5, 7) - 1]} ${start.slice(11, 16)}` : '?';
export const startMs = start => start ? Date.UTC(+start.slice(0, 4), +start.slice(5, 7) - 1, +start.slice(8, 10), +start.slice(11, 13), +start.slice(14, 16), +start.slice(17, 19) || 0) : 0;
const addSeconds = (start, s) => { const d = new Date(startMs(start) + s * 1000); return d.toISOString().slice(0, 19); };

// Where the robot held still (task points). Task-point events from the pose log (1007/1) name the stop; otherwise
// any hold of 2 s or more with no movement and no turning counts. The still is the middle frame of the hold.
export function findStops(T) {
  const R = T.rows, N = T.frames, fps = T.fps, x = i => R[4 * i] / 100, y = i => R[4 * i + 1] / 100, h = i => R[4 * i + 2] / 10;
  const w = Math.max(1, Math.round(fps * 0.5)), holds = []; let cur = null;
  for (let i = 0; i < N; i++) {
    const a = Math.max(0, i - w), b = Math.min(N - 1, i + w), dt = (b - a) / fps || 1;
    const still = Math.hypot(x(b) - x(a), y(b) - y(a)) / dt < 0.04 && Math.abs(wrap180(h(b) - h(a))) / dt < 4;
    if (still) { if (!cur) cur = { a: i, b: i }; cur.b = i; } else if (cur) { holds.push(cur); cur = null; }
  }
  if (cur) holds.push(cur);
  const tp = (T.events || []).map(e => { const m = /Task point (\d+) reached/.exec(e.label); return m ? { t: e.t, tp: +m[1] } : null; }).filter(Boolean);
  const stops = [];
  for (const s of holds) {
    if ((s.b - s.a) / fps < 2) continue;
    const f = (s.a + s.b) >> 1, ev = tp.find(e => e.t * fps >= s.a - fps && e.t * fps <= s.b);
    stops.push({ tp: ev ? ev.tp : null, frame: f, t: +(f / fps).toFixed(3), from: +(s.a / fps).toFixed(2), to: +(s.b / fps).toFixed(2), x: +x(f).toFixed(3), y: +y(f).toFixed(3), heading: +h(f).toFixed(1) });
  }
  for (const e of tp) if (!stops.some(s => s.tp === e.tp)) {   // reached but never held still (shouldn't happen): still a stop
    const f = Math.max(0, Math.min(N - 1, Math.round(e.t * fps)));
    stops.push({ tp: e.tp, frame: f, t: +(f / fps).toFixed(3), from: e.t, to: e.t, x: +x(f).toFixed(3), y: +y(f).toFixed(3), heading: +h(f).toFixed(1), noHold: true });
  }
  return stops.sort((a, b) => a.frame - b.frame);
}
// A video cut to the route starts on arrival at point 1 and ends on arrival at the last point, so the robot never holds
// still there. Those two frames count as reaching a stop the route already has. They never make a new stop.
export function cutEnds(T) {
  if (!T.cut) return [];
  return [0, T.frames - 1].map(f => {
    const [x, y, h] = [0, 1, 2].map(k => T.rows[4 * f + k]), t = +(f / T.fps).toFixed(3);
    return { frame: f, t, from: t, to: t, x: x / 100, y: y / 100, heading: h / 10 };
  });
}
// nearest frame of a tour to a map position; -1 if the run never came within maxDist
export function nearestFrame(T, px, py, maxDist = Infinity) {
  const R = T.rows; let best = -1, bd = maxDist;
  for (let i = 0; i < T.frames; i++) { const d = Math.hypot(R[4 * i] / 100 - px, R[4 * i + 1] / 100 - py); if (d < bd) { bd = d; best = i; } }
  return { frame: best, dist: best >= 0 ? bd : null };
}
// camera at frame i (same as notes.js camAt): position, and K where image longitude = K - world azimuth (deg)
export function camAt(T, i) {
  const R = T.rows, CAM = T.camera || { cz: 0.615, dfwd: 0.1, dleft: -0.04, dyaw: 0 };
  const hd = R[4 * i + 2] / 10, h = hd * D2R, c = Math.cos(h), s = Math.sin(h);
  return { x: R[4 * i] / 100 + CAM.dfwd * c - CAM.dleft * s, y: R[4 * i + 1] / 100 + CAM.dfwd * s + CAM.dleft * c, z: CAM.cz, K: R[4 * i + 3] / 10 + hd + (CAM.dyaw || 0) };
}

// ---------------------------------------------------------------- sessions of a site
// assume: { session: { site, floor, route } } as they would be after a change that is not saved yet
export function siteSessions(sessionsDir, siteId, assume = {}) {
  if (!existsSync(sessionsDir)) return [];
  const out = [];
  for (const d of readdirSync(sessionsDir, { withFileTypes: true })) {
    if (!d.isDirectory() || d.name.startsWith('_') || d.name.startsWith('.')) continue;
    const dir = join(sessionsDir, d.name), saved = readJson(join(dir, 'session.json'), null), sess = saved && { ...saved, ...assume[d.name] };
    if (!sess || (siteId && sess.site !== siteId)) continue;
    out.push({ id: d.name, dir, sess });
  }
  return out;
}
export function listSites(sessionsDir, sitesDir) {
  const ids = new Set(siteSessions(sessionsDir, null).map(s => s.sess.site).filter(Boolean));
  if (existsSync(sitesDir)) for (const d of readdirSync(sitesDir)) if (existsSync(join(sitesDir, d, 'site.json'))) ids.add(d);
  return [...ids].sort();
}
const folder = p => p ? basename(String(p).replace(/[\\/]+$/, '')) : null;
// The map a processed run sits on: the one its track was made on. session.json seldom names it (the Wizard leaves
// "inputs" empty), and a map typed there only counts once the run is processed on it.
export const trackMap = (T, sess = null) => T?.cloudInfo?.map || folder(sess?.processed?.inputs?.map);
// The name in session.json, which is also the floor's id when a session names no floor. Those ids must not change.
const mapId = (sess, T) => sess.map || folder(sess.inputs?.map) || (T && T.mapId) || null;
// Process can move a run to another map before the site is built again.
export const mapOfRun = (R, T) => trackMap(T) || R.map;
// Sites built before runs, stops and rooms named their map: the map their run was on. `runs` are the runs as they are
// now. A run that Process moved since then was named just before it moved (nameRunMap).
function nameMaps(old, runs) {
  const mapOf = id => (old.runs || []).find(q => q.id === id)?.map || runs.find(q => q.id === id)?.map || null;
  for (const q of old.runs || []) q.map ||= mapOf(q.id);   // a site from before December 2026 did not name them
  for (const F of old.floors || []) {
    F.map ||= mapOf(F.planRun);
    for (const q of (F.routes || []).flatMap(x => x.stops || [])) q.map ||= mapOf(q.firstRun) || F.map;
    for (const q of F.rooms || []) q.map ||= F.map;
  }
  return mapOf;
}
// Run id is about to move to another map: what the site saved from it without a map name belongs to `map`.
export function nameRunMap(dir, id, map, floorZ = null) {
  const f = join(dir, 'site.json'), old = readJson(f, null); let n = 0;
  const name = q => { if (!q.map) { q.map = map; n++; } };
  if (old) {
    (old.runs || []).filter(q => q.id === id).forEach(name);
    const R = (old.runs || []).find(q => q.id === id);
    for (const F of old.floors || []) {
      if (F.planRun === id) name(F);
      // its floor height too: once the run has moved, no track of this map may be left to read it from
      if (F.id === R?.floor && !F.maps?.[map]) { F.maps = { ...F.maps, [map]: { floorZ, link: F.map === map ? SAME : null } }; n++; }
      (F.routes || []).flatMap(x => x.stops || []).filter(q => q.firstRun === id).forEach(name);
    }
    if (n) writeJsonAtomic(f, old, { backup: true });
  }
  if (!existsSync(join(dir, 'issues.json'))) return;
  whileLocked(join(dir, 'issues.json'), () => {
    const doc = loadIssues(dir); n = 0;
    doc.items.filter(q => q.firstRun === id).forEach(name);
    if (n) writeJsonAtomic(join(dir, 'issues.json'), doc, { backup: true });
  });
}
// The same map under two folder names: the same plan picture in the same place.
const planKey = r => { try { const { res, origin, w, h, png } = r.T.map; return JSON.stringify([res, origin, w, h]) + createHash('sha256').update(readFileSync(join(r.viewer, png))).digest('hex'); } catch { return null; } };
const floorOf = (site, id) => (site.floors || []).find(f => f.id === id);
// Every map this floor has used, with its link to the floor's own map: accepted alignments from the map library, else
// what the last build knew (a copied site comes without the library). A map with no link has link null.
function floorMaps(root, siteId, F, o, runs) {
  const maps = {}, names = new Set([F.map, ...runs.map(r => r.map), o.map, ...Object.keys(o.maps || {})].filter(Boolean));
  for (const name of names) {
    const T = runs.find(r => r.map === name)?.T;
    maps[name] = { floorZ: T?.camera?.floorZ ?? o.maps?.[name]?.floorZ ?? null, link: null };
  }
  const own = maps[F.map]?.floorZ, plan = name => { const r = runs.find(q => q.map === name); return r && planKey(r); };
  const samePlan = name => { const k = plan(name); return !!k && k === plan(F.map); };
  const safe = [siteId, F.id].every(v => SAFE.test(v)), wrong = new Set(safe ? readFloor(root, siteId, F.id).aligns.filter(a => a.takenBack && !a.accepted).flatMap(a => [a.from, a.to]) : []);
  for (const [name, m] of Object.entries(maps)) {
    const a = safe ? alignFor(root, siteId, F.id, name, F.map) : null;
    if (name === F.map) m.link = SAME;
    else if (samePlan(name)) m.link = SAME;
    else if (a) Object.assign(m, { link: { theta: a.theta, tx: a.tx, ty: a.ty, dz: Number.isFinite(own) && Number.isFinite(m.floorZ) ? +(own - m.floorZ).toFixed(3) : 0 }, rms: a.rms, ...(a.via.length ? { via: a.via } : {}) });
    else if (!wrong.has(name) || !wrong.has(F.map)) { m.link = linkBetween(o, name, F.map); if (m.link && Number.isFinite(o.maps?.[name]?.rms)) m.rms = o.maps[name].rms; }
  }
  return maps;
}
export const floorName = id => /^L(-?\d+)$/i.test(id) ? `Level ${id.slice(1)}` : /^G$/i.test(id) ? 'Ground floor' : id;

// The newest map that is lined up with the floor's and shows all of it becomes the floor's plan (Hafiz, Q145). A map of
// only a part, or one whose picture can't be read, does not. Returns the run whose plan it is, or null to keep the plan.
function newestFull(F, here) {
  const runOn = map => here.find(q => q.map === map), age = map => mapDate(map) || runOn(map).start, now = runOn(F.map);
  const newer = now ? [...new Set(here.map(q => q.map))].filter(map => map !== F.map && F.maps[map].link && F.maps[map].link !== SAME && age(map) > age(F.map)).sort((a, b) => age(b).localeCompare(age(a))) : [];
  for (const map of newer) {
    try {
      const walked = here.filter(q => F.maps[q.map].link).flatMap(q => { const L = linkBetween(F, q.map, map), step = Math.max(1, Math.round(q.T.fps || 1)); return Array.from({ length: Math.ceil(q.T.frames / step) }, (_, i) => movePoint(L, [q.T.rows[4 * i * step] / 100, q.T.rows[4 * i * step + 1] / 100])); });
      const next = runOn(map); if (coversFloor(readPlan(next.viewer, next.T.map), readPlan(now.viewer, now.T.map), linkBetween(F, F.map, map), walked)) return next;
    } catch { /* no picture to judge by */ }
  }
  return null;
}
// Makes run r's map the floor's own: every link now leads to it.
function planOn(F, r) {
  const back = invert(F.maps[r.map].link), rms = F.maps[r.map].rms || 0, was = F.map;
  for (const [name, m] of Object.entries(F.maps)) if (name !== r.map && m.link) { const { theta, tx, ty, dz } = chain(m.link, back); Object.assign(m, { link: { theta, tx, ty, dz }, rms: +Math.hypot(m.rms || 0, rms).toFixed(3) }); delete m.via; }
  Object.assign(F.maps[r.map], { link: SAME }); delete F.maps[r.map].rms; delete F.maps[r.map].via;
  Object.assign(F, { map: r.map, ...planFrom(r) }); return was;
}
const planFrom = r => ({ planRun: r.id, plan: { ...r.T.map, png: `run/${r.id}/${r.T.map.png}` } });
// Two maps of a floor each had their own stops until they were lined up: one place is then one stop, with its first number.
function joinStops(F, Rt) {
  const out = [];
  for (const s of Rt.stops) {
    const same = out.find(q => q.map !== s.map && (q.tp == null || s.tp == null || q.tp === s.tp) && (!q.name || !s.name || q.name === s.name) && (() => { const L = linkBetween(F, s.map, q.map); if (!L) return false; const [x, y] = movePoint(L, [s.x, s.y]); return Math.hypot(x - q.x, y - q.y) <= STOP_MATCH_M; })());
    if (!same) out.push(s); else { same.name ||= s.name; same.tp ??= s.tp; }
  }
  Rt.stops = out;
}
// What people drew and named on a floor is never thrown away. When the last visit of its map leaves the floor, it waits
// in site.past, and it comes back with the next visit of that map.
const tagged = o => ({ ...o, rooms: (o.rooms || []).map(q => ({ map: o.map, ...q })), routes: (o.routes || []).map(x => ({ ...x, stops: (x.stops || []).map(q => ({ map: o.map, ...q })) })) });
// adds stops to a route, each under a number that is still free there
function addStops(Rt, stops) {
  for (const q of stops) { const taken = Rt.stops.some(x => x.n === q.n); Rt.stops.push(taken ? { ...q, n: Math.max(...Rt.stops.map(x => x.n)) + 1 } : q); }
}
function comeBack(o, id, here, past) {
  const used = new Set(here.map(q => q.map)), out = tagged({ rooms: [], routes: [], ...o });
  for (const p of past.filter(q => q.id === id)) {
    if (!o.id) { out.name ||= p.name; if (used.has(p.map)) { out.map ||= p.map; out.maps ||= p.maps; } }
    out.rooms.push(...p.rooms.filter(q => used.has(q.map) && !out.rooms.some(x => x.id === q.id)));
    for (const x of p.routes) {
      const stops = x.stops.filter(q => used.has(q.map)); if (!stops.length) continue;
      let Rt = out.routes.find(y => y.id === x.id); if (!Rt) out.routes.push(Rt = { ...x, stops: [] });
      addStops(Rt, stops);
    }
  }
  return out;
}
function leftBehind(old, floors) {
  const out = [], sameName = (a, b) => !a.name || a.name === b.name;
  const there = (F, q, y) => { const L = q.map === y.map ? SAME : linkBetween(F, q.map, y.map); if (!L) return false; const [x, z] = movePoint(L, [q.x, q.y]); return Math.hypot(x - y.x, z - y.y) <= STOP_MATCH_M; };
  const kept = q => floors.some(F => F.routes.some(x => x.stops.some(y => sameName(q, y) && there(F, q, y))));
  for (const o of [...(old.past || []), ...(old.floors || [])].map(tagged)) {
    const rooms = o.rooms.filter(q => !floors.some(F => F.rooms.some(x => x.id === q.id)));
    const routes = o.routes.map(x => ({ ...x, stops: x.stops.filter(q => !kept(q)) })).filter(x => x.stops.some(q => q.name));
    const named = o.name && o.name !== floorName(o.id) && !floors.some(F => F.id === o.id);
    if (!rooms.length && !routes.length && !named) continue;
    let p = out.find(q => q.id === o.id); if (!p) out.push(p = { id: o.id, rooms: [], routes: [] });
    Object.assign(p, { name: o.name, map: o.map, maps: o.maps });
    p.rooms = [...p.rooms.filter(q => !rooms.some(x => x.id === q.id)), ...rooms];
    for (const x of routes) {
      const Rt = p.routes.find(y => y.id === x.id); if (!Rt) { p.routes.push(x); continue; }
      addStops(Rt, x.stops.filter(q => !Rt.stops.some(y => y.map === q.map && sameName(q, y) && Math.hypot(y.x - q.x, y.y - q.y) <= STOP_MATCH_M)));
    }
  }
  return out;
}

const LINE_UP = 'Line the two maps up on the Site page.';

// ---------------------------------------------------------------- build
// check: only say whether the site can be built (it throws why not), for the filing in `assume` when that is given
export function buildSite(siteId, { check = false, assume = {}, sessionsDir = undefined, sitesDir = undefined, mapsDir = join(dirname(sitesDir), 'maps'), log = console.log } = {}) {
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(siteId))throw new Error('Invalid site name.');
  const dir = join(sitesDir, siteId), old = readJson(join(dir, 'site.json'), {});
  const site = { version: 1, id: siteId, name: old.name || siteId, built: new Date().toISOString(), floors: [], runs: [], visits: [], skipped: [] };
  const oldFloor = id => (old.floors || []).find(f => f.id === id);
  const sessions = siteSessions(sessionsDir, siteId, assume);
  const runs = [];
  for (const { id, dir: sdir, sess } of sessions) {
    const viewer = join(sdir, (sess.processed && sess.processed.viewer) || 'viewer'), T = readTour(viewer);
    if (!T) { site.skipped.push({ id, reason: 'not processed yet (no viewer/data/track.js)' }); continue; }
    // A processed-only copy lacks the camera filename. Its indexed start already includes the cut.
    const receipt = readJson(join(sdir, '.inspection.json'), null);
    const indexed = receipt && (receipt.start || old.runs?.find(r => r.id === id)?.start);
    const s0 = indexed || runStart(sess, sdir);
    const start = !indexed && s0 && T.cut?.from ? addSeconds(s0, T.cut.from) : s0;
    if (!start) { site.skipped.push({ id, reason: 'no start time (session.json "start" or the X5 file name)' }); continue; }
    const named = mapId(sess, T), map = trackMap(T, sess) || named, floor = sess.floor || named || 'main';
    runs.push({ id, dir: sdir, viewer, T, start, map, floor, route: sess.route || 'main', sess });
  }
  runs.sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  const mapWas = nameMaps(old, runs);
  // Someone corrected a visit's floor (or site): what was found on a map that only such visits used goes with them.
  // Their old floor is then free to take the map of the visits that stay.
  const wasOn = id => (old.runs || []).find(q => q.id === id)?.floor, elsewhere = new Set(siteSessions(sessionsDir, null, assume).filter(q => q.sess.site && q.sess.site !== siteId).map(q => q.id));
  const refiled = id => elsewhere.has(id) || runs.some(q => q.id === id && q.floor !== wasOn(id));
  const leftWith = (floor, map) => {
    const had = (old.runs || []).filter(q => q.floor === floor && q.map === map);
    return had.length > 0 && had.every(q => refiled(q.id)) && !runs.some(q => q.floor === floor && q.map === map);
  };
  const strip = o => { const stays = q => !leftWith(o.id, q.map || o.map);
    return { ...o, rooms: (o.rooms || []).filter(stays), routes: (o.routes || []).map(x => ({ ...x, stops: (x.stops || []).filter(stays) })) }; };
  const moved = [];   // floors that get another map as their plan: [floor, the map before]
  const cameFrom = r => { const F = wasOn(r.id) !== r.floor && oldFloor(wasOn(r.id)); return F && leftWith(F.id, r.map) ? F : null; };
  // floors: each floor has one map its plan is drawn on, the same one from build to build. Runs on another map of the
  // floor join it once the two maps are lined up and accepted.
  for (const r of runs) {
    let F = site.floors.find(f => f.id === r.floor);
    if (!F) {
      const here = runs.filter(q => q.floor === r.floor), o = comeBack(strip(oldFloor(r.floor) || {}), r.floor, here, old.past || []), base = here.find(q => o.map && q.map === o.map) || r;
      F = { id: r.floor, name: o.name || floorName(r.floor), map: base.map, maps: {}, ...planFrom(base), routes: [], rooms: o.rooms };   // rooms: named areas drawn in the viewer
      F.maps = floorMaps(mapsDir, siteId, F, o, here);
      const full = newestFull(F, here); if (full) moved.push([F.id, planOn(F, full)]);
      F._old = o; site.floors.push(F);
    }
    // A visit whose map is not lined up with the plan is listed like the others, and says so. It has no place on the plan.
    r.apart = !linkBetween(F, r.map, F.map);
    const past = cameFrom(r);
    for (const q of past?.rooms || []) if ((q.map || past.map) === r.map && !F.rooms.some(x => x.id === q.id)) F.rooms.push({ ...q, map: r.map });
    let Rt = F.routes.find(x => x.id === r.route);
    if (!Rt) { const o = (F._old.routes || []).find(x => x.id === r.route) || {}; Rt = { id: r.route, name: o.name || r.route, stops: (o.stops || []).map(s => ({ ...s })) }; joinStops(F, Rt); F.routes.push(Rt); }
    // match this run's stops to the route's stops: task point number first, else nearest within STOP_MATCH_M
    const found = findStops(r.T), used = new Set(), matched = [], at = stopsOnMap(F, Rt, r.map, runs);   // the route's stops on this run's map
    for (const s of found) {
      let rs = s.tp !== null ? Rt.stops.find(q => q.tp === s.tp && !used.has(q.n)) : null;
      if (!rs) { let bd = STOP_MATCH_M; for (const q of Rt.stops) { const p = at.get(q), d = p ? Math.hypot(p.x - s.x, p.y - s.y) : Infinity; if (!used.has(q.n) && d <= bd) { bd = d; rs = q; } } }
      // a hold right after one at the same place (within 5 s: it shuffled and stood still again) is the same stop, not a
      // new one (two holds 2 cm apart made stop 3 a copy of stop 2). A loop back to a stop later is a new visit.
      if (!rs && s.tp === null) { const m = matched.find(q => Math.hypot(q.x - s.x, q.y - s.y) <= STOP_MATCH_M && s.from - q.to <= 5); if (m) { m.to = Math.max(m.to, s.to); continue; } }
      if (!rs && r.apart) continue;   // new stops only from visits that have a place on the plan
      if (!rs) { const named = past && past.routes.flatMap(x => x.stops || []).find(q => q.name && (q.map || past.map) === r.map && Math.hypot(q.x - s.x, q.y - s.y) <= STOP_MATCH_M);
        rs = { n: Rt.stops.reduce((m, q) => Math.max(m, q.n), 0) + 1, name: named?.name || '', x: s.x, y: s.y, map: r.map, tp: s.tp, firstRun: r.id }; Rt.stops.push(rs); at.set(rs, rs); }
      if (rs.tp == null && s.tp != null) rs.tp = s.tp;
      used.add(rs.n);
      matched.push({ n: rs.n, frame: s.frame, t: s.t, from: s.from, to: s.to, x: s.x, y: s.y, heading: s.heading, d: at.get(rs) ? +Math.hypot(at.get(rs).x - s.x, at.get(rs).y - s.y).toFixed(3) : null });
    }
    for (const e of cutEnds(r.T)) {
      let rs = null, bd = STOP_MATCH_M;
      for (const q of Rt.stops) { const p = at.get(q), d = p ? Math.hypot(p.x - e.x, p.y - e.y) : Infinity; if (!used.has(q.n) && d <= bd) { bd = d; rs = q; } }
      if (!rs) continue;
      used.add(rs.n);
      matched.push({ n: rs.n, ...e, d: +bd.toFixed(3) });
    }
    r.stops = matched.sort((a, b) => a.n - b.n);
  }
  for (const F of site.floors) delete F._old;
  for (const r of runs) {
    const F = site.floors.find(f => f.id === r.floor), Rt = F.routes.find(x => x.id === r.route), P = r.sess.processed || {};
    const vj = readJson(join(r.viewer, 'data', 'viewer.json'), {});
    site.runs.push({ id: r.id, label: runLabel(r.start), start: r.start, end: addSeconds(r.start, r.T.duration), duration: +r.T.duration.toFixed(1),
      title: r.T.title, kind: r.T.kind || 'Mapping', floor: r.floor, route: r.route, map: r.map,
      ...(r.apart ? { apart: { map: r.map, plan: planFrom(r).plan } } : {}),   // not lined up with the floor's plan: its own is shown
      verdict: P.verdict || null, report: P.report || null, master: !!stillSource(r.viewer, vj, r.T).master,
      stops: r.stops, stopsReached: r.stops.length, stopsTotal: Rt.stops.length });
  }
  // stops total is known only once every run is in: a stop first seen on a later run counts as missed on earlier ones
  // (of the stops that have a place on its map, or that the robot's task points name)
  for (const R of site.runs) R.stopsTotal = R.stops.length + missedStops(site, R).length;
  // inspections: runs recorded close together (one visit), across floors
  for (const R of site.runs) {
    const v = site.visits.at(-1);
    if (v && startMs(R.start) - startMs(v.end) <= VISIT_GAP_H * 3600e3) { v.runs.push(R.id); if (R.end > v.end) v.end = R.end; }
    else site.visits.push({ start: R.start, end: R.end, runs: [R.id] });
  }
  if (old.name) site.name = old.name;
  const removed = (old.runs || []).filter(before => !elsewhere.has(before.id) && !site.runs.some(run => run.id === before.id));
  const why = removed.map(run => ({ id: run.id, ...site.skipped.find(q => q.id === run.id) }));
  if (removed.length) throw Object.assign(new Error('Local runs are missing or incompatible. Restore them before refreshing: ' + why.map(q => q.id + (q.reason ? ` (${q.reason})` : '')).join(', ')), { visits: why.map(q => q.id) });
  const past = leftBehind(old, site.floors); if (past.length) site.past = past;
  if (check) return site;
  // a design model placed before positions named their map belongs to the plan it was placed on
  for (const [id, map] of moved) { const f = join(dir, 'bim', id, 'align.json'), a = readJson(f, null); if (a && Number.isFinite(a.theta) && !a.map) writeJsonAtomic(f, { ...a, map }); }
  for (const r of runs) if (r.map && SAFE.test(r.map)) keepPlan(join(dir, 'plans'), r.map, r.viewer, r.T.map);
  writeJsonAtomic(join(dir, 'site.json'), site, { backup: true });
  const imp = whileLocked(join(dir, 'issues.json'), () => importNotes(dir, site, runs, mapWas));
  log(`Site ${siteId}: ${site.runs.length} run${site.runs.length === 1 ? '' : 's'} on ${site.floors.length} floor${site.floors.length === 1 ? '' : 's'}` +
    (site.skipped.length ? `, ${site.skipped.length} skipped` : '') + (imp ? `, ${imp} note${imp === 1 ? '' : 's'} imported as issues` : ''));
  for (const F of site.floors) for (const Rt of F.routes) log(`  ${F.name} / ${Rt.name}: ${Rt.stops.length} stops; runs ${site.runs.filter(r => r.floor === F.id && r.route === Rt.id).map(r => `${r.label} (${r.stopsReached}/${r.stopsTotal})`).join(', ')}`);
  for (const R of site.runs.filter(q => q.apart)) log(`  ${R.id}: its map ${R.map} is not lined up with the plan of ${R.floor} (${floorOf(site, R.floor).map}). ${LINE_UP}`);
  for (const s of site.skipped) log(`  skipped ${s.id}: ${s.reason}`);
  return site;
}

// The run's existing notes (viewer/data/annotations.json) become site issues the first time a build sees them.
// Keeps id, num (unless taken), times and authors. A note deleted from the site later is not imported again.
function importNotes(dir, site, runs, mapWas) {
  const file = join(dir, 'issues.json'), doc = loadIssues(dir); let n = 0, named = 0;
  // issues saved before positions named their map: the map their run was on at the last build, which is still known here
  for (const it of doc.items) if (!it.map) { const map = mapWas(it.firstRun); if (map) { it.map = map; named++; } }
  doc.imported = doc.imported || {};
  for (const r of runs) {
    const src = join(r.viewer, 'data', 'annotations.json'), a = readJson(src, null);
    if (!a || !Array.isArray(a.items)) continue;
    const seen = new Set(doc.imported[r.id] || []);
    for (const c of a.categories || []) if (c && c.name && !doc.categories.some(x => x.name === c.name)) doc.categories.push(c);
    for (const note of a.items) {
      if (!note || !note.id || seen.has(note.id) || doc.items.some(x => x.id === note.id)) { seen.add(note && note.id); continue; }
      const prevHist = Array.isArray(note.history) ? note.history : [];
      const it = { ...note, map: note.map || r.map, site: site.id, floor: r.floor, firstRun: r.id, observations: [],
        comments: Array.isArray(note.comments) ? note.comments : [],
        history: [...prevHist, { at: new Date().toISOString(), field: 'imported', from: null, to: `annotations.json of ${r.id}`, by: null }], closed: null };
      if (doc.items.some(x => x.num === it.num)) it.num = doc.items.reduce((m, x) => Math.max(m, x.num || 0), 0) + 1;
      if (it.status === 'Closed') it.closed = { run: r.id, date: it.updated || it.created || null, by: null, note: 'closed before the site existed' };
      const snap = join(r.viewer, 'data', 'snapshots', `${note.id}.jpg`);
      if (existsSync(snap)) { mkdirSync(join(dir, 'snapshots'), { recursive: true }); copyFileSync(snap, join(dir, 'snapshots', `${note.id}.jpg`)); it.snapshot = `data/snapshots/${note.id}.jpg`; }
      else if (it.snapshot && !String(it.snapshot).startsWith('data:')) it.snapshot = null;
      doc.items.push(it); seen.add(note.id); n++;
    }
    doc.imported[r.id] = [...seen].filter(Boolean);
  }
  if (n || named || !existsSync(file)) writeJsonAtomic(file, doc, { backup: true });
  return n;
}

// ---------------------------------------------------------------- positions on a run's own map
const onMap = (F, q, to) => linkBetween(F, q.map || F.map, to);
// A stop of a map that is not lined up with this one is where a run on this map reached it (a task point has the same
// number on both). null: no such run either.
function stopsOnMap(F, Rt, map, runs = []) {
  const here = runs.filter(r => r.floor === F.id && r.route === Rt.id && r.stops);
  const reached = s => { for (const r of here) { const q = r.stops.find(x => x.n === s.n), L = q && linkBetween(F, r.map, map); if (L) return [L, q]; } return []; };
  return new Map(Rt.stops.map(s => { const own = onMap(F, s, map), [L, q] = own ? [own, s] : reached(s); if (!L) return [s, null]; const [x, y] = movePoint(L, [q.x, q.y]); return [s, { ...s, x: +x.toFixed(3), y: +y.toFixed(3) }]; }));
}
export const routeStops = (F, Rt, map = F.map, runs = []) => [...stopsOnMap(F, Rt, map, runs).values()].filter(Boolean);
// The stops of its route that a run did not reach. One without a place on the run's map is not known to be missed.
export const missedStops = (site, R) => { const F = floorOf(site, R.floor), Rt = F.routes.find(x => x.id === R.route); return [...stopsOnMap(F, Rt, R.map, site.runs)].filter(([q, p]) => p && !R.stops.some(x => x.n === q.n)).map(([q]) => q); };
// What people saved on maps that are not lined up with the floor's plan: [{ map, rooms, stops, issues }]
export function offPlan(F, items, runs) {
  const out = new Map(), add = (q, what) => { const map = q.map; if (!map || linkBetween(F, map, F.map)) return; if (!out.has(map)) out.set(map, { map, rooms: 0, stops: 0, issues: 0 }); out.get(map)[what]++; };
  for (const q of F.rooms || []) add(q, 'rooms');
  for (const Rt of F.routes) for (const [q, placed] of stopsOnMap(F, Rt, F.map, runs)) if (!placed) add(q, 'stops');
  for (const q of items) if (q.floor === F.id && (q.world || q.robot)) add(q, 'issues');
  return [...out.values()];
}
// a point given on run `from`'s map (or the floor's), on run R's map
export function spotOnRun(site, R, p, from = null) {
  const F = floorOf(site, R.floor), L = linkBetween(F, from ? from.map : F.map, R.map);
  return L ? movePoint(L, p) : null;
}
const roomOnMap = (F, q, map) => { const L = onMap(F, q, map); return L ? { ...q, map, pts: q.pts.map(p => movePoint(L, p).map(v => +v.toFixed(3))) } : null; };
export const roomsForRun = (F, R) => (F.rooms || []).map(q => (q.map || F.map) === R.map ? q : roomOnMap(F, q, R.map)).filter(Boolean);
// Rooms saved from run R: one that was not moved keeps its stored corners and its own map.
export function applyRoomsFromRun(F, R, items) {
  const sent = new Map(roomsForRun(F, R).map(q => [q.id, q])), had = new Map((F.rooms || []).map(q => [q.id, q]));
  // rooms of a map that is not lined up with this one were not shown there, so they are not gone
  const hidden = (F.rooms || []).filter(q => !sent.has(q.id) && !items.some(x => x?.id === q.id));
  F.rooms = items.filter(q => q && q.id && Array.isArray(q.pts) && q.pts.length >= 3).map(q => {
    const id = String(q.id).slice(0, 32), name = String(q.name || '').trim().slice(0, 60), pts = q.pts.map(p => [+p[0], +p[1]]);
    return sent.has(id) && JSON.stringify(sent.get(id).pts) === JSON.stringify(pts) ? { ...had.get(id), name } : { id, name, pts, map: R.map };
  }).concat(hidden);
  return F.rooms;
}
// The design model's placement (theta, tx, ty, tz) on run R's map, or null when its map cannot be reached from there.
export function placementForRun(F, R, a) {
  const L = Number.isFinite(a?.theta) && onMap(F, a, R.map); if (!L) return a?.theta === undefined ? a : null;
  if ((a.map || F.map) === R.map) return a;
  const c = chain({ ...a, dz: a.tz }, L), pairs = (a.pairs || []).map(p => ({ ...p, r: movePoint(L, p.r) }));
  return { ...a, map: R.map, theta: c.theta, tx: c.tx, ty: c.ty, tz: c.dz, pairs };
}
export function issueOnMap(site, it, map) {
  return !it.map || !map || it.map === map ? it : moveNote(it, linkBetween(floorOf(site, it.floor), it.map, map), map);
}

// ---------------------------------------------------------------- issues
export const DEFAULT_CATEGORIES = [
  ['Observation', '#4fb3ff'], ['Damage', '#ff6b5a'], ['Crack', '#ff9f43'], ['Leak', '#38d9f5'], ['Hazard', '#ff3d7f'],
  ['Debris / Obstruction', '#c9a27a'], ['Missing part', '#b48cff'], ['Incomplete work', '#ffd24f'], ['Cleaning needed', '#6ee7a8'], ['Asset', '#cfd6e2'],
].map(([name, color]) => ({ name, color }));
export function loadIssues(dir) {
  const d = readJson(join(dir, 'issues.json'), {items:[]});
  if(!Array.isArray(d?.items))throw new Error('Invalid issues file. Restore a backup before editing.');
  return { version: 1, categories: d.categories && d.categories.length ? d.categories : DEFAULT_CATEGORIES.map(c => ({ ...c })), items: Array.isArray(d.items) ? d.items : [], imported: d.imported || {}, ...(d.saves ? { saves: d.saves } : {}) };
}
export const OBS_STATES = ['present', 'gone', 'not visible'];
export const OBS_LABEL = { present: 'still there', gone: 'gone', 'not visible': 'not visible', 'not checked': 'not checked yet', new: 'new this run', closed: 'closed' };
const runOf = (site, id) => site.runs.find(r => r.id === id);
// Where an issue stands as seen from run R: hidden (other floor / raised later), new, closed (earlier), or the observation
export function issueInRun(site, it, R) {
  const first = runOf(site, it.firstRun);
  if (!R || it.floor !== R.floor) return null;
  if (first && first.start > R.start) return null;
  const closedRun = it.closed && runOf(site, it.closed.run);
  const closedBefore = !!(it.closed && (!closedRun || closedRun.start < R.start));
  const ob = (it.observations || []).find(o => o.run === R.id);
  const state = it.firstRun === R.id ? 'new' : closedBefore ? 'closed' : ob ? ob.state : 'not checked';
  return { state, obs: ob || null, closedHere: !!(it.closed && it.closed.run === R.id), closedBefore, daysOpen: first ? Math.round((startMs(R.start) - startMs(first.start)) / 864e5) : null };
}
export function issueSummary(site, items, R) {
  const s = { new: 0, open: 0, closed: 0, checked: 0, unchecked: 0 };
  for (const it of items) {
    const v = issueInRun(site, it, R); if (!v) continue;
    if (v.state === 'new') s.new++;
    if (v.closedHere) s.closed++;
    else if (!v.closedBefore) { s.open++; if (v.state !== 'new') (v.obs ? s.checked++ : s.unchecked++); }
  }
  return s;
}
const OBSERVE_ERR = by => !by || !String(by).trim() ? 'type your name (it is never filled in for you)' : null;
export function observe(it, { run, state, by, note }) {
  if (!OBS_STATES.includes(state)) throw new Error(`state must be one of ${OBS_STATES.join(', ')}`);
  const e = OBSERVE_ERR(by); if (e) throw new Error(e);
  it.observations = (it.observations || []).filter(o => o.run !== run);
  it.observations.push({ run, state, by: String(by).trim(), note: String(note || '').trim(), at: new Date().toISOString() });
  (it.history = it.history || []).push({ at: new Date().toISOString(), field: `seen in ${run}`, from: null, to: state, by: String(by).trim() });
}
export function closeIssue(it, { run, by, note }) {
  const e = OBSERVE_ERR(by); if (e) throw new Error(e);
  const at = new Date().toISOString(), n = String(note || '').trim();
  (it.history = it.history || []).push({ at, field: 'status', from: it.status, to: 'Closed', by: String(by).trim(), run, ...(n ? { note: n } : {}) });
  it.status = 'Closed'; it.closed = { run, date: at, by: String(by).trim(), note: n }; it.updated = at;
}
export function reopenIssue(it, { run, by, note }) {
  const e = OBSERVE_ERR(by); if (e) throw new Error(e);
  const at = new Date().toISOString();
  (it.history = it.history || []).push({ at, field: 'status', from: it.status, to: 'Open', by: String(by).trim(), run, note: String(note || '').trim(), was: it.closed });
  it.status = 'Open'; it.closed = null; it.updated = at;
}
// id: given by the page, so that a comment it sends again after a lost answer is not added twice
export function addComment(it, { run, by, text, id = null }) {
  const e = OBSERVE_ERR(by); if (e) throw Object.assign(new Error(e), { code: 400 });
  const msg = String(text || '').trim();
  if (!msg) throw Object.assign(new Error('write a comment first'), { code: 400 });
  const own = /^c[a-z0-9]{8,40}$/.test(id || '') ? id : null, had = own && (it.comments || []).find(c => c.id === own);
  if (had) return had;
  const at = new Date().toISOString();
  const c = { id: own || 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at, by: String(by).trim().slice(0, 80), text: msg.slice(0, 2000), ...(run ? { run } : {}) };
  (it.comments = Array.isArray(it.comments) ? it.comments : []).push(c);
  it.updated = at;
  return c;
}

// Fields a viewer may change on an issue raised in another run (geometry and frame stay with the run that raised it)
const SHARED_FIELDS = ['category', 'status', 'severity', 'notes', 'author', 'title', 'assignee', 'due'];
const SITE_FIELDS = ['id', 'num', 'siteState', 'fromRun', 'site', 'floor', 'firstRun', 'observations', 'history', 'comments', 'closed', 'map', 'was', 'placedFrom'];
// The 360 viewer's notes file, as seen from run R: issues on its floor raised in R or earlier. World-pinned issues from
// earlier runs get this run's nearest frame and a view that points at them; moment-only ones show only in their own run.
export function notesForRun(site, doc, R, T) {
  const items = [];
  for (const saved of doc.items) {
    const v = issueInRun(site, saved, R); if (!v) continue;
    const it = issueOnMap(site, saved, R.map);   // the saved position stays as it is; only this answer is moved
    if (it.firstRun !== R.id && !(it.anchor === 'world' && it.world && it.world.c)) continue;
    const n = { ...it, siteState: v.state };
    if (it.firstRun !== R.id) {
      // the frame of this run closest to where the issue was first seen from (same viewpoint), else to the issue itself
      const [cx, cy, cz] = it.world.c, from = it.world.cam || (it.robot ? [it.robot.x, it.robot.y] : null);
      const nf = from ? nearestFrame(T, from[0], from[1]) : nearestFrame(T, cx, cy);
      const f = nf.frame, cam = camAt(T, f), az = Math.atan2(cy - cam.y, cx - cam.x) / D2R;
      n.frame = f; n.t = +(f / T.fps).toFixed(3);
      n.view = { lon: +wrap180(cam.K - az).toFixed(3), pitch: +(Math.atan2(cz - cam.z, Math.hypot(cx - cam.x, cy - cam.y)) / D2R).toFixed(3), fov: (it.view && it.view.fov) || 90 };
      n.robot = { x: +(T.rows[4 * f] / 100).toFixed(3), y: +(T.rows[4 * f + 1] / 100).toFixed(3), heading: +(T.rows[4 * f + 2] / 10).toFixed(1) };
      n.fromRun = it.firstRun;
    }
    items.push(n);
  }
  return { version: 1, title: T.title, video: T.video, categories: doc.categories, items, ...(doc.saves ? { saves: doc.saves } : {}) };
}
// A save from run R's viewer: new notes become issues raised in R; edits to earlier issues change only the shared
// fields; a note deleted in R is removed only if R raised it and no other run has looked at it. body.removed lists the
// notes the page deleted; without it (a page from before it was sent) a missing note counts as deleted. body.edited and
// body.added say what the page changed itself (viewer-template/notes-merge.mjs). Answers what was deleted, which notes
// could not be deleted, which fields someone else changed later, and where this save replaced someone else's change.
export function applyNotesFromRun(site, doc, R, sent) {
  const body = latest(sent, doc.saves);
  const seenIds = new Set(doc.items.filter(it => issueInRun(site, it, R) && (it.firstRun === R.id || (it.anchor === 'world' && it.world && it.world.c))).map(it => it.id));
  const now = new Date().toISOString(), incoming = new Map(), edits = editsOf(body), lost = [], replaced = [];
  const saves = noteSave(doc.saves, body.save); if (saves) doc.saves = saves;
  for (const c of body.categories || []) if (c && c.name && !doc.categories.some(x => x.name === c.name)) doc.categories.push({ name: String(c.name), color: c.color });
  for (const n of body.items || []) {
    if (!n || !n.id) continue; incoming.set(n.id, n);
    const it = doc.items.find(x => x.id === n.id);
    if (!it) {
      const isNew = !edits || edits.added.has(n.id);
      if (!isNew && !edits.fields[n.id]) continue;   // someone else deleted it, and this page did not touch it
      const clean = { ...n }; if (!isNew) clean.snapshot = keepInline(n.snapshot); delete clean.siteState; delete clean.fromRun; delete clean.placedFrom;
      if (doc.items.some(x => x.num === clean.num)) clean.num = nextNum(doc.items);
      doc.items.push({ ...clean, map: R.map, site: site.id, floor: R.floor, firstRun: R.id, observations: [],
        comments: Array.isArray(clean.comments) ? clean.comments : [],
        history: [{ at: now, field: 'raised', from: null, to: R.id, by: clean.author || null }],
        closed: clean.status === 'Closed' ? { run: R.id, date: now, by: null, note: '' } : null });
      continue;
    }
    const own = it.firstRun === R.id;
    // the viewer sends every note on each save: only notes edited since the file's copy may change it (another tab, the
    // site page or a close with a typed name may have changed the issue meanwhile). Thumbnails are taken after saving.
    const newer = String(n.updated || '') > String(it.updated || '');
    // this run was processed again on another map: the viewer was sent a moved copy. Unless someone moved the note there,
    // its saved position stays; if they did, the new position is on this map and the history keeps the old one.
    const shown = own ? issueOnMap(site, it, R.map) : it;
    // a new note whose answer got lost on the way is sent as new again: read like a page that says nothing
    const pick = edits && !(edits.added.has(n.id) && !edits.fields[n.id])
      ? pickEdits(shown, n, edits.fields[n.id], k => own ? !SITE_FIELDS.includes(k) : SHARED_FIELDS.includes(k)) : null;
    if (pick && pick.lost.length) lost.push({ id: it.id, num: it.num, fields: pick.lost });
    if (pick && pick.replaced.length) replaced.push({ id: it.id, num: it.num, fields: pick.replaced });
    const moved = k => pick ? pick.take.includes(k) : newer && JSON.stringify(shown[k]) !== JSON.stringify(n[k]);
    const placed = shown !== it && (moved('world') || moved('dirs'));
    const keep = shown !== it && !placed ? POSITION : [];
    if (placed) { (it.history = it.history || []).push({ at: now, field: 'points', from: { map: it.map, world: it.world || null }, to: 'moved', by: null, run: R.id }); it.map = R.map; if (!n.world) delete it.world; }
    const fields = pick ? [...new Set([...pick.take, ...(placed ? POSITION.filter(k => k in n) : []), ...(pick.take.length && newer ? ['updated'] : [])])]
      : !newer ? (own ? ['snapshot', 'snapVer'].filter(k => k in n) : [])
      : own ? Object.keys(n).filter(k => !SITE_FIELDS.includes(k) && !keep.includes(k)) : [...SHARED_FIELDS.filter(k => k in n), 'updated'];
    const TRACKED = ['category', 'status', 'severity', 'notes', 'author', 'assignee', 'due'];
    const norm = v => v == null ? '' : v;
    let ptsMoved = placed;
    for (const k of fields) {
      if (JSON.stringify(it[k]) === JSON.stringify(n[k])) continue;
      if (TRACKED.includes(k)) {
        if (norm(it[k]) !== norm(n[k])) (it.history = it.history || []).push({ at: now, field: k, from: it[k] ?? null, to: n[k] ?? null, by: null, run: R.id });
      } else if (own && (k === 'world' || k === 'dirs') && !ptsMoved) {
        ptsMoved = true;
        (it.history = it.history || []).push({ at: now, field: 'points', from: null, to: 'moved', by: null, run: R.id });
      }
      if (k === 'status' && n[k] === 'Closed' && !it.closed) it.closed = { run: R.id, date: now, by: null, note: 'closed on the note card (no name typed)' };
      if (k === 'status' && n[k] !== 'Closed' && it.closed) it.closed = null;
      it[k] = n[k];
    }
    if (own && ptsMoved) delete it.cutAway;   // placed again, on a picture that is in the video
  }
  const removed = [], kept = [], deleted = Array.isArray(body.removed) ? new Set(body.removed) : null;
  doc.items = doc.items.filter(it => {
    if (!seenIds.has(it.id) || incoming.has(it.id) || (deleted && !deleted.has(it.id))) return true;
    const canDelete = it.firstRun === R.id && !(it.observations || []).some(o => o.run !== R.id) && !changedSince(it, body.seen);
    (canDelete ? removed : kept).push(it.id);
    return !canDelete;
  });
  return { removed, kept, lost, replaced };
}

// ---------------------------------------------------------------- still / video source of a run
export function stillSource(viewerDir, vj, T) {
  const cands = [vj.master && (isAbsolute(vj.master) ? vj.master : join(viewerDir, vj.master)), vj.masterName && join(viewerDir, 'media', vj.masterName)].filter(Boolean);
  const master = cands.find(p => existsSync(p)) || null;
  const video = T && T.video ? join(viewerDir, T.video) : null;
  return { master, video: video && existsSync(video) ? video : null, width: master ? vj.width || 7680 : null };
}

// ---------------------------------------------------------------- run report (printable HTML)
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDur = s => `${Math.floor(Math.round(s) / 60)} min ${String(Math.round(s) % 60).padStart(2, '0')} s`;
const fmtT = s => { const m = Math.floor(s / 60); return `${m}:${(s - 60 * m).toFixed(1).padStart(4, '0')}`; };
const SEV = ['Low', 'Minor', 'Moderate', 'High', 'Critical'];
export function renderReport(site, doc, runId, { base = '/', evidence = null, complete = false, qa = true } = {}) {
  const R = runOf(site, runId); if (!R) return null;
  const F = site.floors.find(f => f.id === R.floor), Rt = F.routes.find(x => x.id === R.route);
  const rows = doc.items.map(it => ({ it, v: issueInRun(site, it, R) })).filter(x => x.v);
  const isMeas = it => it.category === 'Measurement';
  const fresh = rows.filter(x => x.v.state === 'new' && !isMeas(x.it)), closed = rows.filter(x => x.v.closedHere && x.v.state !== 'new' && !isMeas(x.it));
  const open = rows.filter(x => x.v.state !== 'new' && !x.v.closedBefore && !x.v.closedHere && !isMeas(x.it)), meas = rows.filter(x => isMeas(x.it) && x.v.state === 'new');
  const prev = site.runs.filter(r => r.floor === R.floor && r.route === R.route && r.start < R.start).at(-1);
  const picture = it => { const s = String(it.snapshot || ''); return !s.startsWith('data:') ? s && `${base}run/${esc(R.id)}/${esc(s)}` : /^data:image\/(?:jpeg|png|webp);base64,[\w+/=]+$/.test(s) ? s : ''; };
  // which visit and moment the picture shows: a carried-over issue keeps the picture from the visit that raised it
  const taken = it => { const first = runOf(site, it.firstRun), t = it.t == null ? NaN : Number(it.t); return `<div class="dim taken">${esc([first && first.label, Number.isFinite(t) ? 'video ' + fmtT(t) : ''].filter(Boolean).join(' · '))}</div>`; };
  const thumb = it => (picture(it) ? `<img class="th" src="${picture(it)}" alt="">` : '<div class="th none">no picture</div>') + taken(it);
  const said = c => `${esc(c.by)}: ${esc(c.text)}`;
  const issueRow = ({ it, v }, extra) => {
    const cmts = Array.isArray(it.comments) ? it.comments : [], shown = complete ? cmts : cmts.slice(-3), early = cmts.length - shown.length;
    const cmtHtml = cmts.length ? `<div class="dim">${early ? `+${early} earlier comment${early === 1 ? '' : 's'} · ` : ''}${shown.map(said).join(complete ? '<br>' : ' · ')}</div>` : '';
    return `<tr><td>${thumb(it)}</td><td><a href="${base}run/${esc(R.id)}/#note=${it.num}&amp;id=${encodeURIComponent(it.id)}">#${it.num}</a></td><td>${esc(it.category)}<div class="dim">${esc(SEV[(it.severity || 1) - 1] || '')}</div></td>
    <td>${esc(it.notes || '')}${it.author ? `<div class="dim">noted by ${esc(it.author)}</div>` : ''}${cmtHtml}</td>${extra(it, v)}</tr>`;
  };
  const table = (title, list, head, extra, empty) => `<h2>${title} <span class="n">${list.length}</span></h2>` + (list.length ? `<table class="iss"><tr><th>Picture</th><th>#</th><th>Category</th><th>Note</th>${head}</tr>${list.map(x => issueRow(x, extra)).join('')}</table>` : `<p class="dim">${empty}</p>`);
  const pending = open.filter(x => x.v.state === 'not checked').length;
  const missed = missedStops(site, R), missing = missed.map(s => s.name || 'Stop '+s.n);
  const checks = [R.apart ? `The map of this visit (${R.map}) is not lined up with the floor plan (${F.map}) yet, so its stops and earlier issues can't be placed` : '', missing.length ? 'Missed · '+missing.join(', ') : '', pending ? pending+' open issues still need a check' : '', R.verdict && /warn|fail/i.test(R.verdict) ? 'Review processing checks' : ''].filter(Boolean);
  const stopRows = Rt.stops.map(s => { const m = R.stops.find(q => q.n === s.n);
    return `<tr class="${missed.includes(s) ? 'miss' : ''}"><td>${s.n}</td><td>${s.name ? esc(s.name) : '<span class="dim">not named</span>'}</td><td>${m ? 'reached' : missed.includes(s) ? '<b>missed</b>' : 'not known'}</td><td>${m ? fmtT(m.t) : ''}</td><td>${m && m.d !== null ? (m.d * 100).toFixed(0) + ' cm' : ''}</td>
      <td>${m ? `<a href="${base}compare.html?run=${esc(R.id)}&stop=${s.n}"><img class="th" src="${base}thumb/${esc(R.id)}/${m.frame}.jpg" alt=""></a>` : ''}</td></tr>`; }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(site.name)} · ${esc(F.name)} · ${esc(R.label)} - run report</title>
<style>
 .review { margin:16px 0; border-left:3px solid #ce8721; padding:8px 12px; background:#fff7e7; color:#754307; }
 .review strong { margin-right:12px; }
 body { font: 13px/1.5 "Segoe UI", system-ui, sans-serif; color: #1b1f27; margin: 32px auto; max-width: 960px; padding: 0 24px; background: #fff; }
 .eyebrow { font-size: 12px; color: #687080; letter-spacing: .02em; } h1 { font-size: 22px; margin: 2px 0 0; font-weight: 600; line-height: 1.3; }
 .when { color: #3c4350; font-size: 14px; margin-top: 2px; }
 h2 { font-size: 14px; margin: 28px 0 10px; padding-bottom: 6px; border-bottom: 1px solid #dde1e8; display: flex; align-items: center; gap: 8px; font-weight: 600; }
 .n { background: #eef0f4; color: #3c4350; border-radius: 10px; padding: 0 8px; font-size: 12px; font-weight: 600; } .dim { color: #687080; font-size: 12px; }
 .tiles { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 20px 0 4px; }
 .tile { border: 1px solid #dde1e8; border-radius: 12px; padding: 12px 14px; } .tile .k { font-size: 12px; color: #687080; } .tile .v { font-size: 24px; font-weight: 600; line-height: 1.2; margin-top: 2px; font-variant-numeric: tabular-nums; }
 .tile.warn { border-color: #f1c6c2; background: #fdf3f2; } .tile.warn .v { color: #b3261e; }
 table { border-collapse: collapse; width: 100%; } td, th { text-align: left; padding: 8px; border-bottom: 1px solid #e8ebf0; vertical-align: top; } th { font-size: 11px; color: #687080; font-weight: 600; padding-top: 0; }
 .facts td { padding: 6px 8px; } .facts td:first-child { color: #687080; width: 180px; padding-left: 0; }
 .th { width: 120px; height: 68px; object-fit: cover; border-radius: 6px; display: block; background: #eef0f4; } .none { font-size: 11px; color: #99a; text-align: center; line-height: 68px; }
 tr.miss td { color: #b3261e; } .state { font-weight: 600; } .warn { color: #b3261e; } a { color: #0b62c4; text-decoration: none; } a:hover { text-decoration: underline; }
 .bar { display: flex; gap: 8px; margin: 14px 0 0; flex-wrap: wrap; } .bar a { font-size: 12px; display: inline-flex; align-items: center; height: 30px; padding: 0 12px; border: 1px solid #dde1e8; border-radius: 8px; color: #1b1f27; text-decoration: none; } .bar a:hover { background: #f3f5f8; }
 table.iss td:first-child, table.iss th:first-child { width: 136px; padding-left: 0; } table.iss td:nth-child(2) { width: 40px; } .stops td:first-child, .stops th:first-child { width: 48px; } .stops td:last-child { width: 136px; }
${complete ? ' @media print, (min-width: 641px) { .th { width: 240px; height: 135px; } .none { line-height: 135px; } table.iss td:first-child, table.iss th:first-child { width: 256px; } .stops td:last-child { width: 256px; } }\n' : ''} .foot { margin-top: 32px; padding-top: 12px; border-top: 1px solid #e8ebf0; }
 @media (max-width: 640px) { body { margin: 16px auto; padding: 0 14px; } .tiles { grid-template-columns: repeat(2, 1fr); } .facts td:first-child { width: 120px; } .th { width: 88px; height: 50px; } td, th { padding: 6px 4px; } }
 @media print { .bar { display: none; } body { margin: 0 auto; padding: 0; } a { color: inherit; text-decoration: none; } h2 { break-after: avoid; } tr, .tile { break-inside: avoid; } }
</style></head><body>
<div class="eyebrow">${esc(site.name)} · Run report</div>
<h1>${esc(F.name)} · ${esc(Rt.name)}</h1>
<div class="when">${esc(R.label)} · ${esc(R.kind)} run · ${fmtDur(R.duration)}</div>
<div class="bar"><a href="${base}">Site page</a><a href="${base}run/${esc(R.id)}/">Open this run in the 360 viewer</a><a href="javascript:print()">Print / save as PDF</a></div>
<div class="tiles">
<div class="tile${R.stopsReached < R.stopsTotal ? ' warn' : ''}"><div class="k">Stops reached</div><div class="v">${R.apart && !R.stopsTotal ? 'Not known' : `${R.stopsReached} of ${R.stopsTotal}`}</div></div>
<div class="tile"><div class="k">New issues</div><div class="v">${fresh.length}</div></div>
<div class="tile${open.some(x => x.v.state === 'not checked') ? ' warn' : ''}"><div class="k">Still open</div><div class="v">${open.length}</div></div>
<div class="tile"><div class="k">Closed this run</div><div class="v">${closed.length}</div></div>
</div>
${checks.length ? `<div class="review"><strong>Follow up</strong> ${checks.map(esc).join(' &nbsp; / &nbsp; ')}</div>` : ''}
<h2>Run</h2><table class="facts">
<tr><td>Start - end</td><td>${esc(R.start.replace('T', ' '))} - ${esc(R.end.slice(11, 16))} (${fmtDur(R.duration)})</td></tr>
<tr><td>Kind</td><td>${esc(R.kind)} run${prev ? `, previous run on this route ${esc(prev.label)}` : ', first run on this route'}</td></tr>
<tr><td>Map</td><td>${esc(R.map || evidence?.mapSource || 'Unconfirmed')}${R.apart ? `. Not lined up with ${esc(F.map)}, the map of the floor plan` : F.map && R.map && F.map !== R.map ? `. Lined up with ${esc(F.map)}, the map of the floor plan${F.maps?.[R.map]?.rms ? ` (walls agree within about ${Math.round(F.maps[R.map].rms * 100)} cm)` : ''}` : ''}</td></tr>
${evidence ? `<tr><td>Source</td><td>${esc(evidence.still || 'Unavailable')}${evidence.front ? ' · front camera' : ''}${evidence.rear ? ' · rear camera' : ''}${evidence.cut ? ' · clip '+Number(evidence.cut.from).toFixed(2)+'–'+Number(evidence.cut.to).toFixed(2)+' s' : ''}</td></tr>` : ''}
<tr><td>Processing check</td><td>${R.verdict ? esc(R.verdict) : 'not recorded'}${qa && R.report ? ` · <a href="${base}run/${esc(R.id)}/session/${esc(R.report)}">QA report</a>` : ''}</td></tr>
<tr><td>Point cloud</td><td>${evidence && !evidence.hasCloud ? 'Unavailable' : 'Mapping run · '+esc(evidence?.mapped?.slice(0,10) || R.map || 'date unknown') + (R.kind === 'Route' ? '. Measurements describe the mapping day. Changes since then may be absent.' : '')}</td></tr>
</table>
${evidence?.lengths?.length ? `<h2>Saved measurements <span class="n">${evidence.lengths.length}</span></h2>
<table><tr><th>Ruler</th><th>Label</th><th>Distance</th><th>Estimated precision</th></tr>
${evidence.lengths.map(m=>`<tr><td>#${esc(m.num)}</td><td>${esc(m.label || '—')}${m.map ? `<div class="dim">on the earlier map ${esc(m.map)}</div>` : ''}</td><td>${esc(m.length)} m</td><td>${m.error === null ? 'Unknown' : '±'+esc(m.error)+' cm'}</td></tr>`).join('')}</table>
<p class="dim">Estimates exclude map error. Verify critical dimensions on site.</p>` : ''}
<h2>Stops${R.apart && !R.stopsTotal ? '' : ` <span class="n">${R.stopsReached} / ${R.stopsTotal}</span>`}</h2>
${Rt.stops.length ? `<table class="stops"><tr><th>Stop</th><th>Name</th><th>Status</th><th>Video time</th><th>From the stop</th><th>Still</th></tr>${stopRows}</table>` : '<p class="dim">No stops on this route yet.</p>'}
${table('New this run', fresh, '<th>Status</th>', it => `<td>${esc(it.status)}</td>`, 'No new issues raised in this run.')}
${table('Still open', open, '<th>This run</th><th>Open for</th>', (it, v) => `<td class="state ${v.state === 'not checked' ? 'warn' : ''}">${esc(OBS_LABEL[v.state] || v.state)}${v.obs ? `<div class="dim">by ${esc(v.obs.by)}${v.obs.note ? ': ' + esc(v.obs.note) : ''}</div>` : ''}</td><td>${v.daysOpen} day${v.daysOpen === 1 ? '' : 's'}<div class="dim">since ${esc((runOf(site, it.firstRun) || {}).label || '?')}</div></td>`, 'Nothing carried over from earlier runs.')}
${table('Closed this run', closed, '<th>Closed by</th>', it => `<td>${it.closed && it.closed.by ? esc(it.closed.by) : '<span class="warn">no name typed</span>'}${it.closed && it.closed.note ? `<div class="dim">${esc(it.closed.note)}</div>` : ''}</td>`, 'No issues closed in this run.')}
${meas.length ? table('Measurements', meas, '', () => '', '') : ''}
<p class="dim foot">Made by Robot360 ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC. Issue states are what a person marked while looking at this run; nothing is closed automatically.</p>
</body></html>`;
}
export function writeReports(siteDir, site, doc) {
  mkdirSync(join(siteDir, 'reports'), { recursive: true });
  for (const R of site.runs) writeFileSync(join(siteDir, 'reports', `${R.id}.html`), renderReport(site, doc, R.id, { base: 'http://127.0.0.1:8370/' }));
}
