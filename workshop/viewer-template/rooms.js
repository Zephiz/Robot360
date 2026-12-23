// rooms.js - named rooms (zones) on the floor plan.
// "Rooms" on the plan's header: click the corners of a room on the plan, double-click (or Enter) to close it, type its
// name. Click a room while in Rooms mode to rename or delete it. Rooms show on the plan, the HUD says which room the
// robot is in, and notes get their room (filter and report in notes.js, picture stamp and PDF in tools.js).
// Stored by serve.mjs in data/rooms.json; in the site viewer per floor in site.json, shared by every run on the floor.
(() => {
'use strict';
const V = window.__viewer; if (!V || !V.hooks) return;
const { T, hooks, st, fx, fy, mapCv } = V;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const LS = 'robot360.rooms.v1' + (T.id ? ':' + T.id : '');
const COLORS = ['#4fb3ff', '#ffb347', '#7bd88f', '#ce93d8', '#ff6b5a', '#80cbc4', '#ffd24f', '#f78fb3'];
let doc = { version: 1, items: [] }, storage = 'loading';
let mode = false, pts = [], hover = null, edit = null;   // edit: { room, isNew }

const inPoly = (x, y, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
const area = poly => Math.abs(poly.reduce((s, p, i) => { const q = poly[(i + 1) % poly.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
function at(x, y) {   // the smallest room holding the point (rooms may nest: "plant room" inside "level 3 east")
  let best = null; for (const r of doc.items) if (inPoly(x, y, r.pts) && (!best || area(r.pts) < area(best.pts))) best = r; return best;
}
const colorOf = r => COLORS[doc.items.indexOf(r) % COLORS.length];
const centroid = poly => { let x = 0, y = 0; for (const p of poly) { x += p[0]; y += p[1]; } return [x / poly.length, y / poly.length]; };

// ---------------- drawing on a plan (the viewer's, or tools.js's print crop) ----------------
function drawOn(ctx, X, Y, opts = {}) {
  ctx.save(); ctx.font = '600 11px Segoe UI, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const r of doc.items) {
    const c = colorOf(r), sel = edit && edit.room === r;
    ctx.beginPath(); r.pts.forEach((p, k) => k ? ctx.lineTo(X(p[0]), Y(p[1])) : ctx.moveTo(X(p[0]), Y(p[1]))); ctx.closePath();
    ctx.globalAlpha = sel ? 0.3 : 0.13; ctx.fillStyle = c; ctx.fill(); ctx.globalAlpha = sel ? 1 : 0.6; ctx.lineWidth = sel ? 2 : 1.2; ctx.strokeStyle = c;
    if (!sel) ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    if (opts.labels !== false && r.name) {
      const [cx, cy] = centroid(r.pts), tx = X(cx), ty = Y(cy), w = ctx.measureText(r.name).width + 8;
      const rot = opts.rot ? -opts.rot * Math.PI / 180 : 0;
      ctx.save(); ctx.translate(tx, ty); if (rot) ctx.rotate(rot);
      ctx.fillStyle = 'rgba(10,12,16,.75)'; ctx.fillRect(-w / 2, -8, w, 16); ctx.fillStyle = c; ctx.fillText(r.name, 0, 0);
      ctx.restore();
    }
  }
  ctx.restore();
}
const prevBefore = hooks.beforePath;
hooks.beforePath = ctx => {
  if (prevBefore) prevBefore(ctx);
  drawOn(ctx, V.msx, V.msy, { rot: V.mv ? V.mv.rot : 0 });
  if (mode && pts.length) {   // the room being drawn
    const all = hover ? [...pts, hover] : pts;
    ctx.beginPath(); all.forEach((p, k) => k ? ctx.lineTo(V.msx(p[0]), V.msy(p[1])) : ctx.moveTo(V.msx(p[0]), V.msy(p[1])));
    if (all.length > 2) ctx.closePath();
    ctx.fillStyle = 'rgba(79,179,255,.15)'; ctx.fill(); ctx.strokeStyle = '#4fb3ff'; ctx.lineWidth = 2; ctx.stroke();
    for (const p of pts) { ctx.beginPath(); ctx.arc(V.msx(p[0]), V.msy(p[1]), 3.5, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); }
  }
};

// ---------------- the HUD's room line ----------------
const hudRow = mk('div', 'row hidden'); hudRow.id = 'hRoomRow'; hudRow.append('Room ', mk('b')); hudRow.lastChild.id = 'hRoom';
$('hud').append(hudRow);
let lastRoom;
function updateHud() {
  const r = at(fx(st.frame), fy(st.frame)), name = r ? r.name || '(no name)' : null;
  if (name === lastRoom) return; lastRoom = name;
  hudRow.classList.toggle('hidden', !doc.items.length); $('hRoom').textContent = name || 'none';
}
const prevMap = hooks.afterMap; hooks.afterMap = ctx => { if (prevMap) prevMap(ctx); updateHud(); };

// ---------------- rooms mode on the plan ----------------
const btn = mk('button', '', 'Rooms'); btn.id = 'mapRooms'; btn.type = 'button'; btn.title = 'Draw and name rooms on the plan';
$('mapBtns').prepend(btn);
const bar = mk('div', 'rm-bar hidden'); $('mapPanel').append(bar);
function setMode(on) {
  mode = on; pts = []; hover = null; btn.classList.toggle('on', on); mapCv.classList.toggle('rm-draw', on);
  if (on && !st.mapOn) V.toggleMap();
  if (!on) closeEdit(); paintBar(); V.drawMap();
}
function paintBar() {
  bar.innerHTML = ''; bar.classList.toggle('hidden', !mode);
  if (!mode) return;
  if (edit) {
    const inp = mk('input'); inp.type = 'text'; inp.placeholder = 'Room name, e.g. Plant room'; inp.value = edit.room.name || ''; inp.maxLength = 60;
    const ok = mk('button', 'primary', edit.isNew ? 'Save room' : 'Rename'), del = mk('button', 'danger', edit.isNew ? 'Discard' : 'Delete'), x = mk('button', '', 'Cancel');
    ok.onclick = () => { edit.room.name = inp.value.trim(); if (edit.isNew) doc.items.push(edit.room); save(); closeEdit(); };
    del.onclick = () => { if (!edit.isNew) { doc.items = doc.items.filter(r => r !== edit.room); save(); } closeEdit(); };
    x.onclick = closeEdit;
    inp.onkeydown = ev => { ev.stopPropagation(); if (ev.key === 'Enter') ok.click(); if (ev.key === 'Escape') x.click(); };
    bar.append(inp, mk('div', 'rm-btns')); bar.lastChild.append(ok, del, x); setTimeout(() => inp.focus(), 0);
  } else {
    bar.append(mk('div', 'rm-help', pts.length ? `${pts.length} corner${pts.length > 1 ? 's' : ''}: double-click or Enter closes the room, Backspace removes the last corner`
      : 'Click the corners of a room on the plan. Click an existing room to rename or delete it.'));
    const done = mk('button', '', 'Done'); done.onclick = () => setMode(false); bar.append(done);
  }
  [...bar.querySelectorAll('button')].forEach(b => b.type = 'button');
  if (hooks.resize) hooks.resize();
}
function closeEdit() { edit = null; pts = []; paintBar(); V.drawMap(); }
function finish() {
  if (pts.length < 3) { pts = []; paintBar(); V.drawMap(); return; }
  edit = { room: { id: Math.random().toString(36).slice(2, 10), name: '', pts: pts.map(p => [+p[0].toFixed(2), +p[1].toFixed(2)]) }, isNew: true };
  pts = []; hover = null; paintBar(); V.drawMap();
}
const worldAt = ev => { const r = mapCv.getBoundingClientRect(), w = V.mapToWorld(ev.clientX - r.left, ev.clientY - r.top); return [w.x, w.y]; };
const prevClick = hooks.mapClick;
hooks.mapClick = ev => {
  if (!mode) return prevClick ? prevClick(ev) : false;
  if (edit) return true;
  const p = worldAt(ev);
  if (!pts.length) { const r = at(p[0], p[1]); if (r) { edit = { room: r, isNew: false }; paintBar(); V.drawMap(); return true; } }
  const last = pts[pts.length - 1]; if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.05) pts.push(p);
  paintBar(); V.drawMap(); return true;
};
const prevDbl = hooks.mapDblClick;
hooks.mapDblClick = ev => { if (!mode || edit) return prevDbl ? prevDbl(ev) : false; finish(); return true; };
mapCv.addEventListener('pointermove', ev => { if (mode && pts.length && !edit) { hover = worldAt(ev); V.drawMap(); } });
const prevTip = hooks.mapTip;
hooks.mapTip = ev => { if (mode) return pts.length ? null : (r => r ? `${r.name || '(no name)'}: click to rename or delete` : null)(at(...worldAt(ev))); return prevTip ? prevTip(ev) : null; };
const prevKey = hooks.keydown;
hooks.keydown = ev => {
  if (mode && !edit) {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(); return true; }
    if (ev.key === 'Backspace') { ev.preventDefault(); pts.pop(); paintBar(); V.drawMap(); return true; }
    if (ev.key === 'Escape') { if (pts.length) { pts = []; paintBar(); V.drawMap(); } else setMode(false); return true; }
  }
  return prevKey ? prevKey(ev) : false;
};
btn.onclick = () => { btn.blur(); setMode(!mode); };

// ---------------- load / save ----------------
async function load() {
  try {
    const r = await fetch('api/rooms', { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') || '').includes('json')) throw new Error('no rooms api');
    const j = await r.json(); doc = { version: 1, items: (j.items || []).filter(q => q && Array.isArray(q.pts) && q.pts.length >= 3) }; storage = 'file';
  } catch {
    storage = 'browser'; try { const j = JSON.parse(localStorage.getItem(LS) || 'null'); if (j && Array.isArray(j.items)) doc = j; } catch { }
  }
  lastRoom = undefined; V.drawMap(); if (window.__notes && window.__notes.refresh) window.__notes.refresh();
}
let saveT = 0, unsaved = false;
const say = () => { const N = window.__notes; if (N) N.toast(N.viewOnly() ? N.refusal('your change to the rooms is') : 'Could not save the rooms. Your change is only on this page.', 8000); };
function save() {
  lastRoom = undefined; V.drawMap(); if (window.__notes && window.__notes.refresh) window.__notes.refresh();
  clearTimeout(saveT); saveT = setTimeout(async () => {
    try { localStorage.setItem(LS, JSON.stringify(doc)); } catch { }
    if (storage !== 'file') { if (unsaved) say(); return; }
    try { const r = await fetch('api/rooms', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(doc) }); if (!r.ok) throw new Error(r.status); }
    catch (e) { console.warn('rooms not saved', e); storage = 'browser'; unsaved = true; say(); }
  }, 200);
}
window.__rooms = { at, drawOn, get doc() { return doc; }, get storage() { return storage; }, setMode, finish, load, get mode() { return mode; } };
load();
})();
