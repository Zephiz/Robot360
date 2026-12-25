// cloudview.js - the lidar point cloud in 3D, linked to the 360 walkthrough.
// P (or the "Point cloud" button) swaps the 360 view for the map's point cloud: coloured by height, the ceiling cut
// away so rooms read from above, the robot's path and where the 360 camera is now. Click the path to jump the 360 view
// there; click a note to open it. The cloud is the web copy (data/cloud.bin, 3 cm grid); every point of the map is in
// data/cloud_full.las for CloudCompare. measure.js adds point-to-point measuring on top (window.__cloud).
// It opens in robot view: the eye at the 360 camera, looking where the 360 view looks, moving with the robot as the
// video plays or the timeline is scrubbed; dragging there turns the 360 view too. Top view / Go to robot / moving the
// camera switch to the free orbit view; "Robot view" (V) goes back.
// Cloud mode (): the cloud's own tools sit on the left rail (layout.js) - Robot, Free, Top, Layers, Measure,
// LAS - and its info in the run box details. Free (F): walk through the cloud on your own, away from the robot: click
// the floor plan to stand there, drag to look, wheel or arrow keys to move, Q / E down / up. Switching to the 360 view
// and back keeps the place you were looking at (a measurement, a free position): the 360 view goes to the nearest
// moment of the run and looks at it, and the cloud comes back as it was if the 360 view was not moved meanwhile.
(() => {
'use strict';
const V = window.__viewer, SC = window.__scene;
if (!V || !V.hooks || !SC) return;
const { T, N, FPS, D2R, fx, fy, fh, hooks, st, pv } = V;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const { CAM } = SC;
const INFO = T.cloudInfo || { grid: 0.03 };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtInt = n => Number(n).toLocaleString('en-GB');
const fmtMapped = iso => { if (!iso) return null; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };

// ---------------- page elements ----------------
const cv = mk('canvas'); cv.id = 'cloudCv'; cv.className = 'hidden';
const ov = mk('canvas'); ov.id = 'cloudOv'; ov.className = 'hidden';
$('ov').after(cv, ov);
// Split-view (360 left + Point cloud right, or top/bottom on portrait phones) divider, lock, pane badges & quick controls
const splitDiv = mk('div', 'cloud-div hidden');
const splitLock = mk('button', 'cloud-lock on', '🔒 Linked');
splitLock.type = 'button'; splitLock.id = 'cloudLock';
splitLock.title = 'Locked: the point cloud turns and moves with the 360 view (click to explore the cloud freely)';
splitDiv.append(splitLock);
const splitClose = mk('button', 'panel split-close hidden', '×');
splitClose.type = 'button'; splitClose.id = 'cloudSplitClose'; splitClose.title = 'Close split view'; splitClose.setAttribute('aria-label', 'Close split view');
const tag360 = mk('div', 'cloud-tag cloud-tag-360 hidden', '360°');
const tagCloud = mk('div', 'cloud-tag cloud-tag-cloud hidden', 'Point cloud');
const splitMini = mk('div', 'panel cloud-mini hidden'); splitMini.id = 'cloudMini';
const smRobot = mk('button', 'on', 'Robot'), smFree = mk('button', '', 'Free'), smTop = mk('button', '', 'Top');
const smSep = mk('span', 'cm-sep');
const smCut = mk('button', '', 'No ceiling ▾');
smRobot.type = smFree.type = smTop.type = smCut.type = 'button';
smRobot.title = 'Lock point cloud to the 360 camera (V)';
smFree.title = 'Walk freely through the point cloud (F)';
smTop.title = 'Top-down view of the point cloud (T)';
smCut.title = 'Cycle what is drawn: no ceiling, no ceiling or floor, everything, or slice (K)';
splitMini.append(smRobot, smFree, smTop, smSep, smCut);
document.body.append(splitDiv, splitClose, tag360, tagCloud, splitMini);
const bar = mk('div', 'panel hidden'); bar.id = 'cloudBar';
const title = mk('div', 'cb-title', 'Point cloud');
const sub = mk('div', 'cb-sub');
const btns = mk('div', 'cb-btns');
const bCeil = mk('button', '', 'Ceiling: hidden'); bCeil.title = 'Ceiling hidden, everything, or only a slice 1.0 to 1.5 m above the floor (walls as on a plan, good for widths) (K)';
const bFollow = mk('button', '', 'Robot view'); bFollow.title = 'See the cloud from the 360 camera, looking where the 360 view looks; it moves with the robot as the video plays (V)';
const bRobot = mk('button', '', 'Go to robot'); bRobot.title = 'Centre on where the 360 camera is now (G)';
const bTop = mk('button', '', 'Top view'); bTop.title = 'The whole route from above, like the floor plan (T)';
const aLas = mk('a', 'cb-las hidden', 'Download LAS'); aLas.download = '';
btns.append(bCeil, bFollow, bRobot, bTop, aLas);
const HINTS = { orbit: 'drag: turn · right-drag or Shift-drag: move · wheel: zoom · double-click: centre there · click the path: jump the 360 view',
  follow: 'robot view: moves with the robot · drag: look around (the 360 view turns too) · wheel: zoom · right-drag: leave robot view and move · click the path: jump there' };
const hint = mk('div', 'cb-hint', HINTS.follow);
bar.append(title, sub, btns, hint);
document.body.append(bar);
const toggleBtn = mk('button', '', 'Point cloud'); toggleBtn.id = 'cloudBtn'; toggleBtn.title = 'Switch between the 360 view and the point cloud (P)';
$('addNote').before(toggleBtn);
{
  const mapped = fmtMapped(INFO.mapped);
  sub.textContent = [INFO.points ? `${fmtInt(INFO.points)} points on a ${Math.round((INFO.grid || 0.03) * 100)} cm grid` : `points on a ${Math.round((INFO.grid || 0.03) * 100)} cm grid`,
    mapped ? `from the ${mapped} mapping run` : 'from the robot\'s map'].join(' · ');
  if (INFO.las) {
    aLas.href = INFO.las; aLas.title = `Every point of the map${INFO.full ? ` (${fmtInt(INFO.full)})` : ''} as LAS 1.2 in the robot map frame, for CloudCompare`;
    aLas.textContent = `Download LAS${INFO.lasBytes ? ` (${(INFO.lasBytes / 1e6).toFixed(0)} MB, full detail)` : ' (full detail)'}`;
    fetch(INFO.las, { method: 'HEAD' }).then(r => { if (r.ok) aLas.classList.remove('hidden'); }).catch(() => { });
  }
}

let P = null, loading = null;   // Float32Array x, y, z (m, map frame)
// the cloud's info lives in the run box details (layout.js puts #hud there); shown while the cloud is on
const infoRow = mk('div', 'row cloud-row'); infoRow.id = 'hCloudRow';
const infoTxt = () => { const n = INFO.points || (P ? P.length / 3 : 0), m = fmtMapped(INFO.mapped);
  infoRow.innerHTML = `Cloud <b>${n ? fmtInt(n) + ' points' : 'loading'}</b> &nbsp;·&nbsp; ${Math.round((INFO.grid || 0.03) * 100)} cm grid${m ? ` &nbsp;·&nbsp; mapped <b>${m}</b>` : ''}`; };
infoTxt(); $('hud').append(infoRow);
const eyeRow = mk('div', 'row cloud-row cloud-free-row'); eyeRow.id = 'hEyeRow'; $('hud').append(eyeRow);

// ---------------- cloud data ----------------
function load() {
  if (loading) return loading;
  loading = SC.loadCloud().then(points => {
    if (!points) throw new Error('no map data');
    P = points;
    if (!INFO.points) sub.textContent = `${fmtInt(P.length / 3)} points · ` + sub.textContent;
    infoTxt(); upload(); dirty = true;
  }).catch(() => {
    loading = null;
    if (window.__measure) window.__measure.toast('The point cloud could not be loaded. Close it and open it again to retry.', 6000);
  });
  return loading;
}

// ---------------- WebGL ----------------
const gl = cv.getContext('webgl2', { antialias: true });
const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
const prog = gl.createProgram();
gl.attachShader(prog, sh(gl.VERTEX_SHADER, `#version 300 es
in vec3 p;
uniform mat4 u_mvp; uniform vec3 u_eye; uniform float u_zmin, u_zmax, u_z0, u_z1, u_size, u_mode, u_px, u_pmax; uniform vec4 u_col;
out vec4 v_col; out float v_round;
vec3 ramp(float t) {   // floor blue -> green -> yellow -> orange at the ceiling
  vec3 a = vec3(0.20, 0.25, 0.38), b = vec3(0.13, 0.55, 0.78), c = vec3(0.55, 0.82, 0.30), d = vec3(0.98, 0.80, 0.28), e = vec3(0.98, 0.45, 0.25);
  return t < .06 ? a : t < .25 ? mix(a, b, (t - .06) / .19) : t < .5 ? mix(b, c, (t - .25) / .25) : t < .75 ? mix(c, d, (t - .5) / .25) : mix(d, e, (t - .75) / .25);
}
void main() {
  gl_Position = u_mvp * vec4(p, 1.0);
  v_round = u_mode;
  if (u_mode < .5) {
    if (p.z > u_zmax || p.z < u_zmin) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; v_col = vec4(0.0); return; }
    float d = max(gl_Position.w, 0.1);
    gl_PointSize = clamp(u_size / d, 1.0, u_pmax);
    float fog = clamp(1.15 - d / 45.0, 0.45, 1.0);
    v_col = vec4(ramp(clamp((p.z - u_z0) / (u_z1 - u_z0), 0.0, 1.0)) * fog, 1.0);
  } else { gl_PointSize = u_size; v_col = u_col; }
}`));
gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision mediump float;
in vec4 v_col; in float v_round; out vec4 o;
void main() {
  if (v_round > 1.5) { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = dot(q, q); if (r > 1.0) discard; o = r > 0.55 ? vec4(0.0, 0.0, 0.0, v_col.a) : v_col; return; }
  o = v_col;
}`));
gl.linkProgram(prog); if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
const U = n => gl.getUniformLocation(prog, n);
const u = { mvp: U('u_mvp'), eye: U('u_eye'), zmin: U('u_zmin'), zmax: U('u_zmax'), z0: U('u_z0'), z1: U('u_z1'), size: U('u_size'), mode: U('u_mode'), col: U('u_col'), px: U('u_px'), pmax: U('u_pmax') };
const aLoc = gl.getAttribLocation(prog, 'p');
const cloudBuf = gl.createBuffer(), dynBuf = gl.createBuffer();
const vao = gl.createVertexArray();
function upload() { gl.bindBuffer(gl.ARRAY_BUFFER, cloudBuf); gl.bufferData(gl.ARRAY_BUFFER, P, gl.STATIC_DRAW); }
// path at floor height, sampled every 5 frames
const pathStep = Math.max(1, Math.round(FPS / 6)), pathPts = []; for (let i = 0; i < N; i += pathStep) pathPts.push(i);   // about 6 per second (every 5th frame at 30 fps)
const pathArr = new Float32Array(pathPts.length * 3); pathPts.forEach((f, k) => { pathArr[3 * k] = fx(f); pathArr[3 * k + 1] = fy(f); pathArr[3 * k + 2] = CAM.floorZ + 0.04; });

// ---------------- camera (orbit around a target, z up) ----------------
const cam = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 45, dist: 12, fov: 55 };
const ORBIT_FOV = cam.fov;
let cut = 'ceiling', dirty = true, on = false, split = false, mvp = null, eye = [0, 0, 0], follow = true;
let view = 'robot';   // 'robot' (the eye at the 360 camera), 'free' (walking on your own), 'orbit' (around a point: top view, measurements)
const FREE_FOV = 75, eyeZ = () => CAM.cz + (V.camDz || 0);   // free: eye at the 360 camera's height above the floor
const camPos = i => { const c = SC.camAt(i); return [c.x, c.y, c.z]; };
// robot view: the orbit camera put at the 360 camera, looking along the 360 view (heading, pitch, same field of view),
// its target 1 m ahead. Written into cam so everything that reads cam (bim.js) sees the same view.
function syncRobot() {
  const p = camPos(st.frame), w = cv.clientWidth || innerWidth, h = cv.clientHeight || innerHeight;
  cam.yaw = V.viewMapHeading() + 180; cam.pitch = -st.pitch; cam.dist = 1;
  cam.fov = 2 * Math.atan(Math.tan(st.fov * D2R / 2) * h / w) / D2R;   // the 360 view's fov is across, the cloud's up and down
  const cp = Math.cos(cam.pitch * D2R), sp = Math.sin(cam.pitch * D2R), cy = Math.cos(cam.yaw * D2R), sy = Math.sin(cam.yaw * D2R);
  cam.tx = p[0] - cam.dist * cp * cy; cam.ty = p[1] - cam.dist * cp * sy; cam.tz = p[2] - cam.dist * sp;
}
function setFollow(v) {
  if (v) return setView('robot');
  if (view !== 'orbit') setView('orbit'); else dirty = true;
}
function setView(v) {
  stopCoast();
  if (v === view) { dirty = true; return paintState(); }
  const was = view, moved = was !== 'robot' && camKey() !== placed; view = v; follow = v === 'robot';
  bFollow.classList.toggle('on', follow); hint.textContent = HINTS[follow ? 'follow' : 'orbit'];
  if (v === 'free') {   // stand where the eye is now (the 360 camera in robot view), looking the same way
    const e = was === 'robot' ? camPos(st.frame) : [cam.tx, cam.ty, eyeZ()], fwd = [Math.cos((cam.yaw + 180) * D2R), Math.sin((cam.yaw + 180) * D2R)];
    cam.dist = 0.02; cam.fov = FREE_FOV; cam.pitch = clamp(was === 'robot' ? -st.pitch : 8, -80, 80);
    cam.tx = e[0] + fwd[0] * 0.02; cam.ty = e[1] + fwd[1] * 0.02; cam.tz = was === 'robot' ? e[2] : eyeZ();
  } else if (v === 'orbit') { cam.fov = ORBIT_FOV; cam.pitch = clamp(cam.pitch, -10, 89.5); if (was === 'free') cam.dist = 6; }
  if (follow || !moved) keep();   // the place someone went to in another view still counts
  dirty = true; paintState(); V.drawMap();
}
function paintState() {
  eyeRow.textContent = view === 'free' ? `Free view at x ${cam.tx.toFixed(2)} m, y ${cam.ty.toFixed(2)} m, ${(cam.tz - CAM.floorZ).toFixed(2)} m above the floor` : '';
  const top = view === 'orbit' && cam.pitch > 85;
  splitLock.classList.toggle('on', follow);
  splitLock.textContent = follow ? '🔒 Linked' : '🔓 Free';
  splitLock.title = follow ? 'Locked: the point cloud turns and moves with the 360 view (click to explore the cloud freely)' : 'Unlocked: exploring the cloud independently (click to lock back to the 360 view)';
  smRobot.classList.toggle('on', view === 'robot');
  smFree.classList.toggle('on', view === 'free');
  smTop.classList.toggle('on', top);
  smCut.textContent = `${CUTS[cut]} ▾`;
  if (C.onChange) C.onChange();
}
// free view: stand at (x, y) on the floor plan, eye at camera height, keep looking the same way
function standAt(x, y) { stopCoast(); if (view !== 'free') setView('free'); cam.tx = x; cam.ty = y; cam.tz = Math.max(cam.tz, CAM.floorZ + 0.3); dirty = true; paintState(); V.drawMap(); }
function walk(fwd, side, up) {   // metres along the floor (forward / right) and up
  const y = (cam.yaw + 180) * D2R, f = [Math.cos(y), Math.sin(y)], r = [Math.sin(y), -Math.cos(y)];
  cam.tx += f[0] * fwd + r[0] * side; cam.ty += f[1] * fwd + r[1] * side; cam.tz = clamp(cam.tz + up, CAM.floorZ + 0.2, CAM.ceilZ + 3);
  dirty = true; paintState(); V.drawMap();
}
function goRobot(keepAngle) {
  stopCoast();
  setFollow(false);
  const p = camPos(st.frame); cam.tx = p[0]; cam.ty = p[1]; cam.tz = CAM.floorZ + 1;
  if (!keepAngle) { cam.yaw = V.viewMapHeading() + 180; cam.pitch = 50; cam.dist = 14; }
  keep(); dirty = true;
}
// the whole route, oriented like the floor plan (map +x right, +y up: the eye south of the route); pitch 89.5 = straight down
function overview(pitch = 62) {
  stopCoast();
  setFollow(false);
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; for (let k = 0; k < pathArr.length; k += 3) { x0 = Math.min(x0, pathArr[k]); x1 = Math.max(x1, pathArr[k]); y0 = Math.min(y0, pathArr[k + 1]); y1 = Math.max(y1, pathArr[k + 1]); }
  const a = (cv.clientWidth || innerWidth) / (cv.clientHeight || innerHeight), span = Math.max((y1 - y0) + 8, ((x1 - x0) + 8) / a);
  cam.tx = (x0 + x1) / 2; cam.ty = (y0 + y1) / 2; cam.tz = CAM.floorZ; cam.yaw = 270; cam.pitch = pitch; cam.dist = span / 2 / Math.tan(cam.fov * D2R / 2) * 1.1; dirty = true;
  keep();
}
function matrices() {
  if (follow) syncRobot();
  const w = cv.width, h = cv.height, cp = Math.cos(cam.pitch * D2R), sp = Math.sin(cam.pitch * D2R), cy = Math.cos(cam.yaw * D2R), sy = Math.sin(cam.yaw * D2R);
  eye = [cam.tx + cam.dist * cp * cy, cam.ty + cam.dist * cp * sy, cam.tz + cam.dist * sp];
  // view basis: forward f (eye -> target), right r, up u (z up on screen; until r was flipped and the view upside down)
  const f = [-cp * cy, -cp * sy, -sp], r = [-sy, cy, 0], up = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const near = 0.05, far = 400, t = 1 / Math.tan(cam.fov * D2R / 2), a = w / h;
  const dot = (v, e) => v[0] * e[0] + v[1] * e[1] + v[2] * e[2];
  // column-major: view (rows r, up, -f) then perspective
  const Vw = [r[0], up[0], -f[0], 0, r[1], up[1], -f[1], 0, r[2], up[2], -f[2], 0, -dot(r, eye), -dot(up, eye), dot(f, eye), 1];
  const Pm = [t / a, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
  const M = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) { let s = 0; for (let k = 0; k < 4; k++) s += Pm[k * 4 + rr] * Vw[c * 4 + k]; M[c * 4 + rr] = s; }
  mvp = M; basis = { right: r, up, fwd: f, eye: eye.slice(), fov: cam.fov, a }; return basis;
}
let basis = null;
// CSS pixel on the cloud canvas -> the ray through it: { o: eye, d: unit direction } (measure.js: level / vertical ends)
function ray(cx, cy) {
  if (!basis) return null;
  const r = cv.getBoundingClientRect(), t = Math.tan(basis.fov * D2R / 2), sx = ((cx - r.left) / cv.clientWidth * 2 - 1) * t * basis.a, sy = (1 - (cy - r.top) / cv.clientHeight * 2) * t;
  const d = [0, 1, 2].map(k => basis.fwd[k] + basis.right[k] * sx + basis.up[k] * sy), L = Math.hypot(...d);
  return { o: basis.eye, d: d.map(v => v / L) };
}
// world point -> CSS pixel position on the cloud canvas (null if behind the camera)
function project(p, M = mvp) {
  const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
  if (w < 0.05) return null;
  return [(x / w + 1) / 2 * cv.clientWidth, (1 - y / w) / 2 * cv.clientHeight, w];
}
// what is drawn (and can be picked): everything, all but the ceiling, or a 1.0-1.5 m slice (walls as on a plan)
const CUTS = { ceiling: 'No ceiling', nofloor: 'No ceiling or floor', all: 'Everything', slice: 'Slice 1.0-1.5 m' };
const CUT_ORDER = ['ceiling', 'nofloor', 'all', 'slice'];
const zmax = () => cut === 'all' ? 1e9 : cut === 'slice' ? CAM.floorZ + 1.5 : CAM.ceilZ - 0.3;
const zmin = () => cut === 'slice' ? CAM.floorZ + 1.0 : cut === 'nofloor' ? CAM.floorZ + 0.12 : -1e9;

// nearest cloud point under the cursor: the front-most surface within R px, then the point closest to the cursor on it
function pick(cx, cy, R = 7) {
  if (!P || !mvp) return null;
  const r = cv.getBoundingClientRect(), sx = cx - r.left, sy = cy - r.top, W = cv.clientWidth, H = cv.clientHeight, M = mvp, zm = zmax(), zn = zmin(), R2 = R * R;
  let wmin = Infinity; const cand = [], eyeRay = ray(cx, cy), near = SC.index.alongRay(eyeRay.o, eyeRay.d, R * 2 * Math.tan(basis.fov * D2R / 2) / H, 0);
  for (let k = 0; k < near.length; k += 2) for (let i = near[k]; i < near[k + 1]; i += 3) {
    const X = P[i], Y = P[i + 1], Z = P[i + 2]; if (Z > zm || Z < zn) continue;
    const w = M[3] * X + M[7] * Y + M[11] * Z + M[15]; if (w < 0.05) continue;
    const px = ((M[0] * X + M[4] * Y + M[8] * Z + M[12]) / w + 1) / 2 * W - sx; if (px > R || px < -R) continue;
    const py = (1 - (M[1] * X + M[5] * Y + M[9] * Z + M[13]) / w) / 2 * H - sy; const d2 = px * px + py * py; if (d2 > R2) continue;
    cand.push(i, w, d2); if (w < wmin) wmin = w;
  }
  if (!cand.length) return null;
  let best = -1, bd = Infinity;
  for (let k = 0; k < cand.length; k += 3) if (cand[k + 1] <= wmin + 0.12 + 0.01 * wmin && cand[k + 2] < bd) { bd = cand[k + 2]; best = cand[k]; }
  return { p: [P[best], P[best + 1], P[best + 2]], depth: cand[cand.indexOf(best) + 1] };
}
function pickPath(cx, cy, R = 10) {
  const r = cv.getBoundingClientRect(), sx = cx - r.left, sy = cy - r.top; let best = -1, bd = R * R;
  for (let k = 0; k < pathPts.length; k++) { const s = project([pathArr[3 * k], pathArr[3 * k + 1], pathArr[3 * k + 2]]); if (!s) continue; const d = (s[0] - sx) ** 2 + (s[1] - sy) ** 2; if (d < bd) { bd = d; best = pathPts[k]; } }
  if (best < 0) return -1;
  // the path passes some places twice: prefer the pass closest in time to now
  const bx = fx(best), by = fy(best); let pick = best, bt = Math.abs(best - st.frame);
  for (const f of pathPts) if (Math.hypot(fx(f) - bx, fy(f) - by) < 0.4 && Math.abs(f - st.frame) < bt) { bt = Math.abs(f - st.frame); pick = f; }
  return pick;
}
function worldNotes() {
  const NT = window.__notes; if (!NT || !NT.doc) return [];
  const col = name => (NT.doc.categories.find(c => c.name === name) || { color: '#cfd6e2' }).color;
  return NT.doc.items.filter(n => n.anchor === 'world' && n.world).map(n => ({ n, p: n.world.c, color: col(n.category) }));
}
function pickNote(cx, cy, R = 9) {
  const r = cv.getBoundingClientRect(), sx = cx - r.left, sy = cy - r.top; let best = null, bd = R * R;
  for (const w of worldNotes()) { const s = project(w.p); if (!s) continue; const d = (s[0] - sx) ** 2 + (s[1] - sy) ** 2; if (d < bd) { bd = d; best = w.n; } }
  return best;
}

// ---------------- drawing ----------------
const hexRgb = h => { const v = parseInt(h.slice(1), 16); return [(v >> 16 & 255) / 255, (v >> 8 & 255) / 255, (v & 255) / 255]; };
function drawDyn(arr, mode, glMode, size, col) {
  gl.bindBuffer(gl.ARRAY_BUFFER, dynBuf); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
  gl.vertexAttribPointer(aLoc, 3, gl.FLOAT, false, 0, 0);
  gl.uniform1f(u.mode, mode); gl.uniform1f(u.size, size); gl.uniform4f(u.col, col[0], col[1], col[2], col[3] ?? 1);
  gl.drawArrays(glMode, 0, arr.length / 3);
}
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  if (ov.width !== w || ov.height !== h) { ov.width = w; ov.height = h; }
  return dpr;
}
function draw() {
  const dpr = resize(); matrices();
  gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0.043, 0.051, 0.07, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(prog); gl.bindVertexArray(vao); gl.enableVertexAttribArray(aLoc);
  gl.uniformMatrix4fv(u.mvp, false, mvp); gl.uniform3f(u.eye, eye[0], eye[1], eye[2]);
  gl.uniform1f(u.zmax, zmax()); gl.uniform1f(u.zmin, zmin()); gl.uniform1f(u.z0, CAM.floorZ); gl.uniform1f(u.z1, CAM.ceilZ); gl.uniform1f(u.px, dpr);
  gl.enable(gl.DEPTH_TEST);
  // robot view: points sized to their grid cell at their distance (close walls stay solid); orbit: small dots
  const focal = cv.height / 2 / Math.tan(cam.fov * D2R / 2);
  const near = view !== 'orbit';   // robot and free views: the eye is among the points
  gl.uniform1f(u.pmax, near ? 16 * dpr : 3 * dpr);
  if (P) { gl.bindBuffer(gl.ARRAY_BUFFER, cloudBuf); gl.vertexAttribPointer(aLoc, 3, gl.FLOAT, false, 0, 0); gl.uniform1f(u.mode, 0); gl.uniform1f(u.size, near ? 1.25 * (INFO.grid || 0.03) * focal : 16 * dpr); const seen = SC.index.inView(mvp); for (let k = 0; k < seen.length; k += 2) gl.drawArrays(gl.POINTS, seen[k] / 3, (seen[k + 1] - seen[k]) / 3); }
  gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  drawDyn(pathArr, 1, gl.LINE_STRIP, 1, [1, 0.70, 0.28, 0.85]);
  // where the 360 camera is and which way the 360 view looks (not in robot view: the eye is there)
  if (!follow) {
  const c = camPos(st.frame), vh = V.viewMapHeading() * D2R, half = st.fov * D2R / 2, L = 1.4;
  drawDyn(new Float32Array([c[0], c[1], c[2], c[0] + L * Math.cos(vh - half), c[1] + L * Math.sin(vh - half), c[2], c[0], c[1], c[2], c[0] + L * Math.cos(vh + half), c[1] + L * Math.sin(vh + half), c[2],
    c[0], c[1], c[2], c[0], c[1], CAM.floorZ]), 1, gl.LINES, 1, [0.31, 0.70, 1, 1]);
  drawDyn(new Float32Array(c), 2, gl.POINTS, 13 * dpr, [0.31, 0.70, 1, 1]);
  }
  for (const w of worldNotes()) drawDyn(new Float32Array(w.p), 2, gl.POINTS, 11 * dpr, [...hexRgb(w.color), 1]);
  if (C.extraLines) for (const l of C.extraLines()) {
    drawDyn(new Float32Array([...l.a, ...l.b]), 1, gl.LINES, 1, l.color);
    drawDyn(new Float32Array([...l.a, ...l.b]), 2, gl.POINTS, (l.size || 9) * dpr, l.color);
  }
  gl.disable(gl.BLEND);
  const ctx = ov.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, ov.clientWidth, ov.clientHeight);
  if (!P) { ctx.fillStyle = '#9aa1ad'; ctx.font = '15px Segoe UI, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('Loading the point cloud…', ov.clientWidth / 2, ov.clientHeight / 2); ctx.textAlign = 'left'; }
  if (C.afterDraw) C.afterDraw(ctx, p => project(p));
}
// free view: the eye's cone on the floor plan turns in the same frame as the cloud (it lagged while
// dragging, because only moving, not looking around, redrew the plan)
let planEye = '', planFromCloud = false, lastLoopT = performance.now();
const vel = { yaw: 0, pitch: 0, mode: '' };   // smooth inertial pan velocity (deg/ms, matches 360 viewer)
const stopCoast = () => { vel.yaw = 0; vel.pitch = 0; vel.mode = ''; };
const eyeKey = () => view === 'free' ? [cam.tx.toFixed(3), cam.ty.toFixed(3), cam.yaw.toFixed(1), cam.fov.toFixed(1)].join() : '';
function loop(now = performance.now()) {
  const dt = Math.max(1, Math.min(40, now - lastLoopT));
  lastLoopT = now;
  if (on && !drag && (Math.abs(vel.yaw) > 0.0008 || Math.abs(vel.pitch) > 0.0008)) {
    if (vel.mode === 'robot' && follow) {
      V.lookAz(V.viewMapHeading() + vel.yaw * dt);
      st.pitch = clamp(st.pitch + vel.pitch * dt, -85, 85);
      V.updateHud(); dirty = true;
    } else if (vel.mode === 'free' && view === 'free') {
      cam.yaw += vel.yaw * dt;
      cam.pitch = clamp(cam.pitch + vel.pitch * dt, -80, 80);
      dirty = true;
    } else if (vel.mode === 'orbit' && view === 'orbit') {
      cam.yaw += vel.yaw * dt;
      cam.pitch = clamp(cam.pitch + vel.pitch * dt, -10, 89.5);
      dirty = true;
    } else {
      stopCoast();
    }
    const decay = Math.exp(-dt / 145);
    vel.yaw *= decay; vel.pitch *= decay;
    if (Math.abs(vel.yaw) <= 0.0008) vel.yaw = 0;
    if (Math.abs(vel.pitch) <= 0.0008) vel.pitch = 0;
  }
  if (on && dirty) { dirty = false; draw(); if (eyeKey() !== planEye) { planFromCloud = true; try { V.drawMap(); } finally { planFromCloud = false; } } }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

// ---------------- interaction ----------------
// C.grab(ev) (measure.js) can take a press instead: it returns { move(ev), end(ev, done) } to drag a measurement's end
let drag = null, lastClick = { t: 0, x: 0, y: 0 }, grab = null;
const cloudPtrs = new Map();
V.cv.addEventListener('pointerdown', stopCoast);
cv.addEventListener('contextmenu', ev => ev.preventDefault());
cv.addEventListener('pointerdown', ev => {
  if (grab) return;
  stopCoast();
  if (!cloudPtrs.size && ev.button === 0 && C.grab) { const g = C.grab(ev); if (g) { grab = { id: ev.pointerId, ...g }; try { cv.setPointerCapture(ev.pointerId); } catch { } return; } }
  cloudPtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  try { cv.setPointerCapture(ev.pointerId); } catch { }
  if (cloudPtrs.size === 1) {
    drag = { x: ev.clientX, y: ev.clientY, moved: 0, t: performance.now(), pan: ev.button === 2 || ev.shiftKey, btn: ev.button, touch: ev.pointerType !== 'mouse' };
  } else {
    const [a, b] = [...cloudPtrs.values()];
    drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), fov: follow ? st.fov : cam.fov, dist: cam.dist, moved: 99, touch: true };
  }
});
const grabEnd = ev => { if (grab && ev.pointerId === grab.id) { const g = grab; grab = null; g.end(ev, ev.type === 'pointerup'); return true; } return false; };
cv.addEventListener('pointermove', ev => {
  if (grab) { if (ev.pointerId === grab.id) grab.move(ev); return; }
  const p = cloudPtrs.get(ev.pointerId);
  if (!p || !drag) { if (!drag && C.hover) C.hover(ev); return; }
  const dx = ev.clientX - p.x, dy = ev.clientY - p.y; p.x = ev.clientX; p.y = ev.clientY;
  if (drag.pinch) {
    if (cloudPtrs.size < 2) return;
    const [a, b] = [...cloudPtrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    const ratio = drag.pinch / Math.max(10, d);
    if (follow) { st.fov = clamp(drag.fov * ratio, 30, 120); st.dirty = true; V.updateHud(); }
    else if (view === 'free') cam.fov = clamp(drag.fov * ratio, 25, 100);
    else cam.dist = clamp(drag.dist * ratio, 0.5, 250);
    dirty = true; return;
  }
  drag.moved += Math.abs(dx) + Math.abs(dy);
  const now = performance.now(), dt = Math.max(4, Math.min(40, now - (drag.t || now)));
  drag.t = now;
  if (follow && !drag.pan) {   // robot view: turn the 360 view itself (same feel & inertia as dragging the 360 view)
    const k = st.fov / (cv.clientWidth || 1), dYaw = dx * k, dPitch = dy * k;
    vel.mode = 'robot';
    vel.yaw = vel.yaw * 0.45 + (dYaw / dt) * 0.55;
    vel.pitch = vel.pitch * 0.45 + (dPitch / dt) * 0.55;
    V.lookAz(V.viewMapHeading() + dYaw); st.pitch = clamp(st.pitch + dPitch, -85, 85); V.updateHud(); dirty = true; return;
  }
  if (view === 'free') {   // free: drag looks around (same inertia as 360 view), right-drag slides sideways and up / down
    if (drag.pan) { stopCoast(); const k = 0.01; walk(0, -dx * k, dy * k); return; }
    const k = cam.fov / (cv.clientHeight || 1), dYaw = dx * k, dPitch = -dy * k;
    vel.mode = 'free';
    vel.yaw = vel.yaw * 0.45 + (dYaw / dt) * 0.55;
    vel.pitch = vel.pitch * 0.45 + (dPitch / dt) * 0.55;
    cam.yaw += dYaw; cam.pitch = clamp(cam.pitch + dPitch, -80, 80); dirty = true; return;
  }
  if (drag.pan) {
    stopCoast();
    setFollow(false);
    const { right, up } = matrices(), k = 2 * cam.dist * Math.tan(cam.fov * D2R / 2) / cv.clientHeight;
    cam.tx -= (right[0] * dx - up[0] * dy) * k; cam.ty -= (right[1] * dx - up[1] * dy) * k; cam.tz -= (right[2] * dx - up[2] * dy) * k;
  } else {
    const dYaw = -dx * 0.3, dPitch = dy * 0.3;
    vel.mode = 'orbit';
    vel.yaw = vel.yaw * 0.45 + (dYaw / dt) * 0.55;
    vel.pitch = vel.pitch * 0.45 + (dPitch / dt) * 0.55;
    cam.yaw += dYaw; cam.pitch = clamp(cam.pitch + dPitch, -10, 89.5);
  }
  dirty = true;
});
const cloudUp = ev => {
  if (grabEnd(ev)) return;
  if (!cloudPtrs.delete(ev.pointerId)) return;
  const d = drag;
  if (cloudPtrs.size) { if (d && d.pinch) drag = { pinch: 0, moved: 99, touch: true }; stopCoast(); return; }
  drag = null;
  if (ev.type !== 'pointerup' || !d) { stopCoast(); return; }
  const minMove = d.touch ? 10 : 4;
  if (d.moved >= minMove) {
    if (d.pinch || d.pan || performance.now() - (d.t || 0) > 75) stopCoast();
    else { vel.yaw = clamp(vel.yaw, -0.35, 0.35); vel.pitch = clamp(vel.pitch, -0.25, 0.25); }
    return;
  }
  stopCoast();
  if (d.btn !== 0) return;
  // double-click (same spot, quickly) centres the view there; not while measuring, where two quick clicks are two points
  const now = performance.now(), dbl = !(C.busy && C.busy()) && now - lastClick.t < 320 && Math.hypot(ev.clientX - lastClick.x, ev.clientY - lastClick.y) < 6;
  lastClick = { t: dbl ? 0 : now, x: ev.clientX, y: ev.clientY };
  if (dbl) { const h = pick(ev.clientX, ev.clientY, 10); if (h) { if (view === 'free') { standAt(h.p[0], h.p[1]); return; } setFollow(false); cam.tx = h.p[0]; cam.ty = h.p[1]; cam.tz = h.p[2]; dirty = true; } return; }
  if (C.click && C.click(ev)) return;
  const n = pickNote(ev.clientX, ev.clientY);
  if (n && window.__notes) { if (!split) show(false); window.__notes.jumpTo(n, true); return; }
  const f = pickPath(ev.clientX, ev.clientY);
  if (f >= 0) { pv.pause(); V.seekFrame(f); keep(); dirty = true; }   // this moment was chosen, so the 360 view stays at it
};
cv.addEventListener('pointerup', cloudUp); cv.addEventListener('pointercancel', cloudUp);
cv.addEventListener('wheel', ev => { ev.preventDefault(); stopCoast(); if (follow) { V.zoom(ev.deltaY > 0 ? 1.08 : 1 / 1.08); dirty = true; return; }
  if (view === 'free') { walk((ev.deltaY > 0 ? -1 : 1) * (ev.shiftKey ? 1.5 : 0.5), 0, 0); return; }
  cam.dist = clamp(cam.dist * (ev.deltaY > 0 ? 1.08 : 1 / 1.08), 0.5, 250); dirty = true; }, { passive: false });
function zoom(k) {   // the zoom buttons: robot view zooms the 360 view, free narrows the field of view, orbit moves closer
  if (follow) V.zoom(k); else if (view === 'free') cam.fov = clamp(cam.fov * k, 25, 100); else cam.dist = clamp(cam.dist * k, 0.5, 250);
  dirty = true;
}
cv.addEventListener('mousemove', ev => {
  if (drag || (C.hover && C.busy && C.busy())) return;
  cv.style.cursor = pickNote(ev.clientX, ev.clientY) || pickPath(ev.clientX, ev.clientY) >= 0 ? 'pointer' : '';
});

// what the 360 view looked like when we left the cloud: if it is still the same when the cloud opens again, the cloud
// comes back as it was (free position, a measurement, top view); otherwise it opens in robot view at the 360's moment
let left = null;
// how the program itself last placed the cloud's camera: when nobody moved it since, going back to the 360 view leaves
// the moment and the direction alone
let placed = '';
const camKey = () => view + JSON.stringify(cam), keep = () => { placed = camKey(); };
const movedMsg = mk('div', 'ms-toast act cloud-moved hidden'); movedMsg.setAttribute('role', 'status'); document.body.append(movedMsg);
let movedT = 0, movedAt = -1;
function sayMoved(from) {   // the video went to another moment: say so for 6 s or until it goes on, with the way back
  clearTimeout(movedT); movedAt = -1; movedMsg.classList.add('hidden');
  if (!from || Math.abs(from.frame - st.frame) < FPS) return;
  const at = f => V.fmt(f / FPS).split('.')[0], b = mk('button', '', `Back to ${at(from.frame)}`); b.type = 'button';
  b.onclick = () => { sayMoved(); V.seekFrame(from.frame); V.lookAz(from.az); st.pitch = from.pitch; st.fov = from.fov; st.dirty = true; V.updateHud(); };
  movedMsg.replaceChildren(`Moved to ${at(st.frame)}, the closest point to the spot you were viewing`, b);
  movedMsg.classList.remove('hidden'); movedMsg.classList.add('on');
  movedAt = st.frame; movedT = setTimeout(sayMoved, 6000);
}
const look360 = () => [st.frame, Math.round(V.viewMapHeading() * 10), Math.round(st.pitch * 10), Math.round(st.fov)].join();
function syncDom() {
  for (const e of [cv, ov]) e.classList.toggle('hidden', !on);
  for (const e of [splitDiv, splitClose, tag360, tagCloud, splitMini]) e.classList.toggle('hidden', !(on && split));
  bar.classList.add('hidden');   // the cloud's tools are on the rail now (layout.js)
  toggleBtn.classList.toggle('on', on && !split); toggleBtn.textContent = on && !split ? '360 view' : 'Point cloud';
  document.body.classList.toggle('cloud-on', on && !split);
  document.body.classList.toggle('cloud-split', on && split);
}
function show(v) {
  stopCoast();
  v = v === undefined ? !(on && !split) : !!v;
  if (v === (on && !split) && (!split || !v)) {
    if (!v && !on) return;
    if (v && on && !split) return;
  }
  const wasOn = on, wasSplit = split;
  let from = null;
  if (C.beforeToggle && wasOn !== v) C.beforeToggle(v);   // measure.js: is a selected measurement on screen? then it stays in view
  on = v; split = false;
  syncDom();
  if (on) {
    load(); if (!shown) { overview(); shown = true; }
    if (!wasSplit) {
      if (left && left.look === look360() && left.view !== 'robot') { Object.assign(cam, left.cam); view = left.view; follow = false; bFollow.classList.remove('on'); placed = left.placed; }
      else setView('robot');
    }
    sayMoved(); dirty = true; paintState();
  } else {
    if (wasOn && !wasSplit && view !== 'robot' && camKey() !== placed) from = focus360();
    if (wasOn) { if (!wasSplit) keep(); left = { view, cam: { ...cam }, look: look360(), placed }; }
    V.draw();
  }
  if (C.onToggle) C.onToggle(on);
  if (from) setTimeout(() => { if (!on && from.to === st.frame) sayMoved(from); });   // not when a note or measurement was opened from the cloud
  if (wasSplit) { V.draw(); if (hooks.resize) hooks.resize(); }
}
function setSplit(v) {
  stopCoast();
  v = v === undefined ? !split : !!v;
  if (v === split && (v ? on : !on)) return;
  if (v && window.__dateSplit && window.__dateSplit.on) window.__dateSplit.close();
  const wasOn = on;
  on = v; split = v;
  syncDom();
  if (split) {
    load(); if (!shown) { overview(); shown = true; }
    setView('robot');
    sayMoved(); dirty = true; paintState();
  } else if (wasOn) {
    left = { view, cam: { ...cam }, look: look360(), placed };
  }
  if (C.onToggle) C.onToggle(on);
  V.draw(); V.drawMap(); if (hooks.resize) hooks.resize();
}
// leaving the cloud from a free or orbit view: the 360 view goes to the moment the robot passed closest to what the
// cloud showed (the point looked at), and looks at it
function focus360() {
  matrices();
  const t = view === 'free' ? [eye[0] - Math.cos(cam.yaw * D2R) * Math.cos(cam.pitch * D2R) * 2, eye[1] - Math.sin(cam.yaw * D2R) * Math.cos(cam.pitch * D2R) * 2, eye[2] - Math.sin(cam.pitch * D2R) * 2] : [cam.tx, cam.ty, cam.tz];
  const from = view === 'free' ? eye : t;
  const was = { frame: st.frame, az: V.viewMapHeading(), pitch: st.pitch, fov: st.fov };
  let best = st.frame, bd = Infinity;
  for (let i = 0; i < N; i += 2) { const p = camPos(i), d = Math.hypot(p[0] - from[0], p[1] - from[1]) + Math.abs(i - st.frame) / FPS * 0.02; if (d < bd) { bd = d; best = i; } }
  pv.pause(); V.seekFrame(best);
  const p = camPos(best), dx = t[0] - p[0], dy = t[1] - p[1], dz = t[2] - p[2];
  if (Math.hypot(dx, dy) > 0.05) V.lookAz(Math.atan2(dy, dx) / D2R);
  st.pitch = clamp(Math.atan2(dz, Math.max(1, Math.hypot(dx, dy))) / D2R, -85, 85);   // 360 pitch: + looks up (the cloud's looks down)
  st.dirty = true; V.updateHud();
  return { ...was, to: best };
}
let shown = false;
function setCut(v) { cut = v; bCeil.textContent = CUTS[v]; dirty = true; paintState(); }
const nextCut = () => setCut(CUT_ORDER[(CUT_ORDER.indexOf(cut) + 1) % CUT_ORDER.length]);
const setCeiling = v => setCut(v ? 'all' : 'ceiling');
toggleBtn.onclick = () => show();
bCeil.onclick = nextCut;
bFollow.onclick = () => setFollow(true);
bRobot.onclick = () => goRobot();
bTop.onclick = () => overview(89.5);
splitLock.onclick = () => { if (follow) setView('free'); else setView('robot'); splitLock.blur(); };
splitClose.onclick = () => { setSplit(false); splitClose.blur(); };
smRobot.onclick = () => { setView('robot'); smRobot.blur(); };
smFree.onclick = () => { setView('free'); smFree.blur(); };
smTop.onclick = () => { overview(89.5); paintState(); smTop.blur(); };
smCut.onclick = () => { nextCut(); smCut.blur(); };
window.addEventListener('resize', () => { dirty = true; });
const prevAfterDraw = hooks.afterDraw;
hooks.afterDraw = () => { if (prevAfterDraw) prevAfterDraw(); if (on && split) dirty = true; if (movedAt >= 0 && Math.abs(st.frame - movedAt) >= FPS) sayMoved(); };

// keys: P switches 360 / Cloud, Shift+P toggles Split; the rest while the cloud is showing
const prevKey = hooks.keydown;
hooks.keydown = ev => {
  if (C.keydown && C.keydown(ev)) return true;
  const k = ev.key;
  if ((k === 'p' || k === 'P') && !ev.ctrlKey && !ev.metaKey && !(window.__notes && window.__notes.drawing)) {
    if (ev.shiftKey) setSplit(); else show();
    return true;
  }
  if (on) {
    if (k === 'k' || k === 'K') { nextCut(); return true; }
    if (k === 'g' || k === 'G') { goRobot(); return true; }
    if (k === 'v' || k === 'V') { setFollow(true); return true; }
    if (k === 'f' || k === 'F') { if (!split) { setView('free'); return true; } }
    if (view === 'free') {
      const sp = ev.shiftKey ? 1.2 : 0.4;
      if (k === 'ArrowUp' || k === 'ArrowDown') { ev.preventDefault(); walk(k === 'ArrowUp' ? sp : -sp, 0, 0); return true; }
      if (k === 'ArrowLeft' || k === 'ArrowRight') { ev.preventDefault(); walk(0, k === 'ArrowRight' ? sp : -sp, 0); return true; }
      if (k === 'q' || k === 'Q' || k === 'e' || k === 'E') { walk(0, 0, (k === 'e' || k === 'E' ? 1 : -1) * sp / 2); return true; }
    }
    if (k === 't' || k === 'T') { overview(89.5); paintState(); return true; }
    if (!split && (k === '+' || k === '=' || k === '-' || k === '_')) { zoom(k === '+' || k === '=' ? 1 / 1.15 : 1.15); return true; }
  }
  return prevKey ? prevKey(ev) : false;
};
// the robot marker follows the 360 view (frame and view direction)
const prevMap = hooks.afterMap;
hooks.afterMap = ctx => {
  if (prevMap) prevMap(ctx); if (!on) return;
  planEye = eyeKey(); if (!planFromCloud) dirty = true;   // drawn for the cloud's own change: the cloud is already up to date
  if (view !== 'free') return;
  const x = V.msx(cam.tx), y = V.msy(cam.ty), a = -(cam.yaw + 180) * D2R, h = cam.fov * D2R * 0.6;   // screen y is down
  ctx.save(); ctx.fillStyle = 'rgba(255,210,79,.28)'; ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 34, a - h, a + h); ctx.closePath(); ctx.fill();
  ctx.beginPath(); ctx.arc(x, y, 6.5, 0, 7); ctx.fillStyle = '#ffd24f'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#1d1200'; ctx.stroke(); ctx.restore();
};
// free view: a click on the floor plan stands there (other clicks on the plan work as before)
const prevMapClick = hooks.mapClick;
hooks.mapClick = ev => {
  if (on && view === 'free') { const r = V.mapCv.getBoundingClientRect(), w = V.mapToWorld(ev.clientX - r.left, ev.clientY - r.top); standAt(w.x, w.y); return true; }
  return prevMapClick ? prevMapClick(ev) : false;
};

const C = window.__cloud = {
  show, setSplit, get on() { return on; }, get split() { return split; }, load, pick, project: p => project(p), ray, redraw() { dirty = true; }, drawNow: () => draw(), paint: () => paintState(),
  flyTo(p, dist) { setFollow(false); cam.tx = p[0]; cam.ty = p[1]; cam.tz = p[2]; if (dist) cam.dist = dist; dirty = true; },
  get cam() { return cam; }, overview, get points() { return P; }, setCeiling, setCut, get cut() { return cut; }, goRobot, canvas: cv, info: INFO, setFollow, get follow() { return follow; },
  get view() { return view; }, setView, standAt, walk, zoom, nextCut, get cutLabel() { return CUTS[cut]; }, cuts: CUTS, get eye() { return eye; }, las: aLas, hints: HINTS,
  onChange: null,   // layout.js repaints the rail on view / layer changes
  // set by measure.js: extraLines() -> [{a, b, color}], afterDraw(ctx, project), click(ev) / keydown(ev) -> handled?, hover(ev), busy()
  // grab(ev) -> { move(ev), end(ev, done) } | null, beforeToggle(toCloud)
  extraLines: null, afterDraw: null, click: null, keydown: null, hover: null, busy: null, onToggle: null, grab: null, beforeToggle: null,
};
})();
