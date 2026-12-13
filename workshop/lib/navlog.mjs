// Navigation-state log for a route run (project notes, phase 0; ). READ-ONLY: asks
// the robot for its navigation task state (1007/1) twice a second and its pose (1007/2) once a second, over the same
// UDP link as the robot check, and writes what it hears to <session>\robot\navstate.jsonl. It answers what the plan
// can't know from the vendor guide: does a route started from the controller show in 1007/1, how the points are
// numbered, how long the robot waits at a stop, what the end of a route and an interruption look like.
// Nothing here moves the robot, changes its settings or touches its clock. The laptop must be on the robot Wi-Fi, so
// a walk out of range leaves a gap (logged as "no answer").
//
// Lines (JSON, one per line; t = laptop clock, s since 1970; rt = the robot's own Time field, as sent):
//   {"ev":"start", host, rate}                         when logging starts
//   {"ev":"nav", t, rt, point, status, statusName, error, errorName}   whenever point / status / error changes
//   {"ev":"pose", t, x, y, yaw, loc}                   once a second
//   {"ev":"gap", t} ... {"ev":"back", t, gapS}         no answer for 3 s, and when answers come back
//   {"ev":"stop", t, polls, answered}                  when logging stops
//
//   import { startNavLog } from './navlog.mjs';  const log = await startNavLog(file);  ...  await log.stop();
//   node lib/navlog.mjs <file.jsonl> [--host 127.0.0.1] [--port 30000] [--seconds N]
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RobotClient, MSG, ROBOT_HOST, nowS, poseRecord, isPoseItems } from './robotproto.mjs';

export const NAV_STATUS = { 0: 'idle', 1: 'leaving the charging dock', 2: 'preparing', 3: 'navigating', 4: 'navigation complete', 5: 'entering the charging dock', 255: 'paused' };
// Development guide V1.3.1 section 1.4.6 (with 1.4.7's wording where it is clearer)
export const NAV_ERROR = {
  0x0000: 'none', 0x2300: 'point reached', 0x2302: 'cancelled', 0x8605: 'move to point timeout',
  0xA301: 'abnormal motion state (soft stop or fall)', 0xA302: 'battery below 20%', 0xA303: 'motor overtemperature',
  0xA305: 'lidar error', 0xA312: 'navigation module communication abnormal', 0xA313: 'localisation lost (over 30 s)',
  0xA314: 'terrain map error', 0xA327: 'gait switch failed', 0xA328: 'not in navigation mode', 0xA341: 'a task is already running',
  0xA343: 'failed to leave the charging dock', 0xA344: 'auto-charging abnormal', 0xA345: 'auto-charging failed', 0xA349: 'map switch failed',
  0xA34B: 'stopped at an obstacle', 0xA34C: 'local planning failed', 0xA34D: 'continuous navigation speed not updated',
  0xA34E: 'task refused during auto-charging', 0xA400: 'target not sent to local navigation', 0xA401: 'target not sent to global navigation',
  0xA402: 'local navigation cancel failed', 0xA403: 'global navigation cancel failed', 0xA404: 'navigation parameter setting failed',
  0xA405: 'local navigation restarted', 0xA406: 'local navigation: no obstacle map', 0xA407: 'local navigation: no localisation',
  0xA408: 'global navigation restarted', 0xA409: 'global navigation: no grid map', 0xA40A: 'global navigation: no localisation',
  0xA40B: 'global planning failed', 0xA40C: 'target point in an obstacle', 0xA40D: 'localisation module restarted',
  0xA40E: 'localisation sensor error', 0xA40F: 'odometry publish time error',
};
const num = v => { if (v === undefined || v === null || v === '') return null; const n = typeof v === 'string' && /^0x/i.test(v) ? parseInt(v, 16) : Number(v); return Number.isFinite(n) ? n : null; };
const hex = n => n === null ? null : '0x' + n.toString(16).toUpperCase().padStart(4, '0');
export const isNavItems = it => it && 'Status' in it && !('ErrorMessage' in it);

// One line of text for the wizard: "point 3, navigating" / "point 7, navigation complete (point reached)"
export function navText(s) {
  if (!s) return 'telemetry unavailable or stale';
  return `point ${s.point ?? '?'}, ${s.statusName}${s.error ? ` (${s.errorName})` : ''}`;
}

export async function startNavLog(file, { host = ROBOT_HOST, port = undefined, rateHz = 2, poseEvery = 1, gapS = 3 } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  let failure;
  const write = o => { try { appendFileSync(file, JSON.stringify(o) + '\n'); } catch (e) {failure=e;c.close();} };
  const c = new RobotClient({ host, proto: 'udp', port });
  await c.open();
  write({ ev: 'start', t: +nowS().toFixed(3), host, rate: rateHz });
  const st = { polls: 0, answered: 0, last: null, lastAnswer: nowS(), inGap: false, lastPose: 0, stopped: false };
  let busy = false;
  const tick = async () => {
    if (busy || st.stopped || failure) return; busy = true;
    try {
      st.polls++;
      const r = await c.request(...MSG.NAV_STATE, { timeoutMs: 400, want: isNavItems }), t = nowS();
      if (r && r.msg) {
        st.answered++; st.lastAnswer = t;
        if (st.inGap) { write({ ev: 'back', t: +t.toFixed(3), gapS: +(t - st.gapFrom).toFixed(1) }); st.inGap = false; }
        const it = r.msg.items, point = num(it.Value), status = num(it.Status), error = num(it.ErrorCode);
        const s = { point, status, statusName: NAV_STATUS[status] ?? `status ${status}`, error: error ? hex(error) : null, errorName: error ? (NAV_ERROR[error] ?? 'unknown code') : null };
        const prev = st.last;
        if (!prev || prev.point !== s.point || prev.status !== s.status || prev.error !== s.error) write({ ev: 'nav', t: +t.toFixed(3), rt: r.msg.time, ...s });
        st.last = { ...s, t };
      } else if (!st.inGap && t - st.lastAnswer >= gapS) { st.inGap = true; st.gapFrom = st.lastAnswer; write({ ev: 'gap', t: +st.lastAnswer.toFixed(3) }); }
      if (!failure && !st.stopped && !st.inGap && t - st.lastPose >= poseEvery) {
        const p = await c.request(...MSG.POSE, { timeoutMs: 400, want: isPoseItems });
        if (p && p.msg) { const q = poseRecord(p); st.lastPose = t; write({ ev: 'pose', t: q.t, x: q.x, y: q.y, yaw: q.yaw, loc: q.loc }); }
      }
    } finally { busy = false; }
  };
  const poll=()=>tick().catch(e=>{failure=e;c.close()});
  const timer = setInterval(poll, 1000 / rateHz); poll();
  return {
    file,
    state: () => failure || st.stopped || st.inGap || nowS()-st.lastAnswer >= gapS ? null : st.last,
    error:()=>failure,
    async stop() {
      if (st.stopped) return; st.stopped = true; clearInterval(timer);
      for (let i = 0; i < 20 && busy; i++) await new Promise(r => setTimeout(r, 50));
      write({ ev: 'stop', t: +nowS().toFixed(3), polls: st.polls, answered: st.answered }); c.close(); if(failure)throw failure;
    },
  };
}

// A short summary of a navstate.jsonl: points seen, stop waits, how it ended. For the wizard and the plan's phase 0.
export function summarise(file) {
  if (!existsSync(file)) return null;
  const L = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const nav = L.filter(l => l.ev === 'nav'), gaps = L.filter(l => l.ev === 'back');
  const points = [...new Set(nav.map(n => n.point).filter(p => p !== null))];
  const waits = [];     // time from "navigation complete" at a point to the next "navigating"
  for (let i = 0; i < nav.length; i++) if (nav[i].status === 4) { const n = nav.slice(i + 1).find(x => x.status === 3); if (n) waits.push({ point: nav[i].point, s: +(n.t - nav[i].t).toFixed(1) }); }
  const errors = nav.filter(n => n.error && n.error !== '0x2300').map(n => ({ t: n.t, point: n.point, error: n.error, name: n.errorName }));
  const sawNav = nav.some(n => n.status === 3);
  const lastNav = [...nav].reverse().find(n => n.status === 3), end = lastNav ? nav.find(n => n.t > lastNav.t) : null;
  return { lines: L.length, changes: nav.length, sawNavigation: sawNav, points, waits, longestWaitS: waits.length ? Math.max(...waits.map(w => w.s)) : null,
    errors, end: end ? { t: end.t, point: end.point, status: end.statusName, error: end.errorName } : null, gaps: gaps.length, longestGapS: gaps.length ? Math.max(...gaps.map(g => g.gapS)) : 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
  if (pos[0] === 'summary' && pos[1]) { console.log(JSON.stringify(summarise(resolve(pos[1])), null, 1)); process.exit(0); }
  const file = pos[0];
  if (!file) { console.log('node lib/navlog.mjs <file.jsonl> [--host 127.0.0.1] [--port 30000] [--seconds N]   |   summary <file.jsonl>'); process.exit(1); }
  const log = await startNavLog(resolve(file), { host: opt('--host') || ROBOT_HOST, port: opt('--port') ? Number(opt('--port')) : undefined });
  console.log(`logging navigation state to ${resolve(file)} (read-only; Ctrl+C to stop)`);
  let last = '';
  const show = setInterval(() => { if(log.error()){console.error('Telemetry recording failed. Check local storage.');clearInterval(show);process.exitCode=1;log.stop().catch(()=>{});return} const t = navText(log.state()); if (t !== last) { console.log(`${new Date().toLocaleTimeString('en-GB')}  ${t}`); last = t; } }, 500);
  const end = async () => { clearInterval(show); await log.stop(); console.log(JSON.stringify(summarise(resolve(file)), null, 1)); process.exit(0); };
  process.on('SIGINT', end);
  if (opt('--seconds')) setTimeout(end, Number(opt('--seconds')) * 1000);
}
