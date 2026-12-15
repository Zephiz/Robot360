// Per-frame robot track for the viewer, in the time of the stitched export.
import { interp, wrap180 } from './util.mjs';
import { WALK_SD } from './insv.mjs';

// heading = X5 gyro yaw, drift-corrected to the robot keyframe yaw (piecewise linear residual);
// position = keyframe poses, interpolated in proportion to walking (X5 accel), not just time.
// E: x5_t = export_t + E (0 unless the export's start was trimmed).
export function buildTrack({ imu, W, k, D, act, poses, frames, fps, E }) {
  if (!Number.isFinite(fps) || fps <= 0 || !poses.length || poses.some((p,i)=>
    ![p.t,p.x,p.y,p.yaw].every(Number.isFinite) || Math.abs(p.yaw)>360000 || (i>0 && p.t<poses[i-1].t))) {
    throw new Error('Expected ordered finite poses and positive fps');
  }
  const T = imu.T, n = T.length, Y = new Float64Array(n);
  for (let i = 1; i < n; i++) Y[i] = Y[i - 1] + (-W[i]) * k * (T[i] - T[i - 1]);
  const gy = t => interp(T, Y, t);
  const r0 = poses[0].t; let un = 0, prev = null;
  const K = poses.map((p, i) => {
    let y = p.yaw; if (prev !== null) { while (y + un - prev > 180) un -= 360; while (y + un - prev < -180) un += 360; } y += un; prev = y;
    return { k: i, vt: p.t - r0 - D, x: p.x, y: p.y, yaw: y, yawRaw: p.yaw };
  });
  const c = K[0].yaw - gy(K[0].vt), KT = K.map(q => q.vt), KR = K.map(q => q.yaw - (gy(q.vt) + c));
  const AT = [act[0].t], AC = [0]; for (const a of act) { AT.push(a.t + 0.5); AC.push(AC.at(-1) + (a.sd >= WALK_SD ? 0.5 : 0)); }
  const cum = t => interp(AT, AC, t);
  let cursor=0;
  const rows = [];
  for (let f = 0; f < frames; f++) {
    const t = f / fps + E; let x, y;
    if (t <= K[0].vt) { x = K[0].x; y = K[0].y; } else if (t >= K.at(-1).vt) { x = K.at(-1).x; y = K.at(-1).y; }
    else {
      while (K[cursor + 1].vt < t) cursor++; const a = K[cursor], b = K[cursor + 1], da = cum(b.vt) - cum(a.vt);
      const u = da > 1e-6 ? (cum(t) - cum(a.vt)) / da : (t - a.vt) / (b.vt - a.vt); x = a.x + (b.x - a.x) * u; y = a.y + (b.y - a.y) * u;
    }
    rows.push([x, y, gy(t) + c + interp(KT, KR, t)]);
  }
  const residual = Math.sqrt(KR.reduce((s, v) => s + v * v, 0) / KR.length);
  return { rows, keyframes: K.map(q => ({ k: q.k, t: q.vt - E, x: q.x, y: q.y, yaw: q.yawRaw })), driftRms: residual, driftMax: Math.max(...KR.map(Math.abs)) };
}

// How far the X5 gyro clock runs ahead of the video frames, in s: gyro time of export frame f = f / fps + E + lag.
// The gyro times count from the first frame time the X5 logged (trailer record 4), and the X5 logs frames the video
// does not keep: route 2 logged 26 frame times more than its video has frames, and its gyro ran 0.90 s ahead;
// test capture 0.17 s (0.19 s was fitted there by hand, on a door seen in the turns). Found by matching the gyro's turning
// with the robot body turning at the bottom of the picture (sm: robot-forward longitude per frame, from bodyShift).
export function gyroLag({ imu, W, sm, fps, E, range = [-1, 2.5] }) {
  const T = imu.T, n = imu.n, Y = new Float64Array(n);
  for (let i = 1; i < n; i++) Y[i] = Y[i - 1] - W[i] * (T[i] - T[i - 1]);
  const N = sm.length, dS = new Float64Array(N);
  for (let f = 1; f < N; f++) dS[f] = -wrap180(sm[f] - sm[f - 1]);   // the body moves the other way in the picture
  const corr = L => {
    let sxy = 0, sxx = 0, syy = 0, ya = interp(T, Y, E + L);
    for (let f = 1; f < N; f++) {
      const b = f / fps + E + L, yb = interp(T, Y, b);
      if (b - 1 / fps >= T[0] && b <= T[n - 1]) { const dh = yb - ya; sxy += dS[f] * dh; sxx += dS[f] * dS[f]; syy += dh * dh; }
      ya = yb;
    }
    return sxy / Math.sqrt(sxx * syy || 1);
  };
  let best = { L: 0, r: -Infinity };
  for (let L = range[0]; L <= range[1] + 1e-9; L += 1 / fps) { const r = corr(L); if (r > best.r) best = { L, r }; }
  for (let L = best.L - 1 / fps; L <= best.L + 1 / fps + 1e-9; L += 1 / fps / 8) { const r = corr(L); if (r > best.r) best = { L, r }; }
  return { lag: best.L, r: best.r, r0: corr(0), edge: best.L - range[0] < 2 / fps || range[1] - best.L < 2 / fps };
}

// Heading read `shift` s later than the frame, linear between frames. (process-session now moves the whole gyro
// clock by the measured gyroLag instead; the test capture tests still compare against the reference made with 0.19 s.)
export function shiftedHeading(rows, fps, shift) {
  const m = rows.length;
  return rows.map((_, i) => { const x = Math.max(0, Math.min(m - 1.0001, i + shift * fps)), a = Math.floor(x), u = x - a; return rows[a][2] + (rows[Math.min(m - 1, a + 1)][2] - rows[a][2]) * u; });
}

// Turns on the spot (>= 45 deg within 3 s while moving < 0.6 m): the sync turns at the start and end of a run.
export function findEvents(rows, heading, keyframes, fps, kind = 'Mapping') {
  const N = rows.length, w = Math.round(3 * fps), hits = [];
  for (let i = 0; i + w < N; i += 3) {
    const dh = Math.abs(heading[i + w] - heading[i]), dp = Math.hypot(rows[i + w][0] - rows[i][0], rows[i + w][1] - rows[i][1]);
    if (dh >= 45 && dp < 0.6) hits.push(i);
  }
  const raw = []; for (const i of hits) { const last = raw.at(-1); if (last && i <= last.b + w) last.b = i; else raw.push({ a: i, b: i }); }
  // A sync turn is "turn left, then back", which shows up as two turns about 5.5 s apart (test capture: 27.1 + 32.6 s,
  // 154.8 + 160.2 s). Turns that start less than MERGE_S apart are one event; the U-turn area (88.6, 99.0 s) stays two.
  const MERGE_S = 8, turns = [];
  for (let j = 0; j < raw.length; j++) { if (j && raw[j].a - raw[j - 1].a < MERGE_S * fps) turns.at(-1).b = raw[j].b; else turns.push({ ...raw[j] }); }
  const t0 = Math.max(0, keyframes[0].t), t1 = Math.min((N - 1) / fps, keyframes.at(-1).t), span = t1 - t0;   // a pose log can start before the video
  const ev = [{ t: +t0.toFixed(2), label: `${kind} starts` }];
  turns.forEach((s, j) => {
    const t = (s.a + w / 2) / fps; let label = 'Turn on the spot';
    if (j === 0 && t < t0 + 0.4 * span) label = 'Sync turn (start)'; else if (j === turns.length - 1 && t > t0 + 0.6 * span) label = 'Sync turn (end)';
    ev.push({ t: +t.toFixed(2), label });
  });
  ev.push({ t: +t1.toFixed(2), label: `${kind} ends` });
  return ev.sort((a, b) => a.t - b.t);
}

// window.TOUR for the viewer. rows are packed per frame: x cm, y cm, heading 0.1 deg, robot-forward longitude 0.1 deg.
export function tourData({ id, title, fps, rows, heading, fwd, keyframes, events, map, camera, ctrlOffset, robotOffset, hasFront, rearOffset = null, sync, kind = 'Mapping', cloudInfo = null, thumbs = null, cut = null }) {
  const packed = []; for (let i = 0; i < rows.length; i++) packed.push(Math.round(rows[i][0] * 100), Math.round(rows[i][1] * 100), Math.round(heading[i] * 10), Math.round(fwd[i] * 10));
  return {
    id, title, kind, fps, frames: rows.length, duration: rows.length / fps,
    video: 'media/pano_4k.mp4', controller: hasFront ? 'media/controller.mp4' : null,
    rear: rearOffset !== null ? 'media/rear.mp4' : null,   // robot rear camera (recorded on the robot), rear_t = video_t + rearOffset
    ctrlOffset, rearOffset, robotOffset, mountYaw: camera.mountYaw,
    map: { png: 'data/occ_grid.png', res: map.res, origin: map.origin, w: map.W, h: map.H },
    // Use the same quantized angles as the viewer. This is a display-only fit.
    viewTurnShare: turnShare(rows.map((_, i) => packed[4*i+2] / 10),
      rows.map((_, i) => packed[4*i+2] / 10 + packed[4*i+3] / 10), fps),
    rows: packed, keyframes: keyframes.map(k => ({ k: k.k, t: +k.t.toFixed(3), x: +k.x.toFixed(3), y: +k.y.toFixed(3), yaw: +k.yaw.toFixed(2) })), events,
    camera: { cz: camera.cz, dfwd: camera.dfwd, dleft: camera.dleft, dyaw: 0, floorZ: camera.floorZ, ceilZ: camera.ceilZ },
    cloud: 'data/cloud.bin',
    cloudInfo,   // web cloud grid (m) and size, full point count, LAS export, the map it came from and when it was made
    cut,         // route runs cut to the route: { c0, c1 export frames, from, to, full (s of the export), how, start, end (robot clock), ends (measured offsets) }; null = whole export
    thumbs,      // floor-plan hover previews: { dir, fps, w, h, n }, data/thumbs/00000.jpg = second 0 (null: the server makes them on demand)
    notes: {
      rows: 'per frame: x_cm, y_cm, heading_decideg (CCW from map +x), fwd_decideg (robot forward as equirect longitude in the export, right = +)',
      sync,
    },
  };
}

// helper for the QA: robot-forward longitude, unwrapped

// Camera direction wobble (indoor run, new mast, SDK stitch). The picture's longitude of a map direction is
// K = robot-forward-in-the-picture + heading. The SDK stitch holds the picture still in the building, so K should only
// drift slowly, but the per-frame K wobbled 0.3-0.9 deg with each step (robot-forward is measured from the robot body and
// the heading from the gyro, and their steps don't cancel). Against the building edges, frame by frame, the error went
// with that wobble (correlation 0.75-0.90); K smoothed over 1 s cut it at the walking rhythm from 0.67 / 0.31 / 1.11 to
// 0.39 / 0.14 / 0.74 deg. A stitch that turns the picture with the robot (test capture, Studio) has K following the heading
// instead, so it is left alone. turnShare: how much of the robot's turning shows up in K, from 2 s-smoothed changes.
export function unwrapDeg(a) { const u = new Float64Array(a.length); if (!a.length) return u; u[0] = a[0]; for (let i = 1; i < a.length; i++) u[i] = u[i - 1] + wrap180(a[i] - a[i - 1]); return u; }
export function gaussSmooth(u, sig) {
  const N = u.length, r = Math.ceil(3 * sig), w = []; for (let k = -r; k <= r; k++) w.push(Math.exp(-0.5 * (k / sig) ** 2));
  const out = new Float64Array(N);
  for (let i = 0; i < N; i++) { let s = 0, t = 0; for (let k = Math.max(-r, -i); k <= Math.min(r, N - 1 - i); k++) { s += w[k + r] * u[i + k]; t += w[k + r]; } out[i] = s / t; }
  return out;
}
export function turnShare(heading, K, fps) {
  const h2 = gaussSmooth(unwrapDeg(heading), 2 * fps), k2 = gaussSmooth(unwrapDeg(K), 2 * fps); let sxy = 0, sxx = 0;
  for (let i = 1; i < h2.length; i++) { const dh = h2[i] - h2[i - 1], dk = k2[i] - k2[i - 1]; sxy += dh * dk; sxx += dh * dh; }
  return sxx > 1e-9 ? Math.max(0, Math.min(1, sxy / sxx)) : 0;
}
// returns { fwd (new robot-forward per frame), share, smoothed (true when K was smoothed), wobble (deg rms removed) }
export function steadyCameraDirection(fwd, heading, fps, { sec = 1 } = {}) {
  const K = fwd.map((v, i) => v + heading[i]), share = turnShare(heading, K, fps);
  if (share >= 0.5) return { fwd: Array.from(fwd), share, smoothed: false, wobble: 0 };
  const kU = unwrapDeg(K), kS = gaussSmooth(kU, sec * fps); let ss = 0;
  const out = Array.from(kS, (v, i) => { ss += (kU[i] - v) ** 2; return fwd[i] + (v - kU[i]); });
  return { fwd: out, share, smoothed: true, wobble: Math.sqrt(ss / Math.max(1, K.length)) };
}
