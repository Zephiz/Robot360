import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { inPool } from './pool.mjs';

// Borrow one frame until the next call. Every pass reads in ascending order.
// Use positioned block reads so a long route never needs a multi-GB Buffer.
// at: { first, count }, the frames of a longer file that are meant; null for all of them.
function withFrames(file, size, run, at = null) {
  const fd = openSync(file, 'r');
  try {
    const bytes = fstatSync(fd).size;
    if (!bytes || bytes % size) throw new Error('Incomplete raw frames in ' + file);
    const all = bytes / size, skip = at?.first || 0, count = at?.count ?? all;
    if (skip + count > all) throw new Error('Too few raw frames in ' + file);
    const block = Math.max(1, Math.floor(8 * 1024 * 1024 / size));
    const buf = Buffer.allocUnsafe(Math.min(count, block) * size);
    let start = -1;
    function frame(index) {
      if (!Number.isInteger(index) || index < 0 || index >= count) throw new Error('Invalid raw frame ' + index);
      const first = Math.floor(index / block) * block;
      if (first !== start) {
        start = first;
        const length = Math.min(block, count - first) * size;
        for (let offset = 0; offset < length;) {
          const n = readSync(fd, buf, offset, length - offset, (skip + first) * size + offset);
          if (!n) throw new Error('Unexpected end of raw frames in ' + file);
          offset += n;
        }
      }
      return buf.subarray((index - first) * size, (index - first + 1) * size);
    }
    return run(frame, count);
  } finally { closeSync(fd); }
}

export function motionFromFile(file, w, h, at = null) {
  const size = w * h;
  return withFrames(file, size, (frame, count) => {
    const motion = new Array(count).fill(0), prev = Buffer.from(frame(0));
    for (let i = 1; i < count; i++) {
      const current = frame(i);
      let sum = 0;
      for (let j = 0; j < size; j++) sum += Math.abs(current[j] - prev[j]);
      motion[i] = sum / size;
      prev.set(current);
    }
    return motion;
  }, at);
}

// Where the robot body sits horizontally in every frame of the stitched export.
// Input: the bottom quarter of each equirect frame (pitch -45..-90) as gray W x H, all frames back to back in a file.
// The robot body is the one thing that stays put relative to the robot, so its horizontal (circular) shift
// against a template gives how the export's yaw moves relative to the robot. Output: degrees per frame
// relative to the reference frame (+ = body moved right), plus the match quality (NCC) per frame.
//
// 1. findBody looks all the way round in a small copy of one frame in WIDE_EVERY, and learns there what the body looks
//    like. So a frame where the body is lost cannot spoil the ones after it, however long the walk is.
// 2. Every frame is followed at full size from there, in blocks that run at the same time: once with a template from those
//    frames, and once more with a sharper one.
export const BLOCK = 300; // frames, a multiple of WIDE_EVERY
const WIDE_EVERY = 30;
export async function trackFile(file, W, H, REF, onProgress = () => { }, at = null) {
  const N = fstatFrames(file, W * H, at), degPerPx = 360 / W, { R0, R1 } = rowsOf(H);
  const keys = findBody(file, W, H, REF, N, at);
  // follows the body through every frame
  async function track({ T, mask }, pass) {
    const blocks = Array.from({ length: Math.ceil(N / BLOCK) }, (_, i) => ({ from: i * BLOCK, to: Math.min(N, (i + 1) * BLOCK),
      keys: keys.slice(i * BLOCK / WIDE_EVERY, (i + 1) * BLOCK / WIDE_EVERY) }));
    const shared = { file, W, H, T, mask, at };
    const parts = blocks.length === 1 ? [trackBlock(shared, blocks[0])]
      : await inPool('body', shared, blocks, n => onProgress((pass - 1 + n / blocks.length) / 2));
    if (blocks.length === 1) onProgress(pass / 2);
    const sh = new Float64Array(N), sc = new Float64Array(N);
    parts.forEach((p, i) => {
      // a block can start whole turns away from where the one before it ended
      const turns = i ? Math.round((p.sh[0] - sh[i * BLOCK - 1]) / W) * W : 0;
      sh.set(turns ? p.sh.map(v => v - turns) : p.sh, i * BLOCK); sc.set(p.sc, i * BLOCK);
    });
    return { sh, sc };
  }
  const rough = Array.from(keys, (sh, i) => ({ f: i * WIDE_EVERY, sh }));
  let look = bodyPicture(file, W, H, rough, null, at), { sh, sc } = await track(look, 1);
  const good = quantile(sc, 0.25), exact = [];
  for (let f = 0; f < N; f += 7) if (sc[f] >= good) exact.push({ f, sh: sh[f] });
  look = bodyPicture(file, W, H, exact, look.mask, at);
  ({ sh, sc } = await track(look, 2));
  const ref = sh[REF], deg = Array.from(sh, v => +((v - ref) * degPerPx).toFixed(3)), ncc_ = Array.from(sc, v => +v.toFixed(3));
  let mean = 0, low = 0; for (const v of sc) { mean += v / N; if (v < POOR) low++; }
  return { ref: REF, frames: N, deg, ncc: ncc_, nccMean: mean, lowShare: low / N, stablePixels: look.stable, of: (R1 - R0) * W };
}

// Below this match a frame's direction is not used. On a real walk, frames from 0.6 to 0.7 were within 2.7 deg 95% of the
// time, and those under 0.5 up to 16 deg off.
export const POOR = 0.6;
const quantile = (values, p) => Float64Array.from(values).sort()[Math.floor((values.length - 1) * p)];
const EVEN = 40, NEAR = 6; // gray levels: the spread every frame is brought to, and how close a pixel of the body stays

// What the body looks like: the median of frames turned to lie on each other, and the pixels that stay the same in more
// than half of them. Rooms differ in brightness, so every frame is first brought to the same middle and spread, measured
// on the body (mask), or on the lower half while that is not known. use: [{ f, sh (px) }].
function bodyPicture(file, W, H, use, mask, at_) {
  const { R0, R1 } = rowsOf(H), F = W * H, low = Math.round(H / 2), at = [];
  for (let i = (mask ? R0 : low) * W; i < R1 * W; i++) if (!mask || mask[i]) at.push(i);
  // Gray values are bytes. A histogram gives the exact upper median without sorting per pixel.
  const mid = use.length >> 1, Counter = use.length <= 255 ? Uint8Array : use.length <= 65535 ? Uint16Array : Uint32Array;
  const bins = new Counter((R1 - R0) * W * 256), even = new Uint8Array(256);
  withFrames(file, F, frame => {
    for (const { f: n, sh } of use) {
      const f = frame(n), shift = ((Math.round(sh) % W) + W) % W;
      let sum = 0, squares = 0;
      for (const i of at) { const v = f[i + shift - (i % W + shift >= W ? W : 0)]; sum += v; squares += v * v; }
      const mean = sum / at.length, k = EVEN / Math.sqrt(Math.max(1, squares / at.length - mean * mean));
      for (let v = 0; v < 256; v++) even[v] = Math.max(0, Math.min(255, Math.round(128 + (v - mean) * k)));
      let base = 0;
      for (let r = R0; r < R1; r++) {
        let x = shift;
        for (let c = 0; c < W; c++, base += 256) {
          bins[base + even[f[r * W + x]]]++;
          if (++x === W) x = 0;
        }
      }
    }
  }, at_);
  const T = new Float32Array(F), M = new Uint8Array(F);
  let stable = 0;
  for (let i = R0 * W, b = 0; i < R1 * W; i++, b += 256) {
    let med = 0, below = 0, close = 0;
    while (below + bins[b + med] <= mid) below += bins[b + med++];
    for (let j = Math.max(0, med - NEAR); j <= Math.min(255, med + NEAR); j++) close += bins[b + j];
    T[i] = med; M[i] = close > mid ? 1 : 0; stable += M[i];
  }
  // too little to go by (a very short clip): everything counts
  return stable >= W ? { T, mask: M, stable } : { T, mask: null, stable };
}

// Front and back of the robot look alike. In a dark or covered frame the wrong one can match a little better, so the turns
// are chosen together: a half turn from one to the next has to be worth TURN_COST of match. scores: [turns] per frame.
const TURN_COST = 0.3;
function steadiest(scores) {
  const w = scores[0].length, cost = Float64Array.from({ length: w }, (_, d) => TURN_COST * Math.min(d, w - d) / (w / 2)), from = [];
  let total = Float64Array.from(scores[0]);
  for (const r of scores.slice(1)) {
    const next = new Float64Array(w), back = new Uint16Array(w);
    for (let s = 0; s < w; s++) {
      let best = -Infinity;
      for (let p = 0; p < w; p++) { const v = total[p] - cost[Math.abs(s - p)]; if (v > best) { best = v; back[s] = p; } }
      next[s] = best + r[s];
    }
    total = next; from.push(back);
  }
  let s = total.indexOf(Math.max(...total));
  const path = [s]; for (const back of from.reverse()) path.push(s = back[s]);
  return path.reverse().map((s, i) => ({ s, r: scores[i][s] }));
}

// Where the body is (px) in one frame of every WIDE_EVERY, searched all the way round in a copy of 1/SMALL the size.
const SMALL = 4;
function findBody(file, W, H, REF, N, at) {
  const { R0, R1 } = rowsOf(H), w = Math.floor(W / SMALL), rows = Math.floor((R1 - R0) / SMALL), size = w * rows;
  const shrink = f => {
    const o = new Float32Array(size);
    for (let r = 0; r < rows * SMALL; r++) for (let x = 0; x < w * SMALL; x++) o[((r / SMALL) | 0) * w + ((x / SMALL) | 0)] += f[(R0 + r) * W + x];
    let m = 0, s = 0; for (const v of o) m += v / size; for (const v of o) s += (v - m) ** 2 / size;
    const k = 1 / Math.sqrt(s || 1); return o.map(v => (v - m) * k);
  };
  const { small, first } = withFrames(file, W * H, frame => {
    const small = []; for (let n = 0; n < N; n += WIDE_EVERY) small.push(shrink(frame(n)));
    return { small, first: shrink(frame(REF)) };
  }, at);
  // how well one small frame matches the template at every turn, on the pixels that stay the same
  const search = (f, T, weight) => {
    let sw = 0, st = 0; for (let i = 0; i < size; i++) { sw += weight[i]; st += weight[i] * T[i]; }
    const scores = new Float32Array(w), mt = st / sw; let vt = 0; for (let i = 0; i < size; i++) vt += weight[i] * (T[i] - mt) ** 2;
    for (let s = 0; s < w; s++) {
      let sf = 0, sff = 0, stf = 0;
      for (let r = 0; r < size; r += w) for (let c = 0; c < w; c++) {
        const g = weight[r + c]; if (!g) continue;
        const v = f[r + (c + s >= w ? c + s - w : c + s)]; sf += g * v; sff += g * v * v; stf += g * v * (T[r + c] - mt);
      }
      scores[s] = stf / Math.sqrt(Math.max(1e-9, vt) * Math.max(1e-9, sff - sf * sf / sw)); // an even picture matches nowhere
    }
    return scores;
  };
  // Starts from the reference frame. The better half of the matches then shows which pixels belong to the body.
  let T = first, weight = new Float32Array(size).fill(1), found;
  for (let round = 0; round < 4; round++) {
    found = steadiest(small.map(f => search(f, T, weight)));
    if (round === 3 || small.length < 8) break;
    const good = quantile(found.map(m => m.r), 0.5), use = small.map((f, i) => ({ f, ...found[i] })).filter(m => m.r >= good);
    const mean = new Float32Array(size), spread = new Float32Array(size);
    for (const { f, s } of use) for (let i = 0; i < size; i++) { const c = i % w, v = f[i - c + (c + s) % w]; mean[i] += v / use.length; spread[i] += v * v / use.length; }
    const sd = spread.map((v, i) => Math.sqrt(Math.max(0, v - mean[i] ** 2))), steady = quantile(sd, 0.4);
    T = mean; weight = sd.map(v => v <= steady ? 1 : 0);
  }
  return Float64Array.from(found, m => m.s * SMALL);
}

const rowsOf = H => ({ R0: Math.round(H * 22 / 120), R1: H - 2 });
const fstatFrames = (file, size, at) => withFrames(file, size, (_, count) => count, at);

// One pass over frames from..to against the template T: follows the body frame to frame (+/-14 px). Every WIDE_EVERY frames
// keys says where it was found all the way round, and the better of the two counts. mask: the pixels that count (null = all).
export function trackBlock({ file, W, H, T, mask, at }, { from, to, keys }) {
  const { R0, R1 } = rowsOf(H), I = indexOf(W, H, mask), N = to - from;
  // Template sums are identical for every shift in a pass.
  I.st = I.stt = 0;
  for (let k = 0; k < I.pos.length; k++) {
    const a = T[I.pos[k]];
    I.st += a; I.stt += a * a;
  }
  function ncc(f, s) {
    let s0 = s % W; if (s0 < 0) s0 += W;
    const { pos, col, st, stt } = I, n = pos.length;
    let sf = 0, sff = 0, stf = 0;
    if (I.full) {
      // In an unmasked band horizontal rotation preserves both image sums.
      sf = I.sum; sff = I.sumSq;
      for (let r = R0; r < R1; r++) {
        const end = (r + 1) * W;
        let i = r * W;
        for (; i < end - s0; i++) stf += T[i] * f[i + s0];
        for (; i < end; i++) stf += T[i] * f[i + s0 - W];
      }
    } else {
      for (let k = 0; k < n; k++) {
        const i = pos[k], b = f[i + s0 - (col[k] + s0 >= W ? W : 0)];
        sf += b; sff += b * b; stf += T[i] * b;
      }
    }
    const cov = stf - st * sf / n, va = stt - st * st / n, vb = sff - sf * sf / n; return cov / Math.sqrt(va * vb + 1e-9);
  }
  return withFrames(file, W * H, frame => {
    const sh = new Float64Array(N), sc = new Float64Array(N);
    let prev = keys[0];
    for (let j = 0; j < N; j++) {
      const f = frame(from + j);
      if (I.full) {
        let sum = 0, squares = 0;
        for (let i = R0 * W; i < R1 * W; i++) { sum += f[i]; squares += f[i] * f[i]; }
        I.sum = sum; I.sumSq = squares;
      }
      let best = -9, bs = prev;
      const near = (middle, reach) => { for (let s = middle - reach; s <= middle + reach; s++) { const r = ncc(f, s); if (r > best) { best = r; bs = s; } } };
      near(prev, 14);
      if (j % WIDE_EVERY === 0) { const key = keys[j / WIDE_EVERY]; near(key + Math.round((prev - key) / W) * W, 2 * SMALL); }
      const a = ncc(f, bs - 1), c = ncc(f, bs + 1), den = a - 2 * best + c, d = den < 0 ? 0.5 * (a - c) / den : 0;
      sh[j] = bs + Math.max(-0.5, Math.min(0.5, d)); sc[j] = best; prev = bs;
    }
    return { sh, sc };
  }, at);
}

function indexOf(W, H, mask) {
  const { R0, R1 } = rowsOf(H), positions = [], columns = [];
  for (let i = R0 * W; i < R1 * W; i++) if (!mask || mask[i]) {
    positions.push(i); columns.push(i % W);
  }
  return { pos: Int32Array.from(positions), col: Int32Array.from(columns), full: positions.length === (R1 - R0) * W, st: 0, stt: 0, sum: 0, sumSq: 0 };
}

// Can the tracked direction be trusted? The match alone cannot tell: once the tracker has lost the robot, what it learned is
// a blur that fits everything (0.97 on a walk where it was lost). Then hardly a pixel stays the same. On real walks the
// robot fills 28 to 46% of the strip, with a match of 0.88 to 0.92 and 4 to 7% poor frames.
export function bodyVerdict({ nccMean, lowShare, stablePixels, of }) {
  if (nccMean < 0.7 || stablePixels < of * 0.1) return 'fail';
  return nccMean >= 0.8 && lowShare <= 0.1 && stablePixels >= of * 0.2 ? 'ok' : 'warn';
}

// Clean the per-frame body yaw: interpolate over poor matches, then median-5 and mean-5. jumps: [{ f, deg }], sudden turns
// while the camera was off, put in afterwards so they stay sudden.
export function smoothShift({ deg, ncc, ref = 0, jumps = [] }) {
  const N = deg.length, good = i => ncc[i] >= POOR, e = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (good(i)) { e[i] = deg[i]; continue; }
    let a = i - 1; while (a >= 0 && !good(a)) a--;
    let b = i + 1; while (b < N && !good(b)) b++;
    e[i] = a < 0 && b >= N ? 0 : a < 0 ? deg[b] : b >= N ? deg[a] : deg[a] + (deg[b] - deg[a]) * (i - a) / (b - a);
  }
  const cl = i => Math.min(N - 1, Math.max(0, i));
  const med = Float64Array.from(e, (_, i) => [e[cl(i - 2)], e[cl(i - 1)], e[i], e[cl(i + 1)], e[cl(i + 2)]].sort((x, y) => x - y)[2]);
  const jumped = i => jumps.reduce((sum, j) => i >= j.f ? sum + j.deg : sum, 0), zero = jumped(ref);
  return Float64Array.from(med, (_, i) => (med[cl(i - 2)] + med[cl(i - 1)] + med[i] + med[cl(i + 1)] + med[cl(i + 2)]) / 5 + jumped(i) - zero);
}
