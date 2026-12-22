// Lidar cloud: reading, floor/ceiling heights, packing for the viewer, and fitting where the 360 camera sits on
// the robot by matching the cloud's structure edges (rendered as a 360 picture) with edges in real frames.
// Camera model: camera position = robot (x, y) + R(heading) * (dfwd, dleft), height cz (map z);
//               image longitude of a world azimuth az: lon = fwd + (heading - az) + dyaw   (right = +)
export {readPcd} from './pcd.mjs'
import { framePool } from './pool.mjs';
import { D2R, wrap180 } from './util.mjs';


// Floor = densest 5 cm height band below the lidar; ceiling = densest band 1.8-8 m above the floor.
export function floorCeil(xyz) {
  const B = 0.05, h = new Map(); for (let i = 2; i < xyz.length; i += 3) { const b = Math.floor(xyz[i] / B); h.set(b, (h.get(b) || 0) + 1); }
  const densest = (lo, hi) => { let best = null; for (const [b, c] of h) { const z = (b + 0.5) * B; if (z >= lo && z <= hi && (!best || c > best.c)) best = { z, c }; } return best; };
  const f = densest(-1.6, -0.2), floorZ = f ? +f.z.toFixed(2) : -0.58, c = densest(floorZ + 1.8, floorZ + 8);
  return { floorZ, ceilZ: c ? +c.z.toFixed(2) : floorZ + 2.7, found: { floor: !!f, ceil: !!c } };
}

export function voxel(xyz, V) {
  const seen = new Set(), keep = [];
  for (let i = 0; i < xyz.length; i += 3) { const k = `${Math.floor(xyz[i] / V)},${Math.floor(xyz[i + 1] / V)},${Math.floor(xyz[i + 2] / V)}`; if (seen.has(k)) continue; seen.add(k); keep.push(xyz[i], xyz[i + 1], xyz[i + 2]); }
  return Float32Array.from(keep);
}

// Viewer cloud: points within `radius` m (horizontal) of the path, on a `vox` grid, Int16 centimetres x, y, z.
export function packForViewer(xyz, path, radius = 45, vox = 0.03) {
  const near = new Set(), rc = Math.ceil(radius);
  for (const [px, py] of path) { const cx = Math.floor(px), cy = Math.floor(py); for (let i = -rc; i <= rc; i++) for (let j = -rc; j <= rc; j++) if (i * i + j * j <= rc * rc) near.add(`${cx + i},${cy + j}`); }
  const seen = new Set(), keep = []; let clipped = 0, far = 0;
  for (let i = 0; i < xyz.length; i += 3) {
    const x = xyz[i], y = xyz[i + 1], z = xyz[i + 2];
    if (!near.has(`${Math.floor(x)},${Math.floor(y)}`)) { far++; continue; }
    const k = `${Math.floor(x / vox)},${Math.floor(y / vox)},${Math.floor(z / vox)}`; if (seen.has(k)) continue; seen.add(k);
    if (Math.abs(x) > 327 || Math.abs(y) > 327 || Math.abs(z) > 327) { clipped++; continue; }
    keep.push(Math.round(x * 100), Math.round(y * 100), Math.round(z * 100));
  }
  return { data: Int16Array.from(keep), clipped, far };
}

const W = 1024, H = 512, R_MAX = 12;
function blur(a, r) {
  const t = new Float32Array(W * H), o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0; for (let k = -r; k <= r; k++) s += a[y * W + ((x + k + W) % W)]; t[y * W + x] = s / (2 * r + 1); }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let s = 0, c = 0; for (let k = -r; k <= r; k++) { const yy = y + k; if (yy < 0 || yy >= H) continue; s += t[yy * W + x]; c++; } o[y * W + x] = s / c; }
  return o;
}
function edgeMap(g) {
  const e = new Float32Array(W * H), G = (yy, xx) => g[yy * W + ((xx + W) % W)];
  for (let y = 1; y < H - 1; y++) for (let x = 0; x < W; x++) {
    const gx = G(y - 1, x + 1) + 2 * G(y, x + 1) + G(y + 1, x + 1) - G(y - 1, x - 1) - 2 * G(y, x - 1) - G(y + 1, x - 1);
    const gy = G(y + 1, x - 1) + 2 * G(y + 1, x) + G(y + 1, x + 1) - G(y - 1, x - 1) - 2 * G(y - 1, x) - G(y - 1, x + 1);
    e[y * W + x] = Math.hypot(gx, gy);
  }
  const b = blur(e, 2); let m = 0; for (const v of b) m += v; m /= b.length; for (let i = 0; i < b.length; i++) b[i] /= m || 1;
  return b;
}

// Rendering the cloud as a 360 depth picture from a frame's camera pose, and its depth/class edges.
function renderer(P, floorZ, ceilZ) {
  const NP = P.length / 3, FLOOR = floorZ + 0.11, CEIL = ceilZ - 0.2;
  const V0 = Math.floor(H * (0.5 - 65 / 180)), V1 = Math.floor(H * (0.5 + 42 / 180)); // skip the poles and the robot body
  const prep = p => {
    const near = []; for (let i = 0; i < NP; i++) { const dx = P[3 * i] - p.r.x, dy = P[3 * i + 1] - p.r.y; if (dx * dx + dy * dy < (R_MAX + 1) ** 2) near.push(i); }
    return { ...p, edge: edgeMap(p.gray), near: Int32Array.from(near) };
  };
  function render(f, q) {
    const { r } = f, ch = Math.cos(r.h * D2R), sh = Math.sin(r.h * D2R);
    const cx = r.x + q.dfwd * ch - q.dleft * sh, cy = r.y + q.dfwd * sh + q.dleft * ch, cz = q.cz;
    const depth = new Float32Array(W * H).fill(Infinity), cls = new Uint8Array(W * H);
    for (const i of f.near) {
      const vx = P[3 * i] - cx, vy = P[3 * i + 1] - cy, z = P[3 * i + 2], vz = z - cz, hd = Math.hypot(vx, vy);
      if (hd > R_MAX || hd < 0.25) continue;
      const d = Math.hypot(hd, vz), az = Math.atan2(vy, vx) / D2R, el = Math.atan2(vz, hd) / D2R;
      let lon = r.fwd + (r.h - az) + q.dyaw; lon = ((lon + 180) % 360 + 360) % 360 - 180;
      const u = Math.floor((lon / 360 + 0.5) * W), v = Math.floor((0.5 - el / 180) * H);
      const c = z < FLOOR ? 1 : z > CEIL ? 3 : 2, rad = Math.min(3, Math.floor(4 / d));
      for (let dv = -rad; dv <= rad; dv++) { const vv = v + dv; if (vv < 0 || vv >= H) continue;
        for (let du = -rad; du <= rad; du++) { const k = vv * W + ((u + du + W) % W); if (d < depth[k]) { depth[k] = d; cls[k] = c; } } }
    }
    return { depth, cls };
  }
  function cloudEdges({ depth, cls }) {
    const out = [];
    for (let v = V0; v < V1; v++) for (let u = 0; u < W; u++) {
      const k = v * W + u, a = depth[k]; if (!isFinite(a)) continue;
      for (const k2 of [v * W + ((u + 1) % W), (v + 1) * W + u]) { const b = depth[k2]; if (!isFinite(b)) continue;
        if (cls[k] !== cls[k2] || Math.abs(Math.log(a / b)) > 0.18) { out.push(a < b ? k : k2); break; } }
    }
    return out;
  }
  // mean image-edge strength under the rendered edges, for every sideways shift s (pixels, image = render + s)
  function slide(f, e, shifts) {
    const us = Int32Array.from(e, k => k % W), vs = Int32Array.from(e, k => Math.floor(k / W) * W);
    return shifts.map(s => { let t = 0; for (let j = 0; j < us.length; j++) { let u = us[j] + s; u = ((u % W) + W) % W; t += f.edge[vs[j] + u]; } return us.length ? t / us.length : 0; });
  }
  return { prep, render, cloudEdges, slide };
}

// How well the cloud drawn from camera position q sits on one frame's edges: { score }, or with `round` the score of
// every sideways shift (a yaw change only slides the drawn edges, so it is drawn once). A pool worker keeps the frames
// it has prepared.
export function fitJob({ cloud, floorZ, ceilZ, grays, poses }) {
  const { prep, render, cloudEdges } = renderer(cloud, floorZ, ceilZ), ready = new Map();
  return ({ i, q, round }) => {
    let f = ready.get(i); if (!f) ready.set(i, f = prep({ gray: grays.subarray(i * W * H, (i + 1) * W * H), r: poses[i] }));
    const e = cloudEdges(render(f, q));
    if (!round) { let t = 0; for (const k of e) t += f.edge[k]; return e.length ? t / e.length : 0; }
    const cs = new Float64Array(W); if (!e.length) return cs;
    const us = Int32Array.from(e, k => k % W), vs = Int32Array.from(e, k => Math.floor(k / W) * W);
    for (let s = 0; s < W; s++) { let t = 0; for (let j = 0; j < us.length; j++) { let u = us[j] + s; if (u >= W) u -= W; t += f.edge[vs[j] + u]; } cs[s] = t / us.length; }
    return cs;
  };
}

// frames: [{ f, gray (1024x512 Buffer), r: { x, y, h, fwd } }]  (fwd without the mount yaw: that is what this finds)
export async function calibrate({ cloud, frames, floorZ, ceilZ, prior, log = () => { } }) {
  const n = frames.length, grays = new Uint8Array(n * W * H); frames.forEach((p, i) => grays.set(p.gray, i * W * H));
  const pool = framePool('fit', { cloud, floorZ, ceilZ, grays, poses: frames.map(p => p.r) });
  try { return await fitWith(async (q, round = false) => {
    const answers = []; for (let i = 0; i < n; i++) answers.push((await pool.give({ i, q, round })).answer);
    return Promise.all(answers);
  }, { cloud, frames, floorZ, ceilZ, prior, log }); } finally { await pool.close(); }
}
async function fitWith(everyFrame, { cloud, frames, floorZ, ceilZ, prior, log }) {
  const n = frames.length, mean = per => per.reduce((s, v) => s + v, 0) / n;
  const scoreOf = async q => mean(await everyFrame(q));

  // 1) yaw over the full circle
  const q0 = { cz: prior.cz, dfwd: prior.dfwd, dleft: prior.dleft, dyaw: 0 }, cs = new Float64Array(W);
  for (const one of await everyFrame(q0, true)) for (let s = 0; s < W; s++) cs[s] += one[s] / n;
  let bs = 0; for (let s = 1; s < W; s++) if (cs[s] > cs[bs]) bs = s;
  let second = -1, ss = -1; for (let s = 0; s < W; s++) { const d = Math.min(Math.abs(s - bs), W - Math.abs(s - bs)); if (d * 360 / W > 20 && cs[s] > second) { second = cs[s]; ss = s; } }
  const yaw0 = wrap180(bs * 360 / W), base = cs.reduce((a, b) => a + b, 0) / W;
  log(`  yaw search: best ${yaw0.toFixed(1)} deg (score ${cs[bs].toFixed(3)}), next best ${wrap180(ss * 360 / W).toFixed(1)} deg (${second.toFixed(3)}), average ${base.toFixed(3)}`);

  // 2) fine fit of height, offsets and yaw
  let q = { ...q0, dyaw: yaw0 }; const step = { cz: 0.16, dfwd: 0.16, dleft: 0.16, dyaw: 3.2 };
  let best = await scoreOf(q);
  for (let it = 0; it < 6; it++) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const key of Object.keys(step)) for (const sgn of [1, -1]) { const c = { ...q, [key]: q[key] + sgn * step[key] }; const s = await scoreOf(c); if (s > best + 1e-5) { best = s; q = c; improved = true; } }
    }
    log(`  fit ${it + 1}/6: height ${q.cz.toFixed(3)} m, forward ${q.dfwd.toFixed(3)} m, left ${q.dleft.toFixed(3)} m, yaw ${q.dyaw.toFixed(2)} deg, score ${best.toFixed(4)}`);
    for (const k of Object.keys(step)) step[k] /= 2;
  }
  const perFrame = await everyFrame(q), czm = await scoreOf({ ...q, cz: q.cz - 0.1 }), czp = await scoreOf({ ...q, cz: q.cz + 0.1 });
  const { prep, render, cloudEdges } = renderer(cloud, floorZ, ceilZ);
  const overlay = f => {
    const e = cloudEdges(render(prep(frames[f]), q)), img = Buffer.alloc(W * H * 3), g = frames[f].gray;
    for (let i = 0; i < W * H; i++) img[3 * i] = img[3 * i + 1] = img[3 * i + 2] = g[i];
    for (const k of e) { img[3 * k] = 255; img[3 * k + 1] = 40; img[3 * k + 2] = 40; }
    return img;
  };
  return { q: { cz: +q.cz.toFixed(3), dfwd: +q.dfwd.toFixed(3), dleft: +q.dleft.toFixed(3), dyaw: +q.dyaw.toFixed(2) }, score: best, perFrame,
    yawSearch: { yaw: yaw0, peak: cs[bs], second, secondYaw: wrap180(ss * 360 / W), average: base, ratio: (cs[bs] - base) / Math.max(1e-9, second - base) },
    heightCheck: { minus10: czm, plus10: czp }, overlay, W, H };
}

// Per-frame heading check against the map: the same edge match as the mount fit, but only sliding sideways within
// +-maxDeg around the track's own heading. On the track was off by 2-3 deg on the approach to the fire-exit wall
// (the X5's direction lock and the robot's heading are both a little noisy), enough to put a click 30 cm sideways at
// 6 m. Returns per frame { f, deg (add to fwd), gain (peak over the score at 0), sharp (peak over the curve's mean) }.
export function yawOffsets({ cloud, frames, floorZ, ceilZ, q, maxDeg = 6 }) {
  const { prep, render, cloudEdges, slide } = renderer(cloud, floorZ, ceilZ);
  const n = Math.ceil(maxDeg * W / 360), shifts = []; for (let s = -n; s <= n; s++) shifts.push(s);
  return frames.map(p => {
    const f = prep(p), e = cloudEdges(render(f, q));
    if (e.length < 200) return { f: p.f, deg: 0, gain: 1, sharp: 1, edges: e.length };
    const c = slide(f, e, shifts); let b = 0; for (let i = 1; i < c.length; i++) if (c[i] > c[b]) b = i;
    let sub = 0; if (b > 0 && b < c.length - 1) { const den = c[b - 1] - 2 * c[b] + c[b + 1]; if (den < 0) sub = 0.5 * (c[b - 1] - c[b + 1]) / den; }
    const mean = c.reduce((a, v) => a + v, 0) / c.length;
    return { f: p.f, deg: (shifts[b] + sub) * 360 / W, gain: c[b] / Math.max(1e-9, c[n]), sharp: c[b] / Math.max(1e-9, mean), edges: e.length, atEdge: b === 0 || b === c.length - 1 };
  });
}

// Per-frame correction from yawOffsets samples: only clear matches count (peak at least 8% over the curve's mean, not
// at the search limit); each sample is replaced by the weighted median of the clear ones within +-2 s, then linear
// between samples. Single samples are noisy (a door that is open in the video and shut in the map); a few seconds of
// them agree.
export function smoothYaw(samples, N, fps, { minSharp = 1.08, win = 2 } = {}) {
  const ok = samples.filter(s => s.sharp >= minSharp && !s.atEdge && s.edges >= 200).sort((a, b) => a.f - b.f);
  const out = new Float32Array(N); if (!ok.length) return { corr: out, used: 0 };
  const wf = win * fps, sig = wf / 2, knots = [];
  for (const s of ok) {
    const nb = ok.filter(o => Math.abs(o.f - s.f) <= wf).map(o => ({ d: o.deg, w: Math.exp(-0.5 * ((o.f - s.f) / sig) ** 2) * (o.sharp - 1) })).sort((a, b) => a.d - b.d);
    const tot = nb.reduce((a, o) => a + o.w, 0); let acc = 0, med = nb[0].d; for (const o of nb) { acc += o.w; if (acc >= tot / 2) { med = o.d; break; } }
    knots.push([s.f, med]);
  }
  let j = 0;
  for (let f = 0; f < N; f++) {
    while (j < knots.length - 1 && knots[j + 1][0] <= f) j++;
    const a = knots[j], b = knots[Math.min(knots.length - 1, j + 1)];
    out[f] = f <= knots[0][0] ? knots[0][1] : f >= knots.at(-1)[0] ? knots.at(-1)[1] : a[1] + (b[1] - a[1]) * (f - a[0]) / Math.max(1, b[0] - a[0]);
  }
  return { corr: out, used: ok.length };
}

// The n views that differ most in place (m) and heading (deg; 90 deg counts as 1 m), in order of time. On a long walk
// frames at even times can all fall in one spot, where the camera could be in several places. views: [{ f, x, y, h }].
export function spreadOut(views, n) {
  const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) + Math.abs(((((a.h - b.h + 180) % 360) + 360) % 360) - 180) / 90;
  const picks = [views[0]], away = views.map(v => apart(v, views[0]));
  while (picks.length < Math.min(n, views.length)) {
    const next = views[away.indexOf(Math.max(...away))];
    picks.push(next);
    views.forEach((v, i) => { away[i] = v === next ? -1 : Math.min(away[i], apart(v, next)); });
  }
  return picks.sort((a, b) => a.f - b.f);
}
