// edges.js - Snap to edges for the ruler (): the edges come from data/edges.json, written by processing
// (lib/edges.mjs), or for runs processed before that are worked out here from the web cloud with the same code
// (edges-core.js). Kinds: corner, end (a wall that stops), jamb / head (door and opening frames), floor / ceiling
// (where a wall meets them) and top (the top edge of a crate, a counter).
// measure.js asks snap(x, y, view, ev): the nearest edge drawn within 14 px (26 px for a finger) of the pointer; a
// corner's or door side's foot / top first. An edge behind a nearer surface is skipped. Exploration and numbers:
// project notes.
(() => {
'use strict';
const V = window.__viewer, SC = window.__scene, C = window.__cloud;
if (!V || !SC) return;
const { T, D2R, st } = V;
const { CAM } = SC;
const RES = 0.03;
let S = null, loading = null, again = 0, from = '';   // { lines, openings, ... }
// Working the edges out takes a second or more, so it is done beside the page (edges-core.js as a worker): the view keeps
// moving when Measure is pressed. On the page itself only where a worker cannot start.
const core = document.querySelector('script[src*="edges-core.js"]');
const beside = cloud => new Promise(done => {
  let w;
  try { w = new Worker(core.src); } catch { done(null); return; }
  const end = found => { w.terminate(); done(found); };
  w.onmessage = ev => end(ev.data); w.onerror = () => end(null);
  w.postMessage({ cloud, floorZ: CAM.floorZ, ceilZ: CAM.ceilZ });
});
// from the cloud, or written by the newest edge finder (version 2 could put a door side over the door)
const current = () => from === 'cloud' || S?.version >= window.R360Edges?.version;
// first use: data/edges.json if processing wrote it, else work them out from the cloud (once the cloud is loaded)
function load() {
  if (loading) return loading;
  const file = T.edges && !S ? fetch(T.edges).then(r => r.ok ? r.json() : null).catch(() => null) : Promise.resolve(null);
  loading = file.then(async d => {
    if (!S && d && Array.isArray(d.lines)) { S = d; from = 'file'; }
    if (!current()) {
      await SC.loadCloud();
      if (!SC.cloud) { loading = null; again = performance.now() + 5000; }   // no connection: a later use tries again
      else if (window.R360Edges) { const found = await beside(SC.cloud); if (!current()) S = found || window.R360Edges.build(SC.cloud, CAM); from = 'cloud'; }
    }
    if (S && V.hooks && typeof window.__measure === 'object' && window.__measure.redraw) window.__measure.redraw();
    return S;
  });
  return loading;
}
const get = () => { if (!current() && performance.now() > again) load(); return S; };
// A click that places a point has to snap: when the worker is not done yet, the page works the edges out after all.
function forClick(ev) {
  if (/up$|^click$/.test(ev?.type) && !current() && SC.cloud && window.R360Edges) { S = window.R360Edges.build(SC.cloud, CAM); from = 'cloud'; }
  return get();
}
// ready before the first Measure, once the view has settled (not when saving data: Measure asks for them then)
V.firstPicture.then(() => setTimeout(() => { if (!V.savingData()) load(); }, 2000));

// ---------------- snapping ----------------
const NAME = { corner: 'wall corner', end: 'wall end', jamb: 'door side', head: 'door head', floor: 'wall-floor line', ceiling: 'wall-ceiling line', top: 'top edge' };
const PX = ev => ev && ev.pointerType && ev.pointerType !== 'mouse' ? 26 : 14;
function rayAt(x, y, view) {
  if (view === 'cloud') { const r = C && C.ray(x, y); return r ? { o: r.o, u: r.d } : null; }
  const cam = SC.camAt(st.frame), [lon, lat] = SC.screenToDir(x, y), a = lon * D2R, b = lat * D2R, d = [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)];
  const s = Math.sin(cam.K), c = Math.cos(cam.K);
  return { o: [cam.x, cam.y, cam.z], u: [s * d[0] + c * d[2], -c * d[0] + s * d[2], d[1]], cam, dir: [lon, lat] };
}
function closestOnSeg(o, u, a, b) {   // point on a-b nearest the ray o + t u, and t
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [o[0] - a[0], o[1] - a[1], o[2] - a[2]];
  const dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], du = d[0] * u[0] + d[1] * u[1] + d[2] * u[2], wd = w[0] * d[0] + w[1] * d[1] + w[2] * d[2], wu = w[0] * u[0] + w[1] * u[1] + w[2] * u[2];
  const den = dd - du * du; let s = den > 1e-9 ? (wd - du * wu) / den : 0; s = Math.max(0, Math.min(1, s));
  const p = [a[0] + d[0] * s, a[1] + d[1] * s, a[2] + d[2] * s], t = (p[0] - o[0]) * u[0] + (p[1] - o[1]) * u[1] + (p[2] - o[2]) * u[2];
  return { p, t };
}
function screenDist(P, a, b, x, y) {   // distance on screen from (x, y) to the projected segment (sampled)
  let best = Infinity, prev = null;
  for (let k = 0; k <= 20; k++) {
    const t = k / 20, s = P([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    if (s && prev) { const ex = s[0] - prev[0], ey = s[1] - prev[1], L2 = ex * ex + ey * ey; let q = L2 ? ((x - prev[0]) * ex + (y - prev[1]) * ey) / L2 : 0; q = Math.max(0, Math.min(1, q)); best = Math.min(best, Math.hypot(prev[0] + q * ex - x, prev[1] + q * ey - y)); }
    prev = s;
  }
  return best;
}
// the depth of the first surface along the ray (to skip edges hidden behind it)
function surfaceT(R, view, x, y) {
  if (view === 'cloud') { const h = C.pick(x, y); return h ? Math.hypot(h.p[0] - R.o[0], h.p[1] - R.o[1], h.p[2] - R.o[2]) : Infinity; }
  const h = SC.raycast(R.cam, R.u); return h ? h.t : Infinity;
}
function snap(x, y, view, ev) {
  const s = forClick(ev); if (!s) return null;
  const R = rayAt(x, y, view); if (!R) return null;
  const P = view === 'cloud' ? p => C.project(p) : p => SC.project(p), lim = PX(ev);
  const cand = [];
  for (const L of s.lines) {
    const mx = (L.a[0] + L.b[0]) / 2, my = (L.a[1] + L.b[1]) / 2;
    if (Math.hypot(mx - R.o[0], my - R.o[1]) > 25 + Math.hypot(L.b[0] - L.a[0], L.b[1] - L.a[1])) continue;
    const d = screenDist(P, L.a, L.b, x, y); if (d <= lim) cand.push({ L, d });
  }
  if (!cand.length) return null;
  cand.sort((p, q) => p.d - q.d);
  const surf = surfaceT(R, view, x, y);
  // not behind the surface the pointer is on (generous: a ray that runs along a wall meets its own points early)
  const seen = t => t >= 0.3 && t <= surf + 0.3 + 0.1 * t;
  // 1. a corner's (or opening side's) foot or top under the pointer: that exact point (a little wider catch)
  let best = null;
  for (const c of cand) {
    if (c.L.kind !== 'corner' && c.L.kind !== 'end' && c.L.kind !== 'jamb') continue;
    for (const [p, at] of [[c.L.a, c.L.a[2] === CAM.floorZ ? 'floor' : 'bottom'], [c.L.b, c.L.b[2] === CAM.ceilZ ? 'ceiling' : 'top']]) {
      const S2 = P(p); if (!S2) continue; const d = Math.hypot(S2[0] - x, S2[1] - y); if (d > lim) continue;
      const t = Math.hypot(p[0] - R.o[0], p[1] - R.o[1], p[2] - R.o[2]); if (!seen(t)) continue;
      if (!best || d < best.d) best = { d, p, t, kind: c.L.kind + '@' + at, sd: c.L.sd, open: c.L.open };
    }
  }
  if (best) return out(best.p, best.t, best.kind, best.sd, R, best.open);
  // 2. the nearest line on screen. On a floor / ceiling / top line the point along it is where the ray meets that
  // height (the closest point to the ray slides far along a line seen end-on, test capture: 0.5 m off at 4 m)
  for (const c of cand) {
    if (c.d > lim * 0.75 && cand.some(o => o !== c && o.d < c.d)) continue;
    let q;
    if (c.L.a[2] === c.L.b[2] && Math.abs(R.u[2]) > 0.06) {
      const t = (c.L.a[2] - R.o[2]) / R.u[2]; if (t < 0.3) continue;
      const h = [R.o[0] + R.u[0] * t, R.o[1] + R.u[1] * t], d = [c.L.b[0] - c.L.a[0], c.L.b[1] - c.L.a[1]], L2 = d[0] * d[0] + d[1] * d[1];
      const k = Math.max(0, Math.min(1, ((h[0] - c.L.a[0]) * d[0] + (h[1] - c.L.a[1]) * d[1]) / L2)), p = [c.L.a[0] + d[0] * k, c.L.a[1] + d[1] * k, c.L.a[2]];
      if (Math.hypot(p[0] - h[0], p[1] - h[1]) > 0.25 + 0.03 * t) continue;   // the ray meets that height far from the line
      q = { p, t: Math.hypot(p[0] - R.o[0], p[1] - R.o[1], p[2] - R.o[2]) };
    } else q = closestOnSeg(R.o, R.u, c.L.a, c.L.b);
    if (!seen(q.t)) continue;
    return out(q.p, q.t, c.L.kind, c.L.sd, R, c.L.open);
  }
  return null;
}
function out(p, t, kind, sd, R, open) {
  const r3 = v => Math.round(v * 1000) / 1000, err = Math.hypot(RES / 2, sd);
  return { p: p.map(r3), src: 'lidar', err: r3(err), range: r3(t), snapped: 'edge', kind, ...(open ? { open } : {}), ...(R.dir ? { dir: R.dir } : {}) };
}
const label = kind => { const [k, at] = kind.split('@'), n = k === 'corner' ? 'corner' : NAME[k] || k; return at ? (k === 'jamb' && at === 'top' ? 'top of the door side' : `${n} at the ${at}`) : n; };
// a coarse depth panorama of the map from the 360 camera at frame f (0.5 deg cells, nearest point, widened by one cell):
// the edges drawn on the 360 view leave out what is behind a nearer surface
let depth = null;
function depthAt(f) {
  if (depth && depth.f === f) return depth;
  const P = SC.cloud, cam = SC.camAt(f), W = 720, H = 360, d = new Float32Array(W * H).fill(Infinity), s = Math.sin(cam.K), c = Math.cos(cam.K);
  const near = SC.index.around(cam.x, cam.y, 30);
  for (let j = 0; j < near.length; j += 2) for (let k = near[j]; k < near[j + 1]; k += 3) {
    const vx = P[k] - cam.x, vy = P[k + 1] - cam.y, vz = P[k + 2] - cam.z, r = Math.hypot(vx, vy, vz); if (r < 0.3 || r > 30) continue;
    const dx = s * vx - c * vy, dz = c * vx + s * vy, u = Math.floor((Math.atan2(dx, dz) / (2 * Math.PI) + 0.5) * W) % W, v = Math.min(H - 1, Math.floor((0.5 - Math.asin(vz / r) / Math.PI) * H)), i = v * W + u;
    if (r < d[i]) d[i] = r;
  }
  const e = new Float32Array(W * H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) { let m = Infinity; for (let dv = -1; dv <= 1; dv++) { const vv = v + dv; if (vv < 0 || vv >= H) continue; for (let du = -1; du <= 1; du++) { const x = d[vv * W + (u + du + W) % W]; if (x < m) m = x; } } e[v * W + u] = m; }
  depth = { f, cam, W, H, d: e, s, c };
  return depth;
}
function visible360(D, p) {
  const vx = p[0] - D.cam.x, vy = p[1] - D.cam.y, vz = p[2] - D.cam.z, r = Math.hypot(vx, vy, vz);
  const dx = D.s * vx - D.c * vy, dz = D.c * vx + D.s * vy, u = Math.floor((Math.atan2(dx, dz) / (2 * Math.PI) + 0.5) * D.W) % D.W, v = Math.min(D.H - 1, Math.floor((0.5 - Math.asin(vz / r) / Math.PI) * D.H));
  return r <= D.d[v * D.W + u] + 0.25 + 0.03 * r;
}
// faint lines for the snappable edges near the camera / eye (drawn while measuring with snapping on)
function draw(ctx, view, P, line) {
  const s = get(); if (!s) return;
  const D = view === '360' ? depthAt(st.frame) : null;
  const R = view === 'cloud' ? (C && C.ray(innerWidth / 2, innerHeight / 2)) : null, cam = view === '360' ? SC.camAt(st.frame) : null;
  const o = cam ? [cam.x, cam.y] : R ? R.o : null;
  ctx.save(); ctx.lineWidth = 1.5; ctx.setLineDash([4, 4]);
  for (const L of s.lines) {
    if (o && Math.min(Math.hypot(L.a[0] - o[0], L.a[1] - o[1]), Math.hypot(L.b[0] - o[0], L.b[1] - o[1])) > 9) continue;
    ctx.strokeStyle = L.kind === 'corner' ? 'rgba(255,90,90,.75)' : L.kind === 'jamb' || L.kind === 'head' ? 'rgba(110,240,160,.85)' : L.kind === 'end' ? 'rgba(230,90,255,.7)' : 'rgba(120,220,255,.55)';
    // in pieces: the visible parts only (360 view), clipped to what is in front of the eye
    const n = 40; let run = [];
    const flush = () => { if (run.length >= 2) { ctx.beginPath(); run.forEach((q, k) => k ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])); ctx.stroke(); } run = []; };
    for (let k = 0; k <= n; k++) {
      const t = k / n, q = [L.a[0] + (L.b[0] - L.a[0]) * t, L.a[1] + (L.b[1] - L.a[1]) * t, L.a[2] + (L.b[2] - L.a[2]) * t];
      const S2 = (!D || visible360(D, q)) ? P(q) : null; if (S2) run.push(S2); else flush();
    }
    flush();
  }
  ctx.restore();
}
// a door / opening's width when both ends of a measurement are on its two sides
const opening = id => S && S.openings ? S.openings.find(o => o.id === id) || null : null;
window.__edges = { snap, draw, label, opening, load, get structure() { return get(); }, get from() { return from; } };
})();
