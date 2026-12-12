// Snap to edges: the edge finder (viewer-template/edges-core.js via lib/edges.mjs) on a SYNTHETIC lidar map made from
// nothing, with known corners, doors and openings. No fixtures, no browser, about a second.
//   node test/edges-synthetic.mjs
// The map: a 10 x 7 x 2.6 m room (walls, floor, ceiling) on the web cloud's 3 cm grid. In the south wall a 0.90 m door
// (head 2.10 m: wall above it) and a 1.80 m double door (head 2.10 m); in the north wall a 1.20 m opening to the ceiling;
// a 1.2 x 0.8 x 0.9 m crate on the floor. Checks the corners, the doors' widths and heads, the opening, the crate's top
// edges, that nothing is found in the middle of a plain wall, and data/edges.json's form.
import { findEdges, edgesDoc } from '../lib/edges.mjs';

let fails = 0, n = 0; const check = (name, ok, detail = '') => { n++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(58)} ${detail}`); if (!ok) fails++; };
const G = 0.03, FZ = 0, CZ = 2.6, pts = [];
const cm = v => Math.round(v * 100) / 100;
const add = (x, y, z) => pts.push(cm(x), cm(y), cm(z));
// a vertical wall from (x0, y0) to (x1, y1), with holes [{ s0, s1, top }] along it (s in m from (x0, y0); wall above top)
function wall(x0, y0, x1, y1, holes = [], z0 = FZ, z1 = CZ) {
  const L = Math.hypot(x1 - x0, y1 - y0), ux = (x1 - x0) / L, uy = (y1 - y0) / L;
  for (let i = 0; i * G <= L + 1e-9; i++) for (let j = 0; z0 + j * G <= z1 + 1e-9; j++) {
    const s = cm(i * G), z = cm(z0 + j * G);
    if (holes.some(h => s > h.s0 + 1e-9 && s < h.s1 - 1e-9 && z < h.top)) continue;
    add(x0 + ux * s, y0 + uy * s, z);
  }
}
const W = 10, D = 7;
const DOOR = { s0: 2.0, s1: 2.9, top: 2.1 }, DOUBLE = { s0: 5.5, s1: 7.3, top: 2.1 }, OPEN = { s0: 3.0, s1: 4.2, top: 9 };
wall(0, 0, W, 0, [DOOR, DOUBLE]);            // south
wall(W, D, 0, D, [OPEN]);                    // north, from the east end: the opening is x 7.0 .. 5.8 -> 5.8 .. 7.0
wall(0, D, 0, 0); wall(W, 0, W, D);          // west, east
for (let x = 0; x <= W; x += G) for (let y = 0; y <= D; y += G) { add(x, y, FZ); add(x, y, CZ); }
// crate 1.2 x 0.8 x 0.9 at x 6.0-7.2, y 3.0-3.8
wall(6.0, 3.0, 7.2, 3.0, [], FZ, 0.9); wall(7.2, 3.0, 7.2, 3.8, [], FZ, 0.9); wall(7.2, 3.8, 6.0, 3.8, [], FZ, 0.9); wall(6.0, 3.8, 6.0, 3.0, [], FZ, 0.9);
for (let x = 6.0; x <= 7.2 + 1e-9; x += G) for (let y = 3.0; y <= 3.8 + 1e-9; y += G) add(x, y, 0.9);
const cloud = new Int16Array(pts.length); for (let i = 0; i < pts.length; i++) cloud[i] = Math.round(pts[i] * 100);

const res = findEdges(cloud, { floorZ: FZ, ceilZ: CZ }), doc = edgesDoc(res, { floorZ: FZ, ceilZ: CZ });
console.log(`synthetic map: ${cloud.length / 3} points; ${doc.walls} walls, ${doc.corners} corners, ${doc.openings.length} openings, ${doc.lines.length} lines in ${doc.ms} ms\n`);
const near = (p, q, tol) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol;
const corners = doc.lines.filter(l => l.kind === 'corner');
const roomC = [[0, 0], [W, 0], [W, D], [0, D]], crateC = [[6, 3], [7.2, 3], [7.2, 3.8], [6, 3.8]];
check('room corners within 1 cm', roomC.every(c => corners.some(l => near(l.a, c, 0.01))), roomC.map(c => corners.some(l => near(l.a, c, 0.01)) ? 'ok' : 'missing').join(' '));
check('crate corners within 1 cm, floor to its top (0.90 m)', crateC.every(c => corners.some(l => near(l.a, c, 0.01) && Math.abs(l.b[2] - 0.9) <= 0.03)));
check('crate top edges at 0.90 m', doc.lines.filter(l => l.kind === 'top' && Math.abs(l.a[2] - 0.9) <= 0.03).length === 4);
const op = (x0, x1, y) => doc.openings.find(o => near([Math.min(o.a[0], o.b[0]), y], [x0, y], 0.05) && near([Math.max(o.a[0], o.b[0]), y], [x1, y], 0.05) && Math.abs(o.a[1] - y) < 0.05);
for (const [name, x0, x1, y, width, head, lintel] of [['door 0.90 m, head 2.10 m', 2.0, 2.9, 0, 0.9, 2.1, true], ['double door 1.80 m, head 2.10 m', 5.5, 7.3, 0, 1.8, 2.1, true], ['opening 1.20 m to the ceiling', 5.8, 7.0, D, 1.2, CZ, false]]) {
  const o = op(x0, x1, y);
  check(`${name}: width within 3 cm`, o && Math.abs(o.width - width) <= 0.03, o ? `width ${o.width} m (true ${width})` : 'not found');
  check(`${name}: head ${lintel ? 'within 3 cm' : 'at the ceiling'}`, o && o.lintel === lintel && Math.abs(o.head - head) <= 0.03, o ? `head ${o.head} m, ${o.lintel ? 'wall above' : 'no wall above'}` : 'not found');
  const jambs = o ? doc.lines.filter(l => l.kind === 'jamb' && l.open === o.id) : [];
  check(`${name}: two sides, floor to head`, jambs.length === 2 && jambs.every(l => l.a[2] === FZ && Math.abs(l.b[2] - head) <= 0.03), `${jambs.length} sides`);
}
check('exactly 3 openings (none in a plain wall)', doc.openings.length === 3, doc.openings.map(o => `${o.width} m`).join(', '));
check('no loose wall ends (every end is a corner or a door side)', !doc.lines.some(l => l.kind === 'end'), doc.lines.filter(l => l.kind === 'end').map(l => l.a.slice(0, 2).join(',')).join(' '));
check('edges.json: version, floor / ceiling, lines with kind a b sd', doc.version >= 2 && doc.floorZ === FZ && doc.lines.every(l => l.kind && l.a.length === 3 && l.b.length === 3 && l.sd >= 0));
console.log(`\n${fails ? `${fails} of ${n} checks FAILED` : `all ${n} checks passed`}`);
process.exit(fails ? 1 : 0);
