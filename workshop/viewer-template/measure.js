// measure.js - the ruler: point-to-point measuring in the 360 view, the point cloud and on the floor plan.
// One ruler, the same in every view (overhaul, ):
//  - Measure (D, the ruler on the right edge or the cloud rail) opens one line at the top: what to click next, Undo,
//    Done, and behind ⋯ the direction of the line (Any way / Level / Straight up; Shift picks the nearer of the last two
//    for one click) and snapping to corners, edges and the ends of other measurements.
//  - After the second click a card opens beside the line: the length, ±, a name. A line that slopes has three lengths,
//    straight, across and height, and which one counts is picked there. Seen from above it is across by itself.
//    More details has the rest. The same card opens for a measurement that is clicked, in a view or in the list.
//  - The list is a tab beside the notes. It never opens by itself.
//  - In the 360 view each click is ray-cast into the lidar cloud (the same code that pins notes); in the point cloud it
//    takes the nearest cloud point under the pointer. Both are in the map frame, so a measurement can be started in one
//    view and finished in the other, and every measurement shows in both views and on the floor plan.
//  - A click (tap) on a measurement selects it, in any view or in the list. The selected one is blue, its label says
//    the distance, ± precision and the across / up-down parts (drawn as a dashed right angle when it slopes).
//  - Dragging an end: in the 360 view and the cloud it goes onto the surface under the pointer (Level / Vertical, or
//    Shift, keep it level with or straight above the other end); on the plan it moves flat, keeping its height.
//    Dragging the middle: on the plan it moves the whole measurement flat, in the 360 view and the cloud up / down.
//    Mouse: any measurement; finger: the selected one, so looking around stays easy on a tablet. Esc cancels a drag.
//  - Delete (in the card, or the key) removes the selected one at once and Delete all (⋯ in the list) all of them after a
//    second click, both with Undo in the message. Ctrl+Z undoes the last change (new, moved, named, taped, another
//    length, deleted) and nothing else; Ctrl+Y or Ctrl+Shift+Z does it again. "Put the ends back" (More details) puts
//    moved ends back where they were clicked.
//  - Switching 360 <-> Cloud with a selected measurement on screen keeps it in view: the cloud orbits it, the 360 view
//    goes to the moment that sees it best (the view jumped back to the robot).
// The precision is shown next to every number: the web cloud is on a 3 cm grid and comes from the mapping run, so it is
// not a survey; data/cloud_full.las has every point for CloudCompare.
// serve.mjs saves measurements to data/measurements.json (browser storage if there is no server).
//  - Measurements made before the visit was processed on another map (doc.earlier) are drawn dashed, at their place on
//    this map, once the two maps are lined up, and can be moved, renamed and deleted like the others. Moving the whole
//    line keeps its length and the map it is listed under. Moving an end measures it again, on this map.
(() => {
'use strict';
const V = window.__viewer, NT = window.__notes, SC = window.__scene, C = window.__cloud;
if (!V || !V.hooks || !NT) return;
const { T, FPS, D2R, fx, fy, fmt, hooks, st, pv, cv } = V;
const { CAM, dirToC, c2w, w2c } = SC;
const INFO = T.cloudInfo || { grid: 0.03 };
const GRID = INFO.grid || 0.03;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const r3 = v => Math.round(v * 1000) / 1000;
const LS = 'robot360.measurements.v1' + (T.id ? ':' + T.id : '');
const OPT_LS = 'robot360.measure.opts';
const SHOW_NEAR = 9;   // m: in the 360 view, measurements farther than this from the camera are not drawn (unless selected)
const COL = '#ffe14d', COL_SEL = '#4fb3ff', COL_LOCK = '#6ef0c8', COL_OLD = '#ffb066';
const mapped = (() => { if (!INFO.mapped) return null; const d = new Date(INFO.mapped); return isNaN(d) ? INFO.mapped : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); })();
const SOURCE = mapped ? `Point cloud from the ${mapped} mapping run` : INFO.from ? `Point cloud from ${INFO.from}` : 'Point cloud from the robot\'s map';

let doc = { version: 1, items: [] }, storage = 'loading', saveTimer = 0;
let mode = null;          // { a: point | null } while measuring
let hoverPt = null;       // live end point under the pointer while measuring (with .view)
let selected = null, showAll = true, toastTimer = 0;
let drag = null;          // { m, part: 'a' | 'b' | 'mid', view: 'plan' | '360' | 'cloud', snap, from, moved, cancelled } while dragging
let hoverGrab = null;     // { m, part, view } under the mouse in the 360 view or the cloud (what a press would move)
let shift = false;        // Shift held: Level or Vertical, whichever is nearer
const opts = (() => { try { return { lock: 'free', snap: true, edges: true, ...JSON.parse(localStorage.getItem(OPT_LS) || '{}') }; } catch { return { lock: 'free', snap: true, edges: true }; } })();
opts.snap = opts.edges = opts.snap || opts.edges;   // one box now (it was two)
// Snap to edges (edges.js): wall corners, door and opening sides and heads, wall ends, wall-floor / ceiling lines, top
// edges, from the lidar map. A toggle in the measuring bar, on by default ().
const EDG = window.__edges || null;
const edgeSnap = (x, y, view, ev) => EDG && opts.edges && !(view === 'cloud' && !cloudOn()) ? EDG.snap(x, y, view, ev) : null;
let undoStack = [], redoStack = [];
const cloudOn = () => !!(C && C.on);
const cloudFull = () => !!(C && C.on && !C.split);

// ---------------- geometry ----------------
// a click on the 360 view -> a point on the lidar surface: { p, src, err } or null if the ray hits nothing
function hit360(x, y, first = null) { const dir = SC.screenToDir(x, y), h = hitDir(st.frame, dir, first); return h ? { ...h, dir } : null; }
// the same for a direction seen from the camera at frame f ([lon, lat] on the 360 picture). The tape check (tapecheck.js)
// casts the clicks of a measurement again with another camera height.
function hitDir(f, dir, first = null) {
  const cam = SC.camAt(f), u = c2w(cam, dirToC(dir)), h = SC.raycast(cam, u);
  const snap = first && first.src === 'lidar' ? onSameWall(cam, u, h, first) : null;
  if (snap) return snap;
  if (!h) return null;
  // the ray is matched to cloud points inside a thin cone (0.37 deg, at least 3.5 cm wide), and the cloud is on a grid
  const err = Math.hypot(GRID / 2, Math.max(0.035, 0.0065 * h.t) / 2);
  return { p: [cam.x + u[0] * h.t, cam.y + u[1] * h.t, cam.z + u[2] * h.t].map(r3), src: h.src === 'lidar' ? 'lidar' : 'plane', err: r3(err), range: r3(h.t) };
}
// Second end of a wall-to-wall-corner measurement. On a 2.49 m wall read 2.30 m: its far end is a thin strip in
// the map cloud, so a click on the true corner passed through to the room behind, and the nearest click that "stuck"
// was short of the corner. When the second ray meets the first point's flat surface (a wall) where the map does have
// points nearby, but the raw hit is behind that wall (passed through a gap), missing, or on a wall the ray only grazes,
// the point is put on that surface instead. A real surface in front of the wall (a pillar, a door) is left alone.
// A wall as a vertical plane through the map points within 0.6 m (sideways) and 0.5 m (up/down) of p: 2-D line fit on
// the floor plan. The map's walls are a few cm thick (lidar noise, drift between passes), so a 3-D flatness test on a
// small patch fails on them; along a wall the spread is many times its thickness. Returns { n, o } or null.
function lineFit(xy) {
  const n = xy.length / 2; if (n < 12) return null;
  let mx = 0, my = 0; for (let k = 0; k < xy.length; k += 2) { mx += xy[k]; my += xy[k + 1]; } mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let k = 0; k < xy.length; k += 2) { const a = xy[k] - mx, b = xy[k + 1] - my; sxx += a * a; sxy += a * b; syy += b * b; }
  const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
  const dir = Math.abs(sxy) > 1e-12 ? [l1 - syy, sxy] : sxx >= syy ? [1, 0] : [0, 1], L = Math.hypot(dir[0], dir[1]);
  return { n: [-dir[1] / L, dir[0] / L, 0], m: [mx, my], flat: l2 <= 0.06 * l1, count: n };
}
function wallAt(p) {
  const P = SC.cloud; if (!P) return null;
  const near = [];
  const zLo = Math.max(p[2] - 0.5, CAM.floorZ + 0.1), zHi = Math.min(p[2] + 0.5, CAM.ceilZ - 0.1);   // floor, ceiling, boxes on the floor are not the wall
  const cells = SC.index.around(p[0], p[1], 0.6);
  for (let j = 0; j < cells.length; j += 2) for (let k = cells[j]; k < cells[j + 1]; k += 3) {
    const dx = P[k] - p[0], dy = P[k + 1] - p[1], z = P[k + 2];
    if (z > zLo && z < zHi && dx * dx + dy * dy < 0.36) near.push(P[k], P[k + 1]);
  }
  if (near.length < 60) return null;
  // The map shows some walls twice, 10-20 cm apart (two passes that did not line up), and near a corner the patch
  // holds two walls. So: the line through p (the surface the ray met first) that most points lie on, every 2 deg, then
  // a least-squares fit on just those points.
  let best = -1, bn = null;
  for (let a = 0; a < 180; a += 2) {
    const n0 = [-Math.sin(a * D2R), Math.cos(a * D2R)]; let c = 0;
    for (let k = 0; k < near.length; k += 2) if (Math.abs(n0[0] * (near[k] - p[0]) + n0[1] * (near[k + 1] - p[1])) < 0.05) c++;
    if (c > best) { best = c; bn = n0; }
  }
  let f = { n: [bn[0], bn[1], 0], m: [p[0], p[1]] };
  for (let it = 0; it < 3; it++) {
    const on = [], tol = it === 0 ? 0.06 : 0.05;
    for (let k = 0; k < near.length; k += 2) if (Math.abs(f.n[0] * (near[k] - f.m[0]) + f.n[1] * (near[k + 1] - f.m[1])) < tol) on.push(near[k], near[k + 1]);
    const g = lineFit(on); if (!g || !g.flat || g.count < 30) return null; f = g;
  }
  if (Math.abs(f.n[0] * (p[0] - f.m[0]) + f.n[1] * (p[1] - f.m[1])) > 0.12) return null;   // p is not on that wall
  return { n: f.n, o: [f.m[0], f.m[1], p[2]] };
}
function onSameWall(cam, u, h, first) {
  // The wall: first the one a third of the way from the first point toward the second click, if the first point is on
  // it (a corner click touches two walls; this is the one being measured along), then the wall around the first point.
  // (0.2 m: the map shows that wall twice, 15 cm apart, and a click near the corner can land on the back copy)
  const onIt = w => w && Math.abs(w.n[0] * (first.p[0] - w.o[0]) + w.n[1] * (first.p[1] - w.o[1])) <= 0.2;
  const d = Math.hypot(first.p[0] - cam.x, first.p[1] - cam.y, first.p[2] - cam.z), q0 = [cam.x + u[0] * d, cam.y + u[1] * d, cam.z + u[2] * d];
  let v = [(2 * first.p[0] + q0[0]) / 3 - cam.x, (2 * first.p[1] + q0[1]) / 3 - cam.y, (2 * first.p[2] + q0[2]) / 3 - cam.z]; const L = Math.hypot(...v); v = v.map(c => c / L);
  const hm = SC.raycast(cam, v), w1 = hm && hm.src === 'lidar' ? wallAt([cam.x + v[0] * hm.t, cam.y + v[1] * hm.t, cam.z + v[2] * hm.t]) : null;
  const raw = h && h.src === 'lidar' ? h.t : Infinity;
  const graze = raw < Infinity && ((h && h.graze) || grazes(cam, u, raw));
  for (const w of [onIt(w1) ? w1 : null, wallAt(first.p)]) {
    if (!w) continue;
    const { n, o } = w;
    const nu = n[0] * u[0] + n[1] * u[1] + n[2] * u[2]; if (Math.abs(nu) < 0.12) continue;       // ray almost along the wall
    const t = (n[0] * (o[0] - cam.x) + n[1] * (o[1] - cam.y) + n[2] * (o[2] - cam.z)) / nu;
    if (!(t > 0.3 && t < 30)) continue;
    const q = [cam.x + u[0] * t, cam.y + u[1] * t, cam.z + u[2] * t];
    if (SC.pointsNear(q, 0.15) < 4 && wallColumn(q, 0.12) < 8) continue;   // no wall there in the map: don't invent one
    if (Math.abs(raw - t) <= Math.max(0.08, 0.02 * t)) return null;    // the plain hit is already on that wall
    if (raw < t && !graze) return null;                                // a real surface in front of the wall: keep it
    const err = Math.hypot(GRID / 2, Math.max(0.035, 0.0065 * t) / 2);
    return { p: q.map(r3), src: 'lidar', snapped: true, err: r3(err), range: r3(t) };
  }
  return null;
}
// Map points straight below q (within r on the floor plan, above the floor): high up near a corner the map is thin, but
// the wall is there lower down. Only below: a doorway has wall above it (the lintel) but nothing below.
function wallColumn(q, r) {
  const P = SC.cloud; if (!P) return 0; let n = 0; const near = SC.index.around(q[0], q[1], r);
  for (let j = 0; j < near.length; j += 2) for (let k = near[j]; k < near[j + 1]; k += 3) { const dx = P[k] - q[0], dy = P[k + 1] - q[1], z = P[k + 2]; if (dx * dx + dy * dy < r * r && z > CAM.floorZ + 0.1 && z < q[2]) n++; }
  return n;
}
// The ray meets the surface it hit at a shallow angle (under about 20 deg): a side wall seen from far down a corridor.
// Its points then sit along the ray and pull the hit in front of the wall the person clicked on.
function grazes(cam, u, t) {
  if (!isFinite(t)) return false;
  const w = wallAt([cam.x + u[0] * t, cam.y + u[1] * t, cam.z + u[2] * t]);
  return !!w && Math.abs(w.n[0] * u[0] + w.n[1] * u[1]) < 0.35 * Math.hypot(u[0], u[1]);
}
function hitCloud(x, y) { const h = C && C.pick(x, y); return h ? { p: h.p.map(r3), src: 'cloud', err: r3(GRID / 2) } : null; }
const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
// Tape-check scale (tapecheck.js): when it is switched on, every length the ruler shows is multiplied by it. The ends
// stay where they are on the map; rawParts is what the map itself says.
const scaleOf = c => c && c.on && Number.isFinite(c.scale) ? c.scale : 1, K = () => scaleOf(doc.calib);
const earlier = () => (doc.earlier || []).filter(e => e.items.length);
const rawParts = (a, b) => ({ d: dist(a, b), h: Math.hypot(b[0] - a[0], b[1] - a[1]), v: Math.abs(b[2] - a[2]) });
const scaled = (p, k) => k === 1 ? p : { d: p.d * k, h: p.h * k, v: p.v * k };
const parts = (a, b) => scaled(rawParts(a, b), K());
// ---- measurements from an earlier map ----
// Their ends are saved on their own map, in doc.earlier. placed() gives each its place on this map: m.was is the saved
// one, m.k the tape correction it is read with. Lining maps up turns and shifts, so it leaves the length as it was.
// The site knows the newest accepted alignments; a viewer on its own has the one Process stored (lib/mapframe.mjs).
const linkOf = e => { const M = V.mapLinks; return (M && M.on === (T.cloudInfo && T.cloudInfo.map) && M.links[e.map]) || (e.link && e.link.to === (T.cloudInfo && T.cloudInfo.map) ? e.link : null); };   // a stored link only counts on the map it leads to
const placeOn = (L, p) => { const c = Math.cos(L.theta * D2R), s = Math.sin(L.theta * D2R); return [c * p[0] - s * p[1] + L.tx, s * p[0] + c * p[1] + L.ty, p[2] + (L.dz || 0)]; };
const placeBack = (L, p) => { const c = Math.cos(L.theta * D2R), s = Math.sin(L.theta * D2R), x = p[0] - L.tx, y = p[1] - L.ty; return [c * x + s * y, c * y - s * x, p[2] - (L.dz || 0)]; };
let oldOf = null, oldItems = [];
function placed() {
  if (doc.earlier !== oldOf) {
    oldOf = doc.earlier;
    oldItems = earlier().flatMap(e => {
      const L = linkOf(e), at = m => ({ ...m, a: placeOn(L, m.a), b: placeOn(L, m.b) });
      return L ? e.items.map(m => ({ ...at(m), ...(m.line ? { line: at(m.line) } : {}), ...(m.picked ? { picked: at(m.picked) } : {}), was: m, map: e.map, link: L, k: scaleOf(e.calib) })) : [];
    });
  }
  return oldItems;
}
const partsOf = m => m.was ? scaled(rawParts(m.a, m.b), m.k) : parts(m.a, m.b);
// the saved one behind m becomes q (null: it is gone)
function replaceOld(m, q) { doc.earlier = doc.earlier.map(e => ({ ...e, items: e.items.flatMap(o => o !== m.was ? [o] : q ? [q] : []) })); hoverGrab = null; }
const cm = m => `${Math.round(m * 100)} cm`;
const fmtLen = m => m < 1 ? cm(m) : `${m.toFixed(2)} m`;
const errAB = (ea, eb) => Math.max(GRID, Math.hypot(ea, eb));   // the two ends' errors are independent
const errOf = m => errAB(m.ea, m.eb);
const plusMinus = m => `±${Math.round(errOf(m) * 100)} cm`;
const above = p => p[2] - CAM.floorZ;

// ---------------- snapping and Level / Vertical ----------------
const SNAP_PX = ev => ev && ev.pointerType && ev.pointerType !== 'mouse' ? 24 : 12;
const projIn = view => view === 'cloud' ? p => C.project(p) : p => SC.project(p);
// the end of another measurement near the pointer (not the one being dragged): that exact point
function snapToEnd(x, y, view, ev, skip) {
  if (!opts.snap) return null;
  const P = projIn(view); let best = null, bd = SNAP_PX(ev);
  const cam = view === '360' ? SC.camAt(st.frame) : null;
  for (const m of doc.items) {
    if (!shownIn(m, view, cam)) continue;
    for (const end of ['a', 'b']) {
      if (skip && skip.m === m && (skip.part === end || skip.part === 'mid')) continue;
      const S = P(m[end]); if (!S) continue;
      const d = Math.hypot(S[0] - x, S[1] - y); if (d < bd) { bd = d; best = { p: m[end].slice(), err: end === 'a' ? m.ea : m.eb, src: end === 'a' ? m.srcA : m.srcB, snapped: 'end', ref: m.num }; }
    }
  }
  return best;
}
// the lock for this click: 'level' | 'vertical' | null; Shift picks the nearer one for a free point h
function lockFor(a, h) {
  if (!a) return null;
  if (opts.lock !== 'free') return opts.lock;
  if (!shift || !h) return null;
  return Math.abs(h.p[2] - a[2]) > Math.hypot(h.p[0] - a[0], h.p[1] - a[1]) ? 'vertical' : 'level';
}
// where the pointer's ray passes the vertical line through xy: 360 view (heightAt) or the cloud (closest approach)
function vertAt(x, y, xy, view) {
  if (view === '360') return heightAt(x, y, xy);
  const R = C.ray(x, y); if (!R) return null;
  const { o, d } = R, w = [o[0] - xy[0], o[1] - xy[1]], den = 1 - d[2] * d[2]; if (den < 1e-4) return null;
  const t = -(d[0] * w[0] + d[1] * w[1]) / den; if (t < 0.05) return null;
  return { z: o[2] + t * d[2], range: t };
}
// a point under the pointer for measuring or dragging, with snapping and the lock against `other` (the fixed end)
function pickPoint(x, y, view, ev, other, skip) {
  const s = snapToEnd(x, y, view, ev, skip); if (s) return s;
  const raw = edgeSnap(x, y, view, ev) || (view === 'cloud' ? hitCloud(x, y) : hit360(x, y, other && other.src === 'lidar' && !skip ? other : null));
  const lock = lockFor(other && other.p, raw);
  if (!lock || !other) return raw;
  if (lock === 'level') {
    if (!raw) return null;
    return { ...raw, p: [raw.p[0], raw.p[1], other.p[2]], lock: 'level', src: raw.src };
  }
  const v = vertAt(x, y, other.p, view); if (!v) return raw;
  const z = Math.max(CAM.floorZ - 0.5, Math.min(CAM.ceilZ + 1, v.z));
  const eye = r3(Math.hypot(GRID / 2, Math.max(0.02, v.range * 0.0015)));
  return { p: [other.p[0], other.p[1], r3(z)], err: Math.max(other.err || GRID / 2, eye), src: other.src, lock: 'vertical', range: r3(v.range), ...(view === '360' ? { dir: SC.screenToDir(x, y) } : {}) };
}

// ---------------- page elements ----------------
const btn = mk('button', '', 'Measure'); btn.id = 'measureBtn'; btn.title = 'Measure the distance between two points (D)';
$('addNote').before(btn);
const toastEl = mk('div', 'ms-toast'); toastEl.id = 'msToast'; document.body.append(toastEl);
// one line at the top: what to do next. Everything else is behind ⋯, and what is not as usual there is said on the line.
const bar = mk('div', 'ms-bar hidden'); bar.id = 'msBar';
const barText = mk('span', 'ms-bar-text'); barText.setAttribute('role', 'status');
const LOCKS = { free: ['Any way', 'The line goes where you click'], level: ['Level', 'The second end at the same height as the first'], vertical: ['Straight up', 'The second end straight above or below the first'] };
const optMenu = mk('div', 'panel ms-menu hidden'); optMenu.id = 'msOpt';
const lockSeg = mk('div', 'ms-seg'); lockSeg.id = 'msLock';
for (const [k, [t, tip]] of Object.entries(LOCKS)) { const b = mk('button', '', t); b.type = 'button'; b.dataset.lock = k; b.title = tip + (k !== 'free' ? '' : ' · hold Shift for level or straight up, whichever is nearer'); b.onclick = () => { opts.lock = k; saveOpts(); paintBar(); refreshHover(); }; lockSeg.append(b); }
const snapLab = mk('label', 'ms-chk'), bSnap = mk('input'); bSnap.type = 'checkbox'; bSnap.id = 'msSnap'; snapLab.title = 'A click near a wall corner, a door side, the line where wall and floor meet, or the end of another measurement takes that exact point';
snapLab.append(bSnap, ' Snap to corners and edges');
bSnap.onchange = () => { opts.snap = opts.edges = bSnap.checked; saveOpts(); paintBar(); refreshHover(); redraw(); };
optMenu.append(mk('div', 'ms-mlab', 'Direction of the line'), lockSeg, snapLab);
const bUndoPt = mk('button', '', 'Undo'); bUndoPt.type = 'button'; bUndoPt.title = 'Click the first point again (Backspace)'; bUndoPt.onclick = () => { if (mode) { mode.a = null; hoverPt = null; paintBar(); redraw(); } };
const bOpt = mk('button', 'ms-dots', '⋯'); bOpt.type = 'button'; bOpt.title = 'Level or straight up, snapping'; bOpt.setAttribute('aria-label', 'Measuring options'); bOpt.onclick = () => { optMenu.classList.toggle('hidden'); placeOpt(); };
const bDone = mk('button', '', 'Done'); bDone.type = 'button'; bDone.title = 'Stop measuring (Esc or D)'; bDone.onclick = () => stop();
bar.append(barText, bUndoPt, bOpt, bDone); document.body.append(bar, optMenu);
function placeOpt() { const r = bOpt.getBoundingClientRect(), w = optMenu.offsetWidth, up = r.top > innerHeight / 2; optMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px'; optMenu.style.top = (up ? r.top - optMenu.offsetHeight - 10 : r.bottom + 10) + 'px'; }
for (const b of [...bar.querySelectorAll('button')]) b.addEventListener('pointerdown', e => e.stopPropagation());
function saveOpts() { try { localStorage.setItem(OPT_LS, JSON.stringify(opts)); } catch { } }
function paintBar() {
  bar.classList.toggle('hidden', !mode); if (!mode || mode.a) optMenu.classList.add('hidden'); document.body.classList.toggle('measuring', !!mode); btn.classList.toggle('on', !!mode);
  if (!mode) return;
  for (const b of lockSeg.children) b.classList.toggle('on', b.dataset.lock === opts.lock);
  bSnap.checked = opts.snap; bUndoPt.classList.toggle('hidden', !mode.a);
  const verb = matchMedia('(pointer: coarse)').matches ? 'Tap' : 'Click';
  barText.textContent = (mode.a ? `${verb} the other end` : `${verb} one end`) + (opts.lock !== 'free' ? ` · ${LOCKS[opts.lock][0].toLowerCase()}` : '') + (bSnap.checked ? '' : ' · snapping is off');
}
function toast(text, ms = 2800, action = null) {
  toastEl.textContent = text; toastEl.classList.add('on'); toastEl.classList.toggle('act', !!action);
  if (action) { const b = mk('button', 'ms-small', action.label); b.type = 'button'; b.onclick = () => { toastEl.classList.remove('on', 'act'); action.fn(); }; toastEl.append(' ', b); }
  placeWait(); clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on', 'act'), action ? Math.max(ms, 6000) : ms);
}

// the list: a tab beside Notes and Inspect (notes.js), so it never lies over the plan or the buttons
const panel = mk('div'); panel.id = 'msPanel';
const tight = () => document.body.classList.contains('phone') || innerHeight < 620;
const headBtns = mk('div', 'np-row ms-hbtns');
const bNew = mk('button', 'ms-new', '+ Measure'); bNew.title = 'Measure two points (D)'; bNew.onclick = () => { if (NT.setShowOnView && document.body.classList.contains('phone')) NT.toggleList(false); start(); };
const more = mk('details', 'ms-more'), moreSum = mk('summary', '', '⋯'), moreBox = mk('div', 'panel ms-menu'); moreSum.setAttribute('aria-label', 'More'); moreSum.title = 'Tape check, spreadsheet, show or delete all'; more.append(moreSum, moreBox);
const bShow = mk('button', '', 'Show: all'); bShow.id = 'msShow'; bShow.title = 'Draw every measurement, or only the selected one, on the 360 view, the cloud and the floor plan';
const bCsv = mk('button', '', 'Download as a spreadsheet'); bCsv.title = 'The measurements as a CSV file';
const bClear = mk('button', 'ms-clear', 'Clear'); let clearArm = 0;
for (const b of [bNew, bShow, bCsv, bClear]) b.type = 'button';
moreBox.append(bShow, bCsv, bClear); moreBox.addEventListener('click', e => { if (e.target !== bClear) more.open = false; }, true); headBtns.append(bNew, more);
document.addEventListener('pointerdown', e => { if (!more.contains(e.target)) more.open = false; if (!optMenu.contains(e.target) && !bOpt.contains(e.target)) optMenu.classList.add('hidden'); }, true);
const list = mk('div', 'ms-list');
// The accuracy note and the CloudCompare link fold into one line under the list, so they never cover measurements
// (on a 768 px high screen the three lines of text took over most of the panel).
const foot = mk('details', 'ms-foot'), footSum = mk('summary', '', `About ±${Math.round(GRID * 100)} cm each · more about accuracy`);
panel.append(headBtns, list, foot);
if (mapped && T.kind === 'Route') {
  const date = mk('div', 'ms-origin', `Measured on the map of ${mapped.replace(/,.*/, '')}`);
  date.title = 'Changes since the mapping visit may be missing. Check the surface before measuring.';
  panel.insertBefore(date, list);
}
NT.attachMeasured(panel, on => {   // the card makes room for the list, and there is no room for both on a phone or the robot's controller
  if (on && document.body.classList.contains('phone')) stop();
  if (card) { if (on && tight()) closeCard(true); else { placeMsCard(look(card.id)); placeWait(); } }
});
panel.addEventListener('click', e => { const b = e.detail && e.target.closest('button, summary'); if (b) b.blur(); });   // so that Esc, D and Ctrl+Z work at once after a click there
const footBody = mk('div', 'ms-foot-body');
footBody.append(mk('div', '', `Web cloud on a ${Math.round(GRID * 100)} cm grid: about ±${Math.round(GRID * 100)} cm per measurement, more for far clicks in the 360 view, plus the map's own error.`),
  mk('div', '', SOURCE + (INFO.from === 'the mapping run' ? ', not this run: anything built or moved since (boxes, furniture) is not in it, and a click on it lands on whatever is behind, which reads too long.' : '.')));
if (INFO.las) { const a = mk('a', '', `Full detail: open ${INFO.las.split('/').pop()} in CloudCompare`); a.href = INFO.las; a.download = ''; footBody.append(a); }
foot.append(footSum, footBody);

// ---------------- measuring ----------------
function start() {
  window.__runPanel?.togglePanel(false);
  if (NT.drawing) { toast('Finish the note first'); return; }
  if (!cloudOn()) pv.pause();
  mode = { a: null }; hoverPt = null; hoverGrab = null; paintBar(); redraw();
  if (V.savingData()) void SC.loadCloud();
  if (EDG && opts.edges) EDG.load();
}
function stop() { mode = null; hoverPt = null; paintBar(); redraw(); }
// ---------------- the card of one measurement ----------------
// It opens after the second click, beside the line: the length, a name, and nothing else that has to be decided. A line
// that slopes has three lengths. Which one counts is picked here, after measuring, with the numbers in view.
const cardEl = mk('div', 'panel hidden'); cardEl.id = 'msCard'; cardEl.setAttribute('role', 'dialog'); cardEl.setAttribute('aria-label', 'Measurement'); document.body.append(cardEl);
for (const ev of ['pointerdown', 'wheel']) cardEl.addEventListener(ev, e => e.stopPropagation());
let card = null;   // { id, n: its number, hint, undo: the hint has an Undo button, more, num: the element with the length }
function closeCard(done) {
  if (!card) return; card = null; cardEl.classList.add('hidden'); cardEl.innerHTML = ''; document.body.classList.remove('ms-card-open');
  placeWait(); if (done) { selected = null; refreshList(); redraw(); }
}
function openCard(m, hint = '') { if (!m) return; if (NT.card) NT.commitCard(true);   // one card at a time
  const same = card && card.id === m.id; card = { id: m.id, n: m.num, hint: hint || (same ? card.hint : ''), more: same && card.more }; paintCard(true); if (!same) placeMsCard(m); placeWait(); redraw(); }
const WAYS = { straight: 'Straight', across: 'Across', height: 'Height' };
const wayOf = m => m.lock === 'level' ? 'across' : m.lock === 'vertical' ? 'height' : 'straight';
// While Across or Height is picked, m.line is the line as it was clicked (or dragged since) and m.a, m.b are the ends of
// the level or upright one taken from it. So the pick can be changed later, and everything else reads m.a and m.b.
const lineOf = m => m.line || { a: m.a, b: m.b, ea: m.ea, eb: m.eb, srcA: m.srcA, srcB: m.srcB };
const clicked = m => m.line ? { ...m, ...m.line } : m;
// level at the lower end, or straight up to the higher one: the two dashed lines under a sloping one (legsOf)
function take(m, way, line = lineOf(m)) {
  const lo = Math.min(line.a[2], line.b[2]), foot = p => [p[0], p[1], lo], up = line.a[2] > line.b[2] ? line.a : line.b;
  Object.assign(m, line); delete m.line; delete m.lock;
  if (way === 'straight') return m;
  const ends = way === 'across' ? [foot(line.a), foot(line.b)] : up === line.a ? [up, foot(up)] : [foot(up), up];
  return Object.assign(m, { a: ends[0], b: ends[1], lock: way === 'across' ? 'level' : 'vertical', line });
}
function pick(id, way) {
  const m = look(id); if (!m) return;
  remember(`length of #${m.num}`); card.hint = '';
  if (m.was) { replaceOld(m, take({ ...m.was }, way)); save(); refreshList(); redraw(); } else { take(m, way); afterEdit(m); }   // turning a map keeps level lines level
  paintCard(true);
}
function paintCard(place) {
  const m = card && look(card.id); if (!m) { closeCard(); return; }
  const p = partsOf(m), all = partsOf(clicked(m)), slopes = all.v >= 0.08 && all.h >= 0.08;
  const touch = matchMedia('(pointer: coarse)').matches;
  if (!place && card.num && cardEl.contains(card.num)) { card.num.textContent = fmtLen(p.d); card.pm.textContent = plusMinus(m); if (slopes === !!card.seg) { if (card.seg) for (const b of card.seg.children) b.lastChild.textContent = fmtLen({ straight: all.d, across: all.h, height: all.v }[b.dataset.way]); return; } }
  const typed = document.activeElement && cardEl.contains(document.activeElement) && document.activeElement.classList.contains('ms-label');
  cardEl.innerHTML = '';
  const head = mk('div', 'mc-head'), x = mk('button', 'nc-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.title = 'Close (Esc)'; x.onclick = () => { closeCard(true); };
  card.num = mk('b', 'mc-num', fmtLen(p.d)); card.pm = mk('span', 'mc-pm', plusMinus(m)); head.append(card.num, card.pm, x); cardEl.append(head);
  card.seg = null;
  if (slopes) {
    const seg = card.seg = mk('div', 'mc-ways'); seg.setAttribute('role', 'group'); seg.setAttribute('aria-label', 'Which length');
    for (const [way, v] of [['straight', all.d], ['across', all.h], ['height', all.v]]) {
      const b = mk('button'); b.type = 'button'; b.dataset.way = way; b.setAttribute('aria-pressed', String(wayOf(m) === way)); b.append(mk('span', '', WAYS[way]), mk('b', '', fmtLen(v)));
      b.title = { straight: 'From one end to the other', across: 'The level length, as on a floor plan', height: 'How much higher one end is' }[way]; b.onclick = () => pick(m.id, way); seg.append(b);
    }
    cardEl.append(seg);
  }
  if (card.hint) { const h = mk('div', 'mc-hint', card.hint); if (card.undo) { const u = mk('button', '', 'Undo'); u.type = 'button'; u.onclick = undo; h.append(u); } cardEl.append(h); }
  const lab = mk('input', 'ms-label'); lab.placeholder = 'Name it, for example Door width'; lab.setAttribute('aria-label', 'Name'); lab.value = m.label || ''; lab.enterKeyHint = 'done';
  let step = null, at = 0;   // one name is one step to undo, however many letters it has
  lab.oninput = () => {
    const q = look(m.id); if (!q) return;
    // a new step once someone else's changes came in, so that undoing the name leaves those alone
    if (!step || at !== merges || undoStack.at(-1) !== step) { remember('name of #' + m.num); step = undoStack.at(-1); at = merges; }
    q.label = lab.value; if (q.was) q.was.label = lab.value;
    step.to = null; save(); refreshList(); draw360(); if (C) C.redraw();
  };
  lab.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { lab.blur(); closeCard(true); stop(); } if (e.key === 'Escape') lab.blur(); };
  const bMore = mk('button', 'nc-more', 'More details'); bMore.type = 'button'; bMore.setAttribute('aria-expanded', String(!!card.more)); bMore.onclick = () => { card.more = !card.more; paintCard(true); };
  cardEl.append(lab, bMore);
  if (card.more) {
    const f = mk('div', 'nc-facts'), fact = (k, v) => f.append(mk('span', '', k), mk('div', 'nc-fact', v));
    fact('Number', '#' + m.num); if (m.apart) fact('Not drawn', `It was measured on the earlier map ${m.apart}, which is not lined up with this one.`); else { const c = clicked(m); fact('Ends', `${above(c.a).toFixed(2)} m and ${above(c.b).toFixed(2)} m above the floor`); }
    if (mapped) fact('Map', `${mapped}. What was moved or built later is not in it.`);
    fact('Measured', howMade(m).replace(/^measured /, ''));
    if (Number.isFinite(m.tape_m)) fact('Tape', tapeText(m).slice(8));
    if (m.srcA === 'plane' || m.srcB === 'plane') fact('Less sure', 'One end is on the floor or ceiling height, not on a point of the map');
    if (!m.apart) fact('To move it', `Drag an end onto another spot${touch ? '' : ', or the middle to move the whole line'}`);
    cardEl.append(f);
    if (m.picked) { const rs = mk('button', 'nc-del mc-reset', 'Put the ends back'); rs.type = 'button'; rs.onclick = () => { card.hint = ''; resetEnds(look(m.id)); if (card) paintCard(true); }; cardEl.append(rs); }
  }
  const btns = mk('div', 'nc-btns'), del = mk('button', '', 'Delete'), next = mk('button', '', 'Measure another'), done = mk('button', 'primary', 'Done');
  for (const b of [del, next, done]) b.type = 'button';
  del.title = 'Delete it (you can undo)'; del.onclick = () => remove(look(m.id)); next.onclick = () => { closeCard(true); if (!mode) start(); }; done.onclick = () => { closeCard(true); stop(); };
  btns.append(del, next, done); cardEl.append(btns);
  cardEl.classList.remove('hidden'); document.body.classList.add('ms-card-open');
  if (typed) lab.focus(); placeWait();
  if (!document.body.classList.contains('phone')) { const maxY = innerHeight - V.barH() - cardEl.offsetHeight - 2; if (cardEl.offsetTop > maxY) cardEl.style.top = Math.max(60, maxY) + 'px'; }   // it grew: still above the play bar, and not moved otherwise
}
// beside the line, never on it. On a phone it is a sheet at the bottom, and the picture turns so that the line stays in view
function placeMsCard(m) {
  const P = projIn(cloudOn() ? 'cloud' : '360'), W = innerWidth, H = innerHeight, cw = cardEl.offsetWidth, ch = cardEl.offsetHeight;
  if (document.body.classList.contains('phone')) {
    cardEl.style.left = cardEl.style.top = '';
    if (cloudOn() && !m.apart) { const g = cardEl.getBoundingClientRect(), S = [P(m.a), P(m.b)].filter(Boolean); if (C.view === 'orbit' && S.some(s => s[0] > g.left && s[1] > g.top - 10)) C.flyTo(midOf(m)); }   // out from under the card
    if (cloudOn() || m.apart) return;
    const top = document.body.classList.contains('phone-p') ? cardEl.getBoundingClientRect().top - 13 : H - 24;
    const S = [P(m.a), P(m.b)].filter(Boolean), low = Math.max(...S.map(s => s[1]), 0);
    if (S.length && low > top) V.setView(V.viewLon(), st.pitch - (low - top) * st.fov / Math.max(W, 1) * 0.9, st.fov);
    return;
  }
  const c = clicked(m), g = legsOf(c), mid = P(midOf(c)), S = [P(c.a), P(c.b), g && P(g[1]), mid && [mid[0] - 80, mid[1]], mid && [mid[0] + 80, mid[1]]].filter(p => p && !m.apart), nl = $('notesPanel'), minX = nl && !nl.classList.contains('hidden') ? nl.getBoundingClientRect().right + 12 : 84, maxX = W - cw - 12, maxY = H - V.barH() - ch - 2;
  const fit = (x, y) => [Math.max(minX, Math.min(maxX, x)), Math.max(60, Math.min(maxY, y))];
  const L = S.length ? { left: Math.min(...S.map(s => s[0])) - 14, right: Math.max(...S.map(s => s[0])) + 14, top: Math.min(...S.map(s => s[1])) - 40, bottom: Math.max(...S.map(s => s[1])) + 14 } : null;
  const keep = [L, ...['mapPanel', 'lyStrip', 'fbBtn'].map($).filter(e => e && e.getClientRects().length).map(e => e.getBoundingClientRect())];
  const over = ([x, y]) => keep.reduce((n, r, k) => n + (r ? Math.max(0, Math.min(x + cw, r.right) - Math.max(x, r.left)) * Math.max(0, Math.min(y + ch, r.bottom) - Math.max(y, r.top)) * (k ? 1 : 4) : 0), 0);
  const cy = L && (L.top + L.bottom - ch) / 2, cx = L && (L.left + L.right - cw) / 2, far = [[maxX - 78, 90], [minX, 60], [maxX - 78, maxY]];   // the last ones: the line is not in view, or there is no room beside it
  let best = null, least = Infinity;
  for (const at of [...(L ? [[L.right + 10, cy], [L.left - 10 - cw, cy], [cx, L.bottom + 10], [cx, L.top - 10 - ch], [L.right + 10, maxY], [L.left - 10 - cw, maxY]] : []), ...far]) { const q = fit(...at), n = over(q); if (n < least - 1) { least = n; best = q; } }
  cardEl.style.left = best[0] + 'px'; cardEl.style.top = best[1] + 'px';
}

async function clickAt(x, y, view, ev) {
  if (!mode) return;
  if (view === '360') {
    if (!V.frameReady()) { toast('Wait for the selected frame to load'); return; }
    const request = V.seekId, active = mode, frame = st.frame;
    await SC.loadCloud();
    if (active !== mode || request !== V.seekId || frame !== st.frame || !V.frameReady()) return;
  }
  const h = pickPoint(x, y, view, ev, mode.a);
  if (!h) { toast(view === 'cloud' ? 'No point there: click on the cloud itself' : 'No lidar surface there: try a wall, floor or object edge (glass and open air have no points)'); return; }
  const unsure = 'No point of the map there, so that end is put on the floor or ceiling height. It is less certain.';
  if (!mode.a) { if (h.src === 'plane') toast(unsure, 3500); closeCard(); mode.a = { ...h, view, frame: st.frame }; hoverPt = null; paintBar(); redraw(); return; }
  const a = mode.a, ray = (q, f) => q.view === '360' && q.dir && q.snapped !== 'end' && q.snapped !== 'edge' ? { f, dir: q.dir.map(v => Math.round(v * 1e4) / 1e4), p: q.p } : null;
  remember('new measurement');
  const m = {
    id: Math.random().toString(36).slice(2, 10), num: ([...doc.items, ...earlier().flatMap(e => e.items)].reduce((s, q) => Math.max(s, q.num || 0), 0) + 1),
    a: a.p, b: h.p, ea: a.err, eb: h.err, srcA: a.src, srcB: h.src, view: a.view === view ? view : 'both', frame: a.view === '360' ? a.frame : st.frame,
    label: '', created: new Date().toISOString(), ...(h.snapped === true ? { snapB: 'wall' } : {}), ...(h.lock ? { lock: h.lock } : {}),
    ...(a.snapped === 'edge' ? { edgeA: a.kind } : {}), ...(h.snapped === 'edge' ? { edgeB: h.kind } : {}),
  };
  // the clicks on the 360 view (frame, direction, the point they gave): the tape check casts them again with another
  // camera height. A moved end no longer matches its point, so it is left out there.
  const ra = ray(a, a.frame), rb = ray({ ...h, view }, st.frame); if (ra || rb) m.rays = { a: ra, b: rb };
  if (m.view === 'cloud') m.frame = viewFrame(m);   // made in the cloud only: the 360 moment that sees it best
  const door = EDG && a.open && h.open === a.open && /^jamb/.test(a.kind) && /^jamb/.test(h.kind) ? EDG.opening(a.open) : null, fromAbove = view === 'cloud' && C.view === 'orbit' && C.cam.pitch > 75;
  let hint = door ? `Door or opening: ${fmtLen(door.width)} wide, ${fmtLen(door.head)} high` : h.snapped === true ? 'The second end was put on the same wall as the first.' : h.src === 'plane' ? unsure : '';
  if (heightsApart(m, fromAbove)) {
    if (fromAbove) { take(m, 'across'); hint = 'Seen from above, so this is the level length.'; }
    else hint = 'One end is on the floor and the other on the ceiling. Pick the length you need.';
  }
  doc.items.push(m); selected = m.id; save();
  mode.a = null; hoverPt = null; paintBar(); refreshList(); redraw();
  openCard(m, hint);
}
// Seen from above, a floor and a ceiling point look the same, so a width measured there can quietly become a slope: a
// 2.44 m corridor read 3.65 m. The same when one end is on the floor and the other on the ceiling, in any view.
function heightsApart(m, fromAbove) {
  const p = rawParts(m.a, m.b), on = (q, z) => Math.abs(q[2] - z) < 0.15, floor = CAM.floorZ, ceil = CAM.ceilZ;
  if (m.lock || p.h < 0.3) return false;   // straight up or down: a height
  return fromAbove ? p.v > 0.15 : (on(m.a, floor) && on(m.b, ceil)) || (on(m.a, ceil) && on(m.b, floor));
}
// the video frame whose camera is closest to 2.5 m from the measurement's middle (close enough to see it, not on top of it)
function viewFrame(m) {
  const mid = midOf(m); let best = 0, bs = Infinity;
  for (let i = 0; i < V.N; i += 3) { const s = Math.abs(Math.hypot(fx(i) - mid[0], fy(i) - mid[1]) - 2.5); if (s < bs) { bs = s; best = i; } }
  return best;
}
let hoverRaf = 0, hoverXY = null;
function hoverAt(x, y, view, ev) {
  hoverXY = { x, y, view, ev: { pointerType: ev && ev.pointerType } };
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => {
    hoverRaf = 0; if (!mode || !hoverXY) return;
    const h = pickPoint(hoverXY.x, hoverXY.y, hoverXY.view, hoverXY.ev, mode.a);
    hoverPt = h ? { ...h, view: hoverXY.view } : null; paintBar(); redraw();
  });
}
const refreshHover = () => { if (mode && hoverXY) hoverAt(hoverXY.x, hoverXY.y, hoverXY.view, hoverXY.ev); else paintBar(); };

// ---------------- drawing (shared by the 360 view and the cloud) ----------------
function seg2(ctx, A, B, color, w = 2.5) {
  ctx.beginPath(); ctx.moveTo(A[0], A[1]); ctx.lineTo(B[0], B[1]); ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = w + 3; ctx.stroke();
  ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke();
}
function poly(ctx, pts, color, w = 2.5, dash = null) {
  ctx.beginPath(); pts.forEach((s, k) => k ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]));
  if (dash) ctx.setLineDash(dash);
  ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = w + 3; ctx.stroke(); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke();
  ctx.setLineDash([]);
}
function dot(ctx, S, color, r = 5) { ctx.beginPath(); ctx.arc(S[0], S[1], r, 0, 7); ctx.fillStyle = color; ctx.strokeStyle = '#000b'; ctx.lineWidth = 2; ctx.fill(); ctx.stroke(); }
function ring(ctx, S, r = 10, color = '#fff') { ctx.beginPath(); ctx.arc(S[0], S[1], r, 0, 7); ctx.strokeStyle = '#000a'; ctx.lineWidth = 4; ctx.stroke(); ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke(); }
function midMark(ctx, S, color, r) {   // a small diamond on the middle of a line: it can be grabbed
  ctx.beginPath(); ctx.moveTo(S[0], S[1] - r); ctx.lineTo(S[0] + r, S[1]); ctx.lineTo(S[0], S[1] + r); ctx.lineTo(S[0] - r, S[1]); ctx.closePath();
  ctx.fillStyle = color; ctx.strokeStyle = '#000b'; ctx.lineWidth = 1.5; ctx.fill(); ctx.stroke();
}
// where a label goes: above S (below with below = true), kept on screen
function labelBox(ctx, S, lines, below = false) {
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif'; const w1 = ctx.measureText(lines[0]).width;
  ctx.font = '11px "Segoe UI", system-ui, sans-serif'; const w2 = lines[1] ? ctx.measureText(lines[1]).width : 0;
  const W = ctx.canvas.clientWidth || innerWidth, H = ctx.canvas.clientHeight || innerHeight;
  const w = Math.max(w1, w2) + 14, h = lines[1] ? 36 : 22;
  return { x: Math.max(4, Math.min(W - w - 4, S[0] - w / 2)), y: Math.max(4, Math.min(H - h - 4, below ? S[1] + 12 : S[1] - h - 10)), w, h };
}
function label(ctx, S, lines, color, below = false, box = labelBox(ctx, S, lines, below)) {
  const { x, y, w, h } = box;
  ctx.fillStyle = 'rgba(12,14,20,.88)'; ctx.strokeStyle = color; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, 6) : ctx.rect(x, y, w, h); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = '600 13px "Segoe UI", system-ui, sans-serif'; ctx.fillText(lines[0], x + 7, y + 16);
  if (lines[1]) { ctx.fillStyle = '#c9ced8'; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; ctx.fillText(lines[1], x + 7, y + 30); }
  return box;
}
const nameOf = m => `#${m.num}${m.label ? ' ' + m.label : ''}`;
// selected (or hovered): the whole story; the others: just the number and the distance
const labelLines = (m, full) => { const p = partsOf(m);
  return full && card && card.id === m.id && !drag ? [`${m.label || '#' + m.num} · ${fmtLen(p.d)}`] : full ? [`${nameOf(m)}: ${fmtLen(p.d)} ${plusMinus(m)}`, `${m.was ? 'from the earlier map · ' : ''}across ${fmtLen(p.h)} · up/down ${fmtLen(p.v)}${m.lock ? ' · ' + m.lock : ''}`] : [`${nameOf(m)} · ${fmtLen(p.d)}${m.was ? ' · earlier map' : ''}`]; };
// a sloping measurement, selected: its across and up/down parts as a dashed right angle (the corner under the higher end)
function legsOf(m) {
  const p = parts(m.a, m.b); if (p.v < 0.08 || p.h < 0.08) return null;
  const lo = m.a[2] <= m.b[2] ? m.a : m.b, hi = lo === m.a ? m.b : m.a;
  return [lo, [hi[0], hi[1], lo[2]], hi];
}
// one view's drawing of all measurements: P(world) -> screen or null, line(a, b) -> screen polyline or null
function drawAll(ctx, view, P, line) {
  const cam = view === '360' ? SC.camAt(st.frame) : null;
  const order = [...placed(), ...doc.items].filter(m => shownIn(m, view, cam)).sort((p, q) => (p.id === selected) - (q.id === selected));   // the selected one on top
  const g = drag && drag.view === view ? drag : !drag && hoverGrab && hoverGrab.view === view && !(mode && mode.a) ? hoverGrab : null;
  const labels = [];
  for (const m of order) {
    const sel = m.id === selected, color = sel ? COL_SEL : m.was ? COL_OLD : COL, pts = line(m.a, m.b); if (!pts) continue;
    poly(ctx, pts, color, sel ? 3 : 2.5, m.was ? [9, 6] : null);
    const L = sel && legsOf(m), was = sel && !m.was && clicked(m);
    if (was && was !== m) { const l0 = line(was.a, was.b), K2 = legsOf(was); if (l0) poly(ctx, l0, color, 1.5, [5, 4]); if (K2) for (const q of [line(K2[0], K2[1]), line(K2[1], K2[2])]) if (q) poly(ctx, q, color, 1.5, [5, 4]); poly(ctx, pts, color, 3); }   // what was clicked stays in view while another length is picked
    if (L) { const l1 = line(L[0], L[1]), l2 = line(L[1], L[2]); if (l1) poly(ctx, l1, color, 1.5, [5, 4]); if (l2) poly(ctx, l2, color, 1.5, [5, 4]); }
    const A = P(m.a), B = P(m.b); if (A) dot(ctx, A, color, sel ? 6 : 5); if (B) dot(ctx, B, color, sel ? 6 : 5);
    const Mp = P(midOf(m)), M = Mp || pts[pts.length >> 1];
    if (sel && Mp) midMark(ctx, M, color, 5);
    // the label only where its middle is on screen (labels of lines running off screen piled up at the edges)
    const W = ctx.canvas.clientWidth || innerWidth, H = ctx.canvas.clientHeight || innerHeight, inView = Mp && Mp[0] > 30 && Mp[0] < W - 30 && Mp[1] > 30 && Mp[1] < H - 30;
    const full = sel || !!(g && g.m === m);
    if (inView && !(drag && drag.m === m && drag.moved)) labels.push({ M, lines: labelLines(m, full), color, first: full, old: !!m.was });
  }
  // labels: the selected / hovered one first, then the others (an earlier map's last) where they do not cover one already drawn
  const taken = [], hit = (a, b) => a.x < b.x + b.w + 3 && b.x < a.x + a.w + 3 && a.y < b.y + b.h + 3 && b.y < a.y + a.h + 3;
  for (const L of [...labels.filter(l => l.first), ...labels.filter(l => !l.first && !l.old), ...labels.filter(l => !l.first && l.old)]) {
    const box = labelBox(ctx, L.M, L.lines);
    if (!L.first && taken.some(t => hit(t, box))) continue;
    taken.push(label(ctx, L.M, L.lines, L.color, false, box));
  }
  if (g) {   // what a press would move (hover), or what is being moved: a ring, and live numbers while dragging
    const m = g.m, Pt = g.part === 'mid' ? midOf(m) : m[g.part], S = P(Pt);
    if (S) {
      ring(ctx, S, 10, drag && drag.lock ? COL_LOCK : '#fff');
      const p = partsOf(m);
      if (g === drag && drag.moved) label(ctx, S, [`${nameOf(m)}: ${fmtLen(p.d)} ${plusMinus(m)}`, g.part === 'mid' ? `ends ${above(m.a).toFixed(2)} m and ${above(m.b).toFixed(2)} m above the floor`
        : `across ${fmtLen(p.h)} · up/down ${fmtLen(p.v)}${drag.lock ? ' · ' + drag.lock : drag.onEnd ? ` · on #${drag.onEnd}'s end` : ''}`], COL_SEL, true);
      else if (g !== drag) label(ctx, S, [g.part === 'mid' ? 'Drag: raise or lower the whole line' : 'Drag: move this end onto another surface', g.part === 'mid' ? 'on the floor plan it moves flat' : 'Shift: keep it level / vertical with the other end'], '#fff', true);
    }
  }
  if (!mode || (card && !mode.a)) return;
  if (EDG && opts.edges) EDG.draw(ctx, view, P, line);
  const hv = hoverPt && hoverPt.view === view ? hoverPt : null, lockCol = hv && hv.lock ? COL_LOCK : '#fff';
  if (!mode.a) { if (hv) { const S = P(hv.p); if (S) { dot(ctx, S, hv.src === 'plane' ? '#ff9f43' : '#fff', 4); if (hv.snapped === 'end' || hv.snapped === 'edge') ring(ctx, S, 9, COL_LOCK); if (hv.snapped === 'edge') label(ctx, S, [EDG.label(hv.kind)], COL_LOCK, true); } } return; }
  const A = P(mode.a.p); if (A) { dot(ctx, A, '#fff', 6); ring(ctx, A, 10); }
  if (hv) {
    const pts = line(mode.a.p, hv.p), S = P(hv.p);
    if (pts) poly(ctx, pts, lockCol, 2, [6, 4]);
    if (S) { dot(ctx, S, lockCol, 4); if (hv.snapped === 'end' || hv.snapped === 'edge') ring(ctx, S, 9, COL_LOCK);
      label(ctx, S, [`${fmtLen(dist(mode.a.p, hv.p) * K())} ±${Math.round(errAB(mode.a.err, hv.err) * 100)} cm`, ...(hv.lock ? [hv.lock] : hv.snapped === 'end' ? [`on #${hv.ref}'s end`] : hv.snapped === 'edge' ? [`on the ${EDG.label(hv.kind)}`] : [])], lockCol); }
  }
}
// which measurements a view draws: all of them (Show: all) or only the selected one; the 360 view leaves out far ones
function shownIn(m, view, cam) {
  if (m.id === selected) return true;
  if (!showAll) return false;
  if (view !== '360') return true;
  const mid = midOf(m); cam = cam || SC.camAt(st.frame);
  return Math.hypot(mid[0] - cam.x, mid[1] - cam.y) <= SHOW_NEAR;
}

// ---------------- 360 view ----------------
const ovc = mk('canvas'); ovc.id = 'msOv'; $('ov').after(ovc);
function sizeOv() { const dpr = window.devicePixelRatio || 1, w = Math.round(ovc.clientWidth * dpr), h = Math.round(ovc.clientHeight * dpr); if (ovc.width !== w || ovc.height !== h) { ovc.width = w; ovc.height = h; } return dpr; }
// a segment clipped to what is in front of the 360 camera, projected; null if all of it is behind
function segOn360(a, b) {
  const n = 24, pts = [];
  for (let k = 0; k <= n; k++) { const t = k / n, s = SC.project([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); if (s) pts.push(s); }
  return pts.length >= 2 ? pts : null;
}
function draw360() {
  const dpr = sizeOv(), ctx = ovc.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, ovc.clientWidth, ovc.clientHeight);
  if (cloudFull()) return;
  drawAll(ctx, '360', p => SC.project(p), segOn360);
}
function redraw() { draw360(); V.drawMap(); if (C) C.redraw(); }

// ---------------- point cloud ----------------
function segOnCloud(a, b) {   // like the 360 view: the part in front of the eye (robot and free views stand among the points)
  const n = 16, pts = [];
  for (let k = 0; k <= n; k++) { const t = k / n, s = C.project([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]); if (s) pts.push(s); }
  return pts.length >= 2 ? pts : null;
}
if (C) {
  C.extraLines = () => [];   // the measurements are drawn on the overlay with the labels (same look as the 360 view)
  C.afterDraw = (ctx, project) => drawAll(ctx, 'cloud', project, segOnCloud);
  C.click = ev => {
    if (mode) { clickAt(ev.clientX, ev.clientY, 'cloud', ev); return true; }
    const g = grabCloud(ev, true); if (g) { select(g.m); return true; }
    return false;
  };
  C.hover = ev => {
    if (mode) { hoverAt(ev.clientX, ev.clientY, 'cloud', ev); return; }
    if (ev.pointerType !== 'mouse' || drag) return;
    const h = grabCloud(ev, false), was = hoverGrab;
    hoverGrab = h ? { ...h, view: 'cloud' } : null; C.canvas.style.cursor = h ? 'move' : '';
    if (!sameGrab(was, hoverGrab)) C.redraw();
  };
  C.busy = () => !!mode || !!hoverGrab;
  C.grab = ev => grabStart(ev, 'cloud');
  C.beforeToggle = toCloud => { carry = selected && onScreen(findAny(selected), toCloud ? '360' : 'cloud') && !(toCloud === false && C.view === 'robot') ? selected : null; };
  C.onToggle = () => {
    hoverPt = null; hoverGrab = null; paintBar(); draw360();
    const m = carry && findAny(carry); carry = null;
    if (m) jump(m);   // the selected measurement stays in view in the other mode
  };
}
let carry = null;
const byId = id => doc.items.find(m => m.id === id) || null;   // measured on this map
const findAny = id => byId(id) || placed().find(m => m.id === id) || null;
// one from an earlier map that is not lined up with this one: no place here, but its card has the length, the name and Delete
function apart(id) {
  for (const e of earlier()) { const q = !linkOf(e) && e.items.find(o => o.id === id); if (q) return { ...q, was: q, k: scaleOf(e.calib), apart: e.map }; }
  return null;
}
const look = id => findAny(id) || apart(id);
const sameGrab = (a, b) => (!a && !b) || (a && b && a.m === b.m && a.part === b.part);
function onScreen(m, view) {
  if (!m) return false;
  const S = view === 'cloud' ? C.project(midOf(m)) : SC.project(midOf(m)), W = innerWidth, H = innerHeight;
  return !!S && S[0] > W * 0.05 && S[0] < W * 0.95 && S[1] > H * 0.05 && S[1] < H * 0.95;
}

// ---------------- floor plan ----------------
const prevMap = hooks.afterMap;
hooks.afterMap = ctx => {
  if (prevMap) prevMap(ctx);
  const sel = findAny(selected);
  for (const m of [...placed(), ...doc.items]) {
    if (!showAll && m.id !== selected) continue;
    if (m.id === selected) continue;
    const A = [V.msx(m.a[0]), V.msy(m.a[1])], B = [V.msx(m.b[0]), V.msy(m.b[1])];
    const c = m.was ? COL_OLD : COL;
    poly(ctx, [A, B], c, 1.8, m.was ? [5, 4] : null); dot(ctx, A, c, 2.5); dot(ctx, B, c, 2.5);
  }
  if (sel) {   // the selected one on top, with its middle (it can be grabbed) and its distance
    const A = [V.msx(sel.a[0]), V.msy(sel.a[1])], B = [V.msx(sel.b[0]), V.msy(sel.b[1])], M = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    poly(ctx, [A, B], COL_SEL, 2.2, sel.was ? [5, 4] : null); dot(ctx, A, COL_SEL, 3.2); dot(ctx, B, COL_SEL, 3.2); midMark(ctx, M, COL_SEL, 3.5);
    if (!(drag && drag.view === 'plan')) chip(ctx, M, `#${sel.num} ${fmtLen(partsOf(sel).d)}`);
  }
  if (drag && drag.view === 'plan') {   // what is being dragged: a ring on it and the live numbers
    const m = drag.m, P = drag.part === 'mid' ? midOf(m) : m[drag.part], S = [V.msx(P[0]), V.msy(P[1])], p = partsOf(m), s = drag.snap;
    ctx.beginPath(); ctx.arc(S[0], S[1], 7, 0, 7); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
    if (drag.part === 'mid') label(ctx, S, [`${fmtLen(p.d)} ${plusMinus(m)}`, `moved ${fmtLen(Math.hypot(m.a[0] - s.a[0], m.a[1] - s.a[1]))} · heights kept`], COL_SEL);
    else label(ctx, S, [`${fmtLen(p.d)} ${plusMinus(m)}`, `was ${fmtLen(partsOf({ ...m, ...s }).d)} · height kept`], COL_SEL);
  }
};
function chip(ctx, S, text) {   // a small distance tag on the plan
  ctx.font = '600 11px "Segoe UI", system-ui, sans-serif'; const w = ctx.measureText(text).width + 10, W = ctx.canvas.clientWidth || 300;
  const x = Math.max(2, Math.min(W - w - 2, S[0] - w / 2)), y = S[1] - 22;
  ctx.fillStyle = 'rgba(12,14,20,.88)'; ctx.strokeStyle = COL_SEL; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, 16, 4) : ctx.rect(x, y, w, 16); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.fillText(text, x + 5, y + 12);
}

// ---------------- selecting, dragging ----------------
const planPx = () => (T.map.res || 0.05) / (V.mScale * V.mv.z);   // metres per CSS pixel of the plan now
const snapOf = m => ({ a: m.a, b: m.b, ea: m.ea, eb: m.eb, srcA: m.srcA, srcB: m.srcB, lock: m.lock, ...(m.line ? { line: m.line } : {}), ...(m.was ? { k: m.k } : {}) });
const restore = (m, s) => { Object.assign(m, s); for (const k of ['lock', 'line']) if (!s[k]) delete m[k]; };
const midOf = m => [0, 1, 2].map(k => (m.a[k] + m.b[k]) / 2);
// how an end was placed: 'plan' (moved across the plan), 'height' (moved up/down), 'plan+height'; else where it was picked
const withSrc = (src, how) => { const p = /plan/.test(src) || how === 'plan', h = /height/.test(src) || how === 'height'; return p && h ? 'plan+height' : p ? 'plan' : h ? 'height' : src; };
function setEnd(m, end, p, err, src) { m[end] = p; if (end === 'a') { m.ea = err; m.srcA = src; } else { m.eb = err; m.srcB = src; } }
// while Across or Height is picked, a drag moves the clicked line, and the picked length follows it
function setEnds(m, s, ends) {   // ends: [[end, point, error, source], ...], s: the measurement before the drag (snapOf)
  if (!s.line) { for (const e of ends) setEnd(m, ...e); return; }
  const line = { ...s.line }; for (const e of ends) setEnd(line, ...e);
  take(m, s.lock === 'level' ? 'across' : 'height', line);
}
function afterEdit(m) { if (m.view === 'cloud') m.frame = viewFrame(m); save(); refreshList(); redraw(); }
function resetEnds(m) {
  if (!m.picked) return;
  remember('reset #' + m.num);
  if (m.was) {
    const { picked, ...q } = m.was; restore(q, picked); if (q.view === 'cloud') q.frame = viewFrame({ ...m, a: m.picked.a, b: m.picked.b });
    replaceOld(m, q); save(); refreshList(); redraw(); return;
  }
  if (m.from) {   // measured on an earlier map until its end was moved: back there, with that map's tape correction
    const { from, picked: _here, ...q } = m, { map, picked, calib, ...first } = from; restore(q, picked || first);
    doc.items = doc.items.filter(o => o !== m); doc.earlier = [...(doc.earlier || [])];
    const k = doc.earlier.findIndex(e => e.map === map);
    if (k < 0) doc.earlier.push({ map, ...(calib ? { calib } : {}), items: [q] }); else doc.earlier[k] = { ...doc.earlier[k], items: [...doc.earlier[k].items, q].sort((x, y) => x.num - y.num) };
    save(); refreshList(); redraw(); return;
  }
  restore(m, m.picked); delete m.picked;
  afterEdit(m);
}
function select(m) { selected = m ? m.id : null; refreshList(); redraw(); if (m) openCard(m); else closeCard(); const row = m && list.querySelector(`.ms-item[data-id="${m.id}"]`); if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' }); }
// distance from S to the screen segment A-B, and where along it (0..1)
function toSeg(S, A, B) {
  const dx = B[0] - A[0], dy = B[1] - A[1], L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, ((S[0] - A[0]) * dx + (S[1] - A[1]) * dy) / L2)) : 0;
  return { d: Math.hypot(A[0] + dx * t - S[0], A[1] + dy * t - S[1]), t };
}
// what is under the pointer: an end ('a' / 'b', the selected measurement first, then the nearest), else the line of a
// measurement ('mid', where lineOk(m, S, pts) allows it): { m, part }
function grabOn(ms, S, reach, ends, line, lineOk = () => true) {
  let best = null, bd = reach;
  for (const m of ms) {
    const E = ends(m); if (!E) continue;
    for (const end of ['a', 'b']) {
      if (!E[end]) continue;
      const d = Math.hypot(E[end][0] - S[0], E[end][1] - S[1]) - (m.id === selected ? 3 : 0);
      if (d < bd) { bd = d; best = { m, part: end }; }
    }
  }
  if (best) return best;
  bd = reach * 0.8;
  for (const m of ms) {
    const pts = line(m); if (!pts || !lineOk(m, S, pts)) continue;
    for (let k = 1; k < pts.length; k++) {
      const d = toSeg(S, pts[k - 1], pts[k]).d - (m.id === selected ? 2 : 0);
      if (d < bd) { bd = d; best = { m, part: 'mid' }; }
    }
  }
  return best;
}
function grabPlan(ev, tap = false) {
  if (!showAll && !selected) return null;
  const r = V.mapCv.getBoundingClientRect();
  const S = V.screenToMapPx ? V.screenToMapPx(ev.clientX - r.left, ev.clientY - r.top) : [ev.clientX - r.left, ev.clientY - r.top];
  const P = p => [V.msx(p[0]), V.msy(p[1])];
  const mouse = ev.pointerType === 'mouse';
  // One from an earlier map is moved by a finger only once it is selected, so that a swipe or pinch over it still moves the
  // plan, and a note's pin on top of it still opens (a tap selects it, see mapClick below).
  const free = m => m.id === selected || (!m.was || tap || (mouse && !(NT.pinAt && NT.pinAt(ev))));
  const ms = [...doc.items, ...placed()].filter(m => (showAll || m.id === selected) && free(m));
  // the line only near its middle (its middle third, or 14 px around the middle of a short one), and for a finger only
  // on the selected one: the rest of the line stays free for the path under it, panning and pinching
  const middle = (m, S, [A, B]) => (mouse || m.id === selected) && (Math.abs(toSeg(S, A, B).t - 0.5) <= 1 / 6 || Math.hypot(S[0] - (A[0] + B[0]) / 2, S[1] - (A[1] + B[1]) / 2) <= 14);
  return grabOn(ms, S, mouse ? 8 : 16, m => ({ a: P(m.a), b: P(m.b) }), m => [P(m.a), P(m.b)], middle);
}
function endAt(ev) { const g = grabPlan(ev); return g && g.part !== 'mid' ? { m: g.m, end: g.part } : null; }   // kept for older checks
// in the 360 view or the cloud: mouse, any drawn one; finger, the selected one (any = true: a tap that selects)
function grab3d(ev, view, any) {
  if (view === 'cloud' ? !cloudOn() : cloudFull()) return null;
  const cam = view === '360' ? SC.camAt(st.frame) : null, P = projIn(view), line = view === 'cloud' ? m => segOnCloud(m.a, m.b) : m => segOn360(m.a, m.b);
  const r = view === 'cloud' ? C.canvas.getBoundingClientRect() : { left: 0, top: 0 };
  const ms = [...doc.items, ...placed()].filter(m => shownIn(m, view, cam) && (any || ev.pointerType === 'mouse' || m.id === selected));
  return grabOn(ms, [ev.clientX - r.left, ev.clientY - r.top], ev.pointerType === 'mouse' ? 9 : 20, m => ({ a: P(m.a), b: P(m.b) }), line);
}
const grab360 = (ev, any) => grab3d(ev, '360', any), grabCloud = (ev, any) => grab3d(ev, 'cloud', any);

const prevMapClick = hooks.mapClick;
hooks.mapClick = ev => {
  if (prevMapClick && prevMapClick(ev)) return true;   // a note's pin first
  const g = NT.drawing || (window.__rooms && window.__rooms.mode) ? null : grabPlan(ev, true); if (!g || !g.m.was) return false;
  jump(g.m); return true;
};
const prevGrab = hooks.mapGrab;
hooks.mapGrab = (ev, peek) => {
  // also while measuring (D): the plan takes no measuring clicks, so a measurement there can still be picked and moved
  const busy = NT.drawing || (window.__rooms && window.__rooms.mode);
  const h = busy || drag ? null : grabPlan(ev);
  if (!h) return prevGrab ? prevGrab(ev, peek) : null;
  const m = h.m, part = m.line && m.lock === 'vertical' ? 'mid' : h.part, name = `#${m.num} ${m.label ? m.label + ', ' : ''}${fmtLen(partsOf(m).d)}`;   // a picked height is one spot on the plan
  if (peek) return part === 'mid' ? `${name}: drag the middle to move the whole measurement (flat, heights kept)`
    : `${name}: drag this end to move it (flat, height kept; drag it in the 360 view or the cloud to put it on another surface)`;
  const r = V.mapCv.getBoundingClientRect(), P = part === 'mid' ? midOf(m) : m[part];
  const [sx, sy] = V.screenToMapPx ? V.screenToMapPx(ev.clientX - r.left, ev.clientY - r.top) : [ev.clientX - r.left, ev.clientY - r.top];
  drag = { m, part, view: 'plan', snap: snapOf(m), hadPicked: m.picked, from: P, moved: false, cancelled: false,
    dx: V.msx(P[0]) - sx, dy: V.msy(P[1]) - sy };   // grab offset: nothing jumps to the pointer
  selected = m.id; refreshList(); redraw();
  return {
    move(e) {
      if (!drag || drag.cancelled) return;
      const rr = V.mapCv.getBoundingClientRect();
      const [ux, uy] = V.screenToMapPx ? V.screenToMapPx(e.clientX - rr.left, e.clientY - rr.top) : [e.clientX - rr.left, e.clientY - rr.top];
      const w = V.unrotToWorld ? V.unrotToWorld(ux + drag.dx, uy + drag.dy) : V.mapToWorld(ux + drag.dx, uy + drag.dy);
      if (!drag.moved && Math.hypot(V.msx(w.x) - V.msx(drag.from[0]), V.msy(w.y) - V.msy(drag.from[1])) < 3) return;   // a click, not a drag
      drag.moved = true; if (m.was && part !== 'mid') m.k = K();   // measured again, on this map
      // placed by eye on the plan: half a plan grid cell or half a screen pixel, whichever is coarser, on top of the 3 cm cloud grid
      const err = r3(Math.hypot(GRID / 2, Math.max(T.map.res || 0.05, planPx()) / 2)), s = drag.snap, L = s.line || s, by = (end, x, y) => [end, [r3(x), r3(y), L[end][2]], part === 'mid' ? Math.max(end === 'a' ? L.ea : L.eb, err) : err, withSrc(end === 'a' ? L.srcA : L.srcB, 'plan')];
      if (part === 'mid') {
        const dx = w.x - drag.from[0], dy = w.y - drag.from[1];
        setEnds(m, s, ['a', 'b'].map(end => by(end, L[end][0] + dx, L[end][1] + dy)));
      } else setEnds(m, s, [by(part, w.x, w.y)]);
      redraw(); liveRow(m);
    },
    end(e, done) { endDrag(done, () => jump(m)); },
  };
};
function cancelDrag() { if (drag.moved) restore(drag.m, drag.snap); drag.cancelled = true; refreshList(); redraw(); }
function endDrag(done, onClick) {
  const d = drag; drag = null; if (!d) return;
  let m = d.m;
  if (!done || d.cancelled) { if (d.moved) restore(m, d.snap); if (dirty) save(); refreshList(); redraw(); return; }
  if (!d.moved) { if (dirty) save(); onClick(); return; }
  if (m.was) m = endOldDrag(d);
  else {
    if (!m.picked) m.picked = { ...d.snap };
    remember('move #' + m.num, doc.items.map(q => q === m ? { ...q, ...d.snap, picked: d.hadPicked } : q));
    if (!d.snap.lock) delete m.lock;
    afterEdit(m);
  }
  const p = partsOf(m);
  const what = d.part !== 'mid' ? 'End moved' : d.view === 'plan' ? 'Moved' : 'Raised or lowered';
  if (card && card.id === m.id) { card.hint = what + '.'; card.undo = true; paintCard(true); } else toast(`#${m.num}: ${what.toLowerCase()}, now ${fmtLen(p.d)} ${plusMinus(m)}`, 3500, { label: 'Undo', fn: undo });
}

// One from an earlier map was moved. The whole line: it goes back to its own map with its length. An end: that is a new
// reading on this map, so it joins this map's measurements and `from` keeps what was measured first.
function endOldDrag(d) {
  const { was, map, link, k, ...m } = d.m;
  remember('move #' + m.num);
  if (!d.snap.lock) delete m.lock;
  if (m.view === 'cloud') m.frame = viewFrame(m);
  if (d.part === 'mid') {
    // both ends by the same step, turned back to their own map, so the length stays exactly what it was
    const by = [0, 1, 2].map(i => m.a[i] - d.snap.a[i]), c = Math.cos(link.theta * D2R), s = Math.sin(link.theta * D2R), step = [c * by[0] + s * by[1], c * by[1] - s * by[0], by[2]].map(r3);
    const go = p => p.map((v, i) => r3(v + step[i]));
    replaceOld(d.m, { ...m, a: go(was.a), b: go(was.b), ...(was.line ? { line: { ...m.line, a: go(was.line.a), b: go(was.line.b) } } : {}), picked: was.picked || snapOf(was) });
  } else {
    const { k: before, ...first } = d.snap, { calib } = (doc.earlier || []).find(e => e.map === map) || {};
    replaceOld(d.m, null);
    const near = q => ({ ...q, a: q.a.map(r3), b: q.b.map(r3) });
    doc.items.push({ ...near(m), ...(m.line ? { line: near(m.line) } : {}), picked: m.picked || first, from: { map, ...snapOf(was), ...(was.picked ? { picked: was.picked } : {}), ...(calib ? { calib } : {}) } });
  }
  save(); refreshList(); redraw();
  return findAny(m.id);
}

// in the 360 view: the height where the pointer's ray passes the vertical line through xy (a spot on the plan)
function heightAt(x, y, xy) { return heightDir(st.frame, SC.screenToDir(x, y), xy); }
function heightDir(f, dir, xy) {
  const cam = SC.camAt(f), u = c2w(cam, dirToC(dir));
  const dx = xy[0] - cam.x, dy = xy[1] - cam.y, L = Math.hypot(dx, dy); if (L < 0.15) return null;   // straight above or below the camera
  const nu = (dx * u[0] + dy * u[1]) / L; if (nu < 0.03) return null;                              // pointing away from it
  const t = L / nu; return { z: cam.z + u[2] * t, range: Math.hypot(L, u[2] * t) };
}
const Z_LO = CAM.floorZ - 0.5, Z_HI = CAM.ceilZ + 1.0;
// A press on a measurement in the 360 view or the cloud. An end: onto the surface under the pointer (Level / Vertical
// or Shift: kept level with, or straight above, the other end; snaps to other measurements' ends). The middle: the
// whole line up and down. A press that does not move is a plain click: while measuring it places a point as usual,
// otherwise it selects that measurement.
function grabStart(ev, view) {
  // not while placing a second point: a click near another measurement is a point (snapped to its end) then
  const h = NT.drawing || drag || (mode && mode.a) ? null : grab3d(ev, view, false);
  if (!h) return null;
  const { m, part } = h, P = part === 'mid' ? midOf(m) : m[part];
  let z0 = null;
  if (part === 'mid') { z0 = vertAt(ev.clientX, ev.clientY, P, view); if (!z0) return null; }
  if (view === '360') pv.pause();
  drag = { m, part, view, snap: snapOf(m), hadPicked: m.picked, from: P, off: z0 ? P[2] - z0.z : 0, x: ev.clientX, y: ev.clientY, moved: false, cancelled: false, ev: { pointerType: ev.pointerType } };
  hoverGrab = null; const el = view === 'cloud' ? C.canvas : cv; el.style.cursor = part === 'mid' ? 'ns-resize' : 'move';
  let raf = 0, last = null;
  const step = () => {
    raf = 0; const e = last; if (!drag || drag.cancelled || !e) return;
    const s = drag.snap;
    if (part === 'mid') {
      const h2 = vertAt(e.clientX, e.clientY, drag.from, view); if (!h2) return;
      // dz, kept so that every moved end stays between just under the floor and just over the ceiling
      const L = s.line || s, zs = [L.a[2], L.b[2]], dz = Math.max(Z_LO - Math.min(...zs), Math.min(Z_HI - Math.max(...zs), h2.z + drag.off - drag.from[2]));
      const eye = r3(Math.hypot(GRID / 2, Math.max(0.02, h2.range * (view === '360' ? st.fov : C.cam.fov) * D2R / Math.max(1, innerWidth)) / 2));
      setEnds(m, s, ['a', 'b'].map(end => [end, [L[end][0], L[end][1], r3(L[end][2] + dz)], Math.max(end === 'a' ? L.ea : L.eb, eye), withSrc(end === 'a' ? L.srcA : L.srcB, 'height')]));
    } else {
      const other = part === 'a' ? 'b' : 'a', L = s.line || s, fixed = { p: L[other], err: other === 'a' ? L.ea : L.eb, src: other === 'a' ? L.srcA : L.srcB };
      const q = pickPoint(e.clientX, e.clientY, view, drag.ev, fixed, { m, part });
      if (!q) return;   // nothing under the pointer (open air, glass): the end stays where it was last
      setEnds(m, s, [[part, q.p.map(r3), q.err, q.src]]); drag.lock = q.lock || null; drag.onEnd = q.snapped === 'end' ? q.ref : null;
      if (s.line) { /* it stays the picked length */ } else if (q.lock) m.lock = q.lock; else delete m.lock;   // moved freely: no longer level / vertical by construction
    }
    redraw(); liveRow(m);
  };
  return {
    move(e) {
      if (!drag || drag.cancelled) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < (e.pointerType === 'mouse' ? 4 : 8)) return;   // a click, not a drag
      if (!drag.moved) { drag.moved = true; if (m.was && part !== 'mid') m.k = K(); selected = m.id; refreshList(); }
      last = { clientX: e.clientX, clientY: e.clientY }; if (!raf) raf = requestAnimationFrame(step);
    },
    end(e, done) {
      el.style.cursor = '';
      if (raf) { cancelAnimationFrame(raf); step(); }
      endDrag(done, () => {
        if (mode) { clickAt(e.clientX, e.clientY, view, e); return; }   // measuring: a click on a measurement still places a point
        select(m);
      });
    },
  };
}
const prevPanoGrab = hooks.panoGrab;
hooks.panoGrab = ev => grabStart(ev, '360') || (prevPanoGrab ? prevPanoGrab(ev) : null);
// hovering a measurement in the 360 view: a cursor and a ring on what would move
cv.addEventListener('pointermove', ev => {
  if (ev.buttons || drag || ev.pointerType !== 'mouse') return;
  if (mode) { hoverAt(ev.clientX, ev.clientY, '360', ev); }
  const h = NT.drawing || (mode && mode.a) ? null : grab360(ev, false), was = hoverGrab;
  hoverGrab = h ? { ...h, view: '360' } : null;
  cv.style.cursor = h ? (h.part === 'mid' ? 'ns-resize' : 'move') : '';
  if (!sameGrab(was, hoverGrab)) draw360();
});
cv.addEventListener('pointerleave', () => { if (hoverGrab && !drag) { hoverGrab = null; cv.style.cursor = ''; draw360(); } });

// ---------------- hooks into the 360 view and the keys ----------------
const prevClick = hooks.panoClick;
hooks.panoClick = ev => {
  if (mode) { clickAt(ev.clientX, ev.clientY, '360', ev); return true; }
  const h = NT.drawing ? null : grab360(ev, true);   // a tap on a measurement selects it (then a finger can drag it)
  if (h) { select(h.m); return true; }
  return prevClick ? prevClick(ev) : false;
};
const prevAfter = hooks.afterDraw;
hooks.afterDraw = () => { if (prevAfter) prevAfter(); draw360(); };
const typing = ev => /^(INPUT|TEXTAREA|SELECT)$/.test((ev.target && ev.target.tagName) || '') || (ev.target && ev.target.isContentEditable);
const prevKey = hooks.keydown;
hooks.keydown = ev => {
  const k = ev.key;
  const back = (ev.ctrlKey || ev.metaKey) && (k === 'z' || k === 'Z'), again = back ? ev.shiftKey : (ev.ctrlKey || ev.metaKey) && (k === 'y' || k === 'Y');
  if (drag && (k === 'Escape' || back)) { ev.preventDefault(); cancelDrag(); return true; }
  if ((back || again) && !typing(ev) && !NT.drawing && !(mode && mode.a) && (again ? redoStack : undoStack).length) { ev.preventDefault(); if (again) redo(); else undo(); return true; }
  if (k === 'Delete' && card && !typing(ev)) { ev.preventDefault(); if (drag) cancelDrag(); remove(look(card.id)); return true; }
  if (mode) {
    if (k === 'Escape') { stop(); return true; }
    if (k === 'Backspace') { ev.preventDefault(); mode.a = null; hoverPt = null; paintBar(); redraw(); return true; }
    if (k === 'd' || k === 'D') { stop(); return true; }
  } else if ((k === 'd' || k === 'D') && !NT.drawing && !NT.card) { start(); return true; }
  if ((k === 'Delete' || k === 'Backspace') && selected && !mode && !typing(ev) && !NT.card && !NT.drawing) { ev.preventDefault(); if (drag) cancelDrag(); remove(findAny(selected)); return true; }
  if (k === 'Escape' && selected) { select(null); return true; }
  return prevKey ? prevKey(ev) : false;
};
// Shift: Level / Vertical for the next point (the live preview follows)
addEventListener('keydown', ev => { if (ev.key === 'Shift' && !shift) { shift = true; refreshHover(); } });
addEventListener('keyup', ev => { if (ev.key === 'Shift' && shift) { shift = false; refreshHover(); } });
addEventListener('blur', () => { shift = false; });
btn.onclick = () => mode ? stop() : start();
window.addEventListener('resize', () => draw360());

// ---------------- go to a measurement (list, plan click, mode switch) ----------------
function jump(m, bare = false) {   // bare: without the card
  selected = m.id; const mid = midOf(m); if (!bare) setTimeout(() => { if (selected === m.id) openCard(findAny(m.id)); }, cloudOn() ? 0 : 250);
  if (cloudOn()) { frameInCloud(m); refreshList(); redraw(); return; }
  pv.pause(); V.seekFrame(m.frame);
  const cam = SC.camAt(m.frame), d = w2c(cam, mid[0] - cam.x, mid[1] - cam.y, mid[2] - cam.z), L = Math.hypot(...d);
  V.setView(Math.atan2(d[0], d[2]) / D2R, Math.asin(d[1] / L) / D2R);
  refreshList(); redraw();
}
// the cloud orbits the measurement: seen square-on from the side the robot passed, a little from above, all of it in view
function frameInCloud(m) {
  const mid = midOf(m), p = partsOf(m), cam = SC.camAt(m.frame);
  let side = [cam.x - mid[0], cam.y - mid[1]];
  if (p.h > 0.3) {   // square-on to the line, on the camera's side
    const n = [-(m.b[1] - m.a[1]) / p.h, (m.b[0] - m.a[0]) / p.h]; side = n[0] * side[0] + n[1] * side[1] >= 0 ? n : [-n[0], -n[1]];
  }
  C.flyTo(mid);
  const need = Math.max(p.d, 0.6) * 0.75 / Math.tan((C.cam.fov || 55) * D2R / 2) + 0.5;
  C.cam.dist = Math.max(3, Math.min(40, need));
  C.cam.yaw = Math.atan2(side[1], side[0]) / D2R; C.cam.pitch = p.v > p.h ? 12 : 28;
  C.redraw(); if (C.paint) C.paint();
}

// ---------------- list ----------------
function refreshList() {
  NT.setMeasured(doc.items.length + earlier().reduce((n, e) => n + e.items.length, 0));
  bShow.textContent = showAll ? 'Show only the selected line' : 'Show every line'; paintClear();
  list.innerHTML = '';
  if (!doc.items.length && !earlier().length) list.append(mk('div', 'ms-empty', 'Nothing measured yet. Press + Measure, then click two points on the picture.'));
  for (const m of [...doc.items].reverse()) list.append(rowOf(m));
  // measured before this visit was processed on another map (lib/mapframe.mjs)
  for (const e of earlier()) {
    const L = linkOf(e), off = L && L.rms ? ` The two maps match to about ${Math.max(1, Math.round(L.rms * 100))} cm, so an end can sit that far from the wall here.` : '';
    list.append(mk('div', 'ms-origin', L
      ? `From the earlier map ${e.map}. Drawn dashed at the same place on this map, with the length measured then.${off}`
      : `From the earlier map ${e.map}. Not drawn, because that map is not lined up with this one. The lengths still hold. To draw them: in Wizard, Map a floor, line the two maps up and accept, then Refresh runs on the site.`));
    for (const q of e.items) list.append(L ? rowOf(placed().find(o => o.was === q)) : rowOf({ ...q, was: q, k: scaleOf(e.calib) }, false));
  }
}
function rowOf(m, here = true) {   // here: it has a place on this map
  const p = partsOf(m), sel = here && m.id === selected, row = mk('div', 'ms-item' + (m.was ? ' ms-earlier' : '') + (sel ? ' sel' : ''));
  const go = () => { if (tight()) NT.toggleList(false); if (here) jump(m); else { selected = null; pv.pause(); V.seekFrame(m.frame); refreshList(); redraw(); openCard(look(m.id)); } };   // no place on this map: still the moment it was measured at
  const top = mk('div', 'ms-top'), wide = errOf(m) > GRID + 0.004;
  top.append(mk('span', 'ms-num', '#' + m.num), mk('span', 'ms-name' + (m.label ? '' : ' none'), m.label || 'No name'), mk('b', 'ms-d', fmtLen(p.d)), ...(wide ? [mk('span', 'ms-pm', plusMinus(m))] : []));
  row.tabIndex = 0;
  row.title = here && cloudOn() ? 'Show in the cloud' : `Jump to ${fmt(m.frame / FPS)}`;
  row.onkeydown = e => {
    if (e.target !== row || !['Enter', ' '].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation(); go();
  };
  row.dataset.id = m.id; row.append(top);
  if (Number.isFinite(m.tape_m)) row.append(mk('div', 'ms-det', tapeText(m).slice(3)));
  row.onclick = go;
  return row;
}
// the tape length typed in the tape check (tapecheck.js) and how far the viewer is off from it
const offCm = m => Math.round((partsOf(m).d - m.tape_m) * 1000) / 10;
const tapeText = m => Number.isFinite(m.tape_m) ? ` · tape ${fmtLen(m.tape_m)}, viewer ${offCm(m) > 0 ? '+' : offCm(m) < 0 ? '−' : '±'}${Math.abs(offCm(m)).toFixed(1)} cm` : '';
const howMade = m => m.view === 'cloud' ? 'measured on the cloud' : m.view === 'both' ? 'measured on the 360 view and the cloud' : `measured on the 360 view at ${fmt(m.frame / FPS)}`;
function detText(m) {
  const p = partsOf(m);
  return `across ${fmtLen(p.h)} · up/down ${fmtLen(p.v)} · ends ${above(m.a).toFixed(2)} m and ${above(m.b).toFixed(2)} m above the floor · ${howMade(m)}` +
    (m.lock ? ` · ${m.lock}` : '') + tapeText(m) +
    (m.srcA === 'plane' || m.srcB === 'plane' ? ' · one end on the floor/ceiling height, not on lidar points' : '') +
    (/plan/.test(m.srcA) || /plan/.test(m.srcB) ? ' · moved on the floor plan' : '') +
    (/height/.test(m.srcA) || /height/.test(m.srcB) ? ' · height set in the 360 view' : '');
}
function liveRow(m) {   // while dragging: just the numbers of that row, so the list does not flicker
  const row = list.querySelector(`.ms-item[data-id="${m.id}"]`); if (!row) return;
  const p = partsOf(m);
  row.querySelector('.ms-d').textContent = fmtLen(p.d); if (card && card.id === m.id) paintCard();
}
bShow.onclick = () => { showAll = !showAll; refreshList(); redraw(); };
bCsv.onclick = () => {
  const q = s => `"${String(s).replace(/"/g, '""')}"`, rows = [['number', 'label', 'distance_m', 'plus_minus_m', 'horizontal_m', 'vertical_m', 'video_time', 'frame', 'measured_in',
    'ax', 'ay', 'az', 'bx', 'by', 'bz', 'a_on', 'b_on', 'created', 'cloud_source', 'tape_m', 'viewer_minus_tape_m', 'map_distance_m', 'scale_applied']];
  for (const m of doc.items) { const p = parts(m.a, m.b), t = Number.isFinite(m.tape_m); rows.push([m.num, q(m.label || ''), p.d.toFixed(3), errOf(m).toFixed(3), p.h.toFixed(3), p.v.toFixed(3), fmt(m.frame / FPS), m.frame, m.view, ...m.a, ...m.b, m.srcA, m.srcB, m.created, q(SOURCE),
    t ? m.tape_m.toFixed(3) : '', t ? (p.d - m.tape_m).toFixed(3) : '', dist(m.a, m.b).toFixed(3), K()]); }
  for (const e of earlier()) for (const m of e.items) { const k = scaleOf(e.calib), d = dist(m.a, m.b), p = rawParts(m.a, m.b), t = Number.isFinite(m.tape_m); rows.push([m.num, q(m.label || ''), (d * k).toFixed(3), errOf(m).toFixed(3), (p.h * k).toFixed(3), (p.v * k).toFixed(3), fmt(m.frame / FPS), m.frame, m.view, ...m.a, ...m.b, m.srcA, m.srcB, m.created, q('Earlier map ' + e.map),
    t ? m.tape_m.toFixed(3) : '', t ? (d * k - m.tape_m).toFixed(3) : '', d.toFixed(3), k]); }
  const a = mk('a'); a.href = URL.createObjectURL(new Blob([rows.map(r => r.join(',')).join('\r\n')], { type: 'text/csv' }));
  a.download = `${T.id || 'session'}_measurements.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

// ---------------- delete and undo ----------------
// A step is what the measurements were before and after it. Undo puts back only what differs between the two, so
// nothing that was typed or measured elsewhere goes with it. remember() is called before a change, save() after it.
const stateNow = (items = doc.items) => JSON.stringify({ items, earlier: doc.earlier, calib: doc.calib });
function settle() { const top = undoStack.at(-1); if (top && !top.to) { top.to = stateNow(); if (top.to === top.from) undoStack.pop(); } }
function remember(what, items) {
  if (toastEl.classList.contains('act')) toastEl.classList.remove('on', 'act'); if (card) { card.undo = false; cardEl.querySelector('.mc-hint button')?.remove(); }   // that Undo was for the change before this one
  settle(); undoStack.push({ what, from: stateNow(items), to: null }); if (undoStack.length > 100) undoStack.shift(); redoStack = []; }
const alike = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const placesIn = d => new Map([...(d.items || []).map((m, k) => [m.id, { map: null, k, m }]), ...(d.earlier || []).flatMap(e => e.items.map((m, k) => [m.id, { map: e.map, k, m, calib: e.calib }]))]);
// Makes on the current measurements the change that led from one state to another: field by field, so it can be made
// on measurements that have changed otherwise since (undo, redo, and a save that meets someone else's).
// late: the change was made a while ago. What someone else has changed since then stays as they left it.
const PLACE = new Set(['a', 'b', 'ea', 'eb', 'srcA', 'srcB', 'lock', 'line', 'picked', 'rays', 'view', 'frame', 'from']);   // these belong together
const changed = (f, g) => [...new Set([...Object.keys(f), ...Object.keys(g)])].filter(k => !alike(f[k], g[k]));
// the same object with other contents: the tape check, a name being typed and a drag hold on to it
const become = (m, next) => { for (const k of Object.keys(m)) if (!(k in next)) delete m[k]; return Object.assign(m, next); };
function patch(from, to, late = false) {
  const F = placesIn(from), G = placesIn(to), added = new Set();
  const listOf = (map, calib) => {
    if (map === null) return doc.items;
    let e = (doc.earlier || []).find(q => q.map === map); if (!e) (doc.earlier = doc.earlier || []).push(e = { map, ...(calib ? { calib } : {}), items: [] });
    return e.items;
  };
  for (const id of new Set([...F.keys(), ...G.keys()])) {
    const f = F.get(id), g = G.get(id), now = placesIn(doc).get(id); if (f && g && f.map === g.map && alike(f.m, g.m)) continue;
    if (late && f && (!now || now.map !== f.map)) continue;
    const theirs = late && f ? changed(f.m, now.m) : [];
    if (!g) { if (now && !theirs.length) listOf(now.map).splice(now.k, 1); continue; }
    if (!f && now) continue;
    const m = now ? { ...now.m } : { ...g.m };
    const kept = k => theirs.includes(k) || (PLACE.has(k) && theirs.some(q => PLACE.has(q)));
    if (now && f.map !== g.map && theirs.some(q => PLACE.has(q))) continue;
    if (now) for (const k of changed(f.m, g.m)) if (!kept(k)) { if (k in g.m) m[k] = g.m[k]; else delete m[k]; }
    if (now && (f.map === g.map || now.map === g.map)) { become(now.m, m); continue; }
    if (now) listOf(now.map).splice(now.k, 1); else added.add(id);
    listOf(g.map, g.calib).splice(g.k, 0, m);
  }
  if (!alike(from.calib, to.calib) && (!late || alike(doc.calib, from.calib))) { if (to.calib) doc.calib = to.calib; else delete doc.calib; }
  if (doc.earlier) doc.earlier = [...doc.earlier];   // placed() works them out again
  // a number belongs to one measurement: a new one that met someone else's takes the next
  const all = [...earlier().flatMap(e => e.items), ...doc.items];
  for (const m of all) if (added.has(m.id) && all.some(q => q !== m && q.num === m.num)) m.num = Math.max(...all.map(q => q.num || 0)) + 1;
}
function remove(m) {
  if (!m) return;
  remember('delete #' + m.num);
  if (m.was) replaceOld(m, null); else doc.items = doc.items.filter(q => q !== m);
  if (selected === m.id) selected = null; closeCard(); save(); refreshList(); redraw();
  toast(`Deleted #${m.num}${m.label ? ' ' + m.label : ''} (${fmtLen(partsOf(m).d)})`, 6000, { label: 'Undo', fn: undo });
}
function paintClear() {
  const n = doc.items.length, armed = clearArm && n;
  bClear.classList.toggle('hidden', !n); bClear.classList.toggle('armed', !!armed);
  bClear.textContent = armed ? `Press again to delete all ${n}` : 'Delete all…';
  bClear.title = armed ? `Click again to delete all ${n} measurements (Undo in the message, or Ctrl+Z)` : 'Delete all the measurements made on this map (asks first; Undo brings them back)';
}
function clearAll() {
  const n = doc.items.length; if (!n) return;
  clearTimeout(clearArm); clearArm = 0; more.open = false;
  remember(`delete all ${n}`);
  doc.items = []; selected = null; save(); refreshList(); redraw();
  toast(`Deleted all ${n} measurement${n > 1 ? 's' : ''}`, 8000, { label: 'Undo', fn: undo });
}
bClear.onclick = e => {
  e.stopPropagation();
  if (clearArm) { clearAll(); return; }
  clearArm = setTimeout(() => { clearArm = 0; paintClear(); }, 4000); paintClear();
};
function step(fromStack, toStack, said, button, other) {
  settle(); const u = fromStack.pop(); if (!u) { toast('Nothing to ' + (fromStack === undoStack ? 'undo' : 'redo')); return; }
  const back = fromStack === undoStack;
  patch(JSON.parse(back ? u.to : u.from), JSON.parse(back ? u.from : u.to)); toStack.push(u);
  hoverGrab = null; if (selected && !findAny(selected)) selected = null;
  save(); refreshList(); redraw(); if (card) { card.hint = ''; paintCard(true); } if (window.__measure.onStep) window.__measure.onStep();
  toast(`${said}: ${u.what}`, 4000, { label: button, fn: other });
}
function undo() { if (drag) cancelDrag(); step(undoStack, redoStack, 'Undone', 'Redo', redo); }
function redo() { if (drag) cancelDrag(); step(redoStack, undoStack, 'Done again', 'Undo', undo); }

// ---------------- storage ----------------
const draftKey = LS + '.pending', RETRY_MS = 10000;
const statusLine = mk('div', 'ms-origin');
statusLine.hidden = true; panel.insertBefore(statusLine, list);
let revision = null, writing = false, dirty = false, retryTimer = 0;
let base = null;    // the measurements as the server last had them: what differs from it was changed on this page
let draft = null;   // on a view-only link: changes from an earlier opening that could not be saved, not shown yet
// Each save says which page made it and how many changes that page had made (`saves` in the file). A page that closes
// before the answer comes can so find out later that its changes did arrive, and does not make them a second time.
const page = Date.now().toString(36) + Math.random().toString(36).slice(2, 8), PAGES_KEPT = 60;
let made = 0, sent = null, merges = 0;   // sent: { n, doc } on its way to the server, no answer yet
const arrived = (d, q, n) => !!(d.saves && d.saves[q] >= n);
const stamp = () => { const { [page]: _, ...others } = doc.saves || {}; doc.saves = Object.fromEntries([...Object.entries(others), [page, made]].slice(-PAGES_KEPT)); };
function keepDraft() { try { localStorage.setItem(LS, JSON.stringify(doc)); localStorage.setItem(draftKey, JSON.stringify({ doc, base, revision, page, made, sent })); } catch { } }
function dropDraft() { try { if ((JSON.parse(localStorage.getItem(draftKey)) || {}).page === page) localStorage.removeItem(draftKey); } catch { } }   // another window's stays
// The list is usually closed, so what could not be saved is also said above the play bar, with the button that helps.
const waitEl = mk('div', 'panel hidden'), waitText = mk('span'), waitBtn = mk('button'); waitEl.id = 'msWait'; waitEl.setAttribute('role', 'status'); waitBtn.type = 'button';
waitEl.append(waitText, waitBtn); document.body.append(waitEl);
let waitTimer = 0;
function status(text, help = null) {   // help: [label, fn]
  statusLine.textContent = text; statusLine.hidden = !text;
  if (text && !help) return;   // 'Saving…' changes nothing there
  clearTimeout(waitTimer);
  if (help) { waitText.textContent = text; waitBtn.textContent = help[0]; waitBtn.onclick = help[1]; waitEl.classList.remove('hidden'); }
  else if (!waitEl.classList.contains('hidden')) { waitText.textContent = 'All measurements saved'; waitTimer = setTimeout(() => { waitEl.classList.add('hidden'); placeWait(); }, 3000); }
  waitBtn.hidden = !help; placeWait();
}
function placeWait() {   // above the play bar, a phone's card, and the same line of the notes
  const sheet = card && document.body.classList.contains('phone-p'), on = !waitEl.classList.contains('hidden'), notes = $('noteWait'), under = sheet ? innerHeight - cardEl.getBoundingClientRect().top : V.barH();
  waitEl.style.bottom = under + 8 + (notes && !notes.classList.contains('hidden') ? notes.offsetHeight + 8 : 0) + 'px';
  toastEl.style.bottom = on && !sheet ? under + 16 + waitEl.offsetHeight + 'px' : '';
  aside(waitEl); aside(toastEl);
}
function aside(el) {   // beside the card where there is room for it, else above the card
  el.style.left = el.style.maxWidth = ''; if (!card || document.body.classList.contains('phone-p')) return;
  const q = el.getBoundingClientRect(), c = cardEl.getBoundingClientRect(); if (q.right < c.left || q.left > c.right || q.bottom < c.top || q.top > c.bottom) return;
  const from = ['notesPanel', 'lyRail'].map($).reduce((x, e) => e && e.getClientRects().length ? Math.max(x, e.getBoundingClientRect().right) : x, 60) + 8, left = c.left - 8 - from, right = innerWidth - c.right - 16, w = Math.max(left, right);
  if (w < 240) { el.style.bottom = innerHeight - c.top + 8 + 'px'; return; }
  el.style.maxWidth = w + 'px'; el.style.left = (left >= right ? from : c.right + 8) + w / 2 + 'px';
}
window.addEventListener('resize', placeWait);
const sheet = ['Download', () => bCsv.onclick()];
function save() {
  settle(); dirty = true; made++; if (draft) openDraft();
  keepDraft();
  status(storage === 'file' ? 'Saving…' : 'Kept in this browser only. Download the spreadsheet before leaving.');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => flush(), 300);
}
async function flush(keepalive = false) {
  clearTimeout(retryTimer);
  if (storage !== 'file' || writing || !dirty || drag) return;   // a drag saves when it ends
  dirty = false; writing = true; stamp();
  const body = JSON.stringify(doc); let more = true;
  sent = { n: made, doc: JSON.parse(body) }; keepDraft();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (revision) headers['If-Match'] = revision;
    const r = await fetch('api/measurements', { method: 'PUT', headers, body, keepalive });
    if (r.status === 412) { dirty = true; more = await meet(); }   // someone else saved this visit meanwhile
    else if (r.status === 403) { dirty = true; more = false; status('This link is view only, so nothing was saved. Download the spreadsheet before reloading.', sheet); }
    else if (!r.ok) throw new Error('HTTP ' + r.status);
    else {
      revision = r.headers.get('ETag'); base = sent.doc; sent = null;
      if (dirty) keepDraft(); else { status(''); dropDraft(); }
    }
  } catch (e) {
    console.warn('measurements not saved', e); dirty = true; more = false; if (!keepalive) retryTimer = setTimeout(() => flush(), RETRY_MS);
    status('Measurements not saved yet, trying again. They are kept in this browser.', ['Try now', () => flush()]);
  } finally { writing = false; }
  if (dirty && more) await flush(keepalive);
}
const fetchSaved = async () => {
  const r = await fetch('api/measurements', { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(); if (!Array.isArray(j.items)) throw new Error('bad file');
  return [{ version: 1, ...j }, r.headers.get('ETag')];
};
// Someone else saved this visit: their measurements come in, and what was changed here is put on top. Not while one is
// being dragged: the save at the end of the drag comes back here.
async function meet() {
  const [theirs, tag] = await fetchSaved(); if (drag) return false;
  const mine = JSON.parse(JSON.stringify(doc)), was = sent && arrived(theirs, page, sent.n) ? sent.doc : base || { items: [] };
  const had = new Map([...placesIn(doc)].map(([id, q]) => [id, q.m])), same = m => had.has(m.id) ? become(had.get(m.id), m) : m;
  revision = tag; base = JSON.parse(JSON.stringify(theirs)); doc = theirs; sent = null; patch(was, mine);
  doc.items = doc.items.map(same); if (doc.earlier) doc.earlier = doc.earlier.map(e => ({ ...e, items: e.items.map(same) }));
  merges++; keepDraft();
  if (selected && !findAny(selected)) selected = null; hoverGrab = null;
  refreshList(); redraw();
  if (card && !look(card.id)) { toast(`#${card.n} was deleted by someone else`, 5000); closeCard(); } else if (card && !cardEl.contains(document.activeElement)) paintCard(true);   // a name being typed stays as it is
  if (window.__measure.onMerge) window.__measure.onMerge();
  return true;
}
// Changes that an earlier opening of this page could not save, put on the measurements as they are now.
function openDraft() {
  const d = draft; draft = null;
  // Part of it may have arrived: then what arrived is the start. A draft from before this kept no `base`; on the same
  // saved version that version is it.
  const from = d.sent && arrived(doc, d.page, d.sent.n) ? d.sent.doc : d.base;
  patch(from || (d.revision === revision ? base : { items: [], earlier: d.doc.earlier }), d.doc, true);
}
async function load() {
  let local = null; try { local = JSON.parse(localStorage.getItem(LS) || 'null'); } catch { }
  try {
    [doc, revision] = await fetchSaved(); base = JSON.parse(JSON.stringify(doc)); storage = 'file';
    try { draft = JSON.parse(localStorage.getItem(draftKey)); } catch { }
    if (!Array.isArray(draft?.doc?.items) || alike(draft.doc, doc)) draft = null;
    else if (draft.page && arrived(doc, draft.page, draft.made)) { draft = null; localStorage.removeItem(draftKey); }   // all of it was saved after all
    if (draft) {
      if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));   // feedback.js, last on the page, says if this link is view only
      if (NT.viewOnly()) {
        status('Measurements made here before were not saved.', ['Show them', () => { openDraft(); status('This link is view only, so these are not saved. Download the spreadsheet to keep them.', sheet); refreshList(); redraw(); }]);
      } else {
        const had = stateNow(); remember('changes from before'); openDraft();
        if (stateNow() !== had) { save(); toast('Measurements that could not be saved before are back', 6000, { label: 'Undo', fn: undo }); } else { undoStack.pop(); localStorage.removeItem(draftKey); }
      }
    }
  } catch { storage = 'browser'; if (local && Array.isArray(local.items)) doc = local; }
  refreshList(); redraw();
}
addEventListener('online', () => { if (dirty) flush(); });
addEventListener('pagehide',()=>{ clearTimeout(saveTimer); flush(true); });

window.__measure = { get doc() { return doc; }, get mode() { return mode; }, get storage() { return storage; }, get selected() { return selected; }, get showAll() { return showAll; }, get dragging() { return !!drag; }, get drag() { return drag; },
  get opts() { return opts; }, setLock(v) { opts.lock = v; saveOpts(); paintBar(); }, setSnap(v) { opts.snap = opts.edges = !!v; saveOpts(); paintBar(); }, get hover() { return hoverPt; },
  onStep: null,   // called after an undo or redo (tapecheck.js draws its table again)
  start, stop, clickAt, closeCard, jump, redo, take, pick, select: id => select(findAny(id)), remove: id => remove(findAny(id)), clearAll, undo, get undoDepth() { return undoStack.length; },
  hit360, hitCloud, pickPoint, parts, rawParts, partsOf, get placed() { return placed(); }, resetEnds, hitDir, heightDir, fmtLen, errOf, howMade, remember, toast, save, refreshList, redraw, byId, setDoc(d) { doc = d; }, endAt, grabPlan, grab360, grabCloud, heightAt, vertAt, wallAt, onSameWall, grazes, frameInCloud };
load();
})();
