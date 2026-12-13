// Cutting a route run to the route itself (project notes phase 1): the viewer's 360 copy starts when the robot
// reaches point 1 and ends when it stops at the last point, with no margins (Hafiz, 13 Dec: "lets try first before we
// do the margins"), so the set-up and the walk to point 1 before and the walk back after are left out. Margins come
// back only if the landmark test on a real run shows the clocks drift: then set CUT_BEFORE / CUT_AFTER from what was
// measured (or correct a constant offset), not the old 1 s and 5 s. The original .insv, .lrv and the stitched export are never
// changed: only the viewer's 4K copy is made from part of the export, and everything that counts frames in the viewer
// (track, events, robot cameras, paused full-size stills) is shifted to match.
//
// Where the route starts and ends, in the robot clock (the clock of the on-board recording):
//   - from the wizard's navigation-state log (robot\navstate.jsonl, lib/navlog.mjs): point 1 reached and the last
//     "navigation complete" / error, to the millisecond (the robot's own Time field, in its time zone);
//   - else from the robot's planner path in the on-board recording (/local_path, read in lib/bag.mjs): it is
//     published only while the robot navigates, so its first and last message are the route's start and end (runs
//     from before the navigation log existed, e.g. when the robot was driven back after the route);
//   - otherwise from the movement alone: the first and last moment the robot is away from where it stood.
import { existsSync, readFileSync } from 'node:fs';

export const CUT_BEFORE = 0, CUT_AFTER = 0;   // s kept before the start and after the end: none (exact ends)

const angle = (a, b) => { let d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const away = (p, q, dist, turn) => Math.hypot(p.x - q.x, p.y - q.y) > dist || angle(p.yaw, q.yaw) > turn;
const at = (S, t) => { let i = 0; while (i + 1 < S.length && S[i + 1].t <= t) i++; return S[i]; };

// samples: [{ t (robot clock, s), x, y (m), yaw (deg) }], time order. First moment the robot is away from where it
// stood at `from` (default: the start), and last moment it is away from where it stood at `to` (default: the end).
export function moveSpan(S, { from = null, to = null, dist = 0.2, turn = 10 } = {}) {
  if (!S || S.length < 2) return null;
  const a = from === null ? S[0] : at(S, from), b = to === null ? S.at(-1) : at(S, to);
  const first = S.find(p => p.t >= a.t && away(p, a, dist, turn));
  const last = [...S].reverse().find(p => p.t <= b.t && away(p, b, dist, turn));
  return first && last && last.t > first.t ? { first: first.t, last: last.t } : null;
}

// The on-board recording's planner span (readBagPoses().planner, robot clock) in navSpan's shape, or null.
export const plannerSpan = p => p && p.end > p.start ? { start: p.start, end: p.end, endWhy: 'the robot stopped navigating', src: 'planner path in the on-board recording' } : null;

// "YYYY-MM-DD HH:MM:SS(.mmm)" (the robot's Time field: its local time, no zone) read as if it were UTC, in s.
export function wallS(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)(\.\d+)?/.exec(String(s || ''));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) / 1000 + (m[7] ? Number(m[7]) : 0) : null;
}

// The robot's time zone (s east of UTC). Each nav line has the laptop's real time `t` next to the robot's local
// `rt`; the two clocks differ by a minute or two (the robot's is never set from here), so the difference is rounded
// to the quarter hour. Logs without `t` fall back to this computer's zone (what the first version did).
export function robotZone(nav) {
  const d = nav.filter(n => Number.isFinite(n.t)).map(n => n.ws - n.t).sort((a, b) => a - b);
  if (d.length) return { offset: Math.round(d[d.length >> 1] / 900) * 900, from: 'navigation log' };
  const ws = nav[0]?.ws ?? 0;
  return { offset: -new Date(ws * 1000).getTimezoneOffset() * 60, from: 'this computer' };
}

// navstate.jsonl -> the route's start and end on the robot clock (to the millisecond), or null.
// start: the moment the robot reaches point 1, so its walk from where it was put down to point 1 is left out (team
// ). Point 1 counts as reached at the first line after "navigating to point 1" that names another point or says
// "point reached"; a route with one point starts when the robot sets off. end: the first "complete" / "idle" / error
// after the last "navigating".
export function navSpan(file) {
  if (!file || !existsSync(file)) return null;
  const nav = readFileSync(file, 'utf8').split(/\r?\n/).map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(o => o && o.ev === 'nav' && wallS(o.rt) !== null).map(o => ({ ...o, ws: wallS(o.rt) }));
  const go = nav.filter(n => n.status === 3);
  if (!go.length) return null;
  const zone = robotZone(nav);
  for (const n of nav) n.rs = n.ws - zone.offset;
  const lastGo = go.at(-1), end = nav.find(n => n.rs >= lastGo.rs && n !== lastGo && (n.status === 4 || n.status === 0 || n.error));
  const g0 = go[0], reached = nav.slice(nav.indexOf(g0) + 1).find(n => n.point !== g0.point || n.error === '0x2300' || n.status === 4);
  const p1 = reached && (!end || reached.rs < end.rs) ? reached : null;
  return {
    start: p1 ? p1.rs : g0.rs, setOff: g0.rs, startWhy: p1 ? `point ${g0.point} reached` : 'the robot sets off',
    end: end ? end.rs : null, endWhy: end ? (end.error && end.error !== '0x2300' ? end.errorName : 'last point reached') : null,
    points: [...new Set(go.map(n => n.point))], zone, exact: true,
  };
}

// The part of the run to keep, robot clock. how.start / how.end say where each end came from.
// With the navigation log (exact: robot clock to the millisecond) its times are used as they are; with the planner
// path they are sharpened with the movement; with neither, the movement alone.
export function cutWindow({ samples, nav = null, before = CUT_BEFORE, after = CUT_AFTER }) {
  if (!samples || samples.length < 2) return null;
  const t0 = samples[0].t, t1 = samples.at(-1).t, inside = t => t !== null && t !== undefined && t >= t0 - 5 && t <= t1 + 5;
  const mv = moveSpan(samples);
  if (!mv) return null;
  let start = mv.first, end = mv.last, how = { start: 'the robot starts moving', end: 'the robot stops moving' };
  const src = nav && (nav.src || 'navigation log');
  if (nav && !inside(nav.start)) how.start += ` (the ${src} times are outside the on-board recording)`;
  else if (nav && nav.exact) { start = nav.start; how.start = `the route starts: ${nav.startWhy} (${src})`; }
  else if (nav) {
    const m = moveSpan(samples, { from: nav.start - 2 });
    start = m ? Math.min(m.first, nav.start + 2) : nav.start; how.start = `the route starts (${src})`;
  }
  if (nav && nav.end !== null && inside(nav.end) && nav.end > start) {
    if (nav.exact) end = nav.end;
    else { const m = moveSpan(samples, { from: start, to: nav.end + 2 }); end = m ? Math.max(m.last, nav.end - 2) : nav.end; }
    how.end = `the route ends: ${nav.endWhy} (${src})`;
  }
  return { from: Math.max(t0, start - before), to: Math.min(t1, end + after), start, end, how };
}

// Robot-clock window -> whole export frames [c0, c1). R: robot_t of export frame 0. c0 is the frame shown at `from`
// (the last one that starts at or before it), c1 - 1 the frame shown at `to`, so both ends are inside the cut. With no
// margins R has to be right: process-session reports how far the fitted clocks move each end (QA "Cut ends").
// Returns null when the cut would keep (almost) everything.
export function cutFrames({ from, to }, { R, fps, frames, minSaved = 1 }) {
  const c0 = Math.max(0, Math.floor((from - R) * fps + 1e-6)), c1 = Math.min(frames, Math.floor((to - R) * fps + 1e-6) + 1);
  if (c1 - c0 < fps * 5) return null;
  return c0 + (frames - c1) >= minSaved * fps ? { c0, c1 } : null;
}

// ffmpeg input options that read export frames c0 .. c1-1 (put them before -i). With a re-encode the seek is frame
// exact: frames earlier than the -ss time are decoded and dropped, so the half-frame margin picks frame c0.
export const cutInputArgs = ({ c0, c1 }, fps) => ['-ss', Math.max(0, (c0 - 0.5) / fps).toFixed(6), '-t', ((c1 - c0) / fps).toFixed(6)];

// A half-frame input seek can leave a positive first timestamp. Reset it before splitting,
// otherwise the raw motion streams can acquire a duplicate first frame during rate conversion.
export const clipFilter = cut => cut ? 'trim=end_frame=' + (cut.c1-cut.c0) + ',setpts=PTS-STARTPTS,' : '';
