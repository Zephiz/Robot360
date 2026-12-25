const LS = 'robot360_field_v1';
let S = Object.assign({ step: 0, session: null, checks: {}, mapName: '', note: '', outputs: {}, kept: {}, rec: null, run: {}, floorMaps: {} }, JSON.parse(localStorage.getItem(LS) || '{}'));
const save = () => localStorage.setItem(LS, JSON.stringify(S));
let ST = { sessions: [] };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isMap = () => S.tab === 'map';
const slug = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
// The map library (<workspace>\maps, in Drive, so every laptop sees it): per floor the map in use and its maps.
const libFloor = (site, floor) => ((ST.library || {}).floors || []).find(f => f.site === site && f.floor === floor) || null;
// A site name is also a folder name and part of a web address (validName on the server), so "Warehouse A" is saved as
// "Warehouse_A".
const siteOk = v => /^[a-z0-9][a-z0-9._-]{0,126}$/i.test(v) && !v.endsWith('.');
const siteId = v => {
  const t = String(v || '').trim(); if (siteOk(t)) return t;
  return t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9._-]+/gi, '_').replace(/^[^a-z0-9]+/i, '').slice(0, 60).replace(/[_.]+$/, '');
};
// A run is a site, a floor and a route. The map each floor uses is remembered from the robot check when a run starts
// (S.floorMaps), so a different active map is flagged next time.
function describe(r) {
  const site = (r.site || '').trim(), floor = (r.floor || '').trim(), staged = !isMap() && !!r.staged;
  const route = isMap() ? `${slug(floor) || 'floor'}-mapping` : (r.route || '').trim() || `${slug(floor) || 'floor'}-route`;
  const lib = libFloor(site, floor);
  return { site, floor, route, staged, onboard: !isMap(), lib, map: (lib && lib.inUse) || S.floorMaps[`${site}/${floor}`] || null, mapName: `${slug(site) || 'site'}-${slug(floor) || 'floor'}`,
    label: `${site || 'site?'} ${floor || 'floor?'} · ${isMap() ? 'new map' : route}${staged ? ' · staged changes' : ''}`,
    name: `${site} ${floor} ${isMap() ? 'mapping' : 'route'}${staged ? ' changes' : ''}`.replace(/\s+/g, ' ').trim() };
}
// What is typed in step 1 (S.run) is for a new run. Every other step works on the open session, so on its own details.
const typedRun = () => describe({ ...S.run, site: siteId(S.run?.site) });
function openRun() {
  const x = S.session && (ST.sessions || []).find(v => v.name === S.session);
  // a route that was only the floor's default stays empty, so it follows when another floor is typed
  return x ? { site: x.site || '', floor: x.floor || '', route: isMap() || x.route === describe({ floor: x.floor }).route ? '' : x.route || '' } : null;
}
// The Change-detection tick is the open session's (S.staged) as long as nothing else is typed. Next to other details it is the new run's.
const stagedNow = () => !!(runDiffers() ? S.staged : S.run?.staged);
const P = () => { const r = openRun(); return r ? describe({ ...r, staged: stagedNow() }) : typedRun(); };
function runDiffers() {
  const r = openRun(); if (!r) return false;
  const a = describe({ ...r, site: siteId(r.site) }), b = typedRun();
  return ['site', 'floor', 'route'].some(k => a[k] !== b[k]);
}
// Up to 8 Dec the runs were fixed presets: turn a saved preset into a typed run.
if (!(S.v >= 4)) {
  const OLD = { l3: ['office', 'L3', 'l3-loop'], l2route: ['office', 'L2', 'l2-loop'], l3b: ['office', 'L3', 'l3-loop', true], l2map: ['office', 'L2', ''] };
  const conv = o => { if (!o) return; const q = OLD[o.preset]; if (q && !(o.run && o.run.site)) o.run = { site: q[0], floor: q[1], route: q[2], staged: !!q[3] }; delete o.preset; };
  if (!S.tab) S.tab = S.preset === 'l2map' ? 'map' : 'route';
  conv(S); Object.values(S.tabs || {}).forEach(conv);
  S.floorMaps = { 'office/L3': 'map-20261203-162418', ...(S.floorMaps || {}) };
  S.v = 4; save();
}
// Up to 23 Dec a tab kept the ticks and results, whichever session was open.
if (S.v === 4) {
  for (const t of Object.values(S.tabs || {})) if (t?.session && t.session !== S.session) S.kept[t.session] = { checks: t.checks, outputs: t.outputs, mapName: t.mapName, staged: t.run?.staged };
  S.staged = !!S.run?.staged;
  S.v = 5; save();
}

// ---------- steps ----------
// where: laptop | controller | x5 | robot | other | gaming (the processing computer) ; kind adds the buttons ; when = the runs the step applies to.
// Files are found and copied by the wizard itself (step "Collect the files"): nothing to rename or move by hand.
const STEPS = [
  { id: 'start', where: 'laptop', title: () => isMap() ? 'Which floor?' : 'Which run?', kind: 'start',
    what: () => `Type or pick the site, the floor${isMap() ? ' to map' : ' and the route'}, then press <b>Start this run</b>. That makes the session folder (or continue a previous session).`,
    expect: 'The session name shows in the bar under the page buttons, next to Route capture | Map a floor.' },
  { id: 'staged', where: 'robot', title: 'Stage the changes', kind: 'staged', when: () => P().staged,
    what: 'Before the run, at or near stops. Write each one in <code>staged_changes.txt</code> and take a phone photo.',
    checks: ['Moved a box (about 0.5 m or more)', 'Added a tagged "defect" (e.g. taped sign "DEFECT 1")', 'Opened a door that was closed last time (or the other way round)'],
    expect: 'Three changes staged and written down.' },
  { id: 'run', where: 'laptop', title: 'Record the run', kind: 'run', when: () => !isMap(), inline: true,
    what: 'Robot on and standing at the start of the route, laptop on the robot Wi-Fi. Everything for the run is on this step: check, start, run the route, stop, and start over if something goes wrong.',
    checks: () => [P().staged ? 'Same saved route as last time is loaded on the controller' : `Route ${P().route} set with stops and saved on the controller`, 'X5 red recording light on', 'Route finished, robot back at the start'] },
  // Map a floor (Hafiz, 13–14 Dec): general floor mapping only — no camera/X5 recording, stitching or 360 processing.
  // Check the robot, run drmap in SSH while driving with the controller, collect the map, then save & align it.
  { id: 'maprun', where: 'robot', title: 'Map the floor', kind: 'maprun', when: isMap, inline: true,
    what: () => `Position the robot at the start of the route on ${esc(P().floor || 'this floor')} and join its Wi-Fi. You control all movement. Mapping uses no X5 or robot cameras.`,
    checks: () => ['Robot reported Building map', 'Walked the route smoothly, looping through familiar areas with doors open', 'Robot finished saving the map'],
    expect: 'Wait for the new map to be ready before collecting it.' },
  { id: 'collect', where: 'laptop', title: () => isMap() ? 'Collect the map' : 'Collect the files', kind: 'collect',
    what: () => isMap()
      ? 'Press <b>Collect the map</b>: the wizard copies the new map from the robot into this session while this page is open (checking every 5 s until it is in) and saves a dated copy in the map library (never overwriting older maps). No X5 or robot camera files are recorded or copied for floor mapping. Then put the laptop on a Wi-Fi with internet so Google Drive uploads the map.'
      : 'Press <b>Collect the files</b> to start. The log shows which files are present and where the wizard is looking. It checks every 5 seconds while this page is open, even on another step. Opening another session pauses it.<ul>' +
        '<li><b>Map and on-board recording</b>: copied from the robot while the laptop is still on the robot Wi-Fi.</li>' +
        '<li><b>Robot front and rear cameras</b>: copied from the robot at the same time, checked, then deleted on the robot.</li>' +
        '<li><b>X5</b>: downloaded over the X5 Wi-Fi after the robot files (about 30 s per GB; the laptop switches the X5 Wi-Fi on over Bluetooth, then leaves the robot Wi-Fi meanwhile). Or put the X5 card in a card reader and it is copied from there. A walk over 30 minutes is in several files, and all of them are copied. The card is never wiped.</li></ul>' +
        'Then put the laptop on a Wi-Fi with internet so Google Drive uploads the session.',
    expect: () => isMap() ? 'New map ✓, saved in the map library.' : 'Map, on-board recording, X5, front and rear camera all ✓.' },
  { id: 'mapsave', where: 'laptop', title: 'Save the map', kind: 'mapsave', when: isMap,
    what: () => `The new map is kept in the map library (<code>${esc((ST.dataRoot || '<workspace>') + '\\maps\\' + (P().site || 'site') + '\\' + (P().floor || 'floor'))}</code>) as its own dated copy, next to any older map of this floor; nothing is ever written over. Here you decide whether route runs on ${esc(P().floor || 'this floor')} use it, and, if the floor had a map before, line the two up so older runs can be carried over.`,
    expect: 'The map saved and checked, the floor plan looks right, and (after a re-map) the older map lined up and accepted.' },
  { id: 'stitch', where: 'gaming', title: 'Stitch the 360 video', kind: 'stitch', when: () => !isMap(),
    what: () => 'Press <b>Stitch the 360 video</b>: the Insta360 MediaSDK stitches the X5 video at 4K into <code>export\\</code> (about as long as the run), then every frame is checked. The page shows how far it is and the result. ' +
      `Robot360 looks for the SDK in your workspace's <code>Tools\\Insta360_SDK</code> folder (or <code>INSTA360_MEDIASDK</code>). You can also export the full recording in Studio.`,
    expect: 'A green <b>Stitched and checked</b> with the file, 3840 x 1920, its length and size, and a sensible 360 picture below. Then Process.' },
  { id: 'process', where: 'gaming', title: 'Process and view', kind: 'process', when: () => !isMap(),
    what: '',
    expect: 'A verdict: <b>ok</b> (green), <b>warn</b> (yellow: read the yellow rows) or <b>fail</b> (red: redo what it names). Then the walkthrough with floor plan, stops, cameras, point cloud and measuring. People on the same Wi-Fi: the link or QR code shown after <b>Open 360 viewer</b> / <b>Open site</b>. On another network: <b>Share outside this network</b> under that link (view only or with edit; this PC stays on). Or <b>Viewer folder</b> (the other person double-clicks <code>Open 360 Viewer.cmd</code>).' },
];
const val = v => typeof v === 'function' ? v() : v;
const steps = () => STEPS.filter(s => !s.when || s.when());
// Two tabs: Route capture and Map a floor. Each keeps its own typed run, step and session.
const TAB_KEYS = ['run', 'name', 'typed', 'step', 'session'];
const isMapRoute = session => /-mapping$/.test(session.route || '');
const inCurrentTab = session => isMapRoute(session) === isMap();
// Ticks, results, the robot's map and an unsaved note belong to one session. The open session's are in S itself, the
// others wait in S.kept, so another session never shows them as its own.
// sending: a note on its way to the session, kept until the server has it
const own = (k = {}) => ({ checks: k.checks || {}, outputs: k.outputs || {}, mapName: k.mapName || '', note: k.note || '', sending: k.sending || '', staged: !!k.staged });
const recordOf = session => session === S.session ? S : session ? (S.kept[session] ||= own()) : own();
function keepSession() {
  if (S.session) { delete S.kept[S.session]; S.kept[S.session] = own({ ...S, staged: stagedNow() }); }
  const old = Object.keys(S.kept).filter(n => !S.kept[n].note && !S.kept[n].sending);
  for (const n of old.slice(0, Math.max(0, old.length - 20))) delete S.kept[n];
}
function useSession(session) {
  const k = own(S.kept[session]);
  delete S.kept[session];
  Object.assign(S, k, { session, folderHtml: '' }); EXPORT_FRAME = null;
}
function openSession(session) {
  if (session === S.session) return;
  sendNote(); const step = cur()?.id; keepSession();
  useSession(session); const r = openRun();
  if (r) S.run = { ...r, staged: S.staged };
  S.name = ''; S.typed = false;
  // the other session can have one step more or less
  const i = steps().findIndex(s => s.id === step); if (i >= 0) S.step = i;
}
const sameText = r => ['site', 'floor', 'route'].every(k => (S.run?.[k] || '') === r[k]);
// Someone else can correct the site, floor or route of the open session. Follow it, unless other details are typed here.
function followSession() {
  const r = openRun();
  if (!r || S.typed || sameText(r)) return;
  S.run = { ...r, staged: S.run?.staged }; save();
  if (cur()?.kind === 'start') render();
}
function checkSelection() {
  if (S.session && !ST.offline && !ST.sessions.some(x => x.name === S.session && inCurrentTab(x))) {
    keepSession(); useSession(null);
    S.step = 0;
    save();
  }
}
S.tabs ||= {};
function setTab(t) {
  if (t === S.tab) return;
  sendNote(); keepSession();
  S.tabs[S.tab] = Object.fromEntries(TAB_KEYS.map(k => [k, S[k]]));
  const { session = null, ...rest } = S.tabs[t] || {};
  Object.assign(S, { run: { site: (S.run || {}).site, floor: (S.run || {}).floor }, name: '', typed: false, step: 0 }, Object.fromEntries(TAB_KEYS.filter(k => k in rest).map(k => [k, rest[k]])), { tab: t });
  useSession(session);
  checkSelection();
  save(); render(); window.scrollTo(0, 0);
}
function renderTabs() {
  document.getElementById('tabs').innerHTML = [['route', 'Route capture'], ['map', 'Map a floor']]
    .map(([t, l]) => `<button role="tab" data-tab="${t}" aria-selected="${S.tab===t}" class="${S.tab === t ? 'cur' : ''}" onclick="setTab('${t}')">${l}</button>`).join('');
}
const cur = () => steps()[S.step];

// ---------- api ----------
// leaving: the request goes on while the page closes
async function api(name, body, leaving = false) {
  const r = await fetch('/api/capture/' + name, { method: 'POST', keepalive: leaving, headers: { 'content-type': 'application/json', 'X-Robot360-Action':'capture' }, body: JSON.stringify(body || {}) });
  return r.json();
}

let refreshing=false
async function refresh() {
  if(refreshing)return
  refreshing=true
  try{
    const next=await api('status')
    if(next.error)throw new Error(next.error)
    ST=next
    ST.offline=false
    const root=document.getElementById('rootKind')
    root.textContent=ST.dataSource==='shared'?'Shared workspace':'On this PC'
    root.title=ST.dataRoot
    document.getElementById('deviceHint').textContent=ST.devices?'':'Devices offline'
  }catch(e){ ST.offline=true; document.getElementById('rootKind').textContent='Reopen Robot360.cmd' }
  finally{refreshing=false}
  followSession();recount();header();liveUpdate();checkRecording()
}
// Another run recorded last and was never stopped here (robot switched off, or stopped from another laptop). Ask the
// robot once, so that recording doesn't hold up this run for nothing.
let recAsked = null;
async function checkRecording() {
  if (!S.rec || !S.session || recording() === S.session || ST.offline || !ST.conn?.robot) { recAsked = null; return; }
  if (recAsked === S.session) return;
  recAsked = S.session; const asked = S.recFor;
  if (allOff(await api('runStatus', { session: S.session }).catch(() => null)) && S.recFor === asked) { S.rec = null; save(); header(); liveUpdate(); }
}
const allOff = r => !!r?.ok && !r.running.bag && !r.running.front && !r.running.rear;
document.getElementById('sessionList').onchange = e => chooseSession(e.target.value);
setInterval(()=>{if(!document.hidden)refresh()},2500)
addEventListener('pageshow',e=>{if(e.persisted)refresh()})

// collect: one pass every 5 s while the step is open
// COL_ON: the session the operator pressed Collect for. Collecting goes on whichever step is open (and after a reload)
// until every file of the run is in (COL_DONE).
let COL = null, colBusy = null, COL_ON = sessionStorage.getItem('r360Collect'), COL_DONE = null;
// COL_SKIP: the session the operator chose to collect without the files whose typed path is missing.
let COL_SKIP = sessionStorage.getItem('r360CollectSkip');
// COL_PART: the same for a long walk of which not every X5 file could be found.
let COL_PART = sessionStorage.getItem('r360CollectPart');
let collectHistory = [];
// Every collect that is not finished: session -> how many items are still missing (null = not known). Only the open
// session is collected, because the X5 takes the laptop off the robot Wi-Fi. The others are paused and the header says so.
let COLLECTS = JSON.parse(sessionStorage.getItem('r360Collects') || 'null') || (COL_ON ? { [COL_ON]: null } : {});
const keepCollects = () => sessionStorage.setItem('r360Collects', JSON.stringify(COLLECTS));
const collectingNow = () => !!S.session && COL_ON === S.session && S.session in COLLECTS;
const shortName = n => { const x = (ST.sessions || []).find(v => v.name === n); return x?.site ? `${x.site} ${x.floor || ''}`.trim() : n; };
const copyJob = n => ST.job?.state === 'copying' && ST.job.session === n ? ST.job : null;
async function collectPass() {
  const session = S.session, skipMissing = COL_SKIP === session, x5Part = COL_PART === session;
  if (colBusy || !session || COL_ON !== session || COL_DONE === session || COL?.paused) return;
  colBusy = session;
  let result;
  try { result = await api('collect', { session, skipMissing, x5Part, again: !COL }); }
  catch (e) { result = { ok: false, error: e.message }; }
  finally { colBusy = null; }
  const done = countLeft(session, result.status, result.job, skipMissing, x5Part);
  if (COL_ON !== session) return header();
  // new files are here, so what the Process step checked before is out of date
  const have = (r) => (r?.status?.rows || []).map(x => !!x.ok).join();
  if (done || (COL && have(COL) !== have(result))) { FILES = PRE = null; if ((cur() || {}).kind === 'process') render(); }
  COL = result;
  collectHistory = collectHistory.concat(COL.log || []).slice(-32);
  if (done) COL_DONE = session;
  drawCollect(); header();
}
setInterval(collectPass, 5000);
// how many items a session still misses, for the header; true when it has everything
function countLeft(session, status, job, skipMissing, x5Part) {
  const need = status?.rows?.filter(r => r.need);
  const left = need?.length ? need.filter(r => !r.ok && !(skipMissing && r.unresolved) && !(x5Part && r.part)).length : null;
  const done = left === 0 && job?.state !== 'copying';
  if (done) delete COLLECTS[session];
  else if (session in COLLECTS || COL_ON === session) COLLECTS[session] = left ?? COLLECTS[session] ?? null;
  keepCollects();
  return done;
}
// A copy goes on after its session was paused. Once it has ended, count again what that session misses.
let copyingFor = null;
async function recount() {
  const was = copyingFor; copyingFor = ST.job?.state === 'copying' ? ST.job.session : null;
  if (!was || was === copyingFor || !(was in COLLECTS) || (was === S.session && collectingNow())) return;
  countLeft(was, await api('checkFolders', { session: was }).catch(() => null), ST.job); header();
}

// ---------- ui ----------
// The Robot360 bar (nav.js, team): ‹ Back · Wizard · Site · 360 · Compare · Report, the same on every page.
// Here Site, 360, Compare and Report are the chosen session's, opened in this tab (their ‹ Back returns here); the
// wizard starts the viewer or site viewer first if it is not running.
const NAV = window.R360Nav ? R360Nav.mount(document.getElementById('navSlot'), { page: 'wizard', theme: 'light', label: () => S.session || '', fold: () => innerWidth < 980, links: {} }) : null;
new ResizeObserver(() => document.documentElement.style.setProperty('--hdrH', document.querySelector('header').offsetHeight + 'px')).observe(document.querySelector('header'));

function updateNav(){
  if(!NAV)return
  const run=ST.runs?.find(r=>r.id===S.session)||ST.runs?.at(-1)
  const fallback=run && S.session && run.id!==S.session
  const info=document.getElementById('visitHint')
  info.hidden=!fallback
  info.textContent=fallback?'This session has no viewer yet. The page links above open '+run.id+'.':''
  const off={off:'Process a visit first'}
  const links=run ? {
    site:{href:'/?run='+encodeURIComponent(run.id)+'&floor='+encodeURIComponent(run.floor)},
    360:{href:'/run/'+encodeURIComponent(run.id)+'/'},
    compare:run.compare?{href:run.compare}:{off:'Add a second visit to compare'},
    report:{href:'/report/'+encodeURIComponent(run.id)}
  }:{site:off,360:off,compare:off,report:off}
  NAV.update(links)
}
function header() {
  if(!document.querySelector('#tabs .cur') || document.querySelector('#tabs .cur').dataset.tab!==S.tab)renderTabs();
  updateNav();
  document.getElementById('presetPill').textContent = P().site ? P().label : 'Choose a site and floor';
  const sp = document.getElementById('sessPill');
  if (ST.offline) { sp.textContent = 'wizard window closed?'; sp.className = 'pill bad'; }
  else { sp.textContent = S.session ? S.session : 'No session yet'; sp.className = 'pill' + (S.session ? ' on' : ''); }
  sp.title = ST.dataRoot ? `Sessions are saved in ${ST.dataRoot}\\sessions${S.session ? '\\' + S.session : ''}` : '';
  if (needsSetup() && !ST.offline) { sp.textContent = 'set the data folder (step 1)'; sp.className = 'pill bad'; }
  // what is running in the background, whichever step is open; click to go to its step
  const jp = document.getElementById('jobPill'), Pr = ST.processing, J = [];
  if (['starting','building','stopping','checking','uncertain'].includes(ST.mapping?.phase))
    J.push(['Mapping · ' + ST.mapping.phase, 'maprun', ST.mapping.session]);
  if (Pr && Pr.running) {
    const ls = String(Pr.tail || '').split('\n'), st = [...ls].reverse().find(l => /^\[\d+\/\d+\]/.test(l)), pc = /(\d+)%\s*$/.exec(ls.at(-1) || '');
    J.push([Pr.only ? `Stitching ${pc ? pc[1] + '%' : '…'}` : `Processing${st ? ' ' + st.match(/^\[(\d+\/\d+)\]/)[1] : ''}${pc ? ' · ' + pc[1] + '%' : ''}`, Pr.only ? 'stitch' : 'process', Pr.session]);
  }
  if (collectingNow() && COL_DONE !== COL_ON) {
    const mj = ST.job && ST.job.state === 'copying' && (!ST.job.session || ST.job.session === S.session) ? ST.job : null;
    J.push([mj ? (mj.total > 0 ? `Collecting · copying ${mj.pct}%` : `Collecting · ${mj.stage || 'preparing copy…'}`) : COL?.paused ? 'Collect needs your choice' : 'Collecting the files', 'collect', COL_ON]);
  }
  let running = J.length;
  const paused = (ST.sessions || []).filter(x => x.name in COLLECTS && !(x.name === S.session && collectingNow()));
  for (const { name } of paused) {
    const mj = copyJob(name), left = COLLECTS[name], busy = mj || colBusy === name; if (busy) running++;
    J.push([busy ? `Collecting ${shortName(name)} · finishing this copy${mj?.total > 0 ? ` ${mj.pct}%` : ''}` : `Collecting paused: ${shortName(name)}${left ? `, ${left} still missing` : ''}. Resume`, null, name, !busy]);
  }
  jp.style.display = J.length && !ST.offline ? '' : 'none';
  jp.className = running ? 'pill on spin' : 'pill warn';
  const chips = J.map(([t, step, s, stop]) => `<span style="cursor:pointer" data-session="${esc(s)}" onclick="${step ? `goStep('${step}')` : 'resumeCollect(this.dataset.session)'}" title="${esc(s)}: ${step ? 'runs on while other steps are open. Click to see it.' : 'only the open session is collected. Click to open it and go on.'}">${running ? '● ' : ''}${esc(t)}</span>${stop ? `<button class="drop" data-session="${esc(s)}" onclick="forgetCollect(this.dataset.session); header()" title="Stop collecting this run. What was copied stays." aria-label="Stop collecting ${esc(shortName(s))}">×</button>` : ''}`).join(' · ');
  if (jp._raw !== chips) { jp.innerHTML = chips; jp._raw = chips; }
  const rp = document.getElementById('recPill');
  rp.style.display = S.rec ? '' : 'none'; if (S.rec) { const n = recording(); rp.textContent = `Robot recording ${n && n !== S.session ? shortName(n) + ' ' : ''}since ${S.rec}`; rp.className = 'pill on'; }
  const cp = document.getElementById('connPill'), C = ST.conn;
  cp.style.display = C && !ST.offline && C.checked ? '' : 'none';
  if(!ST.offline && ST.devices && !C?.checked) { cp.style.display='';cp.textContent='Checking robot…' }
  if (C && C.checked) {
    const ago = s => s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`;
    const [t, cls] = C.hop ? ['Laptop on the X5 Wi-Fi for a moment', 'pill']
      : C.robot ? [`Robot connected${C.nav ? ` · ${C.nav}` : ''}`, 'pill on']
      : [`Robot out of range${C.lastSeen ? ` for ${ago((C.now - C.lastSeen) / 1000)}` : ''}${S.rec ? ' – still recording on the robot' : ''}`, S.rec ? 'pill warn' : 'pill bad'];
    cp.textContent = t; cp.className = cls;
    cp.title = `Laptop Wi-Fi: ${C.ssid || 'not connected'}${C.rejoin ? `\n${C.rejoin}` : ''}\nChecked every 5 s. Out of range is normal while the robot walks its route: everything keeps recording on the robot and the X5.${C.nav ? `\nNavigation: ${C.nav} (read-only log, robot\\navstate.jsonl)` : ''}`;
  }
  const xp = document.getElementById('x5Pill'), X = ST.x5;
  xp.style.display = X && !ST.offline ? '' : 'none';
  if (X && !xp.dataset.busy) {
    const hm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), ago = t => { const s = (X.now - t) / 1000; return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : `at ${hm(t)}`; };
    const bat = Number.isFinite(X.battery) ? ` · ${Math.round(X.battery * 100)}%` : '';
    const [t, cls] = !X.at ? ['X5 not checked yet', 'pill'] : X.ok === false ? [`X5 not reached ${ago(X.at)}`, 'pill bad']
      : X.recording ? [`X5 recording since ${hm(X.recording)}${bat}`, 'pill on'] : [`X5 connected ${ago(X.at)}${bat}`, 'pill on'];
    xp.textContent = t; xp.className = cls;
    xp.title = `Click to check the X5 now (Bluetooth, a few seconds; its Wi-Fi if Bluetooth fails, up to a minute). This shows the last X5 contact${X.via ? ` (over ${X.via})` : ''}, not a live link.${X.err ? '\nLast error: ' + X.err : ''}`;
  }
  const cw = document.getElementById('connWait');
  if (cw) { const up = !!(C && C.robot); cw.style.display = up || !S.rec ? 'none' : ''; }
}
function setBox(box, head, text) {
  if (!box.querySelector(':scope > .lhead')) box.innerHTML = '<div class="lhead"></div><pre class="out"></pre>';
  const h = box.querySelector(':scope > .lhead'), pre = box.querySelector(':scope > pre');
  if (h._raw !== head) { h.innerHTML = head; h._raw = head; }   // compare what was written, not innerHTML (browsers rewrite it), so a hover or tap stays open
  pre.style.display = text ? '' : 'none';
  if (pre.textContent !== text) {
    const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8 || !pre.dataset.seen;
    pre.textContent = text; pre.dataset.seen = '1';
    if (atBottom) pre.scrollTop = pre.scrollHeight;
  }
}
function jobHtml(J) {
  if (!J) return '';
  const copying = J.state === 'copying';
  const prep = copying && !(J.total > 0);
  const summary = prep
    ? `${esc(J.stage || 'Preparing copy…')} · ${J.secs} s`
    : copying
      ? `${J.pct}% of ${(J.total / 1e9).toFixed(1)} GB${J.stage ? ` · ${esc(J.stage)}` : ''}, ${J.secs} s`
      : esc(J.state);
  const bar = prep ? '<div class="bar indet"><div></div></div>' : `<div class="bar"><div style="width:${J.pct}%"></div></div>`;
  return `<div class="label">Copy</div><div${prep ? ' class="spin"' : ''}>${esc(J.files.join(' + '))}: ${summary}</div>
    ${bar}${J.state === 'failed' ? fixHtml(J.out, 'copy') : ''}${J.out ? `<pre class="out">${esc(J.out)}</pre>` : ''}`;
}
function liveUpdate() {
  drawMapping();
  drawLoadMap();
  const pb = document.getElementById('procBox'), Pr = ST.processing;
  if (pb && Pr && Pr.only) setBox(pb, Pr.running ? `<div class="live spin">Stitching ${esc(Pr.session)} (Stitch step)… Process can start when it is done.</div>` : '<div class="note">Not processed in this window yet.</div>', '');
  else if (pb) {
    const mine = Pr && Pr.session === S.session, R = mine ? Pr.result : null;
    setBox(pb, !mine ? '<div class="note">Not processed in this window yet.</div>'
      : `<div class="live${Pr.running ? ' spin' : ''}">${Pr.running ? `Processing… ${Math.floor(Pr.secs / 60)} min ${Pr.secs % 60} s` : R ? `Finished: verdict <span class="${R.verdict === 'ok' ? 'yes' : R.verdict === 'warn' ? 'warn' : 'no'}">${esc(R.verdict)}</span>${warnCount(Pr.tail) ? ` <span class="note">· ${warnCount(Pr.tail)} warning${warnCount(Pr.tail) > 1 ? 's' : ''}, marked ⚠ below: point at one (or tap it) to read what it means</span>` : ''}` : `Stopped (exit ${Pr.exit})`}</div>${stagesHtml(Pr.tail, Pr.running)}${!Pr.running && R && R.sync ? syncHtml(R) : ''}${!Pr.running && (R ? !['ok', 'warn'].includes(R.verdict) : Pr.exit) ? fixHtml(Pr.tail, 'process') : ''}`,
      mine ? Pr.tail : '');
    if (pb.dataset.running === 'true' && !Pr?.running) render();
    pb.dataset.running = String(!!(Pr && Pr.running));
  }
  const sb = document.getElementById('stitchBox');
  if (sb) {
    const mine = Pr && Pr.session === S.session && Pr.only === 'stitch';
    setBox(sb, stitchHtml(Pr), mine ? Pr.tail : '');
    if (sb.dataset.running === 'true' && !Pr?.running) { if (mine && Pr.exit === 0) autoCheckExport(); else render(); }
    sb.dataset.running = String(!!(mine && Pr.running));
  }
  const jb = document.getElementById('jobBox'); if (jb) jb.innerHTML = jobHtml(ST.job && (!ST.job.session || ST.job.session === S.session) ? ST.job : null);
  if (colBusy && colBusy === S.session && ST.collecting?.session === colBusy) drawCollect();
  renderSessions();
}
// Process, stage by stage, from its log ([3/11] Syncing the X5 to the robot …): done, running (with %), and the line that
// says what came out of each stage. The whole log stays below it.
const STAGE_RESULT = { 9: /gyro drift corrected/, 1: /X5 original/, 11: /^Done in/, 3: /robot_t = x5_t/, 4: /x \d+, [\d.]+ fps/, 6: /sound|picture motion/, 7: /gyro clock/, 8: /front_t =|cam_t =|front-camera video/, 10: /camera|height|fit/i };
// the stages still to come, named as process-session.mjs names them
const STAGE_NAMES = ['Finding the recordings', 'Reading the robot map and path', 'Syncing the X5 to the robot (gyro vs. robot turns)', 'Getting the stitched 360 export',
  'Making the 4K playback copy', 'Checking the export starts at the first recorded frame', 'Tracking which way the robot faces in every frame', 'Syncing the front camera',
  'Building the robot track', 'Fitting the camera position to the lidar map', 'Writing the viewer and the QA report'];
function warnCount(tail) {      // "! " lines of the last run only (the log can hold earlier runs)
  const t = String(tail || ''), i = t.lastIndexOf('Robot360 pipeline');
  return (i >= 0 ? t.slice(i) : t).split('\n').filter(l => l.trim().startsWith('! ')).length;
}
function stagesHtml(tail, running) {
  const lines = String(tail || '').split('\n'), st = [];
  lines.forEach((l, i) => { const m = /^\[(\d+)\/(\d+)\] (.+)$/.exec(l.trim()); if (m) st.push({ n: +m[1], of: +m[2], title: m[3], from: i }); });
  if (!st.length) return '';
  const of = st[0].of, rows = [];
  for (let n = 1; n <= of; n++) {
    const s = st.find(x => x.n === n), next = st.find(x => x.n === n + 1);
    if (!s) { rows.push(`<tr><td class="mk opt">○</td><td class="note" colspan="2">${esc(STAGE_NAMES[n - 1] || 'step ' + n)}</td></tr>`); continue; }
    const all = lines.slice(s.from + 1, next ? next.from : lines.length).map(l => l.trim()).filter(Boolean);
    const warns = all.filter(l => l.startsWith('! ')).map(l => l.slice(2)), body = all.filter(l => !l.startsWith('! '));
    const cur = !next && running, failed = !next && !running && body.some(l => /^ERROR:/.test(l)), warned = !failed && !cur && warns.length;
    const pct = cur ? (/^(.+?) (\d+)%$/.exec(body.at(-1) || '') || null) : null;
    // a stopped stage says why on its own row (9 Dec: "Reading the robot map" showed only ✗, the reason was in the log below)
    const err = failed ? (body.find(l => /^ERROR:/.test(l)) || '').replace(/^ERROR:\s*/, '') : '';
    const res = err ? err : (STAGE_RESULT[n] && [...body].reverse().find(l => STAGE_RESULT[n].test(l) && !/%$/.test(l))) || [...body].reverse().find(l => !/\d+%$/.test(l) && !/^ERROR:/.test(l)) || '';
    rows.push(`<tr><td class="mk ${failed ? 'no' : cur ? '' : warned ? 'warn' : 'yes'}">${failed ? '✗' : cur ? '<span class="spin"></span>' : warned ? '!' : '✓'}</td><td><b>${esc(s.title)}</b></td>` +
      `<td class="note"${err ? ' style="color:var(--bad)"' : ''}>${cur && pct ? esc(pct[1]) + ' ' + pct[2] + '%' : esc(res.replace(/[A-Z]:\\.*\\/, '').slice(0, err ? 400 : 160))}${warns.map(warnTip).join('')}</td></tr>`);
  }
  return '<table class="st">' + rows.join('') + '</table>';
}
// A process warning ("Gyro drift: 3.68 deg rms, max 9.2 deg - Difference between…") as a ⚠ badge that explains it in plain
// words on hover or tap (team): what it means and whether to do anything. Unknown ones show the pipeline's own note.
const WARN_HELP = [
  [/^Robot body tracking/, 'In some frames the robot body at the bottom of the 360 picture was not clear enough to read which way the robot faced. Those frames take the direction from the frames around them.',
    'Nothing, if the view in the viewer turns with the robot. Just over 5% poor frames is normal; far more means something covered the bottom of the lens.'],
  [/^(Front|Rear) camera timing/, 'The camera is lined up by the robot\'s own clock. A second check, comparing movement in the pictures, disagreed by a little more than 0.2 s. That check is weak when the robot stands still or moves slowly.',
    'Nothing, unless the front or rear picture in the viewer is clearly out of step with the 360 view.'],
  [/^Front camera keeps time/, 'The front camera\'s timing drifts between the start and end of the run, which usually means the recording dropped frames.', 'Look at the front camera at the end of the run in the viewer. If it is out of step, record that run again.'],
  [/^Gyro drift/, 'Between the robot\'s position fixes, the X5\'s own turn sensor drifted from the robot\'s heading by up to the amount shown. It is corrected at every fix and again against the lidar map.',
    'Nothing, unless the 360 view points the wrong way in the viewer.'],
  [/^Export start/, 'The stitched video starts a frame or so after the recording did. This was measured and corrected.', 'Nothing.'],
  [/^Heading matches the map/, 'Fewer of the picture-vs-lidar heading checks were clear than usual (plain walls and glass give weak checks). Clicks and notes may land a few degrees off.', 'Nothing, unless notes land in the wrong place in the viewer.'],
  [/^Sync turns found/, 'The robot did not turn on the spot at both the start and the end, so the timing match had less to go on.', 'Next run: turn on the spot once at the start and once at the end.'],
  [/^X5 covered the whole (route|mapping run)/, 'The X5 started late or stopped early, so part of the robot\'s movement has no 360 video.', 'Next run: start the X5 before the robot sets off and stop it after it has stopped.'],
  [/^Timing is unambiguous/, 'Another time offset fits the turns almost as well as the chosen one, so the 360 video may be lined up to the wrong moment.', 'Check that the floor-plan dot moves with the video. Next run: make the sync turns clearer.'],
  [/^X5 <-> robot timing/, 'The X5 and robot turns only roughly agree, so the 360 video may be slightly out of step with the floor plan.', 'Check that the floor-plan dot moves with the video in the viewer.'],
  [/^Robot localised/, 'The robot lost track of where it was on its map for part of the run.', 'Check that the path on the floor plan looks right.'],
  [/^(On-board recording|Pose log)/, 'The robot\'s path was recorded with gaps or fewer positions per second than usual.', 'Check that the path on the floor plan looks right.'],
  [/^Camera height/, 'The X5 height found from the lidar map is not what the mount should give.', 'Check that the X5 sits in its usual mount.'],
  [/^Camera direction fit/, 'The direction the X5 faces on the robot was not clearly found from the lidar map.', 'Check the point cloud lines up with the 360 view in the viewer.'],
  [/^Export format/, 'The stitched video is smaller than 4K.', 'Stitch again at 4K or 8K for sharper paused frames.'],
  [/^Map and path line up/, 'Part of the robot path runs through walls on its own map.', 'Check that the right map was copied for this run.'],
  [/^Map sessions/, 'The map holds more than one mapping session; only the first is used.', 'Nothing, unless the floor plan looks wrong.'],
  [/^Gyro scale/, 'The X5 turn sensor reads an unusual scale, which can mean the timing match latched onto the wrong turns.', 'Check that the floor-plan dot moves with the video.'],
  [/^X5 gyro clock vs\. video/, 'The delay between the X5 turn sensor and its video could not be measured, so a typical value was used.', 'Nothing, unless the view lags the robot\'s turns in the viewer.'],
];
function warnTip(w) {
  const m = /^(.+?): (.+?)(?: - (.+))?$/.exec(w) || [w, w, '', ''], help = WARN_HELP.find(([re]) => re.test(w));
  const body = `<b>${esc(m[1])}</b>${m[2] ? ': ' + esc(m[2]) : ''}<br>${esc(help ? help[1] : m[3] || 'The pipeline flagged this for a look.')}`
    + (help ? `<br><b>Do I need to do anything?</b> ${esc(help[2])}` : '');
  return ` <span class="wtip" tabindex="0">⚠ ${esc(m[1])}<span class="wbox">${body}</span></span>`;
}
// after a finished Process: how everything lines up, which stitched video it used, where the viewer is
function syncHtml(R) {
  const s = R.sync || {}, sec = v => `${v >= 0 ? '+' : '−'} ${Math.abs(v).toFixed(3)} s`, name = p => String(p || '').split(/[\\/]/).pop();
  const rows = [
    ['360 video and robot path', s.x5_minus_robot_s != null ? `in sync: video time = robot time ${sec(s.x5_minus_robot_s)} (found from the robot's turns)` : 'not reported'],
    ['Stitched video and X5 original', s.export_frame_offset ? `starts ${Math.abs(s.export_frame_offset)} frame(s) ${s.export_frame_offset > 0 ? 'later' : 'earlier'}, allowed for` : 'same first frame'],
    ['Front camera', s.front_minus_export_s != null ? `in sync: ${sec(s.front_minus_export_s)} against the 360 video` : 'no front camera'],
    ['Rear camera', s.rear_minus_export_s != null ? `in sync: ${sec(s.rear_minus_export_s)} against the 360 video` : 'no rear camera'],
    ['Stitched video used', R.export ? `${name(R.export)}${R.stitched_by ? ' (' + R.stitched_by + ')' : ''}` : '–'],
    ['Viewer', R.viewer ? name(R.viewer.replace(/[\\/][^\\/]+$/, '')) + ' folder: ' + R.viewer : '–'],
  ];
  return '<div class="label">How it lines up</div><table class="st">' + rows.map(([a, b]) => `<tr><td><b>${esc(a)}</b></td><td class="note">${esc(b)}</td></tr>`).join('') + '</table>';
}
// Collecting goes on without a robot this PC does not recognise. The advice stays until a file came from it. The robot is
// asked once a minute, which is longer than the log is kept.
let robotLine = '';
function unknownRobot(lines) {
  robotLine = lines.findLast(l => /Host key verification failed| copied, sizes match|copied and verified/.test(l)) || robotLine;
  return /Host key/.test(robotLine) ? fixHtml(robotLine, 'collect') : '';
}
function statusTable(r) {
  return `<table class="st">` + r.rows.map(x => {
    const cls = x.ok ? 'yes' : x.active ? 'busy' : x.waiting ? 'opt' : x.need ? 'no' : 'opt';
    const mk = x.ok ? '✓' : x.active ? '<span class="spin"></span>' : x.waiting ? '…' : x.need ? '…' : '–';
    return `<tr><td class="mk ${cls}">${mk}</td><td><b>${esc(x.name)}</b>${x.need ? '' : ' <span class="note">(optional)</span>'}</td><td class="${x.active ? '' : 'note'}">${esc(x.detail)}</td></tr>`;
  }).join('') + '</table>';
}
function drawCollect() {
  const el = document.getElementById('collectBox'); if (!el) return;
  if (!S.session) { el.innerHTML = '<div class="warnbox">Pick the session first (step 1).</div>'; return; }
  const mapOnly = isMap();
  if (COL_ON !== S.session) {
    el.innerHTML = mapOnly
      ? '<div class="row"><button class="b primary" onclick="startCollect()">Collect the map</button></div><div class="note">Copies the finished map from the robot into this session (laptop on the robot Wi-Fi) and saves a dated copy in the map library. Keeps checking every 5 s until it is in. Originals on the robot are only read.</div>'
      : '<div class="row"><button class="b primary" onclick="startCollect()">Collect the files</button></div><div class="note">Start on the robot Wi-Fi. Verified robot camera recordings are removed from the robot after copying. Files on the X5 card and in Downloads stay in place.</div>';
    return;
  }
  const live = colBusy === S.session && ST.collecting?.session === S.session ? ST.collecting.log : null;
  const lines = collectHistory.concat(live || []).slice(-32);
  const pending = mapOnly ? 'Checking the session for a finished map…' : 'Checking the session for recordings…';
  const text = lines.join('\n');
  const searching = live?.length ? `${live.at(-1).replace(/^\[[^\]]+\] /, '')} · ${Math.max(0, Math.floor((Date.now() - ST.collecting.started) / 1000))} s` : '';
  if (!COL || COL.error) {
    const message = COL?.error && !live ? `<div class="warnbox">${esc(COL.error)}</div>`
      : `<div class="waiting spin">${esc(searching || pending)}</div>`;
    setBox(el, message + unknownRobot(lines), text);
    return;
  }
  const w = COL.window, f = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const mineJob = COL.job && (!COL.job.session || COL.job.session === S.session) ? COL.job : null;
  const copying = mineJob?.state === 'copying';
  const done = COL_DONE === S.session;
  const issues = COL.status.issues;
  const choice = unknownRobot(lines) + (!issues?.length ? '' : `<div class="warnbox">${issues.map(esc).join('<br>')}<br>${COL.paused
    ? 'Collecting is paused. Put the file back or correct its path in session.json, then check again. You can also collect everything else now.'
    : 'Collecting everything else. The Process step asks about this file again and says if it can go on without it.'}
    <div class="row"><button class="b" onclick="startCollect()">Check again</button>${COL.paused ? '<button class="b primary" onclick="continueCollect()">Collect everything else</button>' : ''}</div></div>`)
    + (!COL.x5Rest || copying ? '' : `<div class="warnbox">${esc(COL.x5Rest)}<br>You can also go on with the part that is here.
    <div class="row"><button class="b" onclick="startCollect()">Check again</button><button class="b primary" onclick="partCollect()">Go on with this part</button></div></div>`);
  const partly = issues?.length || COL.status.rows?.some(r => r.need && !r.ok);
  const headline = searching || (COL.paused || (COL.x5Rest && !copying) ? 'Your choice is needed' : done ? partly ? 'Everything else is in the session' : (mapOnly ? 'Map collected and saved' : 'All files of the run are in the session')
    : copying && mineJob.stage ? mineJob.stage : 'Collecting… (checks every 5 s)');
  setBox(el, `${choice}<div class="verdict ${done && !partly ? 'ok' : 'warn'}">${esc(headline)}</div>
    ${mapOnly ? '' : `<div class="note">Run: ${w.known ? `${f(w.from)} – ${f(w.to)} (from the on-board recording)` : `since the session was made, ${f(w.from)} (no recording start noted)`}</div>`}
    ${statusTable(COL.status)}${jobHtml(mineJob)}`, text);
}
function renderNav() {
  const list = steps(); if (S.step >= list.length) S.step = list.length - 1;
  document.getElementById('nav').innerHTML = list.map((s, i) => {
    const ch = val(s.checks) || [], c = S.checks[s.id] || {}, done = i < S.step || (ch.length && ch.every((_, k) => c[k]));
    return `<button class="${i === S.step ? 'cur' : ''} ${done ? 'done' : ''}" onclick="go(${i})"><span class="n">${i + 1}</span><span>${esc(val(s.title))}</span></button>`;
  }).join('');
}
const goStep = id => {
  if (id === 'maprun' && ST.mapping?.session) { setTab('map'); pickSession(ST.mapping.session); }
  const i = steps().findIndex(s => s.id === id); if (i >= 0) go(i);
};
function go(i) {
  if (i !== S.step && document.getElementById('nNotes')) sendNote();
  if (S.session) S.staged = stagedNow();
  S.step = Math.max(0, Math.min(steps().length - 1, i)); save(); render(); window.scrollTo(0, 0); if ((cur() || {}).kind === 'collect' && COL_ON === S.session) collectPass();
}
function continueCollect() { COL_SKIP = S.session; sessionStorage.setItem('r360CollectSkip', COL_SKIP); COL = null; drawCollect(); collectPass(); }
// Leaving a session pauses its collect. Asked once, then the header brings it back.
function leaveCollect(doing) {
  if (!collectingNow()) return true;
  return confirm(`${shortName(S.session)} is still being collected. Pause it and ${doing}?${copyJob(S.session) || colBusy === S.session ? '\n\nWhat is being copied now is finished first.' : ''}\n\nPress Resume at the top of the page to go on with it.`);
}
function resumeCollect(session) {
  const x = ST.sessions.find(v => v.name === session);
  if (!x || (session !== S.session && !leaveCollect('go on with ' + shortName(session)))) return;
  if (S.rec && !confirm(`The robot is still recording${recording() ? ' ' + shortName(recording()) : ''}. Go on collecting ${shortName(session)} now?`)) return;
  setTab(isMapRoute(x) ? 'map' : 'route'); pickSession(session);
  if (COL_ON !== session) startCollect();
  goStep('collect');
}
// The recording belongs to the session it was started in, also when another one is open by now. Stop goes to that one.
const recording = () => S.rec && ST.sessions.some(x => x.name === S.recFor) ? S.recFor : null;
function toRecording() {
  const n = recording();
  if (!n || n === S.session) return true;
  if (!confirm(`The robot is recording ${shortName(n)}, not the open session. Open ${shortName(n)} and stop there?`)) return false;
  setTab(isMapRoute(ST.sessions.find(x => x.name === n)) ? 'map' : 'route'); pickSession(n);
  return true;
}
function forgetCollect(session) {
  delete COLLECTS[session]; keepCollects();
  if (COL_ON === session) { COL_ON = null; sessionStorage.removeItem('r360Collect'); }
}
function partCollect() { COL_PART = S.session; sessionStorage.setItem('r360CollectPart', COL_PART); COL = null; drawCollect(); collectPass(); }
function startCollect() { COLLECTS[S.session] = null; keepCollects(); COL_SKIP = COL_PART = null; sessionStorage.removeItem('r360CollectSkip'); sessionStorage.removeItem('r360CollectPart'); collectHistory = []; robotLine = ''; COL_ON = S.session; COL_DONE = null; sessionStorage.setItem('r360Collect', COL_ON); COL = null; drawCollect(); collectPass(); }
function copyText(t, btn) {
  const done = () => { const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => btn.textContent = o, 1200); };
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, () => fallback()); else fallback();
  function fallback() { const a = document.createElement('textarea'); a.value = t; document.body.appendChild(a); a.select(); document.execCommand('copy'); a.remove(); done(); }
}
function outBox(id) {
  const o = S.outputs[id]; if (!o) return '';
  const head = `<div class="verdict ${o.cls}"><button type="button" class="clr" onclick="clearOut('${id}')" title="Empties this result on the page (and stops waiting for a check still running for it)">Clear</button>${esc(o.verdict)}</div>`
    + (o.cls === 'bad' || o.cls === 'warn' ? fixHtml(`${o.verdict}\n${o.out || ''}`, id) : '');
  return head + (!o.out ? '' : o.cls === 'bad' ? `<details class="err"><summary>Details</summary><pre class="out">${esc(o.out)}</pre></details>` : `<pre class="out">${esc(o.out)}</pre>`);
}
function clearOut(id) { dropRunning([id]); delete S.outputs[id]; save(); render(); }
// Buttons waiting for an answer. Kept here, not only on the button, because render() rebuilds the card: the button of a
// check still running stays busy after any re-render. Clear (one box, or the results on this page) stops waiting for the
// read-only ones writing to the cleared boxes (Check robot, Check X5, Is it recording?): their button is free again and
// their answer is not shown when it comes (team: Clear left Check X5 "Talking to the X5…" and its answer came back).
// What they started still finishes by itself (a Check X5 Wi-Fi hop always brings the laptop back to the robot Wi-Fi).
// Start, stop and delete keep going and keep showing their answer: it says what happened on the robot and the X5.
const RUNNING = []; let CLEAR_NOTE = '';
function markBusy(b, label) { if (b.dataset.idle == null) b.dataset.idle = b.textContent; b.disabled = true; b.textContent = label; b.classList.add('spin'); }
function markIdle(b) { if (b.dataset.idle != null) { b.textContent = b.dataset.idle; delete b.dataset.idle; } b.disabled = false; b.classList.remove('spin'); }
const buttonsFor = key => key ? [...document.querySelectorAll('button')].filter(b => b.getAttribute('onclick') === key) : [];
function showRunning() { for (const op of RUNNING) if (!op.dropped) for (const b of buttonsFor(op.key)) markBusy(b, op.label); }
// opt: { box: the result box it writes, readOnly: true if Clear may stop waiting for it }; fn gets the op: setOut(..., op)
async function busy(btn, label, fn, opt = {}) {
  const op = { key: btn.getAttribute('onclick'), name: btn.dataset.idle ?? btn.textContent, label, box: opt.box, readOnly: !!opt.readOnly, dropped: false, session: S.session };
  RUNNING.push(op); CLEAR_NOTE = ''; markBusy(btn, label); for (const b of buttonsFor(op.key)) markBusy(b, label);
  try { await fn(op); } catch (e) { if (!op.dropped) alert(e.message + fixText(e.message, 'alert')); }
  finally {
    RUNNING.splice(RUNNING.indexOf(op), 1); markIdle(btn);
    if (!op.dropped && !RUNNING.some(o => o.key === op.key && !o.dropped)) for (const b of buttonsFor(op.key)) markIdle(b);
  }
}
// stop waiting for the read-only checks writing to these boxes; returns what was dropped
function dropRunning(boxes) {
  const ops = RUNNING.filter(o => o.readOnly && !o.dropped && boxes.includes(o.box));
  for (const o of ops) { o.dropped = true; for (const b of buttonsFor(o.key)) markIdle(b); }
  if (ops.length) CLEAR_NOTE = `Stopped waiting for ${[...new Set(ops.map(o => o.name))].join(', ')}. It finishes by itself in the background; its answer is not shown. Press the button again for a fresh answer.`;
  return ops;
}
// op: the button's work. Its answer goes to the session it was asked for, also when another one is open by now.
function setOut(id, verdict, cls, out, op) {
  if (op && (op.dropped || (!op.session && S.session))) return;
  const session = op ? op.session : S.session;
  recordOf(session).outputs[id] = { verdict, cls, out, at: Date.now() }; save();
  if (session === S.session) render();
}
const where = { laptop: 'Laptop – this page', controller: 'Controller', x5: 'X5 camera', robot: 'At the robot', other: 'Other computer', gaming: 'Processing computer' };

function render() {
  renderNav(); header();
  const list = steps(); if (!list[S.step]) S.step = 0;
  const s = list[S.step], ch = val(s.checks) || [], c = S.checks[s.id] || {};
  let h = `<span class="where ${s.where}">${where[s.where]}</span><h2>${S.step + 1}. ${esc(val(s.title))}</h2><div>${val(s.what)}</div>`;
  h += body(s);
  if (ch.length && !s.inline) h += `<div class="label">Tick when done</div><div class="checks">${ch.map((t, k) => `<label><input type="checkbox" ${c[k] ? 'checked' : ''} onchange="tick('${s.id}',${k},this.checked)"> ${esc(t)}</label>`).join('')}</div>`;
  if (val(s.expect)) h += `<div class="label">Expected</div><div class="expect">${val(s.expect)}</div>`;
  h += `<div class="foot"><span class="row" style="margin:0"><button class="b" onclick="go(${S.step - 1})" ${S.step ? '' : 'disabled'}>← Back</button></span>
        ${S.step < list.length - 1 ? `<button class="b primary" id="nextStep" onclick="go(${S.step + 1})">Next: ${esc(val(list[S.step + 1].title))} →</button>` : ''}</div>`;
  // an answer that arrives while someone types redraws the same step: they go on typing where they were
  const card = document.getElementById('card'), at = document.activeElement, place = [S.tab, S.session, s.id].join('/');
  const typing = card.dataset.place === place && card.contains(at) && at.id && /^(INPUT|TEXTAREA)$/.test(at.tagName) ? { id: at.id, from: at.selectionStart, to: at.selectionEnd } : null;
  // so does a site, floor or route being corrected on the Process step
  const edits = card.dataset.place === place ? [...card.querySelectorAll('#editSite input')].map(e => [e.id, e.defaultValue, e.value]) : [];
  card.innerHTML = h; card.dataset.place = place;
  for (const [id, was, value] of edits) { const el = document.getElementById(id); if (el?.defaultValue === was) el.value = value; }
  drawRun(); drawNotes();
  if (typing) { const el = document.getElementById(typing.id); el?.focus({ preventScroll: true }); if (typing.from != null) el?.setSelectionRange(typing.from, typing.to); }
  showRunning(); liveUpdate(); drawCollect();
  if (s.kind === 'process' && S.session) { const c = checksState(); if (!c.busy && !c.done) runChecks(); }
}
function tickHtml(s, k) { const ch = val(s.checks) || [], c = S.checks[s.id] || {}; return `<label class="tick"><input type="checkbox" ${c[k] ? 'checked' : ''} onchange="tick('${s.id}',${k},this.checked)"> ${esc(ch[k])}</label>`; }
function tick(id, k, v) { (S.checks[id] ||= {})[k] = v; save(); renderNav(); }

function body(s) {
  const noSess = S.session ? '' : '<div class="warnbox">Pick the session first (step 1).</div>';
  switch (s.kind) {
    case 'start': {
      // drawRun fills in what follows from the typed run: the suggestions, the map, the session name and Next
      const r = S.run || {}, field = (id, k, label, hint) => `<label for="${id}">${label}</label><input type="text" id="${id}" list="dl${label}" autocomplete="off" value="${esc(r[k] || '')}" placeholder="${hint}" oninput="setRun('${k}', this.value)">`;
      return `${badSitesHtml()}<form id="runForm" onsubmit="return false"><div class="grid2">${field('runSite', 'site', 'Site', "e.g. office, or the client's site")}<div class="note under" id="siteNote" role="status"></div>
        ${field('runFloor', 'floor', 'Floor', 'e.g. L3')}
        ${isMap() ? '' : field('runRoute', 'route', 'Route', '')}</div>
        <datalist id="dlSite"></datalist><datalist id="dlFloor"></datalist><datalist id="dlRoute"></datalist>
        ${isMap() ? '' : `<label class="tick"><input type="checkbox" ${r.staged ? 'checked' : ''} onchange="setRun('staged', this.checked)"> Change-detection run: stage changes before recording (adds a step)</label>`}<div id="runMap"></div>
        ${isMap() ? `<div class="row"><button type="button" class="b" onclick="doRobotMaps(this)">Maps on the robot</button></div>${outBox('robotmaps')}` : ''}
        <div class="grid2" style="margin-top:10px"><label for="sName">Session name</label><input type="text" id="sName" autocomplete="off" value="${esc(S.name || '')}" oninput="S.name = this.value; save()"></div>
        ${needsSetup() ? dataHtml() : ''}<div id="runDiffers" role="status"></div><div class="row"><button class="b primary" onclick="doNew(this)" ${needsSetup() ? 'disabled title="Set the data folder first"' : ''}>Start this run</button></div></form>${outBox('session')}
        <div class="label">Recent sessions</div><div id="sessList"></div>${needsSetup() ? '' : dataHtml()}${freshHtml()}`;
    }
    case 'staged': return `${noSess}<div class="row"><button class="b" onclick="openF('staged', this)">Open staged_changes.txt</button></div>`;
    case 'run': return `${noSess}<div class="label">1. Check</div><div class="row"><button class="b primary" onclick="doReady(this)">Check robot</button><button class="b primary" onclick="doX5(this,'check','x5ready')">Check X5</button></div>${outBox('ready')}${outBox('x5ready')}
        <div class="note">Check robot reads its position, localisation and map (read-only, about 15 s). Check X5 asks the X5 over Bluetooth whether it records (close the Insta360 phone app first, the X5 takes one Bluetooth client), switches its Wi-Fi on over Bluetooth, then leaves the robot Wi-Fi for about half a minute to read battery, card and free space, and comes back by itself. If Bluetooth can't reach the X5, wake it (power button) and switch its Wi-Fi on by hand (swipe down, Settings, Wi-Fi).</div>
        <div class="label">Map on robot</div><div id="loadMapBox"></div>${outBox('loadmap')}
        <div class="label">2. Record</div>${tickHtml(s, 0)}
        <div>Press <b>Start all recording</b>: one press starts the robot's path recording, its front and rear cameras and the X5. Then start the saved route on the controller. The robot walks it by itself; keep people out of the X5's view at the stops. When it is back at the start, press <b>Stop all recording</b>.</div>
        <div class="row"><button class="b primary" onclick="doRun(this,'runStart','run')">Start all recording</button><button class="b stop" onclick="doRun(this,'runStop','run')">Stop all recording</button><button class="b" onclick="doRun(this,'runStatus','run')">Is it recording?</button></div>
        <div class="warnbox" id="connWait" style="display:none"><b>Robot out of range.</b> Normal while it walks the route: everything keeps recording on the robot and the X5. Stop once the top bar shows <b>Robot connected</b> again. (If it stays out of range with the robot next to you, join the robot Wi-Fi by hand.)</div>${outBox('run')}
        ${tickHtml(s, 1)}${tickHtml(s, 2)}${notesHtml()}
        <div class="label">3. Something went wrong</div>
        <div>Start over: stops everything, then deletes or sets aside only what this start recorded (you see the list first). Delete also deletes this attempt's X5 clip (only that clip); set aside leaves it on the card. Then bring the robot back to the start and start again here.</div>
        <div class="row"><button class="b danger" onclick="discardRun(this, true)">Stop all and delete what was recorded</button><button class="b" onclick="discardRun(this, false)">Stop all and set it aside</button></div>${outBox('discard')}
        ${partsHtml()}
        <div class="row"><button class="b" onclick="clearResults()" title="Empties the result boxes on this page and stops waiting for a check still running (Check robot, Check X5, Is it recording?). A start or stop still running keeps going. Nothing on the robot, the X5 or in the session is touched.">Clear the results on this page</button></div>${clearNoteHtml()}`;
    case 'maprun': return `${noSess}<div class="label">1. Check robot</div><div class="row"><button class="b primary" onclick="doReady(this)">Check robot</button></div>${outBox('ready')}
        <div class="note">Check robot reads its position and current map (read-only). Floor mapping does not use the X5 or robot cameras.</div>
        <div class="label">2. Map the floor</div>
        <div id="mappingControls"></div>
        <div>Wait for <b>Building map</b> before moving. Keep the walk within about 50 × 50 m. Stop mapping when the walk is complete.</div>
        ${tickHtml(s, 1)}
        <details><summary>Manual SSH fallback</summary>
        <p class="note">Use one method at a time. If the connection drops, check the robot before repeating a command. After a manual stop, use Check result for a run started here.</p>
        ${ST.login ? cmdHtml('Connect',ST.login) : '<p class="note">Open your usual robot terminal on the capture PC.</p>'}${cmdHtml('start mapping', `sudo drmap mapping -n ${P().mapName}`)}${tickHtml(s, 0)}
        ${cmdHtml('stop mapping', 'sudo drmap stop_mapping')}${tickHtml(s, 2)}</details>
        <div class="row"><button class="b" onclick="clearResults()" title="Empties the result boxes on this page and stops waiting for Check robot. Nothing on the robot or in the session is touched.">Clear the results on this page</button></div>${clearNoteHtml()}`;
    case 'mapsave': return `${noSess}${mapSaveHtml()}`;
    case 'collect': return `${noSess}${dataHtml()}<div id="collectBox"></div>
        <div class="row"><button class="b" onclick="openF('folder', this)">Open session folder</button></div>
        ${notesHtml()}`;
    case 'stitch': { const Pr = ST.processing, run = Pr && Pr.running, mine = run && Pr.session === S.session && Pr.only === 'stitch';
      return `${noSess}<div class="row"><button class="b primary" onclick="doStitch(this)" ${run ? 'disabled' : ''}>Stitch the 360 video</button>${mine ? '<button class="b stop" onclick="api(\'processStop\')">Stop</button>' : ''}<button class="b" onclick="doExport(this)" ${run ? 'disabled' : ''}>Check export</button></div><div id="stitchBox"></div><div id="jobBox"></div>
        ${outBox('export')}${EXPORT_FRAME ? `<img class="frame" src="data:image/jpeg;base64,${EXPORT_FRAME}" alt="frame at 10 s">` : ''}`; }
    case 'process': {
      const Pr = ST.processing, mine = Pr && Pr.session === S.session && !Pr.only, run = Pr && Pr.running;
      const chk = checksState(), gate = !run && chk.pass;
      return `<div id="sessList"></div>${editSiteHtml(run)}
          <details class="how" ${S.howOpen ? 'open' : ''} ontoggle="S.howOpen = this.open; save()"><summary class="note">How it works</summary><div class="note">${HOW_PROCESS}</div></details>
          ${S.session ? `<div class="label">Checks</div>${checksHtml(chk)}` : ''}
          <div class="row"><button class="b primary" onclick="doProcess(this,false)" ${gate ? '' : 'disabled'} title="${gate ? '' : run ? 'Processing is running' : chk.ready ? 'Waits for your choice above' : 'Waits for the checks to pass'}">Process</button>
          <button class="b" onclick="doProcess(this,true)" ${!run && chk.ready ? '' : 'disabled'} title="Process ignores what it saved from earlier runs of this session: it stitches the 360 video again and redoes every stage (about 20-30 min). For a result that looks wrong or after an update that changes results. Notes and measurements are kept; the X5 and robot recordings are only read.">Process from scratch</button>
          ${mine && Pr.running ? '<button class="b stop" onclick="api(\'processStop\')">Stop</button>' : ''}</div>
          ${S.session && !run && !chk.ready && !chk.busy && chk.done ? `<details class="err"><summary>Process anyway (not recommended)</summary><div class="note">Only if a check is wrong about a file you know is fine.</div><div class="row"><button class="b" onclick="doProcess(this,false,true)">Process anyway</button></div></details>` : ''}
          ${S.folderHtml || ''}<div id="procBox"></div>
          <div class="label">Results</div><div class="row"><button class="b primary" onclick="openRes('viewer', this)">Open 360 viewer</button><button class="b" onclick="openRes('site', this)">Open site</button>
          <button class="b" onclick="openRes('viewerFolder', this)">Viewer folder (to share)</button><button class="b" onclick="openRes('report', this)">QA report</button></div>
          <p class="note">Share from Site or the 360 view to open on a phone or outside this network.</p>
          <div class="row"><button class="b" onclick="nextRun()">Start another run</button></div>`;
    }
  }
  return '';
}
// Process step: fix the picked run's site / floor / route after capture (team). Saves session.json and rebuilds
// the site, no Process needed. Mapping runs can't be changed here (their map is filed under the floor).
function editSiteHtml(running) {
  const x = (ST.sessions || []).find(v => v.name === S.session); if (!x) return '';
  const all = ST.sessions || [], uniq = a => [...new Set(a.filter(Boolean))], cur = [x.site, x.floor, x.route].filter(Boolean).join(' / ') || 'not set';
  if (/-mapping$/.test(x.route || '')) return `<div class="note" style="margin:6px 0">Site, floor and route: <b>${esc(cur)}</b> (a mapping run: its map is kept under this floor)</div>`;
  const dl = (id, a) => `<datalist id="${id}">${a.map(v => `<option value="${esc(v)}">`).join('')}</datalist>`;
  return `<details class="how" id="editSite" ${S.editSiteOpen ? 'open' : ''} ontoggle="S.editSiteOpen = this.open; save()"><summary class="note">Site, floor and route: <b>${esc(cur)}</b> · change</summary>
    <div class="note">Picked the wrong floor or route at the start? Correct it here: the session and its site are updated, no need to process again. Issues raised in this run move with it.</div>
    <div class="grid2"><span>Site</span><input type="text" id="esSite" list="esdSite" value="${esc(x.site || '')}">
      <span>Floor</span><input type="text" id="esFloor" list="esdFloor" value="${esc(x.floor || '')}" placeholder="e.g. L3">
      <span>Route</span><input type="text" id="esRoute" list="esdRoute" value="${esc(x.route || '')}"></div>
    ${dl('esdSite', uniq([...(ST.sites || []), ...all.map(v => v.site)]))}${dl('esdFloor', uniq(all.map(v => v.floor)))}${dl('esdRoute', uniq(all.filter(v => !/-mapping$/.test(v.route || '')).map(v => v.route)))}
    <div class="row"><button class="b" onclick="saveSite(this)" ${running ? 'disabled title="Not while processing"' : ''}>Save</button></div>${outBox('editSite')}</details>`;
}
async function saveSite(btn) {
  const v = id => document.getElementById(id).value.trim(), to = { site: siteId(v('esSite')), floor: v('esFloor'), route: v('esRoute') };
  if (!confirm(`Change ${S.session} to ${to.site} / ${to.floor} / ${to.route}?`)) return;
  await busy(btn, 'Saving…', async (op) => {
    const r = await api('editSession', { session: S.session, ...to });
    if (r.ok) S.typed = false;
    await refresh(); setOut('editSite', r.ok ? (r.out.split('\n')[0]) : 'Not changed', r.ok ? 'ok' : 'bad', r.ok ? r.out.split('\n').slice(1).join('\n') : r.error, op);
    if (r.ok) { FILES = PRE = null; runChecks(true); }
  });
}
function renderSessions() {
  const sessions = ST.sessions.filter(inCurrentTab);
  const picker = document.getElementById('sessionList');
  const names = JSON.stringify([S.tab, ...sessions.map(x => x.name)]);
  if (picker.dataset.items !== names) {
    picker.dataset.items = names;
    const kind = isMap() ? 'mapping' : 'route';
    const prompt = new Option(sessions.length ? `Choose a ${kind} session…` : `No ${kind} sessions yet`, '');
    prompt.disabled = true;
    picker.replaceChildren(prompt, ...sessions.map(x => new Option(x.name, x.name)));
    picker.disabled = !sessions.length;
  }
  picker.value = S.session || '';
  const el = document.getElementById('sessList'); if (!el) return;
  const list = sessions.slice(0, 4);
  const recent = JSON.stringify(list);
  if (el.dataset.n === recent) return;
  el.dataset.n = recent;
  el.innerHTML = list.length ? list.map(x => `<div class="sess ${x.name === S.session ? 'sel' : ''}" data-session="${esc(x.name)}" onclick="chooseSession(this.dataset.session)">
      <input type="radio" ${x.name === S.session ? 'checked' : ''}> <b>${esc(x.name)}</b>
      <span class="note">${esc([x.site, x.floor, x.route].filter(Boolean).join(' / '))}${x.maps.length ? ` · ${esc(x.maps.join(', '))}` : ''}</span></div>`).join('')
    : `<div class="note">No sessions yet.</div>`;
}
function pickSession(n) {
  if (!ST.sessions.some(v => v.name === n && inCurrentTab(v))) return;
  openSession(n);
  delete S.outputs.editSite;
  undoRun();
}
function chooseSession(n) {
  if (n !== S.session && !leaveCollect('open ' + shortName(n))) {
    const list = document.getElementById('sessList'); if (list) list.dataset.n = '';      // its radio button was ticked
    return renderSessions();
  }
  pickSession(n);
}
// Where the sessions go on this computer. Not found or found more than once: a one-time setup (saved for this computer).
const needsSetup = () => ST.dataSource === 'none' || ST.dataSource === 'choose';
function dataHtml() { return bleSetupHtml() + dataFolderHtml(); }
// one-time setup for X5 over Bluetooth (team: every recording laptop has it); runs work without it, over the X5 Wi-Fi
function bleSetupHtml() {
  if (!ST.devices || !ST.ble || ST.ble.ok) return '';
  return `<div class="warnbox"><b>One-time setup: X5 over Bluetooth.</b> Python with bleak is not on this computer, so the X5 can only be reached over its Wi-Fi (slower, and the laptop leaves the robot Wi-Fi).
    <ol><li>Open PowerShell and run <code>winget install Python.Python.3.12</code></li><li>Open a new PowerShell and run <code>python -m pip install bleak</code></li>
    <li>Press <b>Quit</b> (top right) and open <code>Robot360.cmd</code> again.</li></ol></div>`;
}
function dataFolderHtml() {
  if (!ST.dataRoot) return '';
  return `<div class="note" style="margin-top:10px">Sessions are saved in <code>${esc(ST.dataRoot + '\\sessions' + (S.session ? '\\' + S.session : ''))}</code>${ST.dataSource === 'setting' ? ' (set on this computer)' : ''}. <a href="#" onclick="setDataRoot();return false">Change</a></div>`;
}
async function setDataRoot() {
  const p = prompt('Paste the path of the team folder containing sessions, sites and feedback.', needsSetup() ? '' : ST.dataRoot || '');
  if (!p) return; const r = await api('setDataRoot', { path: p }); alert(r.ok ? r.out : r.error);
}
// Typing only updates what follows from it. Redrawing the whole card here lost the next click and the Tab key.
function setRun(k, v) { (S.run ||= {})[k] = v; const r = openRun(); S.typed = !!r && !sameText(r); save(); drawRun(); }
function undoRun() { const r = openRun(); if (r) S.run = { ...r, staged: S.staged }; S.name = ''; S.typed = false; save(); render(); }
function drawRun() {
  const el = id => document.getElementById(id), p = typedRun(); if (!el('runForm')) return;
  const put = (id, html) => { const e = el(id); if (e && e._raw !== html) { e.innerHTML = html; e._raw = html; } };
  const all = ST.sessions || [], options = a => [...new Set(a.filter(Boolean))].map(v => `<option value="${esc(v)}">`).join('');
  const here = all.filter(x => x.site === p.site), typed = (S.run?.site || '').trim(), differs = runDiffers();
  put('dlSite', options([...(ST.sites || []), ...all.map(x => x.site)].filter(v => v && siteOk(v))));
  put('dlFloor', options(here.map(x => x.floor)));
  put('dlRoute', options(here.filter(x => x.floor === p.floor && !/-mapping$/.test(x.route || '')).map(x => x.route)));
  put('siteNote', typed === p.site ? '' : p.site ? `Saved as <b>${esc(p.site)}</b>. Site names have no spaces or special characters.` : 'Use letters A to Z or digits in the site name.');
  put('runMap', isMap() ? floorMapsHtml(p) : routeMapHtml(p));
  put('runDiffers', differs ? `This doesn't match the open session, <b>${esc(shortName(S.session))}</b> (${esc(P().route)}). Start this run makes a new one. <button type="button" class="b" onclick="undoRun()">Undo</button>` : '');
  if (el('runRoute')) el('runRoute').placeholder = p.route;
  el('sName').placeholder = p.name; if (!S.name && document.activeElement !== el('sName')) el('sName').value = p.name;
  const next = el('nextStep'); next.disabled = differs; next.classList.toggle('primary', !!S.session && !differs);
  next.title = differs ? 'Press Start this run or Undo first' : '';
  next.textContent = `Next: ${val(steps()[S.step + 1].title)} →`;
  header(); renderNav();
}
// Site names from before they were checked. Robot360 can't open such a site.
function badSitesHtml() {
  return [...new Set((ST.sessions || []).map(x => x.site).filter(v => v && !siteOk(v)))].map(v => `<div class="warnbox">Site can't open visits of <b>${esc(v)}</b>, because of the characters in the name.
    <button class="b" data-site="${esc(v)}" onclick="renameSite(this)">Change it${siteId(v) ? ' to ' + esc(siteId(v)) : ''}</button></div>`).join('');
}
async function renameSite(b) {
  const from = b.dataset.site, to = siteId(from) || siteId(prompt(`New name for ${from}, with letters A to Z or digits:`, '')), n = ST.sessions.filter(x => x.site === from).length;
  if (!to) return;
  if (!confirm(`Change the site of ${n} session${n === 1 ? '' : 's'} from ${from} to ${to}?`)) return;
  await busy(b, 'Changing…', async (op) => { const r = await api('renameSite', { from, to });
    if (r.ok) for (const [k, map] of Object.entries(S.floorMaps)) if (k.startsWith(from + '/')) S.floorMaps[to + k.slice(from.length)] ||= map;
    await refresh(); setOut('session', r.ok ? r.out.split('\n')[0] : 'Not changed', r.ok ? 'ok' : 'bad', r.ok ? r.out.split('\n').slice(1).join('\n') : r.error, op); render(); });
}

// ---------- maps (Map a floor) ----------
const cmdHtml = (label, cmd) => `<div class="label">${esc(label)}</div><div class="cmd"><code>${esc(cmd)}</code><button class="copy" onclick="copyText(this.previousElementSibling.textContent, this)">Copy</button></div>`;
const dayStr = t => t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '?';
const mapLine = m => `<b>${esc(m.name)}</b> <span class="note">mapped ${dayStr(m.robotDate || m.savedAt)}${m.grid ? `, ${m.grid.widthM} × ${m.grid.heightM} m` : ''}${m.points ? `, ${m.points >= 1e5 ? (m.points / 1e6).toFixed(1) + ' M' : Math.round(m.points / 1e3) + 'k'} points` : ''}${m.session ? `, session ${esc(m.session)}` : ''}</span>`;
// step 1 of Map a floor: what the library already has for this floor, and what mapping it again means
function floorMapsHtml(p) {
  if (!p.site || !p.floor) return '';
  const L = p.lib, maps = L ? L.maps : [];
  return `<div class="label">Maps of ${esc(p.site)} ${esc(p.floor)} in the library</div>` + (maps.length
    ? `<table class="st">${maps.map(m => `<tr><td class="mk ${m.name === L.inUse ? 'yes' : 'opt'}">${m.name === L.inUse ? '✓' : '–'}</td><td>${mapLine(m)}${m.name === L.inUse ? ' <span class="note">(route runs use this one)</span>' : ''}</td></tr>`).join('')}</table>
      <div class="warnbox"><b>This floor has a map already.</b> Mapping it again makes a new map next to it (on the robot and in the library; nothing is written over). Each map has its own coordinates, so afterwards: set and save the routes again on the controller on the new map, and line the old map up with the new one (step <b>Save the map</b>) so the runs on the old map carry over.</div>`
    : '<div class="note">No map of this floor in the library yet: this mapping run makes its first one, and route runs on this floor will use it.</div>');
}
// Route capture step 1: which map this floor's route runs use
function routeMapHtml(p) {
  if (!p.site || !p.floor || !p.map) return '';
  return `<div class="note" style="margin-top:6px">Map for ${esc(p.site)} ${esc(p.floor)}: <b>${esc(p.map)}</b> ${p.lib && p.lib.inUse ? '(map library)' : '(remembered on this laptop; not in the map library yet)'}. Check robot says if the robot has another map loaded.</div>`;
}
const PICS = {}; let MAPSAVE = null;
async function loadPic(key, body) { if (PICS[key] !== undefined) return; PICS[key] = null; const r = await api('mapPicture', body).catch(() => ({})); PICS[key] = r.png || ''; render(); }
const picHtml = (key, alt) => PICS[key] ? `<img class="frame" src="data:image/png;base64,${PICS[key]}" alt="${esc(alt)}">` : PICS[key] === null ? '<div class="waiting spin">Loading the picture…</div>' : '';
function mapSaveHtml() {
  const p = P(), sess = S.session;
  if (!MAPSAVE || MAPSAVE.session !== sess) { MAPSAVE = { session: sess, busy: true }; api('mapSave', { session: sess }).then(r => { MAPSAVE = { session: sess, r }; ST.library = r.library || ST.library; render(); }); }
  if (MAPSAVE.busy) return '<div class="waiting spin">Checking the map in this session against the library… (a few seconds)</div>';
  const r = MAPSAVE.r || {}, name = r.name, lib = p.lib, m = lib && name ? lib.maps.find(x => x.name === name) : null;
  let h = `<div class="verdict ${r.ok ? 'ok' : r.status === 'none' ? 'warn' : 'bad'}">${r.status === 'saved' ? 'Saved in the map library' : r.status === 'same' ? 'In the map library' : r.status === 'none' ? 'No map yet' : 'Not saved'}</div><div>${esc(r.out || r.error || '')}</div>`;
  if (!r.ok) return h + fixHtml(r.out || r.error || '', 'mapsave') + `<div class="row"><button class="b" onclick="MAPSAVE = null; render()">Look again</button></div>`;
  if (m) { h += `<div style="margin-top:8px">${mapLine(m)}${m.pathM ? ` <span class="note">· mapping path ${m.pathM} m</span>` : ''}</div>`; loadPic('plan:' + name, { site: p.site, floor: p.floor, map: name }); h += picHtml('plan:' + name, 'floor plan of the new map'); }
  // use it for route runs
  h += '<div class="label">Route runs on this floor</div>';
  if (lib && lib.inUse === name) h += `<div class="verdict ok">Route runs on ${esc(p.floor)} use this map</div><div class="note">Right after mapping it is also the robot's active map. Set and save the routes on the controller on this map.</div>`;
  else h += `<div>Route runs on ${esc(p.floor)} use <b>${esc(lib && lib.inUse || 'no map yet')}</b>.</div><div class="row"><button class="b primary" onclick="doMapUse(this, '${esc(name)}')">Use this map for ${esc(p.floor)}</button></div><div class="note">Only if this map is better: the old map stays in the library and on the robot. After switching, set and save the routes on the controller on this map.</div>`;
  h += outBox('mapuse');
  // line up the older map (a re-map)
  const older = lib ? lib.maps.filter(x => x.name !== name).sort((a, b) => String(b.robotDate).localeCompare(String(a.robotDate)))[0] : null;
  if (older) {
    const a = lib.aligns.filter(x => x.from === older.name && x.to === name).at(-1);
    h += `<div class="label">Line up the older map</div><div>${esc(older.name)} (mapped ${dayStr(older.robotDate)}) and this map start from different places. Lining them up finds how the old one sits in the new one (from the walls on the two floor plans, about a minute), so runs on the old map can be shown on the new one.</div>
      <div class="row"><button class="b ${a ? '' : 'primary'}" onclick="doMapAlign(this, '${esc(older.name)}', '${esc(name)}')">${a ? 'Line them up again' : 'Line them up'}</button></div>${outBox('align')}`;
    if (a) {
      h += `<div class="verdict ${a.accepted ? 'ok' : a.verdict === 'good' ? 'ok' : a.verdict === 'check' ? 'warn' : 'bad'}">${a.accepted ? 'Accepted' : a.verdict === 'good' ? 'Lines up: check the picture' : a.verdict === 'check' ? 'Check the picture carefully' : 'Poor match'}</div>
        <div class="note">Turned ${a.theta.toFixed(1)}°, moved ${a.tx.toFixed(2)} m / ${a.ty.toFixed(2)} m; ${Math.round(a.inliers * 100)}% of the old map's walls within 10 cm of the new map's walls${a.ambiguous ? `; another placement fits almost as well (turned ${a.rival.theta}°)` : ''}. Picture: this map in grey and black, the old map's walls in pink on top. Walls that are only pink or only black are what changed.</div>`;
      loadPic('align:' + a.picture + a.at, { site: p.site, floor: p.floor, file: a.picture }); h += picHtml('align:' + a.picture + a.at, 'old map walls over the new map');
      if (!a.accepted) h += `<div class="row"><button class="b primary" onclick="doMapAccept(this, '${esc(a.from)}', '${esc(a.to)}')">The walls line up: accept</button></div>`;
      h += outBox('accept');
    }
  }
  return h;
}
async function doRobotMaps(b) { await busy(b, 'Asking the robot… (read-only)', async (op) => {
  const r = await api('robotMaps'), inLib = new Set(((ST.library || {}).floors || []).flatMap(f => f.maps.map(m => m.name)));
  setOut('robotmaps', r.ok ? `${r.names.length} maps on the robot · active: ${r.active || '?'}` : r.error || 'Robot not reachable: is the laptop on the robot Wi-Fi?', r.ok ? 'ok' : 'bad',
    r.ok ? r.names.map(n => `${n === r.active ? '* ' : '  '}${n}${inLib.has(n) ? '   (in the library)' : ''}`).join('\n') + '\n\n* = active (used for localisation and navigation now)' : r.out, op); }); }
async function doMapUse(b, name) { const p = P(); if (!confirm(`Route runs on ${p.site} ${p.floor} use ${name} from now on (on every laptop)?\n\nThe old map stays in the library and on the robot. Set and save the routes on the controller on this map.`)) return;
  await busy(b, 'Saving…', async (op) => { const r = await api('mapUse', { site: p.site, floor: p.floor, name }); if (r.library) ST.library = r.library; setOut('mapuse', r.ok ? r.out : r.error, r.ok ? 'ok' : 'bad', '', op); }); }
async function doMapAlign(b, from, to) { const p = P(); await busy(b, 'Lining up the two floor plans… (about a minute)', async (op) => {
  const r = await api('mapAlign', { site: p.site, floor: p.floor, from, to }); if (r.library) ST.library = r.library;
  setOut('align', r.ok ? 'Done: see the result and the picture below' : (r.error || 'Could not line them up'), r.ok ? 'ok' : 'bad', r.ok ? '' : r.out || r.error, op); }); }
async function doMapAccept(b, from, to) { const p = P(); if (!confirm(`Accept this alignment of ${from} to ${to}? Do this only if the pink walls sit on the black ones.`)) return;
  await busy(b, 'Saving…', async (op) => { const r = await api('mapAccept', { site: p.site, floor: p.floor, from, to }); if (r.library) ST.library = r.library; setOut('accept', r.ok ? r.out : r.error, r.ok ? 'ok' : 'bad', '', op); }); }

let mapRequest = null, mapError = null;
function drawMapping() {
  const box = document.getElementById('mappingControls');
  if (!box) return;
  const session = ST.sessions.find(x => x.name === S.session && /-mapping$/.test(x.route));
  const state = ST.mapping || {};
  const here = session && session.name === state.session;
  const phase = here ? state.phase : 'idle';
  const other = !here && ['starting','building','stopping','checking','uncertain'].includes(state.phase);
  const busy = !!(mapRequest || state.pending);
  const available = session && ST.devices && !ST.offline && !busy && !other;
  const uncertain = phase === 'uncertain';
  const finished = phase === 'finished' || (session?.mapping && session.mapping !== 'unfinished');
  const btn = (op, label, enabled) => `<button class="b${enabled && op !== 'release' && !(uncertain && op === 'stop') ? ' primary' : ''}" onclick="doMapping('${op}')" ${available && enabled ? '' : 'disabled'}>${label}</button>`;
  let message = here && state.message || 'Connect using the workspace robot settings. Older maps stay on the robot.';
  if (finished && !here) message = session.mapping + ' is ready to collect.';
  if (!here && session?.mapping === 'unfinished') message = 'Reconnect to check the previous mapping attempt.';
  if (other) message = 'Return to ' + state.session + ' to finish mapping.';
  if (!ST.devices) message = 'Device access is off on this computer.';
  if (ST.offline) message = 'Wizard disconnected. Check the robot before continuing.';
  if (mapError?.session === S.session) message = mapError.message;
  if (mapRequest?.session === S.session && !state.pending) message = mapRequest.message;
  const style = busy ? 'waiting spin' : uncertain || mapError?.session === S.session || ST.offline ? 'warnbox' : phase === 'building' || finished ? 'confirmed' : 'note';
  const html = `<div class="row">
    ${btn('connect', 'Connect', phase === 'idle' && !finished)}
    ${btn('start', 'Start mapping', phase === 'connected')}
    ${btn('stop', 'Stop mapping', phase === 'building' || uncertain)}
    ${uncertain ? btn('check', 'Check result', true) + btn('release', 'Disconnect', true) : ''}
  </div><div role="status" class="${style}">${esc(message)}</div>${mapError?.session === S.session && fixesFor(message, 'mapping').length ? fixHtml(message, 'mapping') : ''}`;
  if (box.dataset.content !== html) { box.dataset.content = html; box.innerHTML = html; }
  const next = document.querySelector('#card .foot .primary');
  if (next) next.disabled = busy || !!other || (!finished && (session?.mapping === 'unfinished' || ['starting','building','stopping','checking','uncertain'].includes(phase)));
}

async function doMapping(op) {
  const session = S.session;
  if (!session || mapRequest) return;
  const prompts = {
    start: `Start a new map for ${ST.mapping?.prefix}? Confirm nobody else is mapping. The new map becomes active when saved.`,
    stop: 'Stop mapping and save the new active map? Keep the robot connected until the result is verified.',
    release: 'Only disconnect if you verified that mapping is no longer running. This does not stop the robot or confirm a saved map. Disconnect?'
  };
  if (prompts[op] && !confirm(prompts[op])) return;
  mapError = null;
  mapRequest = { session, message: ({ connect: 'Connecting…', start: 'Waiting for Building map…', stop: 'Waiting for mapping to finish…', check: 'Checking the saved map…', release: 'Disconnecting…' })[op] };
  drawMapping();
  try {
    const result = await api('mapping', { session, op, confirmed: !!prompts[op] });
    if (!result.ok) throw new Error(result.error || 'Mapping could not be confirmed.');
    ST.mapping = result.mapping;
    if (session === S.session && isMap()) {
      if (result.mapping.phase === 'building') S.checks.maprun = { 0: true };
      if (result.mapping.phase === 'finished') (S.checks.maprun ||= {})[2] = true;
      save(); renderNav();
    }
  } catch (e) { mapError = { session, message: e.message }; }
  finally { mapRequest = null; drawMapping(); await refresh(); }
}
// ---------- actions ----------
async function doNew(b) {
  const p = typedRun(), typed = S.run;
  if (!p.site || !p.floor) return alert('Type or pick the site and the floor first.');
  if (!leaveCollect('start the new run')) return;
  await busy(b, 'Creating…', async () => {
    const r = await api('newSession', { name: (S.name || '').trim() || p.name, site: p.site, floor: p.floor, route: p.route });
    if (r.session) {
      openSession(r.session); Object.assign(S, own({ staged: typed.staged }));       // nothing is kept from an earlier session of this name
      S.run = { ...typed, site: p.site }; NOTES.session = null; save();
    }
    await refresh();
    setOut('session', r.session ? `Session ${r.session}` : (r.error || 'Failed'), r.session ? 'ok' : 'bad', r.out || r.error);
    if (r.session) go(S.step + 1);
  });
}
let ROBOT_MAPS = { loaded: false, active: null, names: [], error: null };
let loadMapBusy = false;
function chosenRobotMap() {
  const exp = P().map, names = ROBOT_MAPS.names || [];
  if (S.loadMapPick && names.includes(S.loadMapPick)) return S.loadMapPick;
  if (exp && names.includes(exp) && exp !== ROBOT_MAPS.active) return exp;
  if (ROBOT_MAPS.active && names.includes(ROBOT_MAPS.active)) return ROBOT_MAPS.active;
  return names[0] || '';
}
function drawLoadMap() {
  const box = document.getElementById('loadMapBox');
  if (!box) return;
  const p = P(), exp = p.map, names = ROBOT_MAPS.names || [], active = ROBOT_MAPS.active || S.mapName || null;
  const pick = chosenRobotMap();
  const canQuery = ST.devices && !ST.offline && !loadMapBusy;
  const mapLocked = ['starting', 'building', 'stopping', 'checking', 'uncertain'].includes(ST.mapping?.phase);
  const canLoad = canQuery && !S.rec && !mapLocked && !!pick && pick !== active;
  const opts = names.length
    ? names.map(n => {
        const tags = [n === active ? 'active' : '', n === exp ? 'floor map' : ''].filter(Boolean);
        return `<option value="${esc(n)}"${n === pick ? ' selected' : ''}>${esc(n)}${tags.length ? ` (${tags.join(', ')})` : ''}</option>`;
      }).join('')
    : `<option value="">${ROBOT_MAPS.loaded ? 'No maps found on the robot' : 'Press Refresh maps or Check robot…'}</option>`;
  const loadTitle = !ST.devices ? 'Device access is off on this computer'
    : S.rec ? 'Stop recording before switching maps'
    : mapLocked ? 'Finish mapping before switching maps'
    : !pick ? 'Refresh maps from the robot first'
    : pick === active ? `${pick} is already active on the robot`
    : `Load ${pick} on the robot (sudo drmap apply)`;
  const missingExp = ROBOT_MAPS.loaded && exp && !names.includes(exp);
  const cmdName = pick || exp || '<map-name>';
  const html = `<div class="row">
      <button class="b" id="loadMapRefresh" onclick="doListRunMaps(this)" ${canQuery ? '' : 'disabled'}>Refresh maps</button>
      <select id="loadMapSel" aria-label="Map on robot" onchange="S.loadMapPick=this.value; save(); drawLoadMap();" ${names.length && canQuery ? '' : 'disabled'}>${opts}</select>
      <button class="b primary" id="loadMapBtn" onclick="doLoadMap(this)" ${canLoad ? '' : 'disabled'} title="${esc(loadTitle)}">Load map</button>
    </div>
    ${ROBOT_MAPS.error ? `<div class="warnbox">${esc(ROBOT_MAPS.error)}</div>${/Host key/.test(ROBOT_MAPS.error) ? fixHtml(ROBOT_MAPS.error, 'loadmap') : ''}` : ''}
    ${missingExp ? `<div class="warnbox">Expected floor map <b>${esc(exp)}</b> was not found on the robot (<code>/var/opt/robot/data/maps</code>).</div>` : ''}
    <div class="note">${active ? `Active on robot: <b>${esc(active)}</b>.` : 'Check or refresh maps to see what is loaded on the robot.'}${exp ? ` Floor map: <b>${esc(exp)}</b>.` : ''} After loading a different map, restart the robot if localisation does not switch on its own, then press <b>Check robot</b> again.</div>
    <details><summary>Manual SSH fallback</summary>
      ${ST.login ? cmdHtml('Connect', ST.login) : ''}${cmdHtml('load map', `sudo drmap apply /var/opt/robot/data/maps/${cmdName}`)}</details>`;
  if (box.dataset.content !== html) { box.dataset.content = html; box.innerHTML = html; }
}
async function doListRunMaps(b) {
  loadMapBusy = true;
  try {
    await busy(b, 'Listing maps on robot…', async (op) => {
      const r = await api('robotMaps');
      if (r.ok) {
        ROBOT_MAPS = { loaded: true, active: r.active || null, names: r.names || [], error: null };
        if (r.active) recordOf(op.session).mapName = r.active;
      } else {
        ROBOT_MAPS = { loaded: false, active: ROBOT_MAPS.active, names: ROBOT_MAPS.names, error: r.error || 'Robot not reachable: join the robot Wi-Fi and try again.' };
      }
      save();
    });
  } finally { loadMapBusy = false; drawLoadMap(); }
}
async function doLoadMap(b) {
  const name = chosenRobotMap();
  if (!name) return;
  if (!confirm(`Load map ${name} on the robot?\n\nRuns: sudo drmap apply /var/opt/robot/data/maps/${name}\n\nAfter it finishes, restart the robot if needed, then press Check robot to confirm localisation before recording.`)) return;
  loadMapBusy = true;
  try {
    await busy(b, `Loading ${name}…`, async (op) => {
      const r = await api('loadMap', { name, confirmed: true });
      if (r.ok) {
        ROBOT_MAPS.active = r.active || name;
        recordOf(op.session).mapName = ROBOT_MAPS.active;
        S.loadMapPick = ROBOT_MAPS.active;
        save();
        setOut('loadmap', `Map ${ROBOT_MAPS.active} loaded — restart the robot if needed, then press Check robot`, 'ok', r.out || '', op);
      } else {
        setOut('loadmap', r.error || `Could not load ${name}`, 'bad', r.out || r.error || '', op);
      }
    });
  } finally { loadMapBusy = false; drawLoadMap(); }
}
async function doReady(b) { await busy(b, 'Checking… (about 15 s)', async (op) => {
  const p = P(), route = !isMap();
  const [c, m, rm] = await Promise.all([api('check'), api('activeMap'), !route ? Promise.resolve(null) : api('robotMaps').catch(() => null)]);
  if (m.name) recordOf(op.session).mapName = m.name;
  if (rm?.ok) { ROBOT_MAPS = { loaded: true, active: rm.active || m.name || null, names: rm.names || [], error: null }; drawLoadMap(); }
  const exp = route ? p.map : null, match = !exp || m.name === exp;
  const ok = c.result === 'PASS' && m.ok && match;
  setOut('ready', `Robot ${c.result || 'FAIL'}${c.error ? ': ' + c.error : ''} · map ${m.name || '?'}${m.ok && !match ? ` – not the map this floor used before (${exp})` : ''}`,
    ok ? 'ok' : m.ok && (c.result === 'PASS' || c.result === 'WARN') ? 'warn' : 'bad',
    `${c.out || c.error || ''}\n---\n${m.out || m.error || ''}${m.ok && !match ? `\n---\n${p.lib && p.lib.inUse ? `Route runs on ${p.site} ${p.floor} use ${exp} (map library). Use Load map below (or sudo drmap apply /var/opt/robot/data/maps/${exp}, then restart the robot), or, if this floor was mapped again on purpose, make the new map the floor's map in use (Map a floor, Save the map).` : `This floor (${p.site} ${p.floor}) was recorded on ${exp} before. If the floor was mapped again, carry on: the new map is remembered when the run starts.`}` : ''}`, op); }, { box: 'ready', readOnly: true }); }
// Notes for this run: kept in the browser while typing, written to the session once the step is left.
let NOTES = { session: null, list: [] };
function notesHtml() {
  return !S.session ? '' : `<div class="label"><label for="nNotes">Notes for this run (optional)</label></div>
    <textarea id="nNotes" placeholder="Stops missed or skipped, anything odd" oninput="S.note = this.value; save()">${esc(S.note)}</textarea>
    <div class="row"><button class="b" onclick="doNotes(this)">Save notes</button><span class="note">Also saved when you leave this step or the page.</span></div>${outBox('notes')}<div id="savedNotes"></div>`;
}
function drawNotes() {
  const box = document.getElementById('savedNotes'), session = S.session; if (!box) return;
  if (NOTES.session !== session) { NOTES = { session, list: [] }; loadNotes(session); }
  const day = new Date().toLocaleDateString('en-GB');
  box.innerHTML = NOTES.list.map(n => { const [d, t = ''] = n.at.split(', '); return `<div class="saved"><b>${d === day ? '' : esc(d) + ' '}${esc(t.slice(0, 5))}</b><span>${esc(n.text)}</span></div>`; }).join('');
}
async function loadNotes(session) {
  const r = await api('readNotes', { session }).catch(() => null);
  if (r?.ok && NOTES.session === session) { NOTES.list = r.notes; drawNotes(); }
}
async function sendNote(leaving) {
  const session = S.session, text = (S.note || '').trim(), box = document.getElementById('nNotes');
  if (!session || !text || !ST.sessions.some(x => x.name === session)) return;
  const fields = { 'Run': P().label, 'Map': S.mapName, 'Notes': text };
  S.note = ''; S.sending = text; if (box) box.value = ''; save();
  const r = await api('saveNotes', { session, fields }, leaving).catch(e => ({ error: e.message })), k = recordOf(session);
  k.sending = '';
  if (r.ok) { delete k.outputs.notes; if (NOTES.session === session) await loadNotes(session); }
  else { k.note = [text, k.note].filter(Boolean).join('\n'); k.outputs.notes = { verdict: 'Not saved', cls: 'bad', out: r.error, at: Date.now() }; }
  save();
  const here = session === S.session && document.getElementById('nNotes');
  if (here) render();
  else if (!r.ok) alert(`Your note for ${shortName(session)} is not saved: ${r.error}\n\nIt is still in the notes box of that run.`);
}
// The page was left while a note was on its way. If it did not arrive, it goes back into the notes box.
async function checkNotes() {
  for (const session of [S.session, ...Object.keys(S.kept)]) {
    const text = session && recordOf(session).sending; if (!text) continue;
    const r = await api('readNotes', { session }).catch(() => null), k = recordOf(session);
    if (!r?.ok) continue;
    if (!r.notes.some(n => n.text === text)) k.note = [text, k.note].filter(Boolean).join('\n');
    k.sending = ''; save(); if (session === S.session) render();
  }
}
addEventListener('pagehide', () => { sendNote(true); });
async function doNotes(b) {
  if (!(S.note || '').trim()) return document.getElementById('nNotes').focus();
  await busy(b, 'Saving…', () => sendNote());
}
let EXPORT_FRAME = null;
// Stitch step: the button runs process-session --only stitch on this computer; progress and the result come from its log
async function doStitch(b, redo) {
  if (!S.session) return alert('Pick the session first.');
  await busy(b, 'Starting…', async () => {
    let r = await api('processStart', { session: S.session, only: 'stitch', redo: !!redo });
    if (r.otherHost && confirm(r.error + '\n\nStitch on this computer anyway?')) r = await api('processStart', { session: S.session, only: 'stitch', redo: !!redo, force: true });
    if (!r.ok && !r.otherHost) alert(r.error + fixText(r.error, 'alert'));
    await refresh(); render();
  });
}
function stitchHtml(Pr) {
  if (!S.session) return '';
  const mine = Pr && Pr.session === S.session && Pr.only === 'stitch';
  if (Pr && Pr.running && !mine) return `<div class="note">${Pr.only ? 'Stitching' : 'Processing'} ${esc(Pr.session)} is running on this computer; stitch this one when it is done.</div>`;
  if (!mine) return '<div class="note">Not stitched in this window yet. If you skip this step, Process stitches it too.</div>';
  const t = `${Math.floor(Pr.secs / 60)} min ${String(Pr.secs % 60).padStart(2, '0')} s`, tail = Pr.tail || '', lines = tail.split('\n'), last = lines.at(-1) || '';
  if (Pr.running) {
    const m = /stitching (\d+)%/.exec(last), pct = m ? +m[1] : null;
    const what = m ? `Stitching… ${pct}%` : /decodes…\s*$|stitched in [\d.]+ min/.test(last) ? 'Checking every frame of the stitched video decodes…' : /unzipping/.test(last) ? 'Unpacking the Insta360 SDK from Google Drive (first time on this computer, 1-2 min)…' : 'Finding the X5 video and the stitcher…';
    return `<div class="waiting spin">${what} · ${t}</div>${pct != null ? `<div class="bar"><div style="width:${pct}%"></div></div>` : ''}`;
  }
  const ok = lines.find(l => l.startsWith('STITCHED: '));
  if (Pr.exit === 0 && ok) return `<div class="verdict ok">Stitched and checked</div><div>${esc(ok.slice(10))}</div><div class="note">Next: Process (the next step). A frame of it is below.</div>`;
  const i = tail.lastIndexOf('ERROR: '), err = i >= 0 ? tail.slice(i + 7).trim() : Pr.exit == null ? 'Stopped before it finished (Stop pressed, or the wizard was closed).' : `The stitch stopped (exit code ${Pr.exit}). The last lines are under Details.`;
  const [head, ...more] = err.split('\n');
  return `<div class="verdict bad">Not stitched</div><div>${esc(head)}</div>${more.length ? `<pre class="out">${esc(more.join('\n'))}</pre>` : ''}${fixHtml(err, 'stitch')}`;
}
async function autoCheckExport() {     // after a good stitch: the same check as Check export, with a frame to look at
  await checkExport({ session: S.session });
}
async function checkExport(op) {
  const r = await api('checkExport', { session: op.session }); if (op.session === S.session) EXPORT_FRAME = r.frame || null;
  setOut('export', r.error || (r.ok ? 'Export OK' : 'Export not found or not OK yet'), r.ok ? 'ok' : 'bad', r.out || r.error, op);
}
async function doProcess(b, redo, anyway) {
  if (!S.session) return alert('Pick the session first.');
  const missing = checksState().issues, skipMissing = !!missing.length;     // the person saw the choice in missingHtml
  if (redo && skipMissing && !confirm('Files named in session.json are missing:\n• ' + missing.map(m => m.text).join('\n• ') + '\n\nProcess from scratch without them?')) return;
  const f = await api('checkFolders', { session: S.session });
  S.folderHtml = f.ok || (skipMissing && f.rows.every(r => r.ok || !r.need || r.unresolved)) ? '' : `<div class="warnbox"><b>Not everything is in the session yet:</b>${statusTable(f)}</div>`; save();
  const path = f.rows.find(r => r.name.startsWith('robot\\ path'));
  const otherPath = skipMissing && path?.unresolved && missing.some(m => /^(bag|poselog)$/.test(m.key) && m.without);
  if (!isMap() && path && !path.ok && !otherPath && !confirm('There is no on-board recording in this session, so the robot path would be wrong. Process anyway?')) return render();
  const miss = PRE && PRE.session === S.session && PRE.rows ? PRE.rows.filter(x => x.need && !x.ok && !/^Session files/.test(x.name)) : [];
  if (miss.length && !anyway && !confirm('This computer is not ready:\n• ' + miss.map(x => `${x.name}: ${x.detail}`).join('\n• ') + '\n\nProcess anyway?')) return render();
  let r = await api('processStart', { session: S.session, redo, skipMissing });
  if (r.otherHost && confirm(r.error + '\n\nProcess on this computer anyway?')) r = await api('processStart', { session: S.session, redo, skipMissing, force: true });
  if (!r.ok && !r.otherHost) alert(r.error + fixText(r.error, 'alert')); await refresh(); render();
}
// The button says what it is waiting for until it is done (team, feedback c498: "no proper loading" while Open
// 360 viewer waits): Open 360 viewer / Open site until the viewer answers with its link (findShare), the rest until
// the folder or report opens. The rest of the wizard keeps working meanwhile.
const OPENING = { viewer: 'Starting the 360 viewer…', site: 'Starting the site viewer…', report: 'Opening the report…', viewerFolder: 'Opening the folder…' };

async function openRes(what,btn) {
  if(!S.session)return alert('Pick a session first.')
  const open=async()=>{
    const result=await api('openResult',{session:S.session,what})
    if(!result.ok)throw new Error(result.error)
    if(result.url)location.assign(result.url)
  }
  if(btn)return busy(btn,OPENING[what]||'Opening…',open)
  open().catch(e=>alert(e.message))
}
async function doExport(b) { if (!S.session) return alert('Pick the session first.'); await busy(b, 'Checking… (up to a minute)', checkExport); }
async function doBag(b, action, box) {
  if (action === 'bagStart' && !S.session) return alert('Pick the session first.');
  if (action === 'bagStop' && !toRecording()) return;
  await busy(b, 'Talking to the robot… (up to 30 s)', async (op) => {
    const r = await api(action, { session: S.session });
    const first = (r.out || r.error || '').split('\n').find(l => l.trim()) || '';
    const good = action === 'bagStatus' ? r.running : r.ok;
    if (action === 'bagStart' && r.ok) startedRec(op.session);
    if (action === 'bagStop' && r.ok) S.rec = null;
    setOut(box, r.error ? r.error : first.startsWith('ssh:') ? 'Robot not reachable: is the laptop on the robot Wi-Fi?' : first, good ? 'ok' : 'bad', r.out || r.error, op);
  }, { box, readOnly: action === 'bagStatus' });
}
// One button for everything: pose recording + robot front/rear cameras + X5 (the X5 part over Bluetooth, or a Wi-Fi hop if that fails).
const startedRec = session => { S.rec = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }); S.recFor = session; };
async function doRun(b, action, box) {
  if (!S.session) return alert('Pick the session first.');
  if (action === 'runStop' && !toRecording()) return;
  const p = P();
  if (action === 'runStart') {
    const warn = [], day = t => new Date(t).toLocaleDateString('en-CA'), sess = (ST.sessions || []).find(x => x.name === S.session);
    if (runDiffers()) warn.push(`Step 1 shows ${typedRun().label}, but this records into the open session ${S.session} (${p.label}).`);
    if (sess && day(sess.created) !== day(Date.now())) warn.push(`The session ${S.session} was made on ${day(sess.created)}, not today.`);
    const rd = S.outputs.ready, mins = rd && rd.at ? Math.round((Date.now() - rd.at) / 60000) : null;
    if (!rd) warn.push('The robot has not been checked (Check robot).');
    else if (rd.cls !== 'ok') warn.push(`The robot check did not pass: ${rd.verdict}`);
    else if (mins == null || mins > 30) warn.push(`The robot was last checked ${mins == null ? 'a while' : mins + ' min'} ago.`);
    const X = ST.x5;
    if (X && X.ok === false) warn.push('The X5 was not reached at its last check.');
    if (X && Number.isFinite(X.battery) && X.battery < 0.25) warn.push(`The X5 battery is at ${Math.round(X.battery * 100)}%.`);
    if (warn.length && !confirm('Before starting:\n• ' + warn.join('\n• ') + '\n\nStart all recording anyway?')) return;
  }
  await busy(b, action === 'runStatus' ? 'Asking the robot and the X5… (about 15 s)' : 'Talking to the robot and the X5… (up to a minute)', async (op) => {
    const r = await api(action, { session: S.session });
    let head;
    if (r.error) head = r.error;
    else if (r.lowSpace) head = 'Not enough space on the robot: nothing started (details below)';
    else if (r.unreachable) head = action === 'runStop' ? 'Robot not reachable yet: nothing stopped, everything is still recording' : 'Robot not reachable: nothing started. Join the robot Wi-Fi first';
    else if (action === 'runStatus' && r.reachable === false) head = 'Robot not reachable: is the laptop on the robot Wi-Fi?';
    else if (action === 'runStatus') { const g = r.running || {}; head = `${isMap() ? '' : `path ${g.bag ? 'recording' : 'off'} · `}front ${g.front ? 'recording' : 'off'} · rear ${g.rear ? 'recording' : 'off'} · X5 ${g.x5 ? 'recording' : g.x5 === false ? 'off' : 'not reached'}${r.space?.freeMB != null ? ` · robot ${r.space.text}` : ''}`; }
    else { const p = r.parts || {}, n = { bag: 'path', cams: 'robot cameras', x5: 'X5' }, bad = Object.keys(p).filter(k => !p[k]).map(k => n[k]);
      head = r.ok ? (action === 'runStart' ? 'All recording' : 'All stopped')
        : action === 'runStart' && (p.bag || isMap()) && p.cams && p.x5 === false ? 'The robot is recording, but the X5 did NOT start: press its record button, or Start on the X5 row below'
        : `Failed: ${bad.join(', ')} (details below; use "One part at a time")`; }
    if (action === 'runStart' && (r.parts?.bag || (isMap() && r.parts?.cams))) { startedRec(op.session); const map = recordOf(op.session).mapName; if (p.onboard && map && p.site && p.floor) S.floorMaps[`${p.site}/${p.floor}`] = map; }
    if (action === 'runStop' && (r.parts?.bag || (isMap() && r.parts?.cams))) S.rec = null;
    if (action === 'runStatus' && allOff(r)) S.rec = null;      // stopped from another laptop
    const good = action === 'runStatus' ? !!(r.running && (r.running.bag || isMap()) && r.running.front && r.running.rear && r.running.x5 !== false) : r.ok;
    setOut(box, head, good ? 'ok' : 'bad', r.out || r.error, op);
  }, { box, readOnly: action === 'runStatus' });
}
// Check files (step 5): every file processing needs, opened and checked; a "Try this" under each problem
const HOW_PROCESS = 'Process lines the stitched 360 video up with the robot\'s path (from the robot\'s turns, so the clocks don\'t matter), ' +
  'then lines up the front and rear camera videos, works out where the camera sits on the robot by matching the video to the lidar map, ' +
  'makes the stills and previews, packs the point cloud (and the LAS file), and builds the 360 viewer and the QA report in the session folder. ' +
  'It stitches the 360 video first if the Stitch step was skipped. Each stage and how the video lined up show below while it runs.<br><br>' +
  'Any laptop or PC with this code, ffmpeg and Google Drive can process: open this wizard there (<code>Robot360.cmd</code> in the Robot360 folder; ' +
  '<b>Update &amp; restart</b> at the top gets the latest code) and pick the session. Its files and this computer are checked by themselves; ' +
  'when the checks pass, press <b>Process</b> (15-25 min; it can run unattended). When it is done, open the viewer from here.';
// Checks on the Process step (team): picking a session runs both by themselves (every file of the session opened
// and checked, and this computer: ffmpeg, space, stitcher, code), shown as one list; Process waits until they pass.
let FILES = null, PRE = null;
function checksState() {
  const f = FILES && FILES.session === S.session ? FILES : null, p = PRE && PRE.session === S.session ? PRE : null;
  const fDone = !!(f && !f.busy), pDone = !!(p && p.rows);
  // one list: the file check covers the session files, this computer's check says whether the 360 video can be stitched here
  const fRows = fDone && !f.error ? f.rows.filter(r => r.name !== 'Stitched 360 video') : [];
  const pRows = pDone ? p.rows.filter(r => !/^Session files/.test(r.name)) : [];
  const fOk = fDone && !f.error && fRows.every(r => r.ok || !r.need), pOk = pDone && pRows.every(r => r.ok || !r.need);
  // typed files that are not there: Process waits for a choice. ready = nothing else is in the way
  const issues = (fDone && !f.error && f.issues) || [];
  return { f, p, fRows, pRows, issues, busy: !!(f && f.busy) || !!(p && !p.rows), done: fDone && pDone, ready: fOk && pOk, pass: fOk && pOk && !issues.length };
}
function checksHtml(c) {
  if (!c.f && !c.p) return '<div class="note">Checks start by themselves…</div>';
  const row = (x, group) => `<tr><td class="mk ${x.ok ? 'yes' : x.need ? 'no' : x.warn ? 'warn' : 'opt'}">${x.ok ? '✓' : x.need ? '✗' : x.warn ? '!' : '–'}</td><td><b>${esc(x.name)}</b>${x.need || x.warn ? '' : ' <span class="note">(optional)</span>'}</td><td class="note">${esc(x.detail)}${x.action === 'workdir' ? ' <a href="#" onclick="setWorkDir();return false" title="Where Process makes its big temp files on this computer: pick a drive with room, e.g. D:">Change temp folder</a>' : ''}</td></tr>`
    + (x.ok || !(x.need || x.warn) || group !== 'files' ? '' : `<tr><td></td><td colspan="2">${fixHtml(x.name + ': ' + x.detail, group)}</td></tr>`);
  let rows = '', head;
  if (c.f && c.f.busy) rows += '<tr><td class="mk opt">…</td><td colspan="2" class="note">Checking every file of the session… (opens each video and decodes its end; about a minute for a long run)</td></tr>';
  else if (c.f && c.f.error) rows += `<tr><td class="mk no">✗</td><td colspan="2">${esc(c.f.error)}${fixHtml(c.f.error, 'files')}</td></tr>`;
  else if (c.f) rows += c.fRows.map(x => row(x, 'files')).join('');
  if (c.p && !c.p.rows) rows += '<tr><td class="mk opt">…</td><td colspan="2" class="note">Checking this computer… (ffmpeg, free space, Google Drive, stitcher, code: about 10 s)</td></tr>';
  else if (c.p) rows += c.pRows.map(x => row(x, 'computer')).join('');
  // Re-check is a small link beside the verdict (team): Process and Process from scratch are the only buttons
  const again = ' <a href="#" class="recheck" onclick="runChecks(true);return false" title="Run the checks again, e.g. after freeing space or once Google Drive has synced">Re-check</a>';
  head = c.busy ? '<div class="waiting spin">Checking…</div>' : c.pass && c.fRows.some(r => r.warn) ? `<div class="verdict warn">You can process this, but look at the line marked ! first${again}</div>`
    : c.pass ? `<div class="verdict ok">Ready to process: the session's files are whole and this computer is ready${again}</div>`
    : c.ready ? `<div class="verdict warn">Your choice is needed${again}</div>`
    : `<div class="verdict bad">Not ready yet: fix what is marked ✗, then Re-check${again}</div>`;
  return head + (c.busy ? '' : missingHtml(c)) + '<table class="st">' + rows + '</table>';
}
// The files named in session.json that are not there, and what Process does without them (as Collect asks)
function missingHtml({ issues, ready }) {
  const running = ST.processing?.running;
  if (!issues.length) return '';
  const them = issues.length > 1 ? 'them' : 'it';
  const lost = issues.filter(m => !m.without).map(m => m.key);
  const instead = [...new Set(issues.map(m => m.without).filter(Boolean))];
  return `<div class="warnbox">${issues.map(m => esc(m.text)).join('<br>')}<br>Put the file back or correct its path in session.json, then check again.
    ${lost.length ? `<br>Process needs this file, and there is no other one in the session: ${esc(lost.join(', '))}. Take its line out of session.json if Collect should copy it again.` : `<br>${ready ? 'You' : 'Once what is marked ✗ is fixed, you'} can also go on without ${them}. Process then ${esc(instead.join(', and '))}.`}
    <div class="row"><button class="b" onclick="runChecks(true)">Check again</button>${ready ? `<button class="b primary" onclick="doProcess(this,false)" ${running ? 'disabled title="Processing is running"' : ''}>Process without ${them}</button>` : ''}</div></div>`;
}
async function runChecks(again) {
  const sess = S.session; if (!sess) return;
  const c = checksState(); if (c.busy || (c.done && !again)) return;
  FILES = { session: sess, busy: true }; PRE = { session: sess }; render();
  const files = api('checkFiles', { session: sess }).then(r => { FILES = r.error ? { session: sess, error: r.error } : { ...r, session: sess }; })
    .catch(e => { FILES = { session: sess, error: e.message }; });
  const pre = api('preflight', { session: sess }).then(r => { PRE = { ...r, session: sess }; })
    .catch(e => { PRE = { session: sess, rows: [{ name: 'This computer', ok: false, need: true, detail: e.message }] }; });
  files.then(() => { if (S.session === sess && (cur() || {}).kind === 'process') render(); });
  pre.then(() => { if (S.session === sess && (cur() || {}).kind === 'process') render(); });
  await Promise.all([files, pre]);
}
// Process's temp folder on this computer (feedback 9 Dec: C: was nearly full, D: had room). Saved per computer.
async function setWorkDir() {
  const p = prompt('Folder for Process\'s big temp files, on a drive of this computer with room (not in Google Drive), for example D:\\Robot360_temp\n\nLeave it empty to use Windows\' temp folder (on C:) again.', 'D:\\Robot360_temp');
  if (p === null) return; const r = await api('setWorkDir', { path: p }); alert(r.ok ? r.out : r.error);
  if (r.ok) runChecks(true);
}
// Start today fresh: list everything of today's runs (Drive, robot, X5 card), tick, delete after one confirm
let FRESH = null;
function freshHtml() {
  const F = FRESH || {}, L = F.list, mb = b => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
  let h = '<div class="note">Deletes today\'s runs so the next run starts clean: today\'s sessions (' + esc(ST.dataPlace) + '), the robot\'s path recordings and camera files from today, and today\'s clips on the X5 card. Never maps in the library, older runs, code or settings. Nothing is deleted before a verified copy exists: a card clip or robot file only when a session that stays holds the same file (same size; robot files also the same MD5), and a session only when all its recordings are still on the X5 card and the robot and no notes, map or other files in it would be lost. If both copies are ticked, the card or robot copy is kept. Listing the X5 card takes the laptop off the robot Wi-Fi for about half a minute.</div>' +
    '<div class="row"><button class="b" onclick="freshList(this)">List today\'s files</button></div>';
  if (F.busy) h += '<div class="waiting spin">' + esc(F.busy) + '</div>';
  if (L) {
    h += (L.notes || []).map(n => '<div class="warnbox">' + esc(n) + '</div>' + (/Host key/.test(n) ? fixHtml(n, 'fresh') : '')).join('');
    if (!L.items.length) h += '<div class="verdict ok">Nothing from today (' + esc(L.day) + ') found.</div>';
    else h += '<table class="st">' + L.items.map((i, k) => '<tr><td><input type="checkbox" class="frTick" data-k="' + k + '"' + (i.copy && i.copy.ok && !unsaved(i) ? ' checked' : '') + '></td><td>' + esc(i.where) + '</td><td>' + esc(i.name) + (i.detail ? ' <span class="note">(' + esc(i.detail) + ')</span>' : '') +
      '<br><span class="note">' + esc(unsaved(i) ? 'Kept: a note for this run is not saved yet' : freshCopy(i.copy || {})) + '</span></td><td>' + mb(i.size) + '</td></tr>').join('') + '</table>' +
      '<div class="row"><button class="b danger" onclick="freshDelete(this)">Delete the ticked files</button></div>';
  }
  if (F.result) h += '<div class="verdict ' + (F.result.ok ? 'ok' : 'bad') + '">' + (F.result.ok ? 'Deleted' : 'Not everything was deleted') + '</div><pre class="out">' + esc(F.result.out || F.result.error || '') + '</pre>';
  return '<details ' + (S.freshOpen ? 'open' : '') + ' ontoggle="S.freshOpen = this.open; save()"><summary class="note">Start today fresh (delete today\'s runs)</summary>' + h + '</details>';
}
// a note the server does not have (yet)
const unsaved = i => { const k = i.name === S.session ? S : S.kept[i.name]; return i.id.startsWith('session:') && !!(k?.note || k?.sending); };
// what was really checked for one line of the list
function freshCopy(c) {
  if (c.ok && c.copy) return 'copy: ' + c.copy;
  const has = [[c.count, 'recording'], [c.maps, 'map']].filter(([n]) => n).map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`).join(' and ');
  if (c.ok) return has ? `Checked: ${has}. Other copies: ${c.places.join(', ')}` : 'No recordings, notes or maps in it';
  const why = c.why || 'not checked';
  return c.state === 'unchecked' ? why[0].toUpperCase() + why.slice(1) : (c.state ? 'Kept: ' : 'Kept, no verified copy: ') + why;
}
async function freshList(b) {
  FRESH = { busy: 'Listing… (' + ST.dataPlace + ', then the robot, then the X5 card: up to a minute)' }; render();
  try { FRESH = { list: await api('freshList', {}) }; } catch (e) { FRESH = { result: { ok: false, error: e.message } }; }
  render();
}
async function freshDelete(b) {
  const L = FRESH && FRESH.list; if (!L) return;
  const ticks = [...document.querySelectorAll('.frTick')].filter(c => c.checked).map(c => L.items[Number(c.dataset.k)]), pick = ticks.filter(i => !unsaved(i));
  const noted = ticks.filter(unsaved).map(i => `NOT deleted: session ${i.name} has a note that is not saved yet`);
  if (!pick.length) return alert(noted.join('\n') || 'Nothing ticked.');
  const where = [...new Set(pick.map(i => i.where))].join(', '), size = pick.reduce((s, i) => s + i.size, 0);
  const ticked = new Set(pick.map(i => i.name)), isSession = i => i.id.startsWith('session:'), both = pick.filter(i => !isSession(i) && i.copyIn && ticked.has(i.copyIn));
  const noTrash = [...new Set(pick.map(i => i.where).filter(w => w !== 'Google Drive'))].map(w => ({ Robot: 'the robot', 'X5 card': 'the X5 card', 'Shared folder': 'the shared folder', 'This PC': 'this PC' })[w] || w);
  if (!confirm('Delete ' + pick.length + ' item(s), ' + (size / 1e9).toFixed(2) + ' GB, from: ' + where + '?\n\nEach file is checked against its copy again first; anything without a verified copy is kept.' +
    (both.length ? '\n\n' + both.length + ' card or robot file(s) are kept because their session is ticked too.' : '') +
    (noTrash.length ? '\n\nThere is no trash on ' + noTrash.join(' or ') + ': this cannot be undone.' : '') +
    (pick.some(i => i.where === 'Google Drive') ? '\n\nGoogle Drive keeps deleted files in its trash for 30 days.' : ''))) return;
  await busy(b, 'Deleting… (up to a minute)', async () => {
    const r = await api('freshDelete', { ids: pick.map(i => i.id) });
    FRESH = { result: noted.length ? { ok: false, out: [r.out || r.error, ...noted].join('\n') } : r };
    // the wizard forgets today's runs too: no session picked, results and ticks cleared on both tabs
    const gone = new Set([...String(r.out || '').matchAll(/^deleted: session (\S+)/gm)].map(m => m[1]));
    for (const t of Object.values(S.tabs || {})) if (t && gone.has(t.session)) t.session = null;
    if (!S.session || gone.has(S.session)) useSession(null);
    for (const n of gone) { delete S.kept[n]; forgetCollect(n); }
    if (gone.has(S.recFor)) S.rec = null;
    NOTES.session = null; save(); await refresh(); render();
  });
}
// One part at a time: Start / Stop / Is it recording? for each part. only = some parts, shown open (the mapping steps use the X5 row).
function partsHtml(only, noPath) {
  const rows = [
    ['bag', 'Robot path recording', "doBag(this,'bagStart','bag')", "doBag(this,'bagStop','bag')", "doBag(this,'bagStatus','bag')"],
    ['cams', 'Robot front and rear cameras', "doCams(this,'camsStart','cams')", "doCams(this,'camsStop','cams')", "doCams(this,'camsStatus','cams')"],
    ['x5start', 'X5 (Bluetooth; its Wi-Fi if that fails)', "doX5(this,'start')", "doX5(this,'stop')", "doX5(this,'status')"],
  ].filter(r => (!only || only.some(k => r[0].startsWith(k))) && !(noPath && r[0] === 'bag'));
  const table = `<table class="parts">${rows.map(([, name, a, b, c]) => `<tr><td>${name}</td><td><button class="b" onclick="${a}">Start</button></td><td><button class="b stop" onclick="${b}">Stop</button></td><td><button class="b" onclick="${c}">Is it recording?</button></td></tr>`).join('')}</table>${rows.map(r => outBox(r[0])).join('')}`;
  return only ? table : `<details ${S.partsOpen ? 'open' : ''} ontoggle="S.partsOpen = this.open; save()"><summary class="note">One part at a time (if a part failed)</summary>${table}</details>`;
}
async function x5PillCheck(el) {
  if (el.dataset.busy) return; el.dataset.busy = '1'; el.textContent = 'Checking the X5…'; el.className = 'pill';
  try { await api('x5', { op: 'status', session: S.session }); } finally { delete el.dataset.busy; await refresh(); }
}
async function doCams(b, action, box) {
  if (!S.session) return alert('Pick the session first.');
  if (action === 'camsStop' && !toRecording()) return;
  await busy(b, 'Talking to the robot… (up to 30 s)', async (op) => {
    const r = await api(action, { session: S.session }), g = r.running || {};
    const head = r.error || (action === 'camsStatus' && !r.ok ? 'The robot did not answer: details below' : action === 'camsStatus' ? `front ${g.front ? 'recording' : 'off'} · rear ${g.rear ? 'recording' : 'off'}`
      : r.ok ? (action === 'camsStart' ? 'Front and rear recording on the robot' : 'Front and rear stopped') : 'Failed: details below');
    setOut(box, head, (action === 'camsStatus' ? g.front && g.rear : r.ok) ? 'ok' : 'bad', r.out || r.error, op);
  }, { box, readOnly: action === 'camsStatus' });
}
async function doX5(b, op, box = 'x5start') {
  if (op === 'stop' && !toRecording()) return;
  await busy(b, 'Talking to the X5… (seconds over Bluetooth, up to a minute over its Wi-Fi)', async (job) => {
    const r = await api('x5', { op, session: S.session });
    // warn: the X5 answered over Bluetooth but its Wi-Fi was not reached, so battery and card are unknown (amber, f2f0)
    setOut(box, r.ok ? (r.out || '').split('\n')[0] : r.error, r.ok ? (r.warn ? 'warn' : 'ok') : 'bad', r.out || r.error, job);
  }, { box, readOnly: op === 'check' || op === 'status' });
}
// the result boxes each step shows (Clear the results on this page)
const BOXES = { run: ['ready', 'x5ready', 'loadmap', 'run', 'bag', 'cams', 'x5start', 'discard'], maprun: ['ready'], mapsave: ['mapsave', 'align'], stitch: ['export'] };
function clearResults() { const id = (cur() || {}).id, boxes = BOXES[id] || [id]; dropRunning(boxes); for (const k of boxes) delete S.outputs[k]; save(); render(); }
const clearNoteHtml = () => CLEAR_NOTE ? `<div class="note">${esc(CLEAR_NOTE)}</div>` : '';
// Redo the whole run: the operator chooses delete or keep (set aside on the robot) each time; asked twice for delete.
async function discardRun(b, del) {
  if (!S.session) return alert('Pick the session first.');
  if (!toRecording()) return;
  const a = await api('runAttempt', { session: S.session }).catch(() => ({}));
  const list = [a.unsure ? '• what the robot recorded since this start (it did not answer, so the files are looked up)' : null, a.bagDir ? `• robot path recording: ${a.bagDir.split('/').pop()}` : null,
    a.camsT ? `• robot front and rear camera files started ${new Date(a.camsUtc).toLocaleTimeString('en-GB')} (robot clock)` : a.camsUnknown && !a.unsure ? '• robot front and rear camera files of this start, if it has any' : null,
    a.x5File ? `• X5 clip ${a.x5File}${del ? ' and its preview, on the card' : ' (stays on the card)'}` : a.x5Started ? `• the X5 clip started ${new Date(a.x5Started).toLocaleTimeString('en-GB')}${del ? ' and its preview, on the card' : ' (stays on the card)'}` : null].filter(Boolean);
  if (!confirm((del ? 'Stop all recording, then DELETE only this:\n' : 'Stop all recording, then set aside (in a "discarded" folder on the robot, not used) only this:\n') +
    (list.length ? list.join('\n') : '• nothing from this start is known, so it only stops recording') + (del ? '\n\nOther runs are not touched. This cannot be undone.' : ''))) return;
  const why = prompt('What went wrong? (optional, goes into notes.txt)', ''); if (why === null) return;
  await busy(b, 'Stopping everything… (up to a minute)', async (op) => {
    const r = await api('runDiscard', { session: op.session, del });
    const head = r.unreachable ? 'Robot not reachable yet: nothing stopped or discarded' : r.ok ? (del ? 'Attempt deleted' : 'Attempt set aside') + ' – start again from the start of the route' : 'Not done: see below';
    setOut('discard', head, r.ok ? 'ok' : 'bad', r.out || r.error, op);
    if (!r.ok) return;
    const t = new Date().toLocaleTimeString('en-GB');
    await api('saveNotes', { session: op.session, fields: { 'Run redone at': t, 'Reason': why, 'Interrupted attempt': del ? 'deleted' : 'set aside on the robot' } });
    S.rec = null; if (NOTES.session === op.session) NOTES.session = null;
    if (op.session !== S.session) return save();
    const list = steps(), i = Math.max(0, list.findIndex(s => s.id === 'run' || s.id === 'maprun'));
    for (const s of list.slice(i)) { delete S.checks[s.id]; for (const k of ['run', 'bag', 'cams', 'x5start']) delete S.outputs[k]; }
    save(); alert(`${del ? 'Deleted' : 'Set aside'}. ${isMap() ? 'Stop mapping if it still runs, bring the robot back to where mapping starts' : 'Robot back at the start of the route'}, then press Start all recording.`); go(i);
  });
}
async function openF(what, btn) {
  if (!S.session) return alert('Pick the session first.');
  const run = async () => { const r = await api('open', { session: S.session, what }); if (!r.ok) throw new Error(r.error); };
  if (btn) return busy(btn, 'Opening…', run);
  run().catch(e => alert(e.message));
}
function nextRun() {
  if (collectingNow() ? !leaveCollect('start another run') : !confirm(`Start another run? ${S.session || 'This run'} stays under Continue.`)) return;
  const { site, floor } = P();
  openSession(null); Object.assign(S, { step: 0, run: { site, floor } }); COL = null; PRE = null; save(); render();
}

refresh().then(() => { checkSelection(); render(); checkNotes(); });
// Update & restart: git pull on the server, the server starts again, this page reloads and says what changed
async function restartWizard(el) {
  if (el.dataset.busy) return;
  if (!confirm('Get the latest code (git pull) and restart the wizard? It takes about 5 s. Recordings on the robot and the X5 are not touched.')) return;
  const label = el.textContent; el.dataset.busy = '1'; el.textContent = 'Updating…'; el.classList.add('spin');
  const undo = () => { delete el.dataset.busy; el.textContent = label; el.classList.remove('spin'); };
  await sendNote();
  let r; try { r = await api('restart'); } catch (e) { r = { ok: false, error: 'The wizard window is not answering: ' + e.message }; }
  if (!r.ok) { undo(); return alert(r.error + fixText(r.error, 'alert')); }
  el.textContent = 'Restarting…';
  sessionStorage.setItem('restartNote', r.out); sessionStorage.setItem('restartFrom', r.from || '');
  await new Promise(res => setTimeout(res, 1500));
  for (let i = 0; i < 40; i++) {
    try { const s = await fetch('/api/capture/status', { method: 'POST', headers:{'X-Robot360-Action':'capture'}, body: '{}' }); if (s.ok) return location.reload(); } catch { }
    await new Promise(res => setTimeout(res, 500));
  }
  undo(); alert('Reopen Robot360.cmd to finish the restart.');
}
// Quit: the server stops (it refuses while recording, copying or stitching) and its minimised window closes
async function quitWizard(el) {
  if (el.dataset.busy) return;
  if (!confirm('Quit the capture wizard? Recordings on the robot and the X5 are not touched. Start it again with Robot360.cmd.')) return;
  el.dataset.busy = '1'; await sendNote();
  let r; try { r = await api('quit'); } catch (e) { r = { ok: false, error: 'The wizard is not answering (it may have stopped already): ' + e.message }; }
  delete el.dataset.busy;
  if (!r.ok) return alert(r.error + fixText(r.error, 'alert'));
  const last = setTimeout(() => { }); for (let i = 0; i <= last; i++) { clearInterval(i); clearTimeout(i); }   // no more polling of a stopped server
  document.body.innerHTML = '<main style="display:block;max-width:560px;margin:80px auto;font:15px/1.5 system-ui,sans-serif">'
    + '<h2 style="margin:0 0 8px">The capture wizard has stopped.</h2>'
    + '<p>You can close this tab. To start it again, double-click <b>Robot360.cmd</b>.</p></main>';
}
// Release notes allow inline emphasis and code. Escape every literal, including paths inside backticks.
function newsText(text) {
  return esc(text).replace(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g,
    (_, code, bold, italic) => code ? `<code>${code}</code>` : bold ? `<strong>${bold}</strong>` : `<em>${italic}</em>`);
}
// The restart banner only shows new release notes. Keep the original viewer's history in the full list.
(async () => {
  const n = sessionStorage.getItem('restartNote'); if (!n) return;
  const from = sessionStorage.getItem('restartFrom'); sessionStorage.removeItem('restartNote'); sessionStorage.removeItem('restartFrom');
  const w = await api('whatsNew', { since: from || '' }).catch(() => null), fresh = w && w.ok && /^Updated/.test(n) ? w.fresh || [] : [];
  const d = document.createElement('div'); d.className = 'restarted'; d.id = 'restartBox';
  d.innerHTML = '<b>Wizard restarted.</b> ' + esc(n) + ' <a href="#" onclick="this.parentNode.remove();return false">close</a>'
    + (fresh.length ? `<div style="margin-top:8px"><b>What's new</b></div><ul class="news">${fresh.map(x => `<li>${newsText(x.text)}</li>`).join('')}</ul>
      <div class="note"><a href="#" onclick="showNews();return false">All changes</a></div>` : '');
  document.body.appendChild(d); if (!fresh.length) setTimeout(() => d.remove(), 20000);
})();
async function showNews() {
  const w = await api('whatsNew', {}).catch(e => ({ ok: false, error: e.message }));
  document.getElementById('newsBox')?.remove();
  const box = document.createElement('div'); box.className = 'newsbox'; box.id = 'newsBox';
  const byDay = (items, format = newsText) => {
    const days = new Map();
    for (const {date, text} of items || []) {
      if (!days.has(date)) days.set(date, []);
      days.get(date).push(text);
    }
    return [...days].map(([date, lines]) => `<h3>${esc(date)}</h3><ul>${lines.map(t => `<li>${format(t)}</li>`).join('')}</ul>`).join('');
  };
  const archive = w.archive?.length ? `<h2>Original version</h2><p class="note">These changes and setup instructions apply to the earlier installation.</p>${byDay(w.archive)}` : '';
  const commits = w.commits?.length ? `<details><summary>Recent Git commits</summary>${byDay(w.commits, esc)}</details>` : '';
  box.innerHTML = `<div><div style="display:flex;align-items:center"><h2 style="margin:0;flex:1">What's new</h2><button class="b" onclick="document.getElementById('newsBox').remove()">Close</button></div>
    ${w.ok ? byDay(w.items) + commits + archive : `<p class="note">${esc(w.error || 'Could not read the list.')}</p>`}</div>`;
  box.onclick = ev => { if (ev.target === box) box.remove(); };
  document.body.appendChild(box);
}
addEventListener('keydown', ev => { if (ev.key === 'Escape') document.getElementById('newsBox')?.remove(); });
// Feedback (feedback.js): which step and session
window.feedbackContext = () => { const c = cur() || {}; return { step: S.step + 1, stepId: c.id, stepTitle: val(c.title), tab: S.tab || 'run', session: S.session || null, where: `wizard step ${S.step + 1}: ${val(c.title) || ''}${S.session ? ' · ' + S.session : ''}` }; };
