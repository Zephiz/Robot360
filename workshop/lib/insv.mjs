// X5 motion sensor data from the trailer of an original .insv file (read only).
// Trailer (end of file): ... [record data][u8 format][u8 id][u32 size] ... (zero padding between some records)
//                        [32 pad][u32 extra_size][u32 version][32-byte magic]
// Record 0x3 = IMU, 20-byte samples: u64 time (us), 3x accel, 3x gyro (offset-binary u16), about 1 kHz.
// Record 0x4 = frame exposure times, 16 bytes per frame; the first u64 is the first logged frame (same clock as the IMU).
// The X5 logs frames before the video starts: record 0x1 says when video frame 0 was taken (lib/x5-recording.mjs).
// The log also gives the real frame rate. Every X5 clip so far ran at 24.00326 fps with 24 written in the video, which
// puts the picture 0.25 s behind the motion samples after 30 minutes.
import { openSync, readSync, fstatSync, closeSync } from 'node:fs';

const MAGIC = '8db42d694ccc418790edff439fe026bf';

export function readTrailer(file, wanted = [3, 4]) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const rd = (pos, len) => { const b = Buffer.alloc(len); readSync(fd, b, 0, len, pos); return b; };
    const h = rd(size - 72, 72);
    if (h.subarray(40).toString('latin1') !== MAGIC) throw new Error(`${file} has no Insta360 metadata trailer - use the original VID_..._00_....insv from the camera.`);
    const extra = h.readUInt32LE(32), out = new Map();
    let off = 72;
    while (off < extra) {
      const f = rd(size - off - 6, 6), id = f[1], len = f.readUInt32LE(2);
      if (len === 0 && id === 0 && f[0] === 0) { off += 6; continue; }
      if (len > extra) break;
      if (wanted.includes(id) && !out.has(id)) out.set(id, rd(size - off - 6 - len, len));
      off += len + 6;
    }
    return out;
  } finally { closeSync(fd); }
}

// Fallback when the walk above loses step: newer X5 files (VID_20000101_000000_00_000) have zero padding
// whose length isn't a multiple of 6 plus a few hundred bytes without a footer next to the IMU record, so the walk
// stops after record 2. Here every byte offset is tried as a footer of record 3 (IMU) or 4 (frame times), and a
// candidate is only taken if its contents look right: u64 microsecond times that rise by about 1 ms (IMU, 20-byte
// samples) or about 33 ms (frames, 16-byte entries) all the way through.
export function scanTrailer(file) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, h = Buffer.alloc(72); readSync(fd, h, 0, 72, size - 72);
    const extra = h.readUInt32LE(32), T = Buffer.alloc(extra); readSync(fd, T, 0, extra, size - extra);
    const out = new Map();
    /** @type {Record<number, [number, number, number]>} */
    const spec = { 3: [20, 200, 5000], 4: [16, 20000, 50000] };   // [stride, min and max step in us]
    const looksRight = (b, [stride, lo, hi]) => {
      const n = Math.floor(b.length / stride); if (n < 100) return false;
      for (const i of [0, 1, 2, n >> 1, n - 3, n - 2]) {
        const d = Number(b.readBigUInt64LE((i + 1) * stride) - b.readBigUInt64LE(i * stride));
        if (!(d >= lo && d <= hi)) return false;
      }
      return true;
    };
    for (let o = 72; o + 6 <= extra && out.size < 2; o++) {        // o = bytes from the end of the file to the footer's end
      const p = extra - o - 6, fmt = T[p], id = T[p + 1];          // p = footer start in T; the record is the len bytes before it
      if (fmt !== 0 || (id !== 3 && id !== 4) || out.has(id)) continue;
      const len = T.readUInt32LE(p + 2), s = spec[id];
      if (len % s[0] || len > p) continue;
      const b = T.subarray(p - len, p);
      if (looksRight(b, s)) out.set(id, Buffer.from(b));
    }
    return out;
  } finally { closeSync(fd); }
}

export function readImu(file) {
  let rec = readTrailer(file, [3, 4]);
  if (!rec.get(3) || !rec.get(4)) rec = scanTrailer(file);
  const g = rec.get(3), e = rec.get(4);
  if (!g || !e) throw new Error(`${file}: no gyro data found in the trailer.`);
  const t0 = Number(e.readBigUInt64LE(0)), n = Math.floor(g.length / 20);
  const T = new Float64Array(n), A = new Float32Array(3 * n), G = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const o = i * 20; T[i] = (Number(g.readBigUInt64LE(o)) - t0) / 1e6;
    for (let k = 0; k < 3; k++) { A[3 * i + k] = g.readUInt16LE(o + 8 + 2 * k) - 0x8000; G[3 * i + k] = g.readUInt16LE(o + 14 + 2 * k) - 0x8000; }
  }
  const shown = Math.floor(e.length / 16) - 1, fps = shown / ((Number(e.readBigUInt64LE(shown * 16)) - t0) / 1e6);
  return { n, T, A, G, t0: t0 / 1e6, fps, rate: (n - 1) / (T[n - 1] - T[0]) };
}

// Accel-magnitude spread per 0.5 s: about 0-10 while the robot stands, well above 15 while it walks.
export function activity(imu) {
  const bins = new Map();
  for (let i = 0; i < imu.n; i++) {
    const m = Math.hypot(imu.A[3 * i], imu.A[3 * i + 1], imu.A[3 * i + 2]), b = Math.floor(imu.T[i] * 2);
    let e = bins.get(b); if (!e) bins.set(b, e = { s: 0, ss: 0, c: 0 }); e.s += m; e.ss += m * m; e.c++;
  }
  return [...bins].sort((a, b) => a[0] - b[0]).map(([b, e]) => ({ t: b / 2, sd: Math.sqrt(Math.max(0, e.ss / e.c - (e.s / e.c) ** 2)) }));
}
export const WALK_SD = 15;

// Gyro bias from a still stretch: the start if the robot stands there for 2 s (before the sync turn), else the longest
// one anywhere in the recording, else zero. The first 5 s must never be used while the robot moves: route
// 2026-12-14 l2-half-loop-2 turned 130 deg in them, which read as a 27 deg/s bias: the match was 3.2 s off
// and dropped the first 59 s of the robot's path. The X5's own bias is under 0.3 deg/s, so zero is the safer guess.
export const STILL_MIN = 1;   // s, for a stretch that is not at the start
export function gyroBias(imu, act) {
  const run = i => { let j = i; while (j + 1 < act.length && act[j + 1].sd < WALK_SD) j++; return j; };
  const secs = (i, j) => act[j].t + 0.5 - act[i].t;
  let i = act.findIndex(a => a.t >= 0 && a.t < 30 && a.sd < WALK_SD), j = i < 0 ? -1 : run(i), where = 'still start';
  if (i < 0 || secs(i, j) < 2) {
    i = j = -1; where = 'still stretch';
    for (let p = 0; p < act.length; p++) {
      if (act[p].sd >= WALK_SD) continue;
      const q = run(p); if (secs(p, q) >= STILL_MIN && (i < 0 || secs(p, q) > secs(i, j))) { i = p; j = q; }
      p = q;
    }
  }
  if (i < 0) return { bias: [0, 0, 0], from: 'zero assumed (the robot never stood still)', still: [0, 5], found: false };
  const t0 = act[i].t, t1 = act[j].t + 0.5, from = `${where} ${t0.toFixed(1)}-${t1.toFixed(1)} s`;
  const b = [0, 0, 0]; let c = 0;
  for (let k = 0; k < imu.n; k++) if (imu.T[k] >= t0 && imu.T[k] < t1) { for (let q = 0; q < 3; q++) b[q] += imu.G[3 * k + q]; c++; }
  return { bias: b.map(v => v / Math.max(1, c)), from, still: [t0, t1], found: true };
}

// Yaw rate about gravity (raw gyro units): gyro . (-g_hat), g_hat from 1 s low-passed accel.
export function yawRate(imu, bias) {
  const W = new Float64Array(imu.n), lp = [imu.A[0], imu.A[1], imu.A[2]];
  for (let i = 0; i < imu.n; i++) {
    for (let k = 0; k < 3; k++) lp[k] += (imu.A[3 * i + k] - lp[k]) * 0.001;
    const nn = Math.hypot(lp[0], lp[1], lp[2]); let w = 0;
    for (let k = 0; k < 3; k++) w += (imu.G[3 * i + k] - bias[k]) * (-lp[k] / nn);
    W[i] = w;
  }
  return W;
}
