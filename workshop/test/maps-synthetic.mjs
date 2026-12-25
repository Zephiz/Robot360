// Map library + map-to-map alignment on SYNTHETIC maps (no robot, no fixtures needed; ~10 s).
// One made-up floor (walls as line segments) is drawn as two robot map folders in two different frames, as a re-map
// would give: the second map starts somewhere else and facing another way (turned 37 deg, moved), misses one room
// and has a new one. Checks: a map is saved once and never written over, a broken copy is refused, floor.json keeps
// the map in use with a backup, and the alignment finds the true turn and shift.
//   node Robot360/pipeline/test/maps-synthetic.mjs [--keep]
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync, truncateSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { saveMap, readFloor, useMap, alignMaps, acceptAlign, alignFor, checkMap, listLibrary, mapDate } from '../lib/maplib.mjs';

const TMP = mkdtempSync(join(os.tmpdir(),'robot360-maps-'));
let fails = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`); if (!ok) fails++; };

// the floor, in world metres: outer walls, rooms, a few desks so it isn't symmetric
const SEG = [
  [0, 0, 30, 0], [30, 0, 30, 18], [30, 18, 0, 18], [0, 18, 0, 0],                 // outer
  [10, 0, 10, 7], [10, 9, 10, 18], [20, 0, 20, 5], [20, 7, 20, 18],               // room walls with doors
  [0, 9, 4, 9], [6, 9, 10, 9], [20, 12, 26, 12], [28, 12, 30, 12],
  [13, 3, 16, 3], [13, 3, 13, 4], [23, 15, 25, 16.5], [2, 14, 3.5, 14], [5, 2, 5, 4.5], [15, 14, 18, 14], [18, 14, 18, 16],
];
const EXTRA = [[30, 0, 38, 0], [38, 0, 38, 10], [38, 10, 30, 10], [33, 4, 35, 4]];   // new room only in the second map
const GONE = s => s[0] < 10 && s[2] < 10 && s[1] >= 9 && s[3] >= 9;                     // top-left room not in the second map

function makeMap(dir, segs, T, { res = 0.05, poses = 40 } = {}) {
  // world -> map frame: p_map = R(T.theta) p_world + t
  const c = Math.cos(T.theta * Math.PI / 180), s = Math.sin(T.theta * Math.PI / 180), tf = ([x, y]) => [c * x - s * y + T.tx, s * x + c * y + T.ty];
  const pts = []; for (const [x1, y1, x2, y2] of segs) { const n = Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.02); for (let k = 0; k <= n; k++) pts.push(tf([x1 + (x2 - x1) * k / n, y1 + (y2 - y1) * k / n])); }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), ox = Math.min(...xs) - 1, oy = Math.min(...ys) - 1;
  const W = Math.ceil((Math.max(...xs) + 1 - ox) / res), H = Math.ceil((Math.max(...ys) + 1 - oy) / res), px = Buffer.alloc(W * H, 254);
  for (const [x, y] of pts) { const u = Math.floor((x - ox) / res), v = H - 1 - Math.floor((y - oy) / res); if (u >= 0 && v >= 0 && u < W && v < H) px[v * W + u] = 0; }
  mkdirSync(join(dir, '.sessions', 'session_0'), { recursive: true });
  writeFileSync(join(dir, 'occ_grid.pgm'), Buffer.concat([Buffer.from(`P5\n${W} ${H}\n255\n`), px]));
  writeFileSync(join(dir, 'occ_grid.yaml'), `image: occ_grid.pgm\nresolution: ${res}\norigin: [${ox}, ${oy}, 0.0]\nnegate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n`);
  const head = Buffer.from(`# .PCD v0.7\nVERSION 0.7\nFIELDS x y z intensity\nSIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH ${pts.length}\nHEIGHT 1\nVIEWPOINT 0 0 0 1 0 0 0\nPOINTS ${pts.length}\nDATA binary\n`);
  const body = Buffer.alloc(pts.length * 16); pts.forEach(([x, y], i) => { body.writeFloatLE(x, i * 16); body.writeFloatLE(y, i * 16 + 4); body.writeFloatLE(1, i * 16 + 8); });
  writeFileSync(join(dir, 'full_cloud.pcd'), Buffer.concat([head, body]));
  const P = []; for (let k = 0; k < poses; k++) { const [x, y] = tf([2 + k * 0.6, 8 + Math.sin(k / 5)]); P.push(`${1765000000 + k * 2} ${x} ${y} 0 0 0 0 1`); }
  writeFileSync(join(dir, '.sessions', 'session_0', 'poses.txt'), P.join('\n') + '\n');
}

const SRC = join(TMP, 'robot'), LIB = join(TMP, 'maps');
const OLD = join(SRC, 'test-L2-20261203-162418'), NEW = join(SRC, 'test-L2-20261209-101500');
const TRUE = { theta: 37, tx: 4.2, ty: -11.5 };              // where the second mapping run started, in the first map's frame
makeMap(OLD, SEG, { theta: 0, tx: 0, ty: 0 });
makeMap(NEW, [...SEG.filter(s => !GONE(s)), ...EXTRA], TRUE);

check('map folder name gives the robot date', mapDate('test-L2-20261209-101500') === '2026-12-09T10:15:00');
check('a complete map passes the check', checkMap(OLD).ok, JSON.stringify(checkMap(OLD).info.grid));

// save: first map of the floor is in use; saving again writes nothing; a different map with the same name is refused
const s1 = saveMap(LIB, OLD, { site: 'test', floor: 'L2', session: '2026-12-03_test' });
check('first save', s1.ok && s1.status === 'saved' && readFloor(LIB, 'test', 'L2').inUse === 'test-L2-20261203-162418', s1.out);
const s2 = saveMap(LIB, OLD, { site: 'test', floor: 'L2' });
check('saving the same map again writes nothing', s2.ok && s2.status === 'same', s2.out);
const CHG = join(TMP, 'changed', 'test-L2-20261203-162418'); cpSync(OLD, CHG, { recursive: true }); writeFileSync(join(CHG, '.sessions', 'session_0', 'poses.txt'), '1 0 0 0 0 0 0 1\n'.repeat(6));
const s3 = saveMap(LIB, CHG, { site: 'test', floor: 'L2' });
const kept = readFileSync(join(LIB, 'test', 'L2', 'test-L2-20261203-162418', '.sessions', 'session_0', 'poses.txt'), 'utf8').split('\n').length > 10;
check('a different map with the same name is never written over', !s3.ok && s3.status === 'conflict' && kept, s3.out);
const CUT = join(TMP, 'cut', 'test-L2-20261208-090000'); cpSync(OLD, CUT, { recursive: true }); truncateSync(join(CUT, 'full_cloud.pcd'), 5000);
const s4 = saveMap(LIB, CUT, { site: 'test', floor: 'L2' });
check('a cut-short point cloud is refused', !s4.ok && s4.status === 'bad' && !existsSync(join(LIB, 'test', 'L2', 'test-L2-20261208-090000')), s4.out.split('\n')[1]);

// the re-map: saved next to the old one, not in use until someone says so
const s5 = saveMap(LIB, NEW, { site: 'test', floor: 'L2', session: '2026-12-09_test' });
let F = readFloor(LIB, 'test', 'L2');
check('second map saved beside the first, first still in use', s5.ok && F.maps.length === 2 && F.inUse === 'test-L2-20261203-162418' && s5.previous === 'test-L2-20261203-162418');
const u = useMap(LIB, 'test', 'L2', 'test-L2-20261209-101500'); F = readFloor(LIB, 'test', 'L2');
check('use the new map; floor.bak.json keeps the previous floor.json', u.ok && F.inUse === 'test-L2-20261209-101500' && existsSync(join(LIB, 'test', 'L2', 'floor.bak.json')), u.out);

// a joined map brings how its walks line up with it: nobody lines them up again
const JOINED = join(SRC, 'test-L3-20261218-090000'), walk = 'test-L3-20261209-101500';
makeMap(JOINED, SEG, { theta: 0, tx: 0, ty: 0 });
writeFileSync(join(JOINED, 'recipe.json'), JSON.stringify({ sections: [{ name: 'test-L3-20261203-162418', link: { theta: 0, tx: 0, ty: 0, rms: 0 } }, { name: walk, link: { ...TRUE, rms: 0.04 } }, { name: 'made-before-links' }] }));
const s6 = saveMap(LIB, JOINED, { site: 'test', floor: 'L3' }), joined = alignFor(LIB, 'test', 'L3', walk, 'test-L3-20261203-162418');
check('a joined map lines up with its walks, and they with each other', s6.ok && joined?.theta === TRUE.theta && Math.abs(joined.tx - TRUE.tx) < 1e-9 && readFloor(LIB, 'test', 'L3').aligns.length === 2, JSON.stringify(joined));

// alignment: old map -> new map should be the true transform
const t0 = Date.now(), a = alignMaps(LIB, 'test', 'L2');
const dth = Math.abs(((a.theta - TRUE.theta + 540) % 360) - 180), dxy = Math.hypot(a.tx - TRUE.tx, a.ty - TRUE.ty);
check('alignment finds the turn and shift of the re-map', dth < 0.5 && dxy < 0.1 && !a.ambiguous,
  `found ${a.theta} deg (${a.tx}, ${a.ty}) m, true ${TRUE.theta} deg (${TRUE.tx}, ${TRUE.ty}); ${Math.round(a.inliers * 100)}% walls on walls, ${a.verdict}, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
check('overlay picture written', existsSync(a.pictureFile), a.pictureFile);
check('not used until accepted', alignFor(LIB, 'test', 'L2', a.from, a.to) === null);
acceptAlign(LIB, 'test', 'L2', a.from, a.to);
const fwd = alignFor(LIB, 'test', 'L2', a.from, a.to), inv = alignFor(LIB, 'test', 'L2', a.to, a.from);
const c = Math.cos(fwd.theta * Math.PI / 180), s = Math.sin(fwd.theta * Math.PI / 180), p = [12, 5], q = [c * p[0] - s * p[1] + fwd.tx, s * p[0] + c * p[1] + fwd.ty];
const ci = Math.cos(inv.theta * Math.PI / 180), si = Math.sin(inv.theta * Math.PI / 180), back = [ci * q[0] - si * q[1] + inv.tx, si * q[0] + ci * q[1] + inv.ty];
check('accepted alignment works both ways', Math.hypot(back[0] - p[0], back[1] - p[1]) < 1e-6);
check('library lists the floor', listLibrary(LIB).some(f => f.site === 'test' && f.floor === 'L2' && f.maps.length === 2));

console.log(fails ? `${fails} check(s) failed` : 'all map library checks passed');
if (!process.argv.includes('--keep')) rmSync(TMP, { recursive: true, force: true }); else console.log('kept: ' + TMP);
process.exitCode = fails ? 1 : 0;
