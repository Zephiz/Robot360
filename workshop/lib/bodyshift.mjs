import { openSync, closeSync, fstatSync, readSync } from 'node:fs';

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

export function trackFile(file, w, h, ref, progress) {
  return withFrames(file, w * h, (frame, n) => trackFrames(frame, n, w, h, ref, progress));
}

// Where the robot body sits horizontally in every frame of the stitched export.
// Input: the bottom quarter of each equirect frame (pitch -45..-90) as gray W x H, all frames back to back.
// The robot body is the one thing that stays put relative to the robot, so its horizontal (circular) shift
// against a template gives how the export's yaw moves relative to the robot. Output: degrees per frame
// relative to the reference frame (+ = body moved right), plus the match quality (NCC) per frame.
export function bodyShift(buf, W, H, REF, onProgress) {
  const size = W * H;
  return trackFrames(i => buf.subarray(i * size, (i + 1) * size), Math.floor(buf.length / size), W, H, REF, onProgress);
}

function trackFrames(frame, N, W, H, REF, onProgress) {
  const F = W * H, degPerPx = 360 / W;
  const R0 = Math.round(H * 22 / 120), R1 = H - 2;
  function indexOf(mask) {
    const positions = [], columns = [];
    for (let i = R0 * W; i < R1 * W; i++) if (!mask || mask[i]) {
      positions.push(i); columns.push(i % W);
    }
    return { pos: Int32Array.from(positions), col: Int32Array.from(columns), full: positions.length === (R1 - R0) * W };
  }
  function ncc(T, I, f, s) {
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
  // follows the body frame to frame (+/-14 px), with a wider re-search (+/-70 deg) around the last position every 30 frames
  function track(T, I, pass) {
    // Template sums are identical for every shift in a pass.
    I.st = I.stt = 0;
    for (let k = 0; k < I.pos.length; k++) {
      const a = T[I.pos[k]];
      I.st += a; I.stt += a * a;
    }
    const sh = new Float64Array(N), sc = new Float64Array(N), wide = Math.round(70 / degPerPx); let prev = 0;
    for (let n = 0; n < N; n++) {
      const f = frame(n), full = n % 30 === 0, lo = full ? prev - wide : prev - 14, hi = full ? prev + wide : prev + 14, step = full ? 3 : 1;
      if (I.full) {
        let sum = 0, squares = 0;
        for (let i = R0 * W; i < R1 * W; i++) { sum += f[i]; squares += f[i] * f[i]; }
        I.sum = sum; I.sumSq = squares;
      }
      let best = -9, bs = prev;
      for (let s = lo; s <= hi; s += step) { const r = ncc(T, I, f, s); if (r > best) { best = r; bs = s; } }
      if (step > 1) for (let s = bs - 3; s <= bs + 3; s++) { const r = ncc(T, I, f, s); if (r > best) { best = r; bs = s; } }
      const a = ncc(T, I, f, bs - 1), c = ncc(T, I, f, bs + 1), den = a - 2 * best + c, d = den < 0 ? 0.5 * (a - c) / den : 0;
      sh[n] = bs + Math.max(-0.5, Math.min(0.5, d)); sc[n] = best; prev = bs;
      if (onProgress && n % 250 === 0) onProgress((pass - 1 + n / N) / 3);
    }
    return { sh, sc };
  }
  // pass 1: template = reference frame; passes 2-3: per-pixel median of aligned frames, keeping only pixels that stay
  // the same (the robot body), so the floor moving past no longer disturbs the match
  let T = Float32Array.from(frame(REF)), I = indexOf(null), stable = (R1 - R0) * W;
  let { sh, sc } = track(T, I, 1);
  // Gray values are bytes. A histogram gives the exact upper median without
  // sorting per pixel. MAD < 10 iff more than half lie within 9 of the median.
  const count = Math.ceil(N / 7), mid = count >> 1;
  const Counter = count <= 255 ? Uint8Array : count <= 65535 ? Uint16Array : Uint32Array;
  const bins = new Counter((R1 - R0) * W * 256);
  for (let pass = 2; pass <= 3; pass++) {
    bins.fill(0);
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
    const Tm = new Float32Array(F), Mm = new Uint8Array(F);
    for (let i = R0 * W, b = 0; i < R1 * W; i++, b += 256) {
      let med = 0, below = 0, close = 0;
      while (below + bins[b + med] <= mid) below += bins[b + med++];
      for (let j = Math.max(0, med - 9); j <= Math.min(255, med + 9); j++) close += bins[b + j];
      Tm[i] = med; Mm[i] = close > mid ? 1 : 0;
    }
    T = Tm; I = indexOf(Mm); stable = I.pos.length;
    ({ sh, sc } = track(T, I, pass));
  }
  if (onProgress) onProgress(1);
  const ref = sh[REF], deg = Array.from(sh, v => +((v - ref) * degPerPx).toFixed(3)), ncc_ = Array.from(sc, v => +v.toFixed(3));
  let mean = 0, low = 0; for (const v of sc) { mean += v / N; if (v < 0.7) low++; }
  return { ref: REF, frames: N, deg, ncc: ncc_, nccMean: mean, lowShare: low / N, stablePixels: stable, of: (R1 - R0) * W };
}

// Clean the per-frame body yaw: interpolate over poor matches, then median-5 and mean-5.
export function smoothShift({ deg, ncc }) {
  const N = deg.length, good = i => ncc[i] >= 0.7, e = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    if (good(i)) { e[i] = deg[i]; continue; }
    let a = i - 1; while (a >= 0 && !good(a)) a--;
    let b = i + 1; while (b < N && !good(b)) b++;
    e[i] = a < 0 && b >= N ? 0 : a < 0 ? deg[b] : b >= N ? deg[a] : deg[a] + (deg[b] - deg[a]) * (i - a) / (b - a);
  }
  const cl = i => Math.min(N - 1, Math.max(0, i));
  const med = Float64Array.from(e, (_, i) => [e[cl(i - 2)], e[cl(i - 1)], e[i], e[cl(i + 1)], e[cl(i + 2)]].sort((x, y) => x - y)[2]);
  return Float64Array.from(med, (_, i) => (med[cl(i - 2)] + med[cl(i - 1)] + med[i] + med[cl(i + 1)] + med[cl(i + 2)]) / 5);
}
