// Robot map folder (DEEP Robotics M20 "dr map" output): occupancy grid, keyframe poses, lidar cloud.
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { saveImage } from './util.mjs';

// The folder that holds occ_grid.yaml: p itself, or one or two levels below it (newest if several).
export function findMapDir(p) {
  if (!p || !existsSync(p)) return null;
  if (existsSync(join(p, 'occ_grid.yaml'))) return p;
  const hits = [];
  const kids = q => { try { return readdirSync(q, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => join(q, d.name)); } catch { return []; } };
  for (const a of kids(p)) { if (existsSync(join(a, 'occ_grid.yaml'))) hits.push(a); else for (const b of kids(a)) if (existsSync(join(b, 'occ_grid.yaml'))) hits.push(b); }
  hits.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return hits[0] || null;
}

function posesFiles(dir) {
  const s = join(dir, '.sessions'); if (!existsSync(s)) return [];
  return readdirSync(s).sort().map(d => join(s, d, 'poses.txt')).filter(f => existsSync(f));
}

export function readPgm(file) {
  const buf = readFileSync(file); let pos = 0; const tok = [];
  const ws = c => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;
  while (tok.length < 4) {
    while (pos < buf.length && ws(buf[pos])) pos++;
    if (buf[pos] === 0x23) { while (pos < buf.length && buf[pos] !== 0x0a) pos++; continue; }
    let s = ''; while (pos < buf.length && !ws(buf[pos])) s += String.fromCharCode(buf[pos++]);
    tok.push(s);
  }
  pos++;
  if (tok[0] !== 'P5' || +tok[3] > 255) throw new Error(`${file}: expected an 8-bit binary PGM`);
  return { W: +tok[1], H: +tok[2], px: buf.subarray(pos, pos + (+tok[1]) * (+tok[2])) };
}

// needPoses = false: a route run with a pose log; the map's own mapping path (poses.txt) is then only kept for reference.
export function readMap(dir, { needPoses = true } = {}) {
  const yaml = readFileSync(join(dir, 'occ_grid.yaml'), 'utf8');
  const res = Number(/resolution:\s*([\d.eE+-]+)/.exec(yaml)[1]);
  const [ox, oy] = /origin:\s*\[([^\]]+)\]/.exec(yaml)[1].split(',').map(Number);
  const img = ((/image:\s*["']?([^"'\r\n]+)/.exec(yaml) || [])[1] || '').trim();
  const pgm = img && existsSync(join(dir, img)) ? join(dir, img) : join(dir, 'occ_grid.pgm');
  const { W, H, px } = readPgm(pgm);
  const pf = posesFiles(dir);
  const cloud = existsSync(join(dir, 'full_cloud.pcd')) ? join(dir, 'full_cloud.pcd') : null;
  if (!pf.length && !needPoses) return { dir, res, origin: [ox, oy], W, H, px, pgm, posesFile: null, extraSessions: 0, poses: [], cloud };
  if (!pf.length) throw new Error(`No .sessions/*/poses.txt in ${dir}. Copy the whole map folder from the robot (including the hidden .sessions folder), or for a route run on an existing map record the run with the Capture Wizard (it records the path on the robot).`);
  const poses = readFileSync(pf[0], 'utf8').trim().split(/\r?\n/).map(l => l.trim().split(/\s+/).map(Number))
    .filter(p => p.length >= 8 && p.every(Number.isFinite))
    .map(p => ({ t: p[0], x: p[1], y: p[2], z: p[3], yaw: Math.atan2(2 * (p[7] * p[6] + p[4] * p[5]), 1 - 2 * (p[5] * p[5] + p[6] * p[6])) * 180 / Math.PI }));
  if (poses.length < 5 && needPoses) throw new Error(`${pf[0]} has only ${poses.length} poses - was mapping stopped too early?`);
  return { dir, res, origin: [ox, oy], W, H, px, pgm, posesFile: pf[0], extraSessions: pf.length - 1, poses, cloud };
}

// Share of keyframes that sit on free cells of the occupancy grid (a quick "same map frame" check).
export function pathOnMap(map) {
  let inside = 0, free = 0;
  for (const p of map.poses) {
    const u = Math.floor((p.x - map.origin[0]) / map.res), v = map.H - 1 - Math.floor((p.y - map.origin[1]) / map.res);
    if (u < 0 || v < 0 || u >= map.W || v >= map.H) continue; inside++;
    let ok = false; for (let dv = -2; dv <= 2; dv++) for (let du = -2; du <= 2; du++) { const uu = u + du, vv = v + dv; if (uu >= 0 && vv >= 0 && uu < map.W && vv < map.H && map.px[vv * map.W + uu] >= 250) ok = true; }
    if (ok) free++;
  }
  return { inside: inside / map.poses.length, free: free / map.poses.length };
}

// Keyframe path drawn on the occupancy grid (green = start, orange = end, ticks = heading).
export function drawPath(map, out, S = 3) {
  const { W, H, px, res } = map, [ox, oy] = map.origin, OW = W * S, OH = H * S, img = Buffer.alloc(OW * OH * 3);
  for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) { const v = px[Math.floor(y / S) * W + Math.floor(x / S)], i = (y * OW + x) * 3; img[i] = img[i + 1] = img[i + 2] = v; }
  const toPix = (x, y) => [((x - ox) / res) * S, (H - (y - oy) / res) * S];
  const dot = (cx, cy, r, [R, G, B]) => {
    for (let y = Math.floor(cy - r); y <= cy + r; y++) for (let x = Math.floor(cx - r); x <= cx + r; x++) {
      if (x < 0 || y < 0 || x >= OW || y >= OH || (x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
      const i = (y * OW + x) * 3; img[i] = R; img[i + 1] = G; img[i + 2] = B;
    }
  };
  const P = map.poses;
  for (let k = 1; k < P.length; k++) {
    const [ax, ay] = toPix(P[k - 1].x, P[k - 1].y), [bx, by] = toPix(P[k].x, P[k].y), n = Math.ceil(Math.hypot(bx - ax, by - ay));
    for (let j = 0; j <= n; j++) dot(ax + (bx - ax) * j / Math.max(1, n), ay + (by - ay) * j / Math.max(1, n), 1.2, [220, 40, 40]);
  }
  for (const p of P) { const [cx, cy] = toPix(p.x, p.y), a = p.yaw * Math.PI / 180; dot(cx, cy, 2.5, [30, 90, 220]); for (let j = 0; j < 9; j++) dot(cx + Math.cos(a) * j, cy - Math.sin(a) * j, 0.8, [30, 90, 220]); }
  const [sx, sy] = toPix(P[0].x, P[0].y); dot(sx, sy, 5, [20, 170, 60]);
  const [ex, ey] = toPix(P.at(-1).x, P.at(-1).y); dot(ex, ey, 3.5, [240, 160, 0]);
  saveImage(out, OW, OH, img, 3);
}
