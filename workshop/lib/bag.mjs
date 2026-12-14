// The robot's own recording of a run (ros2 bag on the NOS, started from the capture wizard): robot\<session>\*.db3
// in a session. Read only. Gives the same samples as a laptop pose log (lib/poselog.mjs), so the rest of the pipeline
// works unchanged.
//   /ODOM (nav_msgs/Odometry) is the localised pose in the map frame: frame_id "map", and it equals /tf map->base_link
//   (checked on example_aisle). If /ODOM is empty, /tf map->base_link is used instead.
//   Times are the message header stamps (robot clock, seconds). The robot reports no localisation flag we can read
//   (drdds/msg/LocationStatus has no published layout), so samples carry loc = undefined ("not reported").
//   Reading needs node:sqlite: built in from Node 22.13 / 23.4. On Node 22.5-22.12 and 23.0-23.3 it is there behind
//   --experimental-sqlite, so the read runs in a child node with that flag (the capture laptop has 22.9 and
//   Process stopped at "Reading the robot map" although the map was there).
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const R2D = 180 / Math.PI;

export function findBags(dir) {
  if (!dir || !existsSync(dir)) return [];
  const out = [];
  const walk = (q, depth) => { for (const e of readdirSync(q, { withFileTypes: true })) {
    const p = join(q, e.name);
    if (e.isDirectory() && depth < 1) walk(p, depth + 1); else if (e.isFile() && /\.db3$/i.test(e.name) && statSync(p).size > 0) out.push(p);
  } };
  walk(dir, 0); return out.sort();
}

// CDR reader (little endian; alignment counted from after the 4-byte encapsulation header).
class Cdr {
  constructor(b) { this.b = b; this.o = 4; }
  al(n) { const r = (this.o - 4) % n; if (r) this.o += n - r; }
  u32() { this.al(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { this.al(4); const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  f64() { this.al(8); const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  str() { const n = this.u32(), s = this.b.toString('utf8', this.o, this.o + Math.max(0, n - 1)); this.o += n; return s; }
  header() { const sec = this.i32(), ns = this.u32(); if(ns>=1e9)throw new Error('Invalid ROS timestamp'); return { t: sec + ns / 1e9, frame: this.str() }; }
  pose() { const p = [this.f64(), this.f64(), this.f64()], [x, y, z, w] = [this.f64(), this.f64(), this.f64(), this.f64()];
    if(!p.every(Number.isFinite)||!(Math.abs(Math.hypot(x,y,z,w)-1)<0.05)) throw new Error('Invalid odometry pose');
    return { x: p[0], y: p[1], z: p[2], yaw: Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)) * R2D }; }
}

async function loadSqlite() { try { return await import('node:sqlite'); } catch { return null; } }
// node:sqlite behind --experimental-sqlite (Node 22.5-22.12, 23.0-23.3)
function flagged() { const [a, b] = process.versions.node.split('.').map(Number); return (a === 22 && b >= 5) || a === 23; }
const NEED = () => `Reading the robot's path recording (robot\\<session>\\*.db3) needs Node.js 22.13 or newer; this computer has ${process.version}. The map itself is fine. Update Node: winget upgrade OpenJS.NodeJS.LTS (or install the LTS from nodejs.org), then press Process again.`;

// how this Node reads the on-board recording: 'built-in', 'flag' (child node with --experimental-sqlite) or null (can't)
export async function sqliteSupport() { return (await loadSqlite()) ? 'built-in' : flagged() ? 'flag' : null; }

// the same read in a child node with --experimental-sqlite; the result comes back as JSON on stdout
function readInChild(file) {
  if (!flagged()) throw new Error(NEED());
  const r = spawnSync(process.execPath, ['--experimental-sqlite', '--no-warnings', fileURLToPath(import.meta.url), '--read', file],
    { encoding: 'utf8', maxBuffer: 1 << 30, windowsHide: true });
  if (r.status !== 0) throw new Error(`${NEED()}\n(reading it with --experimental-sqlite failed too: ${(r.stderr || r.error?.message || '').trim().split(/\r?\n/).pop()})`);
  return JSON.parse(r.stdout);
}

// StatementSync.iterate() was added in Node 22.13; Node 22.5-22.12 only has .all().
export const queryRows = (stmt, ...params) => typeof stmt.iterate === 'function' ? stmt.iterate(...params) : stmt.all(...params);

// { files, samples: [{ t, x, y, z, yaw (deg), loc: undefined }], nav: [], headers, footers, bad, source, planner }
export async function readBagPoses(file) {
  const sqlite = await loadSqlite();
  if (!sqlite) return readInChild(file);
  // readOnly is only known from 22.12; older ones ignore it (the file is only read here either way)
  const db = new sqlite.DatabaseSync(file, { readOnly: true });
  try {
    const topic = name => db.prepare('SELECT id FROM topics WHERE name = ?').get(name)?.id;
    const rows = id => id === undefined ? [] : queryRows(db.prepare('SELECT data FROM messages WHERE topic_id = ? ORDER BY timestamp'), id);
    const samples = []; let bad = 0, source = '/ODOM';
    for (const r of rows(topic('/ODOM'))) {
      try { const d = new Cdr(Buffer.from(r.data)), h = d.header(); d.str();
        if (h.frame !== 'map') { bad++; continue; }
        samples.push({ t: h.t, ...d.pose(), loc: undefined });
      } catch { bad++; }
    }
    if (!samples.length) {
      source = '/tf map->base_link';
      for (const r of rows(topic('/tf'))) {
        try { const d = new Cdr(Buffer.from(r.data)), n = d.u32();
          for (let k = 0; k < n; k++) { const h = d.header(), child = d.str(), p = d.pose(); if (h.frame === 'map' && child === 'base_link') samples.push({ t: h.t, ...p, loc: undefined }); }
        } catch { bad++; }
      }
    }
    samples.sort((a, b) => a.t - b.t);
    // /local_path (nav_msgs/Path) is the robot's planner path. It is published only while the robot navigates its
    // route: it ran from departure until the last route point,
    // and was silent while the robot was driven back afterwards. Its first and last header stamps (robot clock) give
    // the route's start and end when the wizard's navigation log (robot\navstate.jsonl) is missing.
    let planner = null;
    const lp = topic('/local_path');
    if (lp !== undefined) {
      let first = null, last = null, n = 0;
      for (const r of rows(lp)) { try { const t = new Cdr(Buffer.from(r.data)).header().t; if (first === null) first = t; last = t; n++; } catch { /* skip */ } }
      if (n >= 10 && last > first) planner = { start: first, end: last, n };
    }
    return { files: [file], samples, nav: [], headers: [], footers: [], bad, source, planner };
  } finally { db.close(); }
}

// node bag.mjs --read <file>: what readInChild runs
if (process.argv[2] === '--read' && process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const sqlite = await loadSqlite();
  if (!sqlite) { process.stderr.write(`node:sqlite not available in ${process.version}\n`); process.exit(3); }
  process.stdout.write(JSON.stringify(await readBagPoses(process.argv[3])));
}
