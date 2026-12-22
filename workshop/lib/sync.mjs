// Lining up the recordings by their motion, not their clocks.
import { interp } from './util.mjs';

// Robot <-> X5: find D (robot_t = x5_t + D) and the gyro scale k by matching the yaw change between consecutive
// robot keyframes (poses.txt) with the X5 gyro yaw integrated over the same interval. Searches the whole recording.
export function fitRobot(imu, W, poses) {
  const T = imu.T, n = T.length, C = turned(imu, W);
  const r0 = poses[0].t, K = poses.map(p => ({ t: p.t - r0, yaw: p.yaw }));
  const pairs = [];
  for (let i = 1; i < K.length; i++) { let d = K[i].yaw - K[i - 1].yaw; if (d > 180) d -= 360; if (d < -180) d += 360; pairs.push({ a: K[i - 1].t, b: K[i].t, d }); }
  const turn = Math.sqrt(pairs.reduce((s, p) => s + p.d * p.d, 0) / pairs.length);
  const at = t => interp(T, C, t), evalD = D => {
    const x = pairs.map(p => at(p.b - D) - at(p.a - D));
    let sxy = 0, sxx = 0; pairs.forEach((p, i) => { sxy += x[i] * p.d; sxx += x[i] * x[i]; });
    // the camera turns with the robot, never against it: a mirrored match (k < 0) is no match
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; let r = 0; pairs.forEach((p, i) => { r += (p.d - k * x[i]) ** 2; });
    return { D, k, rms: Math.sqrt(r / pairs.length), x };
  };
  const lo = -(T[n - 1]) - 2, hi = K.at(-1).t + 2, coarse = [];
  // The first search tries every offset, so its work grows with the square of the length. An even table of the camera's
  // turning answers each look-up at once, and the sums need no second pass: rest = Σd² - k (2 Σxd - k Σx²).
  const table = evenly(T, C), A = Float64Array.from(pairs, p => p.a), B = Float64Array.from(pairs, p => p.b), d = Float64Array.from(pairs, p => p.d);
  const sdd = d.reduce((s, v) => s + v * v, 0);
  const quick = D => {
    let sxy = 0, sxx = 0; for (let i = 0; i < d.length; i++) { const x = table(B[i] - D) - table(A[i] - D); sxy += x * d[i]; sxx += x * x; }
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; return { D, rms: Math.sqrt(Math.max(0, sdd - k * (2 * sxy - k * sxx)) / d.length) };
  };
  let best = null;
  for (let D = lo; D <= hi; D += 0.05) { const e = quick(D); coarse.push({ D, rms: e.rms }); if (!best || e.rms < best.rms) best = e; }
  let fine = evalD(best.D); for (let D = best.D - 0.1; D <= best.D + 0.1; D += 0.002) { const e = evalD(D); if (e.rms < fine.rms) fine = e; }
  const runner = coarse.filter(e => Math.abs(e.D - fine.D) > 2).sort((a, b) => a.rms - b.rms)[0] || { D: NaN, rms: NaN };
  const turns = pairs.map((p, i) => ({ i, a: p.a, b: p.b, robot: p.d, camera: fine.k * fine.x[i] })).filter(p => Math.abs(p.robot) > 20);
  const inVideo = pairs.filter(p => p.a - fine.D >= T[0] && p.b - fine.D <= T[n - 1]).length / pairs.length;
  return { D: fine.D, k: fine.k, lsbPerDps: 1 / fine.k, rms: fine.rms, runnerUp: { D: runner.D, rms: runner.rms }, keyframeTurnRms: turn,
    pairs: pairs.length, inVideo, robotT0: r0, turns };
}

// How far the camera has turned at each motion sample (raw gyro units x s).
function turned({ T }, W) {
  const C = new Float64Array(T.length);
  for (let i = 1; i < C.length; i++) C[i] = C[i - 1] + (-W[i]) * (T[i] - T[i - 1]);
  return C;
}
function evenly(T, V, step = 0.005) {
  const t0 = T[0], out = new Float64Array(Math.ceil((T.at(-1) - t0) / step) + 2);
  for (let i = 0, k = 0; i < out.length; i++) {
    const t = Math.min(T.at(-1), t0 + i * step); while (k < T.length - 2 && T[k + 1] < t) k++;
    const d = T[k + 1] - T[k]; out[i] = d > 0 ? V[k] + (V[k + 1] - V[k]) * (t - T[k]) / d : V[k];
  }
  const last = out.length - 1;
  return t => { const p = (t - t0) / step; if (p <= 0) return out[0]; if (p >= last) return out[last]; const i = Math.floor(p); return out[i] + (out[i + 1] - out[i]) * (p - i); };
}

// Two clocks never run at quite the same rate, and one offset for a long walk is then wrong at both ends. This fits the
// offset again in every 5 minutes, near the one found for the whole walk, and draws a line through the answers.
// Returns null for a walk that is too short or turns too little to tell, else { rate (robot seconds per X5 second,
// minus 1), parts: [{ t, D }], spread (s, furthest part from the line) }.
export function clockDrift(imu, W, poses, fit, { part = 300, reach = 1 } = {}) {
  const r0 = poses[0].t, length = poses.at(-1).t - r0, count = Math.floor(length / part);
  if (count < 3) return null;
  const at = evenly(imu.T, turned(imu, W)), sums = Array.from({ length: count }, () => []);
  for (let i = 1; i < poses.length; i++) {
    const d = (poses[i].yaw - poses[i - 1].yaw + 540) % 360 - 180;
    sums[Math.min(count - 1, Math.floor((poses[i].t - r0) / length * count))].push({ a: poses[i - 1].t - r0, b: poses[i].t - r0, d });
  }
  const parts = [];
  for (const pairs of sums) {
    const rms = D => Math.sqrt(pairs.reduce((s, p) => s + (p.d - fit.k * (at(p.b - D) - at(p.a - D))) ** 2, 0) / Math.max(1, pairs.length));
    let best = { D: NaN, r: Infinity };
    for (let D = fit.D - reach; D <= fit.D + reach; D += 0.01) { const r = rms(D); if (r < best.r) best = { D, r }; }
    // a straight stretch fits any offset: use only parts where half a second away is clearly worse
    if (Math.min(rms(best.D - 0.5), rms(best.D + 0.5)) < 1.5 * best.r || Math.abs(best.D - fit.D) > reach - 0.05) continue;
    parts.push({ t: pairs.reduce((s, p) => s + Math.abs(p.d) * p.a, 0) / pairs.reduce((s, p) => s + Math.abs(p.d), 1e-9), D: best.D });
  }
  if (parts.length < 3) return null;
  const mean = k => parts.reduce((s, p) => s + p[k], 0) / parts.length, mt = mean('t'), mD = mean('D');
  const rate = parts.reduce((s, p) => s + (p.t - mt) * (p.D - mD), 0) / parts.reduce((s, p) => s + (p.t - mt) ** 2, 0);
  return { rate, parts, spread: Math.max(...parts.map(p => Math.abs(p.D - mD - rate * (p.t - mt)))) };
}

const prep = a => {
  const s = a.map((_, i) => { let t = 0, c = 0; for (let k = -3; k <= 3; k++) if (a[i + k] !== undefined) { t += a[i + k]; c++; } return Math.log1p(t / c); });
  const m = s.reduce((x, y) => x + y, 0) / s.length, sd = Math.sqrt(s.reduce((x, y) => x + (y - m) ** 2, 0) / s.length) || 1;
  return Float64Array.from(s, x => (x - m) / sd);
};

// Two motion signals at the same frame rate: L (frames) such that b[i + L] matches a[i].
// Checks the result separately in three parts of `a` (no drift = same answer each time).
export function xcorrMotion(aRaw, bRaw, { minOverlap = 600, range = null } = {}) {
  const a = prep(aRaw), b = prep(bRaw);
  const corr = (L, i0 = 0, i1 = a.length) => {
    let s = 0, n = 0; const s0 = Math.max(i0, -L), s1 = Math.min(i1, b.length - L);
    for (let i = s0; i < s1; i++) { s += a[i] * b[i + L]; n++; }
    return n >= Math.min(minOverlap, (i1 - i0) * 0.8) ? s / n : -1;
  };
  const scan = (i0, i1, lo, hi) => {
    let best = { L: 0, r: -9 }; const all = [];
    for (let L = lo; L <= hi; L++) { const r = corr(L, i0, i1); all.push({ L, r }); if (r > best.r) best = { L, r }; }
    const second = all.filter(x => Math.abs(x.L - best.L) > 90).sort((p, q) => q.r - p.r)[0] || { L: NaN, r: NaN };
    return { ...best, second };
  };
  const [lo, hi] = range || [-(a.length - minOverlap), b.length - minOverlap];
  const whole = scan(0, a.length, lo, hi);
  const third = Math.floor(a.length / 3);
  const windows = [[0, third], [third, 2 * third], [2 * third, a.length]].map(([i0, i1]) => ({ i0, i1, ...scan(i0, i1, whole.L - 150, whole.L + 150) }));
  return { L: whole.L, r: whole.r, second: whole.second, windows };
}

// Audio: lag L (s) such that exp(t) ~ src(t + L). Coarse on a 200 Hz envelope, then sample-exact at 8 kHz.
export function audioLag(src, exp, maxLagS = 60) {
  const SR = 8000, E = 40, env = x => { const m = Math.floor(x.length / E), o = new Float64Array(m);
    for (let i = 0; i < m; i++) { let s = 0; for (let k = 0; k < E; k++) s += Math.abs(x[i * E + k]); o[i] = s / E; }
    const mu = o.reduce((p, q) => p + q, 0) / m; for (let i = 0; i < m; i++) o[i] -= mu; return o; };
  const es = env(src), ee = env(exp), M = Math.round(maxLagS * SR / E);
  let best = { L: 0, r: -2 };
  for (let L = -M; L <= M; L++) {
    let s = 0, aa = 0, bb = 0; const i0 = Math.max(0, -L), i1 = Math.min(ee.length, es.length - L);
    if (i1 - i0 < 200 * 10) continue;
    for (let i = i0; i < i1; i++) { const p = ee[i], q = es[i + L]; s += p * q; aa += p * p; bb += q * q; }
    const r = s / Math.sqrt(aa * bb + 1e-12); if (r > best.r) best = { L, r };
  }
  const c = best.L * E, R = 240; let fine = { L: c, r: -2 };
  const n0 = Math.max(R - Math.min(0, c), 0) + 1, n1 = Math.min(exp.length, src.length - c - R) - 1, w0 = n0, w1 = Math.min(n1, n0 + 20 * SR);
  for (let L = c - R; L <= c + R; L++) {
    let s = 0, aa = 0, bb = 0; for (let i = w0; i < w1; i++) { const p = exp[i], q = src[i + L]; s += p * q; aa += p * p; bb += q * q; }
    const r = s / Math.sqrt(aa * bb + 1e-12); if (r > fine.r) fine = { L, r };
  }
  return { lag: fine.L / SR, r: fine.r, coarseR: best.r };
}
