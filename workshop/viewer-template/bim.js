// bim.js - BIM compare: the design model (IFC, imported with "robot360 bim import") beside the 360 view, locked to
// the same spot and view direction, like OpenSpace's BIM compare. J (or the "BIM" button) splits the screen: 360
// photo on the left, the model on the right, turning and zooming together (the lock in the middle unlocks them).
// "Overlay" draws the model over the photo instead (opacity slider). Click a model element for its type, name and
// GlobalId; "Measure" measures between two points of the model (snaps to corners and edges), and design
// measurements are drawn on the photo too. The model's walls are drawn on the floor plan and, in the point cloud
// view, the model is shown over the cloud. "Align" places the model on the robot map: click the same 2-3 corners on
// the model's plan and on the robot's plan; saved per floor (align.json beside the model), so every run on the floor
// uses it. Files: data/bim/model.json + model.bin (lib/bim.mjs), api/bim/align and api/bim/measurements (serve.mjs).
(() => {
'use strict';
const V = window.__viewer, NT = window.__notes, SC = window.__scene, C = window.__cloud;
if (!V || !V.hooks || !NT) return;
const { T, D2R, hooks, st, pv, fx, fy, N } = V;
const { CAM } = SC;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap180 = a => ((a % 360) + 540) % 360 - 180;
const fmtLen = m => m < 1 ? `${Math.round(m * 100)} cm` : `${m.toFixed(2)} m`;
const LS = 'robot360.bim.v1' + (T.id ? ':' + T.id : '');
const CUT = 1.2;            // m above the storey floor: the height of the model's section on the floor plan
const SNAP_PX = 12;         // corners within this many pixels of a click are snapped to

// ---------------- state ----------------
let M = null;               // model: { json, P (Float32 local xyz), Col (Uint8 rgba), Tri (Uint32), Edg (Uint32) }
let A = null;               // placement on the map: { theta (deg), tx, ty, tz, storey (name|null), pairs, rms, scale, saved }
let alignStore = 'none', storey = -1, visTri = null, visEdg = null, section = null;
const view = { on: false, mode: 'split', locked: true, daz: 0, dpitch: 0, opacity: 0.45, onPlan: true, inCloud: true };
let selected = null;        // element index
let meas = { version: 1, items: [] }, measStore = 'none', measuring = null, hover = null, selMeas = null;

// ---------------- page elements ----------------
const btn = mk('button', 'hidden', 'BIM'); btn.id = 'bimBtn'; btn.title = 'Compare with the design model (J)';
($('notesBtn') || $('addNote')).after(btn);
const cv = mk('canvas'); cv.id = 'bimCv'; cv.className = 'hidden';
const ov = mk('canvas'); ov.id = 'bimOv'; ov.className = 'hidden';            // labels on the model pane
const pov = mk('canvas'); pov.id = 'bimPov';                                    // design measurements on the 360 view
$('ov').after(pov, cv, ov);
const divider = mk('div', 'bim-div hidden');
const lockBtn = mk('button', 'bim-lock on', '🔒'); lockBtn.title = 'Locked: the model turns with the 360 view (click to turn them separately)';
divider.append(lockBtn);
const paneLbl = mk('div', 'bim-lbl hidden');
const bar = mk('div', 'panel bim-bar hidden');
const segSplit = mk('button', 'on', 'Split'), segOver = mk('button', '', 'Overlay');
segSplit.title = '360 photo and model side by side'; segOver.title = 'The model drawn over the 360 photo (O)';
const seg = mk('div', 'seg'); seg.append(segSplit, segOver);
const opac = mk('input'); opac.type = 'range'; opac.min = '0.1'; opac.max = '0.9'; opac.step = '0.05'; opac.value = String(view.opacity); opac.title = 'How strongly the model is drawn over the photo';
const opacWrap = mk('label', 'bim-opac hidden'); opacWrap.append(opac);
const storeySel = mk('select'); storeySel.title = 'Which storey of the model to show';
const bMeasure = mk('button', '', 'Measure'); bMeasure.title = 'Measure the design: click two points on the model (snaps to corners)';
const bAlign = mk('button', '', 'Align…'); bAlign.title = 'Place the model on the robot map: 2-3 matching corners';
const chkPlan = mk('label', 'bim-chk'); const cbPlan = mk('input'); cbPlan.type = 'checkbox'; cbPlan.checked = view.onPlan; chkPlan.append(cbPlan, ' on plan'); chkPlan.title = 'Draw the model\'s walls on the floor plan';
const bClose = mk('button', '', '×'); bClose.title = 'Close BIM compare (J)';
bar.append(seg, opacWrap, storeySel, bMeasure, bAlign, chkPlan, bClose);
const info = mk('div', 'panel bim-info hidden');
const banner = mk('div', 'ms-banner hidden bim-banner');
document.body.append(divider, paneLbl, bar, info, banner);

// ---------------- data ----------------
const guest = () => !!window.__robot360Guest; // on a shared link the saved position and measurements are read only
const api = (path, opts) => fetch(path, { cache: 'no-store', ...opts });
async function loadModel() {
  let j;
  try { const r = await api('data/bim/model.json'); if (!r.ok) return false; j = await r.json(); } catch { return false; }
  if (!j || j.kind !== 'robot360-bim') return false;
  const b = await (await api('data/bim/model.bin')).arrayBuffer(), L = j.layout;
  M = { json: j, P: new Float32Array(b, L.positions.offset, L.positions.bytes / 4), Col: new Uint8Array(b, L.colors.offset, L.colors.bytes),
    Tri: new Uint32Array(b, L.triangles.offset, L.triangles.bytes / 4), Edg: new Uint32Array(b, L.edges.offset, L.edges.bytes / 4) };
  M.hidden = new Set(j.hiddenTypes || []);
  return true;
}
async function loadAlign() {
  try { const r = await api('api/bim/align'); if (r.ok) { const a = await r.json(); alignStore = 'file'; if (a && Number.isFinite(a.theta)) return a; return null; } } catch { }
  alignStore = 'browser'; try { return JSON.parse(localStorage.getItem(LS + ':align')); } catch { return null; }
}
async function saveAlign() {
  const body = JSON.stringify({ version: 1, ...A, modelSha: M.json.source.sha1, model: M.json.source.file, saved: new Date().toISOString() });
  try { localStorage.setItem(LS + ':align', body); } catch { }
  if (alignStore !== 'file') return true;
  try { const r = await api('api/bim/align', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }); return r.ok; } catch { return false; }
}
async function loadMeas() {
  try { const r = await api('api/bim/measurements'); if (r.ok) { measStore = 'file'; const d = await r.json(); if (d && Array.isArray(d.items)) meas = d; return; } } catch { }
  measStore = 'browser'; try { const d = JSON.parse(localStorage.getItem(LS + ':meas')); if (d && Array.isArray(d.items)) meas = d; } catch { }
}
function saveMeas() {
  const body = JSON.stringify(meas); try { localStorage.setItem(LS + ':meas', body); } catch { }
  if (measStore === 'file' && !guest()) api('api/bim/measurements', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }).catch(() => { });
}

// ---------------- placement: model (local) <-> map ----------------
const toMap = (p, a = A) => { const t = a.theta * D2R, c = Math.cos(t), s = Math.sin(t); return [c * p[0] - s * p[1] + a.tx, s * p[0] + c * p[1] + a.ty, (p[2] || 0) + a.tz]; };
const toLocal = (p, a = A) => { const t = a.theta * D2R, c = Math.cos(t), s = Math.sin(t), x = p[0] - a.tx, y = p[1] - a.ty; return [c * x + s * y, -s * x + c * y, (p[2] || 0) - a.tz]; };
const storeyZ = () => storey >= 0 ? M.json.storeys[storey].z : M.json.bbox.min[2];
// first guess before anyone aligned it: the storey's middle on the middle of the robot's path, its floor on the map floor
function guessAlign() {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let i = 0; i < N; i += 15) { x0 = Math.min(x0, fx(i)); x1 = Math.max(x1, fx(i)); y0 = Math.min(y0, fy(i)); y1 = Math.max(y1, fy(i)); }
  const b = M.json.bbox, cm = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2];
  return { theta: 0, tx: (x0 + x1) / 2 - cm[0], ty: (y0 + y1) / 2 - cm[1], tz: CAM.floorZ - storeyZ(), storey: storey >= 0 ? M.json.storeys[storey].name : null, pairs: [], rms: null, scale: null, guessed: true };
}
// least-squares rotation + shift from point pairs (same maths as lib/bim.mjs fitAlign)
function fitPairs(pairs, theta0) {
  const n = pairs.length; if (!n) return null;
  const cm = [0, 0], cr = [0, 0]; for (const p of pairs) { cm[0] += p.m[0] / n; cm[1] += p.m[1] / n; cr[0] += p.r[0] / n; cr[1] += p.r[1] / n; }
  let th = theta0 * D2R;
  if (n >= 2) { let sxx = 0, sxy = 0; for (const p of pairs) { const a = [p.m[0] - cm[0], p.m[1] - cm[1]], b = [p.r[0] - cr[0], p.r[1] - cr[1]]; sxx += a[0] * b[0] + a[1] * b[1]; sxy += a[0] * b[1] - a[1] * b[0]; } th = Math.atan2(sxy, sxx); }
  const c = Math.cos(th), s = Math.sin(th), tx = cr[0] - (c * cm[0] - s * cm[1]), ty = cr[1] - (s * cm[0] + c * cm[1]);
  const res = pairs.map(p => Math.hypot(c * p.m[0] - s * p.m[1] + tx - p.r[0], s * p.m[0] + c * p.m[1] + ty - p.r[1]));
  let scale = null; if (n >= 2) { let a = 0, b = 0; for (const p of pairs) { a += Math.hypot(p.m[0] - cm[0], p.m[1] - cm[1]); b += Math.hypot(p.r[0] - cr[0], p.r[1] - cr[1]); } scale = a > 0 ? b / a : null; }
  return { theta: th / D2R, tx, ty, residuals: res, rms: Math.sqrt(res.reduce((q, r) => q + r * r, 0) / n), scale };
}

// ---------------- visible part of the model, and its section for the plan ----------------
function rebuildVisible() {
  const S = M.json.storeys, els = M.json.elements, above = storey >= 0 ? S.findIndex(s => s.z > S[storey].z + 0.5) : -1;
  const tri = [], edg = [];
  M.vis = new Uint8Array(els.length);
  els.forEach((e, k) => {
    if (M.hidden.has(e.type)) return;
    const ok = storey < 0 || e.storey === storey || e.storey < 0 || (e.storey === above && /Slab|Covering|Roof/.test(e.type));
    if (!ok) return;
    M.vis[k] = 1;
    for (let q = 0; q < e.t[1]; q++) { const o = 3 * (e.t[0] + q); tri.push(M.Tri[o], M.Tri[o + 1], M.Tri[o + 2]); }
    for (let q = 0; q < e.e[1]; q++) { const o = 2 * (e.e[0] + q); edg.push(M.Edg[o], M.Edg[o + 1]); }
  });
  visTri = Uint32Array.from(tri); visEdg = Uint32Array.from(edg);
  // section at CUT above the storey floor: one segment per triangle that crosses the plane
  const zc = storeyZ() + CUT, P = M.P, seg = [];
  els.forEach((e, k) => {
    if (!M.vis[k] || e.storey === above && storey >= 0 && e.storey !== storey) return;
    for (let q = 0; q < e.t[1]; q++) {
      const o = 3 * (e.t[0] + q), v = [M.Tri[o], M.Tri[o + 1], M.Tri[o + 2]], pts = [];
      for (let a = 0; a < 3; a++) {
        const i = v[a], j = v[(a + 1) % 3], zi = P[3 * i + 2] - zc, zj = P[3 * j + 2] - zc;
        if ((zi < 0) !== (zj < 0)) { const t = zi / (zi - zj); pts.push(P[3 * i] + t * (P[3 * j] - P[3 * i]), P[3 * i + 1] + t * (P[3 * j + 1] - P[3 * i + 1])); }
      }
      if (pts.length === 4) seg.push(...pts);
    }
  });
  section = Float32Array.from(seg);
  uploadIdx();
}

// ---------------- WebGL ----------------
const gl = cv.getContext('webgl2', { antialias: true, premultipliedAlpha: false, preserveDrawingBuffer: true });
const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
function program(vs, fs) { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); return p; }
const VS = `#version 300 es
in vec3 p; in vec4 c; uniform mat4 u_mvp; uniform vec4 u_al; uniform float u_tz; out vec3 w; out vec4 col;
void main(){ vec3 m = vec3(u_al.x * p.x - u_al.y * p.y + u_al.z, u_al.y * p.x + u_al.x * p.y + u_al.w, p.z + u_tz); w = m; col = c; gl_Position = u_mvp * vec4(m, 1.0); }`;
const progFace = program(VS, `#version 300 es
precision highp float; in vec3 w; in vec4 col; uniform vec3 u_eye; uniform float u_alpha; uniform vec4 u_tint; out vec4 o;
void main(){
  vec3 n = normalize(cross(dFdx(w), dFdy(w)));
  float l = 0.50 + 0.30 * abs(n.z) + 0.20 * abs(dot(n, normalize(vec3(0.6, 0.35, 0.0))));
  vec3 base = mix(col.rgb, vec3(0.86, 0.87, 0.9), 0.25);
  base = mix(base, u_tint.rgb, u_tint.a);
  float d = length(w - u_eye), fog = clamp((d - 8.0) / 60.0, 0.0, 0.55);
  o = vec4(mix(base * l, vec3(0.11, 0.12, 0.15), fog), u_alpha * (col.a < 0.99 ? max(col.a, 0.25) : 1.0));
}`);
const progLine = program(VS, `#version 300 es
precision highp float; in vec3 w; in vec4 col; uniform vec4 u_lc; out vec4 o; void main(){ o = u_lc; }`);
const U = (p, n) => gl.getUniformLocation(p, n);
const uF = { mvp: U(progFace, 'u_mvp'), al: U(progFace, 'u_al'), tz: U(progFace, 'u_tz'), eye: U(progFace, 'u_eye'), alpha: U(progFace, 'u_alpha'), tint: U(progFace, 'u_tint') };
const uL = { mvp: U(progLine, 'u_mvp'), al: U(progLine, 'u_al'), tz: U(progLine, 'u_tz'), lc: U(progLine, 'u_lc') };
const vao = gl.createVertexArray(), bPos = gl.createBuffer(), bCol = gl.createBuffer(), bTri = gl.createBuffer(), bEdg = gl.createBuffer(), bSel = gl.createBuffer();
let selCount = 0;
function uploadModel() {
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, bPos); gl.bufferData(gl.ARRAY_BUFFER, M.P, gl.STATIC_DRAW);
  for (const p of [progFace, progLine]) { const l = gl.getAttribLocation(p, 'p'); if (l >= 0) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 3, gl.FLOAT, false, 0, 0); } }
  gl.bindBuffer(gl.ARRAY_BUFFER, bCol); gl.bufferData(gl.ARRAY_BUFFER, M.Col, gl.STATIC_DRAW);
  for (const p of [progFace, progLine]) { const l = gl.getAttribLocation(p, 'c'); if (l >= 0) { gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 4, gl.UNSIGNED_BYTE, true, 0, 0); } }
}
function uploadIdx() {
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bTri); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, visTri, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bEdg); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, visEdg, gl.STATIC_DRAW);
}
function uploadSel() {
  selCount = 0; if (selected === null) return;
  const e = M.json.elements[selected]; gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bSel); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, M.Tri.subarray(3 * e.t[0], 3 * (e.t[0] + e.t[1])), gl.STATIC_DRAW);
  selCount = 3 * e.t[1];
}

// camera of the 360 view at this frame -> matrices. Same maths as notes.js (w2c, c2v, v2s) so both panes match.
function viewMatrix(cam, lon, pitch, fov, W, H) {
  const s = Math.sin(cam.K), c = Math.cos(cam.K), y = lon * D2R, cy = Math.cos(y), sy = Math.sin(y), p = pitch * D2R, cp = Math.cos(p), sp = Math.sin(p);
  const Cw = [[s, -c, 0], [0, 0, 1], [c, s, 0]], Yw = [[cy, 0, -sy], [0, 1, 0], [sy, 0, cy]], Pw = [[1, 0, 0], [0, cp, -sp], [0, sp, cp]];
  const mul = (X, Y) => X.map(r => [0, 1, 2].map(j => r[0] * Y[0][j] + r[1] * Y[1][j] + r[2] * Y[2][j]));
  const R = mul(Pw, mul(Yw, Cw)), e = [cam.x, cam.y, cam.z], t = R.map(r => -(r[0] * e[0] + r[1] * e[1] + r[2] * e[2]));
  const tx = Math.tan(fov * D2R / 2), ty = tx * H / W, n = 0.05, f = 300, a = (f + n) / (f - n), b = -2 * f * n / (f - n);
  const rows = [[...R[0].map(v => v / tx), t[0] / tx], [...R[1].map(v => v / ty), t[1] / ty], [...R[2].map(v => v * a), t[2] * a + b], [...R[2], t[2]]];
  const Mx = new Float32Array(16); for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) Mx[col * 4 + row] = rows[row][col];
  return { M: Mx, R, eye: e, tx, ty, W, H };
}
function paneView() {
  const W = cv.clientWidth || 1, H = cv.clientHeight || 1, lon = V.viewLon() + (view.locked ? 0 : view.daz), pitch = clamp(st.pitch + (view.locked ? 0 : view.dpitch), -85, 85);
  return viewMatrix(SC.camAt(st.frame), lon, pitch, st.fov, W, H);
}
const project = (VW, p) => { const m = VW.M, x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return w > 0.05 ? [(x / w + 1) / 2 * VW.W, (1 - y / w) / 2 * VW.H, w] : null; };

function drawModel(M4, eye, alpha, edgeA, clear) {
  const t = A.theta * D2R;
  gl.bindVertexArray(vao);
  if (clear) { gl.clearColor(0.11, 0.12, 0.15, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); } else { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  gl.useProgram(progFace); gl.uniformMatrix4fv(uF.mvp, false, M4); gl.uniform4f(uF.al, Math.cos(t), Math.sin(t), A.tx, A.ty); gl.uniform1f(uF.tz, A.tz); gl.uniform3f(uF.eye, eye[0], eye[1], eye[2]);
  gl.uniform1f(uF.alpha, alpha); gl.uniform4f(uF.tint, 0, 0, 0, 0);
  gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bTri); gl.drawElements(gl.TRIANGLES, visTri.length, gl.UNSIGNED_INT, 0);
  if (selCount) { gl.uniform4f(uF.tint, 0.31, 0.70, 1, 0.65); gl.uniform1f(uF.alpha, Math.max(alpha, 0.85)); gl.polygonOffset(0, 0); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bSel); gl.drawElements(gl.TRIANGLES, selCount, gl.UNSIGNED_INT, 0); }
  gl.disable(gl.POLYGON_OFFSET_FILL);
  gl.useProgram(progLine); gl.uniformMatrix4fv(uL.mvp, false, M4); gl.uniform4f(uL.al, Math.cos(t), Math.sin(t), A.tx, A.ty); gl.uniform1f(uL.tz, A.tz);
  gl.uniform4f(uL.lc, clear ? 0.12 : 0.30, clear ? 0.13 : 0.85, clear ? 0.16 : 1.0, edgeA);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bEdg); gl.drawElements(gl.LINES, visEdg.length, gl.UNSIGNED_INT, 0);
  gl.disable(gl.BLEND);
}
function sizeCanvas(c) { const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(c.clientWidth * dpr), h = Math.round(c.clientHeight * dpr); if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } return dpr; }
let lastVW = null;
function draw() {
  drawPano();
  if (!M || !A || !view.on || (C && C.on)) return;
  sizeCanvas(cv);
  gl.viewport(0, 0, cv.width, cv.height);
  const VW = lastVW = paneView();
  if (view.mode === 'split') drawModel(VW.M, VW.eye, 1, 0.85, true);
  else drawModel(VW.M, VW.eye, view.opacity, Math.min(1, view.opacity + 0.35), false);
  drawLabels(VW);
}

// ---------------- 2D: labels on the model pane, design measurements on the photo ----------------
function seg2(ctx, a, b, color, w = 2.5, dash) { ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.setLineDash(dash || []); ctx.strokeStyle = 'rgba(0,0,0,.65)'; ctx.lineWidth = w + 3; ctx.stroke(); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.setLineDash([]); }
function dot(ctx, S, color, r = 5) { ctx.beginPath(); ctx.arc(S[0], S[1], r, 0, 7); ctx.fillStyle = color; ctx.strokeStyle = '#000b'; ctx.lineWidth = 2; ctx.fill(); ctx.stroke(); }
function tag(ctx, S, text, color, sub) {
  ctx.font = '600 13px "Segoe UI", system-ui, sans-serif'; const w1 = ctx.measureText(text).width; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; const w2 = sub ? ctx.measureText(sub).width : 0;
  const w = Math.max(w1, w2) + 14, h = sub ? 34 : 22, x = clamp(S[0] - w / 2, 4, ctx.canvas.clientWidth - w - 4), y = clamp(S[1] - h - 8, 4, ctx.canvas.clientHeight - h - 4);
  ctx.fillStyle = 'rgba(12,14,20,.88)'; ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, 6) : ctx.rect(x, y, w, h); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.font = '600 13px "Segoe UI", system-ui, sans-serif'; ctx.fillText(text, x + 7, y + 16);
  if (sub) { ctx.fillStyle = '#c9ced8'; ctx.font = '11px "Segoe UI", system-ui, sans-serif'; ctx.fillText(sub, x + 7, y + 29); }
}
const DCOL = '#5ff0d2';   // design measurements: teal, the measured (as-built) ones in measure.js are yellow
const measLines = m => { const a = m.a, b = m.b, d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), h = Math.hypot(b[0] - a[0], b[1] - a[1]); return [`${m.num}. design ${fmtLen(d)}`, `across ${fmtLen(h)} · up/down ${fmtLen(Math.abs(b[2] - a[2]))}`]; };
function drawMeasOn(ctx, proj) {
  for (const m of meas.items) {
    const A2 = proj(toMap(m.a)), B2 = proj(toMap(m.b)); if (!A2 || !B2) continue;
    const col = m.id === selMeas ? '#4fb3ff' : DCOL; seg2(ctx, A2, B2, col, 2.5, [8, 5]); dot(ctx, A2, col, 4); dot(ctx, B2, col, 4);
    const [t1, t2] = measLines(m); tag(ctx, [(A2[0] + B2[0]) / 2, (A2[1] + B2[1]) / 2], t1, col, t2);
  }
  if (measuring && measuring.a) {
    const A2 = proj(toMap(measuring.a)); if (A2) dot(ctx, A2, '#fff', 6);
    if (hover && A2) { const B2 = proj(toMap(hover.p)); if (B2) { seg2(ctx, A2, B2, '#fff', 2, [6, 4]); const d = Math.hypot(...[0, 1, 2].map(k => hover.p[k] - measuring.a[k])); tag(ctx, B2, fmtLen(d), '#fff'); } }
  }
  if (measuring && hover) { const H2 = proj(toMap(hover.p)); if (H2) dot(ctx, H2, hover.snap ? '#ffe14d' : '#fff', hover.snap ? 5 : 3.5); }
}
function drawLabels(VW) {
  const dpr = sizeCanvas(ov), ctx = ov.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, ov.clientWidth, ov.clientHeight);
  if (view.mode !== 'split') return;
  drawMeasOn(ctx, p => project(VW, p));
}
function drawPano() {
  const dpr = sizeCanvas(pov), ctx = pov.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, pov.clientWidth, pov.clientHeight);
  if (!M || !A || !view.on || (C && C.on) || !meas.items.length && !measuring) return;
  drawMeasOn(ctx, p => SC.project(p));
}

// ---------------- picking: a screen point on the model pane -> element and point (model local) ----------------
function rayAt(VW, x, y) {
  const d = [(x / VW.W * 2 - 1) * VW.tx, (1 - y / VW.H * 2) * VW.ty, 1], R = VW.R;
  const w = [0, 1, 2].map(j => R[0][j] * d[0] + R[1][j] * d[1] + R[2][j] * d[2]), L = Math.hypot(...w);
  const o = toLocal(VW.eye), t = A.theta * D2R, c = Math.cos(t), s = Math.sin(t);
  return { o, u: [(c * w[0] + s * w[1]) / L, (-s * w[0] + c * w[1]) / L, w[2] / L] };
}
function pickAt(VW, x, y) {
  if (!M) return null;
  const { o, u } = rayAt(VW, x, y), P = M.P, els = M.json.elements;
  let best = Infinity, bestEl = -1, bestTri = -1;
  for (let k = 0; k < els.length; k++) {
    if (!M.vis[k]) continue; const e = els[k];
    for (let q = 0; q < e.t[1]; q++) {
      const ti = 3 * (e.t[0] + q), i0 = 3 * M.Tri[ti], i1 = 3 * M.Tri[ti + 1], i2 = 3 * M.Tri[ti + 2];
      const e1 = [P[i1] - P[i0], P[i1 + 1] - P[i0 + 1], P[i1 + 2] - P[i0 + 2]], e2 = [P[i2] - P[i0], P[i2 + 1] - P[i0 + 1], P[i2 + 2] - P[i0 + 2]];
      const h = [u[1] * e2[2] - u[2] * e2[1], u[2] * e2[0] - u[0] * e2[2], u[0] * e2[1] - u[1] * e2[0]], a = e1[0] * h[0] + e1[1] * h[1] + e1[2] * h[2];
      if (Math.abs(a) < 1e-12) continue;
      const f = 1 / a, sv = [o[0] - P[i0], o[1] - P[i0 + 1], o[2] - P[i0 + 2]], uu = f * (sv[0] * h[0] + sv[1] * h[1] + sv[2] * h[2]); if (uu < 0 || uu > 1) continue;
      const qv = [sv[1] * e1[2] - sv[2] * e1[1], sv[2] * e1[0] - sv[0] * e1[2], sv[0] * e1[1] - sv[1] * e1[0]], vv = f * (u[0] * qv[0] + u[1] * qv[1] + u[2] * qv[2]); if (vv < 0 || uu + vv > 1) continue;
      const tt = f * (e2[0] * qv[0] + e2[1] * qv[1] + e2[2] * qv[2]);
      if (tt > 0.05 && tt < best) { best = tt; bestEl = k; bestTri = ti; }
    }
  }
  if (bestEl < 0) return null;
  let p = [o[0] + u[0] * best, o[1] + u[1] * best, o[2] + u[2] * best], snap = false;
  // snap to a corner of the element (screen distance), else to its nearest feature edge
  const e = els[bestEl], scr = q => project(VW, toMap(q)), click = [x, y];
  let bd = SNAP_PX;
  for (let q = 0; q < e.e[1]; q++) for (const vi of [M.Edg[2 * (e.e[0] + q)], M.Edg[2 * (e.e[0] + q) + 1]]) {
    const v = [P[3 * vi], P[3 * vi + 1], P[3 * vi + 2]], S = scr(v); if (!S) continue; const d = Math.hypot(S[0] - x, S[1] - y); if (d < bd) { bd = d; p = v; snap = 'corner'; }
  }
  if (!snap) {
    bd = SNAP_PX * 0.6;
    for (let q = 0; q < e.e[1]; q++) {
      const ia = M.Edg[2 * (e.e[0] + q)], ib = M.Edg[2 * (e.e[0] + q) + 1], a3 = [P[3 * ia], P[3 * ia + 1], P[3 * ia + 2]], b3 = [P[3 * ib], P[3 * ib + 1], P[3 * ib + 2]];
      const Sa = scr(a3), Sb = scr(b3); if (!Sa || !Sb) continue;
      const dx = Sb[0] - Sa[0], dy = Sb[1] - Sa[1], L2 = dx * dx + dy * dy || 1, t = clamp(((click[0] - Sa[0]) * dx + (click[1] - Sa[1]) * dy) / L2, 0, 1);
      const d = Math.hypot(Sa[0] + t * dx - x, Sa[1] + t * dy - y); if (d < bd) { bd = d; p = [0, 1, 2].map(k => a3[k] + t * (b3[k] - a3[k])); snap = 'edge'; }
    }
  }
  return { el: bestEl, p: p.map(v => Math.round(v * 1000) / 1000), t: best, snap, tri: bestTri };
}

// ---------------- info chip ----------------
function showInfo(k) {
  selected = k; uploadSel();
  if (k === null) { info.classList.add('hidden'); V.draw(); return; }
  const e = M.json.elements[k], S = e.storey >= 0 ? M.json.storeys[e.storey].name : '-';
  info.innerHTML = '';
  const close = mk('button', 'ms-small', '×'); close.onclick = () => showInfo(null);
  const h = mk('div', 'bim-ih'); h.append(mk('b', '', e.type.replace(/^Ifc/, '')), close);
  info.append(h, mk('div', 'bim-iname', e.name || '(no name)'));
  const rows = [['Storey', S], ['IFC type', e.type], ['GlobalId', e.guid]]; if (e.tag) rows.push(['Tag', e.tag]);
  const tb = mk('table'); for (const [a, b] of rows) { const tr = mk('tr'); tr.append(mk('td', '', a), mk('td', '', b)); tb.append(tr); } info.append(tb);
  info.classList.remove('hidden'); V.draw();
}

// ---------------- open / close, layout ----------------
function setOn(on) {
  view.on = on && !!M;
  if (view.on && view.mode === 'split' && window.__dateSplit && window.__dateSplit.on) window.__dateSplit.close();
  btn.classList.toggle('on', view.on);
  document.body.classList.toggle('bim-on', view.on);
  document.body.classList.toggle('bim-split', view.on && view.mode === 'split');
  document.body.classList.toggle('bim-overlay', view.on && view.mode === 'overlay');
  for (const e of [cv, ov, bar, paneLbl]) e.classList.toggle('hidden', !view.on);
  divider.classList.toggle('hidden', !(view.on && view.mode === 'split'));
  opacWrap.classList.toggle('hidden', view.mode !== 'overlay');
  if (!view.on) { stopMeasure(); info.classList.add('hidden'); }
  else if (selected !== null) info.classList.remove('hidden');
  if (C && C.on) { cc.classList.toggle('hidden', !(view.on && view.inCloud)); C.redraw(); }
  label(); st.dirty = true; V.draw(); V.drawMap(); if (hooks.resize) hooks.resize();
  if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
}
function setMode(m) { view.mode = m; segSplit.classList.toggle('on', m === 'split'); segOver.classList.toggle('on', m === 'overlay'); setOn(true); }
function setLock(on) { view.locked = on; if (on) { view.daz = 0; view.dpitch = 0; } lockBtn.classList.toggle('on', on); lockBtn.textContent = on ? '🔒' : '🔓'; lockBtn.title = on ? 'Locked: the model turns with the 360 view (click to turn them separately)' : 'Unlocked: drag the model on its own (click to lock it to the 360 view again)'; V.draw(); }
function label() {
  if (!M) return;
  const s = storey >= 0 ? M.json.storeys[storey].name : 'all storeys';
  paneLbl.innerHTML = '';
  paneLbl.append(mk('b', '', 'Design model'), mk('span', '', ` · ${M.json.source.file} · ${s}`));
  if (!A || A.guessed) paneLbl.append(mk('span', 'bim-warn', ' · not placed on the map yet' + (guest() ? '' : ': Align…')));
  else if (A.modelSha && A.modelSha !== M.json.source.sha1) paneLbl.append(mk('span', 'bim-warn', ' · model changed since it was placed' + (guest() ? '' : ': check Align…')));
  else if (A.rms != null) paneLbl.append(mk('span', 'bim-dim', ` · placed with ${A.pairs.length} points, ±${Math.max(1, Math.round(A.rms * 100))} cm`));
}

// ---------------- interaction on the model pane ----------------
let drag = null;
cv.addEventListener('pointerdown', ev => { if (view.mode !== 'split') return; drag = { x: ev.clientX, y: ev.clientY, moved: 0 }; cv.setPointerCapture(ev.pointerId); });
cv.addEventListener('pointermove', ev => {
  const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  if (!drag) { if (measuring && lastVW) { hover = pickAt(lastVW, x, y); V.draw(); } return; }
  const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y; drag.x = ev.clientX; drag.y = ev.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
  if (drag.moved < 4) return;
  const k = st.fov / cv.clientWidth;
  if (view.locked) V.setView(V.viewLon() - dx * k, st.pitch + dy * k);
  else { view.daz = wrap180(view.daz - dx * k); view.dpitch = clamp(view.dpitch + dy * k, -80, 80); V.draw(); }
});
cv.addEventListener('pointerup', ev => {
  const d = drag; drag = null; if (!d || d.moved >= 4 || !lastVW) return;
  const r = cv.getBoundingClientRect(), h = pickAt(lastVW, ev.clientX - r.left, ev.clientY - r.top);
  if (measuring) { measureClick(h); return; }
  showInfo(h ? h.el : null);
});
cv.addEventListener('wheel', ev => { ev.preventDefault(); V.zoom(ev.deltaY > 0 ? 1.08 : 1 / 1.08); }, { passive: false });

// ---------------- measuring the design ----------------
function bannerText() {
  banner.classList.toggle('hidden', !measuring);
  if (measuring) banner.textContent = measuring.a ? 'Design: click the second point on the model · Esc: stop' : 'Measure the design: click the first point on the model (corners snap) · Esc: stop';
}
function startMeasure() { const R = window.__measure; if (R && R.mode) R.stop(); if (view.mode !== 'split') setMode('split'); measuring = { a: null }; hover = null; bMeasure.classList.add('on'); pv.pause(); bannerText(); }
function stopMeasure() { measuring = null; hover = null; bMeasure.classList.remove('on'); bannerText(); V.draw(); }
// one measuring tool at a time: starting the ruler (measure.js, D) stops the design Measure, and the other way round
new MutationObserver(() => { if (measuring && document.body.classList.contains('measuring')) stopMeasure(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
function measureClick(h) {
  if (!h) { toast('Click on the model itself'); return; }
  if (!measuring.a) { measuring.a = h.p; bannerText(); V.draw(); return; }
  const m = { id: Math.random().toString(36).slice(2, 10), num: meas.items.reduce((s, q) => Math.max(s, q.num || 0), 0) + 1, a: measuring.a, b: h.p,
    elA: null, frame: st.frame, created: new Date().toISOString() };
  meas.items.push(m); selMeas = m.id; saveMeas(); measuring.a = null; hover = null; bannerText(); V.draw();
  const d = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]);
  toast(`Design ${fmtLen(d)} (model ${M.json.source.file}). Measure the same on the photo (D) to compare as built.${guest() ? ' Not saved: a shared link cannot change design measurements.' : ''}`, 5000);
}
const toastEl = $('bimToast') || (() => { const t = mk('div', 'ms-toast'); t.id = 'bimToast'; document.body.append(t); return t; })();
let toastT = 0; function toast(t, ms = 3000) { toastEl.textContent = t; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms); }

// ---------------- floor plan and point cloud ----------------
const prevMap = hooks.afterMap;
hooks.afterMap = ctx => {
  if (prevMap) prevMap(ctx);
  if (!M || !A || !view.onPlan || !view.on || !section) return;
  ctx.save(); ctx.beginPath();
  const t = A.theta * D2R, c = Math.cos(t), s = Math.sin(t), S = section;
  for (let k = 0; k < S.length; k += 4) {
    const ax = c * S[k] - s * S[k + 1] + A.tx, ay = s * S[k] + c * S[k + 1] + A.ty, bx = c * S[k + 2] - s * S[k + 3] + A.tx, by = s * S[k + 2] + c * S[k + 3] + A.ty;
    ctx.moveTo(V.msx(ax), V.msy(ay)); ctx.lineTo(V.msx(bx), V.msy(by));
  }
  ctx.strokeStyle = 'rgba(95,240,210,.85)'; ctx.lineWidth = 1.2; ctx.stroke(); ctx.restore();
};
// the model over the point cloud: drawn on a canvas between the cloud and its labels, with the cloud's camera
const cc = mk('canvas'); cc.id = 'bimCloudCv'; cc.className = 'hidden';
if (C && C.canvas) {
  const after = $('cloudOv'); if (after) after.before(cc); else C.canvas.after(cc);
  const prevAfter = C.afterDraw;
  C.afterDraw = (ctx, proj) => { if (prevAfter) prevAfter(ctx, proj); drawCloud(); };
  const prevToggle = C.onToggle;
  C.onToggle = on => { if (prevToggle) prevToggle(on); cc.classList.toggle('hidden', !(on && view.on && view.inCloud)); document.body.classList.toggle('bim-cloud', !!on); if (!on) V.draw(); };
}
// the cloud view's orbit camera as a matrix (same maths as cloudview.js matrices())
function cloudMatrix(W, H) {
  const cam = C.cam, cp = Math.cos(cam.pitch * D2R), sp = Math.sin(cam.pitch * D2R), cy = Math.cos(cam.yaw * D2R), sy = Math.sin(cam.yaw * D2R);
  const eye = [cam.tx + cam.dist * cp * cy, cam.ty + cam.dist * cp * sy, cam.tz + cam.dist * sp];
  const f = [-cp * cy, -cp * sy, -sp], r = [-sy, cy, 0], up = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const near = 0.05, far = 400, t = 1 / Math.tan(cam.fov * D2R / 2), a = W / H, dot = (v, e) => v[0] * e[0] + v[1] * e[1] + v[2] * e[2];
  const Vw = [r[0], up[0], -f[0], 0, r[1], up[1], -f[1], 0, r[2], up[2], -f[2], 0, -dot(r, eye), -dot(up, eye), dot(f, eye), 1];
  const Pm = [t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
  const Mx = new Float32Array(16); for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) { let s = 0; for (let k = 0; k < 4; k++) s += Pm[k * 4 + rr] * Vw[c * 4 + k]; Mx[c * 4 + rr] = s; }
  return { M: Mx, eye };
}
// the cloud canvas has its own WebGL context: the model is drawn there by a second copy of the program on this canvas
let cloudDraw = null;
function drawCloud() {
  if (!M || !A || !view.on || !view.inCloud || !C.on) { cc.classList.add('hidden'); return; }
  cc.classList.remove('hidden');
  if (!cloudDraw) cloudDraw = makeCloudRenderer();
  cloudDraw();
}
function makeCloudRenderer() {
  // a small separate renderer: faces lightly, edges clearly; the cloud shows through
  const g = cc.getContext('webgl2', { antialias: true, premultipliedAlpha: false });
  const s2 = (type, src) => { const s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); return s; };
  const mkp = fs => { const p = g.createProgram(); g.attachShader(p, s2(g.VERTEX_SHADER, VS)); g.attachShader(p, s2(g.FRAGMENT_SHADER, fs)); g.linkProgram(p); return p; };
  const pf = mkp(`#version 300 es
precision highp float; in vec3 w; in vec4 col; uniform float u_alpha; out vec4 o; void main(){ vec3 n = normalize(cross(dFdx(w), dFdy(w))); o = vec4(vec3(0.37, 0.94, 0.82) * (0.45 + 0.4 * abs(n.z)), u_alpha); }`);
  const pl = mkp(`#version 300 es
precision highp float; in vec3 w; in vec4 col; uniform vec4 u_lc; out vec4 o; void main(){ o = u_lc; }`);
  const va = g.createVertexArray(); g.bindVertexArray(va);
  const bp = g.createBuffer(); g.bindBuffer(g.ARRAY_BUFFER, bp); g.bufferData(g.ARRAY_BUFFER, M.P, g.STATIC_DRAW);
  for (const p of [pf, pl]) { const l = g.getAttribLocation(p, 'p'); if (l >= 0) { g.enableVertexAttribArray(l); g.vertexAttribPointer(l, 3, g.FLOAT, false, 0, 0); } }
  const bt = g.createBuffer(), be = g.createBuffer(); let upT = null, upE = null;
  return () => {
    const dpr = sizeCanvas(cc); g.viewport(0, 0, cc.width, cc.height);
    g.bindVertexArray(va);
    if (upT !== visTri) { g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, bt); g.bufferData(g.ELEMENT_ARRAY_BUFFER, visTri, g.STATIC_DRAW); upT = visTri; }
    if (upE !== visEdg) { g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, be); g.bufferData(g.ELEMENT_ARRAY_BUFFER, visEdg, g.STATIC_DRAW); upE = visEdg; }
    const { M: M4 } = cloudMatrix(cc.width, cc.height), t = A.theta * D2R;
    g.clearColor(0, 0, 0, 0); g.clear(g.COLOR_BUFFER_BIT | g.DEPTH_BUFFER_BIT); g.enable(g.DEPTH_TEST); g.enable(g.BLEND); g.blendFunc(g.SRC_ALPHA, g.ONE_MINUS_SRC_ALPHA);
    for (const [p, isLine] of [[pf, false], [pl, true]]) {
      g.useProgram(p); g.uniformMatrix4fv(g.getUniformLocation(p, 'u_mvp'), false, M4); g.uniform4f(g.getUniformLocation(p, 'u_al'), Math.cos(t), Math.sin(t), A.tx, A.ty); g.uniform1f(g.getUniformLocation(p, 'u_tz'), A.tz);
      if (isLine) { g.uniform4f(g.getUniformLocation(p, 'u_lc'), 0.37, 0.94, 0.82, 0.9); g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, be); g.drawElements(g.LINES, visEdg.length, g.UNSIGNED_INT, 0); }
      else { g.uniform1f(g.getUniformLocation(p, 'u_alpha'), 0.12); g.depthMask(false); g.bindBuffer(g.ELEMENT_ARRAY_BUFFER, bt); g.drawElements(g.TRIANGLES, visTri.length, g.UNSIGNED_INT, 0); g.depthMask(true); }
    }
    void dpr;
  };
}

// ---------------- align: 2-3 matching corners on the model's plan and the robot's plan ----------------
const al = mk('div', 'panel bim-align hidden');
const alHead = mk('div', 'hdr'); alHead.append(mk('span', '', 'Place the design model on the robot map'), mk('span', 'hint', 'click a corner on the model, then the same corner on the robot map'));
const alBody = mk('div', 'bim-al-body');
const cvM = mk('canvas'), cvR = mk('canvas');
const boxM = mk('div', 'bim-al-pane'), boxR = mk('div', 'bim-al-pane');
boxM.append(mk('div', 'bim-al-cap', 'Design model (section at 1.2 m)'), cvM); boxR.append(mk('div', 'bim-al-cap', 'Robot map (model shown in teal where it is placed now)'), cvR);
alBody.append(boxM, boxR);
const alSide = mk('div', 'bim-al-side');
const pairList = mk('div', 'bim-al-pairs'), fitLine = mk('div', 'bim-al-fit');
const nud = mk('div', 'bim-al-nudge');
const nb = (t, title, f) => { const b = mk('button', '', t); b.title = title; b.onclick = f; return b; };
const zLbl = mk('span', 'bim-al-z');
nud.append(mk('div', 'bim-al-sub', 'Fine-tune'),
  nb('←', 'Move the model 5 cm left on the map (Shift: 1 cm)', ev => nudge(-1, 0, 0, ev)), nb('→', 'Move 5 cm right', ev => nudge(1, 0, 0, ev)),
  nb('↑', 'Move 5 cm up the map', ev => nudge(0, 1, 0, ev)), nb('↓', 'Move 5 cm down the map', ev => nudge(0, -1, 0, ev)),
  nb('⟲', 'Turn 0.25° anticlockwise (Shift: 0.05°)', ev => nudge(0, 0, 1, ev)), nb('⟳', 'Turn 0.25° clockwise', ev => nudge(0, 0, -1, ev)),
  mk('div', 'bim-al-sub', 'Model floor height'), nb('−', 'Lower the model 1 cm', () => { draft.tz -= 0.01; alRefresh(); }), zLbl, nb('+', 'Raise the model 1 cm', () => { draft.tz += 0.01; alRefresh(); }));
const alStorey = mk('select'); alStorey.title = 'The storey of the model that this floor of the building is';
const alBtns = mk('div', 'bim-al-btns');
const bUndo = nb('Undo point', 'Remove the last point', () => { if (pend) pend = null; else draft.pairs.pop(); refit(); });
const bClear = nb('Clear points', 'Start the points again', () => { draft.pairs = []; pend = null; refit(); });
const bSave = nb('Save placement', 'Save for every run on this floor', async () => { A = { ...draft, guessed: false }; delete A.residuals; const ok = await saveAlign(); toast(ok ? (alignStore === 'file' ? 'Placement saved for this floor' : 'Placement saved in this browser only (no viewer server)') : 'Could not save: is the viewer server running?'); closeAlign(); label(); V.drawMap(); V.draw(); });
const bCancel = nb('Cancel', 'Close without saving', () => { closeAlign(); });
bSave.classList.add('bim-primary');
alBtns.append(bUndo, bClear, bCancel, bSave);
alSide.append(mk('div', 'bim-al-sub', 'This floor is model storey'), alStorey, mk('div', 'bim-al-sub', 'Matching points'), pairList, fitLine, nud, alBtns);
al.append(alHead, alBody, alSide); document.body.append(al);
let draft = null, pend = null;          // pend: model point waiting for its robot-map partner
const pv2 = { m: { cx: 0, cy: 0, s: 10 }, r: { cx: 0, cy: 0, s: 10 } };
function openAlign() {
  if (!M) return; pv.pause();
  draft = JSON.parse(JSON.stringify(A && !A.guessed ? A : guessAlign())); draft.pairs = draft.pairs || []; pend = null;
  alStorey.innerHTML = ''; M.json.storeys.forEach((s, k) => { const o = mk('option', '', `${s.name} (z ${s.z.toFixed(2)} m)`); o.value = String(k); alStorey.append(o); });
  const oa = mk('option', '', 'All storeys'); oa.value = '-1'; alStorey.append(oa); alStorey.value = String(storey);
  al.classList.remove('hidden');
  fitView();
  refit();
}
function closeAlign() { al.classList.add('hidden'); draft = null; pend = null; }
function fitView() {
  const size = c => { const dpr = Math.min(devicePixelRatio || 1, 2); c.width = Math.round(c.clientWidth * dpr); c.height = Math.round(c.clientHeight * dpr); };
  size(cvM); size(cvR);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const S = section; for (let k = 0; k < S.length; k += 2) { x0 = Math.min(x0, S[k]); x1 = Math.max(x1, S[k]); y0 = Math.min(y0, S[k + 1]); y1 = Math.max(y1, S[k + 1]); }
  if (!(x1 > x0)) { const b = M.json.bbox; x0 = b.min[0]; x1 = b.max[0]; y0 = b.min[1]; y1 = b.max[1]; }
  pv2.m = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, s: Math.min(cvM.clientWidth / (x1 - x0 + 2), cvM.clientHeight / (y1 - y0 + 2)) };
  let a0 = 1e9, b0 = 1e9, a1 = -1e9, b1 = -1e9; for (let i = 0; i < N; i += 15) { a0 = Math.min(a0, fx(i)); a1 = Math.max(a1, fx(i)); b0 = Math.min(b0, fy(i)); b1 = Math.max(b1, fy(i)); }
  pv2.r = { cx: (a0 + a1) / 2, cy: (b0 + b1) / 2, s: Math.min(cvR.clientWidth / (a1 - a0 + 6), cvR.clientHeight / (b1 - b0 + 6)) };
}
const w2s = (v, x, y, c) => [c.clientWidth / 2 + (x - v.cx) * v.s, c.clientHeight / 2 - (y - v.cy) * v.s];
const s2w = (v, X, Y, c) => [v.cx + (X - c.clientWidth / 2) / v.s, v.cy - (Y - c.clientHeight / 2) / v.s];
function refit() {
  const f = fitPairs(draft.pairs, draft.theta);
  if (f) { draft.theta = f.theta; draft.tx = f.tx; draft.ty = f.ty; draft.rms = draft.pairs.length >= 2 ? f.rms : null; draft.scale = f.scale; draft.residuals = f.residuals; }
  else { draft.rms = null; draft.scale = null; draft.residuals = []; }
  alRefresh();
}
function nudge(dx, dy, dth, ev) {
  const k = ev && ev.shiftKey ? 0.2 : 1;
  if (dth) { // turn about the middle of the robot map view so the model doesn't swing away
    const c0 = [pv2.r.cx, pv2.r.cy], loc = toLocal([c0[0], c0[1], 0], draft); draft.theta += dth * 0.25 * k; const back = toMap(loc, draft); draft.tx += c0[0] - back[0]; draft.ty += c0[1] - back[1];
  } else { draft.tx += dx * 0.05 * k; draft.ty += dy * 0.05 * k; }
  draft.pairs = []; draft.rms = null; alRefresh();
}
function alRefresh() {
  // pairs list
  pairList.innerHTML = '';
  draft.pairs.forEach((p, k) => {
    const r = mk('div', 'bim-al-pair'); r.append(mk('b', '', String(k + 1)), mk('span', '', draft.residuals && draft.residuals[k] != null && draft.pairs.length >= 2 ? `off by ${Math.round(draft.residuals[k] * 100)} cm` : 'placed'));
    const x = mk('button', 'ms-small', '×'); x.title = 'Remove this point'; x.onclick = () => { draft.pairs.splice(k, 1); refit(); }; r.append(x); pairList.append(r);
  });
  if (pend) pairList.append(mk('div', 'bim-al-pair bim-al-pend', `${draft.pairs.length + 1}: now click the same corner on the robot map`));
  if (!draft.pairs.length && !pend) pairList.append(mk('div', 'bim-dim', 'No points yet. Click a clear corner (end of a wall, a column) on the model.'));
  const n = draft.pairs.length;
  fitLine.className = 'bim-al-fit';
  if (n >= 2) {
    const sc = draft.scale, scWarn = sc && Math.abs(sc - 1) > 0.03;
    fitLine.textContent = `Fit: ±${Math.max(1, Math.round(draft.rms * 100))} cm${n === 2 ? ' (add a 3rd point far from the others to check it)' : ''}. Turned ${draft.theta.toFixed(2)}°.` + (scWarn ? ` The model is ${sc.toFixed(2)}× the map's size: wrong units, wrong storey or a wrong point?` : '');
    if (scWarn || draft.rms > 0.15) fitLine.classList.add('bad');
  } else fitLine.textContent = n === 1 ? 'One point moves the model; a second point turns it.' : '';
  zLbl.textContent = `${((draft.tz + storeyZOf(+alStorey.value)) - CAM.floorZ >= 0 ? '+' : '')}${Math.round(((draft.tz + storeyZOf(+alStorey.value)) - CAM.floorZ) * 100)} cm`;
  drawAlign();
}
const storeyZOf = k => k >= 0 ? M.json.storeys[k].z : M.json.bbox.min[2];
function drawAlign() {
  // model plan
  let dpr = Math.min(devicePixelRatio || 1, 2), ctx = cvM.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#14171e'; ctx.fillRect(0, 0, cvM.clientWidth, cvM.clientHeight);
  const S = section;
  ctx.beginPath(); for (let k = 0; k < S.length; k += 4) { const a = w2s(pv2.m, S[k], S[k + 1], cvM), b = w2s(pv2.m, S[k + 2], S[k + 3], cvM); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
  ctx.strokeStyle = '#dfe3ea'; ctx.lineWidth = 1.2; ctx.stroke();
  const mark = (c, v, p, k, col) => { const s = w2s(v, p[0], p[1], c); const g = c.getContext('2d'); g.beginPath(); g.arc(s[0], s[1], 7, 0, 7); g.fillStyle = col; g.fill(); g.strokeStyle = '#000'; g.lineWidth = 2; g.stroke(); g.fillStyle = '#000'; g.font = '700 10px system-ui'; g.textAlign = 'center'; g.fillText(String(k), s[0], s[1] + 3.5); g.textAlign = 'left'; };
  draft.pairs.forEach((p, k) => mark(cvM, pv2.m, p.m, k + 1, '#ffb347'));
  if (pend) mark(cvM, pv2.m, pend, draft.pairs.length + 1, '#fff');
  if (alHover && alHover.c === cvM) mark(cvM, pv2.m, alHover.p, '', alHover.snap ? '#ffe14d' : '#ffffff88');
  // robot plan
  ctx = cvR.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#14171e'; ctx.fillRect(0, 0, cvR.clientWidth, cvR.clientHeight);
  const MP = T.map, img = V.mapImg;
  if (img) {
    const v = pv2.r, a = MP.res * v.s, e = cvR.clientWidth / 2 + (MP.origin[0] - v.cx) * v.s, f = cvR.clientHeight / 2 - (MP.origin[1] + MP.h * MP.res - v.cy) * v.s;
    ctx.save(); ctx.setTransform(dpr * a, 0, 0, dpr * a, dpr * e, dpr * f); ctx.imageSmoothingEnabled = false; ctx.globalAlpha = 0.9; ctx.drawImage(img, 0, 0); ctx.restore();
  }
  ctx.beginPath(); for (let i = 0; i < N; i += 10) { const s = w2s(pv2.r, fx(i), fy(i), cvR); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); } ctx.strokeStyle = 'rgba(255,179,71,.8)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.beginPath(); for (let k = 0; k < S.length; k += 4) { const a = toMap([S[k], S[k + 1], 0], draft), b = toMap([S[k + 2], S[k + 3], 0], draft), A2 = w2s(pv2.r, a[0], a[1], cvR), B2 = w2s(pv2.r, b[0], b[1], cvR); ctx.moveTo(A2[0], A2[1]); ctx.lineTo(B2[0], B2[1]); }
  ctx.strokeStyle = 'rgba(95,240,210,.9)'; ctx.lineWidth = 1.2; ctx.stroke();
  draft.pairs.forEach((p, k) => mark(cvR, pv2.r, p.r, k + 1, '#ffb347'));
}
let alHover = null, alDrag = null;
function alSnap(X, Y) {   // nearest section end point (a corner) within SNAP_PX, else the clicked point
  const S = section; let best = SNAP_PX, p = s2w(pv2.m, X, Y, cvM), snap = false;
  for (let k = 0; k < S.length; k += 2) { const s = w2s(pv2.m, S[k], S[k + 1], cvM), d = Math.hypot(s[0] - X, s[1] - Y); if (d < best) { best = d; p = [S[k], S[k + 1]]; snap = true; } }
  return { p, snap };
}
for (const [c, key] of [[cvM, 'm'], [cvR, 'r']]) {
  c.addEventListener('pointerdown', ev => { alDrag = { x: ev.clientX, y: ev.clientY, moved: 0 }; c.setPointerCapture(ev.pointerId); });
  c.addEventListener('pointermove', ev => {
    const r = c.getBoundingClientRect(), X = ev.clientX - r.left, Y = ev.clientY - r.top;
    if (alDrag) { const dx = ev.clientX - alDrag.x, dy = ev.clientY - alDrag.y; alDrag.x = ev.clientX; alDrag.y = ev.clientY; alDrag.moved += Math.abs(dx) + Math.abs(dy); if (alDrag.moved > 4) { pv2[key].cx -= dx / pv2[key].s; pv2[key].cy += dy / pv2[key].s; drawAlign(); } return; }
    alHover = key === 'm' ? { c, ...alSnap(X, Y) } : null; drawAlign();
  });
  c.addEventListener('pointerup', ev => {
    const d = alDrag; alDrag = null; if (!d || d.moved > 4) return;
    const r = c.getBoundingClientRect(), X = ev.clientX - r.left, Y = ev.clientY - r.top;
    if (key === 'm') { pend = alSnap(X, Y).p; alRefresh(); }
    else if (pend) { draft.pairs.push({ m: pend.map(v => Math.round(v * 1000) / 1000), r: s2w(pv2.r, X, Y, cvR).map(v => Math.round(v * 1000) / 1000) }); pend = null; refit(); }
    else toast('First click the corner on the model (left), then here');
  });
  c.addEventListener('wheel', ev => { ev.preventDefault(); const r = c.getBoundingClientRect(), X = ev.clientX - r.left, Y = ev.clientY - r.top, v = pv2[key], w0 = s2w(v, X, Y, c); v.s *= ev.deltaY > 0 ? 1 / 1.15 : 1.15; const w1 = s2w(v, X, Y, c); v.cx += w0[0] - w1[0]; v.cy += w0[1] - w1[1]; drawAlign(); }, { passive: false });
}
alStorey.onchange = () => { const old = storeyZOf(storey); storey = +alStorey.value; storeySel.value = String(storey); draft.tz += old - storeyZOf(storey); draft.storey = storey >= 0 ? M.json.storeys[storey].name : null; rebuildVisible(); fitView(); refit(); };

// ---------------- wiring ----------------
btn.onclick = () => setOn(!view.on);
bClose.onclick = () => setOn(false);
segSplit.onclick = () => setMode('split'); segOver.onclick = () => setMode('overlay');
lockBtn.onclick = () => setLock(!view.locked);
opac.oninput = () => { view.opacity = +opac.value; V.draw(); };
cbPlan.onchange = () => { view.onPlan = cbPlan.checked; V.drawMap(); };
bMeasure.onclick = () => measuring ? stopMeasure() : startMeasure();
bAlign.onclick = openAlign;
storeySel.onchange = () => { const old = storeyZ(); storey = +storeySel.value; if (A) { A.tz += old - storeyZ(); A.storey = storey >= 0 ? M.json.storeys[storey].name : null; } rebuildVisible(); label(); V.draw(); V.drawMap(); };
const prevDraw = hooks.afterDraw; hooks.afterDraw = () => { if (prevDraw) prevDraw(); draw(); };
const prevResize = hooks.resize; hooks.resize = () => { if (prevResize) prevResize(); st.dirty = true; };
const prevKey = hooks.keydown;
hooks.keydown = ev => {
  const k = ev.key;
  if (!al.classList.contains('hidden')) { if (k === 'Escape') { closeAlign(); return true; } return prevKey ? prevKey(ev) : false; }
  if (measuring && k === 'Escape') { stopMeasure(); return true; }
  if (M && (k === 'j' || k === 'J')) { setOn(!view.on); return true; }
  if (view.on && (k === 'o' || k === 'O')) { setMode(view.mode === 'overlay' ? 'split' : 'overlay'); return true; }
  return prevKey ? prevKey(ev) : false;
};
// help rows (the help box is in index.html)
const helpT = document.querySelector('#helpBox table');
function helpRows() { if (!helpT || !M) return; for (const [a, b] of [['J', 'BIM compare: the design model beside the 360 view (O: draw it over the photo instead)'], ['', 'BIM: click an element for its name and IFC id; Measure = design dimensions; Align… = place the model on the robot map']]) { const tr = mk('tr'); tr.append(mk('td', '', a), mk('td', '', b)); helpT.append(tr); } }

window.__bim = { get model() { return M; }, get align() { return A; }, get view() { return view; }, get storey() { return storey; }, get section() { return section; }, get meas() { return meas; },
  get alignStore() { return alignStore; }, get draft() { return draft; }, alignView: pv2, alignCanvases: { model: cvM, map: cvR }, drawAlign,
  setOn, setMode, setLock, openAlign, closeAlign, startMeasure, stopMeasure, showInfo, toMap, toLocal, fitPairs, pickAt: (x, y) => lastVW && pickAt(lastVW, x, y), paneView, project: p => lastVW && project(lastVW, p),
  addPair(m, r) { if (!draft) openAlign(); draft.pairs.push({ m, r }); refit(); }, save: () => bSave.onclick(), measureClick: (x, y) => { if (!lastVW) return; measureClick(pickAt(lastVW, x, y)); } };

// ---------------- start ----------------
(async () => {
  if (!await loadModel()) return;
  const a = await loadAlign();
  const S = M.json.storeys;
  storey = a && a.storey !== undefined ? S.findIndex(s => s.name === a.storey) : -1;
  if (storey < 0 && !(a && a.storey === null)) storey = S.length ? S.reduce((b, s, k) => (Math.abs(s.z) < Math.abs(S[b].z) ? k : b), 0) : -1;
  storeySel.innerHTML = ''; S.forEach((s, k) => { const o = mk('option', '', s.name); o.value = String(k); storeySel.append(o); }); const oa = mk('option', '', 'All storeys'); oa.value = '-1'; storeySel.append(oa); storeySel.value = String(storey);
  A = a || guessAlign();
  uploadModel(); rebuildVisible(); await loadMeas();
  if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true })); // feedback.js, last on the page, says whether this is a guest
  bAlign.classList.toggle('hidden', guest()); btn.classList.remove('hidden'); helpRows(); label();
  // If the unified Split menu is on the rail, BIM lives inside it (no extra rail clutter); else keep standalone rail button
  const rail = $('lyRail');
  if (rail && !$('lySplit')) {
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/></svg><span class="ly-lab">BIM</span>';
    btn.classList.add('ly-btn'); const g = mk('div', 'ly-grp'); g.append(btn);
    const sw = $('lyModeSw'), first = sw ? sw.closest('.ly-grp') : rail.querySelector('.ly-grp:not(.ly-phoneonly)'); if (first) first.after(g); else rail.append(g);
  } else if (rail) {
    btn.classList.add('hidden');
  }
  const q = new URLSearchParams(location.hash.slice(1)); if (q.get('bim')) setMode(q.get('bim') === 'overlay' ? 'overlay' : 'split');
  window.__bim.ready = true;
  if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
})().catch(e => console.warn('BIM model not loaded', e));
})();
