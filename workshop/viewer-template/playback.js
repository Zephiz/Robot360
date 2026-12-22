// playback.js - owns the video and everything that must stay in step with it: seeking, the robot cameras, the opening
// preview and the full-size stills. A seek gets a new seekId, and late frames, stills and resumes check it.
'use strict';
if (openFailed) throw new Error(openFailed);   // the page already says why

// ---------------- which picture is loaded, asked for and on the screen ----------------
let vidTex = null, vidReady = false, stillTex = null, stillTexFrame = -1;
let previewTex = null, textureFrame = -1, drawnFrame = -1, pendingFrame = initialFrame;
let seekId = 0, resumeId = -1, seekNotice = 0, hudDirty = true;
let resolveFirst;
const firstPicture = new Promise(resolve => { resolveFirst = resolve; });
const frameReady = () => !pv.error && !pv.seeking && pendingFrame === null && drawnFrame === st.frame && textureFrame === st.frame;

// Page-local diagnostics. Time WebGL submissions, not monitor presentation.
// Only sort a bounded sample when the operator requests the figures.
const gaps = [], seeks = [];
let firstPreviewMs = null, firstVideoMs = null, seekStart = null, lastDraw = null;
function sampleTime(list, ms) {
  if (list.length >= 300) list.shift();
  list.push(Math.round(ms));
}
function playbackStats() {
  const quality = pv.getVideoPlaybackQuality?.();
  const p95 = list => list.length ? [...list].sort((a, b) => a - b)[Math.ceil(list.length * 0.95) - 1] : null;
  return { firstPreviewMs, firstVideoMs, lastSeekMs: seeks.at(-1) ?? null, seekP95Ms: p95(seeks),
    drawGapP95Ms: p95(gaps), dropped: quality?.droppedVideoFrames ?? null, frames: quality?.totalVideoFrames ?? null };
}
function refreshStats() {
  if (!$('playbackStats').open || document.hidden) return;
  const s = playbackStats(), ms = v => v === null ? '—' : v + ' ms';
  $('playbackValues').textContent = [
    'Preview ' + ms(s.firstPreviewMs) + ' · Video ' + ms(s.firstVideoMs),
    'Last jump ' + ms(s.lastSeekMs) + ' · p95 ' + ms(s.seekP95Ms),
    'Draw gap p95 ' + ms(s.drawGapP95Ms),
    'Dropped frames ' + (s.frames === null ? '—' : s.dropped + ' / ' + s.frames),
  ].join('\n');
}
$('playbackStats').addEventListener('toggle', refreshStats);
setInterval(refreshStats, 1000);
for (const event of ['play', 'pause', 'seeking', 'ratechange']) pv.addEventListener(event, () => { lastDraw = null; });
document.addEventListener('visibilitychange', () => { lastDraw = null; });

// ---------------- robot cameras ----------------
const rearV = $('rearVid'), CAMS = [];
if (T.controller) CAMS.push({ name:'front', src:T.controller, el:ctrl, off:()=>T.ctrlOffset, note:$('camNote'), box:$('ctrlBox') });
if (T.rear) CAMS.push({ name:'rear', src:T.rear, el:rearV, off:()=>T.rearOffset, note:$('rearNote'), box:$('rearBox') });
st.camShow = T.controller ? 'front' : 'rear';
if (!T.controller) $('ctrlBox').style.display = 'none';
let mainCam = st.camShow;
function showCams() {
  if (st.camShow !== 'both') mainCam = st.camShow;
  for (const c of CAMS) {
    c.box.style.display = st.camShow === 'both' || mainCam === c.name ? '' : 'none';
    c.box.classList.toggle('inset', st.camShow === 'both' && mainCam !== c.name);
  }
  $('camTitle').textContent = CAMS.length === 2 ? (mainCam === 'front' ? 'Front' : 'Rear') : `Robot ${mainCam} camera`;
  for (const b of document.querySelectorAll('#camBtns button')) {
    b.setAttribute('aria-pressed', b.classList.toggle('on', b.dataset.cam === st.camShow));
  }
  for (const c of CAMS) if (c.box.style.display === 'none' && !c.el.paused) c.el.pause();
}
// The first video frame can arrive before mobile.js on a slow connection.
if (!CAMS.length || Math.min(innerWidth, innerHeight) < 520 || savingData()) {
  st.camOn = false;
  $('camPanel').classList.add('hidden');
}
if (CAMS.length) {
  if (CAMS.length === 2) {
    $('camPanel').classList.add('dual');
    $('camBtns').style.display = '';
    for (const c of CAMS) {
      const swap = document.createElement('button');
      swap.type = 'button'; swap.className = 'camSwap';
      swap.setAttribute('aria-label', `Make the ${c.name} camera the main view`);
      swap.onkeydown = e => { if (e.key === ' ') e.stopPropagation(); };
      swap.onclick = e => {
        mainCam = c.name;
        showCams();
        if (!e.detail) $('camViews').querySelector('.inset .camSwap').focus();
      };
      c.box.append(swap);
    }
  }
  for (const b of document.querySelectorAll('#camBtns button')) b.onclick = () => { st.camShow = b.dataset.cam; showCams(); syncCtrl(); };
  showCams();
}

// ---------------- video ----------------
// Project the selected run's preview through the same lens as the video. Never
// expose a provisional frame to screenshots, measurements or note anchors.
function showPreview() {
  if (vidReady || pv.error || seekId || !openingImage?.naturalWidth || previewTex) return;
  const img = openingImage;
  previewTex = makeTex(img.naturalWidth, img.naturalHeight);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, img);
  msg.textContent = 'Preview · ' + T.title + ' · Loading video…'; msg.className = 'preview';
  st.dirty = true;
}
if (openingImage) {
  openingImage.onload = showPreview;
  if (openingImage.complete) showPreview();
}
function releasePreview() {
  if (previewTex) gl.deleteTexture(previewTex);
  previewTex = openingImage = null;
}

let lastVFC = 0, callbackId = null, replaceTexture = false;
function setDataSaver(on) {
  const resume = !pv.paused || resumeId === seekId;
  const frame = st.frame;
  quality.set(on);
  pv.pause();
  replaceTexture = true;
  pv.src = quality.choose(opening) + (frame ? '#t=' + ((frame + 0.5) / FPS).toFixed(6) : '');
  pv.load();
  seekFrame(frame, { resume });
  hooks.qualityChanged?.();
}
const useRAFUpload = !pv.requestVideoFrameCallback;
const playheadFrame = () => clampF(Math.floor(pv.currentTime * FPS + 1e-3));
function onFrame(t, isPts = false) {
  if (pv.readyState < 2 || pv.seeking || pv.error) return;
  // A seek uses the middle of a frame. A video callback supplies its start PTS.
  const f = isPts ? clampF(Math.round(t * FPS)) : playheadFrame();
  if (pendingFrame !== null && (pendingFrame !== f || f !== playheadFrame())) return;
  if (pv.paused && isPts && f !== playheadFrame()) return;
  if (replaceTexture) {
    if (vidTex) gl.deleteTexture(vidTex);
    vidTex = null; textureFrame = -1; replaceTexture = false;
  }
  if (textureFrame !== f) {
    releasePreview();
    if (!vidTex) vidTex = makeTex(pv.videoWidth, pv.videoHeight);
    gl.bindTexture(gl.TEXTURE_2D, vidTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, pv);
    textureFrame = f; vidReady = true;
  } else if (pendingFrame === null) return;
  pendingFrame = null; st.frame = f;
  st.dirty = hudDirty = true;
  if (!resolveFirst) syncCtrl();
}
function watchFrames() {
  if (useRAFUpload) return;
  if (callbackId !== null) pv.cancelVideoFrameCallback(callbackId);
  const id = seekId;
  callbackId = pv.requestVideoFrameCallback((now, meta) => {
    if (id !== seekId) return;
    lastVFC = performance.now(); callbackId = null;
    onFrame(meta.mediaTime, true); watchFrames();
  });
}
function positionVideo() {
  if (!pv.readyState || pv.error || pendingFrame === null) return;
  const target = (pendingFrame + 0.5) / FPS;
  if (playheadFrame() !== pendingFrame) pv.currentTime = target;
  else if (!pv.seeking) onFrame(pv.currentTime);
}
watchFrames();
pv.addEventListener('loadedmetadata', positionVideo);
pv.addEventListener('loadeddata', positionVideo);
pv.addEventListener('seeked', () => {
  if (!pv.seeking) { onFrame(pv.currentTime); schedStill(); }
});
pv.addEventListener('play', () => {
  $('play').textContent = '❚❚'; cancelStill(); syncCtrl(); st.dirty = true;
});
pv.addEventListener('pause', () => {
  if (pv.paused && pendingFrame === null) onFrame(pv.currentTime);
  $('play').textContent = '▶'; syncCtrl(); schedStill(); st.dirty = true;
});
pv.addEventListener('ratechange', () => syncCtrl());
pv.addEventListener('ended', () => { $('play').textContent = '▶'; });
function videoError() {
  if (savingData()) {
    setDataSaver(false);
    const option = $('dataSaver');
    if (option) option.checked = false;
    return;
  }
  clearTimeout(seekNotice); hooks.cancelJump?.();
  loadError('Could not load video for ' + T.title);
}
pv.addEventListener('error', videoError);

function togglePlay() {
  if (!pv.paused) { pv.pause(); return; }
  if (!frameReady()) { resumeId = resumeId === seekId ? -1 : seekId; return; }
  pv.play().catch(() => {});
}
function seekFrame(f, { resume = !pv.paused, glide = null } = {}) {
  if (!Number.isFinite(f)) return;
  f = clampF(Math.round(f));
  pv.pause(); cancelStill(); stopCoast();
  hooks.cancelJump?.();
  const id = ++seekId;
  if (glide && frameReady()) hooks.startJump?.(id, glide.x, glide.y);
  resumeId = resume ? id : -1;
  clearTimeout(seekNotice);
  if (!pv.error && vidReady) msg.className = 'hidden';
  else if (!pv.error) { msg.className = ''; msg.textContent = 'Opening 360°…'; }
  seekNotice = setTimeout(() => {
    if (seekId !== id || frameReady() || pv.error) return;
    msg.className = ''; msg.textContent = 'Loading ' + fmt(f / FPS) + '…';
  }, 350);
  releasePreview();
  seekStart = performance.now();
  pendingFrame = st.frame = f;
  watchFrames(); positionVideo();
  hudDirty = st.dirty = true;
  schedStill();
}
function seekTime(t, options) { seekFrame(Math.round(t * FPS), options); }

// front camera
function syncCtrl() {
  if (resolveFirst || !st.camOn || st.camFold || pendingFrame !== null) return;
  for (const c of CAMS) if (st.camShow === 'both' || st.camShow === c.name) syncCam(c);
}
function syncCam({ name, el, off, note, src }) {
  if (!el.hasAttribute('src')) {
    const start = st.frame / FPS + off();
    el.addEventListener('loadedmetadata', syncCtrl, { once: true });
    el.src = src + (start > 0.1 ? '#t=' + start.toFixed(4) : '');
    return;
  }
  if (!el.readyState) return;
  const ct = st.frame / FPS + off(), dur = el.duration || 1e9, ok = ct >= 0 && ct <= dur;
  note.textContent = ok ? '' : `no ${name}-camera footage at this moment`;
  el.style.visibility = ok ? 'visible' : 'hidden';
  if (!ok) { if (!el.paused) el.pause(); return; }
  if (el.playbackRate !== pv.playbackRate) el.playbackRate = pv.playbackRate;
  if (!pv.paused) {
    if (el.paused) el.play().catch(() => { });
    if (Math.abs(el.currentTime - ct) > 0.15) el.currentTime = ct;
  } else {
    if (!el.paused) el.pause();
    if (Math.abs(el.currentTime - ct) > 0.02) el.currentTime = ct;
  }
}

// full-size stills while paused (8K on our runs)
let stillAvail = false, stillTimer = 0, stillAbort = null, stillW = 7680, stillH = 3840;
function resolution(w, h) {
  if (!w || !h) return '360';
  if (w === 7680 || w === 8192) return '8K';
  if (w === 5760 || w === 6144) return '6K';
  if (w === 3840 || w === 4096) return '4K';
  if (w === 2880) return '3K';
  return h + 'p';
}
firstPicture.then(() => fetch('still/info')).then(r => r.json()).then(j => { stillW = j.width; stillAvail = j.available && maxTex >= j.width; stillH = j.height; schedStill(); }).catch(() => { });
function cancelStill() {
  clearTimeout(stillTimer);
  stillAbort?.abort(); stillAbort = null; st.stillWanted = -1;
}
function schedStill() {
  clearTimeout(stillTimer);
  if (savingData() || !stillAvail || !pv.paused || tlDrag) return;
  stillTimer = setTimeout(loadStill, 450);
}
async function loadStill() {
  if (!pv.paused || !frameReady()) return;
  const id = seekId, f = st.frame; if (stillTexFrame === f) { st.dirty = true; return; }
  st.stillWanted = f; st.dirty = true;
  stillAbort?.abort(); const request = stillAbort = new AbortController();
  try {
    const r = await fetch('still?f=' + f, { signal: stillAbort.signal }); if (!r.ok) throw new Error(r.status);
    const bmp = await createImageBitmap(await r.blob(), { imageOrientation: 'none', premultiplyAlpha: 'none' });
    if (id !== seekId || request.signal.aborted || st.frame !== f || !pv.paused || !frameReady()) { bmp.close(); return; }
    if (!stillTex) stillTex = makeTex(stillW, stillH);
    gl.bindTexture(gl.TEXTURE_2D, stillTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp); bmp.close();
    stillTexFrame = f; st.dirty = true;
  } catch (e) { if (e.name !== 'AbortError') console.warn('still failed', e); }
  finally { if (stillAbort === request) { stillAbort = null; st.stillWanted = -1; } st.dirty = true; }
}

// Early media requests can complete before track.js and this script.
if (pv.error) videoError(); else if (pv.readyState) queueMicrotask(positionVideo);
