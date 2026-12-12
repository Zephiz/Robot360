// Edge alignment (lib/edgealign.mjs) on a rendered room, no fixtures: a 10 x 7 x 2.6 m box with every wall, the floor
// and the ceiling a different shade, drawn as a 2048 x 1024 360 picture with a known heading error. The edge match must
// find that error (any size up to 4 deg, either way), call a blank picture unclear, and the per-run summary must
// report what was applied.
// usage: node test/edgealign-synthetic.mjs      Exit code 0 = all PASS, 1 = a FAIL.
import { edgeYaw, edgeAlignSummary, EDGE_MIN_SHARP } from '../lib/edgealign.mjs';
import { smoothYaw } from '../lib/calib.mjs';

const results = [];
function check(what, value, ok) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what.padEnd(34)} ${value}`); }
const D2R = Math.PI / 180, W = 2048, H = 1024, X = 10, Y = 7, Z = 2.6;
let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

// lon = F - azimuth, the viewer's convention (notes.js camAt)
function render(cam) {
  const g = Buffer.alloc(W * H);
  for (let v = 0; v < H; v++) {
    const el = (90 - (v + 0.5) * 180 / H) * D2R, ce = Math.cos(el), dz = Math.sin(el);
    for (let u = 0; u < W; u++) {
      const az = (cam.F - ((u + 0.5) * 360 / W - 180)) * D2R, dx = ce * Math.cos(az), dy = ce * Math.sin(az);
      let t = Infinity, shade = 0;
      const hit = (tt, s) => { if (tt > 0 && tt < t) { t = tt; shade = s; } };
      if (dx < 0) hit(-cam.x / dx, 90); else if (dx > 0) hit((X - cam.x) / dx, 150);
      if (dy < 0) hit(-cam.y / dy, 120); else if (dy > 0) hit((Y - cam.y) / dy, 180);
      if (dz < 0) hit(-cam.z / dz, 60); else if (dz > 0) hit((Z - cam.z) / dz, 220);
      g[v * W + u] = Math.max(0, Math.min(255, Math.round(shade + (rnd() - 0.5) * 24)));
    }
  }
  return g;
}
const corners = [[0, 0], [X, 0], [X, Y], [0, Y]], lines = [];
for (let i = 0; i < 4; i++) {
  const a = corners[i], b = corners[(i + 1) % 4];
  lines.push({ kind: 'corner', a: [...a, 0], b: [...a, Z] }, { kind: 'floor', a: [...a, 0], b: [...b, 0] }, { kind: 'ceiling', a: [...a, Z], b: [...b, Z] });
}
const pts = [];
for (let i = 0; i < 4; i++) { const a = corners[i], b = corners[(i + 1) % 4], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (let s = 0; s <= L; s += 0.05) for (let z = 0; z <= Z; z += 0.05) pts.push(a[0] + (b[0] - a[0]) * s / L, a[1] + (b[1] - a[1]) * s / L, z); }
const cloud = Float32Array.from(pts);

// frames: true heading F, the track thinks F - err; the match must say "add err"
const cases = [{ x: 3, y: 2.5, F: 20, err: 1.3 }, { x: 6.5, y: 4, F: -75, err: -2.2 }, { x: 2, y: 5, F: 160, err: 0.4 }, { x: 8, y: 1.8, F: 95, err: 3.6 }];
const frames = cases.map((c, i) => ({ f: i * 15, gray: render({ x: c.x, y: c.y, z: 1.2, F: c.F }), cam: { x: c.x, y: c.y, z: 1.2, F: c.F - c.err } }));
const res = edgeYaw({ lines, cloud, frames, W, H, maxDeg: 4 });
for (const [i, r] of res.entries()) {
  const e = r.deg - cases[i].err;
  check(`heading error ${cases[i].err >= 0 ? '+' : ''}${cases[i].err} deg found`, `${r.deg.toFixed(3)} deg (off by ${e.toFixed(3)}), match ${r.sharp.toFixed(2)}x the mean, ${r.edges} edge points`,
    Math.abs(e) < 0.1 && r.sharp >= EDGE_MIN_SHARP && !r.atEdge);
}
const blank = Buffer.alloc(W * H); for (let i = 0; i < blank.length; i++) blank[i] = 128 + Math.round((rnd() - 0.5) * 24);
const [b] = edgeYaw({ lines, cloud, frames: [{ f: 0, gray: blank, cam: frames[0].cam }], W, H, maxDeg: 4 });
check('blank picture is not a match', `${b.sharp.toFixed(3)}x the mean (needs ${EDGE_MIN_SHARP})`, b.sharp < EDGE_MIN_SHARP);

// a steady 1.3 deg error on a whole run: smoothYaw + summary report it
const run = [0, 15, 30, 45].map(f => ({ ...res[0], f }));
const sm = smoothYaw(run, 60, 30, { minSharp: EDGE_MIN_SHARP }), sum = edgeAlignSummary(sm.corr, run, sm.used);
check('run summary', sum.text, Math.abs(sum.median - res[0].deg) < 0.01 && sum.used === 4);

const bad = results.filter(r => !r).length;
console.log(`\n${bad ? `${bad} of ${results.length} checks FAILED` : `all ${results.length} checks passed`}`);
process.exit(bad ? 1 : 0);
