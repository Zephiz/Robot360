// nav.js - the Robot360 bar: the same navigation on every page ("standardise it"). Top left, always in
// this order and with these names:   ‹ Back · Wizard · Site · 360 · Compare · Report
//  - the page you are on is highlighted; a place that does not apply here is greyed, and its tooltip says why
//  - the first spot is ‹ Back when there is a page to go back to, else the Robot360 name in the same spot (Hafiz 14 Dec:
//    "if there is a back to go to, it will be back button, otherwise it will be the logo/text"); pages show no name of their own
//  - ‹ Back returns to the page you came from, at the same moment and looking the same way: every link of the bar
//    carries ?back=<the page you leave, with its moment>&bk=<which page>; the page you arrive at keeps it in its own
//    browser history entry (history.state), so it is still there after a reload, and ‹ Back is the browser's own back:
//    the page you return to shows its own way back again, and the page you first opened shows the Robot360 name
//    (Hafiz 14 Dec: Back looped between two pages when it was kept per page for the whole tab)
//  - Wizard opens the local inspection workspace on the site server.
//  - narrow screens (phones): ‹ Back stays, the places fold into one "Pages" menu at the same spot
//  - Feedback (feedback.js): its own small pill right after the bar, on every page (project notes, team
//    "keep the previous feedback button, just ensure it's in the same place across the pages")
// Used by the 360 viewer (layout.js), the site viewer's site page, compare page, run reports and run bar
// (site-viewer/), and the capture wizard. Each page says what its places open:
//   const nav = R360Nav.mount(hostElement, { page: 'site' | '360' | 'compare' | 'report' | 'wizard', theme: 'dark' | 'light',
//     links: { site: L, '360': L, compare: L, report: L, wizard: L },   // L = { href, tip } | { go: async () => url, tip } | { off: 'why' } | null (not shown)
//     here: () => this page's address with its moment (the next page's Back returns there), label: () => 'Run 10:15 · 1:24',
//     before: () => {} (called just before leaving: e.g. put the moment into this page's address), fold: () => bool, prepend: bool });
//   nav.update({ compare: {...} })   changes places later (after an API answered)
(() => {
'use strict';
if (window.R360Nav) return;
const PLACES = [['wizard', 'Wizard'], ['site', 'Site'], ['360', '360'], ['compare', 'Compare'], ['report', 'Report']];
const NAME = { wizard: 'capture wizard', site: 'site page', '360': '360 view', compare: 'compare page', report: 'run report' };

const LOCAL = h => /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(h);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const KEY = 'r360back';   // in history.state: { url, bk, bl, fwd } or null (opened here, nothing to go back to)

// ---- where this page was opened from ----
// a back address is only followed to a Robot360 page on this same computer (or this PC's pages when opened here)
function safe(b) {
  if (!b) return null;
  try {
    const u = new URL(b, location.href);
    if (!/^https?:$/.test(u.protocol)) return null;
    return u.hostname === location.hostname || (LOCAL(u.hostname) && LOCAL(location.hostname)) ? u.href : null;
  } catch { return null; }
}
let came = null;
{
  const q = new URLSearchParams(location.search), b = safe(q.get('back'));
  const st = history.state && typeof history.state === 'object' ? history.state : null;
  if (st && KEY in st) {   // this history entry already knows its way back (a reload, or returning here with Back)
    const j = st[KEY]; if (j && safe(j.url)) came = { url: safe(j.url), bk: j.bk || '', bl: j.bl || '', fwd: !!j.fwd };
  } else if (b && b.split('#')[0] !== location.href.split('#')[0]) {
    // fwd: reached by a link of the bar in this tab, so the browser's back goes to that page; a link opened in a new
    // tab has no page behind it and follows the address instead
    came = { url: b, bk: q.get('bk') || '', bl: (q.get('bl') || '').slice(0, 80), fwd: history.length > 1 };
  }
  const keep = st0 => Object.assign({}, st0 && typeof st0 === 'object' ? st0 : {}, { [KEY]: came });
  const url = () => { ['back', 'bk', 'bl'].forEach(k => q.delete(k)); const s = q.toString(); return location.pathname + (s ? '?' + s : '') + location.hash; };
  try { history.replaceState(keep(history.state), '', url()); } catch { }   // and tidy the address
  // pages rewrite their address as you move (the moment in the hash): the way back stays with the entry
  const rs = history.replaceState;
  history.replaceState = function (s, t, u) { return rs.call(this, keep(s), t, u); };
}
function mount(host, cfg) {
  cfg = Object.assign({ theme: 'dark', links: {} }, cfg || {});
  const links = Object.assign({ wizard: !LOCAL(location.hostname) || cfg.page === '360' && !location.pathname.startsWith('/run/') ? null : { href: '/wizard.html', tip: 'Capture, import and review readiness' } }, cfg.links);
  const nav = mk('div', 'r360nav ' + (cfg.theme === 'light' ? 'light' : 'dark')); nav.id = 'r360nav'; nav.setAttribute('role', 'navigation'); nav.setAttribute('aria-label', 'Robot360 pages');   // a div: pages style their own <nav>
  const back = mk('a', 'r360-back'); back.id = 'r360Back';
  const brand = mk('span', 'r360-brand', 'Robot360'); brand.id = 'r360Brand';
  const places = mk('span', 'r360-places');
  const menuBtn = mk('button', 'r360-menu'); menuBtn.type = 'button'; menuBtn.id = 'r360Menu';
  const drop = mk('div', 'r360-drop'); drop.hidden = true; drop.id = 'r360Drop';
  const wrapMenu = mk('span', 'r360-menuwrap'); wrapMenu.append(menuBtn, drop);
  // Feedback sits right after the bar, outside its frame, as its own small pill (project notes, ):
  // the bar and the pill travel together (r360bar), so it is in the same place on every page. feedback.js replaces
  // this slot with its button; on a page without feedback.js the empty slot is not shown
  const fbSlot = mk('span', 'r360-fbslot'); fbSlot.setAttribute('data-feedback-slot', '');
  // Back and the name share one spot as wide as ‹ Back, so the places never move; the name shrinks to fit (Hafiz 14 Dec)
  const first = mk('span', 'r360-first'); first.append(back, brand);
  back.replaceChildren(mk('span', 'r360-arrow', '‹'), mk('span', 'r360-bt', 'Back'));
  back.addEventListener('click', ev => {
    if (!came || !came.fwd || ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    ev.preventDefault(); history.back();   // the browser's own back: that page as you left it, with its own way back
  });
  nav.append(first, places, wrapMenu);
  const box = mk('div', 'r360bar'); box.append(nav, fbSlot);
  if (cfg.prepend) host.prepend(box); else host.append(box);

  const here = () => { try { return cfg.here ? cfg.here() : location.href; } catch { return location.href; } };
  const withBack = href => {
    const u = new URL(href, location.href);
    u.searchParams.set('back', here()); u.searchParams.set('bk', cfg.page);
    const l = cfg.label ? cfg.label() : ''; if (l) u.searchParams.set('bl', String(l).slice(0, 80)); else u.searchParams.delete('bl');
    return u.href;
  };
  const leave = () => { try { if (cfg.before) cfg.before(); } catch { } };

  function item(key, text) {
    const L = links[key], cur = key === cfg.page;
    if (!cur && L === null) return null;
    const off = !cur && (!L || L.off);
    const e = mk(cur || off || L.go ? 'button' : 'a', 'r360-i' + (cur ? ' cur' : '') + (off ? ' off' : ''), text);
    e.dataset.place = key;
    if (e.tagName === 'BUTTON') e.type = 'button';
    if (cur) { e.setAttribute('aria-current', 'page'); e.title = `You are on the ${NAME[key]}`; return e; }
    if (off) { e.setAttribute('aria-disabled', 'true'); e.title = (L && L.off) || `No ${NAME[key]} here`; e.onclick = ev => ev.preventDefault(); return e; }
    e.title = L.tip || `Open the ${NAME[key]}`;
    if (L.go) {
      e.onclick = async () => {
        if (e.classList.contains('busy')) return; e.classList.add('busy');
        try { const u = await L.go(); if (u) { leave(); location.href = withBack(u); } } catch (err) { alert(err.message || err); } finally { e.classList.remove('busy'); }
      };
    } else {
      const aim = () => { e.href = withBack(L.href); };
      e.href = L.href; e.addEventListener('pointerdown', aim); e.addEventListener('focus', aim);
      e.addEventListener('click', ev => { leave(); aim(); if (ev.button || ev.ctrlKey || ev.metaKey || ev.shiftKey) return; ev.preventDefault(); location.href = e.href; });
    }
    return e;
  }
  // never redrawn under a finger or a mouse button: a place replaced between press and release would lose the click
  let holding = false, pending = false;
  nav.addEventListener('pointerdown', () => { holding = true; }, true);
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, () => { if (!holding) return; holding = false; if (pending) { pending = false; setTimeout(render, 0); } }, true);
  function render() {
    if (holding) { pending = true; return; }
    brand.hidden = !!came; back.classList.toggle('r360-ghost', !came);
    if (!came) { back.removeAttribute('href'); back.tabIndex = -1; back.setAttribute('aria-hidden', 'true'); back.removeAttribute('title'); }
    else {
      back.href = came.url; back.removeAttribute('tabindex'); back.removeAttribute('aria-hidden');
      // the page and moment it returns to are in the tooltip only (UI_SYSTEM.md: say a thing once, short labels)
      back.title = `Back to the ${NAME[came.bk] || 'page you came from'}${came.bl ? ' (' + came.bl + ')' : ''}, where you were`;
    }
    const showWizard = cfg.page === 'wizard' || LOCAL(location.hostname);
    const list = PLACES.filter(([k]) => k !== 'wizard' || showWizard).map(([k, t]) => item(k, t)).filter(Boolean);
    places.replaceChildren(...list);
    drop.replaceChildren(...PLACES.filter(([k]) => k !== 'wizard' || showWizard).map(([k, t]) => item(k, t)).filter(Boolean));
    const curName = (PLACES.find(([k]) => k === cfg.page) || [])[1] || 'Pages';
    menuBtn.replaceChildren(mk('span', 'r360-mt', curName), mk('span', 'r360-caret', '▾'));
    menuBtn.title = 'Robot360 pages: wizard, site, 360 view, compare, report';
    fold(); fitBrand();
  }
  function fitBrand() {   // the name as large as fits in the room of ‹ Back
    if (brand.hidden || !brand.isConnected) return;
    let fs = 14.5; brand.style.fontSize = fs + 'px';
    while (brand.scrollWidth > brand.clientWidth + 0.5 && fs > 8) brand.style.fontSize = (fs -= 0.5) + 'px';
  }
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => fitBrand());
  function fold() {
    const f = cfg.fold ? !!cfg.fold() : innerWidth < 760;
    nav.classList.toggle('folded', f); box.classList.toggle('folded', f); if (!f) closeMenu();
  }
  const closeMenu = () => { drop.hidden = true; menuBtn.classList.remove('on'); };
  // the menu is placed on the screen (fixed), so a scrolling rail or a header cannot cut it off: below the button,
  // else above it (a rail along the bottom), else beside it (a rail down the left)
  function placeDrop() {
    // a frosted parent (backdrop-filter) makes "fixed" relative to itself: measure where 0,0 lands first
    drop.style.left = '0px'; drop.style.top = '0px'; const o = drop.getBoundingClientRect();
    const r = menuBtn.getBoundingClientRect(), dw = drop.offsetWidth, dh = drop.offsetHeight, M = 8;
    let left = r.left, top = r.bottom + 6;
    if (top + dh > innerHeight - M) { top = r.top - dh - 6; if (top < M) { left = r.right + 6; top = Math.max(M, Math.min(r.top, innerHeight - dh - M)); } }
    drop.style.left = (Math.max(M, Math.min(left, innerWidth - dw - M)) - o.left) + 'px'; drop.style.top = (top - o.top) + 'px';
  }
  menuBtn.onclick = ev => { ev.stopPropagation(); drop.hidden = !drop.hidden; menuBtn.classList.toggle('on', !drop.hidden); if (!drop.hidden) placeDrop(); };
  // a press on Feedback (its button, the copy of it, its box) leaves the menu open, so it is in the picture
  const fromFeedback = t => t && t.closest && !!t.closest('#fbBtn, #fbBtnBox, .fb-ov');
  document.addEventListener('pointerdown', ev => { if (!drop.hidden && !wrapMenu.contains(ev.target) && !fromFeedback(ev.target)) closeMenu(); }, true);
  document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !drop.hidden) closeMenu(); });
  addEventListener('resize', fold);
  if (window.matchMedia) matchMedia('(orientation: portrait)').addEventListener?.('change', fold);

  render();
  // a page may call update often (compare: every 1.5 s); the bar is only redrawn when what it shows changes, so a
  // click is never lost to a redraw
  const sig = () => JSON.stringify(Object.entries(links).map(([k, L]) => [k, L && [L.href, L.tip, L.off, !!L.go]]));
  let last = '';
  const api = { el: box, nav, update(more) { Object.assign(links, more || {}); const s = sig(); if (s !== last) { last = s; render(); } }, refold: fold, get came() { return came; } };
  return api;
}
window.R360Nav = { mount, get came() { return came; }, safe, LOCAL };
})();
