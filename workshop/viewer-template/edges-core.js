// edges-core.js - structural edges in the lidar map, for the ruler to snap to. Shared by the viewer (edges.js, for runs
// processed before ) and processing (lib/edges.mjs writes data/edges.json), so both find the same edges.
//   R360Edges.build(cloud, { floorZ, ceilZ }) -> { walls, lines, openings, corners, ms }   cloud: Float32Array x, y, z ...
//     (the web cloud: data/cloud.bin, 3 cm grid, 1 cm steps)
// Lines: corner (two walls meeting, floor to top), end (a wall that stops with open floor beyond), jamb (a door or
// opening side, floor to head) and head (the underside of the wall over an opening), floor / ceiling (where a wall
// meets them), top (the top edge of something that stops short of the ceiling: a crate, a counter).
// How: the map points between floor + 0.3 m and ceiling - 0.3 m are counted in 3 cm floor cells; cells with a column of
// points are wall. Cells with points only above door height (the wall over a door, a beam) are looked at after the rest,
// so a wall stops at the door's side and not somewhere over the door. Straight walls are found with a Hough transform on those cells, refitted by least squares, cut at
// gaps over 25 cm and merged when they continue each other (gap under 30 cm). Each wall's height comes from its own
// points. Two walls whose ends meet make a corner; two pieces of one wall line with a 0.55-2.6 m gap of open floor
// make an opening. Exploration and numbers: project notes.
(function (root) {
'use strict';
const D2R = Math.PI / 180, RES = 0.03, BAND = 0.3, DOOR = 1.8;   // m above the floor: lower than any door head
function build(P, { floorZ, ceilZ }) {
  if (!P || !P.length) return null;
  const t0 = Date.now(), FZ = floorZ, CZ = ceilZ, zLo = FZ + BAND, zHi = CZ - BAND;
  // 1. floor cells with a column of points
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < P.length; k += 3) { const z = P[k + 2]; if (z <= zLo || z >= zHi) continue; const x = P[k], y = P[k + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (!isFinite(x0)) return null;
  x0 -= 0.005; y0 -= 0.005;   // the web cloud is on a 1 cm grid: cell borders half-way between its values, so each 3 cm cell holds 3 of them
  const W = Math.ceil((x1 - x0) / RES) + 1, H = Math.ceil((y1 - y0) / RES) + 1, cnt = new Uint16Array(W * H), low = new Uint8Array(W * H), sx = new Float64Array(W * H), sy = new Float64Array(W * H);
  for (let k = 0; k < P.length; k += 3) { const z = P[k + 2]; if (z <= zLo || z >= zHi) continue; const i = Math.floor((P[k + 1] - y0) / RES) * W + Math.floor((P[k] - x0) / RES); if (cnt[i] < 65535) { cnt[i]++; sx[i] += P[k]; sy[i] += P[k + 1]; } if (z < FZ + DOOR && low[i] < 255) low[i]++; }
  const minCol = Math.max(6, Math.round(0.15 * (zHi - zLo) / RES));   // 15 % of the band height has points
  const standing = i => i >= 0 && i < cnt.length && cnt[i] >= minCol && low[i] >= 3;   // wall down here, not only over a door
  const cx = [], cy = [], cw = [], high = [];
  for (let i = 0; i < cnt.length; i++) if (cnt[i] >= minCol) { cx.push(sx[i] / cnt[i]); cy.push(sy[i] / cnt[i]); /* the points' own mean: no half-cell bias */ cw.push(Math.min(cnt[i], 40)); high.push(!standing(i)); }
  const n = cx.length, alive = Uint8Array.from(high, h => !h);
  // 2. Hough: 1 deg x 3 cm
  const NA = 180, cs = new Float32Array(NA), sn = new Float32Array(NA);
  for (let a = 0; a < NA; a++) { cs[a] = Math.cos(a * D2R); sn[a] = Math.sin(a * D2R); }
  const RMAX = Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(y0), Math.abs(y1))) + 1, NR = Math.ceil(2 * RMAX / RES) + 1;
  const acc = new Float32Array(NA * NR);
  const vote = (j, s) => { for (let a = 0; a < NA; a++) acc[a * NR + Math.floor((cx[j] * cs[a] + cy[j] * sn[a] + RMAX) / RES)] += s * cw[j]; };
  const minVote = 0.5 / RES * minCol;   // about 50 cm of wall at least a quarter of the band high
  const walls = [];
  for (const above of [false, true]) {
  for (let j = 0; j < n; j++) if (high[j] === above) { alive[j] = 1; vote(j, 1); } else if (alive[j]) { alive[j] = 0; vote(j, -1); }
  for (let iter = 0; iter < 400; iter++) {
    let bi = 0; for (let i = 1; i < acc.length; i++) if (acc[i] > acc[bi]) bi = i;
    if (acc[bi] < minVote) break;
    const a = Math.floor(bi / NR), rho = (bi % NR + 0.5) * RES - RMAX, nx = cs[a], ny = sn[a];
    const on = []; for (let j = 0; j < n; j++) if (alive[j] && Math.abs(cx[j] * nx + cy[j] * ny - rho) < 0.04) on.push(j);
    if (on.length < 5) { acc[bi] = 0; continue; }
    // runs along the line, cut at gaps > 25 cm
    const ux = -ny, uy = nx; on.sort((p, q) => (cx[p] * ux + cy[p] * uy) - (cx[q] * ux + cy[q] * uy));
    let r0 = 0; const runs = [];
    for (let k = 1; k <= on.length; k++) {
      const gap = k < on.length ? (cx[on[k]] - cx[on[k - 1]]) * ux + (cy[on[k]] - cy[on[k - 1]]) * uy : Infinity;
      if (gap > 0.25) { runs.push(on.slice(r0, k)); r0 = k; }
    }
    let used = 0;
    for (const run of runs) {
      const f = fit(run); if (!f || f.len < 0.4 || f.sd > 0.04) continue;
      walls.push({ ...f, high: above }); for (const j of run) { alive[j] = 0; vote(j, -1); } used++;
    }
    if (!used) for (let da = -1; da <= 1; da++) for (let dr = -2; dr <= 2; dr++) { const aa = (a + da + NA) % NA, rr = bi % NR + dr; if (rr >= 0 && rr < NR) acc[aa * NR + rr] = 0; }   // no wall on this line (clutter, or crossings of other walls): don't pick it again
  }
  }
  function fit(run) {
    if (run.length < 12) return null;
    let mx = 0, my = 0, sw = 0; for (const j of run) { mx += cx[j] * cw[j]; my += cy[j] * cw[j]; sw += cw[j]; } mx /= sw; my /= sw;
    let sxx = 0, sxy = 0, syy = 0; for (const j of run) { const a = cx[j] - mx, b = cy[j] - my; sxx += cw[j] * a * a; sxy += cw[j] * a * b; syy += cw[j] * b * b; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), u = [Math.cos(th), Math.sin(th)], nn = [-u[1], u[0]];
    let s0 = Infinity, s1 = -Infinity, v = 0; for (const j of run) { const s = (cx[j] - mx) * u[0] + (cy[j] - my) * u[1], t = (cx[j] - mx) * nn[0] + (cy[j] - my) * nn[1]; if (s < s0) s0 = s; if (s > s1) s1 = s; v += cw[j] * t * t; }
    s0 -= RES / 4; s1 += RES / 4;   // a wall ends inside its last 3 cm cell: about a quarter cell past that cell's points on average
    return { a: [mx + u[0] * s0, my + u[1] * s0], b: [mx + u[0] * s1, my + u[1] * s1], u, n: nn, m: [mx, my], len: s1 - s0, sd: Math.sqrt(v / sw) };
  }
  // 3. merge walls that continue each other (same line within 7 cm and 2 deg, gap under 30 cm)
  for (let again = true; again;) {
    again = false;
    outer: for (let i = 0; i < walls.length; i++) for (let j = i + 1; j < walls.length; j++) {
      const A = walls[i], B = walls[j]; if (A.high !== B.high || Math.abs(A.u[0] * B.u[0] + A.u[1] * B.u[1]) < Math.cos(2 * D2R)) continue;
      const off = p => Math.abs((p[0] - A.m[0]) * A.n[0] + (p[1] - A.m[1]) * A.n[1]), along = p => (p[0] - A.m[0]) * A.u[0] + (p[1] - A.m[1]) * A.u[1];
      if (off(B.a) > 0.07 || off(B.b) > 0.07) continue;
      const sa0 = along(A.a), sa1 = along(A.b), sb = [along(B.a), along(B.b)].sort((p, q) => p - q);
      const lo = Math.min(sa0, sa1), hi = Math.max(sa0, sa1); if (sb[0] > hi + 0.3 || sb[1] < lo - 0.3) continue;
      const w = A.len / (A.len + B.len), s0 = Math.min(lo, sb[0]), s1 = Math.max(hi, sb[1]);
      const m = A.m; A.a = [m[0] + A.u[0] * s0, m[1] + A.u[1] * s0]; A.b = [m[0] + A.u[0] * s1, m[1] + A.u[1] * s1]; A.len = s1 - s0; A.sd = w * A.sd + (1 - w) * B.sd;
      walls.splice(j, 1); again = true; break outer;
    }
  }
  // 4. corners (two walls meeting within 30 cm of an end of each) and free ends (an opening's side)
  // each wall's height: from the map points within 4 cm of it (a crate or counter stops short of the ceiling; its top
  // edge is an edge too). z0 / z1: 2nd and 98th percentile.
  for (const w of walls) {
    const zs = [], L = w.len;
    for (let k = 0; k < P.length; k += 3) {
      const dx = P[k] - w.a[0], dy = P[k + 1] - w.a[1], s = dx * w.u[0] + dy * w.u[1]; if (s < 0 || s > L) continue;
      const z = P[k + 2]; if (z > FZ + 0.08 && z < CZ - 0.08 && Math.abs(dx * w.n[0] + dy * w.n[1]) < 0.04) zs.push(z);   // not the floor / ceiling it stands on
    }
    zs.sort((p, q) => p - q); const q = f => zs[Math.min(zs.length - 1, Math.floor(f * zs.length))];
    w.z0 = zs.length ? q(0.02) : FZ; w.z1 = zs.length ? q(0.98) : CZ;
    if (w.z0 < FZ + 0.15) w.z0 = FZ; if (w.z1 > CZ - 0.2) w.z1 = CZ;   // reaches the floor / ceiling: use the map's floor and ceiling
  }
  const lines = [], ends = [];
  const hyp = (...v) => Math.hypot(...v);
  for (const w of walls) for (const e of [w.a, w.b]) ends.push({ w, e, used: false });
  const corners = [];
  for (const E of ends) {
    if (E.used) continue;
    let best = null;
    for (const F of ends) {
      if (F.w === E.w || F.used) continue;
      const A = E.w, B = F.w, cr = A.u[0] * B.u[1] - A.u[1] * B.u[0]; if (Math.abs(cr) < Math.sin(30 * D2R)) continue;
      const dx = B.m[0] - A.m[0], dy = B.m[1] - A.m[1], s = (dx * B.u[1] - dy * B.u[0]) / cr, X = [A.m[0] + A.u[0] * s, A.m[1] + A.u[1] * s];
      const dE = hyp(X[0] - E.e[0], X[1] - E.e[1]), dF = hyp(X[0] - F.e[0], X[1] - F.e[1]);
      if (dE < 0.3 && dF < 0.3 && (!best || dE + dF < best.d)) best = { d: dE + dF, X, F };
    }
    if (best) { E.used = best.F.used = true; corners.push({ p: best.X, sd: Math.hypot(E.w.sd, best.F.w.sd), z0: Math.max(E.w.z0, best.F.w.z0), z1: Math.min(E.w.z1, best.F.w.z1) }); }
  }
  for (const c of corners) lines.push({ kind: 'corner', a: [c.p[0], c.p[1], c.z0], b: [c.p[0], c.p[1], c.z1], sd: c.sd });
  // 5. door and opening frames: two pieces of the same wall line with a gap of 0.55-2.6 m between their facing ends and
  // open floor in the gap. Its sides (jambs) go from the floor to the head: the underside of the wall above the gap (a
  // lintel, from the map points in the wall's plane over the gap), or the ceiling when there is none.
  const openings = [];
  for (const E of ends) {
    if (E.used) continue;
    let best = null;
    for (const F of ends) {
      if (F.used || F.w === E.w) continue;
      const A = E.w, B = F.w; if (Math.abs(A.u[0] * B.u[0] + A.u[1] * B.u[1]) < Math.cos(3 * D2R)) continue;
      const off = p => Math.abs((p[0] - A.m[0]) * A.n[0] + (p[1] - A.m[1]) * A.n[1]); if (off(F.e) > 0.08 || off(B.m) > 0.1) continue;
      const out = E.e === A.a ? [-A.u[0], -A.u[1]] : A.u, s = (F.e[0] - E.e[0]) * out[0] + (F.e[1] - E.e[1]) * out[1];   // F's end lies ahead of E's end, along the wall
      const fOut = F.e === B.a ? [-B.u[0], -B.u[1]] : B.u; if (fOut[0] * out[0] + fOut[1] * out[1] > -0.9) continue;     // and faces back towards it
      if (s < 0.55 || s > 2.6) continue;
      if (!best || s < best.s) best = { F, s };
    }
    if (!best) continue;
    const { F } = best, a = E.e, b = F.e, gx = b[0] - a[0], gy = b[1] - a[1], L = Math.hypot(gx, gy), ux = gx / L, uy = gy / L, nx = -uy, ny = ux;
    // open floor in the gap: few wall columns on the line between the ends (an open door leaf or a person is allowed)
    let blocked = 0, cells = 0;
    for (let t = 0.08; t <= L - 0.08; t += RES) { const x = a[0] + ux * t, y = a[1] + uy * t, i = Math.floor((y - y0) / RES) * W + Math.floor((x - x0) / RES); cells++; if (standing(i)) blocked++; }
    if (blocked > 0.25 * cells) continue;
    const zs = [];
    for (let k = 0; k < P.length; k += 3) {
      const dx = P[k] - a[0], dy = P[k + 1] - a[1], t = dx * ux + dy * uy; if (t < 0.06 || t > L - 0.06) continue;
      const z = P[k + 2]; if (z > FZ + 1.5 && z < CZ - 0.06 && Math.abs(dx * nx + dy * ny) < 0.06) zs.push(z);
    }
    zs.sort((p, q) => p - q);
    const lintel = zs.length >= 2 * L / RES, head = lintel ? Math.min(zs[Math.floor(0.05 * zs.length)], Math.min(E.w.z1, F.w.z1)) : Math.min(E.w.z1, F.w.z1);
    E.used = F.used = true;
    const id = openings.length + 1, sd = Math.hypot(E.w.sd, 0.015);
    openings.push({ id, a: [a[0], a[1]], b: [b[0], b[1]], width: L, head: head - FZ, lintel });
    lines.push({ kind: 'jamb', a: [a[0], a[1], FZ], b: [a[0], a[1], head], sd, open: id });
    lines.push({ kind: 'jamb', a: [b[0], b[1], FZ], b: [b[0], b[1], head], sd: Math.hypot(F.w.sd, 0.015), open: id });
    if (lintel) lines.push({ kind: 'head', a: [a[0], a[1], head], b: [b[0], b[1], head], sd: Math.hypot(sd, 0.02), open: id });
  }
  for (const E of ends) if (!E.used && E.w.len >= 0.8) {
    // a free end only if the line beyond it is open floor for 40 cm (no wall cells): a door or opening side
    const out = E.e === E.w.a ? [-E.w.u[0], -E.w.u[1]] : E.w.u; let blocked = 0;
    for (let s = 0.06; s <= 0.4; s += RES) { const x = E.e[0] + out[0] * s, y = E.e[1] + out[1] * s, i = Math.floor((y - y0) / RES) * W + Math.floor((x - x0) / RES); if (i >= 0 && i < cnt.length && cnt[i] >= 2) blocked++; }
    if (!blocked) lines.push({ kind: 'end', a: [E.e[0], E.e[1], E.w.z0], b: [E.e[0], E.e[1], E.w.z1], sd: E.w.sd + 0.02 });   // where a wall stops is less sure than where it is
  }
  for (const w of walls) {
    if (w.z0 === FZ) lines.push({ kind: 'floor', a: [w.a[0], w.a[1], FZ], b: [w.b[0], w.b[1], FZ], sd: w.sd });
    lines.push({ kind: w.z1 === CZ ? 'ceiling' : 'top', a: [w.a[0], w.a[1], w.z1], b: [w.b[0], w.b[1], w.z1], sd: Math.hypot(w.sd, w.z1 === CZ ? 0 : 0.02) });
  }
  return { walls: walls.map(w => ({ a: w.a, b: w.b, sd: w.sd, z0: w.z0, z1: w.z1 })), lines, openings, corners: corners.length, ms: Date.now() - t0 };
}
root.R360Edges = { build, version: 3 };
// started as a worker by edges.js: one cloud in, its edges out
if (typeof WorkerGlobalScope !== 'undefined') root.onmessage = ev => root.postMessage(build(ev.data.cloud, ev.data));
})(typeof window !== 'undefined' ? window : globalThis);
