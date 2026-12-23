// Pose logs written by the laptop pose logger (removed ; sessions recorded before then): robot\pose_log*.jsonl in a session.
// Route runs on an existing map leave no poses.txt, so the robot path comes from here instead.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const R2D = 180 / Math.PI;

export function findPoseLogs(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir).filter(f => /^pose_log.*\.jsonl$/i.test(f)).sort().map(f => join(dir, f));
}

// All logs of a session merged in time order. yaw in degrees (the log keeps the robot's radians).
export function readPoseLogs(files) {
  const samples = [], nav = [], headers = [], footers = []; let bad = 0;
  for (const f of files) {
    for (const line of readFileSync(f, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let o; try { o = JSON.parse(line); } catch { bad++; continue; }   // a cut-off last line after a crash
      if (o.type === 'header') headers.push(o);
      else if (o.type === 'footer') footers.push(o);
      else if (o.type === 'nav') nav.push(o);
      else if (!o.type && [o.t, o.x, o.y, o.yaw].every(Number.isFinite)) samples.push({ t: o.t, x: o.x, y: o.y, z: o.z ?? 0, yaw: o.yaw * R2D, loc: o.loc, conf: o.conf, rtt: o.rtt });
    }
  }
  samples.sort((a, b) => a.t - b.t); nav.sort((a, b) => a.t - b.t);
  return { files, samples, nav, headers, footers, bad };
}

// Numbers for the QA report, over [t0, t1] (laptop time) if given.
export function poseLogStats(log, t0 = -Infinity, t1 = Infinity) {
  const S = log.samples.filter(s => s.t >= t0 && s.t <= t1);
  if (!S.length) return { n: 0, rate: 0, lostShare: 1, gaps: [], maxGap: Infinity, confMedian: null, rttMedian: null, span: 0 };
  const span = S.at(-1).t - S[0].t, gaps = [];
  for (let i = 1; i < S.length; i++) { const g = S[i].t - S[i - 1].t; if (g > 1) gaps.push({ t: S[i - 1].t, s: g }); }
  // loc undefined = not reported (the on-board recording, lib/bag.mjs): counted neither as localised nor as lost
  const isLost = s => s.loc !== 0 && s.loc !== undefined && s.loc !== null, locKnown = S.filter(s => s.loc !== undefined && s.loc !== null).length;
  const lost = S.filter(isLost).length, med = a => { const b = a.filter(Number.isFinite).sort((p, q) => p - q); return b.length ? b[b.length >> 1] : null; };
  let lostRun = 0, run = 0, prevT = null;
  for (const s of S) { if (isLost(s)) { run += prevT === null ? 0 : s.t - prevT; lostRun = Math.max(lostRun, run); } else run = 0; prevT = s.t; }
  return { n: S.length, span, rate: span > 0 ? (S.length - 1) / span : 0, lost, locKnown, lostShare: lost / S.length, lostRun, gaps, maxGap: gaps.length ? Math.max(...gaps.map(g => g.s)) : 0,
    confMedian: med(S.map(s => s.conf)), confMin: Math.min(...S.map(s => s.conf).filter(Number.isFinite)), rttMedian: med(S.map(s => s.rtt)) };
}

// Thins the ~10 Hz log to keyframes like the ones mapping writes (about one a second, more in turns), so the
// rest of the pipeline (gyro sync, drift correction, viewer keyframes) works unchanged. Only localised samples.
//   a new keyframe when 1 s has passed, or the robot moved 0.5 m, or turned 10 deg since the last one.
export function keyframesFromLog(samples, { maxDt = 1.0, dist = 0.5, turn = 10 } = {}) {
  const ok = samples.filter(s => s.loc === 0 || s.loc === undefined || s.loc === null);
  const K = [];
  for (const s of ok) {
    const k = K.at(-1);
    if (!k) { K.push(s); continue; }
    let dy = Math.abs(s.yaw - k.yaw) % 360; if (dy > 180) dy = 360 - dy;
    if (s.edge || s.t - k.t >= maxDt - 1e-6 || Math.hypot(s.x - k.x, s.y - k.y) >= dist || dy >= turn) K.push(s);
  }
  if (ok.length && K.at(-1) !== ok.at(-1)) K.push(ok.at(-1));
  return K.map(s => ({ t: s.t, x: s.x, y: s.y, z: s.z, yaw: s.yaw }));
}

// Navigation task changes (1007/1) as plain events: when a task point was reached (status 4) etc.
export function navEvents(log) {
  const NAMES = { 0: 'idle', 1: 'leaving the dock', 2: 'preparing', 3: 'navigating', 4: 'point reached', 5: 'docking', 255: 'paused' };
  return log.nav.map(n => ({ t: n.t, point: n.value, status: n.status, what: NAMES[n.status] ?? `state ${n.status}`, err: n.err }));
}

// After a first gyro fit (robot_t = x5_t + D, robot_t counted from poses[0]): how much of the robot's movement
// (metres + quarter turns) falls inside the video, and the keyframes inside it (1 s margin).
export function videoWindow(poses, D, videoEnd) {
  const r0 = poses[0].t, vt = p => p.t - r0 - D;
  let mv = 0, mvIn = 0;
  for (let i = 1; i < poses.length; i++) {
    const a = poses[i - 1], b = poses[i];
    let dy = Math.abs(b.yaw - a.yaw) % 360; if (dy > 180) dy = 360 - dy;
    const m = Math.hypot(b.x - a.x, b.y - a.y) + dy / 90;
    mv += m; if (vt(a) >= 0 && vt(b) <= videoEnd) mvIn += m;
  }
  return { cover: mv > 0 ? mvIn / mv : 0, kept: poses.filter(p => vt(p) >= -1 && vt(p) <= videoEnd + 1) };
}
