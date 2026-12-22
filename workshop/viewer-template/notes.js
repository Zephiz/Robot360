// notes.js - notes (annotations) for the 360 viewer.
// Outline something on the 360 view (or drop a pin), then describe it on a card. With the lidar map each note is
// pinned to the building, so it stays on the thing as the robot moves, hides behind walls, and shows on the floor
// plan. Every note keeps its video time: click the time on the card, in the list or the dot on the timeline to jump.
// serve.mjs saves notes to data/annotations.json and the thumbnails to data/snapshots/<id>.jpg.
(() => {
'use strict';
const V = window.__viewer;
if (!V || !V.hooks) return;
const { T, FPS, D2R, fx, fy, fh, ffwd, fmt, clampF, hooks, st, pv, cv, mapCv, tl } = V;
const MP = T.map;
const CAM = T.camera || { cz: 0.615, dfwd: 0.1, dleft: -0.04, dyaw: -0.4, floorZ: -0.58, ceilZ: 2.15 };
// camera height: fixed on the robot (camera.cz); a run carried by hand can give it per frame (T.camZ, cm);
// V.camDz is the change set by hand in the Display menu (tools.js, "Camera height"), 0 = the pipeline's fit
const camZ = i => (T.camZ ? T.camZ[clampF(i)] / 100 : CAM.cz) + (V.camDz || 0);
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r3 = v => Math.round(v * 1000) / 1000;
const nowIso = () => new Date().toISOString();
const fmtDate = iso => { try { return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };
const hexA = (hex, a) => { const v = parseInt(hex.slice(1), 16); return `rgba(${v >> 16 & 255},${v >> 8 & 255},${v & 255},${a})`; };

const DEFAULT_CATS = [
  ['Observation', '#4fb3ff'], ['Damage', '#ff6b5a'], ['Crack', '#ff9f43'], ['Leak', '#38d9f5'], ['Hazard', '#ff3d7f'],
  ['Debris / Obstruction', '#c9a27a'], ['Missing part', '#b48cff'], ['Incomplete work', '#ffd24f'], ['Cleaning needed', '#6ee7a8'], ['Asset', '#cfd6e2'],
].map(([name, color]) => ({ name, color }));
const EXTRA_COLORS = ['#f78fb3', '#8bd3ff', '#e6ee9c', '#ffab91', '#a5d6a7', '#ce93d8', '#80cbc4', '#fff59d'];
const STATUSES = ['Open', 'In progress', 'Closed'];
const STATUS_COL = { 'Open': '#ffb347', 'In progress': '#4fb3ff', 'Closed': '#7bd88f' };
const SEV = ['Low', 'Minor', 'Moderate', 'High', 'Critical'];
const SEV_COL = ['#7bd88f', '#c6e26b', '#ffd24f', '#ff9f43', '#ff4d5e'];
const LS_NOTES = 'hallway360.notes.v1' + (T.id ? ':' + T.id : ''),   // browser-only copy, kept per session
      LS_SHOW = 'hallway360.showNotes', LS_CAT = 'hallway360.lastCategory';
const MOMENT_FRAMES = 3;   // a note always shows within this many frames of the moment it was made
const MAX_DIST = 40;       // m: notes farther than this from the camera are not drawn
const ZN = 0.05;           // near clipping plane (view space)

let doc = { version: 1, title: T.title, video: T.video, categories: DEFAULT_CATS.map(c => ({ ...c })), items: [] };
let storage = 'loading';                     // 'file' (data/annotations.json via serve.mjs) or 'browser' (localStorage only)
let showOnView = localStorage.getItem(LS_SHOW) !== '0';
let drawing = null;                          // { frame, dirs: [[lon, lat]...], mouse }
let card = null;                             // { note, edit, isNew, confirmDelete }
let hoverId = null, selectedId = null, highlightId = null;
let shown = [], mapPins = [], tlMarks = [];
const filter = { q: '', status: '', category: '', sev: 0, room: '', sort: 'time' };
const roomOf = n => { const R = window.__rooms; if (!R) return null; const p = n.anchor === 'world' && n.world ? { x: n.world.c[0], y: n.world.c[1] } : n.robot; return p ? R.at(p.x, p.y) : null; };
const roomName = n => { const r = roomOf(n); return r ? r.name || '(no name)' : ''; };
const today = () => { const d = new Date(), p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const overdue = n => n.due && n.status !== 'Closed' && n.due < today();
const fmtDue = iso => { const d = new Date(iso + 'T00:00:00'); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
const catOf = name => doc.categories.find(c => c.name === name) || { name, color: '#cfd6e2' };

// ---------------- lidar cloud (Int16 centimetres x, y, z in the map frame) ----------------
let cloud = null;
// Decode once for notes, measurements and the Cloud tab. Let the first panorama
// paint first unless the operator explicitly requests the geometry sooner.
let cloudTask;
function loadCloud() {
  if (!T.cloud) return Promise.resolve(null);
  if (!cloudTask) cloudTask = (async () => {
    const response = await fetch(T.cloud);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = new Int16Array(await response.arrayBuffer()), points = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      points[i] = data[i] / 100;
      if ((i & 524287) === 524287 && i + 1 < data.length) await new Promise(done => setTimeout(done, 0));
    }
    cloud = points;
    st.dirty = true;
    return points;
  })().catch(e => { console.warn('Could not load the point cloud', e); return null; });
  return cloudTask;
}
// On a slow link, leave the connection free for video until a tool needs geometry.
if (!V.savingData()) V.firstPicture.then(() => requestAnimationFrame(() => loadCloud()));

// ---------------- geometry ----------------
// 360 camera at frame i: position in the map frame and K, where image longitude = K - world azimuth
function camAt(i) {
  const h = fh(i) * D2R, c = Math.cos(h), s = Math.sin(h);
  return { x: fx(i) + CAM.dfwd * c - CAM.dleft * s, y: fy(i) + CAM.dfwd * s + CAM.dleft * c, z: camZ(i), K: (ffwd(i) + fh(i) + CAM.dyaw) * D2R };
}
const w2c = (cam, vx, vy, vz) => { const s = Math.sin(cam.K), c = Math.cos(cam.K); return [s * vx - c * vy, vz, c * vx + s * vy]; };   // world vector -> camera (equirect) space
const c2w = (cam, d) => { const s = Math.sin(cam.K), c = Math.cos(cam.K); return [s * d[0] + c * d[2], -c * d[0] + s * d[2], d[1]]; };
const dirToC = ([lon, lat]) => { const a = lon * D2R, b = lat * D2R; return [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)]; };
const cToDir = d => { const L = Math.hypot(d[0], d[1], d[2]); return [r3(Math.atan2(d[0], d[2]) / D2R), r3(Math.asin(clamp(d[1] / L, -1, 1)) / D2R)]; };
function viewParams() {   // must match the shader in index.html
  const W = ov.clientWidth, H = ov.clientHeight, y = V.viewLon() * D2R, p = st.pitch * D2R, t = Math.tan(st.fov * D2R / 2);
  return { W, H, cy: Math.cos(y), sy: Math.sin(y), cp: Math.cos(p), sp: Math.sin(p), tx: t, ty: t * H / W };
}
const c2v = (P, d) => { const x1 = d[0] * P.cy - d[2] * P.sy, z1 = d[0] * P.sy + d[2] * P.cy, y1 = d[1]; return [x1, y1 * P.cp - z1 * P.sp, y1 * P.sp + z1 * P.cp]; };
const v2s = (P, v) => [(v[0] / v[2] / P.tx + 1) / 2 * P.W, (1 - v[1] / v[2] / P.ty) / 2 * P.H];
function s2c(P, x, y) {   // screen point -> camera-space direction
  let d = [(x / P.W * 2 - 1) * P.tx, (1 - y / P.H * 2) * P.ty, 1];
  d = [d[0], d[1] * P.cp + d[2] * P.sp, -d[1] * P.sp + d[2] * P.cp];
  return [d[0] * P.cy + d[2] * P.sy, d[1], -d[0] * P.sy + d[2] * P.cy];
}
function clipPoly(vs) {   // Sutherland-Hodgman against z >= ZN
  const out = [];
  for (let k = 0; k < vs.length; k++) {
    const a = vs[k], b = vs[(k + 1) % vs.length], ia = a[2] >= ZN, ib = b[2] >= ZN;
    if (ia) out.push(a);
    if (ia !== ib) { const t = (ZN - a[2]) / (b[2] - a[2]); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), ZN]); }
  }
  return out;
}

// open floor space on the map, away from walls, above the floor and below the ceiling: the map's lidar saw nothing here
function freeAir(x, y, z) {
  const occ = V.occRaw; if (!occ || z < CAM.floorZ + 0.2 || z > CAM.ceilZ - 0.2) return false;
  const gx = Math.floor((x - MP.origin[0]) / MP.res), gy = Math.floor(MP.h - (y - MP.origin[1]) / MP.res);
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    const X = gx + dx, Y = gy + dy;
    if (X < 0 || Y < 0 || X >= MP.w || Y >= MP.h || occ[Y * MP.w + X] < 250) return false;
  }
  return true;
}
// lidar surfaces along a ray (o + t u): runs of >= 3 returns inside a thin cone (a lone stray point is not a surface)
// Each surface also says whether it is a wall the ray only grazes: all its points on one side of the ray and spread
// along it (a side wall running beside the line of sight, or the corridor wall next to a corner). On a click on
// the far corner of a wall 6 m away took its point from the side wall 1.2 m from the camera that way, and the
// measurement ran diagonally across the floor plan. An edge seen face-on (a box edge) is one-sided too, but compact in
// depth, so it is not called grazing.
function rayClusters(o, u, wide) {
  if (!cloud) return [];   // a run without a lidar cloud (synthetic, or not processed yet): only the floor / ceiling planes
  const P = cloud, ox = o.x, oy = o.y, oz = o.z, ux = u[0], uy = u[1], uz = u[2], hits = [], ang = 0.0065 * wide, r0 = 0.035 * wide;
  for (let i = 0; i < P.length; i += 3) {
    const vx = P[i] - ox, vy = P[i + 1] - oy, vz = P[i + 2] - oz, t = vx * ux + vy * uy + vz * uz;
    if (t < 0.3 || t > 45) continue;
    const r = r0 > t * ang ? r0 : t * ang, d2 = vx * vx + vy * vy + vz * vz - t * t;
    if (d2 < r * r) hits.push({ t, px: vx - t * ux, py: vy - t * uy, pz: vz - t * uz, r });
  }
  hits.sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = 0, j = 0; i < hits.length;) {
    const win = 0.25 + 0.02 * hits[i].t; if (j < i) j = i;
    while (j + 1 < hits.length && hits[j + 1].t - hits[i].t <= win) j++;
    if (j - i + 1 >= 3) {
      let mx = 0, my = 0, mz = 0, mr = 0; const n = j - i + 1;
      for (let k = i; k <= j; k++) { mx += hits[k].px; my += hits[k].py; mz += hits[k].pz; mr += hits[k].r; }
      const side = Math.hypot(mx, my, mz) / mr, spread = (hits[j].t - hits[i].t) / win;
      out.push({ t: hits[(i + j) >> 1].t, n, graze: side > 0.45 && spread > 0.5 }); i = j + 1;
    } else i++;
  }
  // keep strong surfaces, and weak ones the floor plan backs up (people walking past during mapping leave thin
  // trails of points in open corridor space)
  const best = out.reduce((m, c) => Math.max(m, c.n), 0);
  return out.filter(c => c.n >= 0.35 * best || !freeAir(ox + ux * c.t, oy + uy * c.t, oz + uz * c.t));
}
// nearest surface along a ray, plus the other surfaces behind it; falls back to the floor / ceiling plane
function raycast(o, u) {
  const c1 = rayClusters(o, u, 1), c3 = c1.length ? [] : rayClusters(o, u, 3), alts = [...c1, ...c3];
  const lazyWide = () => { if (!c3.length && c1.length) c3.push(...rayClusters(o, u, 3)); return [...c1, ...c3]; };
  // a wall the ray only grazes doesn't block the line of sight: take the first surface the ray really meets behind it
  const hit = alts.find(c => !c.graze) || alts[0];
  if (alts.length) return { t: hit.t, n: hit.n, graze: !!hit.graze, src: 'lidar', alts: lazyWide };
  const uz = u[2];
  if (uz < -0.03) { const t = (CAM.floorZ - o.z) / uz; if (t > 0.3 && t < 20) return { t, n: 1, src: 'plane', alts: () => [] }; }
  if (uz > 0.03) { const t = (CAM.ceilZ - o.z) / uz; if (t > 0.3 && t < 20) return { t, n: 1, src: 'plane', alts: () => [] }; }
  return null;
}
function eigSym3(A) {   // Jacobi: eigenvalues and eigenvectors (columns) of a symmetric 3x3
  const a = A.map(r => r.slice()), v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep++) for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
    if (Math.abs(a[p][q]) < 1e-14) continue;
    const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
    for (let k = 0; k < 3; k++) { const x = a[k][p], y = a[k][q]; a[k][p] = c * x - s * y; a[k][q] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = a[p][k], y = a[q][k]; a[p][k] = c * x - s * y; a[q][k] = s * x + c * y; }
    for (let k = 0; k < 3; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c * x - s * y; v[k][q] = s * x + c * y; }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: v };
}
function surfaceNormal(pts, cam) {   // plane fit of the lidar points around the note; null if they are not flat
  const R = 0.15, R2 = R * R, P = cloud, sel = [];
  let x0 = 1e9, y0 = 1e9, z0 = 1e9, x1 = -1e9, y1 = -1e9, z1 = -1e9;
  for (const p of pts) { x0 = Math.min(x0, p[0] - R); x1 = Math.max(x1, p[0] + R); y0 = Math.min(y0, p[1] - R); y1 = Math.max(y1, p[1] + R); z0 = Math.min(z0, p[2] - R); z1 = Math.max(z1, p[2] + R); }
  for (let i = 0; i < P.length && sel.length < 18000; i += 3) {
    const x = P[i], y = P[i + 1], z = P[i + 2];
    if (x < x0 || x > x1 || y < y0 || y > y1 || z < z0 || z > z1) continue;
    for (const p of pts) if ((x - p[0]) ** 2 + (y - p[1]) ** 2 + (z - p[2]) ** 2 < R2) { sel.push(x, y, z); break; }
  }
  const m = sel.length / 3; if (m < 12) return null;
  let mx = 0, my = 0, mz = 0; for (let i = 0; i < sel.length; i += 3) { mx += sel[i]; my += sel[i + 1]; mz += sel[i + 2]; } mx /= m; my /= m; mz /= m;
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < sel.length; i += 3) { const d = [sel[i] - mx, sel[i + 1] - my, sel[i + 2] - mz]; for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r][c] += d[r] * d[c] / m; }
  const { vals, vecs } = eigSym3(C), ord = [0, 1, 2].sort((p, q) => vals[p] - vals[q]);
  if (vals[ord[0]] > 0.15 * vals[ord[1]]) return null;
  let n = [vecs[0][ord[0]], vecs[1][ord[0]], vecs[2][ord[0]]];
  if ((cam.x - mx) * n[0] + (cam.y - my) * n[1] + (cam.z - mz) * n[2] < 0) n = n.map(v => -v);   // face the camera that made the note
  return n.map(r3);
}
// pin the clicked directions to the building: lidar hit for each point of the outline
async function anchor(frame, dirs) {
  await loadCloud();
  if (!cloud) return { anchor: 'moment' };
  const cam = camAt(frame), us = dirs.map(d => c2w(cam, dirToC(d))), hits = us.map(u => raycast(cam, u)), good = hits.filter(Boolean);
  if (!good.length) return { anchor: 'moment' };
  // the outline's points should sit on one thing: take the depth backed by the most lidar returns, then move any
  // point that disagrees onto a surface near that depth along its own ray, if there is one (e.g. a corner that
  // slipped onto glass or a passer-by's trail in front of the thing)
  const tol = D => 0.15 * D + 0.3;
  let D = good[0].t, bestS = -1;
  for (const p of good) {
    let s = 0; for (const q of good) if (Math.abs(q.t - p.t) <= tol(p.t)) s += q.n;
    if (s > bestS || (s === bestS && p.t < D)) { bestS = s; D = p.t; }
  }
  const pts = us.map((u, k) => {
    const h = hits[k]; let t = D;
    if (h) {
      t = h.t;
      if (Math.abs(h.t - D) > 0.35 * D + 0.5) {
        const alt = h.alts().filter(c => Math.abs(c.t - D) <= tol(D)).sort((a, b) => Math.abs(a.t - D) - Math.abs(b.t - D))[0];
        if (alt) t = alt.t;
      }
    }
    return [cam.x + u[0] * t, cam.y + u[1] * t, cam.z + u[2] * t];
  });
  const c = [0, 1, 2].map(k => pts.reduce((s, p) => s + p[k], 0) / pts.length);
  const src = good.every(x => x.src === 'lidar') ? 'lidar' : good.some(x => x.src === 'lidar') ? 'mixed' : 'plane';
  return { anchor: 'world', world: { pts: pts.map(p => p.map(r3)), c: c.map(r3), normal: surfaceNormal(pts, cam), cam: [r3(cam.x), r3(cam.y), r3(cam.z)], dist: r3(Math.hypot(c[0] - cam.x, c[1] - cam.y, c[2] - cam.z)), src } };
}
// cells (on the floor-plan grid) holding a solid upright surface: dense lidar points at most heights from 0.5 m to
// 2 m above the floor, i.e. walls, closed doors, tall cabinets. Desks (one height only), open doorways (only the
// lintel), glass and the thin trails people leave walking past during mapping (sparse) do not block the view.
let wallGrid = null;
function buildWalls() {
  const W = MP.w, H = MP.h, NB = 6, cnt = new Uint16Array(W * H * NB), P = cloud, z0 = CAM.floorZ + 0.5;
  for (let i = 0; i < P.length; i += 3) {
    const b = Math.floor((P[i + 2] - z0) / 0.25); if (b < 0 || b >= NB) continue;
    const gx = Math.floor((P[i] - MP.origin[0]) / MP.res), gy = Math.floor(MP.h - (P[i + 1] - MP.origin[1]) / MP.res);
    if (gx >= 0 && gy >= 0 && gx < W && gy < H) cnt[(gy * W + gx) * NB + b]++;
  }
  const g = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let full = 0;
    for (let b = 0; b < NB; b++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H) s += cnt[(Y * W + X) * NB + b]; }
      if (s >= 6) full++;
    }
    g[y * W + x] = full >= 4 ? 1 : 0;
  }
  // drop small isolated blobs (thin poles, a person who stood still); real walls and pillars are bigger
  const seen = new Uint8Array(W * H), stack = [];
  for (let s = 0; s < W * H; s++) {
    if (!g[s] || seen[s]) continue;
    const blob = []; stack.push(s); seen[s] = 1;
    while (stack.length) {
      const k = stack.pop(), x = k % W, y = (k - x) / W; blob.push(k);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy, q = Y * W + X;
        if (X >= 0 && Y >= 0 && X < W && Y < H && g[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (blob.length < 25) for (const k of blob) g[k] = 0;
  }
  wallGrid = g;
}
// is there a wall between the camera and note n on the floor plan? Wall cells right next to the note's own outline
// are its own surface, not something in front of it (the allowance grows when the surface is seen at a slant)
function occluded(n, cam, facing) {
  if (!wallGrid && cloud && V.occRaw) buildWalls();
  const occ = V.occRaw; if (!wallGrid && !occ) return false;
  const c = n.world.c, pts = n.world.pts, ax = cam.x, ay = cam.y, dx = c[0] - ax, dy = c[1] - ay, L = Math.hypot(dx, dy);
  const R = 0.3 + (n.world.normal ? 0.2 / Math.max(0.25, facing) : 0.3);
  const own = (x, y) => {
    if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= R;
    for (let k = 0; k < pts.length; k++) if (segDist(x, y, pts[k], pts[(k + 1) % pts.length]) <= R) return true;
    return false;
  };
  for (let s = 0.3; s < L; s += 0.05) {
    const x = ax + dx * s / L, y = ay + dy * s / L;
    const gx = Math.floor((x - MP.origin[0]) / MP.res), gy = Math.floor(MP.h - (y - MP.origin[1]) / MP.res);
    if (gx < 0 || gy < 0 || gx >= MP.w || gy >= MP.h) continue;
    const k = gy * MP.w + gx;
    if (wallGrid && wallGrid[k]) { if (!own(x, y)) return true; }
    else if (occ && occ[k] < 50 && !own(x, y) && (!wallGrid || crossing(gx, gy, dx / L, dy / L))) return true;
  }
  return false;
}
// the robot's floor plan also marks glass and partitions the 3D lidar barely sees, but also the trails of people
// walking along a corridor: count a marked line only when it runs across the line of sight (or is a solid blob)
function crossing(gx, gy, ux, uy) {
  const occ = V.occRaw; let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const X = gx + dx, Y = gy + dy; if (X < 0 || Y < 0 || X >= MP.w || Y >= MP.h || occ[Y * MP.w + X] >= 50) continue;
    const px = dx, py = -dy; n++; sx += px; sy += py; sxx += px * px; syy += py * py; sxy += px * py;
  }
  if (n < 4) return false;
  const mx = sx / n, my = sy / n, a = sxx / n - mx * mx, b = sxy / n - mx * my, c = syy / n - my * my;
  const h = Math.sqrt(Math.max(0, (a - c) * (a - c) / 4 + b * b)), l1 = (a + c) / 2 + h, l2 = (a + c) / 2 - h;
  if (l1 < 3 * Math.max(l2, 0.05)) return true;   // a blob, not a thin line
  const ang = 0.5 * Math.atan2(2 * b, a - c);
  return Math.abs(Math.cos(ang) * ux + Math.sin(ang) * uy) < 0.9;   // runs across the line of sight (> ~25 deg)
}
function worldVisible(n, cam) {
  const c = n.world.c, dx = c[0] - cam.x, dy = c[1] - cam.y, dz = c[2] - cam.z, d = Math.hypot(dx, dy, dz);
  if (d > MAX_DIST) return false;
  const nm = n.world.normal, facing = nm && d > 0.01 ? -(dx * nm[0] + dy * nm[1] + dz * nm[2]) / d : 1;
  if (facing < -0.1) return false;   // seeing the back of the surface
  return !occluded(n, cam, facing);
}
const notePos = n => n.anchor === 'world' && n.world ? { x: n.world.c[0], y: n.world.c[1] } : { x: fx(n.frame), y: fy(n.frame) };
function surfaceText(n) {
  const w = n.world; if (!w) return '';
  if (w.src === 'plane') return w.c[2] < (w.cam ? w.cam[2] : CAM.cz) ? 'the floor (estimated, no lidar points there)' : 'the ceiling (estimated, no lidar points there)';
  const nm = w.normal; if (!nm) return 'a surface';
  if (nm[2] > 0.8) return w.c[2] < CAM.floorZ + 0.25 ? 'the floor' : 'a flat surface';
  if (nm[2] < -0.8) return 'the ceiling';
  return Math.abs(nm[2]) < 0.35 ? 'a wall' : 'a sloped surface';
}

// ---------------- overlay on the 360 view ----------------
const ov = $('ov'), octx = ov.getContext('2d');
function sizeOv() {
  const dpr = window.devicePixelRatio || 1, w = Math.round(ov.clientWidth * dpr), h = Math.round(ov.clientHeight * dpr);
  if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function geom(n, i, cam, P) {   // where note n is on screen at frame i (null if not shown)
  let vs;
  const near = Math.abs(i - n.frame) <= MOMENT_FRAMES;
  if (n.anchor === 'world' && n.world) {
    if (!near && !worldVisible(n, cam)) return null;
    vs = n.world.pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)));
  } else {
    if (!near) return null;
    vs = n.dirs.map(d => c2v(P, dirToC(d)));
  }
  let poly, kind;
  if (vs.length === 1) { if (vs[0][2] < ZN) return null; kind = 'pin'; poly = [v2s(P, vs[0])]; }
  else if (vs.length === 2) {
    let [a, b] = vs; if (a[2] < ZN && b[2] < ZN) return null;
    const cut = (p, q) => { const t = (ZN - p[2]) / (q[2] - p[2]); return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), ZN]; };
    if (a[2] < ZN) a = cut(a, b); else if (b[2] < ZN) b = cut(b, a);
    kind = 'line'; poly = [v2s(P, a), v2s(P, b)];
  } else { const c = clipPoly(vs); if (c.length < 2) return null; kind = 'shape'; poly = c.map(v => v2s(P, v)); }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (kind === 'pin') { y0 -= 26; x0 -= 10; x1 += 10; }
  if (x1 < -40 || x0 > P.W + 40 || y1 < -40 || y0 > P.H + 40) return null;
  return { kind, poly, box: { x0, y0, x1, y1 } };
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function drawNote(n, g, state, P) {
  const col = catOf(n.category).color, closed = n.status === 'Closed', prog = n.status === 'In progress', big = state !== 'normal';
  const c = octx; c.save(); c.globalAlpha = closed && !big ? 0.55 : 1; c.lineJoin = 'round'; c.lineCap = 'round';
  let lx, ly;
  if (g.kind === 'pin') {
    const [x, y] = g.poly[0], r = big ? 9 : 7.5;
    c.beginPath(); c.moveTo(x, y); c.arc(x, y - 16, r, Math.PI * 0.72, Math.PI * 2.28); c.closePath();
    c.fillStyle = col; c.strokeStyle = 'rgba(0,0,0,.7)'; c.lineWidth = 2; c.fill(); c.stroke();
    c.beginPath(); c.arc(x, y - 16, r * 0.38, 0, 7); c.fillStyle = '#0d1117'; c.fill();
    if (big) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.fillStyle = '#fff'; c.fill(); }
    lx = x + 13; ly = y - 36;
  } else {
    c.beginPath(); g.poly.forEach(([x, y], k) => k ? c.lineTo(x, y) : c.moveTo(x, y)); if (g.kind === 'shape') c.closePath();
    if (g.kind === 'shape') { c.fillStyle = hexA(col, big ? 0.26 : 0.14); c.fill(); }
    c.setLineDash(prog ? [9, 6] : closed ? [3, 5] : []);
    c.strokeStyle = 'rgba(0,0,0,.55)'; c.lineWidth = big ? 6 : 4.5; c.stroke();
    c.strokeStyle = col; c.lineWidth = big ? 3.2 : 2.2; c.stroke(); c.setLineDash([]);
    if (big) for (const [x, y] of g.poly) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.fillStyle = '#fff'; c.fill(); }
    let top = g.poly[0]; for (const p of g.poly) if (p[1] < top[1]) top = p;
    lx = top[0]; ly = top[1] - 28;
  }
  // label chip "#3 Crack"
  c.font = '600 12px "Segoe UI", system-ui, sans-serif';
  const text = `#${n.num} ${n.category}${closed ? ' ✓' : ''}`, w = c.measureText(text).width + 12, hgt = 20;
  if (g.kind !== 'pin') lx -= w / 2;
  lx = clamp(lx, 4, P.W - w - 4); ly = clamp(ly, 4, P.H - hgt - 4);
  roundRect(c, lx, ly, w, hgt, 5); c.fillStyle = col; c.fill();
  if (big) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke(); }
  c.fillStyle = '#0d1117'; c.textBaseline = 'middle'; c.fillText(text, lx + 6, ly + hgt / 2 + 0.5);
  g.label = { x: lx, y: ly, w, h: hgt };
  c.restore();
}
function drawDrawing(P) {
  const c = octx, pts = drawing.dirs.map(d => { const v = c2v(P, dirToC(d)); return v[2] > ZN ? v2s(P, v) : null; });
  c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
  const line = (path, dash, closeIt) => {
    c.beginPath(); let started = false;
    for (const p of path) { if (!p) { started = false; continue; } started ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); started = true; }
    if (closeIt) c.closePath();
    c.setLineDash(dash); c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 4.5; c.stroke(); c.strokeStyle = '#ffb347'; c.lineWidth = 2.4; c.stroke();
  };
  if (pts.length >= 3 && pts.every(Boolean)) { c.beginPath(); pts.forEach((p, k) => k ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); c.fillStyle = 'rgba(255,179,71,.14)'; c.fill(); }
  line(pts, [], false);
  const last = pts[pts.length - 1], m = drawing.mouse;
  if (last && m) line([last, m], [6, 5], false);
  if (pts.length >= 2 && pts[0] && m) line([m, pts[0]], [2, 6], false);
  pts.forEach((p, k) => {
    if (!p) return;
    const hot = k === 0 && pts.length >= 3 && m && Math.hypot(m[0] - p[0], m[1] - p[1]) < 10;
    c.beginPath(); c.arc(p[0], p[1], hot ? 7 : k === 0 ? 5 : 4, 0, 7); c.fillStyle = hot ? '#fff' : '#ffb347'; c.strokeStyle = '#000a'; c.lineWidth = 1.5; c.fill(); c.stroke();
  });
  c.restore();
}
function render() {
  sizeOv();
  const P = viewParams(); octx.clearRect(0, 0, P.W, P.H); shown = [];
  const i = st.frame, cam = camAt(i), list = [];
  for (const n of doc.items) if ((showOnView || n.id === highlightId) && !(card && n.id === card.note.id)) list.push(n);
  if (card) list.push(card.edit);
  for (const n of list) { const g = geom(n, i, cam, P); if (g) shown.push({ n, g }); }
  const state = n => (card && n === card.edit) || n.id === highlightId ? 'selected' : n.id === hoverId ? 'hover' : 'normal';
  shown.sort((a, b) => (state(a.n) === 'selected') - (state(b.n) === 'selected'));
  for (const s of shown) drawNote(s.n, s.g, state(s.n), P);
  drawHandles(P);
  if (drawing) drawDrawing(P);
}
function inPoly(x, y, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }
function segDist(x, y, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / L, 0, 1) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); }
function hitTest(x, y) {
  for (let k = shown.length - 1; k >= 0; k--) {
    const { n, g } = shown[k], L = g.label;
    if (L && x >= L.x && x <= L.x + L.w && y >= L.y && y <= L.y + L.h) return n;
    if (g.kind === 'pin') { if (Math.hypot(x - g.poly[0][0], y - (g.poly[0][1] - 14)) < 13) return n; continue; }
    if (g.kind === 'shape' && inPoly(x, y, g.poly)) return n;
    for (let j = 0; j + 1 < g.poly.length + (g.kind === 'shape' ? 1 : 0); j++) if (segDist(x, y, g.poly[j], g.poly[(j + 1) % g.poly.length]) < 8) return n;
  }
  return null;
}

// ---------------- UI scaffolding ----------------
const addBtn = $('addNote'), listBtn = $('notesBtn');
const banner = mk('div', 'hidden'); banner.id = 'noteBanner'; document.body.appendChild(banner);
const toastEl = mk('div'); toastEl.id = 'noteToast'; document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(text, ms = 2600) { toastEl.textContent = text; toastEl.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on'), ms); }
function refreshAll() { refreshList(); render(); V.drawMap(); V.drawTimeline(); }

// ---------------- drawing a new note ----------------
function bannerText() {
  const k = drawing.dirs.length;
  banner.textContent = k === 0 ? 'New note: click points around the object (drag still looks around) · one click + Enter drops a pin · Esc cancels'
    : `${k} point${k > 1 ? 's' : ''} · keep clicking around it · double-click, Enter or click the first point to finish · Backspace undoes · Esc cancels`;
}
function startDrawing() {
  if (!V.frameReady()) { toast('Wait for the selected frame to load'); return; }
  if (drawing) return;
  if (storage === 'loading') { toast('Notes are still loading. Try again in a moment.'); return; }
  if (card) commitCard();
  pv.pause();
  drawing = { frame: st.frame, dirs: [], mouse: null };
  cv.style.cursor = 'crosshair'; banner.classList.remove('hidden'); bannerText();
  addBtn.textContent = '✓ Finish'; addBtn.classList.add('on'); render();
}
function endDrawing() {
  drawing = null; cv.style.cursor = ''; banner.classList.add('hidden');
  addBtn.textContent = '＋ Note'; addBtn.classList.remove('on'); render();
}
function addVertex(x, y) {
  const P = viewParams(), d = drawing.dirs, scr = q => { const v = c2v(P, dirToC(q)); return v[2] > ZN ? v2s(P, v) : null; };
  if (d.length >= 3) { const f = scr(d[0]); if (f && Math.hypot(f[0] - x, f[1] - y) < 10) return finishDrawing(); }
  if (d.length) { const l = scr(d[d.length - 1]); if (l && Math.hypot(l[0] - x, l[1] - y) < 5) return; }   // second click of a double-click
  d.push(cToDir(s2c(P, x, y))); bannerText(); render();
}
async function finishDrawing() {
  if (!drawing) return;
  const { frame, dirs } = drawing; endDrawing();
  if (!dirs.length) return;
  if (!cloud) toast('Loading the lidar map…', 1500);
  const a = await anchor(frame, dirs);
  const mean = [0, 1, 2].map(k => dirs.reduce((s, d) => s + dirToC(d)[k], 0));
  const [vlon, vlat] = cToDir(mean);
  const n = {
    id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    num: doc.items.reduce((m, x) => Math.max(m, x.num || 0), 0) + 1,
    category: (doc.categories.some(c => c.name === localStorage.getItem(LS_CAT)) && localStorage.getItem(LS_CAT)) || 'Observation',
    status: 'Open', severity: 2, notes: '', author: '', assignee: '', due: '',   // names typed by the person every time, never filled in
    created: nowIso(), updated: nowIso(),
    frame, t: r3(frame / FPS),
    view: { lon: vlon, pitch: clamp(vlat, -60, 60), fov: r3(st.fov) },
    dirs, ...a,
    robot: { x: r3(fx(frame)), y: r3(fy(frame)), heading: Math.round(fh(frame) * 10) / 10 },
    snapshot: null,
    comments: [], history: [],
  };
  openCard(n, true);
}

// ---------------- note card ----------------
const OBS_LABEL = { present: 'still there', gone: 'gone', 'not visible': 'not visible' };
const sevLabel = v => { const k = Number(v); return k >= 1 && k <= SEV.length ? `${k} ${SEV[k - 1]}` : String(v ?? '—'); };
const runText = id => {
  const S = window.__runPanel && window.__runPanel.site;
  const r = S && S.runs && S.runs.find(q => q.id === id);
  return r ? r.label : id;
};
function diffHistory(before, after, at, ptsMoved) {
  const out = [], norm = v => v == null ? '' : v;
  for (const k of ['category', 'status', 'severity', 'notes', 'author', 'assignee', 'due']) {
    if (norm(before[k]) !== norm(after[k])) out.push({ at, field: k, from: before[k] ?? null, to: after[k] ?? null, by: null });
  }
  if (ptsMoved) out.push({ at, field: 'points', from: null, to: 'moved', by: null });
  return out;
}
function formatHistory(h) {
  const f = String(h.field || '');
  if (f === 'created') return 'Created';
  if (f === 'edited') return 'Edited';
  if (f === 'raised') return `Raised in ${runText(h.to)}`;
  if (f === 'imported') return 'Imported from run notes';
  if (f === 'status') return `Status: ${h.from || '—'} → ${h.to || '—'}`;
  if (f === 'category') return `Category: ${h.from || '—'} → ${h.to || '—'}`;
  if (f === 'severity') return `Severity: ${sevLabel(h.from)} → ${sevLabel(h.to)}`;
  if (f === 'notes') {
    if (!h.from && h.to) return `Description added: “${String(h.to).slice(0, 60)}${String(h.to).length > 60 ? '…' : ''}”`;
    if (h.from && !h.to) return 'Description cleared';
    return h.to ? `Description edited: “${String(h.to).slice(0, 60)}${String(h.to).length > 60 ? '…' : ''}”` : 'Description edited';
  }
  if (f === 'author') return `Noted by: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'assignee') return `Assigned to: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'due') return `Due date: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'points') return 'Outline / pin moved';
  if (f.startsWith('seen in ')) return `Marked ${OBS_LABEL[h.to] || h.to} (${runText(f.slice(8))})`;
  return `${f}: ${h.from ?? '—'} → ${h.to ?? '—'}`;
}
function historyRows(n) {
  const list = Array.isArray(n.history) && n.history.length ? n.history.slice() : (() => {
    const out = [];
    if (n.created) out.push({ at: n.created, field: 'created', from: null, to: n.status || 'Open', by: n.author || null });
    if (n.updated && n.updated !== n.created) out.push({ at: n.updated, field: 'edited', from: null, to: 'updated', by: null });
    return out;
  })();
  return list.reverse();
}
const cardEl = mk('div', 'panel hidden'); cardEl.id = 'noteCard'; document.body.appendChild(cardEl);
cardEl.addEventListener('keydown', ev => {
  ev.stopPropagation();   // typing in the card must not drive the viewer
  if (ev.key === 'Escape' && !ev.defaultPrevented) { ev.preventDefault(); if (card && card.editPts) setEditPts(false); else cancelCard(); }
  else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commitCard(); }
});
cardEl.addEventListener('pointerdown', ev => ev.stopPropagation());
function openCard(n, isNew = false) {
  if (card) { if (card.note.id === n.id) return placeCard(); commitCard(); }
  if (drawing) endDrawing();
  card = { note: n, edit: JSON.parse(JSON.stringify(n)), isNew, confirmDelete: false, tab: 'comments' };
  selectedId = n.id; buildCard(); cardEl.classList.remove('hidden'); render(); placeCard(); refreshList(); V.drawMap(); V.drawTimeline();
}
function closeCard() { if (card && card.editPts) setEditPts(false); card = null; cardEl.classList.add('hidden'); cardEl.innerHTML = ''; render(); refreshList(); V.drawMap(); V.drawTimeline(); }
function cancelCard() { if (card) closeCard(); }
function commitCard() {
  if (!card) return;
  const { note, edit, isNew } = card, strip = o => JSON.stringify({ ...o, updated: 0, comments: 0, history: 0 });
  const changed = isNew || strip(note) !== strip(edit);
  localStorage.removeItem('hallway360.author');   // older viewers remembered the name; authors are typed every time now
  localStorage.setItem(LS_CAT, edit.category);
  let target = note; const moved = !!card.ptsMoved;
  if (changed) {
    let t = nowIso();
    if (note.updated && t <= note.updated) t = new Date(Date.parse(note.updated) + 1).toISOString();
    edit.updated = t;
    edit.comments = Array.isArray(note.comments) ? note.comments.slice() : [];
    if (isNew) {
      edit.history = [{ at: edit.created, field: 'created', from: null, to: edit.status, by: edit.author || null }];
      doc.items.push(edit); target = edit;
      if (!showOnView) {
        setShowOnView(true);
        toast('Notes are visible again. Hide them in Notes → Show on view.', 3500);
      }
    } else {
      if (note.observations) edit.observations = note.observations;
      if (edit.status === 'Closed' && note.status === 'Closed' && note.closed) edit.closed = note.closed;
      else if (edit.status !== 'Closed') edit.closed = null;
      const entries = diffHistory(note, edit, edit.updated, moved);
      edit.history = [...(Array.isArray(note.history) ? note.history : []), ...entries];
      Object.assign(note, edit);
    }
  }
  closeCard();
  if (changed) { save(); refreshAll(); }
  if ((isNew || moved) && st.frame === target.frame) takeSnapshot(target);   // the picture shows the outline as it is now
}
function refreshCard(id) {
  if (!card || card.note.id !== id) return;
  const n = card.note;
  for (const k of ['status', 'history', 'observations', 'closed', 'comments', 'updated']) {
    if (k in n) card.edit[k] = Array.isArray(n[k]) || (n[k] && typeof n[k] === 'object') ? JSON.parse(JSON.stringify(n[k])) : n[k];
  }
  const segBtns = cardEl.querySelectorAll('.nc-seg:not(.nc-tabs)');
  if (segBtns[0]) [...segBtns[0].children].forEach((b, k) => b.classList.toggle('on', STATUSES[k] === card.edit.status));
  if (card.paintAct) card.paintAct();
  render();
}
function deleteNote(n) {
  doc.items = doc.items.filter(x => x.id !== n.id);
  if (storage === 'file' && n.snapshot && !n.snapshot.startsWith('data:')) fetch(`api/snapshot/${n.id}.jpg`, { method: 'DELETE' }).catch(() => { });
  if (selectedId === n.id) selectedId = null;
  closeCard(); save(); refreshAll(); toast(`Note #${n.num} deleted`);
}
function seg(values, labels, get, set, colors) {
  const w = mk('div', 'seg nc-seg');
  const paint = () => [...w.children].forEach((b, k) => {
    const on = get() === values[k]; b.classList.toggle('on', on);
    b.style.background = on && colors ? colors[k] : ''; b.style.borderColor = on && colors ? colors[k] : ''; b.style.color = on && colors ? '#0d1117' : '';
  });
  values.forEach((v, k) => { const b = mk('button', '', labels[k]); b.type = 'button'; b.onclick = () => { set(v); paint(); }; w.append(b); });
  paint(); return w;
}
function catPicker(n, onChange) {
  const wrap = mk('div', 'nc-cat'), btn = mk('button', 'nc-catbtn'), menu = mk('div', 'nc-catmenu hidden'), search = mk('input'), list = mk('div', 'nc-catlist');
  btn.type = 'button'; search.type = 'text'; search.placeholder = 'Search, or type a new category'; menu.append(search, list); wrap.append(btn, menu);
  let items = [], active = 0;
  const nextColor = () => EXTRA_COLORS[Math.max(0, doc.categories.length - DEFAULT_CATS.length) % EXTRA_COLORS.length];
  const paintBtn = () => { btn.innerHTML = ''; const sw = mk('span', 'sw'); sw.style.background = catOf(n.category).color; btn.append(sw, mk('span', 'nm', n.category), mk('span', 'car', '▾')); };
  const fill = () => {
    const q = search.value.trim(), ql = q.toLowerCase();
    items = doc.categories.filter(c => c.name.toLowerCase().includes(ql)).map(c => ({ c }));
    if (q && !doc.categories.some(c => c.name.toLowerCase() === ql)) items.push({ add: q.slice(0, 40) });
    active = clamp(active, 0, Math.max(0, items.length - 1)); list.innerHTML = '';
    items.forEach((it, k) => {
      const row = mk('div', 'nc-catitem' + (k === active ? ' on' : '') + (it.c && it.c.name === n.category ? ' cur' : ''));
      const sw = mk('span', 'sw'); sw.style.background = it.c ? it.c.color : nextColor();
      row.append(sw, mk('span', '', it.c ? it.c.name : `Add new category “${it.add}”`));
      row.onmousedown = e => { e.preventDefault(); pick(it); }; list.append(row);
      if (k === active) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    });
  };
  const close = () => menu.classList.add('hidden');
  const pick = it => {
    if (it.add) { doc.categories.push({ name: it.add, color: nextColor() }); n.category = it.add; } else n.category = it.c.name;
    close(); paintBtn(); onChange(); btn.focus();
  };
  btn.onclick = () => {
    if (!menu.classList.contains('hidden')) return close();
    menu.classList.remove('hidden'); search.value = ''; active = Math.max(0, doc.categories.findIndex(c => c.name === n.category)); fill(); search.focus();
  };
  search.oninput = () => { active = 0; fill(); };
  search.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = clamp(active + (e.key === 'ArrowDown' ? 1 : -1), 0, items.length - 1); fill(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) pick(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); btn.focus(); }
  };
  search.onblur = () => setTimeout(close, 150);
  paintBtn(); return wrap;
}
function buildCard() {
  const n = card.edit, isNew = card.isNew; cardEl.innerHTML = '';
  const lab = t => cardEl.appendChild(mk('div', 'nc-lab', t));
  // header: colour, "#3 · Crack", jump-to-time button, close
  const head = mk('div', 'nc-head'), dot = mk('span', 'nc-dot'), title = mk('span', 'nc-title');
  const time = mk('button', 'nc-time', '▶ ' + fmt(n.t)); time.type = 'button'; time.title = 'Jump to this moment in the video';
  time.onclick = () => jumpTo(card.note, false);
  const x = mk('button', 'nc-x', '×'); x.type = 'button'; x.title = isNew ? 'Discard this note (Esc)' : 'Close without saving changes (Esc)'; x.onclick = cancelCard;
  head.append(dot, title, time, x); cardEl.append(head);
  head.title = 'Drag here to move this window'; head.onpointerdown = dragCard;
  const paintHead = () => { dot.style.background = catOf(n.category).color; title.textContent = `#${n.num} · ${n.category}`; render(); };
  lab('Category'); cardEl.append(catPicker(n, paintHead));
  lab('Status'); cardEl.append(seg(STATUSES, STATUSES, () => n.status, v => { n.status = v; render(); }));
  const sevRow = mk('div', 'nc-sevrow'), sevLab = mk('span', 'nc-sevlab');
  const paintSev = () => { sevLab.textContent = SEV[n.severity - 1]; sevLab.style.color = SEV_COL[n.severity - 1]; };
  const sevSeg = seg([1, 2, 3, 4, 5], ['1', '2', '3', '4', '5'], () => n.severity, v => { n.severity = v; paintSev(); }, SEV_COL);
  [...sevSeg.children].forEach((b, k) => b.title = SEV[k]);
  lab('Severity'); sevRow.append(sevSeg, sevLab); cardEl.append(sevRow); paintSev();
  lab('Notes');
  const ta = mk('textarea'); ta.rows = 2; ta.placeholder = 'What is it? What should be done?'; ta.value = n.notes || ''; ta.oninput = () => { n.notes = ta.value; };
  cardEl.append(ta);
  lab('Noted by');
  const au = mk('input', 'nc-author'); au.type = 'text'; au.placeholder = 'Name (optional)'; au.value = n.author || ''; au.oninput = () => { n.author = au.value.trim(); };
  cardEl.append(au);
  // who should act on it and by when: typed, never filled in (fields as they are until reviewer comment)
  const row2 = mk('div', 'nc-two'), c1 = mk('div'), c2 = mk('div');
  const as = mk('input', 'nc-assignee'); as.type = 'text'; as.placeholder = 'Name (optional)'; as.value = n.assignee || ''; as.oninput = () => { n.assignee = as.value.trim(); };
  const du = mk('input'); du.type = 'date'; du.value = n.due || ''; du.oninput = () => { n.due = du.value; };
  c1.append(mk('div', 'nc-lab', 'Assigned to'), as); c2.append(mk('div', 'nc-lab', 'Due date'), du); row2.append(c1, c2); cardEl.append(row2);
  const meta = mk('div', 'nc-meta');
  const where = n.anchor === 'world' && n.world
    ? `📍 Pinned to the building: ${surfaceText(n)}, ${n.world.dist.toFixed(1)} m away. Stays on it as the robot moves; hidden behind walls.`
    : `🕑 Pinned to this moment only (no lidar surface in that direction), so it shows around ${fmt(n.t)}.`;
  meta.append(mk('div', '', where));
  const ptsRow = mk('div', 'nc-pts'), ptsBtn = mk('button', 'nc-ptsbtn'), ptsHint = mk('span', 'nc-ptshint');
  card.paintPts = () => {
    const on = !!card.editPts, k = n.anchor === 'world' && n.world ? n.world.pts.length : n.dirs.length;
    ptsBtn.textContent = on ? '✓ Done moving' : k === 1 ? '✥ Move pin' : '✥ Edit points'; ptsBtn.classList.toggle('on', on);
    ptsBtn.title = on ? 'Stop moving points (Esc). Done saves the note; Cancel puts the points back' : 'Drag the outline\'s points on the 360 view to move them';
    ptsHint.textContent = on ? 'Drag the white points on the view' : '';
  };
  ptsBtn.onclick = () => setEditPts(!card.editPts);
  ptsRow.append(ptsBtn, ptsHint); meta.append(ptsRow); card.paintPts();
  meta.append(mk('div', '', `Robot at x ${n.robot.x.toFixed(2)}, y ${n.robot.y.toFixed(2)} m · mapping ${(n.t + T.robotOffset).toFixed(1)} s${roomName(n) ? ' · room: ' + roomName(n) : ''}`));
  meta.append(mk('div', '', isNew ? 'New note - not saved yet' : `Created ${fmtDate(n.created)}${n.updated && n.updated !== n.created ? ' · edited ' + fmtDate(n.updated) : ''}`));
  cardEl.append(meta);
  if (!isNew) {
    const act = mk('div', 'nc-act');
    const tabs = mk('div', 'seg nc-seg nc-tabs'), body = mk('div', 'nc-actbody');
    act.append(tabs, body); cardEl.append(act);
    const paintAct = () => {
      if (!card) return;
      const cur = card.note, cmts = Array.isArray(cur.comments) ? cur.comments : [], hist = historyRows(cur);
      const tab = card.tab || 'comments';
      tabs.innerHTML = '';
      for (const [k, label] of [['comments', cmts.length ? `Comments (${cmts.length})` : 'Comments'], ['history', `History (${hist.length})`]]) {
        const b = mk('button', tab === k ? 'on' : '', label); b.type = 'button';
        b.onclick = () => { card.tab = k; paintAct(); };
        tabs.append(b);
      }
      body.innerHTML = '';
      if (tab === 'comments') {
        const cl = mk('div', 'nc-clist');
        if (!cmts.length) cl.append(mk('div', 'nc-cempty', 'No comments yet.'));
        for (const c of cmts) {
          const row = mk('div', 'nc-cmt'), ch = mk('div', 'nc-cmt-h');
          ch.append(mk('b', '', c.by || 'Unknown'), mk('span', 'nc-cmt-meta', `${fmtDate(c.at)}${c.run ? ' · ' + runText(c.run) : ''}`));
          row.append(ch, mk('div', 'nc-cmt-txt', c.text));
          cl.append(row);
        }
        const cf = mk('div', 'nc-cform');
        const cby = mk('input', 'nc-cby'); cby.type = 'text'; cby.placeholder = 'Your name (typed by you)'; cby.autocomplete = 'off';
        const crow = mk('div', 'nc-crow'), ctxt = mk('input', 'nc-ctxt'); ctxt.type = 'text'; ctxt.placeholder = 'Add a comment…';
        const cpost = mk('button', 'nc-cpost', 'Post'); cpost.type = 'button';
        cby.oninput = () => cby.classList.remove('nc-need');
        const submitComment = async () => {
          const by = cby.value.trim(), text = ctxt.value.trim();
          if (!by) { cby.classList.add('nc-need'); cby.focus(); toast('Type your name first: it is never filled in for you'); return; }
          if (!text) { ctxt.focus(); toast('Write a comment first'); return; }
          cpost.disabled = true;
          try {
            if (storage === 'file') {
              if (pending) await flush();
              const r = await fetch(`api/notes/${encodeURIComponent(cur.id)}/comment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ by, text }) });
              const j = await r.json().catch(() => ({}));
              if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
              if (j.item) {
                cur.comments = Array.isArray(j.item.comments) ? j.item.comments : cur.comments;
                cur.updated = j.item.updated || cur.updated;
              } else if (j.comment) {
                (cur.comments = Array.isArray(cur.comments) ? cur.comments : []).push(j.comment);
              }
              card.edit.comments = cur.comments.slice(); card.edit.updated = cur.updated;
              try { localStorage.setItem(LS_NOTES, JSON.stringify({ ...doc, storage })); } catch { }
              if (window.__runPanel && window.__runPanel.loadIssues) window.__runPanel.loadIssues();
            } else {
              const at = nowIso(), c = { id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), at, by: by.slice(0, 80), text: text.slice(0, 2000) };
              (cur.comments = Array.isArray(cur.comments) ? cur.comments : []).push(c);
              cur.updated = at; card.edit.comments = cur.comments.slice(); card.edit.updated = at;
              save();
            }
            cby.value = ''; ctxt.value = '';
            paintAct(); refreshList(); toast('Comment added');
          } catch (e) { toast('Could not save comment: ' + e.message); }
          finally { cpost.disabled = false; }
        };
        cpost.onclick = submitComment;
        ctxt.onkeydown = ev => { if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { ev.preventDefault(); submitComment(); } };
        cby.onkeydown = ev => { if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { ev.preventDefault(); if (cby.value.trim()) ctxt.focus(); } };
        crow.append(ctxt, cpost); cf.append(cby, crow); body.append(cl, cf);
      } else {
        const hl = mk('div', 'nc-clist');
        if (!hist.length) hl.append(mk('div', 'nc-cempty', 'No history yet.'));
        for (const h of hist) {
          const row = mk('div', 'nc-hist');
          row.append(mk('div', 'nc-hist-s', formatHistory(h)));
          const parts = [fmtDate(h.at)];
          if (h.by) parts.push('by ' + h.by);
          if (h.run && !String(h.field || '').startsWith('seen in ')) parts.push(runText(h.run));
          if (h.note) parts.push('— ' + h.note);
          row.append(mk('div', 'nc-hist-m', parts.join(' · ')));
          hl.append(row);
        }
        body.append(hl);
      }
    };
    card.paintAct = paintAct; paintAct();
  }
  const btns = mk('div', 'nc-btns');
  const paintBtns = () => {
    btns.innerHTML = '';
    if (card.confirmDelete) {
      const keep = mk('button', '', 'Keep'), yes = mk('button', 'danger solid', 'Delete');
      keep.onclick = () => { card.confirmDelete = false; paintBtns(); }; yes.onclick = () => deleteNote(card.note);
      btns.append(mk('span', 'nc-ask', `Delete note #${n.num} and its picture?`), keep, yes); keep.focus(); return;
    }
    if (!isNew) { const del = mk('button', 'danger', 'Delete'); del.onclick = () => { card.confirmDelete = true; paintBtns(); }; btns.append(del); }
    btns.append(mk('span', 'grow'));
    const cancel = mk('button', '', isNew ? 'Discard' : 'Cancel'); cancel.onclick = cancelCard;
    const done = mk('button', 'primary', isNew ? 'Save note' : 'Done'); done.onclick = commitCard; done.title = 'Save (Ctrl+Enter)';
    btns.append(cancel, done);
  };
  [...cardEl.querySelectorAll('button')].forEach(b => b.type = 'button');
  paintBtns(); cardEl.append(btns); paintHead();
  if (isNew) setTimeout(() => ta.focus(), 0);
}
function placeCard() {
  if (!card) return;
  const W = innerWidth, H = innerHeight, cw = cardEl.offsetWidth, ch = cardEl.offsetHeight;
  if (card.placed) { cardEl.style.left = clamp(cardEl.offsetLeft, 0, Math.max(0, W - cw)) + 'px'; cardEl.style.top = clamp(cardEl.offsetTop, 0, Math.max(0, H - 40)) + 'px'; return; }   // moved by hand: stay there
  const s = shown.find(q => q.n === card.edit), minX = panel.classList.contains('hidden') ? 12 : panel.getBoundingClientRect().right + 12;
  let x, y;
  if (s) { const b = { ...s.g.box }, L = s.g.label; if (L) { b.x0 = Math.min(b.x0, L.x); b.x1 = Math.max(b.x1, L.x + L.w); b.y0 = Math.min(b.y0, L.y); } x = b.x1 + 22; if (x + cw > W - 12) x = b.x0 - 22 - cw; if (x < minX) x = W - cw - 330; y = (b.y0 + b.y1) / 2 - ch / 2; }
  else { x = W / 2 + 60; y = 90; }
  cardEl.style.left = clamp(x, minX, W - cw - 12) + 'px'; cardEl.style.top = clamp(y, 12, H - V.barH() - ch + 2) + 'px';
}
// the card moves by its header (a press on its buttons still clicks them) and then stays where it was put
function dragCard(ev) {
  if (!card || (ev.pointerType === 'mouse' && ev.button !== 0) || ev.target.closest('button')) return;
  ev.preventDefault();   // no text selection while dragging
  const r = cardEl.getBoundingClientRect(), ox = ev.clientX - r.left, oy = ev.clientY - r.top, head = ev.currentTarget;
  try { head.setPointerCapture(ev.pointerId); } catch { }
  cardEl.classList.add('moving');
  const move = e => {
    if (e.pointerId !== ev.pointerId || !card) return;
    card.placed = true;
    cardEl.style.left = clamp(e.clientX - ox, 0, Math.max(0, innerWidth - r.width)) + 'px';
    cardEl.style.top = clamp(e.clientY - oy, 0, Math.max(0, innerHeight - 40)) + 'px';
  };
  const up = e => { if (e.pointerId !== ev.pointerId) return; cardEl.classList.remove('moving'); head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
  head.addEventListener('pointermove', move); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
}

// ---------------- moving a note's points (Edit points on the card) ----------------
// The card's copy of the note changes as the points are dragged; Done on the card saves it, Cancel puts them back.
// A note pinned to the building keeps its points on the same surface: the dragged point slides along the surface's
// plane (lidar plane fit), or for notes without one it lands on the lidar surface at about the same range.
const ptCount = n => (n.anchor === 'world' && n.world ? n.world.pts.length : n.dirs.length);
function vertsOnScreen(n, P = viewParams(), cam = camAt(st.frame)) {   // every point of note n on screen (null if behind the view)
  const vs = n.anchor === 'world' && n.world ? n.world.pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z))) : n.dirs.map(d => c2v(P, dirToC(d)));
  return vs.map(v => (v[2] > ZN ? v2s(P, v) : null));
}
function vertexAt(x, y, r) {
  if (!card || !card.editPts || !shown.some(s => s.n === card.edit)) return -1;
  let best = -1, bd = r; vertsOnScreen(card.edit).forEach((p, k) => { if (p) { const d = Math.hypot(p[0] - x, p[1] - y); if (d < bd) { bd = d; best = k; } } });
  return best;
}
function setEditPts(on) {
  if (!card) return;
  card.editPts = on; card.dragPt = -1;
  if (on) {
    if (drawing) endDrawing();
    pv.pause();
    if (!shown.some(s => s.n === card.edit)) jumpTo(card.note, false);   // not on screen: go to its moment and view first
    banner.textContent = ptCount(card.edit) === 1 ? 'Drag the pin to move it · Esc or ✓ Done moving to stop · Cancel on the card puts it back'
      : 'Drag the white points to move the outline · Esc or ✓ Done moving to stop · Cancel on the card puts them back';
    banner.classList.remove('hidden');
  } else { banner.classList.add('hidden'); cv.classList.remove('nc-grab', 'nc-grabbing'); card.hoverPt = -1; }
  if (card.paintPts) card.paintPts();
  render();
}
function moveVertex(n, k, x, y, final) {
  const P = viewParams(), d = s2c(P, x, y), L = Math.hypot(d[0], d[1], d[2]), dc = d.map(v => v / L);
  if (!(n.anchor === 'world' && n.world)) { n.dirs[k] = cToDir(dc); return; }
  const w = n.world, cam = camAt(st.frame), u = c2w(cam, dc), p0 = w.pts[k];
  const D0 = Math.hypot(p0[0] - cam.x, p0[1] - cam.y, p0[2] - cam.z);
  const onPlane = (nm, q) => { const den = u[0] * nm[0] + u[1] * nm[1] + u[2] * nm[2]; if (Math.abs(den) < 0.05) return null; const t = ((q[0] - cam.x) * nm[0] + (q[1] - cam.y) * nm[1] + (q[2] - cam.z) * nm[2]) / den; return t > 0.3 && t < MAX_DIST ? t : null; };
  let t = null;
  if (w.normal) t = onPlane(w.normal, w.c);                         // the surface the note was pinned to
  else if (w.src === 'plane') t = onPlane([0, 0, 1], p0);           // estimated floor / ceiling
  if (t === null && final && cloud) {                               // uneven surface: the lidar surface nearest the old range
    const h = raycast(cam, u), tol = 0.35 * D0 + 0.5;
    if (h) { const c = [h, ...h.alts()].filter(a => Math.abs(a.t - D0) <= tol).sort((a, b) => Math.abs(a.t - D0) - Math.abs(b.t - D0))[0]; if (c) t = c.t; }
  }
  if (t === null) t = D0;
  w.pts[k] = [cam.x + u[0] * t, cam.y + u[1] * t, cam.z + u[2] * t].map(r3);
  w.c = [0, 1, 2].map(j => r3(w.pts.reduce((s, p) => s + p[j], 0) / w.pts.length));
  if (w.cam) w.dist = r3(Math.hypot(w.c[0] - w.cam[0], w.c[1] - w.cam[1], w.c[2] - w.cam[2]));
  const c0 = camAt(n.frame), q = w.pts[k];   // keep the directions from the note's own moment in step
  if (n.dirs && n.dirs.length === w.pts.length) n.dirs[k] = cToDir(w2c(c0, q[0] - c0.x, q[1] - c0.y, q[2] - c0.z));
}
function drawHandles(P) {
  if (!card || !card.editPts || !shown.some(s => s.n === card.edit)) return;
  const c = octx, col = catOf(card.edit.category).color;
  c.save();
  vertsOnScreen(card.edit, P).forEach((p, k) => {
    if (!p) return;
    const hot = k === card.dragPt || k === card.hoverPt, [x, y] = p;
    c.beginPath(); c.arc(x, y, hot ? 9 : 7, 0, 7); c.fillStyle = '#fff'; c.fill(); c.lineWidth = 3; c.strokeStyle = col; c.stroke();
    c.beginPath(); c.arc(x, y, hot ? 9 : 7, 0, 7); c.lineWidth = 1; c.strokeStyle = 'rgba(0,0,0,.7)'; c.stroke();
  });
  c.restore();
}
const prevPanoGrab = hooks.panoGrab;
hooks.panoGrab = ev => {
  const k = drawing ? -1 : vertexAt(ev.clientX, ev.clientY, ev.pointerType === 'mouse' ? 12 : 22);
  if (k < 0) return prevPanoGrab ? prevPanoGrab(ev) : null;
  pv.pause(); card.dragPt = k; cv.classList.add('nc-grabbing'); render();
  return {
    move(e) { if (!card || card.dragPt !== k) return; moveVertex(card.edit, k, e.clientX, e.clientY, false); card.ptsMoved = true; render(); V.drawMap(); },
    end(e, done) {
      if (!card) return;
      if (done) { moveVertex(card.edit, k, e.clientX, e.clientY, true); card.ptsMoved = true; }
      card.dragPt = -1; cv.classList.remove('nc-grabbing'); render(); V.drawMap();
    },
  };
};

// ---------------- jump to a note ----------------
function jumpTo(n, withCard) {
  if (drawing) endDrawing();
  pv.pause(); V.seekFrame(n.frame);
  if (n.view) V.setView(n.view.lon, n.view.pitch, n.view.fov);
  selectedId = n.id;
  if (withCard) openCard(n); else { render(); placeCard(); refreshList(); V.drawMap(); V.drawTimeline(); }
}

// ---------------- notes & inspection drawer ----------------
const SS_TAB = 'robot360.drawerTab';
let inspectHost = null, activeTab = 'notes';
const panel = mk('div', 'panel hidden'); panel.id = 'notesPanel';
panel.innerHTML = `<div class="hdr"><span id="npHeadTitle">Notes <span class="hint" id="npCount"></span></span><div class="seg np-tabs hidden" id="npTabs" role="tablist"><button type="button" id="npTabNotes" data-tab="notes" class="on" role="tab" aria-selected="true">Notes <span class="np-tcnt" id="npTabNotesCnt"></span></button><button type="button" id="npTabInspect" data-tab="inspect" role="tab" aria-selected="false">Inspect <span class="np-tbadge" id="npTabInsBadge"></span></button></div><button class="np-x" id="npClose" title="Hide (L)">×</button></div>
<div class="np-pane" id="npPaneNotes">
<div class="np-row"><input id="npSearch" type="text" placeholder="Search notes"></div>
<div class="np-row np-filters" id="npFilters"></div>
<div class="np-row np-sel"><select id="npCat" title="Category"></select><select id="npSev" title="Severity"></select><select id="npRoom" title="Room"></select><select id="npSort" title="Order"></select></div>
<div id="npList"></div>
<div class="np-foot"><label class="np-chk"><input type="checkbox" id="npShow"> Show on view</label><button id="npPrint" title="Printable report of the notes listed (with the filters above): print or save as PDF">Print</button><button id="npCsv" title="Download all notes as a spreadsheet (CSV)">CSV</button></div>
<div class="np-store" id="npStore"></div>
</div>
<div class="np-pane hidden" id="npPaneInspect"></div>`;
document.body.insertBefore(panel, cardEl);
panel.addEventListener('keydown', ev => ev.stopPropagation());
const npList = $('npList'), npPaneNotes = $('npPaneNotes'), npPaneInspect = $('npPaneInspect');
function setDrawerTab(tab, remember = true) {
  activeTab = inspectHost && tab === 'inspect' ? 'inspect' : 'notes';
  npPaneNotes.classList.toggle('hidden', activeTab !== 'notes');
  npPaneInspect.classList.toggle('hidden', activeTab !== 'inspect');
  const bn = $('npTabNotes'), bi = $('npTabInspect');
  if (bn) { bn.classList.toggle('on', activeTab === 'notes'); bn.setAttribute('aria-selected', String(activeTab === 'notes')); }
  if (bi) { bi.classList.toggle('on', activeTab === 'inspect'); bi.setAttribute('aria-selected', String(activeTab === 'inspect')); }
  const open = !panel.classList.contains('hidden');
  document.body.classList.toggle('inspecting', open && activeTab === 'inspect');
  if (remember && inspectHost) { try { sessionStorage.setItem(SS_TAB, activeTab); } catch { } }
  if (open) {
    if (activeTab === 'inspect') { if (inspectHost && inspectHost.onOpen) inspectHost.onOpen(); }
    else refreshList();
  }
}
function attachInspect(el, opts = {}) {
  inspectHost = { count: 0, ...opts };
  npPaneInspect.innerHTML = '';
  npPaneInspect.append(el);
  panel.classList.add('np-unified');
  $('npHeadTitle').classList.add('hidden');
  $('npTabs').classList.remove('hidden');
  $('npTabNotes').onclick = () => setDrawerTab('notes', true);
  $('npTabInspect').onclick = () => setDrawerTab('inspect', true);
  setDrawerTab(activeTab, false);
  refreshList();
}
function setInspectBadge(count) {
  const n = Math.max(0, Number(count) || 0);
  if (inspectHost) inspectHost.count = n;
  const b = $('npTabInsBadge'); if (b) b.textContent = n ? String(n) : '';
  const rb = $('lyNotesBtn');
  if (rb) {
    let dot = rb.querySelector('.ly-badge');
    if (!dot) { dot = mk('span', 'ly-badge'); rb.append(dot); }
    dot.textContent = n ? String(n) : '';
    dot.title = n ? `${n} unchecked issue${n === 1 ? '' : 's'} in this run` : '';
  }
}
$('npClose').onclick = () => toggleList(false);
$('npSearch').oninput = e => { filter.q = e.target.value.trim(); refreshList(); };
$('npShow').checked = showOnView;
function setShowOnView(on) {
  showOnView = $('npShow').checked = on;
  localStorage.setItem(LS_SHOW, on ? '1' : '0');
}
$('npShow').onchange = e => { setShowOnView(e.target.checked); refreshAll(); };
$('npCsv').onclick = exportCsv;
$('npPrint').onclick = printReport;
const opt = (sel, v, t) => { const o = mk('option', '', t); o.value = v; sel.append(o); };
for (const [v, t] of [['time', 'By time'], ['num', 'By number'], ['sev', 'Most severe'], ['due', 'By due date'], ['updated', 'Last changed']]) opt($('npSort'), v, t);
$('npCat').onchange = e => { filter.category = e.target.value; refreshList(); };
$('npSev').onchange = e => { filter.sev = +e.target.value; refreshList(); };
$('npRoom').onchange = e => { filter.room = e.target.value; refreshList(); };
$('npSort').onchange = e => { filter.sort = e.target.value; refreshList(); };
function fillSelects() {   // category and room lists follow the notes and rooms there are
  const keep = (sel, items, all, cur) => { sel.innerHTML = ''; opt(sel, '', all); for (const [v, t] of items) opt(sel, v, t); sel.value = items.some(([v]) => v === cur) ? cur : ''; return sel.value; };
  const cats = [...new Set(doc.items.map(n => n.category))].sort();
  filter.category = keep($('npCat'), cats.map(c => [c, `${c} (${doc.items.filter(n => n.category === c).length})`]), 'All categories', filter.category);
  keep($('npSev'), SEV.map((s, k) => [String(k + 1), `${k + 1} ${s}${k < 4 ? ' or worse' : ''}`]), 'Any severity', String(filter.sev || '')); filter.sev = +$('npSev').value || 0;
  const rooms = window.__rooms ? window.__rooms.doc.items.map(r => r.name || '(no name)') : [];
  $('npRoom').classList.toggle('hidden', !rooms.length);
  filter.room = keep($('npRoom'), [...new Set(rooms)].sort().map(r => [r, r]).concat(rooms.length ? [['-', 'No room']] : []), 'All rooms', filter.room);
}
function listedItems() {   // the list with its filters, in its order (also what Print prints)
  const q = filter.q.toLowerCase(), SORT = {
    time: (a, b) => a.t - b.t || a.num - b.num, num: (a, b) => a.num - b.num, sev: (a, b) => b.severity - a.severity || a.num - b.num,
    due: (a, b) => (a.due || '9999') .localeCompare(b.due || '9999') || a.num - b.num, updated: (a, b) => String(b.updated).localeCompare(String(a.updated)),
  };
  return doc.items.filter(n => (!filter.status || n.status === filter.status) && (!filter.category || n.category === filter.category) && (!filter.sev || n.severity >= filter.sev)
    && (!filter.room || (filter.room === '-' ? !roomOf(n) : roomName(n) === filter.room))
    && (!q || `#${n.num} ${n.category} ${n.notes} ${n.author} ${n.assignee || ''} ${n.status} ${roomName(n)} ${(n.comments || []).map(c => `${c.by} ${c.text}`).join(' ')}`.toLowerCase().includes(q))).sort(SORT[filter.sort] || SORT.time);
}
const chips = ['', ...STATUSES].map(s => { const b = mk('button', 'np-chip'); b.type = 'button'; b.onclick = () => { filter.status = s; refreshList(); }; $('npFilters').append(b); return { s, b }; });
function placeList() {
  // under the single top-left navigation row
  const tl = $('lyTopL'), cam = $('camPanel');
  const above = tl && tl.childElementCount && tl.getClientRects().length ? tl : null;
  const top = Math.max(10, above ? above.getBoundingClientRect().bottom + 8 : 10);
  panel.style.top = top + 'px';
  if (document.body.classList.contains('ly') && !document.body.classList.contains('phone')) {   // the list takes the left side down to the bar; the robot camera moves beside it
    panel.style.bottom = V.barH() + 'px'; cam.style.left = Math.round(panel.getBoundingClientRect().right + 10) + 'px'; return;
  }
  cam.style.left = '';
  let bottom = V.barH();
  if (!cam.classList.contains('hidden')) bottom = innerHeight - cam.getBoundingClientRect().top + 10;
  if (innerHeight - top - bottom < 200) bottom = V.barH();   // not enough room: cover the front-camera panel
  panel.style.bottom = bottom + 'px';
}
function toggleList(on, tab) {
  const wasOpen = !panel.classList.contains('hidden');
  if (tab && on === undefined) {
    on = !(wasOpen && activeTab === tab);
  } else {
    on = on === undefined ? !wasOpen : !!on;
  }
  panel.classList.toggle('hidden', !on); listBtn.classList.toggle('on', on);
  if (!on) {
    $('camPanel').style.left = '';   // back to its place under the rail
    document.body.classList.remove('inspecting');
    if (inspectHost && inspectHost.onClose) inspectHost.onClose();
  } else {
    let pick = tab;
    if (!pick && inspectHost) {
      let saved = ''; try { saved = sessionStorage.getItem(SS_TAB) || ''; } catch { }
      pick = saved === 'notes' || saved === 'inspect' ? saved : (inspectHost.count > 0 ? 'inspect' : 'notes');
    }
    placeList();
    setDrawerTab(pick || 'notes', !!tab);
  }
  if (card) placeCard();
}
new MutationObserver(() => { if (!panel.classList.contains('hidden')) placeList(); }).observe($('camPanel'), { attributes: true, attributeFilter: ['class'] });
const thumbSrc = n => n.snapshot ? (n.snapshot.startsWith('data:') ? n.snapshot : `${n.snapshot}?v=${n.snapVer || 0}`) : null;
function itemEl(n) {
  const col = catOf(n.category).color, it = mk('div', 'np-item' + (n.id === selectedId ? ' sel' : ''));
  let th;
  if (thumbSrc(n)) { th = mk('img', 'np-thumb'); th.src = thumbSrc(n); th.alt = ''; th.loading = 'lazy'; }
  else { th = mk('div', 'np-thumb'); th.style.background = hexA(col, 0.22); }
  const body = mk('div', 'np-body'), l1 = mk('div', 'np-l1'), num = mk('span', 'np-num', '#' + n.num);
  num.style.background = col;
  const sev = mk('span', 'np-sev', `${n.severity} ${SEV[n.severity - 1]}`); sev.style.color = SEV_COL[n.severity - 1];
  l1.append(num, mk('span', 'np-cat', n.category), sev);
  const l2 = mk('div', 'np-l2', (n.notes || '').split('\n')[0] || 'no description');
  if (!n.notes) l2.style.fontStyle = 'italic';
  const l3 = mk('div', 'np-l3'), time = mk('button', 'np-time', '▶ ' + fmt(n.t)), stc = mk('span', 'np-st', n.status);
  time.type = 'button'; time.title = 'Jump to this moment'; time.onclick = e => { e.stopPropagation(); jumpTo(n, false); };
  stc.style.color = STATUS_COL[n.status]; stc.style.borderColor = hexA(STATUS_COL[n.status], 0.5);
  l3.append(time, stc);
  if (n.anchor !== 'world') l3.append(mk('span', 'np-moment', 'this moment only'));
  if (n.author) l3.append(mk('span', 'np-by', n.author));
  if (n.assignee) l3.append(mk('span', 'np-by', '→ ' + n.assignee));
  if (n.due) { const d = mk('span', 'np-due' + (overdue(n) ? ' late' : ''), (overdue(n) ? 'overdue ' : 'due ') + fmtDue(n.due)); l3.append(d); }
  const rn = roomName(n); if (rn) l3.append(mk('span', 'np-room', rn));
  if (n.comments && n.comments.length) { const cm = mk('span', 'np-cmt', `💬 ${n.comments.length}`); cm.title = `${n.comments.length} comment${n.comments.length === 1 ? '' : 's'}`; l3.append(cm); }
  body.append(l1, l2, l3); it.append(th, body);
  it.onclick = () => jumpTo(n, true);
  return it;
}
function refreshList() {
  const cnt = doc.items.length;
  listBtn.textContent = cnt ? `Notes (${cnt})` : 'Notes';
  const tcnt = $('npTabNotesCnt'); if (tcnt) tcnt.textContent = cnt ? String(cnt) : '';
  if (panel.classList.contains('hidden')) return;
  const open = doc.items.filter(n => n.status !== 'Closed').length;
  $('npCount').textContent = cnt ? `· ${cnt}, ${open} not closed` : '';
  for (const { s, b } of chips) { const k = s ? doc.items.filter(n => n.status === s).length : cnt; b.textContent = `${s || 'All'} ${k}`; b.classList.toggle('on', filter.status === s); }
  fillSelects();
  const items = listedItems();
  npList.innerHTML = '';
  if (!items.length) npList.append(mk('div', 'np-empty', cnt ? 'No notes match.' : 'No notes yet. Press N (or ＋ Note), then click around something on the view.'));
  for (const n of items) npList.append(itemEl(n));
  const sel = npList.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  const stEl = $('npStore');
  const inSite = /^\/run\//.test(location.pathname) || !!(window.__runPanel && window.__runPanel.site);
  stEl.className = 'np-store' + (storage === 'browser' ? ' warn' : '');
  stEl.textContent = storage === 'file' ? (inSite ? 'Saved to site issues (shared across runs on this floor)' : 'Saved on this computer: viewer\\data\\annotations.json')
    : storage === 'browser' ? '⚠ Saved in this browser only. Close the viewer\'s black window and open "Open 360 Viewer.cmd" again to save notes to the notes file.' : 'Loading…';
}

// ---------------- floor plan pins and timeline dots ----------------
const listedNotes = () => {
  const out = doc.items.filter(n => showOnView || n.id === selectedId);
  if (card && card.isNew) out.push(card.edit);
  return out;
};
hooks.afterMap = ctx => {
  mapPins = [];
  const sel = card ? card.note.id : selectedId;
  for (const n of listedNotes()) {
    const p = notePos(n), cw = mapCv.clientWidth, chh = mapCv.clientHeight, X0 = V.msx(p.x), Y0 = V.msy(p.y), on = n.id === sel;
    const X = clamp(X0, 6, cw - 6), Y = clamp(Y0, 6, chh - 6), off = X !== X0 || Y !== Y0;   // beyond the plan's edge: shown on the edge, hollow
    ctx.beginPath(); ctx.arc(X, Y, on ? 6 : 4.5, 0, 7); ctx.fillStyle = catOf(n.category).color; if (off) { ctx.globalAlpha = 0.85; ctx.lineWidth = 2.5; ctx.strokeStyle = ctx.fillStyle; ctx.stroke(); ctx.globalAlpha = 1; } else ctx.fill();
    ctx.lineWidth = on ? 2 : 1.5; ctx.strokeStyle = on ? '#fff' : '#0b0d12'; if (!off) ctx.stroke();
    if (n.anchor !== 'world') { ctx.beginPath(); ctx.arc(X, Y, 1.6, 0, 7); ctx.fillStyle = '#0b0d12'; ctx.fill(); }
    mapPins.push({ n, X, Y });
  }
};
function pinAt(ev) {
  const r = mapCv.getBoundingClientRect();
  const [x, y] = V.screenToMapPx ? V.screenToMapPx(ev.clientX - r.left, ev.clientY - r.top) : [ev.clientX - r.left, ev.clientY - r.top];
  let best = null, bd = 8; for (const p of mapPins) { const d = Math.hypot(p.X - x, p.Y - y); if (d < bd) { bd = d; best = p; } }
  return best;
}
const tipText = n => `#${n.num} ${n.category} · ${n.status} · ${fmt(n.t)}${n.notes ? ' · ' + n.notes.split('\n')[0].slice(0, 50) : ''}`;
hooks.mapTip = ev => { const p = pinAt(ev); return p ? { text: tipText(p.n) + ' (click to jump)', img: thumbSrc(p.n) } : null; };
hooks.mapClick = ev => {
  if (drawing && drawing.dirs.length) { toast('Finish the note first (Enter or double-click), or press Esc to cancel'); return true; }
  const p = pinAt(ev); if (!p) { if (drawing) endDrawing(); return false; }
  if (card && card.isNew && p.n === card.edit) return true;
  jumpTo(p.n, true); return true;
};
const markY = y => Math.min(y + 13, tl.clientHeight - 6.5);   // note marks: a row under the keyframe ticks
hooks.afterTimeline = (ctx, y) => {
  tlMarks = [];
  const sel = card ? card.note.id : selectedId, my = markY(y);
  for (const n of listedNotes()) {
    const X = V.tlX(n.t), on = n.id === sel;
    ctx.beginPath(); ctx.arc(X, my, on ? 5.5 : 4.5, 0, 7); ctx.fillStyle = catOf(n.category).color; ctx.fill();
    ctx.lineWidth = on ? 2 : 1.5; ctx.strokeStyle = on ? '#fff' : '#0b0d12'; ctx.stroke();
    tlMarks.push({ n, X });
  }
};
function markAt(ev) {
  const y = tl.clientHeight / 2 + 4; if (ev.offsetY < y + 4) return null;
  let best = null, bd = 7; for (const m of tlMarks) { const d = Math.abs(m.X - ev.offsetX); if (d < bd) { bd = d; best = m; } }
  return best;
}
hooks.timelineTip = ev => { const m = markAt(ev); return m ? { time: `#${m.n.num} ${m.n.category} · ${fmt(m.n.t)}`, sub: `${m.n.status}${m.n.notes ? ' · ' + m.n.notes.split('\n')[0].slice(0, 50) : ''}`, img: thumbSrc(m.n) } : null; };
hooks.timelineDown = ev => {
  if (drawing && drawing.dirs.length) { toast('Finish the note first (Enter or double-click), or press Esc to cancel'); return true; }
  if (drawing) endDrawing();
  const m = markAt(ev); if (!m) return false;
  if (!(card && card.isNew && m.n === card.edit)) jumpTo(m.n, true);
  return true;
};

// ---------------- 360 view interaction ----------------
hooks.afterDraw = () => {
  if (drawing && st.frame !== drawing.frame) {
    if (!drawing.dirs.length) drawing.frame = st.frame;
    else { toast('Note cancelled because the video moved'); endDrawing(); }
  }
  render();
};
hooks.panoClick = ev => {
  if (drawing) { addVertex(ev.clientX, ev.clientY); return true; }
  if (card && card.editPts) return true;   // moving points: a stray click must not play the video or open another note
  const n = hitTest(ev.clientX, ev.clientY);
  if (!n) return false;
  if (!(card && n === card.edit)) openCard(doc.items.find(x => x.id === n.id) || n);
  return true;
};
cv.addEventListener('pointermove', ev => {
  if (drawing) { drawing.mouse = [ev.clientX, ev.clientY]; render(); return; }
  if (ev.buttons) return;
  if (card && card.editPts) {
    const k = vertexAt(ev.clientX, ev.clientY, ev.pointerType === 'mouse' ? 12 : 22);
    cv.classList.toggle('nc-grab', k >= 0); if (k !== card.hoverPt) { card.hoverPt = k; render(); }
    return;
  }
  const n = hitTest(ev.clientX, ev.clientY), id = n ? n.id : null;
  if (id !== hoverId) { hoverId = id; cv.style.cursor = n ? 'pointer' : ''; render(); }
});
cv.addEventListener('pointerleave', () => { if (drawing) { drawing.mouse = null; render(); } else if (hoverId) { hoverId = null; cv.style.cursor = ''; render(); } });
cv.addEventListener('dblclick', ev => { if (drawing) { ev.preventDefault(); finishDrawing(); } });
document.addEventListener('click', ev => {   // the play button would move the video away from an unfinished outline
  if (drawing && drawing.dirs.length && ev.target.closest && ev.target.closest('#play')) { ev.stopPropagation(); ev.preventDefault(); toast('Finish the note first (Enter or double-click), or press Esc to cancel'); }
}, true);
hooks.keydown = ev => {
  const k = ev.key;
  if (drawing) {
    if (k === 'Enter') { ev.preventDefault(); finishDrawing(); return true; }
    if (k === 'Escape') { endDrawing(); toast('Note cancelled'); return true; }
    if (k === 'Backspace' || (ev.ctrlKey && (k === 'z' || k === 'Z'))) { ev.preventDefault(); drawing.dirs.pop(); bannerText(); render(); return true; }
    if ([' ', 'ArrowLeft', 'ArrowRight', ',', '.', '[', ']'].includes(k)) {
      if (drawing.dirs.length) { ev.preventDefault(); toast('Finish the note first (Enter or double-click), or press Esc to cancel'); return true; }
      endDrawing(); return false;
    }
    if (k === 'n' || k === 'N') { finishDrawing(); return true; }
    return false;
  }
  if (card && k === 'Escape') { if (card.editPts) setEditPts(false); else cancelCard(); return true; }
  return false;
};
hooks.newNote = () => { if (drawing) finishDrawing(); else startDrawing(); };
hooks.toggleList = () => toggleList();
hooks.resize = () => { if (!panel.classList.contains('hidden')) placeList(); render(); placeCard(); };
addBtn.onclick = () => { addBtn.blur(); hooks.newNote(); };
listBtn.onclick = () => { listBtn.blur(); toggleList(); };

// ---------------- thumbnail of the view ----------------
async function takeSnapshot(n) {
  if (!V.frameReady()) return;
  try {
    highlightId = n.id; V.draw(true);   // fresh frame with the note highlighted; copy it before the browser presents it
    const s = shown.find(q => q.n.id === n.id), W = cv.clientWidth, H = cv.clientHeight, A = 16 / 9;
    let b = s ? { ...s.g.box } : { x0: W * 0.3, y0: H * 0.3, x1: W * 0.7, y1: H * 0.7 };
    if (s && s.g.label) { const L = s.g.label; b.x0 = Math.min(b.x0, L.x); b.y0 = Math.min(b.y0, L.y); b.x1 = Math.max(b.x1, L.x + L.w); b.y1 = Math.max(b.y1, L.y + L.h); }
    let w = Math.max((b.x1 - b.x0) * 1.6, W * 0.38), h = Math.max((b.y1 - b.y0) * 1.6, W * 0.38 / A);
    if (w / h > A) h = w / A; else w = h * A;
    const k = Math.min(1, W / w, H / h); w *= k; h *= k;
    const sx = clamp((b.x0 + b.x1) / 2 - w / 2, 0, W - w), sy = clamp((b.y0 + b.y1) / 2 - h / 2, 0, H - h);
    const out = document.createElement('canvas'); out.width = 384; out.height = 216; const c = out.getContext('2d');
    const kg = cv.width / W, ko = ov.width / W;
    c.drawImage(cv, sx * kg, sy * kg, w * kg, h * kg, 0, 0, 384, 216);
    c.drawImage(ov, sx * ko, sy * ko, w * ko, h * ko, 0, 0, 384, 216);
    highlightId = null; render();
    if (storage === 'file') {
      const blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.82));
      const r = await fetch(`api/snapshot/${n.id}.jpg`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      n.snapshot = `data/snapshots/${n.id}.jpg`;
    } else n.snapshot = out.toDataURL('image/jpeg', 0.7);
    n.snapVer = Date.now(); save(); refreshList();
  } catch (e) { highlightId = null; console.warn('snapshot failed', e); }
}

// ---------------- printable report (the list as filtered) ----------------
async function printReport() {
  const TL = window.__tools; if (!TL) return;
  const items = listedItems(), parts = [];
  if (filter.status) parts.push(filter.status); if (filter.category) parts.push(filter.category); if (filter.sev) parts.push(`severity ${filter.sev}+`);
  if (filter.room) parts.push(filter.room === '-' ? 'no room' : filter.room); if (filter.q) parts.push(`"${filter.q}"`);
  const head = mk('div', 'ps-head'); head.append(mk('div', 'ps-title', `Notes · ${T.title}`), mk('div', 'ps-sub', `${items.length} of ${doc.items.length} notes${parts.length ? ' · ' + parts.join(', ') : ''} · printed ${fmtDate(nowIso())}`));
  const t = mk('table'), tr = mk('tr'); for (const h of ['Picture', '#', 'Note', 'Status', 'People', 'Where']) tr.append(mk('th', '', h)); t.append(tr);
  for (const n of items) {
    const r = mk('tr'), pic = mk('td');
    if (thumbSrc(n)) { const im = mk('img', 'ps-thumb'); im.src = thumbSrc(n); pic.append(im); }
    const note = mk('td'); note.append(mk('b', '', `${n.category} · ${n.severity} ${SEV[n.severity - 1]}`), mk('div', '', n.notes || '(no description)'));
    for (const c of n.comments || []) note.append(mk('div', 'ps-dim', `${c.by} (${fmtDate(c.at)}): ${c.text}`));
    const stc = mk('td'); stc.append(mk('div', '', n.status));
    if (n.due) stc.append(mk('div', overdue(n) ? 'ps-late' : '', `${overdue(n) ? 'Overdue' : 'Due'} ${fmtDue(n.due)}`));
    const ppl = mk('td'); if (n.author) ppl.append(mk('div', '', 'Noted by ' + n.author)); if (n.assignee) ppl.append(mk('div', '', 'Assigned to ' + n.assignee));
    ppl.append(mk('div', 'ps-dim', fmtDate(n.created)));
    const wh = mk('td'); if (roomName(n)) wh.append(mk('div', '', roomName(n)));
    wh.append(mk('div', '', `Video ${fmt(n.t)}`), mk('div', 'ps-dim', n.anchor === 'world' && n.world ? `${surfaceText(n)}, x ${n.world.c[0].toFixed(1)} y ${n.world.c[1].toFixed(1)} m` : 'this moment only'));
    const a = mk('a', 'ps-dim', 'open'); a.href = `${location.origin}${location.pathname}#note=${n.num}`; wh.append(a);
    r.append(pic, mk('td', '', '#' + n.num), note, stc, ppl, wh); t.append(r);
  }
  await TL.printSheet([head, items.length ? t : mk('div', 'ps-dim', 'No notes match the filters.'), mk('div', 'ps-foot', 'Robot360 · names are as typed by the people who made or changed each note')]);
}

// ---------------- CSV export ----------------
const localTime = iso => { const d = new Date(iso); if (isNaN(d)) return iso || ''; const p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
function exportCsv() {
  const cell = (v, text) => { let s = v === null || v === undefined ? '' : String(v); if (text && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['number', 'category', 'status', 'severity', 'severity_label', 'notes', 'noted_by', 'assigned_to', 'due', 'room', 'created', 'updated', 'video_time', 'video_seconds', 'frame',
    'mapping_seconds', 'pinned_to', 'surface', 'x_m', 'y_m', 'z_m', 'robot_x_m', 'robot_y_m', 'robot_heading_deg', 'picture', 'open_link', 'comments_count', 'comments', 'history_count'];
  const rows = [head.join(',')];
  for (const n of [...doc.items].sort((a, b) => a.num - b.num)) {
    const w = n.anchor === 'world' && n.world ? n.world : null;
    const cmts = Array.isArray(n.comments) ? n.comments : [], hist = Array.isArray(n.history) ? n.history : [];
    const cmtText = cmts.map(c => `${localTime(c.at)} ${c.by}: ${c.text}`).join(' | ');
    rows.push([cell(n.num), cell(n.category, 1), cell(n.status), cell(n.severity), cell(SEV[n.severity - 1]), cell(n.notes, 1), cell(n.author, 1), cell(n.assignee, 1), cell(n.due), cell(roomName(n), 1), cell(localTime(n.created)), cell(localTime(n.updated)),
      cell(fmt(n.t)), cell(n.t.toFixed(2)), cell(n.frame), cell((n.t + T.robotOffset).toFixed(2)), cell(w ? 'building' : 'moment only'), cell(w ? surfaceText(n) : ''),
      cell(w ? w.c[0] : ''), cell(w ? w.c[1] : ''), cell(w ? w.c[2] : ''), cell(n.robot.x), cell(n.robot.y), cell(n.robot.heading),
      cell(n.snapshot && !n.snapshot.startsWith('data:') ? n.snapshot.replace(/\//g, '\\') : ''), cell(`${location.origin}${location.pathname}#note=${n.num}`),
      cell(cmts.length), cell(cmtText, 1), cell(hist.length)].join(','));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `${T.id || 'hallway'}_notes_${new Date().toISOString().slice(0, 10)}.csv`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Exported ${doc.items.length} note${doc.items.length === 1 ? '' : 's'} to your Downloads folder`);
}

// ---------------- load / save ----------------
function normalize(j) {
  const d = { version: 1, title: T.title, video: T.video, categories: DEFAULT_CATS.map(c => ({ ...c })), items: [] };
  for (const c of j.categories || []) if (c && c.name && !d.categories.some(x => x.name === c.name)) d.categories.push({ name: String(c.name), color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#cfd6e2' });
  for (const n of j.items || []) {
    if (!n || !n.id || !Array.isArray(n.dirs) || !n.dirs.length) continue;
    d.items.push({ status: 'Open', severity: 2, notes: '', author: '', assignee: '', due: '', category: 'Observation', anchor: 'moment', snapshot: null, ...n,
      comments: Array.isArray(n.comments) ? n.comments : [],
      history: Array.isArray(n.history) ? n.history : [],
      frame: clampF(n.frame | 0), t: +n.t || (n.frame | 0) / FPS, robot: n.robot || { x: r3(fx(clampF(n.frame | 0))), y: r3(fy(clampF(n.frame | 0))), heading: 0 } });
  }
  if (j.updated) d.updated = j.updated;
  return d;
}
let saveTimer = 0, pending = false;
function save() { pending = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush, 250); }
async function flush(keepalive = false) {
  clearTimeout(saveTimer); if (!pending) return; pending = false;
  doc.updated = nowIso();
  try { localStorage.setItem(LS_NOTES, JSON.stringify({ ...doc, storage })); } catch (e) { console.warn('local copy failed', e); }
  if (storage !== 'file') { refreshList(); return; }
  try {
    const r = await fetch('api/notes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc), keepalive });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  } catch (e) {
    console.warn('save failed', e); storage = 'browser';
    try { localStorage.setItem(LS_NOTES, JSON.stringify({ ...doc, storage })); } catch { }
    toast('Could not write the notes file - notes are kept in this browser for now', 4000); refreshList();
  }
}
addEventListener('pagehide', () => { if (pending) flush(true); });
async function load() {
  let local = null; try { local = JSON.parse(localStorage.getItem(LS_NOTES) || 'null'); } catch { }
  try {
    const r = await fetch('api/notes', { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('no notes api');
    const j = await r.json(); if (!j || !Array.isArray(j.items)) throw new Error('bad notes file');
    doc = normalize(j); storage = 'file';
    if (local && local.storage === 'browser' && Array.isArray(local.items)) {   // notes made while the old server was running
      const extra = normalize(local).items.filter(n => !doc.items.some(x => x.id === n.id));
      for (const c of local.categories || []) if (c && c.name && !doc.categories.some(x => x.name === c.name)) doc.categories.push(c);
      for (const n of extra) {
        if (doc.items.some(x => x.num === n.num)) n.num = doc.items.reduce((m, x) => Math.max(m, x.num), 0) + 1;
        if (n.snapshot && n.snapshot.startsWith('data:')) {
          try { const blob = await (await fetch(n.snapshot)).blob(); const u = await fetch(`api/snapshot/${n.id}.jpg`, { method: 'PUT', body: blob }); n.snapshot = u.ok ? `data/snapshots/${n.id}.jpg` : null; } catch { n.snapshot = null; }
        }
        doc.items.push(n);
      }
      pending = true; await flush();
      if (extra.length) toast(`Moved ${extra.length} note${extra.length > 1 ? 's' : ''} from this browser into the notes file`, 4000);
    }
  } catch (e) {
    storage = 'browser';
    if (local && Array.isArray(local.items)) doc = normalize(local);
  }
  refreshAll(); openFromHash();
}
function openFromHash() {   // ...index.html#note=3 opens note 3
  const m = /note=(\d+)/.exec(location.hash); if (!m) return;
  const n = doc.items.find(x => x.num === +m[1]); if (n) setTimeout(() => jumpTo(n, true), 300);
}
addEventListener('hashchange', openFromHash);

window.__notes = { get doc() { return doc; }, get wallGrid() { return wallGrid; }, occluded, get storage() { return storage; }, get shown() { return shown; }, get card() { return card; }, get drawing() { return drawing; },
  refresh: refreshAll, refreshCard, listedItems, printReport, get filter() { return filter; }, roomName,
  get cloudReady() { return loadCloud(); }, camAt, raycast, anchor,
  // the lidar cloud (Float32Array x, y, z in metres, map frame) once loaded, for measure.js
  get cloud() { return cloud; },
  // lidar points within r of p (measure.js: is there really a surface there?)
  pointsNear(p, r) { if (!cloud) return 0; let n = 0; const r2 = r * r; for (let k = 0; k < cloud.length; k += 3) { const dx = cloud[k] - p[0], dy = cloud[k + 1] - p[1], dz = cloud[k + 2] - p[2]; if (dx * dx + dy * dy + dz * dz < r2) n++; } return n; }, startDrawing, finishDrawing, addVertex, jumpTo, openCard, commitCard, toggleList, attachInspect, setDrawerTab, setInspectBadge, get activeTab() { return activeTab; }, get drawerOpen() { return !panel.classList.contains('hidden'); }, exportCsv, render, flush,
  project(p, i = st.frame) { const P = viewParams(), cam = camAt(i), v = c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)); return v[2] > ZN ? v2s(P, v) : null; },
  projectPoly(pts, i = st.frame) {
    const P = viewParams(), cam = camAt(i);
    const vs = pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)));
    const c = clipPoly(vs);
    return c.length >= 3 ? c.map(v => v2s(P, v)) : null;
  },
  screenToDir(x, y) { return cToDir(s2c(viewParams(), x, y)); } };
load();
})();
