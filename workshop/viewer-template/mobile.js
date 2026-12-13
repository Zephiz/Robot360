// mobile.js - phones and tablets (loaded after layout.js; the styles are in mobile.css).
// A phone is a screen whose shorter side is under 520 px, either way round:
//  - portrait (body.phone-p): the icon rail becomes a row along the bottom (scrolls sideways), the play bar sits above
//    it, the run box goes top left beside a smaller floor plan, menus and lists open as sheets above the bar
//  - landscape (body.phone-l): a slim icon rail on the left (no labels, scrolls up and down), the plan top right
//  - both: zoom by pinching (the zoom buttons go), the robot camera inset starts hidden (Display menu or C shows it),
//    the notch and the home bar are kept clear (safe areas)
// Turning the phone keeps the zoom: the field of view across the longer side stays the same, so things stay the same
// size on the screen. On a portrait screen the view opens with 90 deg up and down instead of across.
// Tablets keep the desktop layout with finger-sized buttons (tools.css, layout.css: body.touch).
// Point cloud on a touch screen: pinch zooms, two fingers move (like right-drag with a mouse).
(() => {
'use strict';
const V = window.__viewer; if (!V || !V.hooks) return;
const { st, D2R } = V;
const $ = id => document.getElementById(id);
const root = document.documentElement, body = document.body;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PHONE = 520;
const px = n => Math.round(n) + 'px';

// ---------------- which screen ----------------
let kind = '', lastW = innerWidth, lastH = innerHeight;
const kindOf = (w, h) => Math.min(w, h) < PHONE ? (h > w ? 'phone-p' : 'phone-l') : '';
function setKind() {
  const k = kindOf(innerWidth, innerHeight); if (k === kind) return false;
  kind = k;
  body.classList.toggle('phone', !!k); body.classList.toggle('phone-p', k === 'phone-p'); body.classList.toggle('phone-l', k === 'phone-l');
  return true;
}
// the field of view across the longer side stays the same when the screen turns (st.fov is always across)
function keepFov(pw, ph, w, h) {
  if ((pw > ph) === (w > h) || !pw || !ph || !w || !h) return;
  const t = Math.tan(st.fov * D2R / 2) * Math.max(pw, ph) / pw;
  st.fov = clamp(2 * Math.atan(t * w / Math.max(w, h)) / D2R, 30, 120); st.dirty = true; V.updateHud();
}

// ---------------- sizes the styles need: rail, plan, run bar of the site viewer ----------------
const rail = $('lyRail'), plan = $('mapPanel'), bar = $('bar');
const setVar = (n, v) => { if (root.style.getPropertyValue(n) !== v) root.style.setProperty(n, v); };
function measure() {
  setVar('--railH', px(rail && kind === 'phone-p' ? rail.offsetHeight : 0));
  setVar('--planW', px(plan && !plan.classList.contains('hidden') ? plan.offsetWidth : 0));
  const rb = $('rpBar'), row = rb && kind && rb.getClientRects().length ? rb.offsetHeight + 6 : 0;
  // Keep the portrait badge slot even in Cloud so the map and clock stay put.
  setVar('--topH', px(row + (kind === 'phone-p' ? 26 : 0)));
  // the play bar moved (portrait: above the rail): tell everything that sits on it
  const h = Math.round(innerHeight - bar.getBoundingClientRect().top + 10);
  if (root.style.getPropertyValue('--barH') !== h + 'px') { setVar('--barH', h + 'px'); if (V.hooks.resize) V.hooks.resize(); }
}
const ro = new ResizeObserver(() => measure());
for (const el of [rail, plan, bar]) if (el) ro.observe(el);
new MutationObserver(() => measure()).observe(plan, { attributes: true, attributeFilter: ['class'] });
// the site viewer's run bar (run-panel.js) is added after this script
const watchRp = new MutationObserver(() => { const rb = $('rpBar'); if (rb) { ro.observe(rb); watchRp.disconnect(); measure(); } });
watchRp.observe(body, { childList: true });

function relayout() {
  V.sizeMap(); V.drawMap();
  measure();
  if (V.hooks.resize) V.hooks.resize();
}
addEventListener('resize', () => {
  const w = innerWidth, h = innerHeight;
  keepFov(lastW, lastH, w, h); lastW = w; lastH = h;
  setKind(); relayout();
  setTimeout(relayout, 300);   // a phone reports the new size in steps while it turns
});

// ---------------- start ----------------
setKind();
const linked = /(^|[#&])(view|at|note)=/.test(location.hash);   // a shared link or a note sets its own view
if (!linked && innerHeight > innerWidth) keepFov(innerHeight, innerWidth, innerWidth, innerHeight);
if (kind && st.camOn && V.toggleCam) V.toggleCam();   // the robot camera inset: off on a phone until asked for
relayout();
// the measurement list opens by itself when a run has measurements; on a phone it would cover the view: keep it
// closed at the start (it opens when measuring stops, or with the ruler)
const ms = $('msPanel'), t0 = performance.now();
if (ms && kind) { const keep = () => { if (performance.now() - t0 < 6000 && !ms.classList.contains('hidden')) ms.classList.add('hidden'); };
  keep(); const mo = new MutationObserver(keep); mo.observe(ms, { attributes: true, attributeFilter: ['class'] }); setTimeout(() => mo.disconnect(), 6000); }

// ---------------- point cloud: two fingers ----------------
// cloudview.js turns with one finger; here a pinch zooms and two fingers move. The two-finger move is handed to the
// cloud as a right-button drag (its own "move" gesture), so it moves exactly as with a mouse.
const C = window.__cloud, ccv = C && (C.canvas || $('cloudCv'));
if (ccv) {
  const tp = new Map(); let g = null, own = false;
  const mid = () => { const [a, b] = [...tp.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) }; };
  const send = (type, id, p) => { own = true; try { ccv.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: p.x, clientY: p.y, button: 2, buttons: 2, bubbles: true, cancelable: true })); } finally { own = false; } };
  const zoom = k => { if (C.zoom) C.zoom(k); else if (C.follow) V.zoom(k); else if (C.cam) C.cam.dist = clamp(C.cam.dist * k, 0.5, 250); if (C.redraw) C.redraw(); };
  ccv.addEventListener('pointerdown', ev => {
    if (own || ev.pointerType !== 'touch') return;
    tp.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (tp.size === 2) {
      ev.stopImmediatePropagation();
      const m = mid(), first = [...tp.keys()][0];
      g = { id: first, ...m }; send('pointerdown', first, m);   // the one-finger turn becomes a move (right-drag) from the middle
    } else if (tp.size > 2) ev.stopImmediatePropagation();
  }, true);
  ccv.addEventListener('pointermove', ev => {
    if (own || ev.pointerType !== 'touch' || !tp.has(ev.pointerId)) return;
    tp.get(ev.pointerId).x = ev.clientX; tp.get(ev.pointerId).y = ev.clientY;
    if (!g) return;
    ev.stopImmediatePropagation();
    const m = mid();
    if (g.d > 10 && m.d > 10) zoom(g.d / m.d);
    send('pointermove', g.id, m); g.x = m.x; g.y = m.y; g.d = m.d;
  }, true);
  const up = ev => {
    if (own || ev.pointerType !== 'touch') return;
    tp.delete(ev.pointerId);
    if (!g) return;
    ev.stopImmediatePropagation();
    if (tp.size < 2) { send('pointerup', g.id, g); g = null; }   // a right-button up: never a click
  };
  ccv.addEventListener('pointerup', up, true); ccv.addEventListener('pointercancel', up, true);
}
window.__mobile = { get kind() { return kind; }, relayout };
})();
