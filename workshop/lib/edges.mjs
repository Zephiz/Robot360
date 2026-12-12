// Structural edges for the ruler's Snap to edges (corners, wall-floor / ceiling lines, wall ends, door and opening
// frames, top edges), found in the viewer's web cloud with the same code the viewer uses (viewer-template/edges-core.js)
// and written to data/edges.json at processing time, so the viewer doesn't have to work them out on every visit.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const CORE = readFileSync(new URL('../viewer-template/edges-core.js', import.meta.url), 'utf8');
let core = null;
const getCore = () => { if (!core) { const ctx = {}; vm.createContext(ctx); vm.runInContext(CORE, ctx, { filename: 'edges-core.js' }); core = ctx.R360Edges; } return core; };

// cloud: the web cloud as written to data/cloud.bin (Int16Array of x, y, z in cm) or a Float32Array in metres
export function findEdges(cloud, { floorZ, ceilZ }) {
  let P = cloud;
  if (cloud instanceof Int16Array) { P = new Float32Array(cloud.length); for (let i = 0; i < cloud.length; i++) P[i] = cloud[i] / 100; }
  return getCore().build(P, { floorZ, ceilZ });
}
// what data/edges.json holds: millimetres are plenty
export function edgesDoc(res, { floorZ, ceilZ }) {
  const r = v => Math.round(v * 1000) / 1000, p = a => a.map(r);
  return {
    version: getCore().version, floorZ, ceilZ, made: new Date().toISOString(), ms: res.ms,
    walls: res.walls.length, corners: res.corners,
    openings: res.openings.map(o => ({ id: o.id, a: p(o.a), b: p(o.b), width: r(o.width), head: r(o.head), lintel: o.lintel })),
    lines: res.lines.map(l => ({ kind: l.kind, a: p(l.a), b: p(l.b), sd: r(l.sd), ...(l.open ? { open: l.open } : {}) })),
  };
}
export function readCloudBin(file) { const b = readFileSync(file); return new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1); }
