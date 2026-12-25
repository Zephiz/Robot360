// date-split.js - another date beside (Split) or behind a wipe (Reveal) on the 360 view of a visit.
// Owns the second picture: its video, textures, still and look. The 360 view leads. After every picture it draws,
// syncFrame() puts this side at the same place, by the rules in linked-timing.js.
// run-panel.js makes it with makeDateSplit and passes the runs of the site. loadRight() is the one way to change date:
// whatever arrives late for a date that is no longer chosen is dropped there.
(() => {
'use strict';
window.makeDateSplit = ({ V, say, parseRunDate, goRun, runs }) => {
  const { SAME_SPOT_M, NEAR_SPOT_M, matchPass, newLink, linkTo, lastFrame, keepUp, trailOf, newPace, restPace, paceLeader, slowedTo, newNote, steadyNote } = window.R360Link;
  const $ = id => document.getElementById(id);
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const cv = mk('canvas', 'hidden'); cv.id = 'dsCv';
  const vid = mk('video'); vid.id = 'dsVid'; vid.playsInline = true; vid.muted = true; vid.preload = 'auto';
  const div = mk('div', 'ds-div hidden');
  const lockBtn = mk('button', 'cloud-lock on', '🔒 Linked'); lockBtn.type = 'button'; lockBtn.id = 'dsLock';
  const handle = mk('button', 'ds-handle hidden', '◀ ▶'); handle.type = 'button'; handle.id = 'dsHandle'; handle.title = 'Drag to wipe between the two dates';
  div.append(lockBtn, handle);
  const tagL = mk('div', 'cloud-tag cloud-tag-360 ds-tag-left hidden');
  const notice = mk('div', 'ds-notice hidden');
  const bar = mk('div', 'panel ds-bar hidden'); bar.id = 'dsBar';
  const bReveal = mk('button', 'ds-act', 'Reveal'); bReveal.type = 'button'; bReveal.id = 'dsReveal'; bReveal.title = 'Wipe curtain between both dates at the same view';
  const bPrev = mk('button', 'ds-step', '‹'); bPrev.type = 'button'; bPrev.title = 'Earlier date';
  const sel = mk('select'); sel.id = 'dsSel'; sel.setAttribute('aria-label', 'Compare with date');
  const bNext = mk('button', 'ds-step', '›'); bNext.type = 'button'; bNext.title = 'Later date';
  const bOpen = mk('button', 'ds-act', 'Open ↗'); bOpen.type = 'button'; bOpen.title = 'Open this date as the main view at this spot';
  const bClose = mk('button', 'panel split-close hidden', '×'); bClose.type = 'button'; bClose.id = 'dsClose'; bClose.title = 'Close date split'; bClose.setAttribute('aria-label', 'Close split view');
  bar.append(bReveal, bPrev, sel, bNext, bOpen);
  const anchor = $('ov'); if (anchor) anchor.after(cv); else document.body.append(cv);
  document.body.append(vid, div, bClose, tagL, notice, bar);

  let on = false, mode = 'split', revealPos = 50, locked = true, daz = 0, dpitch = 0, dfov = 0;
  let rightRun = null, trk = null, rf = 0, rDist = 0, lastLeftF = -1, dirty = true;
  let gl = null, uRes = null, uYaw = null, uPitch = null, uTan = null, uReady = null, uGain = null, uGamma = null;
  let vidTex = null, vidReady = false, stillTex = null, stillFrame = -1, stillTimer = 0, stillAbort = null, maxTex = 4096;
  let lastVfc = 0, useRaf = false;
  let link = newLink(matchPass), vidFrame = -1, seekT = 0, seekTime = 0, pace = newPace(), paceFor = 1, note = newNote();   // vidFrame: the frame in vidTex
  const trackCache = new Map();

  const peers = () => {
    const { here, aligned, sameRoute } = runs(), others = list => list.filter(r => r.id !== here?.id);
    const same = others(sameRoute);
    return same.length ? same : others(aligned);
  };
  function initGl() {
    if (gl) return true;
    gl = cv.getContext('webgl2', { antialias: false, preserveDrawingBuffer: false });
    if (!gl) return false;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `#version 300 es
precision highp float;
uniform sampler2D u_tex; uniform vec2 u_res; uniform float u_yaw, u_pitch, u_tanx, u_ready, u_gain, u_gamma;
out vec4 o;
void main(){
  vec2 p = (gl_FragCoord.xy / u_res) * 2.0 - 1.0;
  vec3 d = normalize(vec3(p.x * u_tanx, p.y * u_tanx * u_res.y / u_res.x, 1.0));
  float cp = cos(u_pitch), sp = sin(u_pitch);
  d = vec3(d.x, d.y * cp + d.z * sp, -d.y * sp + d.z * cp);
  float cy = cos(u_yaw), sy = sin(u_yaw);
  d = vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
  float lon = atan(d.x, d.z), lat = asin(clamp(d.y, -1.0, 1.0));
  vec2 uv = vec2(lon / 6.28318531 + 0.5, 0.5 - lat / 3.14159265);
  o = u_ready > 0.5 ? texture(u_tex, uv) : vec4(0.05, 0.06, 0.08, 1.0);
  o.rgb = clamp(pow(o.rgb, vec3(u_gamma)) * u_gain, 0.0, 1.0);
}`));
    gl.linkProgram(prog); gl.useProgram(prog);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = n => gl.getUniformLocation(prog, n);
    uRes = U('u_res'); uYaw = U('u_yaw'); uPitch = U('u_pitch'); uTan = U('u_tanx'); uReady = U('u_ready'); uGain = U('u_gain'); uGamma = U('u_gamma');
    gl.uniform1i(U('u_tex'), 0);
    maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
    return true;
  }
  function makeTex(w, h) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return t;
  }
  function uploadVid(mediaTime) {
    if (!gl || !trk || vid.readyState < 2 || !vid.videoWidth) return;
    if (!vidTex) vidTex = makeTex(vid.videoWidth, vid.videoHeight);
    gl.bindTexture(gl.TEXTURE_2D, vidTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, vid);
    vidFrame = Number.isFinite(mediaTime) ? Math.round(mediaTime * trk.fps) : Math.floor(vid.currentTime * trk.fps + 1e-3);
    vidFrame = clamp(vidFrame, 0, trk.frames - 1);
    vidReady = true; dirty = true;
  }
  function seekVid(t) { seekT = performance.now(); vid.currentTime = t; }
  function cancelStill() { clearTimeout(stillTimer); if (stillAbort) { stillAbort.abort(); stillAbort = null; } }
  function schedStill() {
    cancelStill();
    if ((trk?.mobile && window.R360Video.saver) || !on || !rightRun || !rightRun.hasMaster || !trk || !V.pv.paused) return;
    const targetF = rf, runId = rightRun.id;
    stillTimer = setTimeout(async () => {
      if (!on || !rightRun || rightRun.id !== runId || rf !== targetF || !V.pv.paused || vid.seeking) return;
      if (stillFrame === targetF && stillTex) { dirty = true; return; }
      stillAbort = new AbortController();
      try {
        const w = Math.min(maxTex, rightRun.masterWidth || 4096, 4096);
        const r = await fetch(`/run/${encodeURIComponent(runId)}/still?f=${targetF}&w=${w}`, { signal: stillAbort.signal });
        if (!r.ok) return;
        const bmp = await createImageBitmap(await r.blob(), { imageOrientation: 'none', premultiplyAlpha: 'none' });
        if (!on || !rightRun || rightRun.id !== runId || rf !== targetF || !V.pv.paused) { bmp.close(); return; }
        if (!stillTex || stillTex._w !== bmp.width || stillTex._h !== bmp.height) {
          if (stillTex) gl.deleteTexture(stillTex);
          stillTex = makeTex(bmp.width, bmp.height); stillTex._w = bmp.width; stillTex._h = bmp.height;
        }
        gl.bindTexture(gl.TEXTURE_2D, stillTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
        bmp.close();
        stillFrame = targetF; dirty = true;
      } catch { }
    }, 350);
  }
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const cb = (now, meta) => { lastVfc = performance.now(); if (on) uploadVid(meta.mediaTime); vid.requestVideoFrameCallback(cb); };
    vid.requestVideoFrameCallback(cb);
  } else useRaf = true;
  vid.addEventListener('loadeddata', () => { if (on) { uploadVid(); schedStill(); } });
  vid.addEventListener('seeked', () => { if (seekT) seekTime = Math.min(3, (performance.now() - seekT) / 1000); seekT = 0; if (on) { uploadVid(); schedStill(); } });

  function syncFrame(force = false) {
    if (!on || !trk) return;
    const lf = V.st.frame;
    if (!force && lf === lastLeftF) return;
    lastLeftF = lf;
    if (force) link = newLink(matchPass);
    const m = linkTo(link, V.T, trk, lf, force ? -1 : rf, () => null);
    rf = m.frame; rDist = m.d;
    const targetT = (rf + 0.5) / trk.fps;
    if (rDist > NEAR_SPOT_M) {
      notice.textContent = `${rightRun.label}: not at this spot (closest ${rDist.toFixed(1)} m)`;
      notice.classList.remove('hidden');
    } else if (rDist > SAME_SPOT_M) {
      notice.textContent = `Nearest spot · ${rDist.toFixed(1)} m away`;
      notice.classList.remove('hidden');
    } else if (V.pv.paused) {
      notice.classList.add('hidden');
    }
    if (!V.pv.paused && rDist <= NEAR_SPOT_M) {
      cancelStill();   // keepTogether plays it
    } else {
      if (!vid.paused) vid.pause();
      if (vid.readyState >= 1 && (force || Math.abs(vid.currentTime - targetT) > 0.04)) {
        stillFrame = -1;
        seekVid(targetT);
      }
      schedStill();
    }
    dirty = true;
  }
  // Every screen refresh while the main view plays, also while its picture is held for this one to catch up.
  function keepTogether(now) {
    let rate = V.speed, slow = null;
    if (paceFor !== V.speed) { pace = newPace(); note = newNote(); paceFor = V.speed; }
    const last = trk ? lastFrame(trk, vid.duration) : 0, finished = trk && (rf >= last || (vid.ended && rf > last - trk.fps / 2));
    if (trk && link.match && rDist <= NEAR_SPOT_M && !vid.error && vid.readyState >= 1 && !finished) {
      const loaded = vid.readyState >= 2, shown = vid.paused && !vid.seeking && loaded ? Math.floor(vid.currentTime * trk.fps + 1e-3) : vidFrame;
      const next = keepUp(link, now, { shown, loaded, leadRate: V.pv.playbackRate, stalled: V.pv.readyState < 3 && pace.moveT > 0 && now - pace.moveT > 200, held: pace.held, seeking: vid.seeking, seekTime });
      if (next?.rate) {
        vid.playbackRate = next.rate;
        if (vid.paused && !vid.ended) vid.play().catch(() => { });
      } else if (next) {
        if (next.pause) vid.pause();
        if (next.seek != null) seekVid((next.seek + 0.5) / trk.fps);
      }
      rate = paceLeader(pace, now, { chosen: V.speed, trail: trailOf(link, shown), leadTime: V.st.frame / V.FPS,
        seeking: vid.seeking, loaded: loaded || vidFrame >= 0, followRate: vid.paused ? 0 : vid.playbackRate, followTime: shown / trk.fps });
      slow = slowedTo(pace, V.speed);
    } else {
      restPace(pace);
      if (finished && !vid.ended && !vid.seeking && vid.readyState >= 1 && Math.abs(vid.currentTime * trk.fps - last) > trk.fps) seekVid((last + 0.5) / trk.fps);   // else it plays its last second out
    }
    if (V.pv.playbackRate !== rate) V.pv.playbackRate = rate;
    if (!trk || rDist > SAME_SPOT_M) return;   // another message is showing
    slow = steadyNote(note, now, slow, finished || !!vid.error);
    notice.classList.toggle('hidden', slow === null);
    const text = slow === null ? '' : slow ? `Playing at about ${slow}× to keep both dates together` : pace.waited ? 'Waiting for the other date' : 'Loading the video';
    if (text && notice.textContent !== text) notice.textContent = text;
  }
  function draw() {
    if (!on || !gl) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (!w || !h) return;
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    gl.viewport(0, 0, w, h);
    const useStill = stillTex && stillFrame === rf && V.pv.paused && !vid.seeking;
    const tex = useStill ? stillTex : vidTex;
    if (tex) gl.bindTexture(gl.TEXTURE_2D, tex);
    let yaw = 0;
    if (trk && trk.rows && rf >= 0 && rf < trk.frames) {
      const f = useStill || vidFrame < 0 ? rf : vidFrame;   // the picture turns with its own heading
      const K = trk.rows[4 * f + 2] / 10 + trk.rows[4 * f + 3] / 10 + (trk.dyaw || 0);
      const az = locked ? V.viewMapHeading() : V.wrap180(V.viewMapHeading() + daz);
      yaw = V.wrap180(K - az) * V.D2R;
    }
    const pitch = (locked ? V.st.pitch : clamp(V.st.pitch + dpitch, -85, 85)) * V.D2R;
    const fov = locked ? V.st.fov : clamp(V.st.fov + dfov, 30, 120);
    gl.uniform2f(uRes, w, h);
    gl.uniform1f(uYaw, yaw);
    gl.uniform1f(uPitch, pitch);
    gl.uniform1f(uTan, Math.tan(fov * V.D2R / 2));
    gl.uniform1f(uReady, (useStill || vidReady) ? 1 : 0);
    gl.uniform1f(uGain, V.look ? V.look.gain : 1);
    gl.uniform1f(uGamma, V.look ? V.look.gamma : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  let lastLoopT = performance.now();
  const vel = { az: 0, pitch: 0 };   // smooth inertial pan velocity (deg/ms, matches 360 viewer)
  const stopCoast = () => { vel.az = 0; vel.pitch = 0; };
  function loop(now = performance.now()) {
    const dt = Math.max(1, Math.min(40, now - lastLoopT));
    lastLoopT = now;
    if (on) {
      if (!drag && (Math.abs(vel.az) > 0.0008 || Math.abs(vel.pitch) > 0.0008)) {
        if (locked) {
          V.lookAz(V.viewMapHeading() + vel.az * dt);
          V.st.pitch = clamp(V.st.pitch + vel.pitch * dt, -85, 85);
          V.updateHud();
        } else {
          daz = V.wrap180(daz + vel.az * dt);
          dpitch = clamp(dpitch + vel.pitch * dt, -85 - V.st.pitch, 85 - V.st.pitch);
        }
        const decay = Math.exp(-dt / 145);
        vel.az *= decay; vel.pitch *= decay;
        if (Math.abs(vel.az) <= 0.0008) vel.az = 0;
        if (Math.abs(vel.pitch) <= 0.0008) vel.pitch = 0;
        dirty = true;
      }
      if (!V.pv.paused) keepTogether(performance.now());
      if (!vid.paused && (useRaf || performance.now() - lastVfc > 1000)) uploadVid();
      if (dirty) { dirty = false; draw(); }
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  function setRevealPos(pct) {
    revealPos = clamp(pct, 5, 95);
    handle.setAttribute('aria-valuenow', Math.round(revealPos));
    document.documentElement.style.setProperty('--dsReveal', revealPos.toFixed(2) + '%');
  }
  function setMode(m) {
    stopCoast();
    mode = m === 'reveal' ? 'reveal' : 'split';
    if (mode === 'reveal') { locked = true; daz = dpitch = dfov = 0; setRevealPos(revealPos); }
    document.body.classList.toggle('date-split', on && mode === 'split');
    document.body.classList.toggle('date-reveal', on && mode === 'reveal');
    lockBtn.classList.toggle('hidden', mode === 'reveal');
    handle.classList.toggle('hidden', mode !== 'reveal');
    bReveal.classList.toggle('on', mode === 'reveal');
    bReveal.title = mode === 'reveal' ? 'Back to side-by-side Split view' : 'Wipe curtain between both dates at the same view';
    paintBar();
    dirty = true;
    V.draw(); if (V.hooks.resize) V.hooks.resize();
  }
  function paintBar() {
    const list = peers();
    sel.innerHTML = '';
    for (const r of list) { const o = mk('option', '', r.label + (r.route && r.route !== runs().here.route ? ` · ${r.route}` : '')); o.value = r.id; sel.append(o); }
    if (rightRun) sel.value = rightRun.id;
    const idx = list.findIndex(r => r.id === rightRun?.id);
    bPrev.disabled = idx <= 0;
    bNext.disabled = idx < 0 || idx >= list.length - 1;
    bReveal.classList.toggle('on', mode === 'reveal');
    lockBtn.classList.toggle('on', locked);
    lockBtn.textContent = locked ? '🔒 Linked' : '🔓 Free';
    lockBtn.title = locked ? 'Locked: both dates turn and zoom together (click to look independently)' : 'Unlocked: look independently on the right date (click to re-link)';
    const { here } = runs();
    if (here) {
      const info = parseRunDate(here);
      tagL.textContent = info.time ? `${info.shortDate} · ${info.time}` : here.label;
    }
  }
  async function loadRight(r) {
    if (!r) return;
    rightRun = r; paintBar();
    cancelStill(); stillFrame = -1; vidReady = false; vidFrame = -1;
    if (vidTex && gl) { gl.deleteTexture(vidTex); vidTex = null; }
    notice.textContent = `Loading ${r.label}…`; notice.classList.remove('hidden');
    let t = trackCache.get(r.id);
    if (!t) {
      trk = null; vid.pause();   // the date before it has no part in the playing any more
      t = await fetch(`/api/track?run=${encodeURIComponent(r.id)}`).then(x => x.ok ? x.json() : null).catch(() => null);
      if (t) trackCache.set(r.id, t);
    }
    if (!on || rightRun?.id !== r.id) return;
    trk = t;
    if (!t) {
      vid.removeAttribute('src'); vid.load(); dirty = true;
      notice.textContent = `Could not load ${r.label}. Choose another date, or close and open the split to try again.`;
      return;
    }
    const lf = V.st.frame;
    const m = matchPass(trk, V.fx(lf), V.fy(lf), -1);
    rf = m.frame; rDist = m.d; lastLeftF = lf;
    const startT = (rf + 0.5) / trk.fps;
    vid.pause();
    vid.src = '/' + window.R360Video.choose(trk) + (startT > 0.1 ? `#t=${startT.toFixed(3)}` : '');
    syncFrame(true);
  }
  V.hooks.qualityChanged = () => {
    if (on && rightRun) loadRight(rightRun);
  };
  vid.addEventListener('error', () => {
    if (on && trk?.mobile && window.R360Video.saver) {
      trk.mobile = null;
      loadRight(rightRun);
    }
  });
  async function open(targetId) {
    const list = peers();
    if (!list.length) { say('Needs at least 2 aligned runs on this floor to compare dates.'); return; }
    if (!initGl()) { say('WebGL2 unavailable for split view.'); return; }
    if (window.__cloud && window.__cloud.on) window.__cloud.show(false);
    if (window.__bim && window.__bim.view && window.__bim.view.on) window.__bim.setOn(false);
    on = true; mode = 'split'; revealPos = 50; locked = true; daz = dpitch = dfov = 0; lastLeftF = -1; stopCoast();
    setRevealPos(50);
    document.body.classList.add('date-split');
    document.body.classList.remove('date-reveal');
    lockBtn.classList.remove('hidden');
    handle.classList.add('hidden');
    for (const e of [cv, div, bClose, tagL, bar]) e.classList.remove('hidden');
    const { here, aligned } = runs(), curIdx = aligned.findIndex(r => r.id === here.id);
    const pick = (targetId && list.find(r => r.id === targetId)) || (rightRun && list.find(r => r.id === rightRun.id))
      || (curIdx > 0 && list.find(r => r.id === aligned[curIdx - 1].id)) || list[list.length - 1];
    V.draw(); V.drawMap(); if (V.hooks.resize) V.hooks.resize();
    if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
    await loadRight(pick);
  }
  function close() {
    if (!on) return;
    stopCoast();
    on = false; mode = 'split'; cancelStill(); vid.pause();
    if (V.pv.playbackRate !== V.speed) V.pv.playbackRate = V.speed;
    if (window.R360Video.saver) { vid.removeAttribute('src'); vid.load(); }
    document.body.classList.remove('date-split', 'date-reveal');
    for (const e of [cv, div, bClose, tagL, notice, bar]) e.classList.add('hidden');
    V.draw(); V.drawMap(); if (V.hooks.resize) V.hooks.resize();
    if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
  }

  // Right-pane pointer & wheel interaction (same direction, inertia, pinch & 1.08× zoom as main 360)
  let drag = null;
  const dsPtrs = new Map();
  V.cv.addEventListener('pointerdown', stopCoast);
  cv.addEventListener('pointerdown', ev => {
    stopCoast();
    dsPtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    try { cv.setPointerCapture(ev.pointerId); } catch { }
    if (dsPtrs.size === 1) {
      drag = { x: ev.clientX, y: ev.clientY, moved: 0, t: performance.now(), btn: ev.button };
    } else {
      const [a, b] = [...dsPtrs.values()];
      drag = { pinch: Math.hypot(a.x - b.x, a.y - b.y), fov: locked ? V.st.fov : clamp(V.st.fov + dfov, 30, 120), moved: 99 };
    }
  });
  cv.addEventListener('pointermove', ev => {
    const p = dsPtrs.get(ev.pointerId);
    if (!p || !drag) return;
    const dx = ev.clientX - p.x, dy = ev.clientY - p.y; p.x = ev.clientX; p.y = ev.clientY;
    if (drag.pinch) {
      if (dsPtrs.size < 2) return;
      const [a, b] = [...dsPtrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      const next = clamp(drag.fov * drag.pinch / Math.max(10, d), 30, 120);
      if (locked) { V.st.fov = next; V.st.dirty = true; V.updateHud(); }
      else dfov = next - V.st.fov;
      dirty = true; return;
    }
    drag.moved += Math.abs(dx) + Math.abs(dy);
    const k = (locked ? V.st.fov : clamp(V.st.fov + dfov, 30, 120)) / (cv.clientWidth || 1);
    const dAz = dx * k, dPitch = dy * k;
    const now = performance.now(), dt = Math.max(4, Math.min(40, now - (drag.t || now)));
    drag.t = now;
    vel.az = vel.az * 0.45 + (dAz / dt) * 0.55;
    vel.pitch = vel.pitch * 0.45 + (dPitch / dt) * 0.55;
    if (locked) {
      V.lookAz(V.viewMapHeading() + dAz);
      V.st.pitch = clamp(V.st.pitch + dPitch, -85, 85);
      V.updateHud();
    } else {
      daz = V.wrap180(daz + dAz);
      dpitch = clamp(dpitch + dPitch, -85 - V.st.pitch, 85 - V.st.pitch);
    }
    dirty = true;
  });
  const endDrag = ev => {
    if (!dsPtrs.delete(ev.pointerId)) return;
    const d = drag;
    if (dsPtrs.size) { if (d && d.pinch) drag = { pinch: 0, moved: 99 }; stopCoast(); return; }
    drag = null;
    if (ev.type !== 'pointerup' || !d) { stopCoast(); return; }
    const minMove = ev.pointerType === 'mouse' ? 4 : 10;
    if (d.moved >= minMove) {
      if (d.pinch || performance.now() - (d.t || 0) > 75) stopCoast();
      else { vel.az = clamp(vel.az, -0.35, 0.35); vel.pitch = clamp(vel.pitch, -0.25, 0.25); }
      return;
    }
    stopCoast();
    if (d.btn === 0) V.togglePlay();
  };
  cv.addEventListener('pointerup', endDrag); cv.addEventListener('pointercancel', endDrag);
  cv.addEventListener('wheel', ev => {
    ev.preventDefault();
    stopCoast();
    const factor = ev.deltaY > 0 ? 1.08 : 1 / 1.08;
    if (locked) V.zoom(factor);
    else {
      const cur = clamp(V.st.fov + dfov, 30, 120);
      dfov = clamp(cur * factor, 30, 120) - V.st.fov;
      dirty = true;
    }
  }, { passive: false });

  window.bindReveal(div, handle, {
    min: 5, max: 95, width: () => innerWidth, value: () => revealPos, set: setRevealPos, stop: stopCoast,
  });

  bReveal.onclick = () => { setMode(mode === 'reveal' ? 'split' : 'reveal'); bReveal.blur(); };
  lockBtn.onclick = () => { stopCoast(); locked = !locked; if (locked) { daz = dpitch = dfov = 0; } paintBar(); dirty = true; lockBtn.blur(); };
  sel.onchange = () => { const r = peers().find(q => q.id === sel.value); if (r) loadRight(r); sel.blur(); };
  bPrev.onclick = () => { const list = peers(), i = list.findIndex(r => r.id === rightRun?.id); if (i > 0) loadRight(list[i - 1]); bPrev.blur(); };
  bNext.onclick = () => { const list = peers(), i = list.findIndex(r => r.id === rightRun?.id); if (i >= 0 && i < list.length - 1) loadRight(list[i + 1]); bNext.blur(); };
  bOpen.onclick = () => { if (rightRun) goRun(rightRun); };
  bClose.onclick = close;

  const prevAfterDraw = V.hooks.afterDraw;
  V.hooks.afterDraw = () => { if (prevAfterDraw) prevAfterDraw(); if (on) { syncFrame(false); dirty = true; } };
  V.pv.addEventListener('play', () => { if (on) syncFrame(true); });
  V.pv.addEventListener('pause', () => { if (on) syncFrame(true); });
  window.addEventListener('resize', () => { if (on) dirty = true; });

  return {
    open, close, setMode, setRevealPos,
    get on() { return on; },
    get mode() { return mode; },
    get reveal() { return revealPos; },
    get available() { return peers().length > 0; },
    get run() { return rightRun; },
    get locked() { return locked; },
    get frame() { return rf; },
  };
};
})();
