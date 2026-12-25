// scene.js - where the 360 camera is, the lidar cloud, and what a line of sight meets.
// Owns the one decoded copy of the cloud (notes, measurements, edges and the Cloud tab all read it), the camera's
// position at each frame, and the way between a screen point, a direction and a place in the building.
// It lives as long as the page: another visit opens as another page.
(() => {
'use strict';
const V = window.__viewer;
if (!V || !V.hooks) return;
const { T, D2R, fx, fy, fh, ffwd, clampF, st } = V;
const MP = T.map, ov = document.getElementById('ov');
const CAM = T.camera || { cz: 0.615, dfwd: 0.1, dleft: -0.04, dyaw: -0.4, floorZ: -0.58, ceilZ: 2.15 };
// camera height: fixed on the robot (camera.cz); a run carried by hand can give it per frame (T.camZ, cm);
// V.camDz is the change set by hand in the Display menu (tools.js, "Camera height"), 0 = the pipeline's fit
const camZ = i => (T.camZ ? T.camZ[clampF(i)] / 100 : CAM.cz) + (V.camDz || 0);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r3 = v => Math.round(v * 1000) / 1000;
const ZN = 0.05;           // near clipping plane (view space)

// ---------------- lidar cloud (Int16 centimetres x, y, z in the map frame) ----------------
let cloud = null, index = null;   // index (cloud-index.js): the stretches of the cloud near a ray or a spot
// Decode once for notes, measurements and the Cloud tab. Let the first panorama
// paint first unless the operator explicitly requests the geometry sooner.
let cloudTask;
function loadCloud() {
  if (!T.cloud) return Promise.resolve(null);
  if (!cloudTask) cloudTask = (async () => {
    const response = await fetch(T.cloud);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    index = await window.R360CloudIndex.build(new Int16Array(await response.arrayBuffer()), () => new Promise(done => setTimeout(done, 0)));
    cloud = index.points;
    st.dirty = true;
    return cloud;
  })().catch(e => { console.warn('Could not load the point cloud', e); cloudTask = null; return null; });   // the next use tries again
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
  const P = cloud, ox = o.x, oy = o.y, oz = o.z, ux = u[0], uy = u[1], uz = u[2], hits = [], ang = 0.0065 * wide, r0 = 0.035 * wide, near = index.alongRay([ox, oy], u, ang, r0, 45);
  for (let k = 0; k < near.length; k += 2) for (let i = near[k]; i < near[k + 1]; i += 3) {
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
  // nor do the few loose points the mapping left where the robot now stands: something real within a metre has many more
  const real = c => c.t > 1 || lazyWide().some(w => Math.abs(w.t - c.t) < 0.3 && w.n >= 15);
  const hit = alts.find(c => !c.graze && real(c)) || alts.find(real) || alts[0];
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
  const near = index.around((x0 + x1) / 2, (y0 + y1) / 2, Math.max(x1 - x0, y1 - y0) / 2);
  for (let k = 0; k < near.length; k += 2) for (let i = near[k]; i < near[k + 1] && sel.length < 18000; i += 3) {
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
// Something tall that was put on the floor after the map was made (a ladder, a trolley): the map has its floor, but the
// rays above it go on to the wall behind, and half a second later the outline had slid off it. When an outline goes from
// the floor up past the camera's height and everything above the floor is well behind its foot, it stands upright there.
function standing(cam, us, pts) {
  const away = p => Math.hypot(p[0] - cam.x, p[1] - cam.y), up = cam.z - CAM.floorZ;
  const feet = us.filter((u, k) => pts[k][2] < CAM.floorZ + 0.15 && u[2] < -0.03);
  if (pts.length < 3 || !feet.length || Math.max(...us.map(u => u[2])) <= 0) return null;
  // the foot: the lowest corner's ray on the floor, at the height the camera stands on (the lidar floor can sag far off)
  const u0 = feet.reduce((a, b) => b[2] < a[2] ? b : a), t0 = -up / u0[2], foot = [u0[0] * t0, u0[1] * t0], near = Math.hypot(...foot);
  const high = pts.filter(p => p[2] > CAM.floorZ + 0.3 && away(p) > 0.6 * near), behind = Math.min(...high.map(away));   // nearer: something in front
  // Not when it may as well be on the wall behind: a loose outline around a far door also begins on the floor in front of
  // it, so the foot has to be 5 degrees below the foot of that wall. Nor when it runs along a wall from the floor up.
  if (t0 < 0.3 || !high.length || behind < 1.25 * near + 0.5 || Math.atan2(up, near) - Math.atan2(up, behind) < 5 * D2R) return null;
  if (high.every(p => alongSurface([cam.x + foot[0], cam.y + foot[1], CAM.floorZ], p))) return null;
  // upright, facing the camera
  const nx = us.reduce((s, u) => s + u[0], 0), ny = us.reduce((s, u) => s + u[1], 0), reach = foot[0] * nx + foot[1] * ny, ts = us.map(u => reach / (u[0] * nx + u[1] * ny));
  return ts.every(t => t > 0.3 && t < 2 * t0) ? us.map((u, k) => [cam.x + u[0] * ts[k], cam.y + u[1] * ts[k], cam.z + u[2] * ts[k]]) : null;
}
// does the map have a surface all the way from a to b? (a pipe up a side wall: yes. From a ladder's foot to the wall
// behind it: no, that is open floor)
function alongSurface(a, b) {
  return [0.3, 0.5, 0.7].every(k => {
    const [x, y, z] = a.map((v, i) => v + (b[i] - v) * k), near = index.around(x, y, 0.2);
    for (let j = 0; j < near.length; j += 2) for (let i = near[j]; i < near[j + 1]; i += 3) if ((cloud[i] - x) ** 2 + (cloud[i + 1] - y) ** 2 + (cloud[i + 2] - z) ** 2 < 0.04) return true;
    return false;
  });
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
  let pts = us.map((u, k) => {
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
  const stand = standing(cam, us, pts);
  if (stand) pts = stand;
  const c = [0, 1, 2].map(k => pts.reduce((s, p) => s + p[k], 0) / pts.length);
  const src = stand ? 'mixed' : good.every(x => x.src === 'lidar') ? 'lidar' : good.some(x => x.src === 'lidar') ? 'mixed' : 'plane';
  return { anchor: 'world', world: { pts: pts.map(p => p.map(r3)), c: c.map(r3), normal: stand ? null : surfaceNormal(pts, cam), ...(stand ? { stand: true } : {}), cam: [r3(cam.x), r3(cam.y), r3(cam.z)], dist: r3(Math.hypot(c[0] - cam.x, c[1] - cam.y, c[2] - cam.z)), src } };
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

window.__scene = { CAM, ZN, camAt, camZ, loadCloud, buildWalls, raycast, anchor,
  // the lidar cloud (Float32Array x, y, z in metres, map frame) once loaded
  get cloud() { return cloud; }, get wallGrid() { return wallGrid; }, get index() { return index; },
  // world <-> camera (equirect) space <-> view space <-> screen
  w2c, c2w, dirToC, cToDir, c2v, v2s, s2c, viewParams, clipPoly,
  // lidar points within r of p (is there really a surface there?)
  pointsNear(p, r) { if (!cloud) return 0; let n = 0; const r2 = r * r, near = index.around(p[0], p[1], r); for (let j = 0; j < near.length; j += 2) for (let k = near[j]; k < near[j + 1]; k += 3) { const dx = cloud[k] - p[0], dy = cloud[k + 1] - p[1], dz = cloud[k + 2] - p[2]; if (dx * dx + dy * dy + dz * dz < r2) n++; } return n; },
  project(p, i = st.frame) { const P = viewParams(), cam = camAt(i), v = c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)); return v[2] > ZN ? v2s(P, v) : null; },
  projectPoly(pts, i = st.frame) {
    const P = viewParams(), cam = camAt(i);
    const vs = pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)));
    const c = clipPoly(vs);
    return c.length >= 3 ? c.map(v => v2s(P, v)) : null;
  },
  screenToDir(x, y) { return cToDir(s2c(viewParams(), x, y)); } };
})();
