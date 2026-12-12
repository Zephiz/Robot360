// IFC (BIM) model -> a compact web model for the viewer's BIM compare (viewer-template/bim.js).
// web-ifc (npm, MPL-2.0) reads IFC2x3, IFC4 and IFC4x3 and triangulates every element; we keep, per element, its
// triangles, a colour per vertex, its feature edges (the lines that make a model readable), its IFC type, name,
// GlobalId and storey. Coordinates: metres, z up, IFC model frame minus a whole-metre `origin` (float32 safe for
// georeferenced models). The viewer places the model on the robot map with the per-floor alignment (align.json).
//   model.json  header, storeys, elements (t: first triangle + count, e: first edge + count), layout of model.bin
//   model.bin   Float32 positions | Uint8 RGBA colours | Uint32 triangle indices | Uint32 edge indices
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';

const EDGE_DEG = 25;        // two faces meeting at more than this angle draw a line between them
const WELD = 1e-3;          // m: vertices closer than this (inside one geometry) are the same vertex
const SKIP = new Set(['IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCVIRTUALELEMENT', 'IFCANNOTATION', 'IFCGRID']);
const HIDDEN_BY_DEFAULT = ['IfcSpace', 'IfcSite', 'IfcZone'];

async function loadWebIfc() {
  try { return await import('web-ifc'); }
  catch { throw new Error('web-ifc is not installed. In the Robot360 folder run:  npm install'); }
}

// IfcWallStandardCase etc.: web-ifc's line objects are instances of the schema classes; upper case as a fallback
const ifcType = (L, up) => L && L.constructor && /^Ifc[A-Z]/.test(L.constructor.name) ? L.constructor.name : 'Ifc' + up.replace(/^IFC/, '').toLowerCase().replace(/^./, c => c.toUpperCase());

const val = v => v == null ? null : typeof v === 'object' && 'value' in v ? v.value : v;
const refId = v => v == null ? null : typeof v === 'object' && 'value' in v ? v.value : typeof v === 'number' ? v : null;

// length unit of the project (geometry comes out in metres; storey elevations are in the file's own unit)
function lengthScale(api, W, id) {
  const PREFIX = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 1e-3, MICRO: 1e-6 };
  try {
    const ids = api.GetLineIDsWithType(id, W.IFCPROJECT); if (!ids.size()) return 1;
    const proj = api.GetLine(id, ids.get(0)), ua = api.GetLine(id, refId(proj.UnitsInContext));
    for (const u of ua.Units || []) {
      const U = api.GetLine(id, refId(u));
      if (val(U.UnitType) !== 'LENGTHUNIT') continue;
      if (U.Prefix !== undefined || val(U.Name) === 'METRE') return PREFIX[val(U.Prefix)] || 1;
      if (U.ConversionFactor) { const mwu = api.GetLine(id, refId(U.ConversionFactor)); const f = val(val(mwu.ValueComponent)) ?? 1; const su = api.GetLine(id, refId(mwu.UnitComponent)); return f * (PREFIX[val(su.Prefix)] || 1); }
    }
  } catch { }
  return 1;
}

// absolute z of an IfcLocalPlacement chain (file units): storeys are placed this way, and their Elevation is optional
function placementZ(api, id, plId) {
  // full 4x4 composition so rotated parents (site placed at an angle) still give the right height
  const mul = (A, B) => { const C = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) C[c * 4 + r] += A[k * 4 + r] * B[c * 4 + k]; return C; };
  const axis = ax => {
    const P = api.GetLine(id, refId(ax)), loc = api.GetLine(id, refId(P.Location)).Coordinates.map(val);
    const z = P.Axis ? api.GetLine(id, refId(P.Axis)).DirectionRatios.map(val) : [0, 0, 1];
    let x = P.RefDirection ? api.GetLine(id, refId(P.RefDirection)).DirectionRatios.map(val) : [1, 0, 0];
    const nz = Math.hypot(...z), Z = z.map(v => v / nz); const d = x[0] * Z[0] + x[1] * Z[1] + x[2] * Z[2]; x = x.map((v, k) => v - d * Z[k]); const nx = Math.hypot(...x); const X = x.map(v => v / nx);
    const Y = [Z[1] * X[2] - Z[2] * X[1], Z[2] * X[0] - Z[0] * X[2], Z[0] * X[1] - Z[1] * X[0]];
    return [...X, 0, ...Y, 0, ...Z, 0, loc[0] || 0, loc[1] || 0, loc[2] || 0, 1];
  };
  let M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], cur = plId, guard = 0;
  const chain = [];
  while (cur && guard++ < 50) { const L = api.GetLine(id, cur); if (!L || !L.RelativePlacement) break; chain.push(axis(L.RelativePlacement)); cur = refId(L.PlacementRelTo); }
  for (let k = chain.length - 1; k >= 0; k--) M = mul(M, chain[k]);
  return M[14];
}

export async function importIfc(file, { log = () => { } } = {}) {
  const W = await loadWebIfc();
  const api = new W.IfcAPI(); await api.Init();
  const bytes = readFileSync(file);
  const id = api.OpenModel(new Uint8Array(bytes), { COORDINATE_TO_ORIGIN: false, CIRCLE_SEGMENTS: 16 });
  const schema = api.GetModelSchema(id);
  const scale = lengthScale(api, W, id);
  let app = '';
  try { const h = api.GetHeaderLine(id, W.FILE_NAME); app = [val(h.arguments?.[5]), val(h.arguments?.[6])].filter(Boolean).join(' / '); } catch { }

  // ---- spatial structure: storeys, and which storey each element belongs to
  const storeys = [];
  const sIds = api.GetLineIDsWithType(id, W.IFCBUILDINGSTOREY);
  for (let k = 0; k < sIds.size(); k++) {
    const S = api.GetLine(id, sIds.get(k));
    let z = null; try { if (S.ObjectPlacement) z = placementZ(api, id, refId(S.ObjectPlacement)) * scale; } catch { }
    const elev = val(S.Elevation) != null ? val(S.Elevation) * scale : null;
    storeys.push({ eid: sIds.get(k), name: String(val(S.Name) || val(S.LongName) || `Storey ${k + 1}`), z: z ?? elev ?? 0, elevation: elev });
  }
  const storeyIdx = new Map(storeys.map((s, k) => [s.eid, k]));
  const container = new Map(), parent = new Map();
  const rel = (type, from, to, map) => { const ids = api.GetLineIDsWithType(id, type); for (let k = 0; k < ids.size(); k++) { const R = api.GetLine(id, ids.get(k)); const t = refId(R[to]); for (const o of R[from] || []) map.set(refId(o), t); } };
  rel(W.IFCRELCONTAINEDINSPATIALSTRUCTURE, 'RelatedElements', 'RelatingStructure', container);
  rel(W.IFCRELAGGREGATES, 'RelatedObjects', 'RelatingObject', parent);
  const storeyOf = e => { for (let g = 0, cur = e; cur && g < 20; g++) { if (storeyIdx.has(cur)) return storeyIdx.get(cur); const c = container.get(cur); if (c !== undefined && storeyIdx.has(c)) return storeyIdx.get(c); cur = c ?? parent.get(cur); } return -1; };

  // ---- geometry
  const pos = [], col = [], tri = [], edg = [], elements = [];
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  let skipped = 0;
  api.StreamAllMeshes(id, mesh => {
    const eid = mesh.expressID, typeUp = api.GetNameFromTypeCode(api.GetLineType(id, eid)) || 'IFCPRODUCT';
    if (SKIP.has(typeUp)) { skipped++; return; }
    const v0 = pos.length / 3, t0 = tri.length, e0 = edg.length;
    for (let g = 0; g < mesh.geometries.size(); g++) {
      const pg = mesh.geometries.get(g);
      if (pg.geomType !== undefined && pg.geomType !== 0) continue;   // lines / points (annotations) are not drawn
      const geo = api.GetGeometry(id, pg.geometryExpressID);
      const V = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize()), I = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize());
      const M = pg.flatTransformation, c = pg.color;
      const rgba = [c.x, c.y, c.z, c.w].map(q => Math.max(0, Math.min(255, Math.round(q * 255))));
      // weld, transform (web-ifc gives y-up: IFC (x, y, z) = (x', -z', y'))
      const weld = new Map(), remap = new Int32Array(V.length / 6);
      for (let k = 0, n = 0; k < V.length; k += 6, n++) {
        const x = V[k], y = V[k + 1], z = V[k + 2];
        const X = M[0] * x + M[4] * y + M[8] * z + M[12], Y = M[1] * x + M[5] * y + M[9] * z + M[13], Z = M[2] * x + M[6] * y + M[10] * z + M[14];
        const p = [X, -Z, Y], key = `${Math.round(p[0] / WELD)},${Math.round(p[1] / WELD)},${Math.round(p[2] / WELD)}`;
        let w = weld.get(key);
        if (w === undefined) { w = pos.length / 3; weld.set(key, w); pos.push(p[0], p[1], p[2]); col.push(...rgba); for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], p[a]); mx[a] = Math.max(mx[a], p[a]); } }
        remap[n] = w;
      }
      // triangles + feature edges (boundary edges, or faces meeting at more than EDGE_DEG)
      const edges = new Map(), cosE = Math.cos(EDGE_DEG * Math.PI / 180);
      for (let k = 0; k < I.length; k += 3) {
        const a = remap[I[k]], b = remap[I[k + 1]], d = remap[I[k + 2]];
        if (a === b || b === d || a === d) continue;
        tri.push(a, b, d);
        const P = q => [pos[3 * q], pos[3 * q + 1], pos[3 * q + 2]], A = P(a), B = P(b), D = P(d);
        const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], w = [D[0] - A[0], D[1] - A[1], D[2] - A[2]];
        const nn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], L = Math.hypot(...nn) || 1, N = nn.map(q => q / L);
        for (const [p, q] of [[a, b], [b, d], [d, a]]) { const key = p < q ? p * 4294967296 + q : q * 4294967296 + p; const e = edges.get(key); if (e) e.push(N); else edges.set(key, [N]); }
      }
      for (const [key, ns] of edges) {
        let feature = ns.length !== 2;
        if (!feature) { const [n1, n2] = ns; feature = Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) < cosE; }
        if (feature) edg.push(Math.floor(key / 4294967296), key % 4294967296);
      }
      geo.delete();
    }
    if (tri.length === t0) { pos.length = v0 * 3; col.length = v0 * 4; return; }
    let L = {}; try { L = api.GetLine(id, eid) || {}; } catch { }
    elements.push({ id: eid, guid: val(L.GlobalId) || '', type: ifcType(L, typeUp), name: String(val(L.Name) || ''), tag: val(L.Tag) || undefined,
      storey: storeyOf(eid), t: [t0 / 3, (tri.length - t0) / 3], e: [e0 / 2, (edg.length - e0) / 2] });   // first triangle / edge and how many
  });
  api.CloseModel(id);
  if (!elements.length) throw new Error(`${basename(file)}: no 3D elements found`);

  // whole metres off the model so float32 keeps millimetres even for georeferenced coordinates; z is kept as is
  const origin = [Math.round((mn[0] + mx[0]) / 2), Math.round((mn[1] + mx[1]) / 2), 0];
  const P = new Float32Array(pos.length); for (let k = 0; k < pos.length; k += 3) { P[k] = pos[k] - origin[0]; P[k + 1] = pos[k + 1] - origin[1]; P[k + 2] = pos[k + 2]; }
  const C = Uint8Array.from(col), Ti = Uint32Array.from(tri), Ei = Uint32Array.from(edg);
  const pad4 = n => (n + 3) & ~3;
  const layout = {}; let off = 0;
  for (const [k, a] of [['positions', P], ['colors', C], ['triangles', Ti], ['edges', Ei]]) { layout[k] = { offset: off, bytes: a.byteLength }; off = pad4(off + a.byteLength); }
  const bin = Buffer.alloc(off);
  for (const [k, a] of [['positions', P], ['colors', C], ['triangles', Ti], ['edges', Ei]]) Buffer.from(a.buffer, a.byteOffset, a.byteLength).copy(bin, layout[k].offset);
  const types = {}; for (const e of elements) types[e.type] = (types[e.type] || 0) + 1;
  const r3 = v => Math.round(v * 1000) / 1000;
  const json = {
    version: 1, kind: 'robot360-bim',
    source: { file: basename(file), bytes: statSync(file).size, sha1: createHash('sha1').update(bytes).digest('hex').slice(0, 12), schema, app, unitScale: scale, imported: new Date().toISOString() },
    units: 'm', frame: 'IFC model frame, z up, minus origin',
    origin, bbox: { min: [r3(mn[0] - origin[0]), r3(mn[1] - origin[1]), r3(mn[2])], max: [r3(mx[0] - origin[0]), r3(mx[1] - origin[1]), r3(mx[2])] },
    storeys: storeys.map(s => ({ name: s.name, z: r3(s.z), elevation: s.elevation == null ? null : r3(s.elevation), elements: elements.filter(e => e.storey === storeys.indexOf(s)).length })).map((s, k) => ({ index: k, ...s })),
    hiddenTypes: HIDDEN_BY_DEFAULT,
    counts: { elements: elements.length, vertices: P.length / 3, triangles: Ti.length / 3, edges: Ei.length / 2, skipped },
    types, layout, elements,
  };
  log(`  ${basename(file)}: ${schema}, ${elements.length} elements, ${json.counts.triangles} triangles, ${json.counts.edges} edges, ${storeys.length} storeys${scale !== 1 ? `, file unit ${scale} m` : ''}`);
  return { json, bin };
}

// ---- alignment (shared with the viewer): model (local) -> robot map. A rotation about z, a shift, and a height shift.
//   pairs: [{ m: [x, y], r: [x, y] }] model point and the same point on the robot map; 1 pair = shift only (keeps theta)
export function fitAlign(pairs, theta0 = 0) {
  const n = pairs.length; if (!n) return null;
  const cm = [0, 0], cr = [0, 0]; for (const p of pairs) { cm[0] += p.m[0] / n; cm[1] += p.m[1] / n; cr[0] += p.r[0] / n; cr[1] += p.r[1] / n; }
  let th = theta0;
  if (n >= 2) { let sxx = 0, sxy = 0; for (const p of pairs) { const a = [p.m[0] - cm[0], p.m[1] - cm[1]], b = [p.r[0] - cr[0], p.r[1] - cr[1]]; sxx += a[0] * b[0] + a[1] * b[1]; sxy += a[0] * b[1] - a[1] * b[0]; } th = Math.atan2(sxy, sxx); }
  const c = Math.cos(th), s = Math.sin(th);
  const tx = cr[0] - (c * cm[0] - s * cm[1]), ty = cr[1] - (s * cm[0] + c * cm[1]);
  const res = pairs.map(p => Math.hypot(c * p.m[0] - s * p.m[1] + tx - p.r[0], s * p.m[0] + c * p.m[1] + ty - p.r[1]));
  // scale check: a different scale between the two (wrong units, wrong storey picked) shows as pair distances that disagree
  let scale = null; if (n >= 2) { let a = 0, b = 0; for (const p of pairs) { a += Math.hypot(p.m[0] - cm[0], p.m[1] - cm[1]); b += Math.hypot(p.r[0] - cr[0], p.r[1] - cr[1]); } scale = a > 0 ? b / a : null; }
  return { theta: th * 180 / Math.PI, tx, ty, residuals: res, rms: Math.sqrt(res.reduce((q, r) => q + r * r, 0) / n), scale };
}
