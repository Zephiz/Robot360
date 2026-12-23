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
  // Every pair starts where the one before it ends, so one look-up for each keyframe is enough.
  const N = pairs.length, X = Float64Array.from(K, p => p.t), d = Float64Array.from(pairs, p => p.d), sdd = d.reduce((s, v) => s + v * v, 0);
  const evalD = D => {
    const x = new Float64Array(N); let sxy = 0, sxx = 0, r = 0;
    for (let i = 0, from = interp(T, C, X[0] - D); i < N; i++) { const to = interp(T, C, X[i + 1] - D); x[i] = to - from; from = to; sxy += x[i] * d[i]; sxx += x[i] * x[i]; }
    // the camera turns with the robot, never against it: a mirrored match (k < 0) is no match
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; for (let i = 0; i < N; i++) r += (d[i] - k * x[i]) ** 2;
    return { D, k, rms: Math.sqrt(r / N), x };
  };
  // The first search covers every offset. An even table of the camera's turning answers each look-up at once, and the sums
  // need no second pass: rest = Σd² - k (2 Σxd - k Σx²).
  const { t0, step, V } = evenly(T, C), last = V.length - 1;
  const at = t => { const p = (t - t0) / step; if (p <= 0) return V[0]; if (p >= last) return V[last]; const i = Math.floor(p); return V[i] + (V[i + 1] - V[i]) * (p - i); };
  const quick = D => {
    let sxy = 0, sxx = 0;
    for (let i = 0, from = at(X[0] - D); i < N; i++) { const to = at(X[i + 1] - D), x = to - from; from = to; sxy += x * d[i]; sxx += x * x; }
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; return Math.sqrt(Math.max(0, sdd - k * (2 * sxy - k * sxx)) / N);
  };
  const lo = -(T[n - 1]) - 2, hi = X[N] + 2, Ds = []; for (let D = lo; D <= hi; D += 0.05) Ds.push(D);
  // Best offset. What the biggest turns leave over can only grow with the other turns, so they alone rule out nearly every
  // offset, and the full sum is done only where that floor is below the best full sum so far.
  const big = Array.from(d.keys()).sort((i, j) => Math.abs(d[j]) - Math.abs(d[i])).slice(0, Math.max(32, N >> 7));
  const a = Float64Array.from(big, i => X[i]), b = Float64Array.from(big, i => X[i + 1]), db = Float64Array.from(big, i => d[i]), sbb = db.reduce((s, v) => s + v * v, 0);
  const floor = Float64Array.from(Ds, D => {
    let sxy = 0, sxx = 0; for (let i = 0; i < a.length; i++) { const x = at(b[i] - D) - at(a[i] - D); sxy += x * db[i]; sxx += x * x; }
    const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; return Math.sqrt(Math.max(0, sbb - k * (2 * sxy - k * sxx) - 1e-9 * sdd) / N);
  });
  const order = Uint32Array.from(Ds.keys()).sort((i, j) => floor[i] - floor[j]);
  let best = { i: 0, rms: quick(Ds[0]) };
  for (const i of order) {
    if (floor[i] > best.rms) break;
    const rms = quick(Ds[i]); if (rms < best.rms || (rms === best.rms && i < best.i)) best = { i, rms };
  }
  let fine = evalD(Ds[best.i]); for (let D = Ds[best.i] - 0.1, end = Ds[best.i] + 0.1; D <= end; D += 0.002) { const e = evalD(D); if (e.rms < fine.rms) fine = e; }
  let second = null; // every offset has to be tried for it, so only when it is asked for
  // The turning pairs hold nearly all of Σd². With them first most offsets are ruled out before the straight stretches.
  const turning = [...d.keys()].filter(i => Math.abs(d[i]) >= 1);
  const above = (D, limit) => { // true when this offset certainly leaves more than limit
    let sxy = 0, sxx = 0, s = 0, from = 0, end = -1;
    for (let j = 0; j < turning.length; j++) {
      const i = turning[j]; if (i !== end) from = at(X[i] - D);
      const to = at(X[i + 1] - D), x = to - from; from = to; end = i + 1; sxy += x * d[i]; sxx += x * x; s += d[i] * d[i];
      if ((j & 127) === 127) { const k = sxx > 0 ? Math.max(0, sxy / sxx) : 0; if (Math.sqrt(Math.max(0, s - k * (2 * sxy - k * sxx) - 1e-9 * sdd) / N) > limit) return true; }
    }
    return false;
  };
  const runnerUp = () => {
    let r = { i: -1, D: NaN, rms: Infinity };
    for (const i of order) {
      const D = Ds[i]; if (!(Math.abs(D - fine.D) > 2) || above(D, r.rms)) continue;
      const rms = quick(D); if (rms < r.rms || (rms === r.rms && i < r.i)) r = { i, D, rms };
    }
    return second = { D: r.D, rms: r.i < 0 ? NaN : r.rms };
  };
  const turns = pairs.map((p, i) => ({ i, a: p.a, b: p.b, robot: p.d, camera: fine.k * fine.x[i] })).filter(p => Math.abs(p.robot) > 20);
  const inVideo = pairs.filter(p => p.a - fine.D >= T[0] && p.b - fine.D <= T[n - 1]).length / pairs.length;
  return { D: fine.D, k: fine.k, lsbPerDps: 1 / fine.k, rms: fine.rms, get runnerUp() { return second || runnerUp(); }, keyframeTurnRms: turn,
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
  return { t0, step, V: out };
}

const lookup = ({ t0, step, V }) => {
  const last = V.length - 1;
  return t => { const p = (t - t0) / step; if (p <= 0) return V[0]; if (p >= last) return V[last]; const i = Math.floor(p); return V[i] + (V[i + 1] - V[i]) * (p - i); };
};

// Two clocks never run at quite the same rate, and one offset for a long walk is then wrong at both ends. This fits the
// offset again in every 5 minutes, near the one found for the whole walk, and draws a line through the answers.
// Returns null for a walk that is too short or turns too little to tell, else { rate (robot seconds per X5 second,
// minus 1), parts: [{ t, D }], spread (s, furthest part from the line) }.
export function clockDrift(imu, W, poses, fit, { part = 300, reach = 1 } = {}) {
  const r0 = poses[0].t, length = poses.at(-1).t - r0, count = Math.floor(length / part);
  if (count < 3) return null;
  const at = lookup(evenly(imu.T, turned(imu, W))), sums = Array.from({ length: count }, () => []);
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
