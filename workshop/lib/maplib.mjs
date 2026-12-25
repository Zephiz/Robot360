// Map library: Sync_Workspace\maps\<site>\<floor>\<robot map folder>\ (project notes, section 3).
// Every robot map is kept as its own dated copy (the robot names its folders <name>-<date>-<time>) and is never written
// over: saving a map that is already there with the same files says so and writes nothing; different files stop with
// an error. Per floor, floor.json says which map is in use for route runs, every map saved, and map-to-map alignments
// (a re-mapped floor has a new coordinate frame; the alignment says how the older map sits in the newer one).
// Nothing here talks to the robot: maps come from a session's robot\ copy (the wizard's Collect step) or a folder.
import { readFileSync, writeFileSync, existsSync, readdirSync, mkdirSync, statSync, cpSync, renameSync, rmSync, openSync, readSync, closeSync } from 'node:fs';
import { join, basename, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { readMap, readPgm } from './map.mjs';
import { fitAlign } from './bim.mjs';
import { saveImage } from './util.mjs';
import { writeJsonAtomic } from './site.mjs';
import { SAME, chain, invert } from './mapframe.mjs';
import { keptPlan } from './plan.mjs';

export const SAFE = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const readJson = (f, d = null) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { if(e.code==='ENOENT')return d; throw e; } };
const D2R = Math.PI / 180;

// ---------------------------------------------------------------- names
// "example-L2-20000101-120000" / "map-20261203-162418": the robot's date and time in the folder name
export function mapDate(name) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(name || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}
export function floorDir(root, site, floor) {
  if (!SAFE.test(site || '') || !SAFE.test(floor || '')) throw new Error(`Site and floor must be letters, digits, ".", "-" or "_" (got "${site}" / "${floor}").`);
  return join(root, site, floor);
}

// ---------------------------------------------------------------- files
function files(dir) {            // every file below dir, hidden ones (.sessions) included, as relative paths
  const out = [];
  const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(p); } };
  walk(dir); return out.map(p => relative(dir, p).split(sep).join('/')).filter(f => f !== 'map.json').sort();
}
const sha = f => createHash('sha256').update(readFileSync(f)).digest('hex');
export function manifest(dir) { return files(dir).map(f => ({ f, size: statSync(join(dir, f)).size, sha256: sha(join(dir, f)) })); }
const sameManifest = (a, b) => a.length === b.length && a.every((x, i) => x.f === b[i].f && x.size === b[i].size && x.sha256 === b[i].sha256);

function pcdHeader(file) {
  const fd = openSync(file, 'r'), buf = Buffer.alloc(4096); readSync(fd, buf, 0, 4096, 0); closeSync(fd);
  const txt = buf.toString('latin1'), end = txt.indexOf('\nDATA ');
  if (end < 0) return null;
  const head = txt.slice(0, txt.indexOf('\n', end + 1) + 1), get = k => (new RegExp(`^${k} (.+)$`, 'm').exec(head) || [])[1];
  const size = (get('SIZE') || '').split(' ').map(Number), count = (get('COUNT') || '').split(' ').map(Number);
  const pointBytes = size.reduce((s, v, i) => s + v * (count[i] || 1), 0);
  return { points: Number(get('POINTS')), data: get('DATA'), headBytes: Buffer.byteLength(head, 'latin1'), pointBytes };
}

// A map folder that processing can use: grid (yaml + pgm that opens), point cloud with all its points, mapping path.
export function checkMap(dir) {
  const problems = [], info = {};
  if (!existsSync(join(dir, 'occ_grid.yaml'))) return { ok: false, problems: ['occ_grid.yaml missing'], info };
  try {
    const m = readMap(dir, { needPoses: false });
    info.grid = { W: m.W, H: m.H, res: m.res, origin: m.origin, widthM: +(m.W * m.res).toFixed(1), heightM: +(m.H * m.res).toFixed(1) };
    if (m.px.length < m.W * m.H) problems.push(`${basename(m.pgm)} is cut short (${m.px.length} of ${m.W * m.H} pixels)`);
    info.poses = m.poses.length; info.mappingSessions = m.posesFile ? m.extraSessions + 1 : 0;
    if (m.poses.length) info.pathM = +m.poses.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - m.poses[i].x, p.y - m.poses[i].y), 0).toFixed(1);
    if (m.poses.length) info.mappingS = +(m.poses.at(-1).t - m.poses[0].t).toFixed(1);
  } catch (e) { problems.push(`grid: ${e.message}`); }
  const pcd = join(dir, 'full_cloud.pcd');
  if (!existsSync(pcd)) problems.push('full_cloud.pcd missing');
  else {
    const h = pcdHeader(pcd), size = statSync(pcd).size;
    if (!h || !Number.isFinite(h.points)) problems.push('full_cloud.pcd: header not readable');
    else {
      info.points = h.points;
      if (h.data === 'binary' && size < h.headBytes + h.points * h.pointBytes) problems.push(`full_cloud.pcd is cut short (${size} bytes, ${h.headBytes + h.points * h.pointBytes} expected for ${h.points} points)`);
    }
  }
  if (!info.mappingSessions) problems.push('no .sessions/*/poses.txt (the mapping path): copy the whole folder, hidden ones included');
  return { ok: !problems.length, problems, info };
}

// ---------------------------------------------------------------- floor.json
export function readFloor(root, site, floor) {
  const f = join(floorDir(root, site, floor), 'floor.json');
  return { site, floor, inUse: null, maps: [], aligns: [], history: [], ...(readJson(f) || {}) };
}
function writeFloor(root, F) { writeJsonAtomic(join(floorDir(root, F.site, F.floor), 'floor.json'), F, { backup: true }); }   // previous kept as floor.bak.json

// ---------------------------------------------------------------- save (never overwrite)
// src: a robot map folder (the session's robot\<map> copy). Returns status saved | same | conflict.
export function saveMap(root, src, { site = undefined, floor = undefined, session = null, madeBy = 'wizard', note = '', use = undefined } = {}) {
  const name = basename(src);
  if (!SAFE.test(name)) throw new Error(`Map folder name "${name}" has characters the library does not take.`);
  const chk = checkMap(src);
  if (!chk.ok) return { ok: false, status: 'bad', name, out: `${name} is not a complete map, so it was not saved:\n  ${chk.problems.join('\n  ')}` };
  const fdir = floorDir(root, site, floor), dest = join(fdir, name), man = manifest(src);
  if (existsSync(dest)) {
    const have = (readJson(join(dest, 'map.json')) || {}).files || manifest(dest);
    if (sameManifest(have, man)) return { ok: true, status: 'same', name, dest, info: chk.info, out: `${name} is already in the map library (same files), nothing written.` };
    return { ok: false, status: 'conflict', name, dest, out: `A different map with the name ${name} is already in the library (${dest}). It is never written over: look at both and rename one by hand.` };
  }
  // another floor holding the same map name is fine (one robot map can serve two floor ids); same floor only once
  mkdirSync(fdir, { recursive: true });
  const part = dest + '.part'; rmSync(part, { recursive: true, force: true });
  cpSync(src, part, { recursive: true });
  const copied = manifest(part);
  if (!sameManifest(copied, man)) { rmSync(part, { recursive: true, force: true }); return { ok: false, status: 'bad', name, out: `The copy of ${name} does not match the original (sizes or SHA-256), nothing kept. Try again.` }; }
  const meta = { name, site, floor, robotDate: mapDate(name), savedAt: new Date().toISOString(), madeBy, session, note, ...chk.info, files: man };
  writeFileSync(join(part, 'map.json'), JSON.stringify(meta, null, 1));
  renameSync(part, dest);
  const F = readFloor(root, site, floor), first = !F.inUse;
  F.maps = [...F.maps.filter(m => m.name !== name), { name, robotDate: meta.robotDate, savedAt: meta.savedAt, session, madeBy }].sort((a, b) => String(a.robotDate).localeCompare(String(b.robotDate)));
  F.history.push({ at: meta.savedAt, what: 'saved', map: name, session });
  // a joined map knows how each map in it lines up with it, so nobody has to line those up again
  for (const { name: from, link } of readJson(join(dest, 'recipe.json'))?.sections || []) if (link && from !== name && SAFE.test(from))
    F.aligns.push({ from, to: name, theta: link.theta, tx: link.tx, ty: link.ty, rms: link.rms, verdict: 'good', by: 'joined', at: meta.savedAt, accepted: true });
  if (use ?? first) { F.history.push({ at: meta.savedAt, what: 'in use', map: name, was: F.inUse }); F.inUse = name; }
  writeFloor(root, F);
  return { ok: true, status: 'saved', name, dest, info: chk.info, inUse: F.inUse, previous: first ? null : F.maps.filter(m => m.name !== name).at(-1)?.name || null,
    out: `${name} saved in the map library (${dest}): ${man.length} files, sizes and SHA-256 checked.${first ? ` First map of ${site} ${floor}: in use for its route runs.` : ''}` };
}

export function useMap(root, site, floor, name) {
  const F = readFloor(root, site, floor);
  if (!F.maps.some(m => m.name === name)) throw new Error(`${name} is not in the library for ${site} ${floor}. Save it first.`);
  if (F.inUse === name) return { ok: true, out: `${name} is already the map in use for ${site} ${floor}.`, floor: F };
  F.history.push({ at: new Date().toISOString(), what: 'in use', map: name, was: F.inUse }); const was = F.inUse; F.inUse = name; writeFloor(root, F);
  return { ok: true, out: `${site} ${floor} now uses ${name} for route runs${was ? ` (was ${was}; it stays in the library)` : ''}.`, floor: F };
}

export function listLibrary(root) {
  const out = []; if (!existsSync(root)) return out;
  for (const s of readdirSync(root, { withFileTypes: true })) {
    if (!s.isDirectory() || !SAFE.test(s.name) || s.name.startsWith('_')) continue;
    for (const f of readdirSync(join(root, s.name), { withFileTypes: true })) {
      if (!f.isDirectory() || !SAFE.test(f.name)) continue;
      const F = readFloor(root, s.name, f.name);
      F.maps = F.maps.map(m => ({ ...m, ...(() => { const j = readJson(join(root, s.name, f.name, m.name, 'map.json')) || {}; return { grid: j.grid, points: j.points, pathM: j.pathM, note: j.note }; })() }));
      out.push(F);
    }
  }
  return out;
}

// ---------------------------------------------------------------- map-to-map alignment (after a floor is mapped again)
// Finds how map `from` (older) sits in map `to` (newer) from their floor plans alone: walls of `from` are turned in 2 deg
// steps and slid over the walls of `to` (FFT cross-correlation on a 0.2 m grid), the best few placements are refined
// with ICP on 0.05-0.1 m wall points, and the one with the most walls on walls wins. p_to = R(theta) p_from + (tx, ty).
// The fit is a proposal: the overlay picture is for a person to check, and only an accepted alignment is used.
// source: a map folder, or a plan that was read already (lib/plan.mjs)
function wallPoints(source, cell) {
  const m = typeof source === 'string' ? readMap(source, { needPoses: false }) : source, seen = new Set(), pts = [];
  for (let v = 0; v < m.H; v++) for (let u = 0; u < m.W; u++) {
    if (m.px[v * m.W + u] > 50) continue;                       // occupied cells are dark (free 254, unknown 205)
    const x = m.origin[0] + (u + 0.5) * m.res, y = m.origin[1] + (m.H - 1 - v + 0.5) * m.res, k = Math.round(x / cell) + ',' + Math.round(y / cell);
    if (!seen.has(k)) { seen.add(k); pts.push([x, y]); }
  }
  return { m, pts };
}
function fft1(re, im, inv) {          // in place, length a power of two
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) {
      const p = i + k, q = p + len / 2, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
      re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } }
  }
}
function fft2(re, im, N, inv) {
  const r = new Float64Array(N), i = new Float64Array(N);
  for (let y = 0; y < N; y++) { const o = y * N; for (let x = 0; x < N; x++) { r[x] = re[o + x]; i[x] = im[o + x]; } fft1(r, i, inv); for (let x = 0; x < N; x++) { re[o + x] = r[x]; im[o + x] = i[x]; } }
  for (let x = 0; x < N; x++) { for (let y = 0; y < N; y++) { r[y] = re[y * N + x]; i[y] = im[y * N + x]; } fft1(r, i, inv); for (let y = 0; y < N; y++) { re[y * N + x] = r[y]; im[y * N + x] = i[y]; } }
}
// nearest-wall lookup on a hash grid of `to` wall points
function nnIndex(pts, cell) {
  const H = new Map(); for (const p of pts) { const k = Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell); (H.get(k) || H.set(k, []).get(k)).push(p); }
  return (x, y, maxD) => { const cx = Math.floor(x / cell), cy = Math.floor(y / cell), r = Math.ceil(maxD / cell); let best = null, bd = maxD;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const L = H.get((cx + dx) + ',' + (cy + dy)); if (L) for (const q of L) { const d = Math.hypot(q[0] - x, q[1] - y); if (d < bd) { bd = d; best = q; } } }
    return best ? { q: best, d: bd } : null; };
}
const apply = (T, p) => { const c = Math.cos(T.theta * D2R), s = Math.sin(T.theta * D2R); return [c * p[0] - s * p[1] + T.tx, s * p[0] + c * p[1] + T.ty]; };
function icp(mov, nn, T0, iters = 30) {
  let T = { ...T0 };
  for (const maxD of [0.6, 0.3, 0.15]) for (let it = 0; it < iters / 3; it++) {
    const pairs = []; for (const p of mov) { const q = apply(T, p), h = nn(q[0], q[1], maxD); if (h) pairs.push({ m: p, r: h.q }); }
    if (pairs.length < 10) break;
    const f = fitAlign(pairs, T.theta * D2R); if (!f) break;
    const moved = Math.abs(f.theta - T.theta) + Math.hypot(f.tx - T.tx, f.ty - T.ty); T = { theta: f.theta, tx: f.tx, ty: f.ty }; if (moved < 1e-4) break;
  }
  return T;
}
function score(mov, nn, T, tol = 0.1) { let hit = 0, sq = 0; for (const p of mov) { const q = apply(T, p), h = nn(q[0], q[1], tol); if (h) { hit++; sq += h.d * h.d; } } return { inliers: hit / mov.length, rms: hit ? Math.sqrt(sq / hit) : null }; }

export function fitMaps(from, to, { step = 2, coarse = 0.2 } = {}) {
  const A = wallPoints(from, 0.1), B = wallPoints(to, 0.05);
  if (A.pts.length < 50 || B.pts.length < 50) throw new Error('Too few walls on one of the two floor plans to line them up.');
  // coarse: rasterise `to` once, `from` per angle, correlate with an FFT
  const bb = pts => pts.reduce((b, p) => [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])], [Infinity, Infinity, -Infinity, -Infinity]);
  const bB = bb(B.pts);
  const cA = A.pts.reduce((c, p) => [c[0] + p[0] / A.pts.length, c[1] + p[1] / A.pts.length], [0, 0]);
  const rad = Math.max(...A.pts.map(p => Math.hypot(p[0] - cA[0], p[1] - cA[1])));
  const span = Math.max(bB[2] - bB[0], bB[3] - bB[1]) + 2 * rad;
  let N = 64; while (N * coarse < span + 2) N *= 2;
  const ox = (bB[0] + bB[2]) / 2 - N * coarse / 2, oy = (bB[1] + bB[3]) / 2 - N * coarse / 2;
  const raster = (pts, X0, Y0) => { const g = new Float64Array(N * N); for (const [x, y] of pts) { const u = Math.floor((x - X0) / coarse), v = Math.floor((y - Y0) / coarse);
    for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) { const uu = u + du, vv = v + dv; if (uu >= 0 && vv >= 0 && uu < N && vv < N) g[vv * N + uu] = Math.max(g[vv * N + uu], du || dv ? 0.5 : 1); } } return g; };
  const Br = raster(B.pts, ox, oy), Bi = new Float64Array(N * N); fft2(Br, Bi, N, false);
  const cands = [];
  for (let a = 0; a < 360; a += step) {
    const c = Math.cos(a * D2R), s = Math.sin(a * D2R);
    // `from` turned about its centre, placed at the middle of the raster; the correlation peak gives the shift
    const rot = A.pts.map(([x, y]) => [c * (x - cA[0]) - s * (y - cA[1]), s * (x - cA[0]) + c * (y - cA[1])]);
    const Ar = raster(rot, -N * coarse / 2, -N * coarse / 2), Ai = new Float64Array(N * N); fft2(Ar, Ai, N, false);
    const Cr = new Float64Array(N * N), Ci = new Float64Array(N * N);
    for (let k = 0; k < N * N; k++) { Cr[k] = Br[k] * Ar[k] + Bi[k] * Ai[k]; Ci[k] = Bi[k] * Ar[k] - Br[k] * Ai[k]; }
    fft2(Cr, Ci, N, true);
    let best = -1, bk = 0; for (let k = 0; k < N * N; k++) if (Cr[k] > best) { best = Cr[k]; bk = k; }
    let du = bk % N, dv = Math.floor(bk / N); if (du >= N / 2) du -= N; if (dv >= N / 2) dv -= N;
    // to = from turned about cA + shift: tx = (ox + du*coarse) + N*coarse/2 - (rot of cA about cA = 0) ... - turn of cA
    const sx = ox + N * coarse / 2 + du * coarse, sy = oy + N * coarse / 2 + dv * coarse;
    cands.push({ theta: a > 180 ? a - 360 : a, tx: sx - (c * cA[0] - s * cA[1]), ty: sy - (s * cA[0] + c * cA[1]), peak: best / (N * N) });
  }
  cands.sort((p, q) => q.peak - p.peak);
  const nn = nnIndex(B.pts, 0.2), sub = A.pts.filter((_, i) => i % Math.max(1, Math.floor(A.pts.length / 4000)) === 0);
  const tried = [];
  for (const c0 of cands.slice(0, 6)) { const T = icp(sub, nn, c0); tried.push({ ...T, ...score(A.pts, nn, T) }); }
  tried.sort((p, q) => q.inliers - p.inliers);
  const best = tried[0];
  // a second, clearly different placement that fits almost as well = a repeating floor plan (long corridor): say so
  const rival = tried.find(t => Math.abs(((t.theta - best.theta + 540) % 360) - 180) > 5 || Math.hypot(t.tx - best.tx, t.ty - best.ty) > 1);
  const ambiguous = !!rival && rival.inliers > best.inliers * 0.85;
  return { theta: +best.theta.toFixed(3), tx: +best.tx.toFixed(3), ty: +best.ty.toFixed(3), inliers: +best.inliers.toFixed(3), rms: best.rms == null ? null : +best.rms.toFixed(3),
    ambiguous, rival: rival ? { theta: +rival.theta.toFixed(1), tx: +rival.tx.toFixed(2), ty: +rival.ty.toFixed(2), inliers: +rival.inliers.toFixed(3) } : null, A, B };
}

// Overlay: `to` plan in grey, its walls black, `from` walls moved by the fit in magenta.
export function drawOverlay(fit, out, S = 2) {
  const { m } = fit.B, W = m.W * S, H = m.H * S, img = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const v = m.px[Math.floor(y / S) * m.W + Math.floor(x / S)], i = (y * W + x) * 3; img[i] = img[i + 1] = img[i + 2] = v <= 50 ? 0 : v >= 250 ? 255 : 215; }
  for (const p of fit.A.pts) {
    const [x, y] = apply(fit, p), u = Math.floor((x - m.origin[0]) / m.res * S), v = Math.floor((m.H - (y - m.origin[1]) / m.res) * S);
    for (let dv = -1; dv <= 1; dv++) for (let du = -1; du <= 1; du++) { const uu = u + du, vv = v + dv; if (uu >= 0 && vv >= 0 && uu < W && vv < H) { const i = (vv * W + uu) * 3; img[i] = 230; img[i + 1] = 0; img[i + 2] = 160; } }
  }
  saveImage(out, W, H, img, 3);
}

// Fit `from` into `to` for one floor, write the overlay, record it in floor.json (not accepted yet). plans: the site's
// folder of plan pictures, for a map that is not in the library.
export function alignMaps(root, site, floor, { from = undefined, to = undefined, plans = null } = {}) {
  const fdir = floorDir(root, site, floor), F = readFloor(root, site, floor);
  const byDate = [...F.maps].sort((a, b) => String(a.robotDate).localeCompare(String(b.robotDate)));
  to ||= F.inUse || byDate.at(-1)?.name; from ||= byDate.filter(m => m.name !== to).at(-1)?.name;
  if (!from || !to) throw new Error(`${site} ${floor} needs two maps in the library to line up (has ${F.maps.length}).`);
  const source = n => { const plan = SAFE.test(n) && (existsSync(join(fdir, n, 'occ_grid.yaml')) ? join(fdir, n) : keptPlan(plans, n)); if (!plan) throw new Error(`${n} is not in the library for ${site} ${floor}, and the site has no floor plan of it.`); return plan; };
  const t0 = Date.now(), fit = fitMaps(source(from), source(to)); mkdirSync(fdir, { recursive: true });
  const pic = `align_${from}__${to}.png`; drawOverlay(fit, join(fdir, pic));
  const verdict = fit.ambiguous ? 'check' : fit.inliers >= 0.6 ? 'good' : fit.inliers >= 0.35 ? 'check' : 'poor';
  const rec = { from, to, theta: fit.theta, tx: fit.tx, ty: fit.ty, inliers: fit.inliers, rms: fit.rms, ambiguous: fit.ambiguous, rival: fit.rival, verdict,
    picture: pic, at: new Date().toISOString(), secs: +((Date.now() - t0) / 1000).toFixed(1), accepted: false };
  F.aligns = [...F.aligns.filter(a => !(a.from === from && a.to === to && !a.accepted)), rec];
  F.history.push({ at: rec.at, what: 'aligned', map: from, to, verdict }); writeFloor(root, F);
  return { ok: true, ...rec, pictureFile: join(fdir, pic),
    out: `${from} -> ${to}: turned ${fit.theta.toFixed(1)} deg, moved ${fit.tx.toFixed(2)} m, ${fit.ty.toFixed(2)} m; ${Math.round(fit.inliers * 100)}% of the older map's walls within 10 cm of the newer map's walls` +
      `${fit.rms != null ? ` (rms ${(fit.rms * 100).toFixed(1)} cm)` : ''}. ${verdict === 'good' ? 'Looks good: check the picture, then accept.' : verdict === 'check' ? (fit.ambiguous ? `Another placement fits almost as well (turned ${fit.rival.theta} deg): check the picture carefully.` : 'Partly matching (the floor changed, or a new area): check the picture.') : 'Poor match: the two maps may not be the same floor.'}` };
}
export function acceptAlign(root, site, floor, from, to) {
  const F = readFloor(root, site, floor), a = [...F.aligns].reverse().find(x => x.from === from && x.to === to);
  if (!a) throw new Error(`No alignment of ${from} to ${to} yet: line them up first.`);
  F.aligns = F.aligns.filter(x => x === a || !((x.from === from && x.to === to) || (x.from === to && x.to === from))); a.accepted = true; delete a.takenBack; a.acceptedAt = new Date().toISOString();
  F.history.push({ at: a.acceptedAt, what: 'alignment accepted', map: from, to }); writeFloor(root, F);
  return { ok: true, out: `Alignment of ${from} to ${to} accepted.`, align: a };
}
// An alignment that turned out wrong no longer counts. It stays in the list as a proposal, so it can be looked at again.
export function takeBackAlign(root, site, floor, from, to) {
  const F = readFloor(root, site, floor), found = F.aligns.filter(x => x.accepted && ((x.from === from && x.to === to) || (x.from === to && x.to === from)));
  if (!found.length) throw new Error(`${from} and ${to} are not lined up directly.`);
  const at = new Date().toISOString(); for (const a of found) Object.assign(a, { accepted: false, takenBack: at });
  F.history.push({ at, what: 'alignment taken back', map: from, to }); writeFloor(root, F);
  return { ok: true, out: `${from} and ${to} are no longer lined up.` };
}
// The accepted transform from map `from` into map `to`: direct, backwards, or through maps in between (a floor mapped
// three times has old -> middle -> new). The fewest steps win, because every step adds its own error. null: no way.
export function alignFor(root, site, floor, from, to) {
  if (from === to) return { ...SAME, via: [], rms: 0 };
  const accepted = readFloor(root, site, floor).aligns.filter(a => a.accepted), seen = new Set([from]);
  let front = [{ map: from, link: SAME, via: [], rms: 0 }];
  while (front.length) {
    const next = [];
    for (const f of front) for (const a of accepted) {
      const map = a.from === f.map ? a.to : a.to === f.map ? a.from : null; if (!map || seen.has(map)) continue;
      seen.add(map);
      const step = { map, link: chain(f.link, a.from === f.map ? a : invert(a)), via: [...f.via, map], rms: Math.hypot(f.rms, a.rms || 0) };
      if (map === to) return { ...step.link, via: step.via.slice(0, -1), rms: +step.rms.toFixed(3) };
      next.push(step);
    }
    front = next;
  }
  return null;
}
export { readPgm };
