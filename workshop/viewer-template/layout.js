// layout.js - the viewer's screen layout (loaded last): the 360 view gets nearly the whole screen. One layout system
// for every page (project notes, ), five regions, each with one job:
//  - top left, the Robot360 bar (nav.js): ‹ Back · Wizard · Site · 360 · Compare · Report · Feedback, as buttons
//  - under it, what you are looking at: the run box (the run, the clock time; its details open on a click), and in
//    the site viewer the run bar (the floor, a chip per run, Inspection) beside it
//  - left icon rail, under those: how you look (360 | Cloud, then that mode's view buttons), the notes list, Share,
//    Display. The same number of buttons in 360 and Cloud.
//  - bottom right, the tools you use on the picture: Note, Measure, then zoom + and −. Measure is the button right
//    above zoom in both 360 and Cloud.
//  - bottom, the player: play, time and picture quality, timeline with its seek preview, speed, sound, full screen,
//    help, hide controls. On a phone full screen and help go to the end of the rail.
//  - Tab (or the ▾ at the end of the bar) hides all of it except a thin timeline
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
  note: '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><path d="M12 7v6M9 10h6"/>',
  list: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1"/><circle cx="4.5" cy="12" r="1"/><circle cx="4.5" cy="18" r="1"/>',
  share: '<circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="M8.2 10.8l7.6-4.4M8.2 13.2l7.6 4.4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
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
const gView = group(); gView.classList.add('ly-360only');
const segF = document.querySelector('.seg button[data-mode="follow"]'), segW = document.querySelector('.seg button[data-mode="world"]');
const modeBtn = dress(mk('button'), 'follow', 'Follow'); modeBtn.type = 'button'; modeBtn.id = 'lyMode';
const paintMode = () => { const w = st.mode === 'world'; modeBtn.querySelector('svg').outerHTML = svg(ICON[w ? 'lock' : 'follow']); modeBtn.querySelector('.ly-lab').textContent = w ? 'Locked' : 'Follow';
  modeBtn.title = w ? 'View locked to the building (B). Click: turn with the robot (F)' : 'View turns with the robot (F). Click: lock it to the building (B)'; };
modeBtn.onclick = () => { (st.mode === 'world' ? segF : segW).click(); modeBtn.blur(); };
new MutationObserver(paintMode).observe(segF, { attributes: true, attributeFilter: ['class'] }); paintMode();
gView.append(modeBtn, dress($('ahead'), 'ahead', 'Ahead', 'Look straight ahead of the robot (R)'));
// cloud tools (feedback field report, the 360 and the cloud should have the same rail, so
// switching doesn't feel odd). Slot for slot the same number of buttons as in the 360 view:
//   360:   360|Cloud · Follow, Ahead · Notes · Share, Display
//   Cloud: 360|Cloud · View ▾ (Robot / Free / Top), Show ▾ (what is drawn) · Notes · Share, Display
// Note and Measure are tools used on the picture: bottom right, with zoom (UI_SYSTEM.md).
// The LAS download of the full cloud is in the Share menu while the cloud is shown.
const cloudBtns = {};
const TL = window.__tools;
if (C && TL && TL.menuButton) {
  const gC = group(); gC.classList.add('ly-cloudonly');
  const menuBtn = (key, icon, label, tip) => {   // a rail button with its menu beside it (tools.js menus: one open at a time)
    const m = TL.menuButton('lyC_' + key, '', tip); dress(m.b, icon, label); TL.addMenu(m); gC.append(m.wrap); return m;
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
    $('lySw360').classList.toggle('on', !C.on); $('lySwCloud').classList.toggle('on', C.on);
  };
  C.onChange = paintCloud;
  const prevToggle = C.onToggle; C.onToggle = v => { if (prevToggle) prevToggle(v); paintCloud(); if (V.hooks.resize) V.hooks.resize(); };
  paintCloud();
}
const gNotes = group();
const noteP = proxy($('addNote'), 'note', 'Note', 'Add a note: click around the object on the view (N)', o => /Finish/.test(o.textContent) ? { label: 'Finish' } : { label: 'Note' });
noteP.classList.add('ly-360only'); noteP.id = 'lyNote';
const listP = proxy($('notesBtn'), 'list', 'Notes', 'Show / hide the notes list (L)', o => { const m = /\((\d+)\)/.exec(o.textContent); return { label: m ? `Notes ${m[1]}` : 'Notes' }; });
gNotes.append(listP);
const gOut = group();
for (const [id, icon, label] of [['shareBtn', 'share', 'Share'], ['dispBtn', 'sun', 'Display']]) { const b = $(id); if (b) { dress(b, icon, label); gOut.append(b.parentElement); } }
// full screen and help: in the player (where video players have them); on a phone at the end of the rail (homeBar)
if ($('fsBtn')) dress($('fsBtn'), 'full', 'Full');
dress($('helpBtn'), 'help', 'Help', 'Help and keys (H)');
// The Robot360 bar (nav.js, the same navigation on every page): top left, "‹ Back · Wizard · Site · 360 ·
// Compare · Report", with the run box and Feedback after it. On a phone it is the rail's first group, folded into
// ‹ Back and one Pages menu. Its links carry this moment and direction, so Back on the next page returns here; the
// moment also goes into this page's own address before leaving, so the browser's Back returns to it too.
// In a run's own viewer the site's places go through this viewer's /site (serve.mjs: finds or starts the site
// viewer); inside the site viewer (/run/<id>/) the run bar (site-viewer/run-panel.js) fills them in.
const topL = mk('div', 'ly-topl'); topL.id = 'lyTopL'; document.body.append(topL);
const ctx = mk('div', 'ly-ctx'); ctx.id = 'lyCtx'; topL.append(ctx);   // under the bar: the run box (and the site's run bar)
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
zIn.onclick = () => (C && C.on ? C.zoom(1 / 1.2) : V.zoom(1 / 1.2)); zOut.onclick = () => (C && C.on ? C.zoom(1.2) : V.zoom(1.2));
strip.append(noteP);
if ($('measureBtn')) strip.append(dress($('measureBtn'), 'ruler', 'Measure', 'Measure between two points on the 360 view or the cloud (D)'));
const zSep = mk('div', 'ly-ssep'); strip.append(zSep, zIn, zOut);

// ---------------- bottom: slim bar, run / moment pill ----------------
$('barFold').before($('speedWrap'), $('mute'));
function homeBar() {   // full screen and help: the player's right end; on a phone the end of the rail
  const ph = document.body.classList.contains('phone');
  for (const id of ['fsBtn', 'helpBtn']) { const b = $(id); if (!b) continue;
    if (ph && b.parentElement !== gOut) gOut.append(b);
    if (!ph && b.parentElement !== $('barTop')) $('barFold').before(b);
  }
}
$('barBtns').classList.add('ly-hidden');
// the run box sits top left, in the row with "‹ Site" and Feedback (its details pushed the notes list off
// the bottom), so the rail has the whole left edge down to the bar. On a phone mobile.css places it (body child).
const pill = mk('div', 'panel ly-pill'); pill.id = 'lyPill'; document.body.append(pill);
const homePill = () => {
  if (document.body.classList.contains('phone')) { if (pill.parentElement !== document.body) document.body.append(pill); return; }
  if (pill.parentElement !== ctx) ctx.prepend(pill);
};
// the site viewer's run bar (run-panel.js, added after this script): in the row under the bar, before the run box; on a
// phone it stays a row of its own along the top (mobile.css)
const homeRp = () => {
  const rb = $('rpBar'); if (!rb) return;
  const ph = document.body.classList.contains('phone');
  if (ph && rb.parentElement !== document.body) document.body.append(rb);
  if (!ph && rb.parentElement !== ctx) ctx.prepend(rb);
  document.body.classList.toggle('ly-site', true);
};
const homeAll = () => { homeNav(); homePill(); homeRp(); homeBar(); placeRail(); };
new MutationObserver(homeAll).observe(document.body, { attributes: true, attributeFilter: ['class'] });
const watchRp = new MutationObserver(() => { if ($('rpBar')) { watchRp.disconnect(); homeAll(); } }); watchRp.observe(document.body, { childList: true });
// the rail starts under the top-left rows and reaches down to the player; it scrolls if it must
function placeRail() {
  if (document.body.classList.contains('phone')) { rail.style.top = ''; return; }
  // The clock expands beside the visit chips. Only the chips determine where the rail starts.
  const row = $('rpBar');
  const bottom = row?.getBoundingClientRect().bottom || topL.getBoundingClientRect().bottom;
  document.documentElement.style.setProperty('--railTop', Math.round(bottom + 8) + 'px');
}
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--camH', Math.ceil(entry.target.getBoundingClientRect().height) + 'px');
}).observe($('camPanel'));
new ResizeObserver(placeRail).observe(topL); addEventListener('resize', placeRail); homeAll();
// bars that come and go at the top centre (measuring, drawing a note, the cloud's info, BIM): centred in the free
// space between the top-left rows and the floor plan, or under the rows when they don't fit there, so they never
// cover the Robot360 bar, Feedback or the run box (UI_SYSTEM.md rule 2)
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
const prev = mk('button', 'ly-arrow', '‹'), next = mk('button', 'ly-arrow', '›'), pt = mk('div', 'ly-pt'), pt1 = mk('div', 'ly-pt1'), pt2 = mk('div', 'ly-pt2');
prev.type = next.type = 'button'; pt.append(pt1, pt2); pill.append(prev, pt, next);
const runPanel = () => window.__runPanel && window.__runPanel.site && window.__runPanel.run ? window.__runPanel : null;
function floorRuns() { const P = runPanel(); return P ? P.site.runs.filter(r => r.floor === P.run.floor) : []; }
function step(d) { const P = runPanel(), list = floorRuns(), i = P ? list.findIndex(r => r.id === P.run.id) : -1, r = list[i + d]; if (r) P.goRun(r); }
prev.onclick = () => step(-1); next.onclick = () => step(1);
const clock = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
let lastPill = '';
function paintPill() {
  const P = runPanel(), list = floorRuns(), i = P ? list.findIndex(r => r.id === P.run.id) : -1, t = st.frame / FPS;
  let when = '';
  if (P && P.run.start) { const d = new Date(new Date(P.run.start).getTime() + t * 1000); when = isNaN(d) ? '' : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
  const l1 = P ? `${P.run.label}${P.site.floors ? ' · ' + (P.site.floors.find(f => f.id === P.run.floor) || {}).name : ''}` : T.title;
  // the player shows the video time: here only the clock time of this moment and which run of the floor it is
  const inRow = $('rpBar') && $('rpBar').parentElement === ctx;   // the run bar beside it already names the floor and the run
  const l2 = [when, list.length > 1 && !inRow ? `run ${i + 1} of ${list.length} here` : ''].filter(Boolean).join(' · ');
  const key = l1 + l2 + i + inRow; if (key === lastPill) return; lastPill = key;
  pt1.classList.toggle('ly-hidden', !!inRow);
  pt1.textContent = l1; pt2.textContent = l2; pt2.classList.toggle('ly-hidden', !l2);
  prev.disabled = !(i > 0); next.disabled = !(i >= 0 && i < list.length - 1);
  prev.title = i > 0 ? `Previous run here: ${list[i - 1].label} (PageUp)` : 'No earlier run on this floor';
  next.title = i >= 0 && i < list.length - 1 ? `Next run here: ${list[i + 1].label} (PageDown)` : 'No later run on this floor';
  pill.classList.toggle('one', list.length < 2);
}
const prevMap = V.hooks.afterMap; V.hooks.afterMap = ctx => { if (prevMap) prevMap(ctx); paintPill(); };
setInterval(paintPill, 1000); paintPill();

// ---------------- the plan and the info panel ----------------
// One info box (the run name was shown twice): the pill top left says the run and the moment; its
// details (video time and frame, route time and keyframe, robot position and heading, view, room) open inside the
// same pill, under the name. They are for us, not reviewer: closed until a click on the pill or the ☀ menu opens them
// (remembered).
const hud = $('hud'), hudOn = localStorage.getItem('robot360.hud') === '1';
hud.classList.remove('compact', 'panel'); hud.classList.add('ly-hud'); pt.append(hud);
hud.classList.toggle('hidden', !hudOn);
const paintDetails = () => { const on = !hud.classList.contains('hidden'); pill.classList.toggle('open', on); pt.title = on ? 'Hide the details' : 'Show the details: video frame, route time, robot position, view'; };
pt.onclick = ev => { if (ev.target.closest('button, a')) return; hud.classList.toggle('hidden'); if (V.hooks.resize) V.hooks.resize(); };
new MutationObserver(paintDetails).observe(hud, { attributes: true, attributeFilter: ['class'] }); paintDetails();
let lastPillH = -1;   // the notes list starts under the top-left row, so it follows the run box opening and closing
new ResizeObserver(() => { const h = pill.offsetHeight; document.documentElement.style.setProperty('--pillH', h + 'px'); if (h !== lastPillH) { lastPillH = h; if (V.hooks.resize) V.hooks.resize(); } }).observe(pill);
new MutationObserver(() => { try { localStorage.setItem('robot360.hud', $('hud').classList.contains('hidden') ? '0' : '1'); } catch { } }).observe($('hud'), { attributes: true, attributeFilter: ['class'] });
$('mapHint').textContent = '';
document.body.classList.add('ly');
V.sizeMap(); V.drawMap(); if (V.hooks.resize) V.hooks.resize();
dispatchEvent(new Event('resize'));
window.__layout = { rail, strip, pill, paintPill, step, nav: NAV };
})();
