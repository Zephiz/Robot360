// viewer-state.js - the run's track, what the viewer is showing now (st) and where the view looks.
// index.html loads the viewer in this order. The first five are plain scripts that share one scope:
//   viewer-state.js  track, st, keyframes, view direction
//   pano.js          the WebGL picture
//   playback.js      video, seeking, robot cameras, full-size stills
//   floorplan.js     the plan and folding its panels
//   controls.js      timeline, looking around, buttons, keys, the draw loop, window.__viewer
//   scene.js         camera position, lidar cloud and what a line of sight meets (window.__scene)
// A video or image event can arrive between two of them. So what it calls must be in its own file or an earlier one.
'use strict';
if (openFailed) throw new Error(openFailed);   // the page already says why

const N = T.frames, FPS = T.fps, R = T.rows, D2R = Math.PI / 180;
const fx = i => R[4 * i] / 100, fy = i => R[4 * i + 1] / 100, fh = i => R[4 * i + 2] / 10, ffwd = i => R[4 * i + 3] / 10;
const clampF = i => Math.max(0, Math.min(N - 1, i));
const fmt = s => { s = Math.max(0, s); const m = Math.floor(s / 60); const r = s - 60 * m; return `${m}:${r.toFixed(2).padStart(5, '0')}`; };
const wrap180 = a => ((a % 360) + 540) % 360 - 180;
$('title').textContent = T.title; document.title = T.title + ' - 360 viewer';

// ---------------- state ----------------
const st = { frame: 0, mode: 'follow', rel: 0, M: 0, pitch: -5, fov: 90, dirty: true, still: null, stillWanted: -1, mapOn: true, camOn: true, mapFold: false, camFold: false,
  steady: true, lighterPlayback: false };
// A repeated pass may be closer in time, but date changes use the nearest position
// with a preference for a real stop. The minimap and floor clicks have separate rules.
function resolveSpot(x, y, stops) {
  let frame = -1, distance = Infinity, stop = -1, sd = 0.5;
  for (let i = 0; i < N; i++) {
    const d = Math.hypot(fx(i) - x, fy(i) - y);
    if (d < distance) { distance = d; frame = i; }
  }
  for (const [sx, sy, f] of stops) {
    const d = Math.hypot(sx - x, sy - y);
    if (d <= sd && Number.isInteger(f) && f >= 0 && f < N) { stop = f; sd = d; }
  }
  if (stop >= 0 && sd <= distance + 0.15) return { frame: stop, distance: sd };
  return { frame: distance <= 3 ? frame : -1, distance };
}
const pv = $('pv'), ctrl = $('ctrl');
const atLink = /^#at=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/.exec(location.hash);
const viewLink = /view=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)(?:,([fb]))?/.exec(location.hash);
const initialSpot = atLink && resolveSpot(+atLink[1], +atLink[2], opening?.stops || []);
const initialFrame = initialSpot ? Math.max(0, initialSpot.frame) : viewLink ? clampF(Math.round(+viewLink[1] * FPS) || 0) : 0;
const fragment = initialFrame ? '#t=' + ((initialFrame + 0.5) / FPS).toFixed(6) : '';
const initialVideo = (savingData() ? opening.mobile : T.video) + fragment;
if (pv.getAttribute('src') !== initialVideo) pv.src = initialVideo;
if (T.thumbs?.n && !location.hash.startsWith('#note=')) {
  const k = Math.min(T.thumbs.n - 1, Math.round(initialFrame / FPS * (T.thumbs.fps || 1)));
  requestPreview(T.thumbs.dir + '/' + String(k).padStart(5, '0') + '.jpg');
}
st.frame = initialFrame;

// ---------------- keyframes ----------------
const kfs = T.keyframes;
// Keep the first keyframe at each timestamp, including ties on either side.
const keyTimes = kfs.map((_, i) => i).sort((a, b) => kfs[a].t - kfs[b].t)
  .filter((i, j, order) => !j || kfs[i].t !== kfs[order[j - 1]].t);
function nearestKf(t) {
  let lo = 0, hi = keyTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (kfs[keyTimes[mid]].t < t) lo = mid + 1; else hi = mid;
  }
  if (!lo) return keyTimes[0];
  const a = keyTimes[lo - 1], b = keyTimes[lo];
  if (b === undefined) return a;
  const da = t - kfs[a].t, db = kfs[b].t - t;
  return da === db ? Math.min(a, b) : da < db ? a : b;
}

// ---------------- where the view looks ----------------
// Steady view (on by default; Display menu). Turning the view with the robot's nose every frame shook it with
// every step (indoor run: 0.59 deg sideways at the walking rhythm, 2.3 deg rms on turns), and the track's camera
// direction (heading + robot-forward) wobbles about 0.7 deg per step where the picture itself moves 0.18 deg. Steady view
// follows the robot's heading smoothed over 1.5 s and a camera direction smoothed over 2 s: 0.22 deg and 0.8 deg.
// Stitches differ: the SDK stitch of the new mast holds the picture still in the building when the robot turns, test capture's
// Studio stitch turned it with the robot (its picture direction lags the turns in ways the heading doesn't show).
// turnShare (0..1, measured per run from the turns) says which: under 0.5 the picture holds still and the camera direction
// is smoothed; otherwise the exact camera direction is kept and only the robot's heading is smoothed.
// Only where the view points changes: clicks, notes and measuring still go through the exact per-frame camera (camAt).
const unwrapDeg = f => { const u = new Float64Array(N); let prev = f(0); u[0] = prev; for (let i = 1; i < N; i++) { const v = f(i); u[i] = u[i - 1] + wrap180(v - prev); prev = v; } return u; };
// New tours store the global turn fit. Older tours compute it once on opening.
// Cache each smoothed sample when requested, preserving the exact Gaussian window.
function smoothSamples(u, sig) {
  const r = Math.ceil(3 * sig), w = new Float64Array(2 * r + 1);
  for (let k = -r; k <= r; k++) w[k + r] = Math.exp(-0.5 * (k / sig) ** 2);
  const out = new Float64Array(N).fill(NaN);
  return i => {
    if (!Number.isNaN(out[i])) return out[i];
    let s = 0, t = 0;
    for (let k = Math.max(-r, -i); k <= Math.min(r, N - 1 - i); k++) {
      s += w[k + r] * u[i + k]; t += w[k + r];
    }
    return out[i] = s / t;
  };
}
const steadyTrack = (() => {
  const h = unwrapDeg(fh), k = unwrapDeg(i => fh(i) + ffwd(i)), k2 = smoothSamples(k, 2 * FPS);
  let turnShare = T.viewTurnShare;
  if (!Number.isFinite(turnShare) || turnShare < 0 || turnShare > 1) {
    const h2 = smoothSamples(h, 2 * FPS);
    let sxy = 0, sxx = 0;
    for (let i = 1; i < N; i++) {
      const dh = h2(i) - h2(i - 1), dk = k2(i) - k2(i - 1);
      sxy += dh * dk; sxx += dh * dh;
    }
    turnShare = sxx > 1e-9 ? Math.max(0, Math.min(1, sxy / sxx)) : 0;
  }
  const head = smoothSamples(h, 1.5 * FPS);
  return { turnShare, K: i => Math.fround(turnShare < 0.5 ? k2(i) : k[i]), head: i => Math.fround(head(i)) };
})();
const at = i => clampF(Math.round(i));
const baseF = i => st.steady ? steadyTrack.K(at(i)) - steadyTrack.head(at(i)) : ffwd(i);   // picture longitude of "ahead" (follow robot)
const baseW = i => st.steady ? steadyTrack.K(at(i)) : fh(i) + ffwd(i);                     // picture longitude of the plan's +x (locked)
const viewLon = (i = st.frame) => wrap180(st.mode === 'follow' ? baseF(i) + st.rel : baseW(i) - st.M);
const viewMapHeading = (i = st.frame) => wrap180(fh(i) + ffwd(i) - viewLon(i));   // CCW from map +x (exact camera of frame i)
const relToRobot = (i = st.frame) => wrap180(viewLon(i) - ffwd(i));          // + = right of the robot's nose
const hooks = {};   // extension points used by notes.js (annotations)

const vel = { yaw: 0, pitch: 0 };   // smooth inertial pan velocity (deg/ms)
const stopCoast = () => { vel.yaw = 0; vel.pitch = 0; };
function turn(dv) { if (st.mode === 'follow') st.rel = wrap180(st.rel + dv); else st.M = wrap180(st.M - dv); }
function zoom(k) { st.fov = Math.max(30, Math.min(120, st.fov * k)); st.dirty = hudDirty = true; }
function aimAt(lon, i = st.frame) { if (st.mode === 'follow') st.rel = wrap180(lon - baseF(i)); else st.M = wrap180(baseW(i) - lon); }
function setMode(m) {
  if (m === st.mode) return;
  const lon = viewLon(); st.mode = m; aimAt(lon);
  document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === m)); st.dirty = true; updateHud();
}
function setSteady(on) {   // keeps looking where it looks now
  if (on === st.steady) return;
  const lon = viewLon(); st.steady = on; aimAt(lon);
  st.dirty = true; updateHud();
}
function setView(lon, pitch, fov) {   // point the view at an equirect longitude / pitch (deg) in the current frame
  stopCoast();
  aimAt(lon);
  if (pitch !== undefined) st.pitch = Math.max(-85, Math.min(85, pitch)); if (fov !== undefined) st.fov = Math.max(30, Math.min(120, fov));
  st.dirty = true; updateHud();
}
function lookAz(az, i = st.frame) {   // look towards a direction in the building (deg CCW from map +x), whatever the mode
  stopCoast();
  aimAt(fh(i) + ffwd(i) - az, i);   // the exact camera of that frame puts direction az at this longitude
  st.dirty = true; updateHud();
}
function lookAhead() { aimAt(baseF(st.frame)); st.pitch = -5; st.dirty = true; updateHud(); }

// The selected view is set before any picture can be displayed.
const initialView = initialSpot?.frame >= 0 ? atLink : viewLink;
if (initialView) {
  st.mode = atLink || initialView[5] === 'b' ? 'world' : 'follow';
  const lon = fh(st.frame) + ffwd(st.frame) - Number(initialView[atLink ? 3 : 2]);
  aimAt(lon);
  st.pitch = Math.max(-85, Math.min(85, Number(initialView[atLink ? 4 : 3])));
  st.fov = Math.max(30, Math.min(120, Number(initialView[atLink ? 5 : 4])));
  document.querySelectorAll('.seg button').forEach(b => b.classList.toggle('on', b.dataset.mode === st.mode));
}

// ---------------- the control bar's height ----------------
// height taken by the control bar (it wraps onto two rows on narrow screens and tablets): panels sit above it
const barTop = () => Math.round(innerHeight - $('bar').getBoundingClientRect().top + 10);
// room the panels leave at the bottom: the bar
const barH = () => barTop();
