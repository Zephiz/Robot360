import { openSync, closeSync, fstatSync, readSync } from 'node:fs';
import { inPool } from './pool.mjs';

// Borrow one frame until the next call. Every pass reads in ascending order.
// Use positioned block reads so a long route never needs a multi-GB Buffer.
function withFrames(file, size, run) {
  const fd = openSync(file, 'r');
  try {
    const bytes = fstatSync(fd).size;
    if (!bytes || bytes % size) throw new Error('Incomplete raw frames in ' + file);
    const count = bytes / size;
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
          const n = readSync(fd, buf, offset, length - offset, first * size + offset);
          if (!n) throw new Error('Unexpected end of raw frames in ' + file);
          offset += n;
        }
      }
      return buf.subarray((index - first) * size, (index - first + 1) * size);
    }
    return run(frame, count);
  } finally { closeSync(fd); }
}

export function motionFromFile(file, w, h) {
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
  });
}

// Where the robot body sits horizontally in every frame of the stitched export.
// Input: the bottom quarter of each equirect frame (pitch -45..-90) as gray W x H, all frames back to back in a file.
// The robot body is the one thing that stays put relative to the robot, so its horizontal (circular) shift
// against a template gives how the export's yaw moves relative to the robot. Output: degrees per frame
// relative to the reference frame (+ = body moved right), plus the match quality (NCC) per frame.
//
// Each frame is searched near the one before it, so the walk is split into blocks that run at the same time. A quick
// first pass over a few pixels says where each block starts, and each one follows the body for a second before that.
export const BLOCK = 300; // frames, a multiple of WIDE_EVERY
const WIDE_EVERY = 30;
export async function trackFile(file, W, H, REF, onProgress = () => { }) {
  const N = fstatFrames(file, W * H), F = W * H, degPerPx = 360 / W, { R0, R1 } = rowsOf(H);
  // follows the body through every frame; starts: where to look first in each block
  async function track(T, mask, starts, pass) {
    const blocks = Array.from({ length: Math.ceil(N / BLOCK) }, (_, i) => ({ from: i * BLOCK, to: Math.min(N, (i + 1) * BLOCK), prev: starts[i] }));
    const shared = { file, W, H, T, mask };
    const parts = blocks.length === 1 ? [trackBlock(shared, blocks[0])]
      : await inPool('body', shared, blocks, n => onProgress((pass - 1 + n / blocks.length) / 3));
    if (blocks.length === 1) onProgress(pass / 3);
    const sh = new Float64Array(N), sc = new Float64Array(N);
    parts.forEach((p, i) => {
      // a block can start whole turns away from where the one before it ended
      const turns = i ? Math.round((p.sh[0] - sh[i * BLOCK - 1]) / W) * W : 0;
      sh.set(turns ? p.sh.map(v => v - turns) : p.sh, i * BLOCK); sc.set(p.sc, i * BLOCK);
    });
    return { sh, sc };
  }
  // pass 1: template = reference frame; passes 2-3: per-pixel median of aligned frames, keeping only pixels that stay
  // the same (the robot body), so the floor moving past no longer disturbs the match
  const first = withFrames(file, F, frame => Float32Array.from(frame(REF)));
  let T = first, mask = null, stable = (R1 - R0) * W;
  let { sh, sc } = await track(T, mask, N > BLOCK ? blockStarts(file, W, H, first, N) : [0], 1);
  // Gray values are bytes. A histogram gives the exact upper median without
  // sorting per pixel. MAD < 10 iff more than half lie within 9 of the median.
  const count = Math.ceil(N / 7), mid = count >> 1;
  const Counter = count <= 255 ? Uint8Array : count <= 65535 ? Uint16Array : Uint32Array;
  const bins = new Counter((R1 - R0) * W * 256);
  for (let pass = 2; pass <= 3; pass++) {
    bins.fill(0);
    withFrames(file, F, frame => {
      for (let n = 0; n < N; n += 7) {
        const f = frame(n), shift = ((Math.round(sh[n]) % W) + W) % W;
        let base = 0;
        for (let r = R0; r < R1; r++) {
          let x = shift;
          for (let c = 0; c < W; c++, base += 256) {
            bins[base + f[r * W + x]]++;
            if (++x === W) x = 0;
          }
        }
      }
    });
    const Tm = new Float32Array(F), Mm = new Uint8Array(F);
    stable = 0;
    for (let i = R0 * W, b = 0; i < R1 * W; i++, b += 256) {
      let med = 0, below = 0, close = 0;
      while (below + bins[b + med] <= mid) below += bins[b + med++];
      for (let j = Math.max(0, med - 9); j <= Math.min(255, med + 9); j++) close += bins[b + j];
      Tm[i] = med; Mm[i] = close > mid ? 1 : 0; stable += Mm[i];
    }
    T = Tm; mask = Mm;
    const starts = Array.from({ length: Math.ceil(N / BLOCK) }, (_, i) => i ? Math.round(sh[i * BLOCK - WIDE_EVERY]) : 0);
    ({ sh, sc } = await track(T, mask, starts, pass));
  }
  const ref = sh[REF], deg = Array.from(sh, v => +((v - ref) * degPerPx).toFixed(3)), ncc_ = Array.from(sc, v => +v.toFixed(3));
  let mean = 0, low = 0; for (const v of sc) { mean += v / N; if (v < 0.7) low++; }
  return { ref: REF, frames: N, deg, ncc: ncc_, nccMean: mean, lowShare: low / N, stablePixels: stable, of: (R1 - R0) * W };
}

const rowsOf = H => ({ R0: Math.round(H * 22 / 120), R1: H - 2 });
const fstatFrames = (file, size) => withFrames(file, size, (_, count) => count);

// One pass over frames from..to against the template T: follows the body frame to frame (+/-14 px), with a wider
// re-search (+/-70 deg) around the last position every WIDE_EVERY frames. mask: the pixels that count (null = all).
export function trackBlock({ file, W, H, T, mask }, { from, to, prev }) {
  const { R0, R1 } = rowsOf(H), I = indexOf(W, H, mask), wide = Math.round(70 * W / 360), N = to - from;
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
    for (let j = from ? -WIDE_EVERY : 0; j < N; j++) {
      const n = from + j, f = frame(n), full = n % WIDE_EVERY === 0, lo = full ? prev - wide : prev - 14, hi = full ? prev + wide : prev + 14, step = full ? 3 : 1;
      if (I.full) {
        let sum = 0, squares = 0;
        for (let i = R0 * W; i < R1 * W; i++) { sum += f[i]; squares += f[i] * f[i]; }
        I.sum = sum; I.sumSq = squares;
      }
      let best = -9, bs = prev;
      for (let s = lo; s <= hi; s += step) { const r = ncc(f, s); if (r > best) { best = r; bs = s; } }
      if (step > 1) for (let s = bs - 3; s <= bs + 3; s++) { const r = ncc(f, s); if (r > best) { best = r; bs = s; } }
      if (j < 0) { prev = bs; continue; }
      const a = ncc(f, bs - 1), c = ncc(f, bs + 1), den = a - 2 * best + c, d = den < 0 ? 0.5 * (a - c) / den : 0;
      sh[j] = bs + Math.max(-0.5, Math.min(0.5, d)); sc[j] = best; prev = bs;
    }
    return { sh, sc };
  });
}

function indexOf(W, H, mask) {
  const { R0, R1 } = rowsOf(H), positions = [], columns = [];
  for (let i = R0 * W; i < R1 * W; i++) if (!mask || mask[i]) {
    positions.push(i); columns.push(i % W);
  }
  return { pos: Int32Array.from(positions), col: Int32Array.from(columns), full: positions.length === (R1 - R0) * W, st: 0, stt: 0, sum: 0, sumSq: 0 };
}

// Follows the body through the whole walk on one pixel in 16, only to know about where it is when each block starts.
function blockStarts(file, W, H, T, N) {
  const { R0, R1 } = rowsOf(H), pos = [], starts = [0], wide = Math.round(70 * W / 360);
  for (let r = R0 + 2; r < R1; r += 4) for (let c = 0; c < W; c += 4) pos.push(r, c);
  const n = pos.length / 2;
  let st = 0, stt = 0; for (let k = 0; k < pos.length; k += 2) { const t = T[pos[k] * W + pos[k + 1]]; st += t; stt += t * t; }
  withFrames(file, W * H, frame => {
    let prev = 0;
    for (let i = 0; i < N; i++) {
      if ((i + WIDE_EVERY) % BLOCK === 0 && i + WIDE_EVERY < N) starts.push(prev);
      const f = frame(i), full = i % WIDE_EVERY === 0, reach = full ? wide : 14, step = full ? 3 : 1;
      const score = s => {
        const s0 = ((s % W) + W) % W; let sf = 0, sff = 0, stf = 0;
        for (let k = 0; k < pos.length; k += 2) { const r = pos[k] * W, c = pos[k + 1]; let x = c + s0; if (x >= W) x -= W; const b = f[r + x]; sf += b; sff += b * b; stf += T[r + c] * b; }
        return (stf - st * sf / n) / Math.sqrt((stt - st * st / n) * (sff - sf * sf / n) + 1e-9);
      };
      let best = -9, bs = prev;
      for (let s = prev - reach; s <= prev + reach; s += step) { const r = score(s); if (r > best) { best = r; bs = s; } }
      if (full) for (let s = bs - 3; s <= bs + 3; s++) { const r = score(s); if (r > best) { best = r; bs = s; } }
      prev = bs;
    }
  });
  return starts;
}

// Clean the per-frame body yaw: interpolate over poor matches, then median-5 and mean-5. jumps: [{ f, deg }], sudden turns
// while the camera was off, put in afterwards so they stay sudden.
export function smoothShift({ deg, ncc, ref = 0, jumps = [] }) {
  const N = deg.length, good = i => ncc[i] >= 0.7, e = new Float64Array(N);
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
