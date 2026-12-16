// run-panel.js - added by the site viewer (site-viewer/serve.mjs) to a run's 360 viewer. Not part of single-run viewers.
//  - the Robot360 bar top left (nav.js, made by layout.js): Site, Compare and Report of this run
//  - the floor selector on the floor plan's header (#rpFloor)
//  - bottom-bar Date & Run stepper (#rpDateWrap) + upward calendar & per-day multi-run popover (#rpDatePop);
//    choosing a run opens it at the same spot looking the same way (#at=x,y,az,pitch,fov); PageUp / PageDown step runs.
//  - inspection tab docked inside the unified Notes | Inspect left drawer (#notesPanel via window.__notes.attachInspect):
//    floor issues as of this run; mark each still there / gone / not visible, close or reopen with a typed name.
(() => {
'use strict';
const V = window.__viewer; if (!V) return;
const RUN = decodeURIComponent((/\/run\/([^/]+)\//.exec(location.pathname) || [])[1] || '');
const $ = id => document.getElementById(id);
const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(async r => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.status); return j; });
const STATE_LBL = { new: 'new this run', present: 'still there', gone: 'gone', 'not visible': 'not visible', 'not checked': 'not checked yet', closed: 'closed' };
const STATE_CLS = { new: 'new', present: 'present', gone: 'gone', 'not visible': 'notvisible', 'not checked': 'notchecked', closed: 'closed' };
const SAME_SPOT = 0.5;
const APPROX_SPOT = 3.0;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CAL_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></svg>';
let S = null, R = null, floorRuns = [], alignedRuns = [], sameRouteRuns = [], issues = [];
const farMap = new Map();
const preloadedTracks = new Set(), preloadedPreviews = new Set();
let preloadTimer = 0, preloadAbort = null;
function cancelPreload() { clearTimeout(preloadTimer); }
function schedulePreload(r) {
  if (!r || !R || r.id === R.id || V.savingData()) return;
  clearTimeout(preloadTimer);
  preloadTimer = setTimeout(() => {
    const id = encodeURIComponent(r.id);
    if (!preloadedTracks.has(r.id) && preloadedTracks.size < 8) {
      preloadedTracks.add(r.id);
      fetch(`/run/${id}/data/track.js`, { priority: 'low' }).catch(() => { preloadedTracks.delete(r.id); });
    }
    const f = farMap.has(r.id) ? farMap.get(r.id) : -1;
    const k = r.previews && Math.min(r.previews.n - 1, Math.round(f / r.fps * r.previews.fps));
    const sk = `${r.id}:${k}`;
    if (f >= 0 && r.previews && k >= 0 && !preloadedPreviews.has(sk) && preloadedPreviews.size < 8) {
      preloadedPreviews.add(sk);
      if (preloadAbort) preloadAbort.abort();
      preloadAbort = new AbortController();
      fetch(`/run/${id}/data/thumbs/${String(k).padStart(5, '0')}.jpg`, { priority: 'low', signal: preloadAbort.signal }).catch(() => { preloadedPreviews.delete(sk); });
    }
  }, 140);
}
const msgEl = mk('div'); msgEl.id = 'rpMsg'; document.body.append(msgEl);
let msgT = 0; const say = (t, ms = 4000) => { msgEl.textContent = t; msgEl.style.display = 'block'; clearTimeout(msgT); msgT = setTimeout(() => msgEl.style.display = 'none', ms); };

function parseRunDate(r) {
  const d = r && r.start ? new Date(r.start) : null;
  if (!d || isNaN(d.getTime())) {
    return { key: 'other', year: 0, month: 0, day: 0, time: '', shortDate: r ? r.label : '', dayTitle: 'Other runs' };
  }
  const y = d.getFullYear(), m = d.getMonth(), day = d.getDate();
  const pad = n => String(n).padStart(2, '0');
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return {
    key: `${y}-${pad(m + 1)}-${pad(day)}`,
    year: y, month: m, day, time,
    shortDate: `${day} ${MONTHS[m]}`,
    dayTitle: `${DAYS[d.getDay()]} ${day} ${MONTHS[m]} ${y}`,
  };
}
function fmtDur(s) {
  if (!Number.isFinite(s) || s <= 0) return '';
  const m = Math.floor(s / 60), r = Math.round(s - 60 * m);
  return `${m}:${String(r).padStart(2, '0')}`;
}

// ---------------- floor picker on minimap header ----------------
function floorPick(F) {
  const host = document.querySelector('#mapPanel .mapTitle'); if (!host) return;
  let el = $('rpFloor'); if (el) el.remove();
  const floors = S.floors.filter(f => S.runs.some(r => r.floor === f.id));
  if (floors.length < 2) { el = mk('span', 'rp-floor', F.name); el.title = `${S.name}: ${F.name}, the only floor so far`; }
  else {
    el = mk('select', 'rp-floor'); el.title = 'Floor: pick another to open its newest run';
    for (const f of floors) { const n = S.runs.filter(r => r.floor === f.id).length, o = mk('option', '', `${f.name}`); o.value = f.id; o.title = `${n} run${n > 1 ? 's' : ''}`; el.append(o); }
    el.value = F.id;
    el.onchange = () => { const r = S.runs.filter(q => q.floor === el.value).at(-1); if (r) location.href = `/run/${encodeURIComponent(r.id)}/`; };
  }
  el.id = 'rpFloor'; host.prepend(el);
  if (V.sizeMap) { V.sizeMap(); V.drawMap(); }
}

// ---------------- bottom-left Date & Run picker (separate floating pill beside the timeline bar) ----------------
const dateWrap = mk('div', 'panel rp-datewrap hidden'); dateWrap.id = 'rpDateWrap';
const prevBtn = mk('button', 'rp-step', '‹'); prevBtn.id = 'rpPrev'; prevBtn.type = 'button';
const dateBtn = mk('button', 'rp-datebtn'); dateBtn.id = 'rpDateBtn'; dateBtn.type = 'button'; dateBtn.setAttribute('aria-expanded', 'false');
const nextRunBtn = mk('button', 'rp-step', '›'); nextRunBtn.id = 'rpNextRun'; nextRunBtn.type = 'button';
dateWrap.append(prevBtn, dateBtn, nextRunBtn);
document.body.append(dateWrap);

const datePop = mk('div', 'panel hidden'); datePop.id = 'rpDatePop';
document.body.append(datePop);
let calYear = 0, calMonth = 0, selDateKey = '';

function syncDateBarWidth() {
  const shown = !dateWrap.classList.contains('hidden') && !document.body.classList.contains('phone');
  const w = shown ? Math.ceil(dateWrap.getBoundingClientRect().width) : 0;
  document.documentElement.style.setProperty('--dateBarW', w ? (w + 8) + 'px' : '0px');
}
new ResizeObserver(syncDateBarWidth).observe(dateWrap);
function mountDateWrap() {
  if (dateWrap.parentElement !== document.body) document.body.append(dateWrap);
  syncDateBarWidth();
}
function runsByDay() {
  const byDay = new Map();
  for (const r of floorRuns) {
    const info = parseRunDate(r);
    if (!byDay.has(info.key)) byDay.set(info.key, { info, runs: [] });
    byDay.get(info.key).runs.push({ r, info });
  }
  return byDay;
}
function updateDateTrigger() {
  if (!R || floorRuns.length < 2) { dateWrap.classList.add('hidden'); syncDateBarWidth(); return; }
  dateWrap.classList.remove('hidden');
  const idx = floorRuns.findIndex(r => r.id === R.id);
  const info = parseRunDate(R);
  const byDay = runsByDay();
  const sameDay = (byDay.get(info.key)?.runs || []).length > 1;
  const multiRoute = new Set(floorRuns.map(r => r.route).filter(Boolean)).size > 1;
  const showRoute = (sameDay || multiRoute) && R.route;
  dateBtn.innerHTML = `${CAL_SVG}<span class="rp-dmain"></span>${showRoute ? '<span class="rp-droute"></span>' : ''}<span class="rp-dcar">▾</span>`;
  dateBtn.querySelector('.rp-dmain').textContent = info.time ? `${info.shortDate} · ${info.time}` : R.label;
  if (showRoute) dateBtn.querySelector('.rp-droute').textContent = R.route;
  dateBtn.title = `${R.label}${R.route ? ' · ' + R.route : ''} — click to switch date or run on this floor`;
  prevBtn.disabled = idx <= 0;
  nextRunBtn.disabled = idx < 0 || idx >= floorRuns.length - 1;
  prevBtn.title = idx > 0 ? `Previous run: ${floorRuns[idx - 1].label}${floorRuns[idx - 1].route ? ' · ' + floorRuns[idx - 1].route : ''} (PageUp)` : 'First run on this floor';
  nextRunBtn.title = idx >= 0 && idx < floorRuns.length - 1 ? `Next run: ${floorRuns[idx + 1].label}${floorRuns[idx + 1].route ? ' · ' + floorRuns[idx + 1].route : ''} (PageDown)` : 'Latest run on this floor';
  syncDateBarWidth();
}
function placeDatePop() {
  if (datePop.classList.contains('hidden')) return;
  if (document.body.classList.contains('phone')) { datePop.style.left = ''; datePop.style.right = ''; return; }
  const r = dateWrap.getBoundingClientRect(), w = datePop.offsetWidth || 300;
  const left = Math.max(8, Math.min(innerWidth - w - 8, Math.round(r.left)));
  datePop.style.left = left + 'px';
  datePop.style.right = '';
}
function toggleDatePop(on) {
  if (!R || floorRuns.length < 2) return;
  const show = on === undefined ? datePop.classList.contains('hidden') : !!on;
  datePop.classList.toggle('hidden', !show);
  dateBtn.classList.toggle('on', show);
  dateBtn.setAttribute('aria-expanded', String(show));
  if (show) {
    const info = parseRunDate(R);
    selDateKey = info.key;
    calYear = info.year || new Date().getFullYear();
    calMonth = info.year ? info.month : new Date().getMonth();
    renderDatePop();
    placeDatePop();
    updateFar(true);
  }
}
function renderDatePop() {
  if (!R || !S) return;
  const F = S.floors.find(f => f.id === R.floor);
  const byDay = runsByDay();
  const curInfo = parseRunDate(R);
  if (!byDay.has(selDateKey)) selDateKey = curInfo.key;
  datePop.innerHTML = '';

  const top = mk('div', 'rp-dp-top');
  top.append(mk('span', 'rp-dp-floor', `${F ? F.name : R.floor} · ${floorRuns.length} runs`));
  const x = mk('button', 'rp-dp-x', '×'); x.type = 'button'; x.setAttribute('aria-label', 'Close date picker'); x.onclick = () => toggleDatePop(false);
  top.append(x);
  datePop.append(top);

  if (calYear > 0) {
    const nav = mk('div', 'rp-cal-nav');
    const pm = mk('button', 'rp-cal-mv', '‹'); pm.type = 'button'; pm.title = 'Previous month';
    pm.onclick = () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } renderDatePop(); };
    const nm = mk('button', 'rp-cal-mv', '›'); nm.type = 'button'; nm.title = 'Next month';
    nm.onclick = () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } renderDatePop(); };
    nav.append(pm, mk('span', 'rp-cal-m', `${MONTHS[calMonth]} ${calYear}`), nm);
    datePop.append(nav);

    const grid = mk('div', 'rp-cal-grid');
    for (const d of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) grid.append(mk('span', 'rp-cal-wd', d));
    const first = new Date(calYear, calMonth, 1);
    const startOff = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    for (let i = 0; i < startOff; i++) grid.append(mk('span', 'rp-cal-pad'));
    const pad = n => String(n).padStart(2, '0');
    for (let d = 1; d <= daysInMonth; d++) {
      const key = `${calYear}-${pad(calMonth + 1)}-${pad(d)}`;
      const entry = byDay.get(key);
      const cell = mk('button', 'rp-cal-d'); cell.type = 'button';
      cell.dataset.date = key;
      cell.append(mk('span', '', String(d)));
      if (entry) {
        cell.classList.add('has');
        if (entry.runs.length > 1) {
          cell.append(mk('span', 'rp-cal-cnt', String(entry.runs.length)));
          cell.title = `${entry.info.dayTitle}: ${entry.runs.length} runs — click to pick`;
          cell.onclick = () => { selDateKey = key; renderDatePop(); };
        } else {
          const only = entry.runs[0].r, isOnlyCur = only.id === R.id;
          const diffAlign = only.alignment !== R.alignment;
          const far = !isOnlyCur && (diffAlign || (farMap.has(only.id) && farMap.get(only.id) < 0));
          cell.append(mk('span', 'rp-cal-dot'));
          cell.title = isOnlyCur
            ? `${entry.info.dayTitle} · ${entry.runs[0].info.time || only.label} (current run)`
            : `${entry.info.dayTitle} · ${entry.runs[0].info.time || only.label}${only.route ? ' · ' + only.route : ''} — ${far ? `opens at start (${diffAlign ? 'different map' : 'not near this spot'})` : 'click to open at this spot'}`;
          if (!isOnlyCur) {
            cell.addEventListener('pointerenter', () => schedulePreload(only));
            cell.addEventListener('focus', () => schedulePreload(only));
            cell.addEventListener('pointerleave', cancelPreload);
          }
          cell.onclick = () => { if (isOnlyCur) toggleDatePop(false); else goRun(only); };
        }
      } else {
        cell.disabled = true;
      }
      if (key === curInfo.key) cell.classList.add('cur-day');
      if (key === selDateKey) cell.classList.add('sel');
      grid.append(cell);
    }
    datePop.append(grid);
  }

  const dayEntry = byDay.get(selDateKey);
  if (dayEntry && (dayEntry.runs.length > 1 || calYear === 0)) {
    const sec = mk('div', 'rp-dayruns');
    sec.append(mk('div', 'rp-day-hd', `${dayEntry.info.dayTitle} · ${dayEntry.runs.length} run${dayEntry.runs.length > 1 ? 's' : ''}`));
    const list = mk('div', 'rp-day-list');
    for (const { r, info } of [...dayEntry.runs].reverse()) {
      const isCur = r.id === R.id;
      const diffAlign = r.alignment !== R.alignment;
      const far = !isCur && (diffAlign || (farMap.has(r.id) && farMap.get(r.id) < 0));
      const row = mk('button', 'rp-runrow' + (isCur ? ' cur' : '') + (far ? ' far' : ''));
      row.type = 'button'; row.dataset.run = r.id;
      const main = mk('div', 'rp-rr-main');
      main.append(mk('span', 'rp-rr-t', info.time || r.label));
      const name = r.route && r.route !== r.id ? r.route : (info.time ? r.id : '');
      if (name) main.append(mk('span', 'rp-rr-name', name));
      const dur = fmtDur(r.duration);
      if (dur) main.append(mk('span', 'rp-rr-dur', dur));
      row.append(main);
      const tags = mk('div', 'rp-rr-tags');
      if (isCur) tags.append(mk('span', 'chip here', 'Current'));
      else if (far) tags.append(mk('span', 'chip', diffAlign ? 'different map' : 'not at this spot'));
      if (r.issues && r.issues.open) tags.append(mk('span', 'chip present', `${r.issues.open} open`));
      if (tags.childElementCount) row.append(tags);
      row.title = isCur ? 'Currently viewing this run' : far ? (diffAlign ? 'Different map — opens at start' : `Never within ${APPROX_SPOT} m of this spot — opens at start`) : `Open ${r.label} at this spot`;
      if (!isCur) {
        row.addEventListener('pointerenter', () => schedulePreload(r));
        row.addEventListener('focus', () => schedulePreload(r));
        row.addEventListener('pointerleave', cancelPreload);
      }
      row.onclick = () => { if (!isCur) goRun(r); else toggleDatePop(false); };
      list.append(row);
    }
    sec.append(list);
    datePop.append(sec);
  }
}
prevBtn.onclick = () => { const i = floorRuns.findIndex(r => r.id === R.id); if (i > 0) goRun(floorRuns[i - 1]); };
nextRunBtn.onclick = () => { const i = floorRuns.findIndex(r => r.id === R.id); if (i >= 0 && i < floorRuns.length - 1) goRun(floorRuns[i + 1]); };
const stepPreload = dir => () => { const i = floorRuns.findIndex(r => r.id === R.id); if (i >= 0 && floorRuns[i + dir]) schedulePreload(floorRuns[i + dir]); };
prevBtn.addEventListener('pointerenter', stepPreload(-1)); prevBtn.addEventListener('focus', stepPreload(-1)); prevBtn.addEventListener('pointerleave', cancelPreload);
nextRunBtn.addEventListener('pointerenter', stepPreload(1)); nextRunBtn.addEventListener('focus', stepPreload(1)); nextRunBtn.addEventListener('pointerleave', cancelPreload);
dateBtn.onclick = ev => { ev.stopPropagation(); toggleDatePop(); dateBtn.blur(); };
document.addEventListener('pointerdown', ev => {
  if (datePop.classList.contains('hidden')) return;
  if (datePop.contains(ev.target) || dateWrap.contains(ev.target) || ev.target.closest('.fb-ov, #fbBtn, #fbBtnBox')) return;
  toggleDatePop(false);
});

function here() { const i = V.st.frame; return { x: V.fx(i), y: V.fy(i), az: V.viewMapHeading(i), pitch: V.st.pitch, fov: V.st.fov }; }
function goRun(r) {
  V.pv.pause();
  say('Opening ' + r.label + '…', 6000);
  if (R && r.alignment !== R.alignment) { location.href = `/run/${encodeURIComponent(r.id)}/`; return; }
  const h = here();
  location.href = `/run/${encodeURIComponent(r.id)}/#at=${h.x.toFixed(3)},${h.y.toFixed(3)},${h.az.toFixed(1)},${h.pitch.toFixed(1)},${h.fov.toFixed(0)}`;
}
let farCache = { frame: -1 };
async function updateFar(force = false) {   // mark runs that never passed within APPROX_SPOT of where we are now
  if (!R || alignedRuns.length < 2) return;
  if (!force && farCache.frame === V.st.frame) return;
  if (!force && datePop.classList.contains('hidden')) return;
  farCache.frame = V.st.frame;
  const h = here(), request = farCache.frame;
  try {
    const j = await fetch(`/api/spot?floor=${encodeURIComponent(R.floor)}&x=${h.x}&y=${h.y}&max=${APPROX_SPOT}`).then(r => r.json());
    if (request !== farCache.frame) return;
    farMap.clear();
    for (const q of j.items || []) farMap.set(q.run, q.frame);
    if (!datePop.classList.contains('hidden')) renderDatePop();
  } catch { }
}
let farTimer = 0; const scheduleFar = () => { if (datePop.classList.contains('hidden')) return; clearTimeout(farTimer); farTimer = setTimeout(() => updateFar(false), 350); };
function compareUrl() {   // this run at the nearest stop (within 1 m), else at this spot, looking the same way
  const h = here();
  let best = null; for (const q of R.stops) { const d = Math.hypot(q.x - h.x, q.y - h.y); if (d < 1.0 && (!best || d < best.d)) best = { q, d }; }
  return best ? `/compare.html?run=${encodeURIComponent(R.id)}&stop=${best.q.n}&az=${h.az.toFixed(1)}`
    : `/compare.html?run=${encodeURIComponent(R.id)}&x=${h.x.toFixed(3)}&y=${h.y.toFixed(3)}&az=${h.az.toFixed(1)}`;
}
function compareHere() {
  if (!sameRouteRuns.some(r => r.id !== R.id)) { say(`Only one run of ${R.route || 'this route'} so far: nothing to compare yet`); return; }
  const nav = window.__layout && window.__layout.nav, b = nav && nav.el.querySelector('[data-place="compare"]');
  if (b) b.click(); else location.href = compareUrl();
}
// arriving from another run: stay at the same or nearest spot (within APPROX_SPOT), looking the same way in the building
function arrive() {
  const m = /#at=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/.exec(location.hash); if (!m) return;
  const [x, y, az, pitch, fov] = m.slice(1).map(Number);
  const { frame: f, distance: best } = V.resolveSpot(x, y, R.stops.map(q => [q.x, q.y, q.frame]));
  history.replaceState(null, '', location.pathname);
  if (f < 0) {
    V.pv.pause();
    if (V.st.frame !== 0) V.seekFrame(0);
    V.setMode('follow'); V.lookAhead();
    say(`${R.label} did not pass near that spot (closest ${Number.isFinite(best) ? best.toFixed(1) + ' m' : 'far'}) — opened at the start.`, 6000);
    return;
  }
  V.pv.pause();
  if (V.st.frame !== f) V.seekFrame(f);
  V.setMode('world');
  if (V.lookAz) V.lookAz(az, f); else V.st.M = V.wrap180(az);
  V.st.pitch = Math.max(-85, Math.min(85, pitch));
  V.st.fov = Math.max(30, Math.min(120, fov));
  V.st.dirty = true; V.updateHud();
  const where = best <= SAME_SPOT ? `same spot (${Math.round(best * 100)} cm away)` : `nearest spot (${best.toFixed(1)} m away)`;
  say(`${R.label}: ${where}, looking the same way`, 3000);
}

// ---------------- inspection pane (docked inside unified Notes | Inspect drawer) ----------------
const panel = mk('div', 'rp-docked'); panel.id = 'rpPanel';
panel.innerHTML = `<div class="rp-subhdr"><span id="rpProgress">Inspection</span><button type="button" id="rpNext">Next unchecked</button></div>
<div class="rp-name" id="rpName"><input type="text" id="rpWho" placeholder="Your name (typed by you, needed to mark or close)" autocomplete="off">
<div class="why">Mark what you see in <b>this</b> run. "Gone" does not close an issue; closing is separate.</div></div>
<div style="display:flex;gap:4px;padding:0 10px 6px" id="rpFilt"><button data-f="todo" class="on">Needs a look</button><button data-f="open">Open</button><button data-f="all">All</button></div>
<div id="rpList"></div>`;
let pfilter = 'todo', cursor = null;
const pending = () => issues.filter(it => stateHere(it) === 'not checked' && it.closed?.run !== R.id).sort((a, b) => b.severity - a.severity || a.num - b.num);
function inspect(it) {
  const note = window.__notes?.doc.items.find(n => n.id === it.id);
  if (!note) { say('This issue has no matching location in this visit.'); return; }
  if (window.__cloud?.on) window.__cloud.show(false);
  window.__notes.jumpTo(note, false);
  cursor = it.id; renderPanel();
  $('rpList').querySelector('.reviewing')?.scrollIntoView({ block: 'nearest' });
}
panel.querySelector('#rpNext').onclick = () => {
  const todo = pending();
  if (!todo.length) return;
  panel.querySelector('#rpFilt [data-f="todo"]').click();
  inspect(todo[(todo.findIndex(it => it.id === cursor) + 1) % todo.length]);
};
panel.querySelectorAll('#rpFilt button').forEach(b => b.onclick = () => { pfilter = b.dataset.f; panel.querySelectorAll('#rpFilt button').forEach(x => x.classList.toggle('on', x === b)); renderPanel(); });

function renderControls() {
  const F = S.floors.find(f => f.id === R.floor);
  const nav = window.__layout && window.__layout.nav, others = sameRouteRuns.filter(r => r.id !== R.id);
  const rName = R.route || 'this route';
  if (nav) nav.update({
    site: { href: `/?floor=${encodeURIComponent(R.floor)}&run=${encodeURIComponent(R.id)}`, tip: `${S.name}: every run, compare at the stops, issues across runs, run reports` },
    compare: others.length ? { go: compareUrl, tip: `Compare ${rName} side by side with another run` } : { off: `Only one run of ${rName} so far: nothing to compare yet` },
    report: { href: `/report/${encodeURIComponent(R.id)}`, tip: `The printable report of ${R.label}` },
  });
  floorPick(F);
  mountDateWrap();
  updateDateTrigger();
  const titleEl = $('title');
  if (titleEl) titleEl.textContent = [R.label, F ? F.name : R.floor, R.route].filter(Boolean).join(' · ');
}

function togglePanel(on) {
  if (window.__notes && window.__notes.toggleList) {
    window.__notes.toggleList(on, 'inspect');
  }
}
async function loadIssues() {
  if (!R) return;
  const j = await fetch(`/api/issues?floor=${encodeURIComponent(R.floor)}`).then(r => r.json());
  issues = j.items;
  renderPanel();
}
const stateHere = it => (it.perRun.find(p => p.run === R.id) || {}).state;
function renderPanel() {
  const list = panel.querySelector('#rpList'); if (!list) return;
  list.innerHTML = '';
  const left = pending().length;
  panel.querySelector('#rpProgress').textContent = left ? left + ' unchecked' : 'All checked';
  panel.querySelector('#rpNext').disabled = !left;
  if (window.__notes && window.__notes.setInspectBadge) window.__notes.setInspectBadge(left);
  const vis = issues.filter(it => stateHere(it)).filter(it => { const s = stateHere(it); return pfilter === 'all' || (pfilter === 'open' ? s !== 'closed' && !(it.closed && it.closed.run === R.id) : s === 'not checked' && it.closed?.run !== R.id); }).sort((a, b) => (pfilter === 'todo' ? b.severity - a.severity : 0) || a.num - b.num);
  if (!vis.length) list.append(mk('div', 'dim', pfilter === 'todo' ? 'Nothing left to check in this run.' : 'No issues on this floor as of this run.'));
  for (const it of vis) {
    const s = stateHere(it), el = mk('div', 'rp-it'), h = mk('div', 'h');
    h.append(mk('b', '', '#' + it.num), mk('span', '', it.category), mk('span', 'chip ' + (STATE_CLS[s] || ''), STATE_LBL[s] || s));
    if (it.closed) h.append(mk('span', 'chip closed', it.closed.run === R.id ? 'closed here' : 'closed'));
    el.classList.toggle('reviewing', cursor === it.id);
    h.title = 'Show it in this run'; h.tabIndex = 0; h.setAttribute('role', 'button');
    h.onclick = () => inspect(it); h.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inspect(it); } };
    const cCnt = (it.comments || []).length;
    el.append(h, mk('div', 'txt', `${it.notes || ''}${it.firstRun !== R.id ? ` · since ${it.firstLabel}` : ''}${cCnt ? ` · ${cCnt} comment${cCnt === 1 ? '' : 's'}` : ''}`));
    const acts = mk('div', 'acts');
    if (s !== 'new' && s !== 'closed') for (const st of ['present', 'gone', 'not visible']) {
      const b = mk('button', s === st ? 'on' : '', STATE_LBL[st]); b.onclick = () => act(it, 'observe', { state: st }); acts.append(b);
    }
    if (s !== 'closed') { const c = mk('button', '', it.closed ? 'Reopen' : 'Close…'); c.onclick = () => it.closed ? act(it, 'reopen', {}) : closeFlow(it, el); acts.append(c); }
    el.append(acts); list.append(el);
  }
}
function who() {
  const input = panel.querySelector('#rpWho');
  const w = input.value.trim();
  panel.querySelector('#rpName').classList.toggle('need', !w);
  if (!w) { input.focus(); say('Type your name first: it is never filled in for you'); }
  return w;
}
function closeFlow(it, el) {
  if (!who()) return;
  const box = mk('div', 'acts'); const note = mk('input'); note.type = 'text'; note.placeholder = 'Why it can be closed (optional)';
  const ok = mk('button', '', 'Close issue'), no = mk('button', '', 'Cancel');
  ok.onclick = () => act(it, 'close', { note: note.value }); no.onclick = renderPanel;
  box.append(note, ok, no); el.append(box); note.focus();
}
async function act(it, what, extra) {
  const by = who(); if (!by) return;
  try {
    const j = await post(`/api/issues/${it.id}/${what}`, { run: R.id, by, ...extra });
    const n = window.__notes && window.__notes.doc.items.find(x => x.id === it.id);
    if (n) {
      for (const k of ['status', 'updated', 'history', 'observations', 'closed', 'comments']) {
        if (k in j.item) n[k] = j.item[k];
      }
      window.__notes.render(); V.drawMap();
      if (window.__notes.refreshCard) window.__notes.refreshCard(n.id);
    }
    say(what === 'observe' ? `#${it.num}: ${STATE_LBL[extra.state]} (marked by ${by})` : `#${it.num} ${what === 'close' ? 'closed' : 'reopened'} by ${by}`, 2500);
    await loadIssues();
  } catch (e) { say('Could not save: ' + e.message); }
}

// ---------------- inline 360 vs 360 date split (Split menu -> Another date) ----------------
const ds = (() => {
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
  const trackCache = new Map();

  const peers = () => {
    const same = sameRouteRuns.filter(r => r.id !== R?.id);
    return same.length ? same : alignedRuns.filter(r => r.id !== R?.id);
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
  function uploadVid() {
    if (!gl || vid.readyState < 2 || !vid.videoWidth) return;
    if (!vidTex) vidTex = makeTex(vid.videoWidth, vid.videoHeight);
    gl.bindTexture(gl.TEXTURE_2D, vidTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, vid);
    vidReady = true; dirty = true;
  }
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
    const cb = () => { lastVfc = performance.now(); if (on) uploadVid(); vid.requestVideoFrameCallback(cb); };
    vid.requestVideoFrameCallback(cb);
  } else useRaf = true;
  vid.addEventListener('loadeddata', () => { if (on) { uploadVid(); schedStill(); } });
  vid.addEventListener('seeked', () => { if (on) { uploadVid(); schedStill(); } });

  function matchFrame(t, x, y, prev) {
    const rows = t.rows, n = t.frames;
    let d0 = Infinity, best = 0;
    for (let i = 0; i < n; i++) {
      const d = Math.hypot(rows[4 * i] / 100 - x, rows[4 * i + 1] / 100 - y);
      if (d < d0) { d0 = d; best = i; }
    }
    if (prev >= 0 && d0 <= APPROX_SPOT) {
      let bd = Infinity, bf = best;
      const lim = d0 + 0.25;
      for (let i = 0; i < n; i++) {
        const d = Math.hypot(rows[4 * i] / 100 - x, rows[4 * i + 1] / 100 - y);
        if (d > lim) continue;
        const dt = Math.abs(i - prev);
        if (dt < bd) { bd = dt; bf = i; }
      }
      best = bf;
      d0 = Math.hypot(rows[4 * best] / 100 - x, rows[4 * best + 1] / 100 - y);
    }
    return { frame: best, dist: d0 };
  }
  function syncFrame(force = false) {
    if (!on || !trk) return;
    const lf = V.st.frame;
    if (!force && lf === lastLeftF) return;
    lastLeftF = lf;
    const m = matchFrame(trk, V.fx(lf), V.fy(lf), force ? -1 : rf);
    const prevRf = rf;
    rf = m.frame; rDist = m.dist;
    const targetT = (rf + 0.5) / trk.fps;
    if (rDist > APPROX_SPOT) {
      notice.textContent = `${rightRun.label}: not at this spot (closest ${rDist.toFixed(1)} m)`;
      notice.classList.remove('hidden');
    } else if (rDist > SAME_SPOT) {
      notice.textContent = `Nearest spot · ${rDist.toFixed(1)} m away`;
      notice.classList.remove('hidden');
    } else {
      notice.classList.add('hidden');
    }
    if (!V.pv.paused && rDist <= APPROX_SPOT) {
      cancelStill();
      if (vid.playbackRate !== V.pv.playbackRate) vid.playbackRate = V.pv.playbackRate;
      const forward = rf >= prevRf && (rf - prevRf) <= trk.fps * 2;
      if (vid.readyState >= 1) {
        if (!forward || Math.abs(vid.currentTime - targetT) > 0.35) vid.currentTime = targetT;
        if (vid.paused) vid.play().catch(() => { });
      }
    } else {
      if (!vid.paused) vid.pause();
      if (vid.readyState >= 1 && (force || Math.abs(vid.currentTime - targetT) > 0.04)) {
        stillFrame = -1;
        vid.currentTime = targetT;
      }
      schedStill();
    }
    dirty = true;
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
      const f = !V.pv.paused && vid.readyState >= 2 ? clamp(Math.round(vid.currentTime * trk.fps), 0, trk.frames - 1) : rf;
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
      if (!vid.paused && (useRaf || performance.now() - lastVfc > 250)) uploadVid();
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
    for (const r of list) { const o = mk('option', '', r.label + (r.route && r.route !== R.route ? ` · ${r.route}` : '')); o.value = r.id; sel.append(o); }
    if (rightRun) sel.value = rightRun.id;
    const idx = list.findIndex(r => r.id === rightRun?.id);
    bPrev.disabled = idx <= 0;
    bNext.disabled = idx < 0 || idx >= list.length - 1;
    bReveal.classList.toggle('on', mode === 'reveal');
    lockBtn.classList.toggle('on', locked);
    lockBtn.textContent = locked ? '🔒 Linked' : '🔓 Free';
    lockBtn.title = locked ? 'Locked: both dates turn and zoom together (click to look independently)' : 'Unlocked: look independently on the right date (click to re-link)';
    if (R) {
      const info = parseRunDate(R);
      tagL.textContent = info.time ? `${info.shortDate} · ${info.time}` : R.label;
    }
  }
  async function loadRight(r) {
    if (!r) return;
    rightRun = r; paintBar();
    cancelStill(); stillFrame = -1; vidReady = false;
    if (vidTex && gl) { gl.deleteTexture(vidTex); vidTex = null; }
    notice.textContent = `Loading ${r.label}…`; notice.classList.remove('hidden');
    let t = trackCache.get(r.id);
    if (!t) {
      t = await fetch(`/api/track?run=${encodeURIComponent(r.id)}`).then(x => x.json());
      trackCache.set(r.id, t);
    }
    if (!on || rightRun?.id !== r.id) return;
    trk = t;
    const lf = V.st.frame;
    const m = matchFrame(trk, V.fx(lf), V.fy(lf), -1);
    rf = m.frame; rDist = m.dist; lastLeftF = lf;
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
    const curIdx = alignedRuns.findIndex(r => r.id === R.id);
    const pick = (targetId && list.find(r => r.id === targetId)) || (rightRun && list.find(r => r.id === rightRun.id))
      || (curIdx > 0 && list.find(r => r.id === alignedRuns[curIdx - 1].id)) || list[list.length - 1];
    V.draw(); V.drawMap(); if (V.hooks.resize) V.hooks.resize();
    if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
    await loadRight(pick);
  }
  function close() {
    if (!on) return;
    stopCoast();
    on = false; mode = 'split'; cancelStill(); vid.pause();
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
  V.pv.addEventListener('ratechange', () => { if (on && !vid.paused) vid.playbackRate = V.pv.playbackRate; });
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
})();
window.__dateSplit = ds;

// ---------------- keys, start ----------------
const prevKey = V.hooks.keydown;
V.hooks.keydown = ev => {
  if (ev.key === 'Escape' && !datePop.classList.contains('hidden')) { toggleDatePop(false); return true; }
  if (ev.key === 'PageUp' || ev.key === 'PageDown') {
    ev.preventDefault(); const i = floorRuns.findIndex(r => r.id === R.id), n = floorRuns[i + (ev.key === 'PageUp' ? -1 : 1)];
    if (n) goRun(n); else say(ev.key === 'PageUp' ? 'This is the first run on this floor' : 'This is the latest run on this floor'); return true;
  }
  if (ev.shiftKey && (ev.key === 'D' || ev.key === 'd') && !ev.ctrlKey && !ev.metaKey && !(window.__notes && window.__notes.drawing)) {
    if (ds.on) ds.close(); else if (ds.available) ds.open();
    return true;
  }
  if ((ev.key === 'i' || ev.key === 'I') && !ev.ctrlKey) { togglePanel(); return true; }
  return prevKey ? prevKey(ev) : false;
};
const helpT = document.querySelector('#helpBox table');
if (helpT) for (const [k, t] of [['PageUp / PageDown', 'previous / next run on this floor, at the same spot looking the same way (or the date picker on the bottom bar)'], ['I', 'inspection tab in the Notes drawer: mark each open issue still there / gone / not visible for this run, close or reopen (name typed)']]) { const tr = mk('tr'); tr.append(mk('td', '', k), mk('td', '', t)); helpT.append(tr); }
const prevResize = V.hooks.resize; V.hooks.resize = () => { if (prevResize) prevResize(); syncDateBarWidth(); placeDatePop(); };
const prevMap = V.hooks.afterMap; V.hooks.afterMap = ctx => { if (prevMap) prevMap(ctx); drawStops(ctx); scheduleFar(); };
function drawStops(ctx) {   // the route's stops on the viewer's floor plan
  if (!S) return; const F = S.floors.find(f => f.id === R.floor), Rt = F.routes.find(x => x.id === R.route); if (!Rt) return;
  const rot = (V.mv && V.mv.rot ? -V.mv.rot : 0) * Math.PI / 180;
  for (const s of Rt.stops) {
    const X = V.msx(s.x), Y = V.msy(s.y), hit = R.stops.some(q => q.n === s.n);
    ctx.save(); ctx.translate(X, Y); if (rot) ctx.rotate(rot);
    ctx.beginPath(); ctx.arc(0, 0, 6.5, 0, 7); ctx.fillStyle = hit ? 'rgba(79,179,255,.9)' : 'rgba(255,107,90,.9)'; ctx.fill();
    ctx.fillStyle = '#001522'; ctx.font = 'bold 9px Segoe UI'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.n, 0, 0.5);
    ctx.restore();
  }
}
async function start() {
  S = await fetch('/api/site').then(r => r.json()); R = S.runs.find(r => r.id === RUN); if (!R) return;
  floorRuns = S.runs.filter(r => r.floor === R.floor);
  alignedRuns = floorRuns.filter(r => r.alignment === R.alignment);
  sameRouteRuns = alignedRuns.filter(r => r.route === R.route);
  document.title = `${R.label} · ${S.floors.find(f => f.id === R.floor).name} - ${S.name}`;
  if (window.__notes && window.__notes.attachInspect) {
    window.__notes.attachInspect(panel, { onOpen: () => loadIssues() });
  } else {
    document.body.append(panel);
  }
  renderControls();
  if (window.__layout && window.__layout.syncSplit) window.__layout.syncSplit();
  V.drawMap();
  const onArrive = () => arrive();
  onArrive();
  addEventListener('hashchange', onArrive);
  await loadIssues();
  if (new URLSearchParams(location.search).get('inspect') === '1') togglePanel(true);
}
window.__runPanel = { get site() { return S; }, get run() { return R; }, get floorRuns() { return floorRuns; }, togglePanel, toggleDatePop, goRun, compareHere, loadIssues };
start().catch(e => console.warn('run panel', e));
})();
