// Where the robot body sits horizontally in every frame of the stitched export.
// Input: the bottom quarter of each equirect frame (pitch -45..-90) as gray W x H, all frames back to back.
// The robot body is the one thing that stays put relative to the robot, so its horizontal (circular) shift
// against a template gives how the export's yaw moves relative to the robot. Output: degrees per frame
// relative to the reference frame (+ = body moved right), plus the match quality (NCC) per frame.
export function bodyShift(buf, W, H, REF, onProgress) {
  const F = W * H, N = Math.floor(buf.length / F), degPerPx = 360 / W;
  const R0 = Math.round(H * 22 / 120), R1 = H - 2;
  const frame = n => buf.subarray(n * F, (n + 1) * F);
  const indexOf = M => { const rb = [], cc = []; for (let r = R0; r < R1; r++) for (let c = 0; c < W; c++) if (!M || M[r * W + c]) { rb.push(r * W); cc.push(c); } return { rb: Int32Array.from(rb), cc: Int32Array.from(cc) }; };
  function ncc(T, I, f, s) {
    let s0 = s % W; if (s0 < 0) s0 += W;
    const { rb, cc } = I, n = rb.length; let st = 0, sf = 0, stt = 0, sff = 0, stf = 0;
    for (let k = 0; k < n; k++) { let c = cc[k] + s0; if (c >= W) c -= W; const a = T[rb[k] + cc[k]], b = f[rb[k] + c]; st += a; sf += b; stt += a * a; sff += b * b; stf += a * b; }
    const cov = stf - st * sf / n, va = stt - st * st / n, vb = sff - sf * sf / n; return cov / Math.sqrt(va * vb + 1e-9);
  }
  // follows the body frame to frame (+/-14 px), with a wider re-search (+/-70 deg) around the last position every 30 frames
  function track(T, I, pass) {
    const sh = new Float64Array(N), sc = new Float64Array(N), wide = Math.round(70 / degPerPx); let prev = 0;
    for (let n = 0; n < N; n++) {
      const f = frame(n), full = n % 30 === 0, lo = full ? prev - wide : prev - 14, hi = full ? prev + wide : prev + 14, step = full ? 3 : 1;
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
  for (let pass = 2; pass <= 3; pass++) {
    const pick = []; for (let n = 0; n < N; n += 7) pick.push(n);
    const Tm = new Float32Array(F), Mm = new Uint8Array(F), col = new Float32Array(pick.length), dev = new Float32Array(pick.length);
    const shifts = pick.map(n => Math.round(sh[n]));
    for (let r = R0; r < R1; r++) for (let c = 0; c < W; c++) {
      for (let k = 0; k < pick.length; k++) { let cc = (c + shifts[k]) % W; if (cc < 0) cc += W; col[k] = buf[pick[k] * F + r * W + cc]; }
      const s = col.slice().sort(), med = s[s.length >> 1];
      for (let k = 0; k < pick.length; k++) dev[k] = Math.abs(col[k] - med);
      const mad = dev.slice().sort()[dev.length >> 1];
      Tm[r * W + c] = med; Mm[r * W + c] = mad < 10 ? 1 : 0;
    }
    T = Tm; I = indexOf(Mm); stable = I.rb.length;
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
