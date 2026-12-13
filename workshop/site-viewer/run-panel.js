// run-panel.js - added by the site viewer (site-viewer/serve.mjs) to a run's 360 viewer. Not part of single-run viewers.
//  - the Robot360 bar top left (nav.js, made by layout.js): Site, Compare (the split view at the nearest stop, or at
//    this spot) and Report of this run; their Back returns to this run at this moment
//  - the floor, on the floor plan's header (feedback 6d7d): with more than one floor it is a menu that opens the
//    newest run of the floor you pick
//  - run bar: one chip per run on this floor (labelled by start time). Choosing a run opens it at the same
//    spot looking the same way in the building (#at=x,y,az,pitch,fov); PageUp / PageDown step runs.
//  - inspection panel: the floor's issues as of this run; mark each still there / gone / not visible, close or reopen,
//    always with a typed name (never filled in or remembered)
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
let S = null, R = null, floorRuns = [], issues = [];
let visibleStops = [];
const msgEl = mk('div'); msgEl.id = 'rpMsg'; document.body.append(msgEl);
let msgT = 0; const say = (t, ms = 4000) => { msgEl.textContent = t; msgEl.style.display = 'block'; clearTimeout(msgT); msgT = setTimeout(() => msgEl.style.display = 'none', ms); };

// ---------------- run bar ----------------
const bar = mk('div', 'panel'); bar.id = 'rpBar'; document.body.append(bar);
function renderBar() {
  bar.innerHTML = '';
  const F = S.floors.find(f => f.id === R.floor);
  // the site, Compare and Report are in the Robot360 bar top left (nav.js, one standard bar on every page)
  const nav = window.__layout && window.__layout.nav, others = floorRuns.filter(r => r.id !== R.id);
  if (nav) nav.update({
    site: { href: `/?floor=${encodeURIComponent(R.floor)}&run=${encodeURIComponent(R.id)}`, tip: `${S.name}: every run, compare at the stops, issues across runs, run reports` },
    compare: others.length ? { go: compareUrl, tip: 'This spot side by side with another run on this floor' } : { off: 'Only one run on this floor so far: nothing to compare yet' },
    report: { href: `/report/${encodeURIComponent(R.id)}`, tip: `The printable report of ${R.label}` },
  });
  floorPick(F);
  if (floorRuns.length < 2) bar.append(mk('span', 'dim', 'Only run on this floor so far'));
  else for (const r of floorRuns) {
    const b = mk('button', 'runchip' + (r.id === R.id ? ' cur' : ''), r.label); b.dataset.run = r.id;
    b.title = r.id === R.id ? 'This run' : `Open ${r.label} at this spot (PageUp / PageDown)`;
    b.onclick = () => { if (r.id !== R.id) goRun(r); };
    bar.append(b);
  }
  bar.append(mk('span', 'sep'));
  const ins = mk('button', '', 'Inspection'); ins.id = 'rpInsBtn'; ins.title = 'Issues on this floor as of this run: mark each one, close with your name (I)'; ins.onclick = () => togglePanel();
  const route=F.routes.find(t=>t.id===R.route);
  if(route?.stops.length) {
    window.__tools.addStopToggle(show => {
      visibleStops = show ? route.stops : [];
      V.drawMap();
    });
    const pick=mk('select'); pick.id='rpStops';
    pick.setAttribute('aria-label','Jump to inspection stop');
    pick.append(mk('option','',`Stops ${R.stopsReached}/${route.stops.length}`));
    for(const stop of route.stops){
      const match=R.stops.find(s=>s.n===stop.n);
      const label=stop.name||'Stop '+stop.n;
      const option=mk('option','',label+(match?' · '+Math.floor(match.t/60)+':'+String(Math.floor(match.t%60)).padStart(2,'0'):' · missed'));
      option.value=String(stop.n);option.disabled=!match;pick.append(option);
    }
    pick.onchange=()=>{
      const stop=R.stops.find(s=>s.n===Number(pick.value));pick.selectedIndex=0;pick.blur();
      if(!stop)return;
      V.pv.pause(); V.seekFrame(stop.frame); V.setMode('world'); V.st.M=V.wrap180(stop.heading);
      V.st.pitch=-5; V.st.fov=90; V.st.dirty=true; V.updateHud();
      say(`Stop ${stop.n} · ${Math.round(stop.d*100)} cm from target`,2400);
    };
    panel.querySelector('#rpStops')?.remove();
    panel.querySelector('.hdr').after(pick);
  }
  bar.append(ins);
  updateFar();
}
// the floor on the plan's header, where the plan is (feedback 6d7d: "include floor level so later we could jump between
// floors"); with more floors, pick one to open its newest run (at its start: another floor has no same spot)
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
}
function here() { const i = V.st.frame; return { x: V.fx(i), y: V.fy(i), az: V.viewMapHeading(i), pitch: V.st.pitch, fov: V.st.fov }; }
function goRun(r) { const h = here(); location.href = `/run/${encodeURIComponent(r.id)}/#at=${h.x.toFixed(3)},${h.y.toFixed(3)},${h.az.toFixed(1)},${h.pitch.toFixed(1)},${h.fov.toFixed(0)}`; }
let farCache = { frame: -1 };
async function updateFar() {   // grey out runs that never passed within 0.5 m of where we are now
  if (floorRuns.length < 2 || farCache.frame === V.st.frame) return; farCache.frame = V.st.frame;
  const h = here(), request=farCache.frame;
  try {
    const j = await fetch(`/api/spot?floor=${encodeURIComponent(R.floor)}&x=${h.x}&y=${h.y}`).then(r => r.json());
    if(request!==farCache.frame)return;
    for (const b of bar.querySelectorAll('.runchip')) { const s = j.items.find(q => q.run === b.dataset.run); b.classList.toggle('far', !!s && s.frame < 0 && b.dataset.run !== R.id); if (s && s.frame < 0 && b.dataset.run !== R.id) b.title = 'Never within 0.5 m of this spot'; }
  } catch { }
}
let farTimer = 0; const scheduleFar = () => { clearTimeout(farTimer); farTimer = setTimeout(updateFar, 400); };
function compareUrl() {   // this run at the nearest stop (within 1 m), else at this spot, looking the same way
  const h = here();
  let best = null; for (const q of R.stops) { const d = Math.hypot(q.x - h.x, q.y - h.y); if (d < 1.0 && (!best || d < best.d)) best = { q, d }; }
  return best ? `/compare.html?run=${encodeURIComponent(R.id)}&stop=${best.q.n}&az=${h.az.toFixed(1)}`
    : `/compare.html?run=${encodeURIComponent(R.id)}&x=${h.x.toFixed(3)}&y=${h.y.toFixed(3)}&az=${h.az.toFixed(1)}`;
}
function compareHere() {
  if (!floorRuns.some(r => r.id !== R.id)) { say('Only one run on this floor so far: nothing to compare yet'); return; }
  const nav = window.__layout && window.__layout.nav, b = nav && nav.el.querySelector('[data-place="compare"]');
  if (b) b.click(); else location.href = compareUrl();
}
// arriving from another run: same spot (prefer this run's stop there), same direction in the building
function arrive() {
  const m = /#at=([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/.exec(location.hash); if (!m) return;
  const [x, y, az, pitch, fov] = m.slice(1).map(Number);
  let f = -1, best = SAME_SPOT;
  for (const q of R.stops) { const d = Math.hypot(q.x - x, q.y - y); if (d <= best) { best = d; f = q.frame; } }
  if (f < 0) { let bd = SAME_SPOT; for (let i = 0; i < V.N; i++) { const d = Math.hypot(V.fx(i) - x, V.fy(i) - y); if (d < bd) { bd = d; f = i; } } best = bd; }
  history.replaceState(null, '', location.pathname);
  if (f < 0) { let nd = 1e9; for (let i = 0; i < V.N; i += 3) nd = Math.min(nd, Math.hypot(V.fx(i) - x, V.fy(i) - y));
    say(`${R.label} never came within ${SAME_SPOT} m of that spot (closest ${nd.toFixed(1)} m), so the view stays at the start of this run.`, 7000); return; }
  V.pv.pause(); V.seekFrame(f); V.setMode('world'); V.st.M = V.wrap180(az); V.st.pitch = pitch; V.st.fov = fov; V.st.dirty = true; V.updateHud();
  say(`${R.label}: same spot (${(best * 100).toFixed(0)} cm away), looking the same way in the building`, 3000);
}

// ---------------- inspection panel ----------------
const panel = mk('div', 'panel hidden'); panel.id = 'rpPanel';
panel.innerHTML = `<div class="hdr"><span id="rpProgress">Inspection</span><button type="button" id="rpNext">Next unchecked</button><button type="button" aria-label="Close inspection" id="rpDone">×</button></div>
<div class="rp-name" id="rpName"><input type="text" id="rpWho" placeholder="Your name (typed by you, needed to mark or close)" autocomplete="off">
<div class="why">Mark what you see in <b>this</b> run. "Gone" does not close an issue; closing is separate.</div></div>
<div style="display:flex;gap:4px;padding:0 10px 6px" id="rpFilt"><button data-f="todo" class="on">Needs a look</button><button data-f="open">Open</button><button data-f="all">All</button></div>
<div id="rpList"></div>`;
document.body.append(panel);
let pfilter = 'todo', cursor=null;
const pending = () => issues.filter(it=>stateHere(it)==='not checked' && it.closed?.run!==R.id).sort((a,b)=>b.severity-a.severity || a.num-b.num);
$('rpDone').onclick=()=>togglePanel(false);
function inspect(it) {
  const note=window.__notes?.doc.items.find(n=>n.id===it.id);
  if(!note){say('This issue has no matching location in this visit.');return;}
  if(window.__cloud?.on)window.__cloud.show(false);
  window.__notes.jumpTo(note,false);
  cursor=it.id; renderPanel();
  $('rpList').querySelector('.reviewing')?.scrollIntoView({block:'nearest'});
}
$('rpNext').onclick=()=>{
  const todo=pending();
  if(!todo.length)return;
  $('rpFilt').querySelector('[data-f="todo"]').click();
  inspect(todo[(todo.findIndex(it=>it.id===cursor)+1)%todo.length]);
};
panel.querySelectorAll('#rpFilt button').forEach(b => b.onclick = () => { pfilter = b.dataset.f; panel.querySelectorAll('#rpFilt button').forEach(x => x.classList.toggle('on', x === b)); renderPanel(); });
function placePanel() {
  const mp = $('mapPanel'), top = mp && !mp.classList.contains('hidden') ? mp.getBoundingClientRect().bottom + 10 : 12;
  const bh = V.barH ? V.barH() : 76;
  panel.style.top = (innerHeight - top - bh < 240 ? 12 : top) + 'px'; panel.style.bottom = bh + 'px';
}
function togglePanel(on) { const show = on ?? panel.classList.contains('hidden'); panel.classList.toggle('hidden', !show); document.body.classList.toggle('inspecting',show); $('rpInsBtn') && $('rpInsBtn').classList.toggle('on', show); if (show) { placePanel(); loadIssues(); } }
async function loadIssues() { const j = await fetch(`/api/issues?floor=${encodeURIComponent(R.floor)}`).then(r => r.json()); issues = j.items; renderPanel(); }
const stateHere = it => (it.perRun.find(p => p.run === R.id) || {}).state;
function renderPanel() {
  const list = $('rpList'); list.innerHTML = '';
  const left=pending().length; $('rpProgress').textContent=left ? left+' unchecked' : 'All checked'; $('rpNext').disabled=!left;
  const vis = issues.filter(it => stateHere(it)).filter(it => { const s = stateHere(it); return pfilter === 'all' || (pfilter === 'open' ? s !== 'closed' && !(it.closed && it.closed.run === R.id) : s === 'not checked' && it.closed?.run!==R.id); }).sort((a, b) => (pfilter==='todo' ? b.severity-a.severity:0) || a.num - b.num);
  if (!vis.length) list.append(mk('div', 'dim', pfilter === 'todo' ? 'Nothing left to check in this run.' : 'No issues on this floor as of this run.'));
  for (const it of vis) {
    const s = stateHere(it), el = mk('div', 'rp-it'), h = mk('div', 'h');
    h.append(mk('b', '', '#' + it.num), mk('span', '', it.category), mk('span', 'chip ' + (STATE_CLS[s] || ''), STATE_LBL[s] || s));
    if (it.closed) h.append(mk('span', 'chip closed', it.closed.run === R.id ? 'closed here' : 'closed'));
    el.classList.toggle('reviewing',cursor===it.id);
    h.title = 'Show it in this run'; h.tabIndex=0; h.setAttribute('role','button');
    h.onclick=()=>inspect(it); h.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault();inspect(it); } };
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
  const w = $('rpWho').value.trim();
  $('rpName').classList.toggle('need', !w);
  if (!w) { $('rpWho').focus(); say('Type your name first: it is never filled in for you'); }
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
    // keep the viewer's own copy in step, so a later save from a note card can't undo this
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

// ---------------- keys, start ----------------
const prevKey = V.hooks.keydown;
V.hooks.keydown = ev => {
  if (ev.key === 'PageUp' || ev.key === 'PageDown') {
    ev.preventDefault(); const i = floorRuns.findIndex(r => r.id === R.id), n = floorRuns[i + (ev.key === 'PageUp' ? -1 : 1)];
    if (n) goRun(n); else say(ev.key === 'PageUp' ? 'This is the first run on this floor' : 'This is the latest run on this floor'); return true;
  }
  if ((ev.key === 'i' || ev.key === 'I') && !ev.ctrlKey) { togglePanel(); return true; }
  return prevKey ? prevKey(ev) : false;
};
// help rows for the site viewer's keys (the help box is in index.html)
const helpT = document.querySelector('#helpBox table');
if (helpT) for (const [k, t] of [['PageUp / PageDown', 'previous / next run on this floor, at the same spot looking the same way (or ‹ › on the run pill)'], ['I', 'inspection: mark each open issue still there / gone / not visible for this run, close or reopen (name typed)']]) { const tr = mk('tr'); tr.append(mk('td', '', k), mk('td', '', t)); helpT.append(tr); }
const prevResize = V.hooks.resize; V.hooks.resize = () => { if (prevResize) prevResize(); if (!panel.classList.contains('hidden')) placePanel(); };
const prevMap = V.hooks.afterMap; V.hooks.afterMap = ctx => { if (prevMap) prevMap(ctx); drawStops(ctx); scheduleFar(); };
function drawStops(ctx) {   // the route's stops on the viewer's floor plan
  for (const s of visibleStops) {
    const X = V.msx(s.x), Y = V.msy(s.y), hit = R.stops.some(q => q.n === s.n);
    ctx.beginPath(); ctx.arc(X, Y, 6.5, 0, 7); ctx.fillStyle = hit ? 'rgba(79,179,255,.9)' : 'rgba(255,107,90,.9)'; ctx.fill();
    ctx.fillStyle = '#001522'; ctx.font = 'bold 9px Segoe UI'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(s.n, X, Y + .5); ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
  }
}
async function start() {
  S = await fetch('/api/site').then(r => r.json()); R = S.runs.find(r => r.id === RUN); if (!R) return;
  floorRuns = S.runs.filter(r => r.floor === R.floor && r.alignment===R.alignment);
  document.title = `${R.label} · ${S.floors.find(f => f.id === R.floor).name} - ${S.name}`;
  renderBar(); V.drawMap();
  if (new URLSearchParams(location.search).get('inspect') === '1') togglePanel(true);
  if (V.pv.readyState >= 1) arrive(); else V.pv.addEventListener('loadedmetadata', arrive, { once: true });
}
window.__runPanel = { get site() { return S; }, get run() { return R; }, togglePanel, goRun, compareHere, loadIssues };
start().catch(e => console.warn('run panel', e));
})();
