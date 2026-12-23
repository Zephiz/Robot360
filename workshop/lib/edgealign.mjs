// Fine heading alignment of the 360 video to the lidar map, measured from the structural edges (data/edges.json:
// corners, door frames, wall-floor and wall-ceiling lines). The heading check in calib.mjs (yawOffsets) matches rendered
// depth edges at 1024 px (0.35 deg a pixel) and also follows clutter (chairs, open doors); after it, test capture still showed
// 0.5-1.5 deg between the picture and the map at the far end of a corridor, enough to put a corner 10-25 cm sideways at
// 8 m. This draws the real building edges into each picture at 2048 px, slides them sideways within +-maxDeg and keeps
// the shift where they sit on the strongest picture edges (gradient across the line, so a vertical door frame only
// counts horizontal brightness changes). Nothing here is a fixed number: every frame is measured, smoothYaw (calib.mjs)
// keeps the clear matches and blends them over +-2 s, and the result is added to the heading the viewer uses.
import { EDGE, hyp, near2, turn360 } from './angles.mjs';

const D2R = Math.PI / 180;

// gradient images (Sobel on a light blur) of a W x H gray picture, scaled so the mean magnitude is 1 and the strongest
// 1% are clipped: one very bright window frame must not decide the whole match
let room = {}; // big arrays, used again for the next picture
export function gradients(gray, W, H, { elMin = -44, elMax = 67 } = {}) {
  // only the rows the edges are matched in (not the poles, not the robot body)
  const y0 = Math.max(1, Math.floor(H * (0.5 - elMax / 180))), y1 = Math.min(H - 2, Math.ceil(H * (0.5 - elMin / 180)));
  const i0 = y0 * W, i1 = (y1 + 1) * W;
  if (room.W !== W || room.H !== H) { const f = n => new Float32Array(n); room = { W, H, b: f(W * H), t: f(W * H), gx: f(W * H), gy: f(W * H), mag: f(i1 - i0), smp: f(Math.ceil((i1 - i0) / 7)) }; }
  const { b, t, gx, gy, mag, smp } = room, e = W - 1;
  for (let y = y0 - 1; y <= y1 + 1; y++) {
    const r = y * W;
    t[r] = (gray[r + e] + 2 * gray[r] + gray[r + 1]) / 4;
    for (let i = r + 1; i < r + e; i++) t[i] = (gray[i - 1] + 2 * gray[i] + gray[i + 1]) / 4;
    t[r + e] = (gray[r + e - 1] + 2 * gray[r + e] + gray[r]) / 4;
  }
  for (let y = y0 - 1; y <= y1 + 1; y++) {
    const a = Math.max(0, y - 1) * W - y * W, c = Math.min(H - 1, y + 1) * W - y * W;
    for (let i = y * W, end = i + W; i < end; i++) b[i] = (t[a + i] + 2 * t[i] + t[c + i]) / 4;
  }
  let k = 0;
  for (let y = y0; y <= y1; y++) {
    const m = y * W, u = m - W, d = m + W;
    for (let x = 0; x < W; x++, k++) {
      const l = x ? x - 1 : e, r = x < e ? x + 1 : 0;
      const gh = b[u + r] + 2 * b[m + r] + b[d + r] - b[u + l] - 2 * b[m + l] - b[d + l];
      const gv = b[d + l] + 2 * b[d + x] + b[d + r] - b[u + l] - 2 * b[u + x] - b[u + r];
      gx[m + x] = gh; gy[m + x] = gv; mag[k] = Math.sqrt(gh * gh + gv * gv);
    }
  }
  for (let i = 0, j = 0; i < mag.length; i += 7) smp[j++] = mag[i];
  const cap = nth(smp, Math.floor(smp.length * 0.99)) || 1;
  let mean = 0; for (let i = 0; i < mag.length; i++) { const v = mag[i]; mean += v < cap ? v : cap; } mean = mean / mag.length || 1;
  const all = 1 / mean;
  for (let i = i0; i < i1; i++) { const m = mag[i - i0], f = m > cap ? cap / m / mean : all; gx[i] *= f; gy[i] *= f; }
  return { gx, gy, W, H };
}
// what sorting would put at place k (the values move around)
function nth(v, k) {
  let lo = 0, hi = v.length - 1;
  while (lo < hi) {
    const p = v[(lo + hi) >> 1]; let i = lo, j = hi;
    while (i <= j) { while (v[i] < p) i++; while (v[j] > p) j--; if (i <= j) { const s = v[i]; v[i++] = v[j]; v[j--] = s; } }
    if (k <= j) hi = j; else if (k >= i) lo = i; else return v[k];
  }
  return v[k];
}

// points every `step` metres along the edges worth matching: corners, door / opening sides and heads, wall-floor and
// wall-ceiling lines, top edges. Free wall ends are left out (often only where the scan stopped).
const KINDS = new Set(['corner', 'jamb', 'head', 'floor', 'ceiling', 'top']);
export function edgeSamples(lines, step = 0.03) {
  const out = [];
  for (const l of lines) {
    if (!KINDS.has(l.kind)) continue;
    const d = [l.b[0] - l.a[0], l.b[1] - l.a[1], l.b[2] - l.a[2]], L = Math.hypot(...d), n = Math.max(2, Math.ceil(L / step) + 1);
    for (let i = 0; i < n; i++) { const u = i / (n - 1); out.push(l.a[0] + d[0] * u, l.a[1] + d[1] * u, l.a[2] + d[2] * u, i > 0 ? 1 : 0); }
  }
  return Float32Array.from(out);   // x, y, z, (1 = continues the previous point's line)
}

// cam: { x, y, z, F }: camera position (m) and F = the viewer's K in degrees (robot-forward longitude + heading, as in
// notes.js camAt), so a map direction at azimuth az shows at longitude F - az.
function project(cam, x, y, z, W, H) {
  const vx = x - cam.x, vy = y - cam.y, vz = z - cam.z, hd = Math.hypot(vx, vy);
  let lon = cam.F - Math.atan2(vy, vx) / D2R; lon = ((lon + 180) % 360 + 360) % 360 - 180;
  const el = Math.atan2(vz, hd) / D2R;
  return { u: (lon / 360 + 0.5) * W, v: (0.5 - el / 180) * H, r: Math.hypot(hd, vz), el };
}

// a coarse depth picture from the cloud, to leave out edges hidden behind something
const DW = 720, DH = 360, seen = new Float32Array(DW * DH);
function depthPano(cloud, cam, rMax) {
  const { x, y, z, F } = cam, r2 = (rMax + 2) ** 2, d = seen.fill(Infinity);
  for (let i = 0; i < cloud.length; i += 3) {
    const vx = cloud[i] - x, vy = cloud[i + 1] - y; if (vx * vx + vy * vy > r2) continue;
    const vz = cloud[i + 2] - z, hd = hyp(vx, vy), r = hyp(hd, vz); if (r < 0.3) continue;
    const column = az => ((turn360(F - az + 180) - 180) / 360 + 0.5) * DW, col = column(near2(vy, vx)), row = (0.5 - near2(vz, hd) / 180) * DH;
    let u0 = Math.floor(col), v0 = Math.floor(row);
    if (col - u0 < EDGE || col - u0 > 1 - EDGE) u0 = Math.floor(column(Math.atan2(vy, vx) / D2R));
    if (row - v0 < EDGE || row - v0 > 1 - EDGE) v0 = Math.floor((0.5 - Math.atan2(vz, hd) / D2R / 180) * DH);
    if (r >= 4) { if (v0 < DH) { const k = v0 * DW + (u0 < DW ? u0 : 0); if (r < d[k]) d[k] = r; } continue; }
    const rad = r < 1.5 ? 2 : 1;
    for (let dv = -rad; dv <= rad; dv++) { const v = v0 + dv; if (v < 0 || v >= DH) continue;
      for (let du = -rad; du <= rad; du++) { const k = v * DW + ((u0 + du + DW) % DW); if (r < d[k]) d[k] = r; } }
  }
  return d;
}

// the visible edge points of one frame in picture coordinates, with the unit normal of the line at each point
export function visibleSamples(samples, cloud, cam, W, H, { rMin = 0.6, rMax = 10, elMin = -42, elMax = 65 } = {}) {
  const depth = depthPano(cloud, cam, rMax), us = [], vs = [], nx = [], ny = [];
  let prev = null;
  for (let i = 0; i < samples.length; i += 4) {
    const p = project(cam, samples[i], samples[i + 1], samples[i + 2], W, H);
    const cont = samples[i + 3] === 1 && prev, du = cont ? p.u - prev.u : 0, dv = cont ? p.v - prev.v : 0;
    prev = p;
    if (p.r < rMin || p.r > rMax || p.el < elMin || p.el > elMax) continue;
    const k = Math.min(DH - 1, Math.floor(p.v * DH / H)) * DW + (Math.floor(p.u * DW / W) % DW);
    if (!(p.r <= depth[k] + 0.3 + 0.05 * p.r)) continue;
    const L = Math.hypot(du, dv); if (!cont || L < 1e-6 || L > W / 8) continue;   // no direction (first point, or the line wraps)
    us.push(p.u); vs.push(Math.max(1, Math.min(H - 2, Math.round(p.v)))); nx.push(-dv / L); ny.push(du / L);
  }
  return { u: Float32Array.from(us), v: Int32Array.from(vs), nx: Float32Array.from(nx), ny: Float32Array.from(ny) };
}

// mean gradient across the lines when the picture is s pixels right of where the map puts it
function scoreAt(g, S, s) {
  const { gx, gy, W } = g; let t = 0;
  for (let j = 0; j < S.u.length; j++) {
    let x = S.u[j] + s - 0.5; x = ((x % W) + W) % W; const x0 = Math.floor(x), a = x - x0, x1 = (x0 + 1) % W, r = S.v[j] * W;
    const ex = gx[r + x0] * (1 - a) + gx[r + x1] * a, ey = gy[r + x0] * (1 - a) + gy[r + x1] * a;
    t += Math.abs(ex * S.nx[j] + ey * S.ny[j]);
  }
  return S.u.length ? t / S.u.length : 0;
}

// frames: [{ f, gray (W x H), cam: { x, y, z, F } }]. Returns per frame { f, deg (add to the heading), sharp (peak over
// the curve's mean), gain (peak over the score as processed), edges (visible edge points), atEdge, s0, s1 }, the same
// shape as calib.mjs yawOffsets, so smoothYaw blends them.
export function edgeYaw({ lines, cloud, frames, W, H, maxDeg = 3, minPoints = 150 }) {
  const samples = edgeSamples(lines), n = Math.ceil(maxDeg * W / 360) * 2, shifts = [];
  for (let k = -n; k <= n; k++) shifts.push(k / 2);
  return frames.map(fr => {
    const S = visibleSamples(samples, cloud, fr.cam, W, H);
    if (S.u.length < minPoints) return { f: fr.f, deg: 0, sharp: 1, gain: 1, edges: S.u.length, atEdge: false, s0: 0, s1: 0 };
    const g = fr.grad || gradients(fr.gray, W, H), c = shifts.map(s => scoreAt(g, S, s));
    let b = 0; for (let i = 1; i < c.length; i++) if (c[i] > c[b]) b = i;
    let sub = 0; if (b > 0 && b < c.length - 1) { const den = c[b - 1] - 2 * c[b] + c[b + 1]; if (den < 0) sub = 0.5 * (c[b - 1] - c[b + 1]) / den; }
    const mean = c.reduce((a, v) => a + v, 0) / c.length;
    return { f: fr.f, deg: (shifts[b] + sub * 0.5) * 360 / W, sharp: c[b] / Math.max(1e-9, mean), gain: c[b] / Math.max(1e-9, c[n]), edges: S.u.length,
      atEdge: b === 0 || b === c.length - 1, s0: c[n], s1: c[b] };
  });
}

// the picture with the edges drawn in (red = where the map puts them), for the QA report: RGB W x H
export function edgeOverlay(gray, W, H, lines, cloud, cam, color = [255, 40, 40]) {
  const img = Buffer.alloc(W * H * 3); for (let i = 0; i < W * H; i++) img[3 * i] = img[3 * i + 1] = img[3 * i + 2] = gray[i];
  const S = visibleSamples(edgeSamples(lines, 0.01), cloud, cam, W, H);
  for (let j = 0; j < S.u.length; j++) { const k = S.v[j] * W + (Math.floor(S.u[j]) % W); img[3 * k] = color[0]; img[3 * k + 1] = color[1]; img[3 * k + 2] = color[2]; }
  return img;
}

// a frame counts when its best shift stands at least 15% above the curve's mean (test capture: matched frames 1.3-2.7,
// frames with nothing to go on 1.03-1.10)
export const EDGE_MIN_SHARP = 1.15;

// one line for the log and the QA report: what this run's correction was (corr: per-frame degrees from smoothYaw),
// and, given the heading check's own per-frame correction, both together
export function edgeAlignSummary(corr, samples, used, before = null) {
  const N = corr.length, med = a => { const s = Float64Array.from(a).sort(); return s.length ? s[s.length >> 1] : 0; };
  let ss = 0, mx = 0; for (const v of corr) { ss += v * v; mx = Math.max(mx, Math.abs(v)); }
  const share = used / Math.max(1, samples.length), m = med(corr), rms = Math.sqrt(ss / Math.max(1, N));
  const sg = v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;
  let text = used ? `turned ${sg(m)} deg (median; rms ${rms.toFixed(2)}, largest ${mx.toFixed(2)} deg), from ${used} of ${samples.length} frames with a clear match`
    : `no frame with a clear match (${samples.length} checked), heading left as it was`;
  let total = null;
  if (before && used) { total = med(Array.from(corr, (v, i) => v + before[i])); text += `; with the heading check ${sg(total)} deg in all`; }
  return { median: +m.toFixed(3), rms: +rms.toFixed(3), max: +mx.toFixed(3), used, frames: samples.length, share, total, text };
}
