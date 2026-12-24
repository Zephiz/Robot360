// tapecheck.js - the tape check (): the ruler's lengths against a tape measure or laser meter on site.
//  1. Measure things that are easy to tape (door widths, wall to wall, a table, floor to ceiling) and name them.
//  2. "Tape sheet" prints each one with a picture of it on the 360 view, its viewer length and a blank for the tape.
//  3. Type the tape lengths into the table here (Notes > Measured > ⋯ > Tape check). The viewer then shows, per measurement and
//     overall, how far it is off, and what would correct it:
//     - a scale: when every length is off by the same share (the map itself a little too big or small), "Correct every
//       length" multiplies the ruler's lengths by the best fit (saved with the measurements; the ends do not move);
//     - the camera height: the clicks made on the 360 view are cast again from other heights, and the height that fits
//       the tape best is offered (it matters most for points on the floor and edges the lidar does not see).
//  "Report" prints the comparison. The tape lengths are saved with the measurements (tape_m in measurements.json) and
//  go into the CSV. Nothing here guesses a length: only what is typed is compared.
(() => {
'use strict';
const V = window.__viewer, MS = window.__measure, SC = window.__scene, TL = window.__tools, C = window.__cloud;
if (!V || !MS || !SC || !TL) return;
const { T, FPS, fmt, st, pv } = V;
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cm1 = m => `${(Math.round(Math.abs(m) * 1000) / 10).toFixed(1)} cm`;
const signed = m => `${m > 0.0005 ? '+' : m < -0.0005 ? '−' : '±'}${cm1(m)}`;
const pct = v => `${(Math.abs(v) * 100).toFixed(1)}%`;
const name = m => `#${m.num}${m.label ? ' ' + m.label : ''}`;
const MIN_SCALE = 3, MIN_HEIGHT = 2;    // tape lengths needed before a scale, or a camera height, is offered
const GAIN = 0.005;                     // m: a correction must bring the typical error down by at least this much

// ---------------- the numbers ----------------
// "2.49", "2,49", "2.49 m", "249 cm", "2490 mm" -> metres; '' -> null (no tape length); NaN if it cannot be read
function parseLen(s) {
  s = String(s || '').trim().toLowerCase().replace(',', '.'); if (!s) return null;
  const m = /^(\d+(?:\.\d+)?)\s*(mm|cm|m)?$/.exec(s); if (!m) return NaN;
  const v = +m[1] / ({ mm: 1000, cm: 100, m: 1 }[m[2] || 'm']);
  return v > 0.01 && v < 200 ? Math.round(v * 1000) / 1000 : NaN;
}
const raw = m => MS.rawParts(m.a, m.b).d;
const taped = () => MS.doc.items.filter(m => Number.isFinite(m.tape_m)).sort((a, b) => a.num - b.num);
const scaleNow = () => { const c = MS.doc.calib; return c && c.on && Number.isFinite(c.scale) ? c.scale : 1; };
const typical = (ms, len) => ms.reduce((s, m) => s + Math.abs(len(m) - m.tape_m), 0) / ms.length;
function stats(ms = taped()) {
  if (!ms.length) return null;
  const k = scaleNow(), off = m => raw(m) * k - m.tape_m;
  const worst = ms.reduce((w, m) => Math.abs(off(m)) > Math.abs(off(w)) ? m : w, ms[0]);
  const s = { n: ms.length, bias: ms.reduce((t, m) => t + off(m), 0) / ms.length, typ: typical(ms, m => raw(m) * k), worst, worstOff: off(worst),
    within: ms.filter(m => Math.abs(off(m)) <= MS.errOf(m) + 0.0005).length, rawTyp: typical(ms, raw) };
  if (ms.length >= MIN_SCALE) {   // least squares through 0: tape = scale * map length
    const sk = ms.reduce((t, m) => t + m.tape_m * raw(m), 0) / ms.reduce((t, m) => t + raw(m) ** 2, 0);
    s.scale = Math.round(sk * 10000) / 10000; s.scaledTyp = typical(ms, m => raw(m) * s.scale);
    s.scaleHelps = s.rawTyp - s.scaledTyp >= GAIN && s.scaledTyp <= 0.75 * s.rawTyp;
  }
  const by = {}; for (const m of ms) { const w = m.view === 'cloud' ? 'cloud' : '360'; (by[w] = by[w] || []).push(m); }
  s.by = Object.fromEntries(Object.entries(by).map(([w, l]) => [w, { n: l.length, typ: typical(l, m => raw(m) * k) }]));
  return s;
}

// ---------------- camera height: cast the 360 clicks again ----------------
const same = (p, q) => p && q && Math.abs(p[0] - q[0]) < 0.003 && Math.abs(p[1] - q[1]) < 0.003 && Math.abs(p[2] - q[2]) < 0.003;
const rayOf = (m, end) => m.rays && m.rays[end] && same(m.rays[end].p, (m.line || m)[end]) ? m.rays[end] : null;   // a moved end has no ray
const castable = m => !!(rayOf(m, 'a') || rayOf(m, 'b'));
// the measurement's ends with the camera at the height in force now (V.camDz), or null if a click hits nothing
function recast(m) {
  if (m.line) { const r = recast({ ...m, ...m.line, line: null, lock: null }); return r && MS.take({ ...m }, m.lock === 'level' ? 'across' : 'height', { ...m.line, ...r }); }
  const ra = rayOf(m, 'a'), rb = rayOf(m, 'b');
  let a = m.a;
  if (ra) { const h = MS.hitDir(ra.f, ra.dir); if (!h) return null; a = h.p; }
  let b = m.b;
  if (rb) {
    if (m.lock === 'vertical') { const v = MS.heightDir(rb.f, rb.dir, a); if (!v) return null; b = [a[0], a[1], Math.round(v.z * 1000) / 1000]; }
    else {
      const first = m.srcA === 'lidar' ? { p: a, src: 'lidar' } : null, h = MS.hitDir(rb.f, rb.dir, first); if (!h) return null;
      b = m.lock === 'level' ? [h.p[0], h.p[1], a[2]] : h.p;
    }
  } else if (m.lock === 'vertical') b = [a[0], a[1], m.b[2]];
  else if (m.lock === 'level') b = [m.b[0], m.b[1], a[2]];
  return { a, b };
}
function atHeight(H, fn) {   // run fn with the camera at height H for a moment (nothing is drawn in between)
  const keep = V.camDz; V.camDz = +(H - TL.camFit).toFixed(4);
  try { return fn(); } finally { V.camDz = keep; }
}
let fit = null;   // { H, now, typNow, typBest, n, helps } from the last check
async function fitHeight(onStep) {
  const ms = taped().filter(castable); if (ms.length < MIN_HEIGHT) return null;
  const now = TL.camHeight, K = scaleNow();
  const err = H => atHeight(H, () => ms.reduce((s, m) => { const r = recast(m); return s + (r ? Math.abs(MS.rawParts(r.a, r.b).d * K - m.tape_m) : 0.5); }, 0) / ms.length);
  const tried = new Map(), tryH = H => { H = Math.round(H * 1000) / 1000; if (!tried.has(H)) tried.set(H, err(H)); return tried.get(H); };
  let best = now, be = tryH(now), step = 0;
  const lo = Math.max(0.3, now - 0.45), hi = Math.min(2.8, now + 0.45);
  for (let H = lo; H <= hi + 1e-9; H += 0.03) { const e = tryH(H); if (e < be - 1e-6) { be = e; best = H; } if (++step % 4 === 0) { onStep && onStep(step); await sleep(0); } }
  for (let H = best - 0.03; H <= best + 0.03 + 1e-9; H += 0.005) { const e = tryH(H); if (e < be - 1e-6) { be = e; best = H; } }
  best = Math.round(best * 100) / 100; be = tryH(best);
  const typNow = tryH(now);
  return { H: best, now, typNow, typBest: be, n: ms.length, helps: Math.abs(best - now) >= 0.01 && typNow - be >= GAIN };
}
// set the height and put every measurement made on the 360 view where its clicks land from there (Ctrl+Z undoes it)
function useHeight(H) {
  TL.setCamHeight(H);
  const ms = MS.doc.items.filter(castable); if (!ms.length) return 0;
  MS.remember(`camera height ${H.toFixed(2)} m`);
  let n = 0;
  for (const m of ms) {
    const ra = rayOf(m, 'a'), rb = rayOf(m, 'b'), r = recast(m); if (!r) continue;
    m.a = r.a; m.b = r.b; if (r.line) m.line = r.line;
    const { a, b } = r.line || r; if (ra) ra.p = a.slice(); if (rb) rb.p = b.slice(); n++;
  }
  MS.save(); MS.refreshList(); MS.redraw();
  return n;
}

// ---------------- the panel ----------------
const pan = mk('div', 'panel tc-panel hidden'); pan.id = 'tcPanel'; pan.setAttribute('role', 'dialog'); pan.setAttribute('aria-label', 'Tape check');
const head = mk('div', 'hdr'), hT = mk('span', '', 'Tape check'), hSub = mk('span', 'tc-sub', 'the viewer against a tape measure');
const bSheet = mk('button', 'ms-small', 'Tape sheet'); bSheet.title = 'Print every measurement with a picture of it and a blank for the tape length, to take on site';
const bRep = mk('button', 'ms-small', 'Report'); bRep.title = 'Print the comparison: viewer, tape and the difference for each measurement';
const bX = mk('button', 'ms-small', '×'); bX.title = 'Close (Esc)';
for (const b of [bSheet, bRep, bX]) b.type = 'button';
const hB = mk('span', 'ms-hbtns'); hB.append(bSheet, bRep, bX); head.append(hT, hSub, hB);
const body = mk('div', 'tc-body');
pan.append(head, body); document.body.append(pan);
for (const ev of ['pointerdown', 'wheel', 'keydown']) pan.addEventListener(ev, e => { if (ev !== 'keydown' || e.key !== 'Escape') e.stopPropagation(); });
pan.addEventListener('keydown', e => { if (e.key === 'Escape' && e.target.tagName !== 'INPUT') close(); });

const msHead = document.querySelector('#msPanel .ms-more .ms-menu');
const bOpen = mk('button', '', 'Tape check'); bOpen.type = 'button'; bOpen.id = 'tcBtn';
bOpen.title = 'Compare the measurements with a tape measure on site: type the real lengths, see how far off the viewer is, print a tape sheet';
if (msHead) msHead.prepend(bOpen);
bOpen.onclick = e => { e.stopPropagation(); pan.classList.contains('hidden') ? open() : close(); };
bX.onclick = () => close();
MS.onStep = () => { fit = null; if (!pan.classList.contains('hidden')) render(); };
// someone else's measurements came in: shown at once, or when the box that is being typed in is left
let behind = false;
MS.onMerge = () => { behind = true; catchUp(); };
function catchUp() { if (behind && !pan.classList.contains('hidden') && !pan.contains(document.activeElement)) render(); }

function open() { MS.closeCard(); fit = null; render(); pan.classList.remove('hidden'); bOpen.classList.add('on'); }
function close() { pan.classList.add('hidden'); bOpen.classList.remove('on'); }

function render() {
  behind = false; body.innerHTML = '';
  const items = [...MS.doc.items].sort((a, b) => a.num - b.num);
  if (!items.length) {
    body.append(mk('div', 'tc-how', 'No measurements yet. Measure a few things that are easy to tape on site (a door width, wall to wall, a table, floor to ceiling): press D, click the two ends, and name each one. Then come back here.'));
    return;
  }
  body.append(mk('div', 'tc-how', 'Measure the same things on site with a tape or laser meter, from the same two points (Tape sheet prints them with a picture), and type the lengths here: in metres, or with cm / mm.'));
  const tb = mk('table', 'tc-table'), hr = mk('tr');
  for (const h of ['#', 'What', 'Viewer', 'Tape', 'Viewer is off', '']) hr.append(mk('th', '', h));
  tb.append(hr);
  for (const m of items) {
    const tr = mk('tr'); tr.dataset.id = m.id;
    const len = MS.parts(m.a, m.b).d;
    const what = mk('td', 'tc-what'); what.append(mk('div', '', m.label || '(no name)'), mk('div', 'tc-dim', MS.howMade(m).replace(/^measured /, '')));
    const vTd = mk('td', 'tc-num'); vTd.append(mk('b', '', `${len.toFixed(3)} m`), mk('div', 'tc-dim', `±${Math.round(MS.errOf(m) * 100)} cm`));
    const inp = mk('input', 'tc-in'); inp.type = 'text'; inp.inputMode = 'decimal'; inp.placeholder = 'm'; inp.autocomplete = 'off';
    inp.value = Number.isFinite(m.tape_m) ? m.tape_m.toFixed(3) : ''; inp.title = 'The length on site: metres (2.49), or 249 cm, or 2490 mm. Empty: not taped.';
    const offTd = mk('td', 'tc-off');
    const paintOff = () => {
      offTd.textContent = ''; offTd.className = 'tc-off';
      if (!Number.isFinite(m.tape_m)) { offTd.append(mk('span', 'tc-dim', '–')); return; }
      const d = MS.parts(m.a, m.b).d - m.tape_m, ok = Math.abs(d) <= MS.errOf(m) + 0.0005;
      offTd.classList.add(ok ? 'ok' : 'bad');
      offTd.append(mk('b', '', signed(d)), mk('div', 'tc-dim', `${pct(d / m.tape_m)} ${d > 0 ? 'long' : d < 0 ? 'short' : ''}${ok ? ' · within ±' : ''}`));
    };
    inp.onblur = () => setTimeout(catchUp);
    inp.onchange = () => {
      if (!MS.byId(m.id)) { MS.toast(`#${m.num} was deleted by someone else, so its tape length is not kept`, 6000); return; }
      const v = parseLen(inp.value);
      if (Number.isNaN(v)) { inp.classList.add('bad'); MS.toast('Type a length like 2.49 (metres), 249 cm or 2490 mm'); return; }
      inp.classList.remove('bad'); MS.remember('tape length of #' + m.num);
      if (v === null) { delete m.tape_m; delete m.tape_set; } else { m.tape_m = v; m.tape_set = new Date().toISOString(); inp.value = v.toFixed(3); }
      if (MS.doc.calib && MS.doc.calib.on) { const s = stats(); if (s && s.scale) MS.doc.calib.scale = s.scale; else MS.doc.calib.on = false; }
      fit = null; MS.save(); MS.refreshList(); MS.redraw(); paintOff(); paintSummary();
    };
    inp.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { inp.blur(); const nx = tb.querySelectorAll('.tc-in')[[...tb.querySelectorAll('.tc-in')].indexOf(inp) + 1]; if (nx) nx.focus(); } };
    const tTd = mk('td'); tTd.append(inp);
    const go = mk('button', 'ms-small', 'Go'); go.type = 'button'; go.title = 'Show it on the view';
    go.onclick = () => { MS.select(m.id); MS.closeCard(); MS.jump(m, true); };   // this panel would cover the card
    const gTd = mk('td'); gTd.append(go);
    tr.append(mk('td', 'tc-dim', '#' + m.num), what, vTd, tTd, offTd, gTd); tb.append(tr);
    paintOff();
  }
  const wrap = mk('div', 'tc-tablewrap'); wrap.append(tb); body.append(wrap);
  sumEl = mk('div', 'tc-sum'); body.append(sumEl); paintSummary();
}
let sumEl = null;
function line(cls, ...parts) { const d = mk('div', cls); d.append(...parts.map(p => typeof p === 'string' ? document.createTextNode(p) : p)); return d; }
function summaryLines(s) {   // plain sentences, the same on the screen and in the report
  if (!s) return ['No tape lengths yet.'];
  const out = [`Compared ${s.n} of ${MS.doc.items.length} measurement${MS.doc.items.length > 1 ? 's' : ''}. On average the viewer reads ${cm1(s.bias)} ${s.bias > 0.0005 ? 'long' : s.bias < -0.0005 ? 'short' : '(no lean either way)'}; typical difference ${cm1(s.typ)}; largest ${name(s.worst)}, ${signed(s.worstOff)}. ${s.within} of ${s.n} within their ± precision.`];
  const by = Object.entries(s.by); if (by.length > 1) out.push(by.map(([w, b]) => `${w === 'cloud' ? 'On the point cloud' : 'On the 360 view'}: ${b.n}, typical ${cm1(b.typ)}`).join(' · ') + '.');
  return out;
}
function paintSummary() {
  if (!sumEl) return;
  const s = stats(); sumEl.innerHTML = '';
  for (const t of summaryLines(s)) sumEl.append(line('tc-line', t));
  if (!s) return;
  // scale
  const sc = mk('div', 'tc-cal'); sc.append(mk('div', 'tc-cal-h', 'Scale'));
  if (!s.scale) sc.append(line('tc-dim', `Needs at least ${MIN_SCALE} tape lengths (${s.n} so far).`));
  else {
    const reads = s.scale < 1 ? 'long' : 'short', share = Math.abs(1 / s.scale - 1);
    sc.append(line('tc-line', s.scaleHelps
      ? `Lengths read ${pct(share)} ${reads}: a scale of ×${s.scale.toFixed(4)} brings the typical difference from ${cm1(s.rawTyp)} to ${cm1(s.scaledTyp)}.`
      : `No steady scale error: the best scale (×${s.scale.toFixed(4)}) only changes the typical difference from ${cm1(s.rawTyp)} to ${cm1(s.scaledTyp)}, so the differences are click to click, not the map's size.`));
    const lab = mk('label', 'tc-chk'), cb = mk('input'); cb.type = 'checkbox'; cb.id = 'tcScale';
    cb.checked = !!(MS.doc.calib && MS.doc.calib.on);
    lab.append(cb, document.createTextNode(` Correct every length by ×${s.scale.toFixed(4)}${s.scaleHelps ? '' : ' (not needed)'}`));
    lab.title = 'Multiplies every length the ruler shows (and the CSV) by the scale that fits the tape lengths. The ends stay where they are. Off: the map\'s own lengths.';
    cb.onchange = () => {
      MS.remember(cb.checked ? 'length correction' : 'length correction off');
      MS.doc.calib = cb.checked ? { scale: s.scale, on: true, from: s.n, set: new Date().toISOString() } : { ...(MS.doc.calib || {}), on: false };
      MS.save(); MS.refreshList(); MS.redraw(); render();
      MS.toast(cb.checked ? `Every length now ×${s.scale.toFixed(4)} (fitted to ${s.n} tape lengths)` : 'Lengths are the map\'s own again');
    };
    sc.append(lab);
  }
  sumEl.append(sc);
  // camera height
  const ch = mk('div', 'tc-cal'); ch.append(mk('div', 'tc-cal-h', 'Camera height'));
  const n360 = taped().filter(castable).length;
  ch.append(line('tc-dim', `Now ${TL.camHeight.toFixed(2)} m above the floor (fitted when processed: ${TL.camFit.toFixed(2)} m). It moves the points clicked on the 360 view, most for points on the floor and edges the lidar does not see.`));
  if (n360 < MIN_HEIGHT) ch.append(line('tc-dim', `Needs at least ${MIN_HEIGHT} taped measurements clicked on the 360 view (${n360} so far; measurements made before 9 Dec, made on the cloud or with a moved end do not count).`));
  else if (!fit) {
    const b = mk('button', 'ms-small tc-fit', `Check the camera height (${n360} measurements)`); b.type = 'button';
    b.onclick = async () => { b.disabled = true; b.textContent = 'Checking…'; fit = await fitHeight(k => { b.textContent = `Checking… ${k}`; }); paintSummary(); };
    ch.append(b);
  } else {
    ch.append(line('tc-line', fit.helps
      ? `Best fit ${fit.H.toFixed(2)} m: the ${fit.n} measurements made on the 360 view would be off by ${cm1(fit.typBest)} typical instead of ${cm1(fit.typNow)}.`
      : `The camera height looks right: the best fit (${fit.H.toFixed(2)} m) changes the typical difference of the ${fit.n} measurements made on the 360 view by under ${Math.round(GAIN * 1000)} mm (${cm1(fit.typNow)} now).`));
    if (fit.helps) {
      const u = mk('button', 'ms-small tc-use', `Use ${fit.H.toFixed(2)} m`); u.type = 'button';
      u.title = 'Sets the camera height (Display menu) and puts the measurements made on the 360 view where their clicks land from there. Ctrl+Z undoes the move; Display > Fitted puts the height back.';
      u.onclick = () => { const H = fit.H, n = useHeight(H); fit = null; render(); MS.toast(`Camera height ${H.toFixed(2)} m · ${n} measurement${n === 1 ? '' : 's'} made on the 360 view placed again`, 5000); };
      ch.append(u);
    }
  }
  sumEl.append(ch);
}

// ---------------- print: the tape sheet and the report ----------------
async function waitFrame() {
  const t0 = performance.now();
  await sleep(60);
  while ((pv.seeking || pv.readyState < 2) && performance.now() - t0 < 5000) await sleep(40);
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
}
// where to stand for a measurement's picture: the moment whose camera sees both ends 45-95 degrees apart (a corridor
// width from a few metres along the corridor, not from its middle where the walls are left and right), nearest the
// moment it was made; then the view between the two ends, wide enough to hold both
function sheetView(m) {
  const unit = (c, p) => { const v = [p[0] - c.x, p[1] - c.y, p[2] - c.z], L = Math.hypot(...v); return v.map(x => x / L); };
  const spanAt = i => { const c = SC.camAt(i), u = unit(c, m.a), w = unit(c, m.b); return Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1] + u[2] * w[2]))) / Math.PI * 180; };
  let best = m.frame, bs = Infinity;
  for (let i = 0; i < V.N; i += 4) {
    const c = SC.camAt(i), mid = [0, 1, 2].map(k => (m.a[k] + m.b[k]) / 2), d = Math.hypot(mid[0] - c.x, mid[1] - c.y);
    if (d < 1 || d > 12) continue;
    const sp = spanAt(i); if (sp < 30 || sp > 100) continue;
    const s = Math.abs(sp - 70) / 10 + Math.abs(i - m.frame) / FPS / 20; if (s < bs) { bs = s; best = i; }
  }
  const c = SC.camAt(best), u = unit(c, m.a), w = unit(c, m.b), v = [u[0] + w[0], u[1] + w[1], u[2] + w[2]];
  const sn = Math.sin(c.K), cs = Math.cos(c.K), d = [sn * v[0] - cs * v[1], v[2], cs * v[0] + sn * v[1]], L = Math.hypot(...d);
  return { frame: best, lon: Math.atan2(d[0], d[2]) * 180 / Math.PI, pitch: Math.asin(d[1] / L) * 180 / Math.PI, fov: Math.max(60, Math.min(115, spanAt(best) * 1.4)) };
}
// the floor plan around a measurement: the measurement in blue, where the robot stood for the picture (dot and view)
function planOf(m) {
  const img = V.mapImg, MP = T.map; if (!img || !MP) return null;
  const size = 360, out = mk('canvas'); out.width = out.height = size; const c = out.getContext('2d');
  const mid = [(m.a[0] + m.b[0]) / 2, (m.a[1] + m.b[1]) / 2], span = Math.max(7, MS.rawParts(m.a, m.b).h * 1.35);
  const s = size / (span / MP.res), cx = V.gx(mid[0]), cy = V.gy(mid[1]);
  const X = x => (V.gx(x) - cx) * s + size / 2, Y = y => (V.gy(y) - cy) * s + size / 2;
  c.fillStyle = '#12151b'; c.fillRect(0, 0, size, size); c.imageSmoothingEnabled = false;
  c.drawImage(img, size / 2 - cx * s, size / 2 - cy * s, MP.w * s, MP.h * s);
  const i = st.frame, rx = X(V.fx(i)), ry = Y(V.fy(i)), vh = V.viewMapHeading(i) * Math.PI / 180, half = st.fov * Math.PI / 360;
  const g = c.createRadialGradient(rx, ry, 0, rx, ry, size * 0.2); g.addColorStop(0, 'rgba(255,179,71,.6)'); g.addColorStop(1, 'rgba(255,179,71,0)');
  c.beginPath(); c.moveTo(rx, ry); c.arc(rx, ry, size * 0.2, -vh - half, -vh + half); c.closePath(); c.fillStyle = g; c.fill();
  c.beginPath(); c.arc(rx, ry, 6, 0, 7); c.fillStyle = '#ffb347'; c.fill(); c.strokeStyle = '#000'; c.lineWidth = 2; c.stroke();
  const A = [X(m.a[0]), Y(m.a[1])], B = [X(m.b[0]), Y(m.b[1])];
  if (Math.hypot(B[0] - A[0], B[1] - A[1]) < 4) { c.beginPath(); c.arc(A[0], A[1], 7, 0, 7); c.strokeStyle = '#4fb3ff'; c.lineWidth = 3; c.stroke(); }   // a height: one spot on the plan
  else { c.beginPath(); c.moveTo(A[0], A[1]); c.lineTo(B[0], B[1]); c.strokeStyle = '#4fb3ff'; c.lineWidth = 4; c.stroke(); for (const P of [A, B]) { c.beginPath(); c.arc(P[0], P[1], 5, 0, 7); c.fillStyle = '#4fb3ff'; c.fill(); } }
  const sb = 2 / MP.res * s; c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.moveTo(10, size - 14); c.lineTo(10, size - 10); c.lineTo(10 + sb, size - 10); c.lineTo(10 + sb, size - 14); c.stroke();
  c.fillStyle = '#fff'; c.font = '12px Segoe UI, sans-serif'; c.fillText('2 m', 14 + sb, size - 8);
  return out;
}
function pictureOf() { const v = TL.viewCanvas(), k = Math.min(1, 1400 / v.width); const c = mk('canvas'); c.width = Math.round(v.width * k); c.height = Math.round(v.height * k); c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.86); }
const stamp = () => new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
async function tapeSheet(opts = {}) {
  const items = [...MS.doc.items].sort((a, b) => a.num - b.num);
  if (!items.length) { MS.toast('Measure something first (D)'); return; }
  if (C && C.on) { MS.toast('Switch back to the 360 view (P) to print the tape sheet: it takes a picture of each measurement there'); return; }
  const keep = { frame: st.frame, rel: st.rel, M: st.M, pitch: st.pitch, fov: st.fov, sel: MS.selected };
  bSheet.disabled = true; pv.pause();
  const showBtn = document.getElementById('msShow'), wasAll = showBtn && MS.showAll;
  if (wasAll) showBtn.click();
  const cards = [];
  try {
    for (const m of items) {
      bSheet.textContent = `Pictures ${cards.length + 1}/${items.length}…`;
      const sv = sheetView(m); MS.select(m.id); pv.pause(); V.seekFrame(sv.frame); V.setView(sv.lon, sv.pitch, sv.fov); await waitFrame(); MS.redraw();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const p = MS.parts(m.a, m.b), card = mk('div', 'ts-card'), img = mk('img', 'ts-pic'); img.src = pictureOf();
      const hd = mk('div', 'ts-h'); hd.append(mk('b', '', name(m)), mk('span', '', m.label ? '' : '  (no name yet)'));
      const facts = mk('div', 'ts-facts');
      facts.append(mk('div', '', `Viewer: ${p.d.toFixed(3)} m ±${Math.round(MS.errOf(m) * 100)} cm · across ${p.h.toFixed(2)} m · up/down ${p.v.toFixed(2)} m${m.lock ? ' · ' + m.lock : ''}`),
        mk('div', '', `Ends ${(m.a[2] - (T.camera || {}).floorZ).toFixed(2)} m and ${(m.b[2] - (T.camera || {}).floorZ).toFixed(2)} m above the floor · ${MS.howMade(m)} · picture at ${fmt(st.frame / FPS)}`));
      const blank = mk('div', 'ts-blank'); blank.append(mk('span', '', 'Tape: ____________ m'), mk('span', '', 'Measured by: ______________'), mk('span', '', 'Note: ____________________'));
      const row = mk('div', 'ts-row'); row.append(img);
      const plan = planOf(m); if (plan) { const pl = mk('img', 'ts-plan'); pl.src = plan.toDataURL('image/png'); pl.title = 'The measurement on the floor plan (blue); where the robot stood for the picture (orange)'; row.append(pl); }
      card.append(hd, row, facts, blank); cards.push(card);
    }
  } finally {
    bSheet.disabled = false; bSheet.textContent = 'Tape sheet'; if (wasAll) showBtn.click();
    Object.assign(st, { rel: keep.rel, M: keep.M, pitch: keep.pitch, fov: keep.fov }); V.seekFrame(keep.frame); MS.select(keep.sel); st.dirty = true;
  }
  const h = mk('div', 'ps-head'); h.append(mk('div', 'ps-title', `Tape sheet · ${T.title || 'Robot360'}`), mk('div', 'ps-sub', `${items.length} measurement${items.length > 1 ? 's' : ''} · printed ${stamp()}`));
  const how = mk('div', 'ps-dim ts-how', 'Measure each one on site with a tape or laser meter, between the same two points as in the picture (the blue line). Write the length down, then type it into the viewer: Notes > Measured > ⋯ > Tape check.');
  await TL.printSheet([h, how, ...cards, mk('div', 'ps-foot', 'Robot360 tape check')], { test: opts.test });
}
async function report(opts = {}) {
  const s = stats(), items = [...MS.doc.items].sort((a, b) => a.num - b.num);
  const h = mk('div', 'ps-head'); h.append(mk('div', 'ps-title', `Tape check · ${T.title || 'Robot360'}`), mk('div', 'ps-sub', `printed ${stamp()}`));
  const nodes = [h];
  for (const t of summaryLines(s)) nodes.push(mk('div', 'ts-line', t));
  const c = MS.doc.calib, rows = items.map(m => {
    const p = MS.parts(m.a, m.b), t = Number.isFinite(m.tape_m), d = t ? p.d - m.tape_m : null;
    return ['#' + m.num, m.label || '', `${p.d.toFixed(3)} m`, `±${Math.round(MS.errOf(m) * 100)} cm`, t ? `${m.tape_m.toFixed(3)} m` : '–', t ? signed(d) : '–', t ? pct(d / m.tape_m) : '', t ? (Math.abs(d) <= MS.errOf(m) + 0.0005 ? 'yes' : 'no') : '', MS.howMade(m).replace(/^measured /, '')];
  });
  const tb = mk('table'), hr = mk('tr'); for (const x of ['#', 'What', 'Viewer', '±', 'Tape', 'Viewer is off', '%', 'Within ±', 'Measured']) hr.append(mk('th', '', x)); tb.append(hr);
  for (const r of rows) { const tr = mk('tr'); for (const v of r) tr.append(mk('td', '', v)); tb.append(tr); }
  nodes.push(mk('h3', '', 'Each measurement'), tb, mk('h3', '', 'Corrections in force'),
    mk('div', 'ts-line', c && c.on ? `Scale ×${c.scale.toFixed(4)} on every length (fitted to ${c.from || '?'} tape lengths).` : 'No scale: lengths are the map\'s own.' + (s && s.scale && s.scaleHelps ? ` Best fit would be ×${s.scale.toFixed(4)} (typical ${cm1(s.scaledTyp)} instead of ${cm1(s.rawTyp)}).` : '')),
    mk('div', 'ts-line', `Camera height ${TL.camHeight.toFixed(2)} m above the floor${Math.abs(TL.camHeight - TL.camFit) < 0.005 ? ' (as fitted when processed)' : ` (set by hand; fitted ${TL.camFit.toFixed(2)} m)`}.`),
    mk('div', 'ps-foot', 'Robot360. Viewer lengths are between points on the robot\'s lidar map; ± is the viewer\'s own precision for each.'));
  await TL.printSheet(nodes, { test: opts.test });
}
bSheet.onclick = () => tapeSheet();
bRep.onclick = () => report();

window.__tapecheck = { open, close, render, stats, parseLen, recast, castable, fitHeight, useHeight, tapeSheet, report, atHeight, get fit() { return fit; } };
})();
