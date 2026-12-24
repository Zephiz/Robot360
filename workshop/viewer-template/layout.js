// layout.js - the viewer's screen layout (loaded last): the 360 view gets nearly the whole screen. One layout system
// for every page, five regions, each with one job:
//  - top left, the single Robot360 bar (nav.js): ‹ Back · Wizard · Site · 360 · Compare · Report · Feedback
//  - left icon rail, pinned directly under the single top bar: 360 | Cloud, view buttons, Notes (with Inspect tab in
//    site mode), Share, Display. Never pushed down by run chips or info details.
//  - bottom right, the tools you use on the picture: Note, Measure, then zoom + and −.
//  - bottom, the player: play, time, date/run picker (in site mode), timeline with seek preview, speed, sound,
//    run info (ⓘ floating popover), full screen, help, hide controls. On a phone info/full/help move to the rail.
//  - Tab (or ▾ at the end of the bar) hides all of it except a thin timeline.
// Buttons whose text other scripts change (notes count, "Finish", point cloud / 360 view) stay where they were,
// hidden, and the rail buttons stand in for them: a click is passed on, and their "on" state and text are mirrored.
(() => {
'use strict';
const V = window.__viewer; if (!V || !V.hooks) return;
const { T, st, FPS, fmt } = V;
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const svg = d => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  follow: '<path d="M12 3l6 17-6-4-6 4z"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  ahead: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  cloud: '<circle cx="6" cy="8" r="1.2"/><circle cx="12" cy="5" r="1.2"/><circle cx="18" cy="9" r="1.2"/><circle cx="8" cy="14" r="1.2"/><circle cx="15" cy="13" r="1.2"/><circle cx="11" cy="19" r="1.2"/><circle cx="18" cy="18" r="1.2"/>',
  pano: '<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4c3 3 3 13 0 16M12 4c-3 3-3 13 0 16"/>',
  split: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>',
  note: '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><path d="M12 7v6M9 10h6"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  update: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', minus: '<path d="M5 12h14"/>',
  ruler: '<path d="M3 17L17 3l4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  robot: '<rect x="6" y="8" width="12" height="9" rx="2"/><circle cx="10" cy="12.5" r="1"/><circle cx="14" cy="12.5" r="1"/><path d="M12 8V5M8 17v3M16 17v3"/>',
  free: '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><circle cx="12" cy="10" r="2"/>',
  top: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 4v16"/>',
  layers: '<path d="M12 4l8 4-8 4-8-4z"/><path d="M4 12l8 4 8-4"/><path d="M4 16l8 4 8-4"/>',
  las: '<path d="M12 4v11M7 10l5 5 5-5"/><path d="M5 20h14"/>',
};
const dress = (b, icon, label, tip) => { b.innerHTML = `${svg(ICON[icon])}<span class="ly-lab">${label}</span>`; if (tip) b.title = tip; b.classList.add('ly-btn'); return b; };

// ---------------- left rail ----------------
const rail = mk('div', 'panel ly-rail'); rail.id = 'lyRail'; document.body.append(rail);
const group = () => { const g = mk('div', 'ly-grp'); rail.append(g); return g; };
function proxy(orig, icon, label, tip, getLabel) {   // a rail button that stands in for a bar button others update
  const b = dress(mk('button'), icon, label, tip); b.type = 'button';
  b.onclick = ev => { ev.stopPropagation(); orig.click(); b.blur(); };
  const sync = () => { b.classList.toggle('on', orig.classList.contains('on')); if (getLabel) { const l = getLabel(orig); if (l.icon) b.querySelector('svg').outerHTML = svg(ICON[l.icon]); b.querySelector('.ly-lab').textContent = l.label; if (l.tip) b.title = l.tip; } };
  new MutationObserver(sync).observe(orig, { attributes: true, childList: true, characterData: true, subtree: true }); sync();
  return b;
}
// 360 | Cloud (): two ways of looking at the run, each with its own tools below. One switch with both
// halves always visible says which mode you are in; the groups under it change with the mode (body.cloud-on).
const C = window.__cloud;
if (C) {
  const sw = mk('div', 'ly-sw'); sw.id = 'lyModeSw';
  const b360 = dress(mk('button'), 'pano', '360', 'The 360 video (P switches)'), bCl = dress(mk('button'), 'cloud', 'Cloud', 'The lidar point cloud, with its own tools (P switches)');
  b360.type = bCl.type = 'button'; b360.id = 'lySw360'; bCl.id = 'lySwCloud';
  b360.onclick = () => { C.show(false); b360.blur(); }; bCl.onclick = () => { C.show(true); bCl.blur(); };
  sw.append(b360, bCl); group().append(sw);
}
const gView = group();
const segF = document.querySelector('.seg button[data-mode="follow"]'), segW = document.querySelector('.seg button[data-mode="world"]');
const modeBtn = dress(mk('button'), 'follow', 'Follow'); modeBtn.type = 'button'; modeBtn.id = 'lyMode'; modeBtn.classList.add('ly-360only');
const paintMode = () => { const w = st.mode === 'world'; modeBtn.querySelector('svg').outerHTML = svg(ICON[w ? 'lock' : 'follow']); modeBtn.querySelector('.ly-lab').textContent = w ? 'Locked' : 'Follow';
  modeBtn.title = w ? 'View locked to the building (B). Click: turn with the robot (F)' : 'View turns with the robot (F). Click: lock it to the building (B)'; };
modeBtn.onclick = () => { (st.mode === 'world' ? segF : segW).click(); modeBtn.blur(); };
new MutationObserver(paintMode).observe(segF, { attributes: true, attributeFilter: ['class'] }); paintMode();
const aheadBtn = dress($('ahead'), 'ahead', 'Ahead', 'Look straight ahead of the robot (R)');
aheadBtn.classList.add('ly-360only');
gView.append(modeBtn, aheadBtn);
// cloud tools (feedback field report, the 360 and the cloud should have the same rail, so
// switching doesn't feel odd). Option B keeps 360|Cloud as a 2-way switch and places Split right under Ahead / No ceiling
// so Split works cleanly now for 360 + Cloud and stays ready for BIM in the future.
const cloudBtns = {};
const TL = window.__tools;
let syncSplit = () => { };
if (C && TL && TL.menuButton) {
  const menuBtn = (key, icon, label, tip) => {   // a rail button with its menu beside it (tools.js menus: one open at a time)
    const m = TL.menuButton('lyC_' + key, '', tip); dress(m.b, icon, label); TL.addMenu(m); m.wrap.classList.add('ly-cloudonly'); gView.append(m.wrap); return m;
  };
  const vm = menuBtn('view', 'robot', 'Robot', 'How you look at the cloud: robot view, free view or from the top');
  const vi = (key, text, k, tip, fn) => { const b = TL.menuItem(vm.menu, text, k, () => { fn(); setTimeout(paintCloud, 30); }, tip); b.id = 'lyC_' + key; cloudBtns[key] = b; };
  vi('robot', 'Robot view', 'V', 'The eye at the 360 camera, moving with the robot as the video plays; drag looks around', () => C.setView('robot'));
  vi('free', 'Free view', 'F', 'Walk through the cloud on your own. Click the floor plan to stand there, drag to look, wheel or arrow keys to move, Q / E down / up, Shift faster', () => C.setView('free'));
  vi('top', 'Top view', 'T', 'The whole route from above, like the floor plan; drag turns, right-drag moves', () => C.overview(89.5));
  const sm = menuBtn('cut', 'layers', 'No ceiling', 'What is drawn: no ceiling, no ceiling or floor, everything, or a slice 1.0-1.5 m above the floor (K steps through them)');
  const setCut = label => { for (let k = 0; k < 6 && C.cutLabel !== label; k++) C.nextCut(); };
  const cutItems = Object.values(C.cuts || {}).map(label => { const b = TL.menuItem(sm.menu, label, '', () => { setCut(label); paintCloud(); }); b.dataset.cut = label; return b; });
  cloudBtns.view = vm.b; cloudBtns.cut = sm.b;
  if (C.las && $('shareBtn')) {   // the full cloud as LAS: with the other ways of taking things out, in Share
    const menu = $('shareBtn').parentElement.querySelector('.tl-menu');
    const a = mk('a', 'tl-item ly-cloudonly'); a.id = 'lyC_las'; a.download = ''; a.append(mk('span', '', 'Download the point cloud (LAS)'), mk('kbd', '', 'LAS'));
    a.onclick = ev => { ev.stopPropagation(); TL.closeMenus(); };
    const anchor = menu.querySelector('.tl-link'); menu.insertBefore(a, anchor); cloudBtns.las = a;
    const sync = () => { a.href = C.las.getAttribute('href') || ''; a.title = (C.las.title || 'Every point of the map as LAS') + ` - ${C.las.textContent.replace('Download LAS', '').trim().replace(/^\(|\)$/g, '') || 'full detail'}`; a.classList.toggle('ly-hidden', C.las.classList.contains('hidden')); };
    new MutationObserver(sync).observe(C.las, { attributes: true, childList: true, characterData: true, subtree: true }); sync();
  }
  const VIEWS = { robot: ['robot', 'Robot'], free: ['free', 'Free'], top: ['top', 'Top'] };
  const paintCloud = () => {
    const top = C.view === 'orbit' && C.cam.pitch > 85;   // orbiting a measurement is not the top view
    const now = top ? 'top' : C.view === 'robot' || C.view === 'free' ? C.view : null;
    for (const k of ['robot', 'free', 'top']) cloudBtns[k].classList.toggle('on', now === k);
    const [ic, lab] = VIEWS[now] || ['robot', 'View'];
    vm.b.querySelector('svg').outerHTML = svg(ICON[ic]); vm.b.querySelector('.ly-lab').textContent = lab;
    vm.b.title = `${now ? lab + ' view' : 'Orbiting'}: click for robot, free or top view (V, F, T)`;
    const L = sm.b.querySelector('.ly-lab'); L.textContent = C.cutLabel; sm.b.classList.toggle('wrap', C.cutLabel.length > 10);
    for (const b of cutItems) b.classList.toggle('on', b.dataset.cut === C.cutLabel);
    syncSplit();
  };
  C.onChange = paintCloud;
  const prevToggle = C.onToggle; C.onToggle = v => { if (prevToggle) prevToggle(v); paintCloud(); if (V.hooks.resize) V.hooks.resize(); };
  paintCloud();
}
// Unified Split menu (same popover style as Robot / Share / Display): choose Point cloud, Another date (inline 360|360), or BIM model
if (TL && TL.menuButton) {
  const sp = TL.menuButton('lySplit', '', 'Split view: compare beside Point cloud, another date, or BIM');
  dress(sp.b, 'split', 'Split');
  sp.menu.classList.add('ly-splitmenu');
  TL.addMenu(sp);
  gView.append(sp.wrap);
  const closeAllSplits = () => {
    if (C && C.split) C.setSplit(false);
    if (window.__dateSplit && window.__dateSplit.on) window.__dateSplit.close();
    if (window.__bim && window.__bim.view && window.__bim.view.on) window.__bim.setOn(false);
  };
  const spCloud = TL.menuItem(sp.menu, 'Point cloud', 'Shift+P', () => {
    if (!C || !C.setSplit) return;
    if (C.split) { C.setSplit(false); return; }
    if (window.__dateSplit && window.__dateSplit.on) window.__dateSplit.close();
    C.setSplit(true);
  }, '360 view on the left, lidar point cloud on the right');
  spCloud.id = 'lySpCloud';
  const spDate = TL.menuItem(sp.menu, 'Another date', 'Shift+D', () => {
    const D = window.__dateSplit; if (!D || !D.available) return;
    if (D.on) { D.close(); return; }
    if (C && C.on) C.show(false);
    if (window.__bim && window.__bim.view && window.__bim.view.on) window.__bim.setOn(false);
    D.open();
  }, 'Compare two dates side by side inline on this page');
  spDate.id = 'lySpDate';
  const spBim = TL.menuItem(sp.menu, 'BIM model', 'J', () => {
    const B = window.__bim; if (!B || !B.ready) return;
    if (B.view.on && B.view.mode === 'split') { B.setOn(false); return; }
    if (C && C.on) C.show(false);
    if (window.__dateSplit && window.__dateSplit.on) window.__dateSplit.close();
    B.setMode('split');
  }, '360 view on the left, IFC design model on the right');
  spBim.id = 'lySpBim';
  const spSep = mk('div', 'tl-sep hidden');
  const spClose = TL.menuItem(sp.menu, 'Close split', '', () => closeAllSplits(), 'Return to single-pane view');
  spClose.id = 'lySpClose'; spClose.classList.add('hidden');
  sp.menu.append(spSep, spClose);
  syncSplit = () => {
    const cloudSplit = !!(C && C.split);
    const dateSplit = !!(window.__dateSplit && window.__dateSplit.on);
    const bimSplit = !!(window.__bim && window.__bim.view && window.__bim.view.on && window.__bim.view.mode === 'split');
    const anySplit = cloudSplit || dateSplit || bimSplit;
    const menuOpen = !sp.menu.classList.contains('hidden');
    if ($('lySw360')) $('lySw360').classList.toggle('on', (!C || !C.on) && !anySplit);
    if ($('lySwCloud')) $('lySwCloud').classList.toggle('on', !!(C && C.on && !C.split));
    sp.b.classList.toggle('on', anySplit || menuOpen);
    spCloud.disabled = !(C && C.setSplit);
    spCloud.classList.toggle('on', cloudSplit);
    const dateAvail = !!(window.__dateSplit && window.__dateSplit.available);
    spDate.disabled = !dateAvail;
    spDate.classList.toggle('on', dateSplit);
    spDate.title = dateAvail ? 'Compare two dates side by side inline on this page' : 'Needs at least 2 aligned runs on this floor';
    const bimAvail = !!(window.__bim && window.__bim.ready);
    spBim.disabled = !bimAvail;
    spBim.classList.toggle('on', bimSplit);
    spBim.title = bimAvail ? '360 view on the left, IFC design model on the right (J)' : 'No BIM model loaded on this floor';
    spSep.classList.toggle('hidden', !anySplit);
    spClose.classList.toggle('hidden', !anySplit);
  };
  sp.menu.onopen = syncSplit;
  sp.onclose = syncSplit;
  syncSplit();
}
const gNotes = group();
const noteP = proxy($('addNote'), 'note', 'Note', 'Add a note: click the problem on the view (N)', o => ({ label: /Finish|Cancel/.exec(o.textContent)?.[0] || 'Note' }));
noteP.classList.add('ly-360only'); noteP.id = 'lyNote';
const listP = proxy($('notesBtn'), 'list', 'Notes', 'Show / hide notes, measurements and inspection (L)', o => { const m = /\((\d+)\)/.exec(o.textContent); return { label: m ? `Notes ${m[1]}` : 'Notes' }; });
listP.id = 'lyNotesBtn';
gNotes.append(listP);
const gOut = group();
for (const [id, icon, label] of [['shareBtn', 'share', 'Share'], ['dispBtn', 'sun', 'Display']]) { const b = $(id); if (b) { dress(b, icon, label); gOut.append(b.parentElement); } }
// run info, full screen, help and update: in the player on desktop; on a phone at the end of the rail (homeBar)
const infoBtn = dress(mk('button'), 'info', 'Info', 'Run info: frame, route time, robot position, view');
infoBtn.id = 'infoBtn'; infoBtn.type = 'button'; infoBtn.setAttribute('aria-expanded', 'false');
if ($('fsBtn')) dress($('fsBtn'), 'full', 'Full');
dress($('helpBtn'), 'help', 'Help', 'Help and keys (H)');
if ($('updateBtn')) dress($('updateBtn'), 'update', 'Update');
// The Robot360 bar (nav.js, the same navigation on every page): single row top left, "‹ Back · Wizard · Site · 360 ·
// Compare · Report · Feedback". On a phone it is the rail's first group, folded into ‹ Back and one Pages menu.
const topL = mk('div', 'ly-topl'); topL.id = 'lyTopL'; document.body.append(topL);
const inSite = /^\/run\//.test(location.pathname);
const viewHere = () => { const h = window.__tools ? window.__tools.viewHash() : ''; return { h, url: location.origin + location.pathname + location.search + (h ? '#' + h : '') }; };
const gNav = mk('div', 'ly-grp ly-phoneonly ly-navgrp'); rail.prepend(gNav);
const NAV = window.R360Nav ? R360Nav.mount(topL, {
  page: '360', theme: 'dark', prepend: true,
  here: () => viewHere().url,
  label: () => { const P = window.__runPanel && window.__runPanel.run; return `${P ? P.label : T.title} · ${fmt(st.frame / FPS)}`; },
  before: () => { const { h } = viewHere(); if (h) history.replaceState(null, '', '#' + h); },
  // buttons, as on every page (UI_SYSTEM.md; feedback feb9 had folded it into "360 ▾" to save space: the run box moved
  // under it instead, so it covers no more of the picture); folded into ‹ + one menu on a phone only
  fold: () => document.body.classList.contains('phone'),
  links: inSite ? { site: { off: 'Loading the site…' }, compare: { off: 'Loading the site…' }, report: { off: 'Loading the site…' } }
    : { site: { off: 'Looking for this run\'s site…' }, compare: { off: 'Looking for this run\'s site…' }, report: { off: 'Looking for this run\'s site…' } },
}) : null;
const homeNav = () => { if (!NAV) return; const ph = document.body.classList.contains('phone'), want = ph ? gNav : topL; if (NAV.el.parentElement !== want) want.prepend(NAV.el); NAV.refold(); };
if (NAV && !inSite) fetch('api/site-link').then(r => r.ok ? r.json() : {}).then(S => {
  if (!S || !S.site) {
    const why = 'This run is not part of a site: add "site" and "floor" to its session.json and process it again';
    NAV.update({ site: { off: why }, compare: { off: why }, report: { off: why } }); return;
  }
  const where = `${S.site}${S.floor ? ' · ' + S.floor : ''}`;
  NAV.update({
    site: { href: 'site', tip: `The site (${where}): every run, compare at the stops, issues across runs, run reports` },
    compare: { go: () => { const i = st.frame; return `site?go=compare&x=${V.fx(i).toFixed(3)}&y=${V.fy(i).toFixed(3)}&az=${V.viewMapHeading(i).toFixed(1)}`; }, tip: 'This spot side by side with another run of the site' },
    report: { href: 'site?go=report', tip: 'The printable report of this run' },
  });
}).catch(() => NAV.update({ site: { off: 'The site could not be looked up' }, compare: { off: 'The site could not be looked up' }, report: { off: 'The site could not be looked up' } }));

// ---------------- right edge: zoom and measure ----------------
const strip = mk('div', 'panel ly-strip'); strip.id = 'lyStrip'; document.body.append(strip);
const zIn = dress(mk('button'), 'plus', '', 'Zoom in (+, wheel, pinch)'), zOut = dress(mk('button'), 'minus', '', 'Zoom out (−)');
zIn.type = zOut.type = 'button';
zIn.onclick = () => (C && C.on && !C.split ? C.zoom(1 / 1.2) : V.zoom(1 / 1.2)); zOut.onclick = () => (C && C.on && !C.split ? C.zoom(1.2) : V.zoom(1.2));
strip.append(noteP);
if ($('measureBtn')) strip.append(dress($('measureBtn'), 'ruler', 'Measure', 'Measure between two points on the 360 view or the cloud (D)'));
const zSep = mk('div', 'ly-ssep'); strip.append(zSep, zIn, zOut);

// ---------------- bottom: slim bar & floating info popover ----------------
$('barFold').before($('speedWrap'), $('mute'), infoBtn);
function homeBar() {   // info, full screen, help and update: the player's right end; on a phone the end of the rail
  const ph = document.body.classList.contains('phone');
  for (const id of ['infoBtn', 'fsBtn', 'helpBtn', 'updateBtn']) { const b = $(id); if (!b) continue;
    if (ph && b.parentElement !== gOut) gOut.append(b);
    if (!ph && b.parentElement !== $('barTop')) $('barFold').before(b);
  }
}
$('barBtns').classList.add('ly-hidden');
if (inSite) document.body.classList.add('ly-site');
const homeAll = () => { homeNav(); homeBar(); placeRail(); placeHud(); };
new MutationObserver(homeAll).observe(document.body, { attributes: true, attributeFilter: ['class'] });
// the rail starts directly under the single top-left navigation bar and reaches down to the player
function placeRail() {
  if (document.body.classList.contains('phone')) { rail.style.top = ''; return; }
  const bottom = topL.getBoundingClientRect().bottom;
  document.documentElement.style.setProperty('--railTop', Math.round((bottom || 10) + 8) + 'px');
}
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--camH', Math.ceil(entry.target.getBoundingClientRect().height) + 'px');
}).observe($('camPanel'));
new ResizeObserver(([entry]) => {
  const h = Math.round(entry.target.getBoundingClientRect().height);
  if (h > 0) document.documentElement.style.setProperty('--barBoxH', h + 'px');
}).observe($('bar'));
new ResizeObserver(placeRail).observe(topL); addEventListener('resize', () => { placeRail(); placeHud(); });
// bars that come and go at the top centre (measuring, drawing a note, the cloud's info, BIM): centred in the free
// space between the top-left bar and the floor plan, or under the bar when they don't fit there
function fitTop() {
  const ph = document.body.classList.contains('phone'), tl = topL.getBoundingClientRect(), mp = $('mapPanel'), pr = mp && !mp.classList.contains('hidden') && mp.getClientRects().length ? mp.getBoundingClientRect() : null;
  const L = tl.width ? tl.right + 10 : 10, R = (pr ? pr.left : innerWidth) - 10;
  const badge = $('badge');
  const center = innerWidth / 2;
  // Keep the badge clear of navigation on narrow windows and reserve its space while drawing.
  const badgeTop = center - 40 < (topL.querySelector('.r360bar')?.getBoundingClientRect().right || 0) ? tl.bottom + 8 : 10;
  badge.style.top = ph ? '' : Math.round(badgeTop) + 'px';
  for (const e of document.querySelectorAll('#msBar, #noteBanner, #cloudBar, .ms-banner')) {
    const set = (l, t) => { if (e.style.left !== l) e.style.left = l; if (e.style.top !== t) e.style.top = t; };
    if (ph || !e.getClientRects().length) { set('', ''); continue; }
    const w = e.offsetWidth;
    const fits = w <= R - L, x = fits ? (L + R) / 2 : center;
    let y = fits ? 10 : tl.bottom + 8;
    if (badge.offsetHeight && Math.abs(x - center) < w / 2 + 40) y = Math.max(y, badgeTop + badge.offsetHeight + 6);
    set(Math.round(x) + 'px', Math.round(y) + 'px');
  }
}
const fitRo = new ResizeObserver(fitTop); fitRo.observe(topL);
new MutationObserver(muts => { if (muts.some(m => m.target.id === 'msBar' || m.target.id === 'noteBanner' || m.target.id === 'cloudBar' || (m.target.classList && m.target.classList.contains('ms-banner')))) fitTop(); })
  .observe(document.body, { attributes: true, attributeFilter: ['class', 'hidden'], subtree: true });
for (const id of ['msBar', 'noteBanner', 'cloudBar']) if ($(id)) fitRo.observe($(id));
addEventListener('resize', fitTop);
const runPanel = () => window.__runPanel && window.__runPanel.site && window.__runPanel.run ? window.__runPanel : null;
function floorRuns() { const P = runPanel(); return P ? P.site.runs.filter(r => r.floor === P.run.floor) : []; }
function step(d) { const P = runPanel(), list = floorRuns(), i = P ? list.findIndex(r => r.id === P.run.id) : -1, r = list[i + d]; if (r) P.goRun(r); }

// ---------------- floating run-info popover (#hud anchored above #infoBtn) ----------------
const hud = $('hud'), hudOn = localStorage.getItem('robot360.hud') === '1';
hud.classList.remove('compact'); hud.classList.add('panel', 'ly-hud', 'ly-info-pop');
if (hud.parentElement !== document.body) document.body.append(hud);
hud.classList.toggle('hidden', !hudOn);
function placeHud() {
  if (hud.classList.contains('hidden')) return;
  if (document.body.classList.contains('phone')) { hud.style.left = ''; hud.style.right = ''; return; }
  const br = infoBtn.getClientRects().length ? infoBtn.getBoundingClientRect() : null;
  if (!br) { hud.style.right = '12px'; hud.style.left = ''; return; }
  const right = Math.max(12, Math.round(innerWidth - br.right));
  hud.style.left = ''; hud.style.right = right + 'px';
}
function toggleHud(on) {
  const show = on === undefined ? hud.classList.contains('hidden') : !!on;
  hud.classList.toggle('hidden', !show);
  if (show) placeHud();
  if (V.hooks.resize) V.hooks.resize();
}
const paintHudState = () => {
  const on = !hud.classList.contains('hidden');
  infoBtn.classList.toggle('on', on);
  infoBtn.setAttribute('aria-expanded', String(on));
  infoBtn.title = on ? 'Hide run info' : 'Run info: frame, route time, robot position, view';
  if (on) placeHud();
  try { localStorage.setItem('robot360.hud', on ? '1' : '0'); } catch { }
};
infoBtn.onclick = ev => { ev.stopPropagation(); toggleHud(); infoBtn.blur(); };
document.addEventListener('pointerdown', ev => {
  if (hud.classList.contains('hidden')) return;
  if (hud.contains(ev.target) || infoBtn.contains(ev.target) || ev.target.closest('.tl-disp, .tl-settings, .fb-ov, #fbBtn, #fbBtnBox')) return;
  toggleHud(false);
});
const prevHudKey = V.hooks.keydown;
V.hooks.keydown = ev => {
  if (ev.key === 'Escape' && !hud.classList.contains('hidden')) { toggleHud(false); return true; }
  return prevHudKey ? prevHudKey(ev) : false;
};
new MutationObserver(paintHudState).observe(hud, { attributes: true, attributeFilter: ['class'] });
homeAll(); paintHudState();
$('mapHint').textContent = '';
document.body.classList.add('ly');
V.sizeMap(); V.drawMap(); if (V.hooks.resize) V.hooks.resize();
dispatchEvent(new Event('resize'));
window.__layout = { rail, strip, infoBtn, toggleHud, step, nav: NAV, placeRail, syncSplit: () => syncSplit() };
})();
