// tools.js - quality-of-life tools for the 360 viewer.

//    (S), save the full 360 frame (8K export when there is one), one-page PDF of the view (picture, plan, notes and
//    measurements in view; the browser's Print / Save as PDF)
//  - Display menu: brightness (slider and auto), robot cover (the robot under the camera hidden under a small Robot360
//    disc; off by default), floor plan / front camera / info panel on and off (tablets have no keyboard), camera height
//    (the pipeline's fit by default; set by hand if the X5 mast moved, saved per run in data/camera.json)
//  - full screen; double-click (double-tap) the floor or a thing in the 360 view to go to the nearest moment there,
//    still looking the same way in the building; a ring on the floor shows where the mouse would take you
//  - floor-plan hover preview: the picture at that spot, looking the way you look now (data/thumbs from the pipeline,
//    or the server's thumb?s=<second> when the session was processed before thumbnails existed)
//  - printSheet(): print support shared with the notes report (notes.js)
(() => {
'use strict';
const V = window.__viewer; if (!V || !V.hooks) return;
const NT = window.__notes, SC = window.__scene, MS = window.__measure, C = window.__cloud;
const { T, FPS, D2R, fx, fy, fh, fmt, wrap180, clampF, hooks, st, pv, cv, N } = V;
const { CAM, dirToC, c2w } = SC;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const LS_BRIGHT = 'robot360.brightness';
const LS_PATH = 'robot360.floorPath', LS_PATH_STYLE = 'robot360.floorPathStyle', LS_MAP_SIZE = 'robot360.mapSize', MP = T.map;
let pathOn = localStorage.getItem(LS_PATH) !== '0', pathCache = { frame: -1, parts: [] }, pathScreen = [];   // path on the floor
const pathStyle = (() => {
  try {
    const s = JSON.parse(localStorage.getItem(LS_PATH_STYLE) || '{}');
    return { opacity: clamp(Number(s.opacity) || 0.85, 0.2, 1), width: clamp(Number(s.width) || 1, 0.2, 1.5) };
  } catch { return { opacity: 0.85, width: 1 }; }
})();
const COVER_DEG = T.coverDeg || 54;   // robot cover radius from straight down (hides the Lynx M20 Pro chassis and legs)
const roomAt = (x, y) => window.__rooms ? window.__rooms.at(x, y) : null;
const stampName = () => (T.id || 'robot360').replace(/[^\w.-]+/g, '_');
const tStamp = t => fmt(t).replace(':', 'm').replace('.', 's');
const nowText = () => new Date().toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const bearing = az => `${Math.round(((az % 360) + 360) % 360)}°`;   // view direction on the floor plan, CCW from the plan's +x

// ---------------- toast ----------------
const toastEl = mk('div', 'tl-toast'); document.body.append(toastEl);
let toastT = 0;
function toast(text, ms = 2600) { toastEl.textContent = text; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), ms); }

// ---------------- bar buttons and their menus ----------------
function menuButton(id, label, title) {
  const wrap = mk('div', 'tl-wrap'), b = mk('button', '', label), menu = mk('div', 'panel tl-menu hidden');
  b.id = id; b.title = title; b.type = 'button';
  b.onclick = ev => { ev.stopPropagation(); const show = menu.classList.contains('hidden'); closeMenus(); menu.classList.toggle('hidden', !show); b.classList.toggle('on', show); if (show && menu.onopen) menu.onopen(); if (show) placeMenu(menu); };
  wrap.append(b, menu); return { wrap, b, menu };
}
// In the left rail (layout.js) a menu opens beside its button. The rail scrolls on short screens (overflow), which
// clipped the menus (), so while one is open the rail shows what sticks out of it (layout.css .menu-open) and the
// menu is kept inside the window; phones place their menus in mobile.css.
function placeMenu(menu) {
  const rail = menu.closest('.ly-rail'); if (!rail) return;
  rail.classList.toggle('menu-open', menus.some(m => rail.contains(m.menu) && !m.menu.classList.contains('hidden')));
  if (menu.classList.contains('hidden') || document.body.classList.contains('phone')) return;
  // beside its button, level with it; moved up so it never covers the player bar (UI_SYSTEM.md rule 2: the Display menu
  // ran over the time on a 700 px high laptop), and scrolling inside when it is taller than the room above the bar
  menu.style.marginTop = '0px'; menu.style.maxHeight = '';
  const bar = document.getElementById('bar'), floor = (bar && bar.getClientRects().length ? bar.getBoundingClientRect().top : innerHeight) - 8;
  menu.style.maxHeight = Math.max(160, floor - 8) + 'px';
  const r = menu.getBoundingClientRect(), over = r.bottom - floor;
  if (over > 0) menu.style.marginTop = `${-Math.min(over, r.top - 8)}px`;
}
const menus = [];
function closeMenus() { for (const m of menus) { m.menu.classList.add('hidden'); m.b.classList.remove('on'); placeMenu(m.menu); if (m.onclose) m.onclose(); } }
document.addEventListener('pointerdown', ev => { if (!menus.some(m => m.wrap.contains(ev.target))) closeMenus(); });
const item = (menu, text, key, fn, title) => {
  const b = mk('button', 'tl-item'); b.type = 'button'; b.append(mk('span', '', text)); if (key) b.append(mk('kbd', '', key)); if (title) b.title = title;
  b.onclick = ev => { ev.stopPropagation(); closeMenus(); fn(); }; menu.append(b); return b;
};

const share = menuButton('shareBtn', 'Share ▾', 'Link to this view, picture, full 360 frame, one-page PDF');
const disp = menuButton('dispBtn', '☀', "Display: brightness, floor path, floor plan, robot's camera, camera height");
menus.push(share, disp);
const updateBtn = mk('button', 'ly-hidden', '↻'); updateBtn.id = 'updateBtn'; updateBtn.type = 'button'; updateBtn.title = 'Update & restart: get the latest code (git pull) and restart Robot360';
const fsBtn = mk('button', '', '⛶'); fsBtn.id = 'fsBtn'; fsBtn.type = 'button'; fsBtn.title = 'Full screen';
$('mute').before(share.wrap, disp.wrap, updateBtn, fsBtn);
if ($('cloudBtn')) $('ahead').after($('cloudBtn'));   // the point cloud is a way of viewing: it sits with the view buttons

const networkItem = item(share.menu, 'Share on Wi-Fi or outside', '', sharing, 'Start phone sharing and show the QR code for this view. Outside sharing is optional.');
networkItem.hidden = true;
if (window.R360Share?.openPanel) R360Share.available().then(enabled => { networkItem.hidden = !enabled; });
function sharing() {
  share.menu.classList.remove('hidden'); share.b.classList.add('on'); picked();
  networkPanel.classList.remove('hidden');
  const view = location.pathname + '#' + viewHash();
  R360Share.openPanel(networkPanel, () => view, () => placeMenu(share.menu));
  placeMenu(share.menu);
}
item(share.menu, 'Copy link to this view', '', copyLink, 'A link that opens this run at this moment, looking this way');
item(share.menu, 'Save picture of the view', 'S', savePicture, 'JPG of what you see, stamped with the run, time, position and direction');
item(share.menu, 'Save full 360 frame', '', save360, 'The whole 360 picture of this moment (from the master when available)');
item(share.menu, 'One-page PDF of this view', '', printView, 'Picture, floor plan, notes and measurements in view: print or save as PDF');
const linkBox = mk('div', 'tl-link hidden'), linkIn = mk('input'); linkIn.readOnly = true; linkIn.type = 'text';
linkBox.append(mk('div', 'tl-lab', 'Link to this view'), linkIn); share.menu.append(linkBox);
const networkPanel = mk('div', 'share-panel hidden'); share.menu.append(networkPanel);
// Once an option is picked, the menu shows only that one, with "‹ All share options" at the top (the
// options, the phone QR code and the outside QR code made one long menu that had to be scrolled)
const shareBack = mk('button', 'tl-item tl-back'); shareBack.type = 'button'; shareBack.append(mk('span', '', '‹ All share options')); shareBack.id = 'shareBack';
shareBack.onclick = ev => { ev.stopPropagation(); share.menu.onopen(); placeMenu(share.menu); networkItem.focus(); };
share.menu.prepend(shareBack);
const picked = () => share.menu.classList.add('picked');
share.menu.onopen = () => { share.menu.classList.remove('picked'); linkBox.classList.add('hidden'); networkPanel.classList.add('hidden'); networkPanel.replaceChildren(); };

// ---------------- 1. link to the exact view ----------------
// #view=<video s>,<direction in the building, deg>,<pitch>,<fov>,<f|b> - the direction is on the floor plan, so the link
// shows the same thing whichever way the view was turning (follow robot / lock to building)
function viewHash() { return `view=${(st.frame / FPS).toFixed(2)},${wrap180(V.viewMapHeading()).toFixed(1)},${st.pitch.toFixed(1)},${st.fov.toFixed(0)},${st.mode === 'world' ? 'b' : 'f'}`; }
function viewLink() { return netOrigin() + location.pathname + location.search + '#' + viewHash(); }

const netOrigin=()=>location.origin;

async function copyLink() {
  const url = viewLink(); let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch { }
  if (!ok) { const ta = mk('textarea'); ta.value = url; ta.style.cssText = 'position:fixed;opacity:0'; document.body.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch { } ta.remove(); }
  history.replaceState(null, '', '#' + viewHash());
  linkIn.value = url; share.menu.classList.remove('hidden'); share.b.classList.add('on'); networkPanel.classList.add('hidden'); picked(); linkBox.classList.remove('hidden'); placeMenu(share.menu); linkIn.focus(); linkIn.select();
  toast(ok ? 'Link copied: it opens this run at this moment, looking this way' : 'Copy the link from the box (select it and copy)');
}
function applyHash() {
  const m = /view=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)(?:,([fb]))?/.exec(location.hash); if (!m) return false;
  const [t, az, pitch, fov] = m.slice(1, 5).map(Number);
  const go = () => {
    pv.pause(); V.setMode(m[5] === 'b' ? 'world' : 'follow'); V.seekFrame(Math.round(t * FPS));
    V.lookAz(az); st.pitch = clamp(pitch, -85, 85); st.fov = clamp(fov, 30, 120); st.dirty = true; V.updateHud();
  };
  go();
  return true;
}
// Initial links are resolved by the viewer before starting the video.
addEventListener('hashchange', applyHash);

// ---------------- 3. pictures ----------------
function download(blob, name) {
  const a = mk('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 20000);
}
const cloudOn = () => !!(C && document.body.classList.contains('cloud-on'));
function viewCanvas() {   // what is on screen now: the 360 view with the notes and measurements drawn on it
  const layers = ['pano', 'tlOv', 'ov', 'msOv'], r = ring; ring = null;
  V.draw(true);   // the WebGL picture is only readable in the same task that drew it (also redraws the path, without the ring)
  ring = r;
  const base = $(layers[0]), W = base.width, H = base.height, out = mk('canvas'); out.width = W; out.height = H;
  const c = out.getContext('2d'); c.drawImage(base, 0, 0);
  for (const id of layers.slice(1)) { const e = $(id); if (e && e.width && !e.classList.contains('hidden') && getComputedStyle(e).display !== 'none') c.drawImage(e, 0, 0, e.width, e.height, 0, 0, W, H); }
  return out;
}
function placeText() {
  const i = st.frame, rm = roomAt(fx(i), fy(i)), rel = V.relToRobot(i);
  return {
    when: `Video ${fmt(i / FPS)} · frame ${i}${T.kind ? '' : ''}`,
    where: `Robot at x ${fx(i).toFixed(2)} m, y ${fy(i).toFixed(2)} m${rm ? ' · ' + rm.name : ''}`,
    look: `Looking ${bearing(V.viewMapHeading(i))} on the plan (${Math.abs(rel) < 2 ? 'straight ahead' : `${Math.abs(rel).toFixed(0)}° ${rel > 0 ? 'right' : 'left'} of the robot`}) · field of view ${st.fov.toFixed(0)}°`,
  };
}
const need360 = () => { if (!V.frameReady()) { toast('Wait for the selected frame to load'); return true; } if (cloudOn()) { toast('Switch back to the 360 view (P) to save or print it'); return true; } return false; };
async function savePicture() {
  if (need360()) return;
  const v = viewCanvas(), W = v.width, k = Math.max(1, W / 1400), fh0 = Math.round(58 * k), out = mk('canvas');
  out.width = W; out.height = v.height + fh0; const c = out.getContext('2d');
  c.drawImage(v, 0, 0); c.fillStyle = '#10131a'; c.fillRect(0, v.height, W, fh0);
  const p = placeText(), pad = 14 * k;
  c.fillStyle = '#e8eaef'; c.font = `600 ${15 * k}px Segoe UI, system-ui, sans-serif`; c.textBaseline = 'top';
  c.fillText(T.title || 'Robot360', pad, v.height + 9 * k);
  c.fillStyle = '#9aa1ad'; c.font = `${13 * k}px Segoe UI, system-ui, sans-serif`;
  c.fillText(`${p.when} · ${p.where}`, pad, v.height + 31 * k);
  c.textAlign = 'right'; c.fillText(`${p.look.split(' · ')[0]} · saved ${nowText()}`, W - pad, v.height + 31 * k);
  c.fillStyle = '#4fb3ff'; c.font = `600 ${12 * k}px Segoe UI, system-ui, sans-serif`; c.fillText('Robot360', W - pad, v.height + 10 * k);
  const blob = await new Promise(r => out.toBlob(r, 'image/jpeg', 0.92));
  download(blob, `${stampName()}_${tStamp(st.frame / FPS)}_view.jpg`); toast('Picture saved to your Downloads folder');
}
async function save360() {
  if (!V.frameReady()) { toast('Wait for the selected frame to load'); return; }
  const id = V.seekId, f = st.frame, name = `${stampName()}_${tStamp(f / FPS)}_frame${f}_360.jpg`;
  if (V.stillAvail) {
    toast('Getting the full-size 360 frame…', 8000);
    try { const r = await fetch('still?f=' + f); if (!r.ok) throw new Error(r.status); download(await r.blob(), name); toast('Full-size 360 frame (from the export) saved to Downloads'); return; }
    catch (e) { console.warn('still failed', e); }
  }
  if (id !== V.seekId || f !== st.frame || !V.frameReady() || pv.readyState < 2) {
    toast('The video position changed. Pause on the frame to save it.'); return;
  }
  const out = mk('canvas'); out.width = pv.videoWidth; out.height = pv.videoHeight; out.getContext('2d').drawImage(pv, 0, 0);
  download(await new Promise(r => out.toBlob(r, 'image/jpeg', 0.92)), name);
  toast(`360 frame saved (${pv.videoWidth} × ${pv.videoHeight} from the video; no full-size export found)`);
}

// ---------------- print (one-page PDF of a view, notes report) ----------------
const sheet = mk('div'); sheet.id = 'printSheet'; document.body.append(sheet);
async function printSheet(nodes, opts = {}) {
  sheet.innerHTML = ''; sheet.className = opts.landscape ? 'landscape' : ''; sheet.append(...nodes);
  const pageStyle = mk('style'); pageStyle.textContent = `@page { size: A4 ${opts.landscape ? 'landscape' : 'portrait'}; margin: 10mm; }`; sheet.append(pageStyle);
  await Promise.all([...sheet.querySelectorAll('img')].map(im => im.decode().catch(() => { })));
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); sheet.innerHTML = ''; removeEventListener('afterprint', done); };
  addEventListener('afterprint', done);
  window.print();
  if (opts.test) return;   // tests keep the sheet to look at it
}
function planCrop(size = 420, span = 14) {   // floor plan around the robot, north as on the viewer's plan, with the view cone
  const img = V.mapImg, MP = T.map, i = st.frame; if (!img) return null;
  const out = mk('canvas'); out.width = size; out.height = size; const c = out.getContext('2d');
  const s = size / (span / MP.res), cx = V.gx(fx(i)), cy = V.gy(fy(i));
  const X = x => (V.gx(x) - cx) * s + size / 2, Y = y => (V.gy(y) - cy) * s + size / 2;
  c.fillStyle = '#12151b'; c.fillRect(0, 0, size, size); c.imageSmoothingEnabled = false;
  c.drawImage(img, size / 2 - cx * s, size / 2 - cy * s, MP.w * s, MP.h * s);
  if (window.__rooms) window.__rooms.drawOn(c, X, Y);
  c.beginPath(); for (let k = 0; k < N; k += 3) { k ? c.lineTo(X(fx(k)), Y(fy(k))) : c.moveTo(X(fx(k)), Y(fy(k))); } c.strokeStyle = 'rgba(255,179,71,.9)'; c.lineWidth = 2; c.stroke();
  const vh = V.viewMapHeading(i) * D2R, half = st.fov * D2R / 2, L = size * 0.22, x0 = X(fx(i)), y0 = Y(fy(i));
  const g = c.createRadialGradient(x0, y0, 0, x0, y0, L); g.addColorStop(0, 'rgba(79,179,255,.7)'); g.addColorStop(1, 'rgba(79,179,255,0)');
  c.beginPath(); c.moveTo(x0, y0); c.arc(x0, y0, L, -vh - half, -vh + half); c.closePath(); c.fillStyle = g; c.fill();
  c.beginPath(); c.arc(x0, y0, 6, 0, 7); c.fillStyle = '#4fb3ff'; c.fill(); c.strokeStyle = '#001522'; c.lineWidth = 2; c.stroke();
  if (NT) for (const n of NT.doc.items) {
    const p = n.anchor === 'world' && n.world ? { x: n.world.c[0], y: n.world.c[1] } : n.robot; if (!p) continue;
    const px = X(p.x), py = Y(p.y); if (px < 0 || py < 0 || px > size || py > size) continue;
    c.beginPath(); c.arc(px, py, 8, 0, 7); c.fillStyle = (NT.doc.categories.find(q => q.name === n.category) || { color: '#cfd6e2' }).color; c.fill();
    c.fillStyle = '#000'; c.font = 'bold 9px Segoe UI'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(n.num, px, py + 0.5);
  }
  const sm = 2, sb = sm / MP.res * s; c.strokeStyle = '#fff'; c.lineWidth = 2; c.beginPath(); c.moveTo(10, size - 14); c.lineTo(10, size - 10); c.lineTo(10 + sb, size - 10); c.lineTo(10 + sb, size - 14); c.stroke();
  c.fillStyle = '#fff'; c.font = '11px Segoe UI'; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillText(sm + ' m', 14 + sb, size - 8);
  return out;
}
function noteRowsInView() {
  if (!NT) return [];
  const ids = new Set(NT.shown.map(q => q.n.id));
  return NT.doc.items.filter(n => ids.has(n.id)).sort((a, b) => a.num - b.num);
}
function measuresInView() {
  if (!MS || !NT) return [];
  const W = innerWidth, H = innerHeight, on = p => { const q = SC.project(p); return q && q[0] >= 0 && q[1] >= 0 && q[0] <= W && q[1] <= H; };
  return MS.doc.items.filter(m => m.a && m.b && (on(m.a.p || m.a) || on(m.b.p || m.b)));
}
function table(head, rows) {
  const t = mk('table'), tr = mk('tr'); for (const h of head) tr.append(mk('th', '', h)); t.append(tr);
  for (const r of rows) { const x = mk('tr'); for (const v of r) x.append(mk('td', '', v)); t.append(x); }
  return t;
}
async function printView() {
  if (need360()) return;
  const p = placeText(), pic = viewCanvas(), plan = planCrop();
  const h = mk('div', 'ps-head'); h.append(mk('div', 'ps-title', T.title || 'Robot360 view'), mk('div', 'ps-sub', `${p.when} · printed ${nowText()}`));
  const row = mk('div', 'ps-row'), im = mk('img', 'ps-pic'); im.src = pic.toDataURL('image/jpeg', 0.9); row.append(im);
  if (plan) { const pl = mk('img', 'ps-plan'); pl.src = plan.toDataURL('image/png'); row.append(pl); }
  const facts = mk('div', 'ps-facts'); for (const t of [p.where, p.look, `Link: ${viewLink()}`]) facts.append(mk('div', '', t));
  const nodes = [h, row, facts];
  const notes = noteRowsInView();
  if (notes.length) nodes.push(mk('h3', '', `Notes in this view (${notes.length})`),
    table(['#', 'Category', 'Status', 'Severity', 'Description', 'Noted by', 'Assigned to', 'Due'], notes.map(n => [n.num, n.category, n.status, `${n.severity}`, n.notes || '', n.author || '', n.assignee || '', n.due || ''])));
  const ms = measuresInView();
  if (ms.length) nodes.push(mk('h3', '', `Measurements in this view (${ms.length})`),
    table(['Label', 'Length', 'Horizontal', 'Height difference'], ms.map(m => { const a = m.a.p || m.a, b = m.b.p || m.b, q = MS.parts(a, b); return [m.label || '#' + m.num, `${q.d.toFixed(2)} m`, `${q.h.toFixed(2)} m`, `${q.v.toFixed(2)} m`]; })));
  if (!notes.length && !ms.length) nodes.push(mk('div', 'ps-dim', 'No notes or measurements in this view.'));
  nodes.push(mk('div', 'ps-foot', 'Robot360. Positions are on the robot\'s own map (metres).'));
  await printSheet(nodes, { landscape: true });
}

// ---------------- 4. brightness ----------------
const bright = (() => { try { return { b: 1, auto: false, ...JSON.parse(localStorage.getItem(LS_BRIGHT) || '{}') }; } catch { return { b: 1, auto: false }; } })();
function applyBright(b) {   // b > 1 lifts the shadows more than the highlights (gamma), b < 1 darkens
  bright.b = clamp(b, 0.5, 3); V.look.gamma = 1 / Math.sqrt(bright.b); V.look.gain = Math.sqrt(bright.b) ** (bright.b > 1 ? 0.5 : 1); st.dirty = true;
  bSlider.value = Math.round(bright.b * 100); bVal.textContent = bright.auto ? `auto ${Math.round(bright.b * 100)}%` : `${Math.round(bright.b * 100)}%`;
  try { localStorage.setItem(LS_BRIGHT, JSON.stringify(bright)); } catch { }
}
const sampleCv = mk('canvas'); sampleCv.width = 64; sampleCv.height = 32; const sctx = sampleCv.getContext('2d', { willReadFrequently: true });
function meanLuma() {   // the middle band of the current 360 frame (no sky, no robot)
  if (pv.readyState < 2) return null;
  sctx.drawImage(pv, 0, 0, 64, 32); const d = sctx.getImageData(0, 10, 64, 12).data; let s = 0;
  for (let k = 0; k < d.length; k += 4) s += (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255;
  return s / (d.length / 4);
}
function autoBright() {
  const m = meanLuma(); if (m === null) return;
  let lo = 0.5, hi = 3; const out = b => Math.min(1, Math.pow(m, 1 / Math.sqrt(b)) * Math.sqrt(b) ** (b > 1 ? 0.5 : 1));
  for (let k = 0; k < 20; k++) { const mid = (lo + hi) / 2; if (out(mid) < 0.42) lo = mid; else hi = mid; }
  const want = Math.max(1, (lo + hi) / 2);   // auto only brightens dark scenes
  applyBright(bright.b + (want - bright.b) * 0.5);
}
setInterval(() => { if (bright.auto && !document.hidden) autoBright(); }, 700);

// ---------------- 10. robot cover ----------------
function logoCanvas() {
  const S = 512, c = mk('canvas'); c.width = S; c.height = S; const x = c.getContext('2d'), R = S / 2;
  // dark disc, fading out at its edge so it blends into the floor
  const g = x.createRadialGradient(R, R, R * 0.84, R, R, R); g.addColorStop(0, 'rgba(14,24,21,1)'); g.addColorStop(1, 'rgba(14,24,21,0)');
  x.fillStyle = g; x.beginPath(); x.arc(R, R, R, 0, 7); x.fill();

  x.fillStyle = '#e8eaef'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.font = '600 28px Segoe UI, system-ui, sans-serif'; x.fillText('Robot360', R, R);
  return c;

}
function setCover(on) {
  if (on && !V.look.logo) V.setLogo(logoCanvas());
  V.look.cap = on ? COVER_DEG : 0; st.dirty = true;
}

// ---------------- display menu (visual controls, overlays & camera height) ----------------
const dm = disp.menu; dm.classList.add('tl-disp');
dm.append(mk('div', 'tl-lab', 'Brightness'));
const bRow = mk('div', 'tl-row'), bSlider = mk('input'), bVal = mk('span', 'tl-val');
bSlider.type = 'range'; bSlider.min = 50; bSlider.max = 300; bSlider.step = 5; bSlider.title = 'Brighter for dark sites';
bSlider.oninput = () => { bright.auto = false; autoChk.checked = false; applyBright(bSlider.value / 100); };
bRow.append(bSlider, bVal); dm.append(bRow);
const chkIn = (host, text, title, on, fn) => { const l = mk('label', 'tl-chk'), i = mk('input'); i.type = 'checkbox'; i.checked = on; i.onchange = () => fn(i.checked); l.title = title; l.append(i, mk('span', '', text)); host.append(l); return i; };
const autoChk = chkIn(dm, 'Auto brightness', 'Brighten dark places automatically', bright.auto, v => { bright.auto = v; if (!v) applyBright(bright.b); else autoBright(); });
function describePlayback(input, id, description) {
  const text = input.nextElementSibling;
  const hint = mk('small', 'tl-playback-hint', description);
  hint.id = id + 'Hint';
  input.id = id;
  input.setAttribute('aria-label', text.textContent);
  input.setAttribute('aria-describedby', hint.id);
  text.append(hint);
}
if (V.canSaveData) {
  const saver = chkIn(dm, 'Lower resolution', 'Stream smaller 360 videos for both dates. Turn off for full detail.', V.savingData(), V.setDataSaver);
  describePlayback(saver, 'dataSaver', 'Streams at 800p to use less data.');
}
const lightKey = 'robot360.lighterPlayback';
try { st.lighterPlayback = localStorage.getItem(lightKey) === '1'; } catch { }
const performanceMode = chkIn(dm, 'Performance mode', 'Render fewer pixels while playing. Paused views and saved pictures keep full detail.', st.lighterPlayback, on => {
  st.lighterPlayback = on; st.dirty = true;
  try { localStorage.setItem(lightKey, on ? '1' : '0'); } catch { }
});
describePlayback(performanceMode, 'performanceMode', 'Reduces graphics load while playing.');
const bReset = mk('button', 'tl-small', 'Normal'); bReset.type = 'button'; bReset.onclick = () => { bright.auto = false; autoChk.checked = false; applyBright(1); }; bRow.append(bReset);
dm.append(mk('div', 'tl-sep'));
const pathChk = chkIn(dm, 'Path on the floor (W)', 'The route drawn on the floor: hover snaps to the ribbon and click jumps there', pathOn, setPath);
const pOpRow = mk('div', 'tl-row tl-sub'), pOpLab = mk('span', 'tl-sublab', 'Opacity'), pOpSlider = mk('input'), pOpVal = mk('span', 'tl-val');
pOpSlider.type = 'range'; pOpSlider.id = 'pathOpacity'; pOpSlider.min = 20; pOpSlider.max = 100; pOpSlider.step = 5; pOpSlider.value = Math.round(pathStyle.opacity * 100);
pOpVal.textContent = `${Math.round(pathStyle.opacity * 100)}%`;
pOpSlider.oninput = () => setPathStyle({ opacity: pOpSlider.value / 100 });
pOpRow.append(pOpLab, pOpSlider, pOpVal); dm.append(pOpRow);
const pWRow = mk('div', 'tl-row tl-sub'), pWLab = mk('span', 'tl-sublab', 'Width'), pWSlider = mk('input'), pWVal = mk('span', 'tl-val');
pWSlider.type = 'range'; pWSlider.id = 'pathWidth'; pWSlider.min = 20; pWSlider.max = 150; pWSlider.step = 5; pWSlider.value = Math.round(pathStyle.width * 100);
pWVal.textContent = `${Math.round(pathStyle.width * 100)}%`;
pWSlider.oninput = () => setPathStyle({ width: pWSlider.value / 100 });
pWRow.append(pWLab, pWSlider, pWVal); dm.append(pWRow);
const syncPathSub = () => { pOpRow.classList.toggle('dimmed', !pathOn); pWRow.classList.toggle('dimmed', !pathOn); pOpSlider.disabled = pWSlider.disabled = !pathOn; };
syncPathSub();
dm.append(mk('div', 'tl-sep'));
const planChk = chkIn(dm, 'Floor plan (M)', 'Show or hide the floor plan', st.mapOn, v => { if (v !== st.mapOn) V.toggleMap(); });
const camChk = chkIn(dm, "Robot's camera (C)", "Show or hide the robot's camera", st.camOn, v => { if (v !== st.camOn) V.toggleCam(); });
if (!T.controller && !T.rear) camChk.parentElement.classList.add('hidden');
dm.onopen = () => { planChk.checked = st.mapOn; camChk.checked = st.camOn; };

applyBright(bright.b);
V.look.cap = 0;

// ---------------- camera height (calibration, inside Display) ----------------
const LS_CAMH = 'robot360.cameraHeight' + (T.id ? ':' + T.id : '');
const camFit = (() => {   // the pipeline's camera height above the floor (median for a run with a height per frame)
  const fz = Number.isFinite(CAM.floorZ) ? CAM.floorZ : -0.58, cz = Number.isFinite(CAM.cz) ? CAM.cz : 0.615;
  if (!T.camZ || !T.camZ.length) return +(cz - fz).toFixed(3);
  const s = Array.from(T.camZ).sort((a, b) => a - b); return +(s[s.length >> 1] / 100 - fz).toFixed(3);
})();
let camH = { height: camFit, storage: 'loading' };
dm.append(mk('div', 'tl-sep'), mk('div', 'tl-lab', 'Camera height above the floor'));
const hRow = mk('div', 'tl-row'), hIn = mk('input'), hUnit = mk('span', 'tl-val', 'm'), hReset = mk('button', 'tl-small', 'Fitted');
hIn.type = 'number'; hIn.id = 'camHeight'; hIn.min = '0.2'; hIn.max = '3'; hIn.step = '0.01'; hIn.className = 'tl-num';
hIn.title = 'Height of the 360 camera lens above the floor, in metres. Measuring, notes and pins on the view use it.';
hUnit.style.minWidth = '0'; hUnit.style.textAlign = 'left';
hReset.type = 'button'; hReset.title = `Back to the height fitted to the lidar map when the run was processed (${camFit.toFixed(2)} m)`;
const hInfo = mk('div', 'tl-lab tl-camh');
const hGap = mk('span'); hGap.style.flex = '1';
hRow.append(hIn, hUnit, hGap, hReset); dm.append(hRow, hInfo);
function setCamHeight(h, save = true) {
  h = Math.round(clamp(+h, 0.2, 3) * 100) / 100; if (!Number.isFinite(h)) h = camFit;
  const dz = Math.abs(h - camFit) < 0.005 ? 0 : +(h - camFit).toFixed(3);
  camH.height = dz ? h : camFit; V.camDz = dz;
  if (document.activeElement !== hIn) hIn.value = camH.height.toFixed(2);
  hReset.disabled = !dz;
  hInfo.textContent = dz ? `Set by hand: ${dz > 0 ? '+' : '−'}${Math.round(Math.abs(dz) * 100)} cm from the fitted ${camFit.toFixed(2)} m` : 'Fitted to the lidar map when the run was processed';
  hInfo.classList.toggle('set', !!dz);
  pathCache.frame = -1; st.dirty = true; if (C && C.redraw) C.redraw();
  if (save) saveCamHeight();
}
let camSaveT = 0;
function saveCamHeight() {
  const body = { version: 1, height_m: V.camDz ? camH.height : null, fitted_m: camFit, set: new Date().toISOString() };
  try { if (V.camDz) localStorage.setItem(LS_CAMH, String(camH.height)); else localStorage.removeItem(LS_CAMH); } catch { }
  clearTimeout(camSaveT);
  if (camH.storage === 'file') camSaveT = setTimeout(() => fetch('api/camera', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); }).catch(e => { console.warn('camera height not saved to the run', e); toast('Camera height kept in this browser only (the run could not be saved)'); }), 250);
}
hIn.oninput = () => { const v = parseFloat(hIn.value); if (Number.isFinite(v) && v >= 0.2 && v <= 3) setCamHeight(v, false); };
hIn.onchange = () => { setCamHeight(parseFloat(hIn.value)); hIn.value = camH.height.toFixed(2); };
hIn.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter' || ev.key === 'Escape') { hIn.blur(); } };   // typing a number is not a viewer shortcut
hReset.onclick = ev => { ev.stopPropagation(); setCamHeight(camFit); toast(`Camera height back to the fitted ${camFit.toFixed(2)} m`); };
setCamHeight(camFit, false);
(async () => {   // the run's saved height (data/camera.json), else this browser's
  let saved = null;
  try {
    const r = await fetch('api/camera', { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(); camH.storage = 'file'; if (j && Number.isFinite(j.height_m)) saved = j.height_m;
  } catch { camH.storage = 'browser'; const v = parseFloat(localStorage.getItem(LS_CAMH) || ''); if (Number.isFinite(v)) saved = v; }
  if (saved !== null) setCamHeight(saved, false);
})();

// ---------------- update & restart (host site-viewer only; hidden on guest links and standalone viewers) ----------------
if (/^\/run\//.test(location.pathname)) {
  fetch('/api/capture/status', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Robot360-Action': 'capture' }, body: '{}' })
    .then(r => { if (r.ok) updateBtn.classList.remove('ly-hidden'); }).catch(() => { });
}
updateBtn.onclick = async () => {
  if (updateBtn.dataset.busy) return;
  if (!confirm('Get the latest code (git pull) and restart Robot360? It takes about 5 s. Recordings on the robot and the X5 are not touched.')) return;
  updateBtn.dataset.busy = '1'; updateBtn.classList.add('busy');
  const lab = updateBtn.querySelector('.ly-lab'), prevLab = lab ? lab.textContent : '';
  if (lab) lab.textContent = 'Updating';
  const undo = () => { delete updateBtn.dataset.busy; updateBtn.classList.remove('busy'); if (lab) lab.textContent = prevLab; };
  toast('Updating Robot360…', 8000);
  try { history.replaceState(null, '', '#' + viewHash()); } catch { }
  let r;
  try {
    r = await fetch('/api/capture/restart', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Robot360-Action': 'capture' }, body: '{}' }).then(x => x.json());
  } catch (e) { r = { ok: false, error: 'The server is not answering: ' + e.message }; }
  if (!r || !r.ok) { undo(); alert((r && r.error) || 'Update failed.'); return; }
  if (lab) lab.textContent = 'Restart';
  toast('Restarting Robot360…', 15000);
  await new Promise(res => setTimeout(res, 1500));
  for (let i = 0; i < 40; i++) {
    try {
      const s = await fetch('/api/capture/status', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Robot360-Action': 'capture' }, body: '{}' });
      if (s.ok) { location.reload(); return; }
    } catch { }
    await new Promise(res => setTimeout(res, 500));
  }
  undo(); alert('Reopen Robot360.cmd to finish the restart.');
};

// ---------------- 9. full screen ----------------
const fsEl = document.documentElement, fsOk = !!(fsEl.requestFullscreen || fsEl.webkitRequestFullscreen);
const isFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
function toggleFs() {
  if (isFs()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
  else { const r = (fsEl.requestFullscreen || fsEl.webkitRequestFullscreen).call(fsEl); if (r && r.catch) r.catch(() => toast('Full screen is not allowed here')); }
}
fsBtn.onclick = () => { fsBtn.blur(); toggleFs(); };
if (!fsOk) fsBtn.classList.add('hidden');
for (const e of ['fullscreenchange', 'webkitfullscreenchange']) document.addEventListener(e, () => { fsBtn.classList.toggle('on', isFs()); fsBtn.title = isFs() ? 'Leave full screen' : 'Full screen'; });
// touch screens: the help box lists gestures, and the bar has room for fingers (tools.css)
const touch = matchMedia('(pointer: coarse)').matches; if (touch) document.body.classList.add('touch');

// ---------------- 5. floor path click & smooth OpenSpace-style glide transition ----------------
const fadeCv = mk('canvas'); fadeCv.id = 'panoFade'; $('pano').after(fadeCv);
const tov = mk('canvas'); tov.id = 'tlOv'; fadeCv.after(tov);   // under the notes and measurements
let fadeTimer = 0, fadeRaf = 0, fadeId = -1;
function cancelJump() {
  clearTimeout(fadeTimer);
  cancelAnimationFrame(fadeRaf);
  fadeId = -1;
  cv.classList.remove('pano-glide', 'pano-glide-back', 'pano-gliding');
  fadeCv.classList.remove('show', 'fading', 'fade-back');
  fadeCv.style.transformOrigin = cv.style.transformOrigin = '';
}
hooks.cancelJump = cancelJump;
hooks.startJump = (id, destX, destY) => {
  if (cloudOn() || !cv.width || !cv.height || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  // Determine screen focus point & forward/backward direction for dolly-zoom crossfade
  let ox = 50, oy = 50, forward = true;
  if (NT && Number.isFinite(destX) && Number.isFinite(destY)) {
    const cam = SC.camAt(st.frame);
    const vx = destX - cam.x, vy = destY - cam.y;
    const vh = V.viewMapHeading(st.frame) * D2R;
    forward = (vx * Math.cos(vh) + vy * Math.sin(vh)) >= 0;
    const sc = SC.project([destX, destY, CAM.floorZ + 0.45]);
    const W = cv.clientWidth || innerWidth, H = cv.clientHeight || innerHeight;
    if (sc && W > 0 && H > 0) {
      ox = Math.round(clamp(sc[0] / W * 100, 22, 78));
      oy = Math.round(clamp(sc[1] / H * 100, 22, 78));
    }
  }
  const origin = `${ox}% ${oy}%`;
  try {
    V.draw();
    fadeCv.width = cv.width; fadeCv.height = cv.height;
    fadeCv.getContext('2d').drawImage(cv, 0, 0);
  } catch { return; }
  fadeCv.style.transformOrigin = origin;
  cv.style.transformOrigin = origin;
  if (!forward) fadeCv.classList.add('fade-back');
  fadeCv.classList.add('show');
  cv.classList.add(forward ? 'pano-glide' : 'pano-glide-back');
  fadeId = id;
};
// The renderer acknowledges a jump only after uploading and drawing its destination.
hooks.afterSeekDraw = id => {
  if (fadeId !== id) return;
  fadeId = -1;
  fadeRaf = requestAnimationFrame(() => {
    if (V.seekId !== id) return;
    fadeCv.classList.add('fading');
    cv.classList.add('pano-gliding');
    fadeTimer = setTimeout(cancelJump, 520);
  });
};
const MAX_JUMP_DIST = 0.85;   // max off-path distance (m) where double-clicking can jump onto the route
const SNAP_PATH_DIST = 0.36;  // within this distance of the route centreline, snap directly onto the ribbon
function floorPoint(x, y, lidar) {   // screen point -> {x, y} on the plan: lidar surface (if asked) or the floor plane
  if (!NT) return null;
  const cam = SC.camAt(st.frame), u = c2w(cam, dirToC(SC.screenToDir(x, y)));
  if (lidar) { try { const h = SC.raycast(cam, u); if (h && h.t < 30) return { x: cam.x + u[0] * h.t, y: cam.y + u[1] * h.t, z: cam.z + u[2] * h.t }; } catch { /* cloud not loaded yet */ } }
  if (u[2] > -0.04) return null;
  const t = (CAM.floorZ - cam.z) / u[2]; if (t > 25) return null;
  return { x: cam.x + u[0] * t, y: cam.y + u[1] * t, z: CAM.floorZ };
}
function nearestFrame(x, y, max = MAX_JUMP_DIST, exactMiss = true) {
  const { frames, d, min: d0 } = V.nearbyFrames(x, y, max + 0.15);
  if (d0 > max) {
    // Only a deliberate out-of-range jump needs the distance for its message.
    let dist = d0;
    if (exactMiss && !Number.isFinite(dist)) {
      for (let i = 0; i < N; i++) dist = Math.min(dist, Math.fround(Math.hypot(fx(i) - x, fy(i) - y)));
    }
    return { frame: -1, dist };
  }
  // Group candidate frames into separate passes (> 2 s apart) and keep the exact geometric closest frame in each pass,
  // so a single straight pass never drifts backward toward st.frame, while repeat loops still prefer the pass closest in time.
  const gap = Math.max(8, Math.round(2 * FPS)), passes = [];
  let cur = null;
  for (const i of frames) {
    if (d[i] > d0 + 0.15) continue;
    if (!cur || i - cur.last > gap) { cur = { best: i, dist: d[i], last: i }; passes.push(cur); }
    else { cur.last = i; if (d[i] < cur.dist) { cur.best = i; cur.dist = d[i]; } }
  }
  let best = passes[0].best, bt = Math.abs(best - st.frame);
  for (let k = 1; k < passes.length; k++) {
    const dt = Math.abs(passes[k].best - st.frame);
    if (dt < bt) { bt = dt; best = passes[k].best; }
  }
  return { frame: best, dist: d[best] };
}
const busy = () => cloudOn() || (NT && (NT.drawing || NT.card)) || (MS && MS.mode);
function goTo(p, first) {
  const nf = nearestFrame(p.x, p.y);
  if (nf.frame < 0) { toast(`Too far from the path (closest ${nf.dist.toFixed(1)} m)`); return false; }
  const tx = fx(nf.frame), ty = fy(nf.frame);
  const az = V.viewMapHeading(first ? first.frame : st.frame), moved = Math.hypot(tx - fx(st.frame), ty - fy(st.frame));
  V.seekFrame(nf.frame, { resume: false, glide: moved >= 0.3 ? { x: tx, y: ty } : null });
  V.lookAz(az, nf.frame); ring = null; drawRing();
  toast(moved < 0.3 ? 'Already here' : `Moved ${moved.toFixed(1)} m · ${fmt(nf.frame / FPS)}`, 1800);
  return true;
}
function pathHitAt(x, y) {
  if (!pathOn || !NT || !pathOnScreen().length) return null;
  let best = null, bestScore = Infinity;
  for (const s of pathScreen) {
    const dist = Math.hypot(s.sx - x, s.sy - y), hitR = Math.max(18, s.w * 0.65 + 8);
    if (dist <= hitR && dist < bestScore) { bestScore = dist; best = s; }
  }
  if (!best) return null;
  // prefer a frame closest in time when the route passes the same spot twice
  const near = nearestFrame(best.x, best.y, 0.9, false);
  const f = near.frame >= 0 ? near.frame : best.i;
  if (Math.hypot(fx(f) - fx(st.frame), fy(f) - fy(st.frame)) < 0.5) return null;
  return { frame: f, x: fx(f), y: fy(f), z: CAM.floorZ };
}
const prevPanoClick = hooks.panoClick;
hooks.panoClick = ev => {
  if (prevPanoClick && prevPanoClick(ev)) return true;
  if (busy() || !pathOn) return false;
  const hit = pathHitAt(ev.clientX, ev.clientY);
  if (hit) return goTo(hit);
  const p = floorPoint(ev.clientX, ev.clientY, false);
  if (p && Math.hypot(p.x - fx(st.frame), p.y - fy(st.frame)) > 0.75) {
    const nf = nearestFrame(p.x, p.y, MAX_JUMP_DIST, false);
    if (nf.frame >= 0 && Math.hypot(fx(nf.frame) - fx(st.frame), fy(nf.frame) - fy(st.frame)) >= 0.45) return goTo(p);
  }
  return false;
};
hooks.panoDoubleTap = (ev, first) => {
  if (busy()) return false;
  const p = floorPoint(ev.clientX, ev.clientY, true); if (!p) return false;
  if (!goTo(p, first) && first && first.playing === pv.paused) V.togglePlay();   // the first click toggled play: undo it
  return true;
};
// ---------------- the robot's path on the floor of the 360 view ----------------
// True 3D perspective floor ribbon (OpenSpace style): flat translucent blue ribbon projected on the floor plane,
// hidden behind walls (lidar wall grid), clipped cleanly at the near plane so there are no seams or round-cap blobs.
// How many plan cells lie between each cell and the nearest wall (0 = a wall, up to 255). A line of sight can then
// step over open floor instead of looking at every cell on the way. Made once for each wall map.
let clearOf = null, clear = null;
function clearance(src, isWall) {
  if (clearOf === src) return clear;
  const { w, h } = MP, d = new Uint8Array(w * h), near = (a, b) => a < b ? a : b;
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k++) {
    if (isWall(src[k])) continue;
    let m = 254;
    if (x) m = near(m, d[k - 1]);
    if (y) { m = near(m, d[k - w]); if (x) m = near(m, d[k - w - 1]); if (x < w - 1) m = near(m, d[k - w + 1]); }
    d[k] = m + 1;
  }
  for (let y = h - 1, k = w * h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--, k--) {
    let m = d[k]; if (!m) continue; m--;
    if (x < w - 1) m = near(m, d[k + 1]);
    if (y < h - 1) { m = near(m, d[k + w]); if (x) m = near(m, d[k + w - 1]); if (x < w - 1) m = near(m, d[k + w + 1]); }
    d[k] = m + 1;
  }
  clearOf = src; return clear = d;
}
function lineOfSight(x0, y0, x1, y1) {
  const walls = NT && SC.wallGrid, occ = V.occRaw; if (!walls && !occ) return true;
  const open = walls ? clearance(walls, v => v) : clearance(occ, v => v <= 100);
  const { w, h, res, origin: [ox, oy] } = MP;
  const L = Math.hypot(x1 - x0, y1 - y0), n = Math.ceil(L / (res / 2));
  for (let k = 1; k < n;) {
    const t = k / n; if (t * L < 0.5 || (1 - t) * L < 0.15) { k++; continue; }   // not the robot itself, not the floor cell of the point
    const X = Math.floor((x0 + (x1 - x0) * t - ox) / res), Y = Math.floor(h - (y0 + (y1 - y0) * t - oy) / res);
    if (X < 0 || Y < 0 || X >= w || Y >= h) { k++; continue; }
    const far = open[Y * w + X]; if (!far) return false;
    k += Math.max(1, 2 * far - 2);   // a step is at most half a cell, so none of the steps left out can reach a wall
  }
  return true;
}
let staticPathParts = null;
function buildStaticPath() {
  if (staticPathParts) return staticPathParts;
  const raw = [];
  for (let i = 0; i < N; i += 2) {
    let x = 0, y = 0, m = 0;
    for (let j = Math.max(0, i - 10); j <= Math.min(N - 1, i + 10); j++) { x += fx(j); y += fy(j); m++; }
    raw.push({ i, x: x / m, y: y / m });
  }
  if (raw.length < 2) { staticPathParts = []; return staticPathParts; }
  // 1. Spatially decimate once across the whole route so corners never wiggle as the robot moves or the camera turns.
  const minStep = 0.45, resampled = [raw[0]];
  for (let k = 1; k < raw.length - 1; k++) {
    const prev = resampled[resampled.length - 1], p = raw[k];
    if (Math.hypot(p.x - prev.x, p.y - prev.y) >= minStep) resampled.push(p);
  }
  const tail = raw[raw.length - 1], last = resampled[resampled.length - 1];
  if (Math.hypot(tail.x - last.x, tail.y - last.y) >= 0.08) resampled.push(tail);
  else resampled[resampled.length - 1] = tail;
  if (resampled.length < 2) { staticPathParts = []; return staticPathParts; }
  // 2. Split at extreme 180-deg fold-backs so an out-and-back reversal never twists the ribbon.
  const parts = [];
  let seg = [resampled[0]];
  for (let k = 1; k < resampled.length; k++) {
    if (k < resampled.length - 1) {
      const a = resampled[k - 1], b = resampled[k], c = resampled[k + 1];
      const ux = b.x - a.x, uy = b.y - a.y, vx = c.x - b.x, vy = c.y - b.y;
      const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
      if (lu > 1e-4 && lv > 1e-4 && (ux * vx + uy * vy) / (lu * lv) < -0.75) {
        seg.push(b);
        if (seg.length >= 2) parts.push(seg);
        seg = [b];
        continue;
      }
    }
    seg.push(resampled[k]);
  }
  if (seg.length >= 2) parts.push(seg);
  // 3. Apply 3 passes of Chaikin corner-cutting once globally and store static unit tangents/normals per vertex.
  const lerp = (a, b, t) => ({
    i: Math.round(a.i + (b.i - a.i) * t),
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  staticPathParts = parts.map(part => {
    let cur = part;
    for (let pass = 0; pass < 3 && cur.length >= 3; pass++) {
      const next = [cur[0]];
      for (let k = 0; k < cur.length - 1; k++) {
        next.push(lerp(cur[k], cur[k + 1], 0.25), lerp(cur[k], cur[k + 1], 0.75));
      }
      next.push(cur[cur.length - 1]);
      cur = next;
    }
    const out = [];
    for (let k = 0; k < cur.length; k++) {
      const prev = cur[Math.max(0, k - 1)], next = cur[Math.min(cur.length - 1, k + 1)];
      const dx = next.x - prev.x, dy = next.y - prev.y, L = Math.hypot(dx, dy);
      if (L < 1e-4) continue;
      const tx = dx / L, ty = dy / L;
      out.push({ i: cur[k].i, x: cur[k].x, y: cur[k].y, tx, ty, nx: -ty, ny: tx });
    }
    return out;
  }).filter(p => p.length >= 2);
  // the box around every 32 points, so that a long route is not read whole for each picture
  for (const part of staticPathParts) {
    part.boxes = [];
    for (let from = 0; from < part.length; from += 32) {
      const b = { from, to: Math.min(part.length, from + 32), x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
      for (let k = from; k < b.to; k++) { const { x, y } = part[k]; b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); }
      part.boxes.push(b);
    }
  }
  return staticPathParts;
}
function pathPoints() {   // per frame: visibility + walked state over the static pre-smoothed route
  if (pathCache.frame === st.frame && pathCache.walls === !!(NT && SC.wallGrid)) return pathCache.parts;
  const i0 = st.frame, cx = fx(i0), cy = fy(i0);
  const parts = [];   // stretches of the route within 15 m; null separates them
  for (const part of buildStaticPath()) {
    const near = [];
    for (const b of part.boxes) {
      if (Math.max(b.x0 - cx, cx - b.x1) > 15 || Math.max(b.y0 - cy, cy - b.y1) > 15) { if (near.length && near.at(-1)) near.push(null); continue; }
      for (let k = b.from; k < b.to; k++) {
        const p = part[k], d = Math.hypot(p.x - cx, p.y - cy);
        near.push(d < 0.35 || d > 15 ? null : { p, d, walked: p.i <= i0, seen: lineOfSight(cx, cy, p.x, p.y) });
      }
    }
    parts.push(near);
  }
  pathCache = { frame: i0, walls: !!(NT && SC.wallGrid), parts };
  return parts;
}
// where the drawn ribbon is on the screen, worked out when the mouse asks for it
let pathRuns = null;
function pathOnScreen() {
  if (!pathRuns) return pathScreen;
  const { items, on, hw, z } = pathRuns; pathRuns = null;
  for (const { p, d } of items) {
    const sC = on.point([p.x, p.y, z]);
    if (!sC) continue;
    const sL = on.point([p.x + p.nx * hw, p.y + p.ny * hw, z]), sR = on.point([p.x - p.nx * hw, p.y - p.ny * hw, z]);
    const w = sL && sR ? Math.hypot(sR[0] - sL[0], sR[1] - sL[1]) : Math.max(20, 48 / Math.max(0.8, d));
    pathScreen.push({ i: p.i, x: p.x, y: p.y, sx: sC[0], sy: sC[1], w, d });
  }
  return pathScreen;
}
function drawFloorPath(c) {
  pathScreen = []; pathRuns = null;
  if (!pathOn || !NT || cloudOn()) return;
  const parts = pathPoints(), z = CAM.floorZ + 0.015, on = SC.projector();
  const a = pathStyle.opacity, hw = 0.14 * pathStyle.width;
  pathRuns = { items: [], on, hw, z };
  c.save();
  c.lineJoin = 'round';
  for (const part of parts) {
    // Split this static smoothed polyline into contiguous visible spans (same walked state, not behind camera)
    const runs = [];
    let cur = null, behind = 0;
    for (let k = 0; k < part.length; k++) {
      const item = part[k];
      if (!item || !item.seen) { cur = null; behind = 0; continue; }
      const sc = on.point([item.p.x, item.p.y, z]);
      if (!sc) {
        behind++;
        if (behind > 2) { cur = null; continue; }
      } else behind = 0;
      if (!cur || cur.walked !== item.walked) {
        cur = { walked: item.walked, items: [] };
        runs.push(cur);
      }
      cur.items.push(item);
    }
    for (const run of runs) {
      if (run.items.length < 2) continue;
      const left3 = [], right3 = [];
      for (let k = 0; k < run.items.length; k++) {
        const { p } = run.items[k];
        const Lp = [p.x + p.nx * hw, p.y + p.ny * hw, z], Rp = [p.x - p.nx * hw, p.y - p.ny * hw, z];
        // Guard against inner-edge fold-back on very tight turns at maximum width
        const pL = left3[left3.length - 1], pR = right3[right3.length - 1];
        if (!pL || (Lp[0] - pL[0]) * p.tx + (Lp[1] - pL[1]) * p.ty >= -0.01) left3.push(Lp);
        if (!pR || (Rp[0] - pR[0]) * p.tx + (Rp[1] - pR[1]) * p.ty >= -0.01) right3.push(Rp);
        pathRuns.items.push(run.items[k]);
      }
      if (left3.length < 2 || right3.length < 2) continue;
      const worldPoly = [...left3, ...right3.reverse()];
      const poly = on.poly(worldPoly);
      if (!poly || poly.length < 3) continue;
      c.beginPath();
      poly.forEach((pt, idx) => idx ? c.lineTo(pt[0], pt[1]) : c.moveTo(pt[0], pt[1]));
      c.closePath();
      c.fillStyle = run.walked ? `rgba(48,138,245,${(a * 0.66).toFixed(2)})` : `rgba(76,168,255,${(a * 0.56).toFixed(2)})`;
      c.fill();
      c.lineWidth = 1.2;
      c.strokeStyle = `rgba(180,224,255,${(a * 0.42).toFixed(2)})`;
      c.stroke();
    }
  }
  c.restore();
}
function setPath(on) { pathOn = on; pathChk.checked = on; syncPathSub(); try { localStorage.setItem(LS_PATH, on ? '1' : '0'); } catch { } drawRing(); }
function setPathStyle(patch) {
  if (patch.opacity !== undefined) { pathStyle.opacity = clamp(patch.opacity, 0.2, 1); pOpSlider.value = Math.round(pathStyle.opacity * 100); pOpVal.textContent = `${Math.round(pathStyle.opacity * 100)}%`; }
  if (patch.width !== undefined) { pathStyle.width = clamp(patch.width, 0.2, 1.5); pWSlider.value = Math.round(pathStyle.width * 100); pWVal.textContent = `${Math.round(pathStyle.width * 100)}%`; }
  try { localStorage.setItem(LS_PATH_STYLE, JSON.stringify(pathStyle)); } catch { }
  drawRing();
}

// the ring on the floor under the mouse (snaps to the ribbon with a directional arrow, or points to the nearest jump target off-path)
let ring = null, mouse = null;
function pathTangent(f) {
  const a = clampF(f - 6), b = clampF(f + 6), dx = fx(b) - fx(a), dy = fy(b) - fy(a), L = Math.hypot(dx, dy);
  return L > 0.02 ? [dx / L, dy / L] : [Math.cos(fh(f) * D2R), Math.sin(fh(f) * D2R)];
}
function drawFloorDisc(c, x, y, r, z, fill, stroke, lw) {
  const circle3 = [];
  for (let k = 0; k < 40; k++) { const ang = k / 40 * 2 * Math.PI; circle3.push([x + r * Math.cos(ang), y + r * Math.sin(ang), z]); }
  const pts = SC.projectPoly(circle3);
  if (!pts || pts.length < 3) return false;
  c.beginPath(); pts.forEach((q, k) => k ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.closePath();
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.lineWidth = lw; c.strokeStyle = stroke; c.stroke(); }
  return true;
}
function drawFloorArrow(c, x, y, dir, scale, z, wing = 0.11) {
  const [tx, ty] = dir, nx = -ty, ny = tx;
  const arrow3 = [
    [x + tx * 0.17 * scale, y + ty * 0.17 * scale, z],
    [x - tx * 0.09 * scale + nx * wing * scale, y - ty * 0.09 * scale + ny * wing * scale, z],
    [x - tx * 0.025 * scale, y - ty * 0.025 * scale, z],
    [x - tx * 0.09 * scale - nx * wing * scale, y - ty * 0.09 * scale - ny * wing * scale, z],
  ];
  const ap = SC.projectPoly(arrow3);
  if (!ap || ap.length < 3) return;
  c.beginPath(); ap.forEach((q, k) => k ? c.lineTo(q[0], q[1]) : c.moveTo(q[0], q[1])); c.closePath();
  c.fillStyle = 'rgba(255,255,255,.96)';
  c.fill();
}
function drawRing() {
  const dpr = Math.min(devicePixelRatio || 1, 2), W = tov.clientWidth || innerWidth, H = tov.clientHeight || innerHeight;
  if (tov.width !== Math.round(W * dpr) || tov.height !== Math.round(H * dpr)) { tov.width = Math.round(W * dpr); tov.height = Math.round(H * dpr); }
  const c = tov.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, W, H);
  drawFloorPath(c);
  if (!ring || !ring.ok || !NT || busy()) return;
  const z = CAM.floorZ + 0.02;
  c.save();
  c.shadowColor = 'rgba(0,18,36,.45)'; c.shadowBlur = 6;
  if (ring.onPath) {
    drawFloorDisc(c, ring.x, ring.y, 0.28, z, 'rgba(255,255,255,.22)', 'rgba(255,255,255,.95)', 2.5);
    if (ring.dir) drawFloorArrow(c, ring.x, ring.y, ring.dir, 1, z, 0.115);
  } else if (ring.tx !== null && ring.ty !== null) {
    // landing marker on the nearest point of the blue ribbon
    drawFloorDisc(c, ring.tx, ring.ty, 0.16, z, 'rgba(255,255,255,.22)', 'rgba(255,255,255,.92)', 2);
    drawFloorDisc(c, ring.tx, ring.ty, 0.05, z, 'rgba(255,255,255,.98)', null, 0);
    // cursor ring with sleek 3D floor arrow aimed perpendicularly toward the landing marker (scales 1:1 with the ring)
    drawFloorDisc(c, ring.x, ring.y, 0.2, z, 'rgba(255,255,255,.15)', 'rgba(255,255,255,.9)', 2.1);
    if (ring.dir) drawFloorArrow(c, ring.x, ring.y, ring.dir, 0.74, z, 0.09);
  }
  c.restore();
}
function updateRing() {
  const inPano = mouse && mouse.x >= 0 && mouse.y >= 0 && mouse.x <= (cv.clientWidth || innerWidth) && mouse.y <= (cv.clientHeight || innerHeight);
  if (!inPano || busy() || drawingDrag) {
    if (ring && ring.onPath && cv.style.cursor === 'pointer') cv.style.cursor = '';
    ring = null; drawRing(); return;
  }
  const hit = pathOn ? pathHitAt(mouse.x, mouse.y) : null;
  if (hit) {
    ring = { x: hit.x, y: hit.y, z: hit.z, ok: true, onPath: true, frame: hit.frame, tx: hit.x, ty: hit.y, dir: pathTangent(hit.frame) };
    cv.title = `Click to jump here · ${fmt(hit.frame / FPS)}`;
    if (!cv.style.cursor || cv.style.cursor === 'pointer') cv.style.cursor = 'pointer';
    drawRing(); return;
  }
  const p = floorPoint(mouse.x, mouse.y, false);
  if (p && Math.hypot(p.x - fx(st.frame), p.y - fy(st.frame)) > 0.75) {
    const nf = nearestFrame(p.x, p.y, MAX_JUMP_DIST, false);
    if (nf.frame >= 0 && Math.hypot(fx(nf.frame) - fx(st.frame), fy(nf.frame) - fy(st.frame)) >= 0.45) {
      const tx = fx(nf.frame), ty = fy(nf.frame);
      if (pathOn && nf.dist <= SNAP_PATH_DIST) {
        // close to the ribbon: snap directly onto the line so two rings never overlap
        ring = { x: tx, y: ty, z: p.z, ok: true, onPath: true, frame: nf.frame, tx, ty, dir: pathTangent(nf.frame) };
        cv.title = `Click to jump here · ${fmt(nf.frame / FPS)}`;
        if (!cv.style.cursor || cv.style.cursor === 'pointer') cv.style.cursor = 'pointer';
        drawRing(); return;
      }
      const dx = tx - p.x, dy = ty - p.y, L = Math.hypot(dx, dy);
      ring = { ...p, ok: true, onPath: false, frame: nf.frame, tx, ty, dir: L > 0.05 ? [dx / L, dy / L] : null };
      cv.title = `Click to jump to nearest point · ${fmt(nf.frame / FPS)}`;
      if (!cv.style.cursor || cv.style.cursor === 'pointer') cv.style.cursor = 'pointer';
      drawRing(); return;
    } else {
      ring = null;
    }
  } else {
    ring = null;
  }
  if (cv.style.cursor === 'pointer' && !(NT && NT.shown.length && cv.title === '')) cv.style.cursor = '';
  cv.title = '';
  drawRing();
}

// ---------------- minimap bottom-left corner drag resize ----------------
const mapResize = $('mapResize');
if (mapResize && V.mv) {
  let rDrag = null;
  mapResize.addEventListener('pointerdown', ev => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    ev.preventDefault(); ev.stopPropagation();
    const r = $('map').getBoundingClientRect();
    rDrag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, w: r.width, h: r.height };
    mapResize.classList.add('active');
    try { mapResize.setPointerCapture(ev.pointerId); } catch { }
  });
  mapResize.addEventListener('pointermove', ev => {
    if (!rDrag || ev.pointerId !== rDrag.id) return;
    const minW = Math.max(160, V.mapMinW ? V.mapMinW() : 160);
    const maxW = Math.max(minW, innerWidth - 24), maxH = Math.max(120, innerHeight - V.barH() - 56);
    const w = Math.round(clamp(rDrag.w + (rDrag.x - ev.clientX), minW, maxW));
    const h = Math.round(clamp(rDrag.h + (ev.clientY - rDrag.y), 120, maxH));
    V.mv.big = false; V.mv.custom = { w, h };
    V.sizeMap(); V.drawMap();
    if (V.updateMapBtns) V.updateMapBtns();
    if (hooks.resize) hooks.resize();
  });
  const endResize = ev => {
    if (!rDrag || ev.pointerId !== rDrag.id) return;
    rDrag = null; mapResize.classList.remove('active');
    try { if (V.mv.custom) localStorage.setItem(LS_MAP_SIZE, JSON.stringify(V.mv.custom)); } catch { }
    if (V.saveMapView) V.saveMapView(true);
  };
  mapResize.addEventListener('pointerup', endResize);
  mapResize.addEventListener('pointercancel', endResize);
  mapResize.addEventListener('dblclick', ev => {
    ev.stopPropagation();
    V.mv.big = false; V.mv.custom = null;
    try { localStorage.removeItem(LS_MAP_SIZE); } catch { }
    V.sizeMap(); V.drawMap();
    if (V.saveMapView) V.saveMapView(true);
    if (V.updateMapBtns) V.updateMapBtns();
    if (hooks.resize) hooks.resize();
    toast('Floor plan size reset', 1500);
  });
}
let drawingDrag = false;
cv.addEventListener('pointermove', ev => {
  if (ev.pointerType !== 'mouse') return;
  drawingDrag = !!ev.buttons;
  mouse = { x: ev.clientX, y: ev.clientY };
  // During a pan the panorama render already draws the ribbon and ring.
  if (!drawingDrag || !st.dirty) updateRing();
});
cv.addEventListener('pointerleave', () => { mouse = null; updateRing(); });
const prevDraw = hooks.afterDraw; hooks.afterDraw = () => { if (prevDraw) prevDraw(); if (mouse) updateRing(); else { ring = null; drawRing(); } };
addEventListener('resize', drawRing);

// ---------------- 2. floor-plan hover preview ----------------
const TH = T.thumbs || null;   // { dir, fps, w, h, n } written by the pipeline
const thumbFps = TH?.fps || 1;
const thumbMax = TH ? TH.n - 1 : Math.floor((T.frames - 1) / FPS);
const prevCv = mk('canvas'); prevCv.width = 240; prevCv.height = 135; const pctx = prevCv.getContext('2d');
const thumbs = new Map();
let prevFrame = -1, activeThumb = -1, decodeTimer = 0;
function loadThumb(k) {
  const cached = thumbs.get(k);
  if (cached && (!cached.retryAt || performance.now() < cached.retryAt)) return cached;
  const e = { img: new Image(), data: null, missing: false, retryAt: 0 };
  thumbs.set(k, e);
  const refresh = () => { if (k === activeThumb && thumbs.get(k) === e) renderPreview(prevFrame); };
  e.img.onload = () => {
    if (thumbs.get(k) !== e) return;
    const c = mk('canvas'); c.width = e.img.naturalWidth; c.height = e.img.naturalHeight; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(e.img, 0, 0); e.data = x.getImageData(0, 0, c.width, c.height); refresh();
  };
  e.img.onerror = () => { e.missing = true; refresh(); };
  if (TH) e.img.src = `${TH.dir}/${String(k).padStart(5, '0')}.jpg`;
  else e.missing = true;
  if (thumbs.size > 40) thumbs.delete(thumbs.keys().next().value);
  return e;
}
let lastPreview = null;
function renderPreview(f) {
  prevFrame = f;
  const k = clamp(Math.round(f / FPS * thumbFps), 0, thumbMax);
  if (k !== activeThumb) clearTimeout(decodeTimer);
  activeThumb = k;
  const e = loadThumb(k);
  // Prefetch JPEGs only. A missing neighbour must never start a video decode.
  if (TH) for (const j of [k - 1, k + 1]) if (j >= 0 && j <= thumbMax) loadThumb(j);
  // Missing thumbnails require a server-side video decode. Wait for the
  // pointer to settle, and never start that work after the preview closes.
  if (e.missing && !e.decoding) {
    clearTimeout(decodeTimer);
    decodeTimer = setTimeout(() => {
      if (activeThumb !== k || thumbs.get(k) !== e || !prevCv.isConnected || !prevCv.offsetWidth) return;
      e.missing = false; e.decoding = true;
      e.img.onerror = () => {
        e.decoding = false; e.retryAt = performance.now() + 5000;
        if (activeThumb === k && thumbs.get(k) === e) renderPreview(prevFrame);
      };
      e.img.src = 'thumb?s=' + k / thumbFps + '&decode=1';
    }, 120);
  }
  const W = 240, H = 135;
  if (!e.data) { lastPreview = null; pctx.fillStyle = '#15181f'; pctx.fillRect(0, 0, W, H); pctx.fillStyle = '#9aa1ad'; pctx.font = '12px Segoe UI'; pctx.textAlign = 'center'; pctx.fillText(e.retryAt ? 'no preview' : 'loading…', W / 2, H / 2); pctx.textAlign = 'start'; return; }
  const y = V.viewLon(f) * D2R, p = clamp(st.pitch, -25, 25) * D2R, tx = Math.tan(45 * D2R), ty = tx * H / W;
  if (lastPreview?.data === e.data && lastPreview.y === y && lastPreview.p === p) return;
  lastPreview = { data: e.data, y, p };
  const { width: sw, height: sh, data: src } = e.data, out = pctx.createImageData(W, H), o = out.data;
  const cy = Math.cos(y), sy = Math.sin(y), cp = Math.cos(p), sp = Math.sin(p);
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {   // same projection as the viewer's shader
    const dx = ((i + 0.5) / W * 2 - 1) * tx, dy = (1 - (j + 0.5) / H * 2) * ty, L = Math.hypot(dx, dy, 1);
    let ax = dx / L, ay = dy / L, az = 1 / L;
    const by = ay * cp + az * sp, bz = -ay * sp + az * cp; ay = by; az = bz;
    const cx = ax * cy + az * sy, cz = -ax * sy + az * cy;
    const lon = Math.atan2(cx, cz), lat = Math.asin(clamp(ay, -1, 1));
    const u = (Math.floor((lon / (2 * Math.PI) + 0.5) * sw) % sw + sw) % sw, v = clamp(Math.floor((0.5 - lat / Math.PI) * sh), 0, sh - 1), s = 4 * (v * sw + u), d = 4 * (j * W + i);
    o[d] = src[s]; o[d + 1] = src[s + 1]; o[d + 2] = src[s + 2]; o[d + 3] = 255;
  }
  pctx.putImageData(out, 0, 0);
}
hooks.pathPreview = f => { renderPreview(f); return prevCv; };
hooks.roomAt = (x, y, sep) => { const r = roomAt(x, y); return r ? sep + r.name : ''; };

// ---------------- keys, help ----------------
const prevKey = hooks.keydown;
hooks.keydown = ev => {
  if (prevKey && prevKey(ev)) return true;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  if ((ev.key === 's' || ev.key === 'S') && !busy()) { savePicture(); return true; }
  if ((ev.key === 'w' || ev.key === 'W') && !busy()) { setPath(!pathOn); toast(pathOn ? 'Path on the floor shown' : 'Path on the floor hidden', 1500); return true; }
  if (ev.key === 'Escape') closeMenus();
  return false;
};
const helpT = $('helpBox').querySelector('table');
const helpRow = (k, t) => { const tr = mk('tr'); tr.append(mk('td', '', k), mk('td', '', t)); helpT.append(tr); };
helpRow('path click', 'click anywhere on or near the blue floor ribbon to jump straight there');
helpRow('S', 'save a picture of the view (Share menu: link to this view, full 360 frame, one-page PDF)');
helpRow('plan', 'wheel or pinch zooms, drag pans, ↻ rotates 90°, ⤢ enlarges, drag the bottom-left corner to resize; hover the path for a picture of that spot');
helpRow('W', 'show / hide the robot\'s path on the floor (opacity & width in Display)');
helpRow('Tape check', 'Measurements list: type real lengths taped on site, see how far off the viewer is, print a tape sheet');
helpRow('Display', 'brightness, path on the floor, floor plan, robot\'s camera, camera height (if the X5 mast was moved)');
if (touch) { helpRow('tablet', 'one finger turns, two fingers zoom, tap plays / pauses, double-tap goes there'); }

window.__tools = { menuButton, menuItem: item, addMenu: m => menus.push(m), closeMenus, placeMenu, setCamHeight, get camHeight() { return camH.height; }, camFit, toast, logoCanvas, copyLink, viewHash, viewLink, applyHash, savePicture, save360, printView, printSheet, viewCanvas, planCrop, applyBright, autoBright, meanLuma, setCover, setPath, setPathStyle, get pathStyle() { return pathStyle; }, get pathOn() { return pathOn; }, pathPoints, pathHitAt, toggleFs, floorPoint, nearestFrame, goTo, hooksPreview: () => hooks.pathPreview, renderPreview, get bright() { return bright; }, get ring() { return ring; } };
})();
