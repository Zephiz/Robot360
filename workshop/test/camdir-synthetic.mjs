// Camera direction steadying (lib/track.mjs steadyCameraDirection), no fixtures. Two made-up 60 s routes at 30 fps with
// two turns each:
//  - a stitch that holds the picture still in the building (the SDK stitch on the new mast): the picture's direction K
//    = fwd + heading is a slow drift plus a 0.6 deg wobble at the walking rhythm (2 Hz). It must be smoothed, the wobble
//    mostly removed, the slow drift kept, and robot-forward still turning against the heading.
//  - a stitch that turns the picture with the robot (test capture, Studio): K follows the heading, plus the same wobble.
//    It must be left exactly as it is.
// usage: node test/camdir-synthetic.mjs      Exit code 0 = all PASS, 1 = a FAIL.
import { steadyCameraDirection, unwrapDeg } from '../lib/track.mjs';
import { wrap180 } from '../lib/util.mjs';

const results = [];
function check(what, value, ok) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what.padEnd(40)} ${value}`); }
const fps = 30, N = 60 * fps;
let seed = 11; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const smoothstep = x => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
// heading (deg): 0, a 90 deg left turn at 15-19 s, a 120 deg right turn at 38-43 s; wraps through +-180 on the way
const heading = Array.from({ length: N }, (_, i) => { const t = i / fps; return wrap180(170 + 90 * smoothstep((t - 15) / 4) - 120 * smoothstep((t - 38) / 5)); });
const wob = Array.from({ length: N }, (_, i) => { const t = i / fps; return 0.6 * Math.sin(2 * Math.PI * 2 * t) + 0.25 * Math.sin(2 * Math.PI * 4 * t + 1) + (rnd() - 0.5) * 0.1; });
const drift = Array.from({ length: N }, (_, i) => 0.03 * i / fps);       // the stitch's slow drift, 1.8 deg over the run
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

// world-locked: K = 35 + drift + wobble, so fwd = K - heading
const K1 = Array.from({ length: N }, (_, i) => 35 + drift[i] + wob[i]);
const fwd1 = K1.map((k, i) => wrap180(k - heading[i]));
const a = steadyCameraDirection(fwd1, heading, fps);
const kOut = unwrapDeg(a.fwd.map((v, i) => v + heading[i]));
const err = Array.from(kOut, (k, i) => wrap180(k - (35 + drift[i])));
const inner = err.slice(fps * 3, N - fps * 3);                           // away from the ends, where a 1 s blur has half a window
check('held-still picture: smoothed', `share ${a.share.toFixed(2)}`, a.smoothed && a.share < 0.2);
check('held-still picture: wobble removed', `${rms(wob).toFixed(2)} -> ${rms(inner).toFixed(2)} deg rms`, rms(inner) < 0.15 * rms(wob));
check('held-still picture: drift kept', `mean error ${(inner.reduce((s, v) => s + v, 0) / inner.length).toFixed(3)} deg`, Math.abs(inner.reduce((s, v) => s + v, 0) / inner.length) < 0.05);
check('held-still picture: wobble reported', `${a.wobble.toFixed(2)} deg rms`, Math.abs(a.wobble - rms(wob)) < 0.1);
const turnMid = Math.round(17 * fps), dF = wrap180(a.fwd[turnMid + fps] - a.fwd[turnMid - fps]), dH = wrap180(heading[turnMid + fps] - heading[turnMid - fps]);
check('held-still picture: fwd still turns', `${dF.toFixed(1)} deg vs heading ${dH.toFixed(1)}`, Math.abs(dF + dH) < 1);

// turning picture: K = heading + 35 + wobble (the picture turns with the robot), fwd = 35 + wobble
const fwd2 = Array.from({ length: N }, (_, i) => 35 + wob[i]);
const b = steadyCameraDirection(fwd2, heading, fps);
check('turning picture: left alone', `share ${b.share.toFixed(2)}`, !b.smoothed && b.share > 0.9);
check('turning picture: fwd unchanged', `max change ${Math.max(...b.fwd.map((v, i) => Math.abs(v - fwd2[i]))).toFixed(3)} deg`, b.fwd.every((v, i) => v === fwd2[i]));

// straight route (no turns): nothing to tell the stitches apart, so K is smoothed (a straight run can't be a turning picture)
const flat = new Array(N).fill(0), c = steadyCameraDirection(K1.map(k => k), flat, fps);
check('no turns: smoothed', `share ${c.share.toFixed(2)}`, c.smoothed);

const fails = results.filter(r => !r).length;
console.log(`\n${results.length - fails}/${results.length} PASS`);
process.exit(fails ? 1 : 0);
