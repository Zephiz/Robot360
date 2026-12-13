// Robot360 robot check - "robot360 check" (the Capture Wizard's step 1 runs it). Read-only: asks the robot where it
// is (message 1007/2) for a few seconds over UDP 30000 and TCP 30001, plus the navigation task state (1007/1), and
// prints PASS / WARN / FAIL. Writes nothing. Nothing here moves the robot, changes its settings or touches its clock.
// (Until 8 Dec this was "robot360 log --check" in pose-logger.mjs. The laptop pose logger itself was removed: the
// wizard records the robot's path on the robot, lib/bag.mjs. Older sessions' pose_log.jsonl are still read, lib/poselog.mjs.)
//
//   robot360 check [--host <ip>] [--rate <hz>]
import os from 'node:os';
import { RobotClient, MSG, ROBOT_HOST, poseRecord, isPoseItems, robotTimeS, localTime } from './lib/robotproto.mjs';

const argv = process.argv.slice(2);
const opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const HOST = opt('--host') || ROBOT_HOST;
const RATE = Math.max(1, Math.min(20, Number(opt('--rate') || 10)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const deg = r => (r * 180 / Math.PI);
const fmtOff = s => { const r = Math.round(s); return r === 0 ? 'within 1 s' : `${r > 0 ? '+' : '-'}${Math.abs(r)} s`; };

async function check() {
  console.log(`Robot360 robot check (read-only)\n  robot ${HOST}, this PC ${os.hostname()}, ${localTime()} local\n`);
  const results = [];
  const tryProto = async (proto, n) => {
    const c = new RobotClient({ host: HOST, proto });
    try { await c.open(); } catch (e) { return { proto, ok: 0, n, err: e.message }; }
    const got = [], status = [];
    for (let i = 0; i < n; i++) {
      const r = await c.request(...MSG.POSE, { timeoutMs: 400, want: isPoseItems });
      if (r && r.msg) got.push(poseRecord(r)); else if (r && r.status) status.push(r.status);
      await sleep(1000 / RATE);
    }
    let nav = null; const rn = await c.request(...MSG.NAV_STATE, { timeoutMs: 600 }); if (rn && rn.msg) nav = rn.msg.items;
    const st = c.stats, lastBad = c.lastBad; c.close();
    return { proto, n, ok: got.length, got, status, nav, st, lastBad };
  };
  const show = r => {
    console.log(`  ${r.proto.toUpperCase()} ${r.proto === 'udp' ? 30000 : 30001}: ${r.ok} of ${r.n} pose requests answered${r.err ? ` - ${r.err}` : ''}`);
    if (r.status && r.status.length) console.log(`    robot said: ${JSON.stringify(r.status[0])}`);
    if (r.lastBad) console.log(`    unreadable reply: ${r.lastBad.slice(0, 200)}`);
    if (!r.ok) return;
    const rtt = r.got.map(p => p.rtt).sort((a, b) => a - b), last = r.got.at(-1);
    console.log(`    reply time: median ${rtt[rtt.length >> 1]} ms, worst ${rtt.at(-1)} ms`);
    console.log(`    pose now: x ${last.x?.toFixed(2)} m, y ${last.y?.toFixed(2)} m, heading ${deg(last.yaw ?? 0).toFixed(1)} deg; ` +
      `localisation ${last.loc === 0 ? 'OK' : last.loc === 1 ? 'LOST' : last.loc}, confidence ${last.conf}`);
    const rt = robotTimeS(last.rtime);
    if (rt) console.log(`    robot clock: ${last.rtime} = laptop ${fmtOff(rt - last.t)} (robot sends whole seconds; logged only, nothing is changed)`);
    if (r.nav) console.log(`    navigation task: point ${r.nav.Value}, state ${r.nav.Status} (0 idle, 3 navigating, 4 complete), error ${r.nav.ErrorCode}`);
  };
  const u = await tryProto('udp', 3 * RATE); results.push(u); show(u);
  const t = await tryProto('tcp', RATE); results.push(t); show(t);
  const best = results.find(r => r.ok >= r.n * 0.9) || results.find(r => r.ok > 0);
  console.log('');
  if (!best) {
    console.log('RESULT: FAIL - the robot did not answer.');
    console.log('  1. Is this computer on the robot Wi-Fi (CA9B_NO...)? Try:  ping device');
    console.log('  2. If Windows asked about Node.js and the firewall, allow it (private and public), then run the check again.');
    console.log('  3. Still nothing: send the output above in the project chat.');
    process.exitCode = 1; return;
  }
  const p = best.got.at(-1), moving = best.got.length > 1 && Math.hypot(best.got[0].x - p.x, best.got[0].y - p.y);
  const warnLoc = p.loc !== 0;
  console.log(`RESULT: ${warnLoc ? 'WARN' : 'PASS'} - ${best.proto.toUpperCase()} works (${best.ok} of ${best.n}).${best.proto === 'tcp' ? ' (UDP did not answer; TCP did.)' : ''}`);
  if (warnLoc) console.log('  The robot says its localisation is lost. Relocalise it on the map before the route run.');
  if (moving !== false) console.log(`  (moved ${moving.toFixed(2)} m during the check)`);
}

check().catch(e => { console.error(`\nERROR: ${e.message}`); process.exitCode = 1; });
