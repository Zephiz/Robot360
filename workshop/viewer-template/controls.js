// controls.js - the timeline, looking around with mouse and fingers, the bar's buttons, keys and the draw loop.
// Loaded last of the shared-scope files: it starts the loop and publishes window.__viewer for the tools.
'use strict';
if (openFailed) throw new Error(openFailed);   // the page already says why

// ---------------- run info ----------------
function updateHud() {
  if (pendingFrame !== null && vidReady) return;
  const i = st.frame, t = i / FPS, mt = t + T.robotOffset;
  $('hT').textContent = fmt(t); $('hF').textContent = i;
  if (T.kind) $('hMk').textContent = T.kind;
  $('hM').textContent = mt < 0 ? 'not started' : mt > kfs[kfs.length - 1].t + T.robotOffset + 0.5 ? 'finished' : mt.toFixed(1) + ' s';
  $('hK').textContent = `${kfs[nearestKf(t)].k} / ${kfs.length - 1}`;
  $('hP').textContent = `x ${fx(i).toFixed(2)} m, y ${fy(i).toFixed(2)} m`;
  $('hH').textContent = `${wrap180(fh(i)).toFixed(0)}°`;
  const rel = relToRobot(i);
  $('hV').textContent = Math.abs(rel) < 2 ? 'straight ahead' : Math.abs(rel) > 178 ? 'straight behind' : `${Math.abs(rel).toFixed(0)}° ${rel > 0 ? 'right' : 'left'} of robot`;
  $('hFov').textContent = st.fov.toFixed(0) + '°';
  $('time').innerHTML = `<b>${fmt(t)}</b> / ${fmt(T.duration)}`;
  drawMap(); drawTimeline();
}

// ---------------- timeline ----------------
const tl = $('timeline'), tctx = tl.getContext('2d');
function sizeTl() { const dpr = window.devicePixelRatio || 1; tl.width = Math.round(tl.clientWidth * dpr); tl.height = Math.round(tl.clientHeight * dpr); tctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
const tlX = t => 6 + (tl.clientWidth - 12) * t / T.duration, tlT = x => Math.max(0, Math.min(T.duration, (x - 6) / (tl.clientWidth - 12) * T.duration));
function drawTimeline() {
  const w = tl.clientWidth, h = tl.clientHeight, y = h / 2 + 4;
  tctx.clearRect(0, 0, w, h);
  tctx.fillStyle = 'rgba(255,255,255,.12)'; tctx.fillRect(6, y - 3, w - 12, 6);
  tctx.fillStyle = 'rgba(255,179,71,.18)'; tctx.fillRect(tlX(kfs[0].t), y - 3, tlX(kfs[kfs.length - 1].t) - tlX(kfs[0].t), 6);
  tctx.fillStyle = '#4fb3ff'; tctx.fillRect(6, y - 3, tlX(st.frame / FPS) - 6, 6);
  staticLayer(tctx, ticksLayer, [w, h], ctx => {
    ctx.fillStyle = 'rgba(255,255,255,.45)';
    for (const k of kfs) ctx.fillRect(Math.round(6 + (w - 12) * k.t / T.duration), y + 5, 1, 4);
  });
  tctx.fillStyle = '#ffb347';
  for (const e of T.events) { const X = tlX(e.t); tctx.beginPath(); tctx.moveTo(X - 4, y - 11); tctx.lineTo(X + 4, y - 11); tctx.lineTo(X, y - 5); tctx.closePath(); tctx.fill(); }
  if (hooks.afterTimeline) hooks.afterTimeline(tctx, y);
  const X = tlX(st.frame / FPS); tctx.fillStyle = '#fff'; tctx.beginPath(); tctx.arc(X, y, 6, 0, 7); tctx.fill();
}
let tlDrag = null;
tl.addEventListener('pointerdown', ev => {
  if (tlDrag || hooks.timelineDown?.(ev)) return;
  tlDrag = { id: ev.pointerId, resume: !pv.paused || resumeId === seekId };
  resumeId = -1; pv.pause(); cancelStill(); tl.setPointerCapture(ev.pointerId);
  timelinePreview(ev);
});
// hover: a preview picture of that moment above the cursor (like a video site's seek preview), with the time, the
// event or note there; the floor plan marks where the robot was then
const tlTip = $('tlTip');
function showTlTip(x, tip) {
  if (!tip) { tlTip.style.display = 'none'; return; }
  tlTip.innerHTML = ''; tlTip.style.display = 'block';
  if (tip.img) { const im = document.createElement('img'); im.src = tip.img; im.alt = ''; tlTip.append(im); }
  else if (tip.canvas) tlTip.append(tip.canvas);
  const t = document.createElement('div'); t.className = 'tt'; t.innerHTML = '<b></b>'; t.firstChild.textContent = tip.time || ''; tlTip.append(t);
  if (tip.sub) { const u = document.createElement('div'); u.className = 'sub'; u.textContent = tip.sub; tlTip.append(u); }
  const w = tlTip.offsetWidth; tlTip.style.left = Math.max(6, Math.min(innerWidth - w - 6, x - w / 2)) + 'px';
}
function timelinePreview(ev) {
  if (tlDrag && tlDrag.id !== ev.pointerId) return;
  const t = tlT(ev.offsetX), r = tl.getBoundingClientRect();
  const ev2 = T.events.find(e => Math.abs(tlX(e.t) - ev.offsetX) < 6);
  const noteTip = hooks.timelineTip ? hooks.timelineTip(ev) : null;
  tl.style.cursor = noteTip ? 'pointer' : '';
  if (ev.pointerType !== 'mouse' && !tlDrag) return;
  const f = clampF(Math.round(t * FPS));
  if (noteTip) showTlTip(r.left + ev.offsetX, typeof noteTip === 'string' ? { time: noteTip } : noteTip);
  else showTlTip(r.left + ev.offsetX, { time: fmt(t), sub: [ev2 ? ev2.label : '', hooks.roomAt ? hooks.roomAt(fx(f), fy(f), '') : ''].filter(Boolean).join(' · '), canvas: hooks.pathPreview ? hooks.pathPreview(f) : null });
  if (mapHover !== f) { mapHover = f; drawMap(); }
}
tl.addEventListener('pointermove', timelinePreview);
function endScrub(ev) {
  if (tlDrag?.id !== ev.pointerId) return;
  const { resume } = tlDrag;
  tlDrag = null;
  showTlTip(0, null); mapHover = -1; drawMap();
  if (ev.type === 'pointerup') {
    mv.follow = true;
    seekTime(tlT(ev.offsetX), { resume });
  } else if (resume && pv.paused) togglePlay();
  else schedStill();
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) tl.addEventListener(type, endScrub);
tl.addEventListener('pointerleave', () => { if (tlDrag) return; showTlTip(0, null); if (mapHover >= 0) { mapHover = -1; drawMap(); } });

// ---------------- look around ----------------
// one finger / the mouse turns the view, two fingers pinch to zoom; a tap plays / pauses; a double tap goes to that
// spot on the floor (hooks.panoDoubleTap, tools.js); hooks.panoGrab(ev) can take a press instead (it returns
// { move(ev), end(ev, done) }: measure.js drags a measurement's end or middle up and down)
let drag = null, lastTap = null, panoGrab = null;
const panoPtrs = new Map();
cv.addEventListener('pointerdown', ev => {
  if (panoGrab) return;
  stopCoast();
  if (!panoPtrs.size && hooks.panoGrab) {
    const g = hooks.panoGrab(ev);
    if (g) { panoGrab = { id: ev.pointerId, ...g }; try { cv.setPointerCapture(ev.pointerId); } catch { } return; }
  }
  panoPtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY }); try { cv.setPointerCapture(ev.pointerId); } catch { }
  if (panoPtrs.size === 1) { drag = { x: ev.clientX, y: ev.clientY, moved: 0, t: performance.now() }; cv.classList.add('drag'); }
  else { const [a, b] = [...panoPtrs.values()]; drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), fov: st.fov, moved: 99 }; }
});
cv.addEventListener('pointermove', ev => {
  if (panoGrab) { if (ev.pointerId === panoGrab.id) panoGrab.move(ev); return; }
  const p = panoPtrs.get(ev.pointerId); if (!p || !drag) return;
  const dx = ev.clientX - p.x, dy = ev.clientY - p.y; p.x = ev.clientX; p.y = ev.clientY;
  if (drag.pinch) {
    if (panoPtrs.size < 2) return;
    const [a, b] = [...panoPtrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
    st.fov = Math.max(30, Math.min(120, drag.fov * drag.pinch / Math.max(10, d))); st.dirty = hudDirty = true; return;
  }
  drag.moved += Math.abs(dx) + Math.abs(dy);
  const k = st.fov / cv.clientWidth, dYaw = -dx * k, dPitch = dy * k;
  const now = performance.now(), dt = Math.max(4, Math.min(40, now - (drag.t || now)));
  drag.t = now;
  vel.yaw = vel.yaw * 0.45 + (dYaw / dt) * 0.55;
  vel.pitch = vel.pitch * 0.45 + (dPitch / dt) * 0.55;
  turn(dYaw); st.pitch = Math.max(-85, Math.min(85, st.pitch + dPitch));
  st.dirty = hudDirty = true;
});
const panoUp = ev => {
  if (panoGrab && ev.pointerId === panoGrab.id) { const g = panoGrab; panoGrab = null; g.end(ev, ev.type === 'pointerup'); return; }
  if (!panoPtrs.delete(ev.pointerId)) return;
  const d = drag;
  if (panoPtrs.size) { if (d && d.pinch) drag = { pinch: 0, moved: 99 }; stopCoast(); return; }   // one finger of a pinch lifted: no tap, no turn
  drag = null; cv.classList.remove('drag');
  if (ev.type !== 'pointerup' || !d) { stopCoast(); return; }
  const minMove = ev.pointerType === 'mouse' ? 4 : 10;
  if (d.moved >= minMove) {
    if (d.pinch || performance.now() - (d.t || 0) > 75) stopCoast();
    else { vel.yaw = Math.max(-0.35, Math.min(0.35, vel.yaw)); vel.pitch = Math.max(-0.25, Math.min(0.25, vel.pitch)); }
    return;
  }
  stopCoast();
  if (hooks.panoClick && hooks.panoClick(ev)) { lastTap = null; return; }
  const now = performance.now();
  if (lastTap && now - lastTap.t < 380 && Math.hypot(ev.clientX - lastTap.x, ev.clientY - lastTap.y) < 30 && hooks.panoDoubleTap && hooks.panoDoubleTap(ev, lastTap)) { lastTap = null; return; }
  lastTap = { t: now, x: ev.clientX, y: ev.clientY, frame: st.frame, playing: !pv.paused };
  togglePlay();
};
cv.addEventListener('pointerup', panoUp); cv.addEventListener('pointercancel', panoUp);
// After a tap the phone also sends a mouse press and a click to whatever is under the finger by then. When the tap opened a
// card on that spot, the same tap pressed something on the card. A tap that began on a picture stays with that picture.
let tapOn = null, tapEnd = 0;
addEventListener('pointerdown', ev => { tapOn = ev.pointerType !== 'mouse' && ev.target.tagName === 'CANVAS' ? ev.target : null; }, true);
addEventListener('pointerup', ev => { tapEnd = ev.timeStamp; }, true);
for (const type of ['mousedown', 'mouseup', 'click']) addEventListener(type, ev => {
  if (!tapOn || !ev.isTrusted || !ev.detail || ev.target === tapOn || ev.timeStamp - tapEnd > 700) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
}, true);
cv.addEventListener('wheel', ev => { ev.preventDefault(); zoom(ev.deltaY > 0 ? 1.08 : 1 / 1.08); }, { passive: false });

document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('ahead').onclick = lookAhead;
$('play').onclick = togglePlay;
function setSpeed(s) {
  pv.playbackRate = s; $('speedBtn').textContent = `${s}× ▾`;
  document.querySelectorAll('#speedMenu button').forEach(b => b.classList.toggle('on', +b.dataset.s === s));
  $('speedMenu').classList.add('hidden'); syncCtrl();
}
$('speedBtn').onclick = ev => { ev.stopPropagation(); $('speedMenu').classList.toggle('hidden'); };
document.querySelectorAll('#speedMenu button').forEach(b => b.onclick = ev => { ev.stopPropagation(); setSpeed(+b.dataset.s); });
document.addEventListener('pointerdown', ev => { if (!$('speedWrap').contains(ev.target)) $('speedMenu').classList.add('hidden'); });
// the bar folds to the timeline (button or Tab, remembered); while playing it fades after 3 s without the mouse moving
function foldBar(on = !$('bar').classList.contains('folded')) { $('bar').classList.toggle('folded', on); document.body.classList.toggle('ui-folded', on); $('barFold').title = on ? 'Show the controls (Tab)' : 'Hide the controls: only the timeline stays (Tab)'; try { localStorage.setItem('robot360.barFolded', on ? '1' : '0'); } catch { } }
$('barFold').onclick = () => { $('barFold').blur(); foldBar(); };
if (localStorage.getItem('robot360.barFolded') === '1') foldBar(true);
let idleT = 0;
const wake = () => { document.body.classList.remove('idle'); clearTimeout(idleT); idleT = setTimeout(() => { if (!pv.paused) document.body.classList.add('idle'); }, 3000); };
for (const e of ['pointermove', 'pointerdown', 'keydown']) addEventListener(e, wake, true);
pv.addEventListener('pause', () => document.body.classList.remove('idle')); pv.addEventListener('play', wake);
$('mute').onclick = () => { pv.muted = !pv.muted; $('mute').textContent = pv.muted ? '🔇' : '🔊'; };
const help = on => $('helpBox').classList.toggle('hidden', !on);
$('helpBtn').onclick = () => help($('helpBox').classList.contains('hidden')); $('helpClose').onclick = () => help(false);
function toggleMap() { st.mapOn = !st.mapOn; $('mapPanel').classList.toggle('hidden', !st.mapOn); drawMap(); }
function toggleCam() {
  if (!CAMS.length) return;
  st.camOn = !st.camOn;
  $('camPanel').classList.toggle('hidden', !st.camOn);
  if (st.camOn) return syncCtrl();
  for (const { el } of CAMS) {
    el.pause();
    if (savingData() && el.hasAttribute('src')) { el.removeAttribute('src'); el.load(); }
  }
}

document.addEventListener('keydown', ev => {
  const tg = ev.target.tagName; if (tg === 'SELECT' || tg === 'INPUT' || tg === 'TEXTAREA' || ev.target.isContentEditable) return;
  const k = ev.key;
  if (k === 'Escape' && !$('speedMenu').classList.contains('hidden')) { $('speedMenu').classList.add('hidden'); return; }
  if (hooks.keydown && hooks.keydown(ev)) return;
  if (k === ' ') { ev.preventDefault(); togglePlay(); }
  else if (k === 'ArrowLeft' || k === 'ArrowRight') { ev.preventDefault(); const s = (ev.shiftKey ? 5 : 1) * (k === 'ArrowLeft' ? -1 : 1); seekFrame(st.frame + Math.round(s * FPS), { resume: !pv.paused || resumeId === seekId }); }
  else if (k === ',' || k === '.') { pv.pause(); seekFrame(st.frame + (k === ',' ? -1 : 1)); }
  else if (k === '[' || k === ']') { const t = st.frame / FPS; const list = kfs.map(q => q.t); const next = k === ']' ? list.find(x => x > t + 0.05) : [...list].reverse().find(x => x < t - 0.05); if (next !== undefined) { pv.pause(); seekTime(next); } }
  else if (k === 'f' || k === 'F') setMode('follow');
  else if (k === 'b' || k === 'B') setMode('world');
  else if (k === 'r' || k === 'R') lookAhead();
  else if (k === 'm' || k === 'M') toggleMap();
  else if (k === 'c' || k === 'C') toggleCam();
  else if (k === 'h' || k === 'H' || k === '?') help($('helpBox').classList.contains('hidden'));
  else if (k === 'Escape') help(false);
  else if ((k === 'n' || k === 'N') && hooks.newNote) hooks.newNote();
  else if ((k === 'l' || k === 'L') && hooks.toggleList) hooks.toggleList();
  else if (k === 'Tab') { ev.preventDefault(); foldBar(); }
  else if (k === '+' || k === '=') zoom(1 / 1.15);
  else if (k === '-' || k === '_') zoom(1.15);
});

let lastBarH = 0;
new ResizeObserver(() => { const h = barTop(); if (h === lastBarH) return; lastBarH = h; document.documentElement.style.setProperty('--barH', h + 'px'); sizeTl(); drawTimeline(); if (hooks.resize) hooks.resize(); }).observe($('bar'));
// the date box can take room from the timeline without changing the bar's height
new ResizeObserver(() => { sizeTl(); drawTimeline(); }).observe(tl);
window.addEventListener('resize', () => { sizeTl(); if (crop) sizeMap(); st.dirty = true; updateHud(); if (hooks.resize) hooks.resize(); });

// ---------------- loop ----------------
let lastLoopT = performance.now();
function loop(now = performance.now()) {
  const dt = Math.max(1, Math.min(40, now - lastLoopT));
  lastLoopT = now;
  if (!drag && (Math.abs(vel.yaw) > 0.0008 || Math.abs(vel.pitch) > 0.0008)) {
    turn(vel.yaw * dt);
    st.pitch = Math.max(-85, Math.min(85, st.pitch + vel.pitch * dt));
    const decay = Math.exp(-dt / 145);
    vel.yaw *= decay; vel.pitch *= decay;
    if (Math.abs(vel.yaw) <= 0.0008) vel.yaw = 0;
    if (Math.abs(vel.pitch) <= 0.0008) vel.pitch = 0;
    st.dirty = hudDirty = true;
  }
  if (!pv.paused && (useRAFUpload || performance.now() - lastVFC > 300)) onFrame(pv.currentTime); // fallback if frame callbacks do not fire
  if (hudDirty && pendingFrame === null) { hudDirty = false; updateHud(); }
  if (st.dirty) { st.dirty = false; draw(); }
  requestAnimationFrame(loop);
}
sizeTl(); updateHud(); requestAnimationFrame(loop);
// hooks for tests and scripted demos: page coordinates of a moment on the floor plan / timeline
const mapXY = t => { const i = clampF(Math.round(t * FPS)), r = mapCv.getBoundingClientRect(), [sx, sy] = mapPxToScreen(msx(fx(i)), msy(fy(i))); return { x: r.left + sx, y: r.top + sy }; };
const timelineXY = t => { const r = tl.getBoundingClientRect(); return { x: r.left + tlX(t), y: r.top + tl.clientHeight / 2 + 4 }; };
window.__viewer = { canSaveData: !!opening?.mobile, savingData, setDataSaver, playbackStats, firstPicture, frameReady, get drawnFrame() { return drawnFrame; }, get seekId() { return seekId; }, resolveSpot, nearbyFrames, st, pv, ctrl, rearV, seekTime, setMode, setSteady, steadyTrack, setSpeed, mapXY, timelineXY, get stillAvail() { return stillAvail; }, get stillTexFrame() { return stillTexFrame; }, viewLon, viewMapHeading,
  // used by notes.js
  T, N, FPS, D2R, fx, fy, fh, ffwd, fmt, wrap180, clampF, hooks, cv, mapCv, tl, msx, msy, tlX, kfs, nearestKf,
  get mScale() { return mScale; }, get occRaw() { return occRaw; }, get crop() { return crop; },
  seekFrame, setView, togglePlay, updateHud, draw, drawMap, drawTimeline, toggleCam, help,
  // used by tools.js and rooms.js
  look, setLogo, barH, foldBar, foldMap, foldCam, lookAz, relToRobot, mv, zoomMap, rotateMap, resetMap, enlargeMap, saveMapView, updateMapBtns, mapMinW, mapToWorld, unrotToWorld, screenToMapPx, mapPxToScreen, pickPath, sizeMap, gx, gy, get mapImg() { return mapImg; }, toggleMap, lookAhead, zoom };
