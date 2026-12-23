// floorplan.js - owns the floor plan: its picture, zoom, pan and rotation (mv), hover, clicks and saved size.
// It also folds the plan's and the robot camera's panels.
'use strict';
if (openFailed) throw new Error(openFailed);   // the page already says why

// ---------------- floor plan ----------------
const mapCv = $('map'), mctx = mapCv.getContext('2d');
const MP = T.map; let mapImg = null, crop = null, mScale = 1, occRaw = null;   // occRaw: grid values (0 wall, 254 free, 205 unknown)
let bx0 = 1e9, by0 = 1e9, bx1 = -1e9, by1 = -1e9;
for (let i = 0; i < N; i++) { bx0 = Math.min(bx0, fx(i)); bx1 = Math.max(bx1, fx(i)); by0 = Math.min(by0, fy(i)); by1 = Math.max(by1, fy(i)); }
const gx = x => (x - MP.origin[0]) / MP.res, gy = y => MP.h - (y - MP.origin[1]) / MP.res;  // grid px
{
  const pad = 3 / MP.res;
  crop = { x0: Math.max(0, gx(bx0) - pad), x1: Math.min(MP.w, gx(bx1) + pad), y0: Math.max(0, gy(by1) - pad), y1: Math.min(MP.h, gy(by0) + pad) };
  const img = new Image(); img.src = MP.png;
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = MP.w; c.height = MP.h; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, MP.w, MP.h); const p = d.data;
    occRaw = new Uint8Array(MP.w * MP.h);
    const wx = new Int32Array(MP.w), wy = new Int32Array(MP.h);
    let wTotal = 0, mx0 = MP.w, my0 = MP.h, mx1 = -1, my1 = -1;
    for (let k = 0; k < occRaw.length; k++) {
      const v = p[4 * k]; occRaw[k] = v;
      let r, g, b, a = 255;
      if (v >= 250) { r = 44; g = 50; b = 62; }            // free
      else if (v <= 100) { r = 220; g = 226; b = 236; }    // occupied
      else { r = 0; g = 0; b = 0; a = 0; }                  // unknown
      p[4 * k] = r; p[4 * k + 1] = g; p[4 * k + 2] = b; p[4 * k + 3] = a;
      if (a) {
        const px = k % MP.w, py = (k - px) / MP.w;
        if (px < mx0) mx0 = px; if (px > mx1) mx1 = px;
        if (py < my0) my0 = py; if (py > my1) my1 = py;
        if (v <= 100) { wx[px]++; wy[py]++; wTotal++; }
      }
    }
    // Fit the mapped building core (trimming 4% outer wall outliers / stray lidar window rays when walls exist), unioned with this run's route
    const trimSpan = (hist, total) => {
      let s = 0, lo = 0, hi = hist.length - 1;
      for (let i = 0; i < hist.length; i++) { s += hist[i]; if (s >= total * 0.04) { lo = i; break; } }
      s = 0;
      for (let i = hist.length - 1; i >= 0; i--) { s += hist[i]; if (s >= total * 0.04) { hi = i; break; } }
      return [lo, hi];
    };
    if (wTotal >= 40) {
      const [x0, x1] = trimSpan(wx, wTotal), [y0, y1] = trimSpan(wy, wTotal);
      mx0 = x0; mx1 = x1; my0 = y0; my1 = y1;
    }
    if (mx1 >= mx0 && my1 >= my0) {
      const mPad = Math.max(4, Math.round(2 / MP.res));
      crop = {
        x0: Math.max(0, Math.min(mx0, gx(bx0)) - mPad),
        x1: Math.min(MP.w, Math.max(mx1 + 1, gx(bx1)) + mPad),
        y0: Math.max(0, Math.min(my0, gy(by1)) - mPad),
        y1: Math.min(MP.h, Math.max(my1 + 1, gy(by0)) + mPad),
      };
    }
    x.putImageData(d, 0, 0); mapImg = c; restoreMapView(); sizeMap(); applyPendingMapCenter(); drawMap(); updateMapBtns();
  };
}
// zoom, pan and rotation: mv.z (1 = default building view), mv.rot (0/90/180/270 deg CW), "big" enlarges, "custom" is user-dragged size
const LS_MAP_VIEW = 'robot360.mapView:' + [MP.w, MP.h, MP.res, MP.origin[0], MP.origin[1]].join(',');
const mv = { z: 1, ox: 0, oy: 0, rot: 0, big: false, follow: true, custom: null };   // follow: keep the robot in view while zoomed in (off after a pan by hand)
let mapW = 260, mapH = 260, viewX0 = 0, viewY0 = 0, pendingMapCenter = null, saveMapT = 0;
function mapMinW() {
  const hdr = $('mapPanel').querySelector('.hdr'); if (!hdr) return 0;
  const titleEl = hdr.querySelector('.mapTitle'), btnsEl = hdr.querySelector('.mapBtns');
  const phone = document.body.classList.contains('phone');
  const w = Math.ceil((titleEl ? titleEl.scrollWidth : 0) + (btnsEl ? btnsEl.scrollWidth : 0) + (phone ? 18 : 28));
  return phone ? Math.min(Math.max(120, innerWidth - 16), w) : w;
}
function mapBox() {   // room for the plan: normal (top right), dragged custom size, or enlarged
  const small = innerWidth < 900, W = innerWidth, H = innerHeight;
  const minW = Math.max(Math.min(W, H) < 520 ? 120 : 160, mapMinW());
  if (Math.min(W, H) < 520) return mv.big ? { w: W - 16, h: H * (H > W ? 0.62 : 0.74) } : H > W ? { w: Math.max(minW, Math.round(W * 0.44)), h: Math.round(H * 0.26) } : { w: Math.max(minW, Math.round(W * 0.28)), h: Math.round(H * 0.38) };   // phones (mobile.js)
  if (mv.custom && !mv.big) {
    const maxW = Math.max(minW, W - 24), maxH = Math.max(120, H - barH() - 56);
    return { w: Math.max(minW, Math.min(maxW, mv.custom.w)), h: Math.max(120, Math.min(maxH, mv.custom.h)) };
  }
  return mv.big ? { w: Math.min(innerWidth * (small ? 0.92 : 0.5), 760), h: innerHeight * (small ? 0.6 : 0.72) } : { w: Math.max(minW, small ? Math.min(220, innerWidth * 0.34) : 260), h: innerHeight * (small ? 0.38 : 0.5) };
}
function sizeMap() {
  const cw = crop.x1 - crop.x0, ch = crop.y1 - crop.y0, box = mapBox(), minW = mapMinW();
  const rot90 = ((mv.rot || 0) % 180) !== 0;
  const ew = rot90 ? ch : cw, eh = rot90 ? cw : ch;
  const targetW = Math.max(box.w, minW);
  mScale = Math.min(targetW / ew, box.h / eh);
  if (mv.custom && !mv.big && !document.body.classList.contains('phone')) {
    mapW = Math.round(targetW);
    mapH = Math.round(box.h);
  } else {
    mapW = Math.round(Math.max(ew * mScale, minW));
    mapH = Math.round(eh * mScale);
  }
  // Centre the map crop inside (mapW x mapH) with uniform scale mScale so the map never stretches and never leaves a blank strip
  viewX0 = crop.x0 - (mapW / mScale - cw) / 2;
  viewY0 = crop.y0 - (mapH / mScale - ch) / 2;
  const dpr = window.devicePixelRatio || 1;
  mapCv.style.width = mapW + 'px'; mapCv.style.height = mapH + 'px';
  mapCv.width = Math.round(mapW * dpr); mapCv.height = Math.round(mapH * dpr);
  mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  clampPan();
}
const msx = x => (gx(x) - viewX0) * mScale * mv.z + mv.ox, msy = y => (gy(y) - viewY0) * mScale * mv.z + mv.oy;
function screenToMapPx(px, py) {
  const a = -(mv.rot || 0) * D2R;
  if (!a) return [px, py];
  const cx = mapW / 2, cy = mapH / 2, dx = px - cx, dy = py - cy, c = Math.cos(a), s = Math.sin(a);
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}
function mapPxToScreen(px, py) {
  const a = (mv.rot || 0) * D2R;
  if (!a) return [px, py];
  const cx = mapW / 2, cy = mapH / 2, dx = px - cx, dy = py - cy, c = Math.cos(a), s = Math.sin(a);
  return [cx + dx * c - dy * s, cy + dx * s + dy * c];
}
const unrotToWorld = (ux, uy) => ({ x: ((ux - mv.ox) / (mScale * mv.z) + viewX0) * MP.res + MP.origin[0], y: (MP.h - ((uy - mv.oy) / (mScale * mv.z) + viewY0)) * MP.res + MP.origin[1] });
const mapToWorld = (px, py) => { const [ux, uy] = screenToMapPx(px, py); return unrotToWorld(ux, uy); };
function clampPan() {   // keep at least a third of the plan in the panel
  const W = mapW, H = mapH;
  if (mv.z <= 1) { mv.z = 1; mv.ox = 0; mv.oy = 0; return; }
  mv.ox = Math.min(W * 0.66, Math.max(W * 0.34 - W * mv.z, mv.ox)); mv.oy = Math.min(H * 0.66, Math.max(H * 0.34 - H * mv.z, mv.oy));
}
function saveMapView(immediate = false) {
  const write = () => {
    try {
      const c = mapToWorld(mapW / 2, mapH / 2);
      const data = { z: +mv.z.toFixed(4), cx: +c.x.toFixed(3), cy: +c.y.toFixed(3), rot: ((mv.rot || 0) % 360 + 360) % 360, follow: !!mv.follow, big: !!mv.big, custom: mv.custom ? { w: mv.custom.w, h: mv.custom.h } : null };
      localStorage.setItem(LS_MAP_VIEW, JSON.stringify(data));
    } catch { }
  };
  clearTimeout(saveMapT);
  if (immediate) write(); else saveMapT = setTimeout(write, 150);
}
function restoreMapView() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_MAP_VIEW) || 'null');
    if (s && typeof s === 'object') {
      if (Number.isFinite(s.rot)) mv.rot = ((Math.round(s.rot / 90) * 90) % 360 + 360) % 360;
      if (typeof s.big === 'boolean') mv.big = s.big;
      if (s.custom && Number.isFinite(s.custom.w) && Number.isFinite(s.custom.h)) mv.custom = { w: s.custom.w, h: s.custom.h };
      if (Number.isFinite(s.z) && s.z >= 1 && s.z <= 16) mv.z = s.z;
      if (typeof s.follow === 'boolean') mv.follow = s.follow;
      if (mv.z > 1 && Number.isFinite(s.cx) && Number.isFinite(s.cy)) pendingMapCenter = { cx: s.cx, cy: s.cy };
      return;
    }
    const leg = JSON.parse(localStorage.getItem('robot360.mapSize') || 'null');
    if (leg && Number.isFinite(leg.w) && Number.isFinite(leg.h)) mv.custom = { w: leg.w, h: leg.h };
  } catch { }
}
function applyPendingMapCenter() {
  if (!pendingMapCenter) return;
  const { cx, cy } = pendingMapCenter; pendingMapCenter = null;
  if (mv.z > 1) {
    mv.ox = mapW / 2 - (gx(cx) - viewX0) * mScale * mv.z;
    mv.oy = mapH / 2 - (gy(cy) - viewY0) * mScale * mv.z;
    clampPan();
  }
}
function zoomMap(k, px, py) {   // zoom by k around a screen point of the panel (CSS px); default: the robot
  let ux, uy;
  if (px === undefined) { ux = msx(fx(st.frame)); uy = msy(fy(st.frame)); }
  else [ux, uy] = screenToMapPx(px, py);
  const z = Math.max(1, Math.min(16, mv.z * k)); if (z === mv.z) return;
  mv.ox = ux - (ux - mv.ox) * z / mv.z; mv.oy = uy - (uy - mv.oy) * z / mv.z; mv.z = z; clampPan(); drawMap(); updateMapBtns(); saveMapView();
}
function rotateMap(deg = 90) {
  const c = mv.z > 1 ? mapToWorld(mapW / 2, mapH / 2) : null;
  mv.rot = ((mv.rot || 0) + deg % 360 + 360) % 360;
  sizeMap();
  if (c && mv.z > 1) {
    mv.ox = mapW / 2 - (gx(c.x) - viewX0) * mScale * mv.z;
    mv.oy = mapH / 2 - (gy(c.y) - viewY0) * mScale * mv.z;
    clampPan();
  }
  drawMap(); updateMapBtns(); saveMapView(true);
  if (hooks.resize) hooks.resize();
}
function resetMap() { mv.z = 1; mv.ox = 0; mv.oy = 0; mv.rot = 0; mv.follow = true; sizeMap(); drawMap(); updateMapBtns(); saveMapView(true); if (hooks.resize) hooks.resize(); }
function enlargeMap(on = !mv.big) { const r = mv.z, c = r > 1 ? mapToWorld(mapW / 2, mapH / 2) : null; mv.big = on; sizeMap(); mv.z = r; mv.ox = mv.oy = 0; if (c && mv.z > 1) { mv.ox = mapW / 2 - (gx(c.x) - viewX0) * mScale * mv.z; mv.oy = mapH / 2 - (gy(c.y) - viewY0) * mScale * mv.z; clampPan(); } drawMap(); updateMapBtns(); saveMapView(true); if (hooks.resize) hooks.resize(); }
function updateMapBtns() {
  const b = $('mapBig'); if (b) { b.classList.toggle('on', mv.big); b.title = mv.big ? 'Make the plan small again' : 'Enlarge the plan'; }
  const rot = $('mapRot'); if (rot) { rot.classList.toggle('on', !!(mv.rot % 360)); rot.title = mv.rot ? `Rotate floor plan 90° clockwise (currently ${mv.rot}°)` : 'Rotate floor plan 90° clockwise'; }
  const r = $('mapReset'); if (r) r.disabled = mv.z <= 1 && !(mv.rot % 360);
}
// While zoomed in, follow the robot when it walks off the visible part. A pan by hand stops that (the plan
// snapped back to the robot as soon as it was let go), until the plan is reset (⟲), zoomed all the way out, or the
// robot is sent somewhere else (a click on the path, the timeline).
function keepRobotInView() {
  if (mv.z <= 1) mv.follow = true;
  if (mv.z <= 1 || !mv.follow || mapPtrs.size || mapDrag) return;
  const [sx, sy] = mapPxToScreen(msx(fx(st.frame)), msy(fy(st.frame)));
  const W = mapCv.clientWidth, H = mapCv.clientHeight, m = 24;
  if (sx < m || sy < m || sx > W - m || sy > H - m) {
    const dx = W / 2 - sx, dy = H / 2 - sy, a = -(mv.rot || 0) * D2R, c = Math.cos(a), s = Math.sin(a);
    mv.ox += dx * c - dy * s; mv.oy += dx * s + dy * c; clampPan();
  }
}
let mapHover = -1;
// Keep the three static layers separate so dynamic overlays retain their order.
// The cached bitmap includes the current transform (rotation and device scale).
const routeLayer = {}, dotsLayer = {}, ticksLayer = {}, walkedLayer = {}, walkedTo = {};
function staticLayer(ctx, layer, key, paint) {
  const { width, height } = ctx.canvas;
  if (N < 900 || !width || !height || width * height > 4000000) {
    layer.canvas = null; paint(ctx); return;
  }
  const matrix = ctx.getTransform();
  const signature = [width, height, matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f, ...key].join(',');
  if (!layer.canvas || layer.key !== signature) {
    const c = layer.canvas ||= document.createElement('canvas');
    if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
    const off = c.getContext('2d');
    off.resetTransform(); off.clearRect(0, 0, width, height);
    off.setTransform(matrix); paint(off);
    layer.key = signature;
  }
  ctx.save(); ctx.resetTransform(); ctx.drawImage(layer.canvas, 0, 0); ctx.restore();
}
function drawMap() {
  if (!mapImg || !st.mapOn || st.mapFold) return;
  const W = mapCv.width, H = mapCv.height;
  mctx.save(); mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.fillStyle = '#12151b'; mctx.fillRect(0, 0, W, H); mctx.restore();
  mctx.imageSmoothingEnabled = false;
  keepRobotInView();
  mctx.save();
  if (mv.rot) { mctx.translate(mapW / 2, mapH / 2); mctx.rotate(mv.rot * D2R); mctx.translate(-mapW / 2, -mapH / 2); }
  const S = mScale * mv.z; mctx.drawImage(mapImg, mv.ox - viewX0 * S, mv.oy - viewY0 * S, MP.w * S, MP.h * S);
  if (hooks.beforePath) hooks.beforePath(mctx);
  const cur = st.frame;
  const key = [S, viewX0, viewY0, mv.ox, mv.oy];
  function path(ctx, end, color, width, start = 0) {
    ctx.beginPath();
    for (let i = start; i <= end; i += 3) {
      const x = msx(fx(i)), y = msy(fy(i));
      if (i === start) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
  }
  staticLayer(mctx, routeLayer, key, ctx => path(ctx, N - 1, 'rgba(255,179,71,.35)', 2));
  // Walked so far. On a long route the finished part is kept and only the last stretch is drawn for each picture. Both are
  // painted solid and blended together once, so that crossing an earlier pass does not get brighter.
  const kept = cur - cur % 600, last = cur - cur % 3;
  if (kept) {
    mctx.save(); mctx.globalAlpha = 0.95;
    staticLayer(mctx, walkedTo, [...key, last], ctx => {
      if (!ctx.canvas.isConnected) staticLayer(ctx, walkedLayer, [...key, kept], base => path(base, kept, 'rgb(255,179,71)', 2.5));
      path(ctx, last, 'rgb(255,179,71)', 2.5, ctx.canvas.isConnected ? 0 : kept - 30);   // a little overlap keeps the corner where they meet round
    });
    mctx.restore(); mctx.lineJoin = 'round';   // the robot below is drawn with round corners too
  } else path(mctx, cur, 'rgba(255,179,71,.95)', 2.5);
  staticLayer(mctx, dotsLayer, key, ctx => {
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    for (const k of kfs) { ctx.beginPath(); ctx.arc(msx(k.x), msy(k.y), 1.6, 0, 7); ctx.fill(); }
  });
  // view cone
  const X = msx(fx(cur)), Y = msy(fy(cur)), vh = viewMapHeading(cur) * D2R, half = st.fov * D2R / 2, Lc = Math.max(28, Math.min(90, 2.6 / MP.res * mScale * mv.z));
  const g = mctx.createRadialGradient(X, Y, 0, X, Y, Lc); g.addColorStop(0, 'rgba(79,179,255,.55)'); g.addColorStop(1, 'rgba(79,179,255,0)');
  mctx.beginPath(); mctx.moveTo(X, Y); mctx.arc(X, Y, Lc, -vh - half, -vh + half); mctx.closePath(); mctx.fillStyle = g; mctx.fill();
  // robot
  const hh = fh(cur) * D2R, s = 7;
  mctx.save(); mctx.translate(X, Y); mctx.rotate(-hh);
  mctx.beginPath(); mctx.moveTo(s * 1.4, 0); mctx.lineTo(-s, s * 0.85); mctx.lineTo(-s * 0.5, 0); mctx.lineTo(-s, -s * 0.85); mctx.closePath();
  mctx.fillStyle = '#4fb3ff'; mctx.strokeStyle = '#001522'; mctx.lineWidth = 1.5; mctx.fill(); mctx.stroke(); mctx.restore();
  if (mapHover >= 0) {   // the hovered moment: a dot and the view it would show (the picture sits beside the plan)
    const hx = msx(fx(mapHover)), hy = msy(fy(mapHover)), hv = viewMapHeading(mapHover) * D2R;
    mctx.beginPath(); mctx.moveTo(hx, hy); mctx.arc(hx, hy, Lc * 0.8, -hv - half, -hv + half); mctx.closePath();
    mctx.fillStyle = 'rgba(255,255,255,.28)'; mctx.fill(); mctx.strokeStyle = 'rgba(255,255,255,.7)'; mctx.lineWidth = 1; mctx.stroke();
    mctx.beginPath(); mctx.arc(hx, hy, 5, 0, 7); mctx.fillStyle = '#fff'; mctx.fill(); mctx.strokeStyle = '#001522'; mctx.lineWidth = 1.5; mctx.stroke();
  }
  if (hooks.afterMap) hooks.afterMap(mctx);
  mctx.restore();
  // scale bar (always upright in bottom-left)
  const sm = [1, 2, 5, 10, 20].find(m => m / MP.res * mScale * mv.z >= 30) || 50, sb = sm / MP.res * mScale * mv.z, sx = 10, sy = mapH - 10;
  mctx.save(); mctx.shadowColor = 'rgba(0,0,0,.9)'; mctx.shadowBlur = 4;
  mctx.strokeStyle = '#fff'; mctx.lineWidth = 2; mctx.beginPath(); mctx.moveTo(sx, sy - 4); mctx.lineTo(sx, sy); mctx.lineTo(sx + sb, sy); mctx.lineTo(sx + sb, sy - 4); mctx.stroke();
  mctx.fillStyle = '#fff'; mctx.font = '11px Segoe UI'; mctx.fillText(sm + ' m', sx + sb + 5, sy);
  mctx.restore();
}
// One-metre cells limit pointer work to the local route. Reuse distances and
// sort by time so pass grouping and equal-distance ties match a linear scan.
const cells = new Map(), distances = new Float32Array(N);
function nearbyFrames(x, y, radius) {
  if (!cells.size) {
    for (let i = 0; i < N; i++) {
      const key = Math.floor(fx(i)) + ',' + Math.floor(fy(i));
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(i);
    }
  }
  const frames = [];
  const add = i => {
    const d = Math.fround(Math.hypot(fx(i) - x, fy(i) - y));
    if (d <= radius) { frames.push(i); distances[i] = d; }
  };
  if (radius > 5) {
    for (let i = 0; i < N; i++) add(i);
  } else {
    const reach = Math.ceil(radius + 1e-6);
    for (let dx = -reach; dx <= reach; dx++) for (let dy = -reach; dy <= reach; dy++) {
      const list = cells.get((Math.floor(x) + dx) + ',' + (Math.floor(y) + dy));
      if (list) for (const i of list) add(i);
    }
    frames.sort((a, b) => a - b);
  }
  let min = Infinity;
  for (const i of frames) min = Math.min(min, distances[i]);
  return { frames, d: distances, min };
}
function pickPath(ev) {
  const r = mapCv.getBoundingClientRect(), { x: mx, y: my } = mapToWorld(ev.clientX - r.left, ev.clientY - r.top);
  const max = Math.min(1.2, Math.max(0.4, 24 / (mScale * mv.z) * MP.res));
  const { frames, d, min: d0 } = nearbyFrames(mx, my, max + 0.25);
  if (d0 > max) return -1;
  let best = -1, bt = 1e9;   // the path passes some places twice: prefer the pass closest in time to now
  for (const i of frames) if (d[i] <= d0 + 0.25) { const dt = Math.abs(i - st.frame); if (dt < bt) { bt = dt; best = i; } }
  return best;
}
// hover: a note pin's tip (with its picture) or the moment on the path (with a preview picture, tools.js)
const mapTip = $('mapTip');
function showMapTip(ev, tip) {
  if (!tip) { mapTip.style.display = 'none'; return; }
  if (typeof tip === 'string') tip = { text: tip };
  mapTip.innerHTML = ''; mapTip.style.display = 'block';
  if (tip.img) { const im = document.createElement('img'); im.src = tip.img; im.alt = ''; mapTip.append(im); }
  if (tip.canvas) mapTip.append(tip.canvas);
  const t = document.createElement('div'); t.textContent = tip.text; mapTip.append(t);
  // docked beside the plan, never over it: left of the panel (at the cursor's height), else under it, else top left
  const w = mapTip.offsetWidth, h = mapTip.offsetHeight, r = $('mapPanel').getBoundingClientRect(), bottom = innerHeight - barH() - 8;
  let x, y;
  if (r.left - w - 10 >= 8) { x = r.left - w - 10; y = Math.max(r.top, Math.min(bottom - h, ev.clientY - h / 2)); }
  else if (bottom - r.bottom >= h + 8) { x = Math.max(8, r.right - w); y = r.bottom + 8; }
  else { x = 8; y = 8; }
  mapTip.style.left = x + 'px'; mapTip.style.top = Math.max(8, y) + 'px';
}
function mapHoverAt(ev) {
  const grabTip = hooks.mapGrab ? hooks.mapGrab(ev, true) : null;   // something on the plan that can be dragged (measure.js: a measurement's end or middle)
  if (grabTip) { mapHover = -1; mapCv.style.cursor = 'move'; showMapTip(ev, grabTip); drawMap(); return; }
  const noteTip = hooks.mapTip ? hooks.mapTip(ev) : null;
  const f = noteTip ? -1 : pickPath(ev); mapHover = f;
  mapCv.style.cursor = noteTip || f >= 0 ? 'pointer' : mv.z > 1 ? 'grab' : '';
  if (noteTip) showMapTip(ev, noteTip);
  else if (f < 0) showMapTip(ev, null);
  else showMapTip(ev, { text: `${fmt(f / FPS)} · keyframe ${kfs[nearestKf(f / FPS)].k}${hooks.roomAt ? hooks.roomAt(fx(f), fy(f), ' · ') : ''}`, canvas: hooks.pathPreview ? hooks.pathPreview(f) : null });
  drawMap();
}
// pointers on the plan: click jumps, drag pans (when zoomed in), wheel / pinch zooms;
// hooks.mapGrab(ev) can take a press instead (it returns { move(ev), end(ev, done) }: measure.js drags a measurement's end or middle)
const mapPtrs = new Map(); let mapGesture = null, mapDrag = null;
mapCv.addEventListener('pointerdown', ev => {
  if (mapDrag) return;
  if (!mapPtrs.size && hooks.mapGrab) {
    const d = hooks.mapGrab(ev, false);
    if (d) { mapDrag = { id: ev.pointerId, ...d }; try { mapCv.setPointerCapture(ev.pointerId); } catch { } showMapTip(ev, null); mapCv.style.cursor = 'grabbing'; return; }
  }
  mapPtrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY }); try { mapCv.setPointerCapture(ev.pointerId); } catch { }
  if (mapPtrs.size === 1) mapGesture = { moved: 0, x: ev.clientX, y: ev.clientY };
  else { const [a, b] = [...mapPtrs.values()]; mapGesture = { pinch: Math.hypot(a.x - b.x, a.y - b.y), moved: 99 }; }
});
mapCv.addEventListener('pointermove', ev => {
  if (mapDrag) { if (ev.pointerId === mapDrag.id) mapDrag.move(ev); return; }
  const p = mapPtrs.get(ev.pointerId);
  if (!p) { if (ev.pointerType === 'mouse') mapHoverAt(ev); return; }
  const dx = ev.clientX - p.x, dy = ev.clientY - p.y; p.x = ev.clientX; p.y = ev.clientY;
  if (mapPtrs.size >= 2 && mapGesture && mapGesture.pinch) {
    const [a, b] = [...mapPtrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = mapCv.getBoundingClientRect();
    zoomMap(d / mapGesture.pinch, (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top); mapGesture.pinch = d; return;
  }
  if (!mapGesture) return;
  mapGesture.moved += Math.abs(dx) + Math.abs(dy);
  if (mapGesture.moved > 5 && mv.z > 1) {
    const a = -(mv.rot || 0) * D2R, c = Math.cos(a), s = Math.sin(a);
    mv.follow = false; mv.ox += dx * c - dy * s; mv.oy += dx * s + dy * c; clampPan(); mapCv.style.cursor = 'grabbing'; showMapTip(ev, null); drawMap();
  }
});
const mapUp = ev => {
  if (mapDrag && ev.pointerId === mapDrag.id) { const d = mapDrag; mapDrag = null; mapCv.style.cursor = ''; d.end(ev, ev.type === 'pointerup'); return; }
  const g = mapGesture; mapPtrs.delete(ev.pointerId);
  if (!mapPtrs.size) mapGesture = null;
  if (g && g.moved > 5 && mv.z > 1) { saveMapView(true); return; }
  if (ev.type !== 'pointerup' || !g || g.moved > 5 || mapPtrs.size) return;
  if (hooks.mapClick && hooks.mapClick(ev)) return;
  const f = pickPath(ev); if (f >= 0) { pv.pause(); mv.follow = true; seekFrame(f); if (ev.pointerType !== 'mouse') showMapTip(ev, null); }
};
mapCv.addEventListener('pointerup', mapUp); mapCv.addEventListener('pointercancel', mapUp);
mapCv.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse' && !mapPtrs.size && !mapDrag) { mapHover = -1; showMapTip(ev, null); drawMap(); } });
mapCv.addEventListener('wheel', ev => { ev.preventDefault(); const r = mapCv.getBoundingClientRect(); zoomMap(ev.deltaY > 0 ? 1 / 1.2 : 1.2, ev.clientX - r.left, ev.clientY - r.top); }, { passive: false });
mapCv.addEventListener('dblclick', ev => { if (hooks.mapDblClick && hooks.mapDblClick(ev)) return; });
const LS_PANEL_FOLD = 'robot360.panelFold';
function savePanelFold() { try { localStorage.setItem(LS_PANEL_FOLD, JSON.stringify({ map: st.mapFold, cam: st.camFold })); } catch { } }
function foldMap(on = !st.mapFold, persist = true) {
  st.mapFold = !!on;
  $('mapPanel').classList.toggle('folded', st.mapFold);
  const b = $('mapMin');
  if (b) { b.textContent = st.mapFold ? '▾' : '−'; b.title = st.mapFold ? 'Expand floor plan' : 'Minimize floor plan to bar'; b.setAttribute('aria-expanded', String(!st.mapFold)); }
  if (persist) savePanelFold();
  if (!st.mapFold && crop) { sizeMap(); drawMap(); }
  if (hooks.resize) hooks.resize();
}
function foldCam(on = !st.camFold, persist = true) {
  st.camFold = !!on;
  $('camPanel').classList.toggle('folded', st.camFold);
  const b = $('camMin');
  if (b) { b.textContent = st.camFold ? '▴' : '−'; b.title = st.camFold ? "Expand robot's camera" : "Minimize robot's camera to bar"; b.setAttribute('aria-expanded', String(!st.camFold)); }
  if (persist) savePanelFold();
  if (st.camFold) CAMS.forEach(c => c.el.pause()); else syncCtrl();
  if (hooks.resize) hooks.resize();
}
$('mapRot').onclick = () => rotateMap(90); $('mapReset').onclick = resetMap; $('mapBig').onclick = () => enlargeMap();
$('mapMin').onclick = ev => { ev.stopPropagation(); foldMap(); $('mapMin').blur(); };
$('camMin').onclick = ev => { ev.stopPropagation(); foldCam(); $('camMin').blur(); };
$('mapPanel').querySelector('.hdr').addEventListener('click', ev => { if (st.mapFold && !ev.target.closest('select, option, button')) foldMap(false); });
$('camPanel').querySelector('.hdr').addEventListener('click', ev => { if (st.camFold && !ev.target.closest('button')) foldCam(false); });
try {
  const pf = JSON.parse(localStorage.getItem(LS_PANEL_FOLD) || 'null');
  if (pf && typeof pf === 'object') { if (pf.map) foldMap(true, false); if (pf.cam) foldCam(true, false); }
} catch { }
updateMapBtns();
