// notes.js - notes (annotations) for the 360 viewer.
// Outline something on the 360 view (or drop a pin), then describe it on a card. With the lidar map each note is
// pinned to the building, so it stays on the thing as the robot moves, hides behind walls, and shows on the floor
// plan. Every note keeps its video time: click the time on the card, in the list or the dot on the timeline to jump.
// serve.mjs saves notes to data/annotations.json and the thumbnails to data/snapshots/<id>.jpg.
(() => {
'use strict';
const V = window.__viewer, SC = window.__scene;
if (!V || !V.hooks || !SC) return;
const { T, FPS, D2R, fx, fy, fh, ffwd, fmt, clampF, hooks, st, pv, cv, mapCv, tl } = V;
const { CAM, ZN, camAt, raycast, anchor, w2c, c2w, dirToC, cToDir, c2v, v2s, s2c, viewParams, clipPoly } = SC;
const MP = T.map;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r3 = v => Math.round(v * 1000) / 1000;
const copy = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const plain = v => v == null || v === '' ? null : v, same = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b));
const nowIso = () => new Date().toISOString();
const fmtDate = iso => { try { return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { return iso; } };
const hexA = (hex, a) => { const v = parseInt(hex.slice(1), 16); return `rgba(${v >> 16 & 255},${v >> 8 & 255},${v & 255},${a})`; };

const DEFAULT_CATS = [
  ['Observation', '#4fb3ff'], ['Damage', '#ff6b5a'], ['Crack', '#ff9f43'], ['Leak', '#38d9f5'], ['Hazard', '#ff3d7f'],
  ['Debris / Obstruction', '#c9a27a'], ['Missing part', '#b48cff'], ['Incomplete work', '#ffd24f'], ['Cleaning needed', '#6ee7a8'], ['Asset', '#cfd6e2'],
].map(([name, color]) => ({ name, color }));
const EXTRA_COLORS = ['#f78fb3', '#8bd3ff', '#e6ee9c', '#ffab91', '#a5d6a7', '#ce93d8', '#80cbc4', '#fff59d'];
// What this page can change on a note; the rest of it belongs to the server (notes-merge.mjs reads what is sent).
const TYPED = ['category', 'status', 'severity', 'notes', 'author', 'title', 'assignee', 'due'];
const POSITION = ['anchor', 'world', 'dirs', 'open', 'robot', 'view', 'frame', 't'];
const FIELDS = [...TYPED, ...POSITION, 'snapshot', 'snapVer'];
const STATUSES = ['Open', 'In progress', 'Closed'];
const STATUS_COL = { 'Open': '#ffb347', 'In progress': '#4fb3ff', 'Closed': '#7bd88f' };
const SEV = ['Low', 'Minor', 'Moderate', 'High', 'Critical'];
const SEV_COL = ['#7bd88f', '#c6e26b', '#ffd24f', '#ff9f43', '#ff4d5e'];
const LS_NOTES = 'hallway360.notes.v1' + (T.id ? ':' + T.id : ''),   // browser-only copy, kept per session
      LS_SHOW = 'hallway360.showNotes', LS_CAT = 'hallway360.lastCategory';
const MOMENT_FRAMES = 3;   // a note always shows within this many frames of the moment it was made
const MAX_DIST = 40;       // m: notes farther than this from the camera are not drawn

let doc = { version: 1, title: T.title, video: T.video, categories: DEFAULT_CATS.map(c => ({ ...c })), items: [] };
let storage = 'loading';                     // 'file' (saved by the server, also while a save is waiting) or 'browser' (localStorage only)
let showOnView = localStorage.getItem(LS_SHOW) !== '0';
let drawing = null;                          // { frame, dirs: [[lon, lat]...], mouse, place: a new pin, path: the stroke being drawn, open: a line }
let card = null;                             // { note, edit, orig: note as the card opened, isNew, form: writing (else reading), more: details open, draft: comment being typed }
let hoverId = null, selectedId = null, highlightId = null;
let shown = [], mapPins = [], tlMarks = [];
const filter = { q: '', status: '', category: '', sev: 0, room: '', sort: 'time' };
const roomOf = n => { const R = window.__rooms; if (!R) return null; const p = n.anchor === 'world' && n.world ? { x: n.world.c[0], y: n.world.c[1] } : n.robot; return p ? R.at(p.x, p.y) : null; };
const roomName = n => { const r = roomOf(n); return r ? r.name || '(no name)' : ''; };
const today = () => { const d = new Date(), p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const overdue = n => n.due && n.status !== 'Closed' && n.due < today();
const fmtDue = iso => { const d = new Date(iso + 'T00:00:00'); return isNaN(d) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
const catOf = name => doc.categories.find(c => c.name === name) || { name, color: '#cfd6e2' };

// is there a wall between the camera and note n on the floor plan? Wall cells right next to the note's own outline
// are its own surface, not something in front of it (the allowance grows when the surface is seen at a slant)
function occluded(n, cam, facing) {
  if (!SC.wallGrid && SC.cloud && V.occRaw) SC.buildWalls();
  const wallGrid = SC.wallGrid, occ = V.occRaw; if (!wallGrid && !occ) return false;
  const c = n.world.c, pts = n.world.pts, ax = cam.x, ay = cam.y, dx = c[0] - ax, dy = c[1] - ay, L = Math.hypot(dx, dy);
  const R = 0.3 + (n.world.normal ? 0.2 / Math.max(0.25, facing) : 0.3);
  const own = (x, y) => {
    if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= R;
    for (let k = 0; k < pts.length; k++) if (segDist(x, y, pts[k], pts[(k + 1) % pts.length]) <= R) return true;
    return false;
  };
  for (let s = 0.3; s < L; s += 0.05) {
    const x = ax + dx * s / L, y = ay + dy * s / L;
    const gx = Math.floor((x - MP.origin[0]) / MP.res), gy = Math.floor(MP.h - (y - MP.origin[1]) / MP.res);
    if (gx < 0 || gy < 0 || gx >= MP.w || gy >= MP.h) continue;
    const k = gy * MP.w + gx;
    if (wallGrid && wallGrid[k]) { if (!own(x, y)) return true; }
    else if (occ && occ[k] < 50 && !own(x, y) && (!wallGrid || crossing(gx, gy, dx / L, dy / L))) return true;
  }
  return false;
}
// the robot's floor plan also marks glass and partitions the 3D lidar barely sees, but also the trails of people
// walking along a corridor: count a marked line only when it runs across the line of sight (or is a solid blob)
function crossing(gx, gy, ux, uy) {
  const occ = V.occRaw; let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
    const X = gx + dx, Y = gy + dy; if (X < 0 || Y < 0 || X >= MP.w || Y >= MP.h || occ[Y * MP.w + X] >= 50) continue;
    const px = dx, py = -dy; n++; sx += px; sy += py; sxx += px * px; syy += py * py; sxy += px * py;
  }
  if (n < 4) return false;
  const mx = sx / n, my = sy / n, a = sxx / n - mx * mx, b = sxy / n - mx * my, c = syy / n - my * my;
  const h = Math.sqrt(Math.max(0, (a - c) * (a - c) / 4 + b * b)), l1 = (a + c) / 2 + h, l2 = (a + c) / 2 - h;
  if (l1 < 3 * Math.max(l2, 0.05)) return true;   // a blob, not a thin line
  const ang = 0.5 * Math.atan2(2 * b, a - c);
  return Math.abs(Math.cos(ang) * ux + Math.sin(ang) * uy) < 0.9;   // runs across the line of sight (> ~25 deg)
}
function worldVisible(n, cam) {
  const c = n.world.c, dx = c[0] - cam.x, dy = c[1] - cam.y, dz = c[2] - cam.z, d = Math.hypot(dx, dy, dz);
  if (d > MAX_DIST) return false;
  const nm = n.world.normal, facing = nm && d > 0.01 ? -(dx * nm[0] + dy * nm[1] + dz * nm[2]) / d : 1;
  if (facing < -0.1) return false;   // seeing the back of the surface
  return !occluded(n, cam, facing);
}
const notePos = n => n.anchor === 'world' && n.world ? { x: n.world.c[0], y: n.world.c[1] } : { x: fx(n.frame), y: fy(n.frame) };
function surfaceText(n) {
  const w = n.world; if (!w) return '';
  if (w.src === 'plane') return w.c[2] < (w.cam ? w.cam[2] : CAM.cz) ? 'the floor (estimated, no lidar points there)' : 'the ceiling (estimated, no lidar points there)';
  const nm = w.normal; if (!nm) return 'a surface';
  if (nm[2] > 0.8) return w.c[2] < CAM.floorZ + 0.25 ? 'the floor' : 'a flat surface';
  if (nm[2] < -0.8) return 'the ceiling';
  return Math.abs(nm[2]) < 0.35 ? 'a wall' : 'a sloped surface';
}

// ---------------- overlay on the 360 view ----------------
const ov = $('ov'), octx = ov.getContext('2d');
function sizeOv() {
  const dpr = window.devicePixelRatio || 1, w = Math.round(ov.clientWidth * dpr), h = Math.round(ov.clientHeight * dpr);
  if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
function geom(n, i, cam, P) {   // where note n is on screen at frame i (null if not shown)
  let vs;
  const near = Math.abs(i - n.frame) <= MOMENT_FRAMES;
  if (n.anchor === 'world' && n.world) {
    if (!near && !worldVisible(n, cam)) return null;
    vs = n.world.pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z)));
  } else {
    if (!near) return null;
    vs = n.dirs.map(d => c2v(P, dirToC(d)));
  }
  let poly, kind;
  if (vs.length === 1) { if (vs[0][2] < ZN) return null; kind = 'pin'; poly = [v2s(P, vs[0])]; }
  else if (vs.length === 2) {
    let [a, b] = vs; if (a[2] < ZN && b[2] < ZN) return null;
    const cut = (p, q) => { const t = (ZN - p[2]) / (q[2] - p[2]); return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1]), ZN]; };
    if (a[2] < ZN) a = cut(a, b); else if (b[2] < ZN) b = cut(b, a);
    kind = 'line'; poly = [v2s(P, a), v2s(P, b)];
  } else if (n.open) {   // a line along a crack: the longest stretch in front of the camera
    const runs = [[]]; for (const v of vs) v[2] < ZN ? runs.push([]) : runs.at(-1).push(v2s(P, v));
    kind = 'line'; poly = runs.reduce((a, b) => b.length > a.length ? b : a); if (poly.length < 2) return null;
  } else { const c = clipPoly(vs); if (c.length < 2) return null; kind = 'shape'; poly = c.map(v => v2s(P, v)); }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (kind === 'pin') { y0 -= 26; x0 -= 10; x1 += 10; }
  if (x1 < -40 || x0 > P.W + 40 || y1 < -40 || y0 > P.H + 40) return null;
  return { kind, poly, box: { x0, y0, x1, y1 } };
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function drawNote(n, g, state, P) {
  const col = catOf(n.category).color, closed = n.status === 'Closed', prog = n.status === 'In progress', big = state !== 'normal';
  const c = octx; c.save(); c.globalAlpha = drawing || (closed && !big) ? 0.55 : 1; c.lineJoin = 'round'; c.lineCap = 'round';
  let lx, ly;
  if (g.kind === 'pin') {
    const [x, y] = g.poly[0], r = big ? 9 : 7.5;
    c.beginPath(); c.moveTo(x, y); c.arc(x, y - 16, r, Math.PI * 0.72, Math.PI * 2.28); c.closePath();
    c.fillStyle = col; c.strokeStyle = 'rgba(0,0,0,.7)'; c.lineWidth = 2; c.fill(); c.stroke();
    c.beginPath(); c.arc(x, y - 16, r * 0.38, 0, 7); c.fillStyle = '#0d1117'; c.fill();
    if (big) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.fillStyle = '#fff'; c.fill(); }
    lx = x + 13; ly = y - 36;
  } else {
    c.beginPath(); g.poly.forEach(([x, y], k) => k ? c.lineTo(x, y) : c.moveTo(x, y)); if (g.kind === 'shape') c.closePath();
    if (g.kind === 'shape') { c.fillStyle = hexA(col, big ? 0.26 : 0.14); c.fill(); }
    c.setLineDash(prog ? [9, 6] : closed ? [3, 5] : []);
    c.strokeStyle = 'rgba(0,0,0,.55)'; c.lineWidth = big ? 6 : 4.5; c.stroke();
    c.strokeStyle = col; c.lineWidth = big ? 3.2 : 2.2; c.stroke(); c.setLineDash([]);
    if (big) for (const [x, y] of g.poly) { c.beginPath(); c.arc(x, y, 3, 0, 7); c.fillStyle = '#fff'; c.fill(); }
    let top = g.poly[0]; for (const p of g.poly) if (p[1] < top[1]) top = p;
    lx = top[0]; ly = top[1] - 28;
  }
  // label chip "#3 Crack"
  c.font = '600 12px "Segoe UI", system-ui, sans-serif';
  const text = `#${n.num} ${n.category}${closed ? ' ✓' : ''}`, w = c.measureText(text).width + 12, hgt = 20;
  if (g.kind !== 'pin') lx -= w / 2;
  lx = clamp(lx, 4, P.W - w - 4); ly = clamp(ly, 4, P.H - hgt - 4);
  roundRect(c, lx, ly, w, hgt, 5); c.fillStyle = col; c.fill();
  if (big) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke(); }
  c.fillStyle = '#0d1117'; c.textBaseline = 'middle'; c.fillText(text, lx + 6, ly + hgt / 2 + 0.5);
  g.label = { x: lx, y: ly, w, h: hgt };
  c.restore();
}
function drawDrawing(P) {
  const c = octx, col = drawing.color, pts = drawing.dirs.map(d => { const v = c2v(P, dirToC(d)); return v[2] > ZN ? v2s(P, v) : null; });
  c.save(); c.lineJoin = 'round'; c.lineCap = 'round';
  const line = (path, dash) => {
    c.beginPath(); let started = false;
    for (const p of path) { if (!p) { started = false; continue; } started ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]); started = true; }
    c.setLineDash(dash); c.strokeStyle = 'rgba(0,0,0,.6)'; c.lineWidth = 5.5; c.stroke(); c.strokeStyle = col; c.lineWidth = 3; c.stroke();
  };
  if (drawing.path) { line(drawing.path, []); c.restore(); return; }
  if (pts.length >= 3 && pts.every(Boolean)) { c.beginPath(); pts.forEach((p, k) => k ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1])); c.closePath(); c.fillStyle = hexA(col, 0.14); c.fill(); }
  line(pts, []);
  const last = pts[pts.length - 1], m = drawing.mouse;
  if (last && m) line([last, m], [6, 5]);
  if (pts.length >= 2 && pts[0] && m) line([m, pts[0]], [2, 6]);
  pts.forEach((p, k) => {
    if (!p) return;
    const hot = k === 0 && pts.length >= 3 && m && Math.hypot(m[0] - p[0], m[1] - p[1]) < 14;
    c.beginPath(); c.arc(p[0], p[1], hot ? 9 : 7, 0, 7); c.fillStyle = '#fff'; c.strokeStyle = hot ? col : '#0d1117'; c.lineWidth = hot ? 3 : 2; c.fill(); c.stroke();
  });
  c.restore();
}
function render() {
  sizeOv();
  const P = viewParams(); octx.clearRect(0, 0, P.W, P.H); shown = [];
  const i = st.frame, cam = camAt(i), list = [];
  for (const n of doc.items) if ((highlightId ? n.id === highlightId : showOnView) && !(card && n.id === card.note.id)) list.push(n);
  if (card && !drawing) list.push(card.edit);
  for (const n of list) { const g = geom(n, i, cam, P); if (g) shown.push({ n, g }); }
  const state = n => (card && n === card.edit) || n.id === highlightId ? 'selected' : n.id === hoverId ? 'hover' : 'normal';
  shown.sort((a, b) => (state(a.n) === 'selected') - (state(b.n) === 'selected'));
  for (const s of shown) drawNote(s.n, s.g, state(s.n), P);
  drawHandles(P);
  if (drawing) drawDrawing(P);
}
function inPoly(x, y, poly) { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }
function segDist(x, y, a, b) { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy, t = L ? clamp(((x - a[0]) * dx + (y - a[1]) * dy) / L, 0, 1) : 0; return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy); }
function hitTest(x, y) {
  for (let k = shown.length - 1; k >= 0; k--) {
    const { n, g } = shown[k], L = g.label;
    if (L && x >= L.x && x <= L.x + L.w && y >= L.y && y <= L.y + L.h) return n;
    if (g.kind === 'pin') { if (Math.hypot(x - g.poly[0][0], y - (g.poly[0][1] - 14)) < 13) return n; continue; }
    if (g.kind === 'shape' && inPoly(x, y, g.poly)) return n;
    for (let j = 0; j + 1 < g.poly.length + (g.kind === 'shape' ? 1 : 0); j++) if (segDist(x, y, g.poly[j], g.poly[(j + 1) % g.poly.length]) < 8) return n;
  }
  return null;
}

// ---------------- UI scaffolding ----------------
const addBtn = $('addNote'), listBtn = $('notesBtn');
const banner = mk('div', 'hidden'); banner.id = 'noteBanner'; document.body.appendChild(banner);
const toastEl = mk('div'); toastEl.id = 'noteToast'; document.body.appendChild(toastEl);
let toastTimer = 0;
function toast(text, ms = 2600, action = null) {
  toastEl.textContent = text; toastEl.classList.add('on'); toastEl.classList.toggle('act', !!action);
  const hide = () => toastEl.classList.remove('on', 'act');
  if (action) { const b = mk('button', '', action.label); b.type = 'button'; b.onclick = () => { hide(); action.fn(); }; toastEl.append(b); }
  clearTimeout(toastTimer); toastTimer = setTimeout(hide, ms);
}
function refreshAll() { refreshList(); render(); V.drawMap(); V.drawTimeline(); }

// ---------------- a new note, and drawing around it ----------------
// Press the problem: a pin drops and the card opens. "Draw around it" on the card then takes one loop of the finger or
// the mouse, or its corners pressed one by one. Ends far apart make a line, for a crack.
const mouse = matchMedia('(hover: hover) and (pointer: fine)'), press = () => mouse.matches ? 'Click' : 'Tap';
let bannerTimer = 0;
function say(text, ...buttons) {
  clearTimeout(bannerTimer); banner.replaceChildren(mk('span', '', text));
  for (const [label, go] of buttons) { const b = mk('button', '', label); b.type = 'button'; b.onclick = go; banner.append(b); }
  banner.classList.remove('hidden', 'low');
  // a problem near the top of the view: the words go to the bottom, not over it
  const s = card && (drawing || !isPhone()) && shown.find(q => q.n === card.edit), r = banner.getBoundingClientRect(), b = s && s.g.box;
  banner.classList.toggle('low', !!b && b.y0 - 60 < r.bottom && b.x0 - 60 < r.right && b.x1 + 60 > r.left);
}
function hint(text) { say(text); bannerTimer = setTimeout(() => banner.classList.add('hidden'), 6000); }
function bannerText() {
  const k = drawing.dirs.length, cancel = ['Cancel', cancelDrawing];
  if (drawing.place) say(`${press()} the problem`, cancel);
  else if (!k) say('Draw around it, or along a crack', cancel);
  else if (k === 1) say(`${press()} the next corner`, cancel);
  else say(`${press()} the next corner`, ['Undo', undoCorner], ['Done', finishDrawing]);
}
function begin(d) {
  pv.pause();
  drawing = { frame: st.frame, dirs: [], mouse: null, path: null, ...d };
  cv.style.cursor = 'crosshair'; document.body.classList.add('note-drawing'); bannerText();
  addBtn.textContent = drawing.place ? '× Cancel' : '✓ Finish'; addBtn.classList.add('on'); render();
}
function startDrawing() {
  window.__measure?.closeCard(true);
  if (!V.frameReady()) { toast('Wait for the selected frame to load'); return; }
  if (drawing) return;
  if (storage === 'loading') { toast('Notes are still loading. Try again in a moment.'); return; }
  if (card) commitCard(true);
  begin({ place: true, color: catOf(lastCategory()).color });
}
function drawAround() {   // from the card, which waits with what was typed
  if (!card || drawing) return;
  if (!V.frameReady()) { toast('Wait for the selected frame to load'); return; }
  viewBack(); clearTimeout(bannerTimer);
  cardEl.classList.add('hidden'); begin({ color: catOf(card.edit.category).color });
}
function endDrawing() {
  drawing = null; cv.style.cursor = ''; banner.classList.add('hidden'); document.body.classList.remove('note-drawing');
  addBtn.textContent = '＋ Note'; addBtn.classList.remove('on');
  if (card) { cardEl.classList.remove('hidden'); beside(); } else render();
}
function cancelDrawing() { const back = !!card; endDrawing(); if (!back) toast('Note cancelled'); }
function undoCorner() { drawing.dirs.pop(); bannerText(); render(); }
function addVertex(x, y) {
  const P = viewParams(), d = drawing.dirs, scr = q => { const v = c2v(P, dirToC(q)); return v[2] > ZN ? v2s(P, v) : null; };
  if (d.length >= 3) { const f = scr(d[0]); if (f && Math.hypot(f[0] - x, f[1] - y) < (mouse.matches ? 14 : 26)) return finishDrawing(); }
  if (d.length) { const l = scr(d[d.length - 1]); if (l && Math.hypot(l[0] - x, l[1] - y) < 5) return; }   // second click of a double-click
  d.push(cToDir(s2c(P, x, y)));
  if (drawing.place) return finishDrawing();
  bannerText(); render();
}
// One stroke around the thing. A second finger zooms instead, as everywhere on the view.
function stroke(ev) {
  const at = e => [e.clientX, e.clientY], from = at(ev), two = new Map([[ev.pointerId, from]]);
  let path = [from], far = 0, zoom = null;
  const gap = () => { const [a, b] = [...two.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  const down = e => { if (two.size > 1 || !drawing) return; two.set(e.pointerId, at(e)); zoom = { gap: gap(), fov: st.fov }; path = []; drawing.path = null; render(); };
  const move = e => {
    if (!two.has(e.pointerId)) return; two.set(e.pointerId, at(e));
    if (zoom && two.size > 1) { st.fov = clamp(zoom.fov * zoom.gap / Math.max(10, gap()), 30, 120); st.dirty = true; }
  };
  const up = e => { if (e.pointerId !== ev.pointerId) two.delete(e.pointerId); };
  for (const [k, f] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]]) cv.addEventListener(k, f);
  return {
    move(e) {
      if (!drawing || zoom) return;
      const p = at(e), q = path[path.length - 1]; far = Math.max(far, Math.hypot(p[0] - from[0], p[1] - from[1]));
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= 2) path.push(p);
      if (far >= 8) { drawing.mouse = null; drawing.path = path; render(); }
    },
    end(e, done) {
      for (const [k, f] of [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up]]) cv.removeEventListener(k, f);
      if (!drawing) return; drawing.path = null;
      if (!done || zoom) return render();
      if (far < (ev.pointerType === 'mouse' ? 5 : 10)) return addVertex(from[0], from[1]);
      const long = path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
      if (long < 40) return render();   // a slip of the finger
      const { points, open } = thin(path, long), P = viewParams();
      drawing.dirs = points.map(([x, y]) => cToDir(s2c(P, x, y))); drawing.open = open; finishDrawing();
    },
  };
}
// The stroke as a few points that can each be dragged afterwards.
function thin(path, long) {
  const cut = (q, e) => {
    let k = 0, far = 0; for (let i = 1; i < q.length - 1; i++) { const d = segDist(q[i][0], q[i][1], q[0], q[q.length - 1]); if (d > far) { far = d; k = i; } }
    return far > e ? [...cut(q.slice(0, k + 1), e).slice(0, -1), ...cut(q.slice(k), e)] : [q[0], q[q.length - 1]];
  };
  const a = path[0], b = path[path.length - 1], open = Math.hypot(a[0] - b[0], a[1] - b[1]) > long * 0.4, q = open ? path : [...path, a];
  let e = long * (open ? 0.03 : 0.018), points; do { points = cut(q, e); e *= 1.3; } while (points.length > 13);
  if (!open) points.pop();
  return points.length > 2 || open ? { points, open } : { points: [a, path[path.length >> 1]], open: false };
}
async function finishDrawing() {
  if (!drawing) return;
  const { frame, dirs, open, place } = drawing;
  if (!dirs.length) return cancelDrawing();
  if (!place && card) {
    const n = card.edit; settle(n, frame, dirs, open); card.ptsMoved = true;
    buildCard(); endDrawing(); if (dirs.length > 1) hint('Drag a white point to move it');
    return placing.get(n.id);
  }
  endDrawing();
  const n = {
    id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    num: doc.items.reduce((m, x) => Math.max(m, x.num || 0), 0) + 1,
    category: lastCategory(),
    status: 'Open', severity: 2, notes: '', author: '', assignee: '', due: '',   // names typed by the person every time, never filled in
    created: nowIso(), updated: nowIso(), snapshot: null, comments: [], history: [],
  };
  const done = settle(n, frame, dirs, open);
  openCard(n, true);
  return done;
}
const lastCategory = () => (doc.categories.some(c => c.name === localStorage.getItem(LS_CAT)) && localStorage.getItem(LS_CAT)) || 'Observation';
// Where a note is. Its place on the picture is known at once. Its place in the building follows when the lidar map
// answers, which can take a while the first time, so writing does not wait for it.
const placing = new Map();   // note id -> the lidar's answer, while it is awaited
function settle(n, frame, dirs, open = false) {
  const mean = [0, 1, 2].map(k => dirs.reduce((s, d) => s + dirToC(d)[k], 0)), [vlon, vlat] = cToDir(mean), id = n.id;
  Object.assign(n, {
    frame, t: r3(frame / FPS), view: { lon: vlon, pitch: clamp(vlat, -60, 60), fov: r3(st.fov) }, dirs, open: !!open && dirs.length > 2,
    anchor: 'moment', world: null, robot: { x: r3(fx(frame)), y: r3(fy(frame)), heading: Math.round(fh(frame) * 10) / 10 },
  });
  delete n.placedFrom;
  const key = JSON.stringify(dirs), now = () => card && card.edit.id === id ? card.edit : doc.items.find(x => x.id === id);
  const task = anchor(frame, dirs).then(a => {
    if (placing.get(id) !== task) return; placing.delete(id);
    const at = now(); if (!at) return;
    if (JSON.stringify(at.dirs) !== key) return settle(at, frame, at.dirs, at.open);   // a point was moved meanwhile
    Object.assign(at, a);
    if (card && card.edit === at) card.paintWhere(); else { at.updated = later(at.updated); save(); }
    render(); V.drawMap();
  }, e => { placing.delete(id); console.warn('note not placed', e); });
  placing.set(id, task); return task;
}

// ---------------- note card ----------------
const OBS_LABEL = { present: 'still there', gone: 'gone', 'not visible': 'not visible' };
const sevLabel = v => { const k = Number(v); return k >= 1 && k <= SEV.length ? `${k} ${SEV[k - 1]}` : String(v ?? '—'); };
const runText = id => {
  const S = window.__runPanel && window.__runPanel.site;
  const r = S && S.runs && S.runs.find(q => q.id === id);
  return r ? r.label : id;
};
function diffHistory(before, after, at, ptsMoved) {
  const out = [], norm = v => v == null ? '' : v;
  for (const k of ['category', 'status', 'severity', 'notes', 'author', 'assignee', 'due']) {
    if (norm(before[k]) !== norm(after[k])) out.push({ at, field: k, from: before[k] ?? null, to: after[k] ?? null, by: null });
  }
  if (ptsMoved) out.push({ at, field: 'points', from: null, to: 'moved', by: null });
  return out;
}
function formatHistory(h) {
  const f = String(h.field || '');
  if (f === 'created') return 'Created';
  if (f === 'edited') return 'Edited';
  if (f === 'raised') return `Raised in ${runText(h.to)}`;
  if (f === 'imported') return 'Imported from run notes';
  if (f === 'status') return `Status: ${h.from || '—'} → ${h.to || '—'}`;
  if (f === 'category') return `Category: ${h.from || '—'} → ${h.to || '—'}`;
  if (f === 'severity') return `Severity: ${sevLabel(h.from)} → ${sevLabel(h.to)}`;
  if (f === 'notes') {
    if (!h.from && h.to) return `Description added: “${String(h.to).slice(0, 60)}${String(h.to).length > 60 ? '…' : ''}”`;
    if (h.from && !h.to) return 'Description cleared';
    return h.to ? `Description edited: “${String(h.to).slice(0, 60)}${String(h.to).length > 60 ? '…' : ''}”` : 'Description edited';
  }
  if (f === 'author') return `Noted by: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'assignee') return `Assigned to: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'due') return `Due date: ${h.from || 'none'} → ${h.to || 'none'}`;
  if (f === 'points') return 'Outline / pin moved';
  if (f.startsWith('seen in ')) return `Marked ${OBS_LABEL[h.to] || h.to} (${runText(f.slice(8))})`;
  return `${f}: ${h.from ?? '—'} → ${h.to ?? '—'}`;
}
function historyRows(n) {
  const list = Array.isArray(n.history) && n.history.length ? n.history.slice() : (() => {
    const out = [];
    if (n.created) out.push({ at: n.created, field: 'created', from: null, to: n.status || 'Open', by: n.author || null });
    if (n.updated && n.updated !== n.created) out.push({ at: n.updated, field: 'edited', from: null, to: 'updated', by: null });
    return out;
  })();
  return list.reverse();
}
const cardEl = mk('div', 'panel hidden'); cardEl.id = 'noteCard'; cardEl.setAttribute('role', 'dialog'); document.body.appendChild(cardEl);
cardEl.addEventListener('keydown', ev => {
  ev.stopPropagation();   // typing in the card must not drive the viewer
  if (ev.key === 'Escape' && !ev.defaultPrevented) { ev.preventDefault(); cancelCard(); }
  else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && card && card.form) { ev.preventDefault(); commitCard(); }
});
cardEl.addEventListener('pointerdown', ev => ev.stopPropagation());
const isPhone = () => document.body.classList.contains('phone');
// A new note opens as the form. One that exists opens as a card to read, and Change turns that into the form.
function openCard(n, isNew = false) {
  window.__measure?.closeCard(true);   // one card at a time
  if (card) { if (card.note.id === n.id) return placeCard(); commitCard(true); }
  showCard({ note: n, edit: copy(n), orig: copy(n), isNew, form: isNew, draft: { by: '', text: '' } });
}
function showCard(c) {
  if (drawing) endDrawing();
  card = { more: false, ...c, confirmDelete: false, hoverPt: -1, dragPt: -1, was: null };
  selectedId = c.note.id; document.body.classList.add('note-open'); buildCard(); cardEl.classList.remove('hidden'); beside(); refreshList(); V.drawMap(); V.drawTimeline();
}
function closeCard() {
  viewBack(); setEditPts(false); clearTimeout(bannerTimer); banner.classList.add('hidden');
  card = null; document.body.classList.remove('note-open'); cardEl.classList.add('hidden'); cardEl.innerHTML = ''; render(); refreshList(); V.drawMap(); V.drawTimeline();
}
const typedIn = c => FIELDS.filter(k => !same(c.edit[k], c.orig[k]));   // what was changed on the card since it opened
// Closing without saving. What was typed or drawn can still be brought back from the message.
function cancelCard() {
  if (!card) return;
  const c = card, lost = typedIn(c).some(k => !['anchor', 'world'].includes(k)) || c.edit.dirs.length > 1 && c.isNew, text = c.draft.text.trim();
  closeCard(); if (lost || text) offerBack(c, lost ? (c.isNew ? 'Note not saved' : 'Change not saved') : 'Comment not posted');
}
function offerBack(c, text) {
  const frame = st.frame;
  toast(text, 8000, { label: 'Undo', fn: () => { if (card) commitCard(true); if (st.frame !== frame) V.seekFrame(frame); showCard(c); refreshCard(c.note.id); } });
}
function changeCard() {   // from reading to the form
  if (!card || card.form) return;
  if (!shown.some(s => s.n === card.edit)) jumpTo(card.note, false);   // not on screen: go to its moment and view first
  card.form = true; card.more = card.confirmDelete = false; buildCard(); beside();
  if (card.editPts) hint(ptCount(card.edit) === 1 ? 'Drag the white point to move the pin' : 'Drag a white point to move it');
}
// leaving: another note is being opened, so the card closes in any case. Returns false when it stays open.
function commitCard(leaving = false) {
  if (!card) return true;
  const { note, edit, isNew } = card, by = card.draft.by.trim(), text = card.draft.text.trim(), c = card;
  if (text && !by && !leaving && !c.form) { needName(); return false; }
  let fields = typedIn(card), moved = !!card.ptsMoved;
  if (note.fromRun && fields.some(k => POSITION.includes(k))) {   // its place belongs to the visit that raised it
    fields = fields.filter(k => !POSITION.includes(k)); moved = false;
    toast(`Only the visit of ${runText(note.fromRun)} can move #${note.num}, because it was raised there. Its points are back where they were.`, 8000);
  }
  const changed = isNew || fields.length > 0;
  localStorage.removeItem('hallway360.author');   // older viewers remembered the name; authors are typed every time now
  if (c.form) localStorage.setItem(LS_CAT, edit.category);
  let target = note;
  if (changed) {
    const t = later(note.updated);
    if (isNew) {
      edit.updated = t; edit.comments = [];
      edit.history = [{ at: edit.created, field: 'created', from: null, to: edit.status, by: edit.author || null }];
      doc.items.push(edit); target = edit;
      if (!showOnView) {
        setShowOnView(true);
        toast('Notes are visible again. Hide them in Notes → Show on view.', 3500);
      }
    } else {
      const after = { ...note, updated: t }; for (const k of fields) after[k] = edit[k];
      if (after.status !== 'Closed') after.closed = null;
      after.history = [...(Array.isArray(note.history) ? note.history : []), ...diffHistory(note, after, t, moved)];
      Object.assign(note, after);
      if (!doc.items.includes(note)) doc.items.push(note);   // deleted on another device while this card was open: changed here, so kept
    }
  }
  closeCard();
  if (changed) { save(); refreshAll(); }
  if ((isNew || moved || c.ptsMoved || c.form && !target.snapshot) && st.frame === target.frame) takeSnapshot(target);   // the picture shows the outline as it is now
  const reading = { ...c, note, edit: copy(note), orig: copy(note), form: false, more: false, ptsMoved: false };
  if (text && c.form && !leaving) showCard(reading);   // a comment was begun before the change: it is still there to post
  else if (text && by) postComment(note, by, text, c.quiet);
  else if (text) offerBack(reading, `Your comment on #${note.num} is not posted: it needs your name`);
  return true;
}
function later(than) { const t = nowIso(); return than && t <= than ? new Date(Date.parse(than) + 1).toISOString() : t; }
function setStatus(to) {   // Mark as fixed, Open again. A comment that is typed goes with it.
  const n = card.note, was = n.status;
  card.edit.status = to; card.quiet = true; if (!commitCard() || viewOnly()) return;
  toast(to === 'Closed' ? `#${n.num} is marked as fixed` : `#${n.num} is open again`, 8000, { label: 'Undo', fn: () => { openCard(n); card.edit.status = was; commitCard(true); } });
}
// The open card follows changes that arrive for its note. What is being typed here stays.
function refreshCard(id) {
  if (!card || card.note.id !== id || card.isNew) return;
  const { note: n, edit, orig } = card;
  for (const k of new Set([...Object.keys(n), ...Object.keys(orig)])) {
    if (same(edit[k], orig[k])) edit[k] = copy(n[k]);
    orig[k] = copy(n[k]);
  }
  card.sync(); render();
}
// Why this visit cannot delete a note, or ''. An issue belongs to the visit that raised it, and once another visit has
// marked it, it is part of that visit's record too. The server refuses the same (lib/site.mjs applyNotesFromRun).
function whyKept(n) {
  if (n.fromRun) return `#${n.num} was raised in the visit of ${runText(n.fromRun)}. Delete it there, or set it to Closed here.`;
  return (n.observations || []).some(o => o.run !== n.firstRun) ? `Another visit has marked #${n.num}, so it stays. Set it to Closed instead.` : '';
}
// The server removes the picture together with the note.
function deleteNote(n) {
  doc.items = doc.items.filter(x => x.id !== n.id);
  if (selectedId === n.id) selectedId = null;
  closeCard(); save(); refreshAll(); if (!viewOnly()) toast(`Note #${n.num} deleted`);
}
function seg(values, labels, get, set, colors) {
  const w = mk('div', 'seg nc-seg');
  const paint = () => [...w.children].forEach((b, k) => {
    const on = get() === values[k]; b.classList.toggle('on', on);
    b.style.background = on && colors ? colors[k] : ''; b.style.borderColor = on && colors ? colors[k] : ''; b.style.color = on && colors ? '#0d1117' : '';
  });
  values.forEach((v, k) => { const b = mk('button', '', labels[k]); b.type = 'button'; b.onclick = () => { set(v); paint(); }; w.append(b); });
  paint(); w.paint = paint; return w;
}
function catPicker(n, onChange) {
  const wrap = mk('div', 'nc-cat'), btn = mk('button', 'nc-catbtn'), menu = mk('div', 'nc-catmenu hidden'), search = mk('input'), list = mk('div', 'nc-catlist');
  btn.type = 'button'; search.type = 'text'; search.placeholder = 'Search, or type a new category'; menu.append(search, list); wrap.append(btn, menu);
  let items = [], active = 0;
  const nextColor = () => EXTRA_COLORS[Math.max(0, doc.categories.length - DEFAULT_CATS.length) % EXTRA_COLORS.length];
  const paintBtn = () => { btn.innerHTML = ''; const sw = mk('span', 'sw'); sw.style.background = catOf(n.category).color; btn.append(sw, mk('span', 'nm', n.category), mk('span', 'car', '▾')); };
  const fill = () => {
    const q = search.value.trim(), ql = q.toLowerCase();
    items = doc.categories.filter(c => c.name.toLowerCase().includes(ql)).map(c => ({ c }));
    if (q && !doc.categories.some(c => c.name.toLowerCase() === ql)) items.push({ add: q.slice(0, 40) });
    active = clamp(active, 0, Math.max(0, items.length - 1)); list.innerHTML = '';
    items.forEach((it, k) => {
      const row = mk('div', 'nc-catitem' + (k === active ? ' on' : '') + (it.c && it.c.name === n.category ? ' cur' : ''));
      const sw = mk('span', 'sw'); sw.style.background = it.c ? it.c.color : nextColor();
      row.append(sw, mk('span', '', it.c ? it.c.name : `Add new category “${it.add}”`));
      row.onmousedown = e => { e.preventDefault(); pick(it); }; list.append(row);
      if (k === active) requestAnimationFrame(() => row.scrollIntoView({ block: 'nearest' }));
    });
  };
  const close = () => menu.classList.add('hidden');
  const pick = it => {
    if (it.add) { doc.categories.push({ name: it.add, color: nextColor() }); n.category = it.add; } else n.category = it.c.name;
    close(); paintBtn(); onChange(); btn.focus();
  };
  btn.onclick = () => {
    if (!menu.classList.contains('hidden')) return close();
    menu.classList.remove('hidden'); search.value = ''; active = Math.max(0, doc.categories.findIndex(c => c.name === n.category)); fill(); search.focus();
  };
  search.oninput = () => { active = 0; fill(); };
  search.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = clamp(active + (e.key === 'ArrowDown' ? 1 : -1), 0, items.length - 1); fill(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[active]) pick(items[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); btn.focus(); }
  };
  search.onblur = () => setTimeout(close, 150);
  paintBtn(); wrap.paint = paintBtn; return wrap;
}
function whereText(n) {
  if (placing.has(n.id)) return 'Looking up its place in the building…';
  if (n.anchor === 'world' && n.world) return `On ${surfaceText(n)}, ${n.world.dist.toFixed(1)} m from the robot. It stays there as the robot moves, and hides behind walls.${n.placedFrom ? ` Placed from the earlier map ${n.placedFrom.map}, using the alignment you accepted.` : ''}`;
  return n.placedFrom ? `Shown on its picture around ${fmt(n.t)}. It was pinned on the earlier map ${n.placedFrom.map}, which is not lined up with this one.`
    : `Shown only around ${fmt(n.t)}: the lidar has no surface there.`;
}
function lateText(n) {   // "5 days late", or when it is due
  if (!n.due || n.status === 'Closed') return '';
  const d = overdue(n) ? Math.round((Date.parse(today()) - Date.parse(n.due)) / 864e5) : 0;
  return d ? `${d} day${d === 1 ? '' : 's'} late` : `due ${fmtDue(n.due)}`;
}
function facts(rows) {   // [name, text or element]
  const g = mk('div', 'nc-facts');
  for (const [k, v] of rows) { if (!v) continue; const b = mk('div', 'nc-fact'); b.append(v); g.append(mk('span', '', k), b); }
  return g;
}
const placeFacts = (n, created) => facts([['Place', whereText(n)], ['Room', roomName(n)], ['Video', timeBtn(n)], ['Robot at', `x ${n.robot.x.toFixed(2)}, y ${n.robot.y.toFixed(2)} m, mapping ${(n.t + T.robotOffset).toFixed(1)} s`],
  ['Raised in', n.fromRun && `${runText(n.fromRun)}. Its place can be changed there.`], ['Created', created]]);
function timeBtn(n) {
  const b = mk('button', 'nc-time', '▶ ' + fmt(n.t)); b.type = 'button'; b.title = 'Jump to this moment in the video'; b.onclick = () => { jumpTo(n, false); beside(); };
  return b;
}
function buildCard() {
  const n = card.edit, form = card.form; cardEl.innerHTML = '';
  setEditPts(form && !n.fromRun);
  const head = mk('div', 'nc-head'), title = mk('h2', 'nc-title'), x = mk('button', 'nc-x', '×');
  x.title = !form ? 'Close (Esc)' : card.isNew ? 'Discard this note (Esc)' : 'Close without saving changes (Esc)'; x.setAttribute('aria-label', 'Close'); x.onclick = cancelCard;
  head.append(title, x); head.title = 'Drag here to move this window'; head.onpointerdown = dragCard;
  // the fields and facts that most people do not need every time
  const more = mk('button', 'nc-more', 'More details'), det = mk('div', 'nc-det'), mid = mk('div', 'nc-mid'), btns = mk('div', 'nc-btns');
  const paintMore = () => { more.setAttribute('aria-expanded', String(card.more)); det.classList.toggle('hidden', !card.more); cardEl.classList.toggle('nc-wide', card.more); };
  more.onclick = () => { card.more = !card.more; paintMore(); beside(); };
  const parts = { mid, more, det, paintBtns: () => {
    btns.innerHTML = '';
    if (card.confirmDelete) {
      const keep = mk('button', '', 'Keep'), yes = mk('button', 'danger solid', 'Delete');
      keep.onclick = () => { card.confirmDelete = false; parts.paintBtns(); }; yes.onclick = () => deleteNote(card.note);
      btns.append(mk('span', 'nc-ask', `Delete note #${n.num} and its picture?`), keep, yes); keep.focus();
    } else btns.append(...parts.buttons());
    for (const b of btns.querySelectorAll('button')) b.type = 'button';
  }, del: () => {
    const b = mk('button', 'nc-del', 'Delete note');
    b.onclick = () => { const why = whyKept(card.note); if (why) { toast(why, 8000); return; } card.confirmDelete = true; parts.paintBtns(); };
    return b;
  } };
  const setTitle = t => { title.textContent = t; cardEl.setAttribute('aria-label', t); };
  cardEl.append(head); (form ? buildForm : buildRead)(parts, setTitle); cardEl.append(btns); parts.paintBtns(); paintMore();
  for (const b of cardEl.querySelectorAll('button')) b.type = 'button';
}

// ---------------- reading a note ----------------
function buildRead(parts, setTitle) {
  const { mid, more, det } = parts;
  const sum = mk('div', 'nc-sum'), rest = mk('p', 'nc-text'), talk = mk('div', 'nc-talk'), info = mk('div'), hist = mk('div', 'nc-clist');
  let said = '', fixed = card.note.status === 'Closed';
  card.sync = card.paintWhere = () => {
    const n = card.note, [first, ...lines] = (n.notes || '').trim().split('\n'), closed = n.status === 'Closed', due = lateText(n), sev = mk('b', '', SEV[n.severity - 1]);
    setTitle(first || n.category); rest.textContent = lines.join('\n').trim(); sev.style.color = SEV_COL[n.severity - 1];
    sum.replaceChildren(`#${n.num} · `, sev, n.status === 'Open' ? '' : closed ? ' · Closed' : ' · In progress', n.assignee ? ` · ${n.assignee}` : '', due ? (n.assignee ? ', ' : ' · ') : '', due ? mk('b', overdue(n) ? 'late' : '', due) : '');
    const all = [...(n.comments || []), ...unsent.filter(c => c.note === n.id)], now = JSON.stringify(all);
    if (now !== said) {
      talk.replaceChildren(...all.map(c => {
        const row = mk('div', 'nc-cmt'), ch = mk('div', 'nc-cmt-h');
        ch.append(mk('b', '', c.by || 'Unknown'), mk('span', 'nc-cmt-meta', c.note ? 'not saved yet' : `${fmtDate(c.at)}${c.run ? ' · ' + runText(c.run) : ''}`));
        row.append(ch, mk('div', 'nc-cmt-txt', c.text)); return row;
      }));
      if (said && talk.lastChild) talk.lastChild.scrollIntoView({ block: 'nearest' });
      said = now;
    }
    info.replaceChildren(facts([['Category', n.category], ['Status', n.status], ['Noted by', n.author]]), placeFacts(n, fmtDate(n.created)));
    hist.replaceChildren(...historyRows(n).map(h => {
      const row = mk('div', 'nc-hist'), by = [fmtDate(h.at)];
      if (h.by) by.push('by ' + h.by);
      if (h.run && !String(h.field || '').startsWith('seen in ')) by.push(runText(h.run));
      if (h.note) by.push(h.note);
      row.append(mk('div', 'nc-hist-s', formatHistory(h)), mk('div', 'nc-hist-m', by.join(' · '))); return row;
    }));
    if (!card.confirmDelete && fixed !== closed) { fixed = closed; parts.paintBtns(); }
  };
  parts.buttons = () => {
    const change = mk('button', '', 'Change'), done = mk('button', 'primary', fixed ? 'Open again' : 'Mark as fixed');
    change.onclick = changeCard; done.onclick = () => setStatus(fixed ? 'Open' : 'Closed'); return [change, done];
  };
  det.append(info, mk('div', 'nc-lab', 'History'), hist, parts.del());
  mid.append(rest, talk, more, det); cardEl.append(sum, mid, commentForm()); card.sync();
}
const needName = () => {
  const e = cardEl.querySelector('.nc-cby'); e.classList.add('nc-need'); e.focus(); toast('Type your name first: it is never filled in for you');
};
function commentForm() {   // the name and Post are there once something is typed
  const form = mk('div', 'nc-cform'), row = mk('div', 'nc-crow'), cby = mk('input', 'nc-cby'), ctxt = mk('input', 'nc-ctxt'), send = mk('button', 'nc-cpost', 'Post'), d = card.draft;
  for (const [e, say, k] of [[ctxt, 'Write a comment', 'text'], [cby, 'Your name', 'by']]) {
    e.type = 'text'; e.placeholder = say; e.setAttribute('aria-label', say); e.autocomplete = 'off'; e.value = d[k];
    e.oninput = () => { d[k] = e.value; cby.classList.remove('nc-need'); paint(); };
  }
  const paint = () => { const hide = !d.by && !d.text; if (row.classList.contains('hidden') !== hide) { row.classList.toggle('hidden', hide); if (row.isConnected) beside(); } };
  const post = () => {
    const by = d.by.trim(), text = d.text.trim(), n = card.note;
    if (!text) { ctxt.focus(); toast('Write a comment first'); return; }
    if (!by) return needName();
    if (viewOnly()) { toast(refusal('your comment is'), 8000); return; }
    d.by = d.text = cby.value = ctxt.value = ''; paint(); postComment(n, by, text);
  };
  send.onclick = post;
  ctxt.onkeydown = ev => { if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { ev.preventDefault(); d.text.trim() && !d.by.trim() ? cby.focus() : post(); } };
  cby.onkeydown = ev => { if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { ev.preventDefault(); post(); } };
  row.append(cby, send); form.append(ctxt, row); paint(); return form;
}

// ---------------- writing or changing a note ----------------
function buildForm(parts, setTitle) {
  const n = card.edit, isNew = card.isNew, { mid, more, det } = parts;
  setTitle(isNew ? 'What is wrong here?' : `Change #${n.num}`);
  const ta = mk('textarea'); ta.rows = 2; ta.placeholder = 'Write it in your own words'; ta.setAttribute('aria-label', 'What is wrong here?'); ta.value = n.notes || '';
  const grow = () => { ta.style.height = ''; ta.style.height = Math.min(ta.scrollHeight + 2, 160) + 'px'; };
  ta.oninput = () => { n.notes = ta.value; grow(); };
  const sevRow = mk('div', 'nc-sevrow'), sevLab = mk('span', 'nc-sevlab', 'How serious?'), sevName = mk('b'), sevs = mk('div', 'nc-sevs');
  const paintSev = () => {
    sevName.textContent = SEV[n.severity - 1]; sevName.style.color = SEV_COL[n.severity - 1];
    [...sevs.children].forEach((b, k) => { const on = n.severity === k + 1; b.setAttribute('aria-pressed', String(on)); b.style.background = on ? SEV_COL[k] : ''; });
  };
  SEV.forEach((s, k) => { const b = mk('button', '', String(k + 1)); b.title = s; b.setAttribute('aria-label', `${k + 1} ${s}`); b.onclick = () => { n.severity = k + 1; paintSev(); }; sevs.append(b); });
  sevLab.append(sevName); sevRow.append(sevLab, sevs);
  const lab = (t, e) => { const b = mk('div'); b.append(mk('div', 'nc-lab', t), e); return b; };
  // who should act on it and by when: typed, never filled in
  const name = (cls, key, label) => { const e = mk('input', cls); e.type = 'text'; e.placeholder = 'Name'; e.setAttribute('aria-label', label); e.oninput = () => { n[key] = e.value.trim(); }; return e; };
  const as = name('nc-assignee', 'assignee', 'Assigned to'), au = name('nc-author', 'author', 'Noted by'), du = mk('input'); du.type = 'date'; du.setAttribute('aria-label', 'Due date'); du.oninput = () => { n.due = du.value; };
  const two = mk('div', 'nc-two'); two.append(lab('Assigned to', as), lab('Due date', du));
  const cat = catPicker(n, render), stSeg = seg(STATUSES, STATUSES, () => n.status, v => { n.status = v; render(); }), info = mk('div');
  card.paintWhere = () => info.replaceChildren(placeFacts(n, isNew ? 'Not saved yet' : `${fmtDate(n.created)}${n.updated && n.updated !== n.created ? ', changed ' + fmtDate(n.updated) : ''}`));
  card.sync = () => {   // show what the card holds now, without touching a box that already says it
    for (const [box, v] of [[ta, n.notes], [au, n.author], [as, n.assignee], [du, n.due]]) if (box.value.trim() !== String(v || '').trim()) box.value = v || '';
    cat.paint(); stSeg.paint(); paintSev(); card.paintWhere();
  };
  parts.buttons = () => {
    const keep = mk('button', 'primary', isNew ? 'Save note' : 'Save'); keep.onclick = () => commitCard(); keep.title = 'Save (Ctrl+Enter)';
    if (n.fromRun) return [keep];
    const d = mk('button', 'nc-draw', n.dirs.length > 1 ? 'Draw it again' : 'Draw around it'); d.title = 'Draw around the problem in one go, or press its corners one by one'; d.onclick = drawAround;
    return [d, keep];
  };
  det.append(lab('Category', cat), lab('Status', stSeg), two, lab('Noted by', au), info); if (!isNew) det.append(parts.del());
  mid.append(ta, sevRow, more, det); cardEl.append(mid); card.sync(); requestAnimationFrame(grow);
  if (mouse.matches) setTimeout(() => ta.isConnected && ta.focus(), 0);   // on a phone the keyboard would cover the problem at once
}

// ---------------- where the card goes ----------------
// On a phone the card is a sheet along the bottom (on the right when the phone lies down). The view then turns, and
// zooms out if it must, until the mark is in the part that is still free. Closing the card puts the view back.
function beside() { render(); showBeside(); placeCard(); }
const viewNow = () => [V.viewLon(), st.pitch, st.fov];
function showBeside() {
  if (!card || !isPhone() || drawing || card.more) return;   // with the details open there is no room for the picture
  viewBack();
  const r = cardEl.getBoundingClientRect(), W = innerWidth, H = innerHeight, upright = document.body.classList.contains('phone-p');
  const free = upright ? { x0: 10, x1: W - 10, y0: r.top > 240 ? 62 : 14, y1: r.top - 12 } : { x0: 10, x1: r.left - 12, y0: card.editPts ? 62 : 12, y1: H - 12 };
  if (free.y1 - free.y0 < 60 || free.x1 - free.x0 < 60) return;
  const was = viewNow(), cx = (free.x0 + free.x1) / 2, cy = (free.y0 + free.y1) / 2;
  let moved = false;
  for (let k = 0; k < 24; k++) {
    const P = viewParams(), g = geom(card.edit, st.frame, camAt(st.frame), P); if (!g) break;
    const top = g.kind === 'pin' ? 12 : 30, b = { x0: g.box.x0, x1: g.box.x1, y0: g.box.y0 - top, y1: g.box.y1 + 8 };   // with its label
    if (b.x0 >= free.x0 && b.x1 <= free.x1 && b.y0 >= free.y0 && b.y1 <= free.y1) break;
    const big = b.x1 - b.x0 > free.x1 - free.x0 || b.y1 - b.y0 > free.y1 - free.y0;
    const a = cToDir(s2c(P, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2)), c = cToDir(s2c(P, cx, cy));
    V.setView(V.viewLon() + a[0] - c[0], st.pitch + a[1] - c[1], big ? Math.min(110, st.fov * 1.08) : st.fov); moved = true;
  }
  if (moved) { card.was = was; card.set = viewNow(); render(); }
}
function viewBack() {   // unless the person has looked around since
  if (!card || !card.was) return;
  if (viewNow().every((v, k) => Math.abs(v - card.set[k]) < 0.01)) V.setView(...card.was);
  card.was = null;
}
// the on-screen keyboard: the sheet stays above it
const vv = window.visualViewport;
if (vv) vv.addEventListener('resize', () => {
  const kb = isPhone() ? Math.round(innerHeight - vv.height * vv.scale) : 0;
  document.documentElement.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px'); if (card && isPhone()) beside();
});
function placeCard() {
  if (!card) return;
  if (isPhone()) { cardEl.style.left = cardEl.style.top = ''; return; }
  const W = innerWidth, H = innerHeight, cw = cardEl.offsetWidth, ch = cardEl.offsetHeight;
  if (card.placed) { cardEl.style.left = clamp(cardEl.offsetLeft, 0, Math.max(0, W - cw)) + 'px'; cardEl.style.top = clamp(cardEl.offsetTop, 0, Math.max(0, H - 40)) + 'px'; return; }   // moved by hand: stay there
  const s = shown.find(q => q.n === card.edit), minX = panel.classList.contains('hidden') ? 12 : panel.getBoundingClientRect().right + 12;
  let x, y;
  if (s) {   // right of the mark, else left of it, else under or over it
    const b = { ...s.g.box }, L = s.g.label; if (L) { b.x0 = Math.min(b.x0, L.x); b.x1 = Math.max(b.x1, L.x + L.w); b.y0 = Math.min(b.y0, L.y); }
    x = b.x1 + 22; y = (b.y0 + b.y1) / 2 - ch / 2; if (x + cw > W - 12) x = b.x0 - 22 - cw;
    if (x < minX) {
      const low = b.y1 + 18, high = b.y0 - 18 - ch; x = W - cw - 330;
      if (low + ch < H - V.barH() || high > 60) { x = (b.x0 + b.x1 - cw) / 2; y = low + ch < H - V.barH() ? low : high; }
    }
  }
  else { x = W / 2 + 60; y = 90; }
  cardEl.style.left = clamp(x, minX, W - cw - 12) + 'px'; cardEl.style.top = clamp(y, 12, H - V.barH() - ch + 2) + 'px';
}
// the card moves by its header (a press on its buttons still clicks them) and then stays where it was put
function dragCard(ev) {
  if (!card || (ev.pointerType === 'mouse' && ev.button !== 0) || ev.target.closest('button')) return;
  ev.preventDefault();   // no text selection while dragging
  const r = cardEl.getBoundingClientRect(), ox = ev.clientX - r.left, oy = ev.clientY - r.top, head = ev.currentTarget;
  try { head.setPointerCapture(ev.pointerId); } catch { }
  cardEl.classList.add('moving');
  const move = e => {
    if (e.pointerId !== ev.pointerId || !card) return;
    card.placed = true;
    cardEl.style.left = clamp(e.clientX - ox, 0, Math.max(0, innerWidth - r.width)) + 'px';
    cardEl.style.top = clamp(e.clientY - oy, 0, Math.max(0, innerHeight - 40)) + 'px';
  };
  const up = e => { if (e.pointerId !== ev.pointerId) return; cardEl.classList.remove('moving'); head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
  head.addEventListener('pointermove', move); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
}

// ---------------- moving a note's points (while the form is open) ----------------
// The card's copy of the note changes as the points are dragged; Save on the card keeps it, closing the card does not.
// A note pinned to the building keeps its points on the same surface: the dragged point slides along the surface's
// plane (lidar plane fit), or for notes without one it lands on the lidar surface at about the same range.
const ptCount = n => (n.anchor === 'world' && n.world ? n.world.pts.length : n.dirs.length);
function vertsOnScreen(n, P = viewParams(), cam = camAt(st.frame)) {   // every point of note n on screen (null if behind the view)
  const vs = n.anchor === 'world' && n.world ? n.world.pts.map(p => c2v(P, w2c(cam, p[0] - cam.x, p[1] - cam.y, p[2] - cam.z))) : n.dirs.map(d => c2v(P, dirToC(d)));
  return vs.map(v => (v[2] > ZN ? v2s(P, v) : null));
}
function vertexAt(x, y, r) {
  if (!card || !card.editPts || !shown.some(s => s.n === card.edit)) return -1;
  let best = -1, bd = r; const pts = vertsOnScreen(card.edit), pin = pts.length === 1;
  pts.forEach((p, k) => { if (p) { const d = Math.min(Math.hypot(p[0] - x, p[1] - y), pin ? Math.hypot(p[0] - x, p[1] - 16 - y) : 1e9); if (d < bd) { bd = d; best = k; } } });
  return best;
}
function setEditPts(on) {
  if (!card) return;
  card.editPts = on; card.dragPt = card.hoverPt = -1;
  if (on) pv.pause(); else cv.classList.remove('nc-grab', 'nc-grabbing');
}
function moveVertex(n, k, x, y, final) {
  const P = viewParams(), d = s2c(P, x, y), L = Math.hypot(d[0], d[1], d[2]), dc = d.map(v => v / L);
  if (!(n.anchor === 'world' && n.world)) { n.dirs[k] = cToDir(dc); return; }
  const w = n.world, cam = camAt(st.frame), u = c2w(cam, dc), p0 = w.pts[k];
  const D0 = Math.hypot(p0[0] - cam.x, p0[1] - cam.y, p0[2] - cam.z);
  const onPlane = (nm, q) => { const den = u[0] * nm[0] + u[1] * nm[1] + u[2] * nm[2]; if (Math.abs(den) < 0.05) return null; const t = ((q[0] - cam.x) * nm[0] + (q[1] - cam.y) * nm[1] + (q[2] - cam.z) * nm[2]) / den; return t > 0.3 && t < MAX_DIST ? t : null; };
  let t = null;
  if (w.normal) t = onPlane(w.normal, w.c);                         // the surface the note was pinned to
  else if (w.src === 'plane') t = onPlane([0, 0, 1], p0);           // estimated floor / ceiling
  if (t === null && final && SC.cloud) {                               // uneven surface: the lidar surface nearest the old range
    const h = raycast(cam, u), tol = 0.35 * D0 + 0.5;
    if (h) { const c = [h, ...h.alts()].filter(a => Math.abs(a.t - D0) <= tol).sort((a, b) => Math.abs(a.t - D0) - Math.abs(b.t - D0))[0]; if (c) t = c.t; }
  }
  if (t === null) t = D0;
  w.pts[k] = [cam.x + u[0] * t, cam.y + u[1] * t, cam.z + u[2] * t].map(r3);
  w.c = [0, 1, 2].map(j => r3(w.pts.reduce((s, p) => s + p[j], 0) / w.pts.length));
  if (w.cam) w.dist = r3(Math.hypot(w.c[0] - w.cam[0], w.c[1] - w.cam[1], w.c[2] - w.cam[2]));
  const c0 = camAt(n.frame), q = w.pts[k];   // keep the directions from the note's own moment in step
  if (n.dirs && n.dirs.length === w.pts.length) n.dirs[k] = cToDir(w2c(c0, q[0] - c0.x, q[1] - c0.y, q[2] - c0.z));
}
function drawHandles(P) {
  if (!card || !card.editPts || !shown.some(s => s.n === card.edit)) return;
  const c = octx, col = catOf(card.edit.category).color;
  c.save();
  vertsOnScreen(card.edit, P).forEach((p, k) => {
    if (!p) return;
    const hot = k === card.dragPt || k === card.hoverPt, [x, y] = p;
    c.beginPath(); c.arc(x, y, hot ? 9 : 7, 0, 7); c.fillStyle = '#fff'; c.fill(); c.lineWidth = 3; c.strokeStyle = col; c.stroke();
    c.beginPath(); c.arc(x, y, hot ? 9 : 7, 0, 7); c.lineWidth = 1; c.strokeStyle = 'rgba(0,0,0,.7)'; c.stroke();
  });
  c.restore();
}
const prevPanoGrab = hooks.panoGrab;
hooks.panoGrab = ev => {
  if (drawing && !drawing.place && !drawing.dirs.length) return stroke(ev);
  const k = drawing ? -1 : vertexAt(ev.clientX, ev.clientY, ev.pointerType === 'mouse' ? 12 : 22);
  if (k < 0) return prevPanoGrab ? prevPanoGrab(ev) : null;
  const p = vertsOnScreen(card.edit)[k], dx = p[0] - ev.clientX, dy = p[1] - ev.clientY; let moved = false;   // a press beside the point does not make it jump
  pv.pause(); card.dragPt = k; cv.classList.add('nc-grabbing'); render();
  return {
    move(e) {
      if (!card || card.dragPt !== k) return;
      if (!moved && Math.hypot(e.clientX - ev.clientX, e.clientY - ev.clientY) < 3) return;
      if (!moved) { moved = true; banner.classList.add('hidden'); }
      moveVertex(card.edit, k, e.clientX + dx, e.clientY + dy, false); card.ptsMoved = true; render(); V.drawMap();
    },
    end(e, done) {
      if (!card) return;
      if (done && moved) moveVertex(card.edit, k, e.clientX + dx, e.clientY + dy, true);
      card.dragPt = -1; cv.classList.remove('nc-grabbing'); render(); V.drawMap();
    },
  };
};

// ---------------- jump to a note ----------------
function jumpTo(n, withCard) {
  if (drawing) endDrawing();
  pv.pause(); V.seekFrame(n.frame);
  if (n.view) V.setView(n.view.lon, n.view.pitch, n.view.fov);
  selectedId = n.id;
  if (withCard) openCard(n); else { render(); placeCard(); refreshList(); V.drawMap(); V.drawTimeline(); }
}

// ---------------- notes & inspection drawer ----------------
const SS_TAB = 'robot360.drawerTab';
let inspectHost = null, activeTab = 'notes';
const panel = mk('div', 'panel hidden'); panel.id = 'notesPanel';
panel.innerHTML = `<div class="hdr"><span id="npHeadTitle">Notes <span class="hint" id="npCount"></span></span><div class="seg np-tabs hidden" id="npTabs" role="tablist"><button type="button" id="npTabNotes" data-tab="notes" class="on" role="tab" aria-selected="true">Notes <span class="np-tcnt" id="npTabNotesCnt"></span></button><button type="button" id="npTabInspect" data-tab="inspect" role="tab" aria-selected="false">Inspect <span class="np-tbadge" id="npTabInsBadge"></span></button><button type="button" id="npTabMeasured" class="hidden" data-tab="measured" role="tab" aria-selected="false">Measured <span class="np-tcnt" id="npTabMsCnt"></span></button></div><button class="np-x" id="npClose" title="Hide (L)">×</button></div>
<div class="np-pane" id="npPaneNotes">
<div class="np-row"><input id="npSearch" type="text" placeholder="Search notes"></div>
<div class="np-row np-filters" id="npFilters"></div>
<div class="np-row np-sel"><select id="npCat" title="Category"></select><select id="npSev" title="Severity"></select><select id="npRoom" title="Room"></select><select id="npSort" title="Order"></select></div>
<div id="npList"></div>
<div class="np-foot"><label class="np-chk"><input type="checkbox" id="npShow"> Show on view</label><button id="npPrint" title="Printable report of the notes listed (with the filters above): print or save as PDF">Print</button><button id="npCsv" title="Download all notes as a spreadsheet (CSV)">CSV</button></div>
<div class="np-store" id="npStore"></div>
</div>
<div class="np-pane hidden" id="npPaneInspect"></div><div class="np-pane hidden" id="npPaneMeasured"></div>`;
document.body.insertBefore(panel, cardEl);
panel.addEventListener('keydown', ev => ev.stopPropagation());
const npList = $('npList'), npPaneNotes = $('npPaneNotes'), npPaneInspect = $('npPaneInspect');
function setDrawerTab(tab, remember = true) {
  activeTab = inspectHost && tab === 'inspect' ? 'inspect' : tab === 'measured' ? 'measured' : 'notes';
  $('npPaneMeasured').classList.toggle('hidden', activeTab !== 'measured'); $('npTabMeasured').classList.toggle('on', activeTab === 'measured'); $('npTabMeasured').setAttribute('aria-selected', String(activeTab === 'measured'));
  npPaneNotes.classList.toggle('hidden', activeTab !== 'notes');
  npPaneInspect.classList.toggle('hidden', activeTab !== 'inspect');
  const bn = $('npTabNotes'), bi = $('npTabInspect');
  if (bn) { bn.classList.toggle('on', activeTab === 'notes'); bn.setAttribute('aria-selected', String(activeTab === 'notes')); }
  if (bi) { bi.classList.toggle('on', activeTab === 'inspect'); bi.setAttribute('aria-selected', String(activeTab === 'inspect')); }
  const open = !panel.classList.contains('hidden');
  document.body.classList.toggle('inspecting', open && activeTab === 'inspect');
  if (remember) { try { sessionStorage.setItem(SS_TAB, activeTab); } catch { } }
  if (open) {
    if (activeTab === 'inspect') { if (inspectHost && inspectHost.onOpen) inspectHost.onOpen(); }
    else refreshList();
  }
}
function attachInspect(el, opts = {}) {
  inspectHost = { count: 0, ...opts }; $('npTabInspect').classList.remove('hidden');
  npPaneInspect.innerHTML = '';
  npPaneInspect.append(el);
  panel.classList.add('np-unified');
  $('npHeadTitle').classList.add('hidden');
  $('npTabs').classList.remove('hidden');
  $('npTabNotes').onclick = () => setDrawerTab('notes', true);
  $('npTabInspect').onclick = () => setDrawerTab('inspect', true);
  setDrawerTab(activeTab, false);
  refreshList();
}
let measuredHost = null;
function attachMeasured(el, onList) {   // measure.js puts its list here, and is told when the drawer opens or closes
  measuredHost = onList;
  $('npPaneMeasured').append(el); $('npTabMeasured').classList.remove('hidden'); $('npTabInspect').classList.toggle('hidden', !inspectHost);
  panel.classList.add('np-unified'); $('npHeadTitle').classList.add('hidden'); $('npTabs').classList.remove('hidden');
  $('npTabNotes').onclick = () => setDrawerTab('notes', true); $('npTabMeasured').onclick = () => setDrawerTab('measured', true);
}
const setMeasured = n => { $('npTabMsCnt').textContent = n || ''; };
function setInspectBadge(count) {
  const n = Math.max(0, Number(count) || 0);
  if (inspectHost) inspectHost.count = n;
  const b = $('npTabInsBadge'); if (b) b.textContent = n ? String(n) : '';
  const rb = $('lyNotesBtn');
  if (rb) {
    let dot = rb.querySelector('.ly-badge');
    if (!dot) { dot = mk('span', 'ly-badge'); rb.append(dot); }
    dot.textContent = n ? String(n) : '';
    dot.title = n ? `${n} unchecked issue${n === 1 ? '' : 's'} in this run` : '';
  }
}
$('npClose').onclick = () => toggleList(false);
$('npSearch').oninput = e => { filter.q = e.target.value.trim(); refreshList(); };
$('npShow').checked = showOnView;
function setShowOnView(on) {
  showOnView = $('npShow').checked = on;
  localStorage.setItem(LS_SHOW, on ? '1' : '0');
}
$('npShow').onchange = e => { setShowOnView(e.target.checked); refreshAll(); };
$('npCsv').onclick = exportCsv;
$('npPrint').onclick = printReport;
const opt = (sel, v, t) => { const o = mk('option', '', t); o.value = v; sel.append(o); };
for (const [v, t] of [['time', 'By time'], ['num', 'By number'], ['sev', 'Most severe'], ['due', 'By due date'], ['updated', 'Last changed']]) opt($('npSort'), v, t);
$('npCat').onchange = e => { filter.category = e.target.value; refreshList(); };
$('npSev').onchange = e => { filter.sev = +e.target.value; refreshList(); };
$('npRoom').onchange = e => { filter.room = e.target.value; refreshList(); };
$('npSort').onchange = e => { filter.sort = e.target.value; refreshList(); };
function fillSelects() {   // category and room lists follow the notes and rooms there are
  const keep = (sel, items, all, cur) => { sel.innerHTML = ''; opt(sel, '', all); for (const [v, t] of items) opt(sel, v, t); sel.value = items.some(([v]) => v === cur) ? cur : ''; return sel.value; };
  const cats = [...new Set(doc.items.map(n => n.category))].sort();
  filter.category = keep($('npCat'), cats.map(c => [c, `${c} (${doc.items.filter(n => n.category === c).length})`]), 'All categories', filter.category);
  keep($('npSev'), SEV.map((s, k) => [String(k + 1), `${k + 1} ${s}${k < 4 ? ' or worse' : ''}`]), 'Any severity', String(filter.sev || '')); filter.sev = +$('npSev').value || 0;
  const rooms = window.__rooms ? window.__rooms.doc.items.map(r => r.name || '(no name)') : [];
  $('npRoom').classList.toggle('hidden', !rooms.length);
  filter.room = keep($('npRoom'), [...new Set(rooms)].sort().map(r => [r, r]).concat(rooms.length ? [['-', 'No room']] : []), 'All rooms', filter.room);
}
function listedItems() {   // the list with its filters, in its order (also what Print prints)
  const q = filter.q.toLowerCase(), SORT = {
    time: (a, b) => a.t - b.t || a.num - b.num, num: (a, b) => a.num - b.num, sev: (a, b) => b.severity - a.severity || a.num - b.num,
    due: (a, b) => (a.due || '9999') .localeCompare(b.due || '9999') || a.num - b.num, updated: (a, b) => String(b.updated).localeCompare(String(a.updated)),
  };
  return doc.items.filter(n => (!filter.status || n.status === filter.status) && (!filter.category || n.category === filter.category) && (!filter.sev || n.severity >= filter.sev)
    && (!filter.room || (filter.room === '-' ? !roomOf(n) : roomName(n) === filter.room))
    && (!q || `#${n.num} ${n.category} ${n.notes} ${n.author} ${n.assignee || ''} ${n.status} ${roomName(n)} ${(n.comments || []).map(c => `${c.by} ${c.text}`).join(' ')}`.toLowerCase().includes(q))).sort(SORT[filter.sort] || SORT.time);
}
const chips = ['', ...STATUSES].map(s => { const b = mk('button', 'np-chip'); b.type = 'button'; b.onclick = () => { filter.status = s; refreshList(); }; $('npFilters').append(b); return { s, b }; });
function placeList() {
  // under the single top-left navigation row
  const tl = $('lyTopL'), cam = $('camPanel');
  const above = tl && tl.childElementCount && tl.getClientRects().length ? tl : null;
  const top = Math.max(10, above ? above.getBoundingClientRect().bottom + 8 : 10);
  panel.style.top = top + 'px';
  if (document.body.classList.contains('ly') && !document.body.classList.contains('phone')) {   // the list takes the left side down to the bar; the robot camera moves beside it
    panel.style.bottom = V.barH() + 'px'; cam.style.left = Math.round(panel.getBoundingClientRect().right + 10) + 'px'; return;
  }
  cam.style.left = '';
  let bottom = V.barH();
  if (!cam.classList.contains('hidden')) bottom = innerHeight - cam.getBoundingClientRect().top + 10;
  if (innerHeight - top - bottom < 200) bottom = V.barH();   // not enough room: cover the front-camera panel
  panel.style.bottom = bottom + 'px';
}
function toggleList(on, tab) {
  const wasOpen = !panel.classList.contains('hidden');
  if (tab && on === undefined) {
    on = !(wasOpen && activeTab === tab);
  } else {
    on = on === undefined ? !wasOpen : !!on;
  }
  panel.classList.toggle('hidden', !on); listBtn.classList.toggle('on', on);
  if (!on) {
    $('camPanel').style.left = '';   // back to its place under the rail
    document.body.classList.remove('inspecting');
    if (inspectHost && inspectHost.onClose) inspectHost.onClose();
  } else {
    let pick = tab;
    if (!pick) {
      let saved = ''; try { saved = sessionStorage.getItem(SS_TAB) || ''; } catch { }
      pick = ['notes', 'measured', ...(inspectHost ? ['inspect'] : [])].includes(saved) ? saved : inspectHost && inspectHost.count > 0 ? 'inspect' : 'notes';
    }
    placeList();
    setDrawerTab(pick || 'notes', !!tab);
  }
  if (card) placeCard();
  if (measuredHost) measuredHost(on);
}
new MutationObserver(() => { if (!panel.classList.contains('hidden')) placeList(); }).observe($('camPanel'), { attributes: true, attributeFilter: ['class'] });
const thumbSrc = n => n.snapshot ? (n.snapshot.startsWith('data:') ? n.snapshot : `${n.snapshot}?v=${n.snapVer || 0}`) : null;
function itemEl(n) {
  const col = catOf(n.category).color, it = mk('div', 'np-item' + (n.id === selectedId ? ' sel' : ''));
  let th;
  if (thumbSrc(n)) { th = mk('img', 'np-thumb'); th.src = thumbSrc(n); th.alt = ''; th.loading = 'lazy'; }
  else { th = mk('div', 'np-thumb'); th.style.background = hexA(col, 0.22); }
  const body = mk('div', 'np-body'), l1 = mk('div', 'np-l1'), num = mk('span', 'np-num', '#' + n.num);
  num.style.background = col;
  const sev = mk('span', 'np-sev', `${n.severity} ${SEV[n.severity - 1]}`); sev.style.color = SEV_COL[n.severity - 1];
  l1.append(num, mk('span', 'np-cat', n.category), sev);
  const l2 = mk('div', 'np-l2', (n.notes || '').split('\n')[0] || 'no description');
  if (!n.notes) l2.style.fontStyle = 'italic';
  const l3 = mk('div', 'np-l3'), time = mk('button', 'np-time', '▶ ' + fmt(n.t)), stc = mk('span', 'np-st', n.status);
  time.type = 'button'; time.title = 'Jump to this moment'; time.onclick = e => { e.stopPropagation(); jumpTo(n, false); };
  stc.style.color = STATUS_COL[n.status]; stc.style.borderColor = hexA(STATUS_COL[n.status], 0.5);
  l3.append(time, stc);
  if (n.anchor !== 'world') l3.append(mk('span', 'np-moment', 'this moment only'));
  if (n.author) l3.append(mk('span', 'np-by', n.author));
  if (n.assignee) l3.append(mk('span', 'np-by', '→ ' + n.assignee));
  if (n.due) { const d = mk('span', 'np-due' + (overdue(n) ? ' late' : ''), (overdue(n) ? 'overdue ' : 'due ') + fmtDue(n.due)); l3.append(d); }
  const rn = roomName(n); if (rn) l3.append(mk('span', 'np-room', rn));
  if (n.comments && n.comments.length) { const cm = mk('span', 'np-cmt', `💬 ${n.comments.length}`); cm.title = `${n.comments.length} comment${n.comments.length === 1 ? '' : 's'}`; l3.append(cm); }
  body.append(l1, l2, l3); it.append(th, body);
  it.onclick = () => jumpTo(n, true);
  return it;
}
function refreshList() {
  const cnt = doc.items.length;
  listBtn.textContent = cnt ? `Notes (${cnt})` : 'Notes';
  const tcnt = $('npTabNotesCnt'); if (tcnt) tcnt.textContent = cnt ? String(cnt) : '';
  if (panel.classList.contains('hidden')) return;
  const open = doc.items.filter(n => n.status !== 'Closed').length;
  $('npCount').textContent = cnt ? `· ${cnt}, ${open} not closed` : '';
  for (const { s, b } of chips) { const k = s ? doc.items.filter(n => n.status === s).length : cnt; b.textContent = `${s || 'All'} ${k}`; b.classList.toggle('on', filter.status === s); }
  fillSelects();
  const items = listedItems();
  npList.innerHTML = '';
  if (!items.length) npList.append(mk('div', 'np-empty', cnt ? 'No notes match.' : 'No notes yet. Press Note, then the problem on the view.'));
  for (const n of items) npList.append(itemEl(n));
  const sel = npList.querySelector('.sel'); if (sel) sel.scrollIntoView({ block: 'nearest' });
  const stEl = $('npStore');
  const inSite = /^\/run\//.test(location.pathname) || !!(window.__runPanel && window.__runPanel.site);
  stEl.className = 'np-store' + (storage === 'browser' || waiting ? ' warn' : '');
  stEl.textContent = viewOnly() && storage !== 'loading' ? 'This link is view only. Notes you add or change are not saved for the team.'
    : waiting ? '⚠ Not saved yet. Your changes are kept in this browser and tried again every 10 seconds.'
    : storage === 'file' ? (inSite ? 'Saved to site issues (shared across runs on this floor)' : 'Saved on this computer: viewer\\data\\annotations.json')
    : storage === 'browser' ? '⚠ Notes are kept in this browser only. Nobody else can see them.' : 'Loading…';
}

// ---------------- floor plan pins and timeline dots ----------------
const listedNotes = () => {
  const out = doc.items.filter(n => showOnView || n.id === selectedId);
  if (card && card.isNew) out.push(card.edit);
  return out;
};
hooks.afterMap = ctx => {
  mapPins = [];
  const sel = card ? card.note.id : selectedId;
  for (const n of listedNotes()) {
    const p = notePos(n), cw = mapCv.clientWidth, chh = mapCv.clientHeight, X0 = V.msx(p.x), Y0 = V.msy(p.y), on = n.id === sel;
    const X = clamp(X0, 6, cw - 6), Y = clamp(Y0, 6, chh - 6), off = X !== X0 || Y !== Y0;   // beyond the plan's edge: shown on the edge, hollow
    ctx.beginPath(); ctx.arc(X, Y, on ? 6 : 4.5, 0, 7); ctx.fillStyle = catOf(n.category).color; if (off) { ctx.globalAlpha = 0.85; ctx.lineWidth = 2.5; ctx.strokeStyle = ctx.fillStyle; ctx.stroke(); ctx.globalAlpha = 1; } else ctx.fill();
    ctx.lineWidth = on ? 2 : 1.5; ctx.strokeStyle = on ? '#fff' : '#0b0d12'; if (!off) ctx.stroke();
    if (n.anchor !== 'world') { ctx.beginPath(); ctx.arc(X, Y, 1.6, 0, 7); ctx.fillStyle = '#0b0d12'; ctx.fill(); }
    mapPins.push({ n, X, Y });
  }
};
function pinAt(ev) {
  const r = mapCv.getBoundingClientRect();
  const [x, y] = V.screenToMapPx ? V.screenToMapPx(ev.clientX - r.left, ev.clientY - r.top) : [ev.clientX - r.left, ev.clientY - r.top];
  let best = null, bd = 8; for (const p of mapPins) { const d = Math.hypot(p.X - x, p.Y - y); if (d < bd) { bd = d; best = p; } }
  return best;
}
const tipText = n => `#${n.num} ${n.category} · ${n.status} · ${fmt(n.t)}${n.notes ? ' · ' + n.notes.split('\n')[0].slice(0, 50) : ''}`;
hooks.mapTip = ev => { const p = pinAt(ev); return p ? { text: tipText(p.n) + ' (click to jump)', img: thumbSrc(p.n) } : null; };
hooks.mapClick = ev => {
  if (busy()) return true;
  const p = pinAt(ev); if (!p) { if (drawing) endDrawing(); return false; }
  if (card && card.isNew && p.n === card.edit) return true;
  jumpTo(p.n, true); return true;
};
const markY = y => Math.min(y + 13, tl.clientHeight - 6.5);   // note marks: a row under the keyframe ticks
hooks.afterTimeline = (ctx, y) => {
  tlMarks = [];
  const sel = card ? card.note.id : selectedId, my = markY(y);
  for (const n of listedNotes()) {
    const X = V.tlX(n.t), on = n.id === sel;
    ctx.beginPath(); ctx.arc(X, my, on ? 5.5 : 4.5, 0, 7); ctx.fillStyle = catOf(n.category).color; ctx.fill();
    ctx.lineWidth = on ? 2 : 1.5; ctx.strokeStyle = on ? '#fff' : '#0b0d12'; ctx.stroke();
    tlMarks.push({ n, X });
  }
};
function markAt(ev) {
  const y = tl.clientHeight / 2 + 4; if (ev.offsetY < y + 4) return null;
  let best = null, bd = 7; for (const m of tlMarks) { const d = Math.abs(m.X - ev.offsetX); if (d < bd) { bd = d; best = m; } }
  return best;
}
hooks.timelineTip = ev => { const m = markAt(ev); return m ? { time: `#${m.n.num} ${m.n.category} · ${fmt(m.n.t)}`, sub: `${m.n.status}${m.n.notes ? ' · ' + m.n.notes.split('\n')[0].slice(0, 50) : ''}`, img: thumbSrc(m.n) } : null; };
hooks.timelineDown = ev => {
  if (busy()) return true;
  if (drawing) endDrawing();
  const m = markAt(ev); if (!m) return false;
  if (!(card && card.isNew && m.n === card.edit)) jumpTo(m.n, true);
  return true;
};

// ---------------- 360 view interaction ----------------
// the video must not move away from an unfinished drawing
function busy() { const on = !!drawing && (drawing.dirs.length > 0 || !!card); if (on) toast('Finish the drawing first, or press Cancel'); return on; }
hooks.afterDraw = () => {
  if (drawing && st.frame !== drawing.frame) {
    if (!drawing.dirs.length) drawing.frame = st.frame;
    else { toast('Drawing stopped because the video moved'); endDrawing(); }
  }
  render();
};
hooks.panoClick = ev => {
  if (drawing) { addVertex(ev.clientX, ev.clientY); return true; }
  if (card && card.editPts) return true;   // moving points: a stray click must not play the video or open another note
  const n = hitTest(ev.clientX, ev.clientY);
  if (!n) return false;
  if (!(card && n === card.edit)) openCard(doc.items.find(x => x.id === n.id) || n);
  return true;
};
cv.addEventListener('pointermove', ev => {
  if (drawing) { drawing.mouse = [ev.clientX, ev.clientY]; render(); return; }
  if (ev.buttons) return;
  if (card && card.editPts) {
    const k = vertexAt(ev.clientX, ev.clientY, ev.pointerType === 'mouse' ? 12 : 22);
    cv.classList.toggle('nc-grab', k >= 0); if (k !== card.hoverPt) { card.hoverPt = k; render(); }
    return;
  }
  const n = hitTest(ev.clientX, ev.clientY), id = n ? n.id : null;
  if (id !== hoverId) { hoverId = id; cv.style.cursor = n ? 'pointer' : ''; render(); }
});
cv.addEventListener('pointerleave', () => { if (drawing) { drawing.mouse = null; render(); } else if (hoverId) { hoverId = null; cv.style.cursor = ''; render(); } });
cv.addEventListener('dblclick', ev => { if (drawing) { ev.preventDefault(); finishDrawing(); } });
document.addEventListener('click', ev => {   // the play button would move the video away from an unfinished outline
  if (ev.target.closest && ev.target.closest('#play') && busy()) { ev.stopPropagation(); ev.preventDefault(); }
}, true);
hooks.keydown = ev => {
  const k = ev.key;
  if (drawing) {
    if (k === 'Enter') { ev.preventDefault(); finishDrawing(); return true; }
    if (k === 'Escape') { cancelDrawing(); return true; }
    if (k === 'Backspace' || (ev.ctrlKey && (k === 'z' || k === 'Z'))) { ev.preventDefault(); undoCorner(); return true; }
    if ([' ', 'ArrowLeft', 'ArrowRight', ',', '.', '[', ']'].includes(k)) {
      if (busy()) { ev.preventDefault(); return true; }
      endDrawing(); return false;
    }
    if (k === 'n' || k === 'N') { finishDrawing(); return true; }
    return false;
  }
  if (card && k === 'Escape') { cancelCard(); return true; }
  return false;
};
hooks.newNote = () => { if (drawing) finishDrawing(); else startDrawing(); };
hooks.toggleList = () => toggleList();
hooks.resize = () => { if (!panel.classList.contains('hidden')) placeList(); render(); showBeside(); placeCard(); };
addBtn.onclick = () => { addBtn.blur(); hooks.newNote(); };
listBtn.onclick = () => { listBtn.blur(); toggleList(); };

// ---------------- thumbnail of the view ----------------
async function takeSnapshot(n) {
  if (!V.frameReady()) return;
  try {
    highlightId = n.id; V.draw(true);   // fresh frame with the note highlighted; copy it before the browser presents it
    const s = shown.find(q => q.n.id === n.id), W = cv.clientWidth, H = cv.clientHeight, A = 16 / 9;
    let b = s ? { ...s.g.box } : { x0: W * 0.3, y0: H * 0.3, x1: W * 0.7, y1: H * 0.7 };
    if (s && s.g.label) { const L = s.g.label; b.x0 = Math.min(b.x0, L.x); b.y0 = Math.min(b.y0, L.y); b.x1 = Math.max(b.x1, L.x + L.w); b.y1 = Math.max(b.y1, L.y + L.h); }
    let w = Math.max((b.x1 - b.x0) * 1.6, W * 0.38), h = Math.max((b.y1 - b.y0) * 1.6, W * 0.38 / A);
    if (w / h > A) h = w / A; else w = h * A;
    const k = Math.min(1, W / w, H / h); w *= k; h *= k;
    const sx = clamp((b.x0 + b.x1) / 2 - w / 2, 0, W - w), sy = clamp((b.y0 + b.y1) / 2 - h / 2, 0, H - h);
    const out = document.createElement('canvas'); out.width = 384; out.height = 216; const c = out.getContext('2d');
    const kg = cv.width / W, ko = ov.width / W;
    c.drawImage(cv, sx * kg, sy * kg, w * kg, h * kg, 0, 0, 384, 216);
    c.drawImage(ov, sx * ko, sy * ko, w * ko, h * ko, 0, 0, 384, 216);
    highlightId = null; render();
    n.snapshot = out.toDataURL('image/jpeg', 0.82); n.snapVer = Date.now();   // sent with the note (sendPictures)
    save(); refreshList();
  } catch (e) { highlightId = null; console.warn('snapshot failed', e); }
}

// ---------------- printable report (the list as filtered) ----------------
async function printReport() {
  const TL = window.__tools; if (!TL) return;
  const items = listedItems(), parts = [];
  if (filter.status) parts.push(filter.status); if (filter.category) parts.push(filter.category); if (filter.sev) parts.push(`severity ${filter.sev}+`);
  if (filter.room) parts.push(filter.room === '-' ? 'no room' : filter.room); if (filter.q) parts.push(`"${filter.q}"`);
  const head = mk('div', 'ps-head'); head.append(mk('div', 'ps-title', `Notes · ${T.title}`), mk('div', 'ps-sub', `${items.length} of ${doc.items.length} notes${parts.length ? ' · ' + parts.join(', ') : ''} · printed ${fmtDate(nowIso())}`));
  const t = mk('table'), tr = mk('tr'); for (const h of ['Picture', '#', 'Note', 'Status', 'People', 'Where']) tr.append(mk('th', '', h)); t.append(tr);
  for (const n of items) {
    const r = mk('tr'), pic = mk('td');
    if (thumbSrc(n)) { const im = mk('img', 'ps-thumb'); im.src = thumbSrc(n); pic.append(im); }
    const note = mk('td'); note.append(mk('b', '', `${n.category} · ${n.severity} ${SEV[n.severity - 1]}`), mk('div', '', n.notes || '(no description)'));
    for (const c of n.comments || []) note.append(mk('div', 'ps-dim', `${c.by} (${fmtDate(c.at)}): ${c.text}`));
    const stc = mk('td'); stc.append(mk('div', '', n.status));
    if (n.due) stc.append(mk('div', overdue(n) ? 'ps-late' : '', `${overdue(n) ? 'Overdue' : 'Due'} ${fmtDue(n.due)}`));
    const ppl = mk('td'); if (n.author) ppl.append(mk('div', '', 'Noted by ' + n.author)); if (n.assignee) ppl.append(mk('div', '', 'Assigned to ' + n.assignee));
    ppl.append(mk('div', 'ps-dim', fmtDate(n.created)));
    const wh = mk('td'); if (roomName(n)) wh.append(mk('div', '', roomName(n)));
    wh.append(mk('div', '', `Video ${fmt(n.t)}`), mk('div', 'ps-dim', n.anchor === 'world' && n.world ? `${surfaceText(n)}, x ${n.world.c[0].toFixed(1)} y ${n.world.c[1].toFixed(1)} m` : 'this moment only'));
    const a = mk('a', 'ps-dim', 'open'); a.href = `${location.origin}${location.pathname}${hashOf(n)}`; wh.append(a);
    r.append(pic, mk('td', '', '#' + n.num), note, stc, ppl, wh); t.append(r);
  }
  await TL.printSheet([head, items.length ? t : mk('div', 'ps-dim', 'No notes match the filters.'), mk('div', 'ps-foot', 'Robot360 · names are as typed by the people who made or changed each note')]);
}

// ---------------- CSV export ----------------
const localTime = iso => { const d = new Date(iso); if (isNaN(d)) return iso || ''; const p = v => String(v).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
function exportCsv() {
  const cell = (v, text) => { let s = v === null || v === undefined ? '' : String(v); if (text && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['number', 'category', 'status', 'severity', 'severity_label', 'notes', 'noted_by', 'assigned_to', 'due', 'room', 'created', 'updated', 'video_time', 'video_seconds', 'frame',
    'mapping_seconds', 'pinned_to', 'surface', 'x_m', 'y_m', 'z_m', 'robot_x_m', 'robot_y_m', 'robot_heading_deg', 'picture', 'open_link', 'comments_count', 'comments', 'history_count'];
  const rows = [head.join(',')];
  for (const n of [...doc.items].sort((a, b) => a.num - b.num)) {
    const w = n.anchor === 'world' && n.world ? n.world : null;
    const cmts = Array.isArray(n.comments) ? n.comments : [], hist = Array.isArray(n.history) ? n.history : [];
    const cmtText = cmts.map(c => `${localTime(c.at)} ${c.by}: ${c.text}`).join(' | ');
    rows.push([cell(n.num), cell(n.category, 1), cell(n.status), cell(n.severity), cell(SEV[n.severity - 1]), cell(n.notes, 1), cell(n.author, 1), cell(n.assignee, 1), cell(n.due), cell(roomName(n), 1), cell(localTime(n.created)), cell(localTime(n.updated)),
      cell(fmt(n.t)), cell(n.t.toFixed(2)), cell(n.frame), cell((n.t + T.robotOffset).toFixed(2)), cell(w ? 'building' : 'moment only'), cell(w ? surfaceText(n) : ''),
      cell(w ? w.c[0] : ''), cell(w ? w.c[1] : ''), cell(w ? w.c[2] : ''), cell(n.robot.x), cell(n.robot.y), cell(n.robot.heading),
      cell(n.snapshot && !n.snapshot.startsWith('data:') ? n.snapshot.replace(/\//g, '\\') : ''), cell(`${location.origin}${location.pathname}${hashOf(n)}`),
      cell(cmts.length), cell(cmtText, 1), cell(hist.length)].join(','));
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = `${T.id || 'hallway'}_notes_${new Date().toISOString().slice(0, 10)}.csv`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Exported ${doc.items.length} note${doc.items.length === 1 ? '' : 's'} to your Downloads folder`);
}

// ---------------- load / save ----------------
function normalize(j) {
  const d = { version: 1, title: T.title, video: T.video, categories: DEFAULT_CATS.map(c => ({ ...c })), items: [] };
  for (const c of j.categories || []) if (c && c.name && !d.categories.some(x => x.name === c.name)) d.categories.push({ name: String(c.name), color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : '#cfd6e2' });
  for (const n of j.items || []) {
    if (!n || !n.id || !Array.isArray(n.dirs) || !n.dirs.length) continue;
    d.items.push({ status: 'Open', severity: 2, notes: '', author: '', assignee: '', due: '', category: 'Observation', anchor: 'moment', snapshot: null, ...n,
      comments: Array.isArray(n.comments) ? n.comments : [],
      history: Array.isArray(n.history) ? n.history : [],
      frame: clampF(n.frame | 0), t: +n.t || (n.frame | 0) / FPS, robot: n.robot || { x: r3(fx(clampF(n.frame | 0))), y: r3(fy(clampF(n.frame | 0))), heading: 0 } });
  }
  if (j.updated) d.updated = j.updated;
  return d;
}
const viewOnly = () => !!window.__robot360ViewOnly;   // a shared link that cannot change anything
const refusal = what => `This link is view only, so ${what} not saved. Ask for a link that can edit notes.`;
const RETRY_MS = 10000;
let saveTimer = 0, retryTimer = 0, loadTimer = 0;
let pending = false;                          // the notes changed since the last save
let sending = null;                           // the save on its way
let waiting = false;                          // the last save failed: it is tried again until it works
let unsaved = '';                             // after a refused save: what every later change says too
// base: each note as the server last had it. What differs from it was changed on this page, and only that is sent, so
// two devices can have the same notes open. A note without a base is new. known: every note the server has given this
// page; one that is no longer in doc was deleted here. unsent: comments still to be added on the server.
const base = new Map(); let known = new Set(), unsent = [];
const changedIn = n => { const b = base.get(n.id); return b ? FIELDS.filter(k => !same(n[k], b[k])) : null; };
function outbox() {
  const have = new Set(doc.items.map(n => n.id)), edited = {}, added = [];
  for (const n of doc.items) {
    const ks = changedIn(n); if (!ks) added.push(n.id);
    else if (ks.length) edited[n.id] = Object.fromEntries(ks.map(k => [k, base.get(n.id)[k] ?? null]));
  }
  return { added, edited, removed: [...known].filter(id => !have.has(id)) };
}
function unsavedCount() { const o = outbox(); return { notes: new Set([...o.added, ...Object.keys(o.edited), ...o.removed]).size, comments: unsent.length }; }
function keepLocal() {   // this browser's own copy, with what the server still has to get
  const { notes, comments } = unsavedCount(), open = notes || comments;
  const out = open ? { base: Object.fromEntries(doc.items.filter(n => changedIn(n)?.length).map(n => [n.id, base.get(n.id)])), known: [...known], comments: unsent } : undefined;
  try { localStorage.setItem(LS_NOTES, JSON.stringify({ ...doc, storage: open ? 'browser' : storage, out })); return true; }
  catch (e) { console.warn('local copy failed', e); return false; }
}
function restoreLocal(local) {
  doc = normalize(local); const out = local.out || {};
  known = new Set(out.known || []); unsent = Array.isArray(out.comments) ? out.comments : []; base.clear();
  for (const n of doc.items) if (known.has(n.id)) base.set(n.id, out.base?.[n.id] || copy(n));
}
const laterOf = (a, b) => String(a || '') > String(b || '') ? a : b;
// The notes as the server has them now (j), put into this page. was: each note as this page last sent or got it. What
// was changed here since then stays and is sent next, unless someone else changed the same field later.
function takeIn(j, was, kept = []) {
  const fresh = normalize(j), here = new Set(fresh.items.map(n => n.id)), lost = [];
  for (const c of fresh.categories) if (!doc.categories.some(x => x.name === c.name)) doc.categories.push(c);
  for (const s of fresh.items) {
    const n = doc.items.find(x => x.id === s.id), w = was.get(s.id);
    if (!n && known.has(s.id) && !kept.includes(s.id)) { base.set(s.id, copy(s)); continue; }   // deleted here meanwhile
    base.set(s.id, copy(s));
    if (!n) { doc.items.push(s); continue; }
    const newer = String(n.updated || '') > String(s.updated || '');
    const mine = w ? FIELDS.filter(k => !same(n[k], w[k])) : newer ? FIELDS : [], over = w && !newer ? mine.filter(k => !same(s[k], w[k]) && !same(s[k], n[k])) : [];
    if (over.some(k => TYPED.includes(k))) lost.push({ num: s.num, fields: over });
    const stay = mine.filter(k => !over.includes(k)), old = new Set(((w && w.history) || []).map(h => JSON.stringify(h)));
    if (stay.length) { s.updated = laterOf(n.updated, s.updated); if (w) s.history = [...s.history, ...(n.history || []).filter(h => !old.has(JSON.stringify(h)))]; }
    for (const k of new Set([...Object.keys(n), ...Object.keys(s)])) if (!stay.includes(k)) { if (k in s) n[k] = s[k]; else delete n[k]; }
  }
  doc.items = doc.items.filter(n => {
    if (here.has(n.id) || !was.has(n.id)) return true;
    base.delete(n.id);   // someone else deleted it; if it was changed here meanwhile it is sent again as a new one
    if (FIELDS.every(k => same(n[k], was.get(n.id)[k]))) return false;
    if (!String(n.snapshot || '').startsWith('data:')) n.snapshot = null;
    return true;
  });
  for (const id of [...base.keys()]) if (!here.has(id)) base.delete(id);
  known = new Set(here);
  for (const n of doc.items) if (!base.has(n.id) && doc.items.some(x => x !== n && x.num === n.num)) n.num = Math.max(...doc.items.map(x => x.num || 0)) + 1;
  return lost;
}
const FIELD_NAMES = { notes: 'description', author: 'noted by', assignee: 'assigned to', due: 'due date' };
const sayLost = lost => { if (lost.length) toast(lost.map(l => `#${l.num}: ${[...new Set(l.fields.map(k => POSITION.includes(k) ? 'place' : FIELD_NAMES[k] || k))].join(', ')}`).join(' · ') + '. Someone else changed this after you, so theirs is kept.', 8000); };

const waitEl = mk('div', 'panel hidden'), waitText = mk('span'), waitBtn = mk('button', '', 'Try now'); waitEl.id = 'noteWait'; waitEl.setAttribute('role', 'status');
waitBtn.type = 'button'; waitBtn.onclick = () => { if (loadTimer) load(); else { pending = true; flush(); } }; waitEl.append(waitText, waitBtn); document.body.appendChild(waitEl);
let waitTimer = 0;
function paintWait(done = false) {
  clearTimeout(waitTimer);
  const on = waiting || !!loadTimer; waitEl.classList.toggle('hidden', !on && !done); waitBtn.hidden = !on;
  waitEl.style.bottom = V.barH() + 8 + 'px';
  if (waiting) {
    const { notes, comments } = unsavedCount(), k = notes || comments, what = notes ? 'note' : 'comment';
    waitText.textContent = `${k} ${what}${k === 1 ? '' : 's'} not saved yet. Trying again` + (keepLocal() ? '' : '. Keep this page open');
  } else if (loadTimer) waitText.textContent = 'The saved notes could not be loaded. Trying again';
  else if (done) { waitText.textContent = 'All notes saved'; waitTimer = setTimeout(() => paintWait(), 3000); }
  toastEl.style.bottom = on || done ? V.barH() + 16 + waitEl.offsetHeight + 'px' : '';   // the message goes above this line
}
// a note that is still being placed in the building goes out with its place, if that does not take long
function save() { pending = true; clearTimeout(saveTimer); saveTimer = setTimeout(flush, placing.size ? 4000 : 250); }
// Everything still to be saved, one save at a time. Answers whether it all arrived.
function flush() {
  clearTimeout(saveTimer); clearTimeout(retryTimer);
  sending = sending || (async () => {
    try { while (pending || unsent.length) if (!await send()) return false; return true; } finally { sending = null; }
  })();
  return sending;
}
const put = (body, more) => fetch('api/notes', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...more });
const sendComment = (c, more) => fetch(`api/notes/${encodeURIComponent(c.note)}/comment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id, by: c.by, text: c.text }), ...more });
const inTime = () => AbortSignal.timeout(30000);
const answered = async r => { if (r.ok) return r.json().catch(() => ({})); throw Object.assign(new Error('HTTP ' + r.status), { status: r.status }); };
async function sendPictures() {   // a new picture is held in the note until the server has it
  for (const n of doc.items) {
    const pic = n.snapshot; if (!String(pic || '').startsWith('data:') || same(base.get(n.id)?.snapshot, pic)) continue;
    const blob = await (await fetch(pic)).blob();
    const r = await fetch(`api/snapshot/${n.id}.jpg`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: blob, signal: inTime() });
    if (r.status >= 500) throw new Error('HTTP ' + r.status);
    if (r.ok && n.snapshot === pic) n.snapshot = `data/snapshots/${n.id}.jpg`;
  }
}
async function send() {
  const notes = pending; pending = false; doc.updated = nowIso(); keepLocal();
  if (storage !== 'file') { if (unsaved) toast(unsaved, 8000); refreshList(); return false; }
  try {
    if (notes) {
      if (!viewOnly()) await sendPictures();
      const was = new Map(doc.items.map(n => [n.id, copy(n)])), j = await answered(await put({ ...doc, ...outbox() }, { signal: inTime() }));
      const lost = j.notes ? takeIn(j.notes, was, j.kept) : [];
      if (!j.notes) { base.clear(); for (const [id, n] of was) base.set(id, n); known = new Set(was.keys()); }   // a server from before `edited`
      sayLost([...(j.lost || []).filter(l => l.fields.some(k => TYPED.includes(k))), ...lost]);
      for (const id of j.kept || []) { const n = doc.items.find(x => x.id === id); if (n) toast(whyKept(n) || `#${n.num} can't be deleted in this visit.`, 8000); }
    }
    while (unsent.length) {
      const c = unsent[0], n = doc.items.find(x => x.id === c.note), r = await sendComment(c, { signal: inTime() });
      if (r.status >= 500 || r.status === 401 || r.status === 403) throw Object.assign(new Error('HTTP ' + r.status), { status: r.status });
      const j = await r.json().catch(() => ({})); unsent = unsent.filter(x => x !== c);
      if (!r.ok) toast(r.status === 404 ? `The note was deleted on another device, so this comment has no place: “${c.text}”` : `Could not add the comment “${c.text}”: ${j.error || 'HTTP ' + r.status}`, 12000);
      else if (n && j.item) { n.comments = Array.isArray(j.item.comments) ? j.item.comments : n.comments; n.updated = laterOf(n.updated, j.item.updated); }
      if (window.__runPanel && window.__runPanel.loadIssues) window.__runPanel.loadIssues();
    }
  } catch (e) {
    console.warn('save failed', e); if (notes) pending = true;
    if (viewOnly()) {
      pending = false; storage = 'browser'; keepLocal(); unsaved = refusal('your changes to the notes are'); toast(unsaved, 8000); refreshList(); return false;
    }
    waiting = true; retryTimer = setTimeout(flush, RETRY_MS); afterSave(); return false;
  }
  if (!pending && !unsent.length && waiting) { waiting = false; afterSave(true); } else afterSave();
  return true;
}
function afterSave(done = false) { keepLocal(); paintWait(done); refreshAll(); if (card) refreshCard(card.note.id); }
async function postComment(n, by, text, quiet = false) {
  const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  by = by.slice(0, 80); text = text.slice(0, 2000);
  if (viewOnly()) { toast(refusal('your comment is'), 8000); return; }
  if (storage !== 'file') {
    const at = nowIso(); (n.comments = Array.isArray(n.comments) ? n.comments : []).push({ id, at, by, text }); n.updated = at; save();
    if (card) refreshCard(n.id); refreshList(); toast('Comment added in this browser only'); return;
  }
  unsent.push({ id, note: n.id, by, text });
  const saved = flush(); if (card) refreshCard(n.id);   // sent first: nothing on the card can hold it up
  await saved;
  if (unsent.some(c => c.id === id)) toast('Your comment is kept here and is added as soon as the connection is back', 6000);
  else if (!quiet && (n.comments || []).some(c => c.id === id)) toast('Comment added');
}
addEventListener('online', () => { if (waiting) flush(); else if (loadTimer) load(); });
addEventListener('pagehide', () => {   // no time to wait for an answer: the copy in this browser settles it at the next opening
  if (storage !== 'file' || !(pending || unsent.length)) return;
  keepLocal(); if (pending) put({ ...doc, ...outbox() }, { keepalive: true }).catch(() => { });
  for (const c of unsent) if (base.has(c.note)) sendComment(c, { keepalive: true }).catch(() => { });
});
let opened = false;
async function load() {
  clearTimeout(loadTimer); loadTimer = 0;
  if (card || drawing) { loadTimer = setTimeout(load, RETRY_MS); return; }
  let local = null, again = false; try { local = JSON.parse(localStorage.getItem(LS_NOTES) || 'null'); } catch { }
  try {
    // a page without a server behind it (a demo, a file) never gets one; a server that is busy or restarting comes back
    const r = await fetch('api/notes', { cache: 'no-store' }).catch(e => { again = location.protocol !== 'file:'; throw e; });
    again = r.status >= 500;
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('no notes api');
    const j = await r.json(); if (!j || !Array.isArray(j.items)) throw new Error('bad notes file');
    if (local && local.storage === 'browser' && Array.isArray(local.items)) {   // changed while it could not be saved
      if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));   // feedback.js, last on the page, says if this link is view only
      restoreLocal(local); storage = 'file'; sayLost(takeIn(j, new Map(base)));
      const { notes, comments } = unsavedCount();
      if (notes || comments) {
        pending = notes > 0;
        if (await flush()) toast(`Saved ${[notes && `${notes} note${notes > 1 ? 's' : ''}`, comments && `${comments} comment${comments > 1 ? 's' : ''}`].filter(Boolean).join(' and ')} that this browser had kept`, 4000);
      } else keepLocal();
    } else { doc = normalize(j); storage = 'file'; base.clear(); for (const n of doc.items) base.set(n.id, copy(n)); known = new Set(base.keys()); }
  } catch (e) {
    storage = 'browser';
    if (local && Array.isArray(local.items)) restoreLocal(local);
    if (again) loadTimer = setTimeout(load, RETRY_MS);
  }
  paintWait(); refreshAll(); if (!opened) { opened = true; openFromHash(); }
}
// ...index.html#note=3&id=n1a2b opens that note. The id finds it whatever its number is; #note=3 alone still works.
const hashOf = n => `#note=${n.num}&id=${encodeURIComponent(n.id)}`;
function openFromHash() {
  const m = /note=(\d+)/.exec(location.hash); if (!m) return;
  const id = /&id=([^&]+)/.exec(location.hash), n = doc.items.find(x => id ? x.id === decodeURIComponent(id[1]) : x.num === +m[1]);
  if (n) setTimeout(() => jumpTo(n, true), 300); else if (id) toast(`#${m[1]} is not in this visit any more`, 5000);
}
addEventListener('hashchange', openFromHash);

window.__notes = { get doc() { return doc; }, occluded, get storage() { return storage; }, get shown() { return shown; }, get card() { return card; }, get drawing() { return drawing; },
  refresh: refreshAll, refreshCard, drawAround, get waiting() { return waiting; }, get unsent() { return unsent; },
  // the run panel changed this note on the server
  synced(n) { if (base.has(n.id)) base.set(n.id, { ...base.get(n.id), ...copy(Object.fromEntries(['status', 'updated'].map(k => [k, n[k]]))) }); },
  listedItems, printReport, get filter() { return filter; }, roomName,
  pinAt, startDrawing, finishDrawing, addVertex, jumpTo, openCard, commitCard, toggleList, attachMeasured, setMeasured, attachInspect, setDrawerTab, setInspectBadge, get activeTab() { return activeTab; }, get drawerOpen() { return !panel.classList.contains('hidden'); }, exportCsv, render, save, flush, toast, refusal, viewOnly };
load();
})();
