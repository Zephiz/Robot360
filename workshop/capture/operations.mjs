import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, appendFileSync, statfsSync, unlinkSync, rmSync } from 'node:fs';
import { join, dirname, basename, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { SESSIONS, DATA_ROOT, SITES, MAPS as MAPLIB, DATA_SOURCE, DATA_CANDIDATES, HOME, workDir, partDir, saveLocalSettings, driveOf, onDriveStream } from '../lib/paths.mjs';
import { spacePlan } from '../lib/space.mjs';
import { createMapping, loadRobotMap, MAPS } from './mapping.mjs';
import { saveMap, useMap, listLibrary, acceptAlign, readFloor, floorDir } from '../lib/maplib.mjs';
import { findStitcher } from '../lib/stitch.mjs';
import { toolsOf, x5Conf, robotConf, robotConfMissing } from '../lib/setup.mjs';
import { sqliteSupport } from '../lib/bag.mjs';
import net from 'node:net';
import { startNavLog, navText, summarise as navSummary } from '../lib/navlog.mjs';
import { robotPrintScript, parseRobotPrints, x5Copy, robotCopy, sessionCopy, sessionNeeds } from '../lib/freshguard.mjs';
// Robot and X5 connections (capture/devices.mjs); R360_OFFLINE=1 switches them off (tests, review-only PCs)
const device = process.env.R360_OFFLINE !== '1' ? await import(new URL('./devices.mjs', import.meta.url).href) : null
const unavailable = async () => {throw new Error('Device access is off on this PC (R360_OFFLINE=1).')}
const { robotHost, robotProtocolHost, robotLogin, withX5, wlanSsid, LOCK, ble, cams, ssh } = device || {robotHost:()=>null,robotProtocolHost:()=>null,robotLogin:()=>null,ssh:unavailable,withX5:unavailable,wlanSsid:async()=>null,LOCK:'',ble:{op:unavailable,wifiOn:async()=>({ok:false,skipped:true}),hold:async()=>({ok:false})},cams:{}}
const hostOf = () => robotHost() || null;
const protocolHostOf = () => robotProtocolHost() || null;
const HERE = dirname(fileURLToPath(import.meta.url));
const PIPE = resolve(HERE, '..');
const mappingControl = createMapping({ connect: () => device.mappingConnection() });
export const mappingBusy = () => mappingControl.active() || mappingControl.status().pending;
export const SAFE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
// ---------- helpers ----------
function run(cmd, args, { cwd = undefined, env = undefined, timeoutMs = 120000, input = undefined, verbatim = false } = {}) {
  return new Promise(res => {
    let out = '', done = false;
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: !!verbatim });
    const t = setTimeout(() => { if (!done) { out += `\n[stopped after ${timeoutMs / 1000} s]`; p.kill(); } }, timeoutMs);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('error', e => { out += `\n${e.message}`; });
    p.on('close', code => { done = true; clearTimeout(t); res({ code, out }); });
    if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  });
}
// ---------- connection watch ----------
// The robot carries its own Wi-Fi, so the laptop loses it as soon as the robot walks off on its route. That is
// expected: the pose recording and both robot cameras run on the robot, the X5 records on its card, and none of them
// needs the laptop. This watch only tells the page whether the robot answers right now (a 2.5 s TCP connect to its SSH
// port, no login), and while a run is recording it puts the laptop back on the robot Wi-Fi when Windows has moved it
// to another network and the robot Wi-Fi is in range again. It never touches the Wi-Fi during an X5 hop (lock file).
const reach = (host = hostOf(), port = 22, ms = 2500) => new Promise(res => {
  if (!device || !host) return res(false); const s = net.connect({ host, port }); const done = ok => { s.destroy(); res(ok); };
  s.setTimeout(ms, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false));
});
const CONN = { robot: null, ssid: null, hop: false, since: Date.now(), lastSeen: null, checked: null, robotSsid: null, recording: null, rejoin: null };
let connBusy = false, lastRejoin = 0;
async function connPass() {
  if (connBusy) return; connBusy = true;
  try {
    CONN.hop = existsSync(LOCK);
    if (!CONN.hop) {
      CONN.ssid = await wlanSsid();
      const ok = await reach();
      if (ok !== CONN.robot) CONN.since = Date.now();
      CONN.robot = ok; if (ok) CONN.lastSeen = Date.now();
      if (ok && CONN.ssid) CONN.robotSsid = CONN.ssid;
      // back in range but Windows joined another network meanwhile: rejoin the robot Wi-Fi (at most every 20 s)
      if (!ok && CONN.recording && CONN.robotSsid && CONN.ssid !== CONN.robotSsid && Date.now() - lastRejoin > 20000) {
        lastRejoin = Date.now();
        const seen = (await run('netsh', ['wlan', 'show', 'networks'], { timeoutMs: 15000 })).out.includes(CONN.robotSsid);
        if (seen && !existsSync(LOCK)) {
          await run('netsh', ['wlan', 'connect', `name="${CONN.robotSsid}"`, `ssid="${CONN.robotSsid}"`, 'interface="Wi-Fi"'], { verbatim: true, timeoutMs: 15000 });
          CONN.rejoin = `${new Date().toLocaleTimeString('en-GB')}: asked Windows to rejoin ${CONN.robotSsid}`;
        }
      }
    }
    CONN.checked = Date.now();
  } catch (e) { CONN.error = e.message; }
  connBusy = false;
}
let watch; export function watchDevices(){if(device && !watch){watch=setInterval(connPass, 5000);watch.unref();connPass()}}

// Last X5 contact, for the top bar: the result of the last X5 command (any button, Start/Stop all, Copy), not a live
// check. Bluetooth first (lib/x5ble.mjs: no Wi-Fi hop, the laptop stays on the robot Wi-Fi); the Wi-Fi hop is the fallback
// and the way files download. Every X5 hop goes through withX5s.
const X5S = { ok: null, at: null, battery: null, recording: null, err: null, via: null };
// X5 over Bluetooth: status | start | stop. Returns the helper's answer; not ok = the caller falls back to the Wi-Fi hop.
async function bleX5(op) {
  const r = await ble.op(op);
  if (r.ok) {
    Object.assign(X5S, { ok: true, at: Date.now(), err: null, via: 'Bluetooth' });
    if (Number.isFinite(r.battery)) X5S.battery = r.battery / 100;
    if (r.recording === false) X5S.recording = null; else if (r.recording && !X5S.recording) X5S.recording = Date.now();
  }
  return r;
}
// is Bluetooth control set up on this computer (Python + bleak)? Checked once at start; step 1 shows the setup if not
const BLE_SETUP = device ? ble.available() : {ok:false,why:'Device support is not configured on this PC.'};

const bleNote = r => r.unavailable ? `(Bluetooth not set up on this computer: ${r.error})` : `Bluetooth: ${r.error}. Trying the X5 Wi-Fi instead.`;
async function withX5s(fn, opts = {}) {
  const { onStage, ble: bleImpl = ble, withX5: wifiImpl = withX5, hotspotWaitMs = 8000, ...wifiOpts } = opts;
  const stage = (s) => { try { onStage?.(s); } catch { } };
  // the X5 hotspot switches itself off ~2 min after the last Bluetooth session: switch it on first and hold the link for
  // the whole hop (a download takes minutes), then let it go
  stage('Waking X5 Wi-Fi over Bluetooth…');
  const b = await bleImpl.wifiOn();
  if (b.ok) {
    stage('Waiting for X5 hotspot…');
    await new Promise(r => setTimeout(r, hotspotWaitMs));      // the hotspot takes a few seconds to appear
  }
  stage('Joining X5 Wi-Fi…');
  try {
    const r = await wifiImpl(async (osc) => { const out = await fn(osc); try { const st = await osc.state(); if (Number.isFinite(st.state?.batteryLevel)) X5S.battery = st.state.batteryLevel; } catch { } return out; }, { ...wifiOpts, onStage: stage });
    Object.assign(X5S, { ok: true, at: Date.now(), err: null, via: 'Wi-Fi' }); if (b.ok) r.log.unshift(b.out); return r;
  } catch (e) {
    if (!/busy with another X5 command/.test(e.message)) Object.assign(X5S, { ok: false, at: Date.now(), err: e.message });
    if (b.ok) e.message += ' (X5 Wi-Fi was switched on over Bluetooth first)';
    throw e;
  } finally { if (b.ok) bleImpl.hold(0); }
}

// Free space on the robot where a run is recorded (~/robot360_cams and ~/robot360_bags; the smaller of the two).
// About 20 MB per minute: front camera ~13, rear ~5.5 (7 Dec camera test), pose recording ~1 (7 Dec run: 5.4 MB).
const MB_PER_MIN = 20, MIN_FREE_MB = 1024;
async function robotSpace() {
  const r = await ssh(`mkdir -p ~/robot360_cams ~/robot360_bags; df -Pk ~/robot360_cams ~/robot360_bags | tail -n +2 | awk '{print $4}' | sort -n | head -1`, 30000);
  const kb = Number((r.out.trim().split(/\r?\n/).pop() || '').trim());
  if (r.code !== 0 || !Number.isFinite(kb) || !kb) return { freeMB: null, text: `free space unknown (${r.out.trim().split(/\r?\n/).pop() || 'no answer'})` };
  const freeMB = Math.round(kb / 1024);
  return { freeMB, text: `${(freeMB / 1024).toFixed(1)} GB free, room for about ${Math.floor(freeMB / MB_PER_MIN)} min of recording` };
}

const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

// X5 over its own Wi-Fi (OSC): lib/x5wifi.mjs hops the laptop Wi-Fi to the camera and back, one hop at a time.
const localStamp = () => new Date().toLocaleString('en-GB', { hour12: false });

function sessionDir(name) {
  if (typeof name!=='string' || !name || !SAFE_NAME.test(name) || name.startsWith('.')) throw new Error('Pick a session first.');
  const d = join(SESSIONS, name);
  if (!existsSync(d)) throw new Error(`No such session: ${d}`);
  return d;
}

// A mapping run (route "<floor>-mapping", Map a floor tab) records no path (the map has its own) and makes a new map
const isMapping = dir => /-mapping$/.test((readJson(join(dir, 'session.json')) || {}).route || '');
const mapPrefix = dir => { const m = readJson(join(dir, 'session.json')) || {}, sl = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); return `${sl(m.site) || 'site'}-${sl(m.floor) || 'floor'}`; };
// the map library for the page: per floor the map in use, its maps and alignments (no file lists); read at most every 10 s
let LIB = { at: 0, floors: [] };
function library(fresh) {
  if (fresh || Date.now() - LIB.at > 10000) {
    try { LIB = { at: Date.now(), floors: listLibrary(MAPLIB).map(F => ({ site: F.site, floor: F.floor, inUse: F.inUse, aligns: F.aligns, maps: F.maps.map(m => ({ name: m.name, robotDate: m.robotDate, savedAt: m.savedAt, session: m.session, grid: m.grid, points: m.points, pathM: m.pathM })) })) }; }
    catch (e) { LIB = { at: Date.now(), floors: [], error: e.message }; }
  }
  return LIB;
}
// the session's map, saved into the library (a mapping run's new map; done by Collect, again by the Save the map step)
function saveSessionMap(dir) {
  const meta = readJson(join(dir, 'session.json')) || {}, robot = join(dir, 'robot');
  const m = safeList(robot).filter(e => e.isDirectory() && existsSync(join(robot, e.name, 'occ_grid.yaml'))).map(e => e.name).sort().pop();
  if (!m) return { ok: false, status: 'none', out: 'No map in the session yet (Collect the files copies it from the robot).' };
  if (!meta.site || !meta.floor) return { ok: false, status: 'none', out: 'The session has no site and floor (session.json), so the map has no place in the library.' };
  let r; try { r = saveMap(MAPLIB, join(robot, m), { site: meta.site, floor: meta.floor, session: basename(dir), madeBy: 'mapping run' }); } catch (e) { r = { ok: false, status: 'bad', name: m, out: e.message }; }
  setRun(dir, { mapSaved: { status: r.status, name: r.name || m, at: new Date().toISOString(), out: r.out } }); library(true);
  return r;
}

const siteNames = () => existsSync(SITES) ? readdirSync(SITES, { withFileTypes: true }).filter(d => d.isDirectory() && SAFE_NAME.test(d.name) && !d.name.startsWith('_')).map(d => d.name) : [];

function listSessions() {
  if (!existsSync(SESSIONS)) return [];
  return readdirSync(SESSIONS, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('_'))
    .map(d => {
      const dir = join(SESSIONS, d.name), meta = readJson(join(dir, 'session.json')) || {};
      const robot = join(dir, 'robot'), files = existsSync(robot) ? readdirSync(robot) : [];
      return { name: d.name, dir, title: meta.name || d.name, site: meta.site, floor: meta.floor, route: meta.route,
        created: meta.created || new Date(statSync(dir).mtimeMs).toISOString(),
        mapping: meta.run?.mapping ? (meta.run.mapping.name || 'unfinished') : null,
        viewer: existsSync(join(dir, 'viewer', 'data', 'track.js')), poseLogs: files.filter(f => /^pose_log.*\.jsonl$/.test(f)), maps: files.filter(f => existsSync(join(robot, f)) && statSync(join(robot, f)).isDirectory()) };
    })
    .sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
}

function walk(dir) {           // [count, bytes] of all files below dir
  let n = 0, b = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { const [cn, cb] = walk(p); n += cn; b += cb; } else { n++; b += statSync(p).size; }
  }
  return [n, b];
}


// ---------- Check files (step 5, team): every file processing needs, opened and checked, not just listed ----------
// Videos: ffprobe for the length, and the last 3 s decoded (a file cut short by a copy or by Drive still syncing fails
// there). Path recording: its message count and length. Map: the grid and the point cloud. Each row says what is wrong
// in words the page's "Try this" list (fixes.js) recognises.
async function probeVideo(f) {
  const st = statSync(f);
  if (!st.size) return { ok: false, detail: 'empty file (0 bytes): Drive still downloading, or the copy failed' };
  const p = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', f], { timeoutMs: 60000 });
  if (p.code !== 0) return { ok: false, detail: /ENOENT|not recognized/i.test(p.out) ? 'ffprobe not found: ffmpeg is not installed' : 'does not open as a video (damaged, or still copying): ' + p.out.trim().split('\n')[0].slice(0, 120) };
  let j = {}; try { j = JSON.parse(p.out); } catch { }
  const dur = Number(j.format?.duration), v = (j.streams || []).find(s => s.codec_type === 'video') || {};
  const d = await run('ffmpeg', ['-v', 'error', '-sseof', '-3', '-i', f, '-map', '0:v:0', '-f', 'null', '-'], { timeoutMs: 120000 });
  // robot-camera .mkv: frames that arrive in one burst share a timestamp, so the null muxer prints "non monotonically
  // increasing dts" (and "Last message repeated"). Not damage: every frame decodes (8 Dec route 2, both cameras), the
  // same lines lib/util.mjs decodeCheck and lib/frontcam.mjs ignore.
  const errs = d.out.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/non monotonically increasing dts|^Last message repeated/.test(l));
  const bad = d.code !== 0 || errs.length > 0;
  const size = st.size >= 1e9 ? (st.size / 1e9).toFixed(1) + ' GB' : Math.round(st.size / 1e6) + ' MB';
  return { ok: !bad, dur, detail: (bad ? 'the end does not decode (cut short or damaged): ' + (errs[0] || `ffmpeg exit code ${d.code}`).slice(0, 100) + ' · ' : '') + basename(f) + ' · ' + size + ' · ' + (Number.isFinite(dur) ? fmtDur(dur) : '? min') + (v.width ? ' · ' + v.width + 'x' + v.height : '') };
}
const fmtDur = s => Math.floor(s / 60) + ' min ' + String(Math.round(s % 60)).padStart(2, '0') + ' s';
async function checkFiles(dir) {
  const f = folderStatus(dir), meta = readJson(join(dir, 'session.json')) || {}, run0 = meta.run || {}, rows = [];
  const row = (name, ok, detail, need = true) => rows.push({ name, ok, detail, need });
  const list = (sub, re) => safeList(join(dir, sub)).filter(e => e.isFile() && re.test(e.name)).map(e => join(dir, sub, e.name));
  // map
  const maps = safeList(join(dir, 'robot')).filter(e => e.isDirectory() && existsSync(join(dir, 'robot', e.name, 'occ_grid.yaml'))).map(e => join(dir, 'robot', e.name));
  if (!maps.length) row('Map', false, 'missing: the map was not copied from the robot');
  else { const m = maps[0], pcd = join(m, 'full_cloud.pcd'), pgm = join(m, 'occ_grid.pgm');
    const okM = existsSync(pgm) && statSync(pgm).size > 0 && existsSync(pcd) && statSync(pcd).size > 0;
    row('Map', okM, okM ? basename(m) + ' · grid + point cloud ' + Math.round(statSync(pcd).size / 1e6) + ' MB' : basename(m) + ': map incomplete (occ_grid.pgm or full_cloud.pcd missing or empty): copy the map again'); }
  // path recording (on-board bag, or a pose log)
  let pathDur = null;
  const bags = safeList(join(dir, 'robot')).filter(e => e.isDirectory()).map(e => join(dir, 'robot', e.name)).filter(d => safeList(d).some(x => x.name.endsWith('.db3')));
  if (bags.length) {
    const b = bags[0], y = (() => { try { return readFileSync(join(b, 'metadata.yaml'), 'utf8'); } catch { return ''; } })();
    const n = Number((y.match(/message_count:\s*(\d+)/) || [])[1]), ns = Number((y.match(/duration:\s*\n\s*nanoseconds:\s*(\d+)/) || [])[1]);
    pathDur = ns ? ns / 1e9 : null;
    const okB = !!y && n > 0;
    row('Path recording (robot)', okB, okB ? basename(b) + ' · ' + n + ' messages · ' + (pathDur ? fmtDur(pathDur) : '?') : basename(b) + ': path recording incomplete (metadata.yaml missing or 0 messages): it was not stopped cleanly; copy it again from the robot');
  } else if (list('robot', /^pose_log.*\.jsonl$/).length) row('Path recording (pose log)', true, list('robot', /^pose_log.*\.jsonl$/).map(p => basename(p)).join(', '));
  else row('Path recording (robot)', false, 'missing: the path recording was not copied from the robot');
  // videos
  const vid = async (name, files, missing, need = true) => {
    if (!files.length) return row(name, false, missing, need);
    const r = await probeVideo(files[0]);
    if (r.ok && pathDur && Number.isFinite(r.dur) && r.dur < pathDur * 0.5) { r.ok = false; r.detail = 'much shorter than the path recording (' + fmtDur(r.dur) + ' vs ' + fmtDur(pathDur) + '): stopped early or the wrong clip · ' + r.detail; }
    return row(name, r.ok, r.detail, need);
  };
  const insv = list('x5', /\.insv$|^VID_\d{8}_\d{6}_00_\d+\.mp4$/i);
  await vid('X5 360 video', insv, run0.x5File ? 'missing: ' + run0.x5File + ' is not copied from the X5 card yet' : 'missing: copy the clip from the X5 card', !f.exportFile);
  const lrv = list('x5', /\.lrv$/i);
  row('X5 preview (.lrv)', lrv.length > 0, lrv.length ? basename(lrv[0]) + ' · ' + Math.round(statSync(lrv[0]).size / 1e6) + ' MB' : 'missing: copied together with the X5 clip', false);
  await vid('Front camera', list('frontcam', /\.(mp4|mkv)$/i), run0.cams ? 'missing: the robot front camera video was not copied from the robot' : 'missing: send the front camera video from the controller (ShareMe)');
  if (run0.cams) await vid('Rear camera', list('rearcam', /\.mkv$/i), 'missing: the robot rear camera video was not copied from the robot');
  if (f.exportFile) await vid('Stitched 360 video', [f.exportFile], '', false);
  else row('Stitched 360 video', !!insv.length, insv.length ? 'not yet: Process stitches it from the X5 video' : 'not yet: Process stitches it once the X5 360 video is here', false);
  return { ok: rows.every(r => r.ok || !r.need), rows };
}

// ---------- Start today fresh (team) ----------
// Everything of today's runs, listed with sizes; deleted only after the operator confirms that exact list. Today's only:
// session folders made today (Google Drive), the robot's path recordings named <today>_... and camera parts
// <cam>_t<epoch today>_pNN.* (also in discarded/), and X5 clips with today's date in their name. Never maps, older runs,
// the recorder script, code or settings. Day = this computer's local date.
// Nothing is deleted before a verified copy exists (lib/freshguard.mjs): a card clip or robot file only when a session
// folder that stays holds a matching copy, a session folder only while its recordings are still on the card / robot.
const DAY = () => new Date().toLocaleDateString('en-CA');
const ROBOT_PATH = /^\/home\/[A-Za-z0-9._-]+\/robot360_(bags|cams)(\/discarded)?\/[A-Za-z0-9._-]+$/;
const tilde = p => p.replace(/^\/home\/[^/]+\//, '~/');
const allSessions = () => safeList(SESSIONS).filter(e => e.isDirectory() && !e.name.startsWith('_') && SAFE_NAME.test(e.name)).map(e => ({ name: e.name, dir: join(SESSIONS, e.name) }));
// sizes (and MD5 with md5 true) of robot files and folders, read-only; Map keyed by the paths as given
async function robotPrints(paths, md5) {
  if (!paths.length) return new Map();
  const r = await ssh('echo ' + Buffer.from(robotPrintScript(paths, { md5 })).toString('base64') + ' | base64 -d | bash', md5 ? 600000 : 60000);
  const m = parseRobotPrints(r.out);
  if (paths.some(p => !m.has(p))) throw new Error('the robot did not answer for every file' + (r.out ? ': ' + r.out.trim().split('\n').pop() : ''));
  return m;
}
async function freshScan({ x5 = true, md5 = false } = {}) {
  const day = DAY(), d8 = day.replace(/-/g, ''), items = [], notes = [];
  for (const e of safeList(SESSIONS)) {
    if (!e.isDirectory() || e.name.startsWith('_') || !SAFE_NAME.test(e.name)) continue;
    const dir = join(SESSIONS, e.name), meta = readJson(join(dir, 'session.json')) || {};
    const made = meta.created ? new Date(meta.created).toLocaleDateString('en-CA') : null;
    if (made === day || (!made && e.name.startsWith(day))) { const [n, b] = walk(dir); items.push({ id: 'session:' + e.name, where: 'Google Drive', name: e.name, size: b, detail: n + ' files' }); }
  }
  let robot = null, card = null;
  const sessionRobot = [...new Set(items.flatMap(i => sessionNeeds(join(SESSIONS, i.name)).robot))];
  if (await reach()) {
    const [bs, cs] = await Promise.all([actions.bagStatus(), cams.status({ cams: 'front,rear' }).catch(() => ({ running: {} }))]);
    if (bs.running || cs.running?.front || cs.running?.rear) notes.push('The robot is recording right now: stop the run first. Nothing on the robot is listed while it records.');
    else {
      const r = await ssh('for f in ~/robot360_bags/* ~/robot360_bags/discarded/* ~/robot360_cams/* ~/robot360_cams/discarded/*; do [ -e "$f" ] && echo "$(du -sk "$f" | cut -f1) $f"; done; true', 40000);
      for (const line of r.out.split('\n')) {
        const m = line.trim().match(/^(\d+) (\/\S+)$/); if (!m || !ROBOT_PATH.test(m[2])) continue;
        const name = basename(m[2]), t = name.match(/_t(\d{9,11})_p\d+/);
        if (name.startsWith(day + '_') || (t && new Date(Number(t[1]) * 1000).toLocaleDateString('en-CA') === day))
          items.push({ id: 'robot:' + m[2], where: 'Robot', name: tilde(m[2]), size: Number(m[1]) * 1024 });
      }
      try { robot = await robotPrints([...new Set([...items.filter(i => i.where === 'Robot').map(i => i.name), ...sessionRobot])], md5); }
      catch (e) { notes.push('Robot files could not be checked against their copies (' + e.message + '): nothing on the robot will be deleted.'); robot = null; }
    }
  } else notes.push('Robot not reachable (' + (hostOf() || 'robot.local.json not configured') + '): its files are not listed. Join the robot Wi-Fi and list again.');
  if (x5) {
    const re = new RegExp('^(VID|LRV)_' + d8 + '_\\d{6}_\\d{2}_\\d{3}\\.(mp4|insv|lrv)$', 'i');
    try {
      const r = await withX5s(async o => (await o.listAll()).map(e => ({ name: e.name, size: e.size, url: e.fileUrl })));
      card = new Map(r.out.map(e => [e.name, e.size]));
      for (const e of r.out.filter(e => re.test(e.name || ''))) items.push({ id: 'x5:' + e.url, where: 'X5 card', name: e.name, size: e.size });
    } catch (e) { notes.push('X5 card not listed: ' + e.message.split('\n')[0]); }
  }
  // where each file's verified copy is (MD5 only with md5 true: the delete; the list compares sizes)
  const sessions = allSessions(), opt = { needMd5: md5 };
  for (const i of items) {
    if (i.where === 'X5 card') i.copy = x5Copy(i, sessions);
    else if (i.where === 'Robot') i.copy = robot ? await robotCopy(robot.get(i.name), sessions, opt) : { ok: false, why: 'the robot files were not checked' };
    else {
      const dir = join(SESSIONS, i.name), need = sessionNeeds(dir);
      i.sources = need.sources;
      i.copy = await sessionCopy(dir, { card, robot, downloads: DOWNLOADS, ...opt });
    }
    if (i.copy.ok && i.copy.copy) i.copyIn = i.copy.copy.split('/')[0];
  }
  return { ok: true, day, items, notes, total: items.reduce((s, i) => s + i.size, 0), card: !!card };
}

// ---------- after-run copies and folder checks ----------
const DOWNLOADS = join(os.homedir(), 'Downloads');
const safeList = d => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const gb = b => `${(b / 1e9).toFixed(1)} GB`;
const freeSync = p => { try { const s = statfsSync(p); return s.bavail * s.bsize; } catch { return null; } };
// Free space where Process writes, each place on its own drive (lib/space.mjs; feedback 9 Dec: C: only was measured)
function spaceRows(dir, f) {
  const w = workDir(), meta = readJson(join(dir, 'session.json')) || {};
  const x5 = [f.insvName && join(dir, 'x5', f.insvName), meta.inputs && meta.inputs.insv && resolve(dir, meta.inputs.insv)].find(p => p && existsSync(p));
  const cache = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Google', 'DriveFS') : null;
  return spacePlan({ tmp: w.dir, tmpSource: w.source, tmpWanted: w.wanted, dir, x5Bytes: x5 ? statSync(x5).size : null, exported: !!f.exportFile,
    cacheDir: cache && existsSync(cache) ? cache : null, freeOf: freeSync, stream: onDriveStream(dir) });
}
async function freeBytes(p) { try { const s = await (await import('node:fs/promises')).statfs(p); return s.bavail * s.bsize; } catch { return null; } }
function lrvFor(insv) {           // VID_20261203_162252_00_003.insv -> LRV_20261203_162252_01_003.lrv in the same folder
  const m = basename(insv).match(/^VID_(\d{8}_\d{6})_00_(\d+)\.insv$/i); if (!m) return null;
  const want = `LRV_${m[1]}_01_${m[2]}.lrv`.toLowerCase();
  const e = safeList(dirname(insv)).find(e => e.name.toLowerCase() === want);
  return e ? join(dirname(insv), e.name) : null;
}
const proc = { proc: null, session: null, text: '', started: null, exit: null, result: null };
function lastResult(dir) {      // written by process-session at the end: verdict, report, viewer
  const f = join(dir, 'work', 'last_result.txt'); if (!existsSync(f)) return null;
  const [verdict, report, viewer] = readFileSync(f, 'utf8').split(/\r?\n/);
  const meta = readJson(join(dir, 'session.json')) || {};
  const P = meta.processed || {};
  return { verdict, report, viewer, at: P.at || null, path_source: P.path_source || null, sync: P.sync || null, stitched_by: P.stitched_by || null, export: (P.inputs || {}).export || null };
}
const procView = () => {
  if (!proc.session) return null;
  const lines = proc.text.split('\n').map(l => l.split('\r').filter(s => s.trim()).pop() || '').filter(Boolean);
  return { running: !!proc.proc, session: proc.session, only: proc.only || null, secs: Math.round((Date.now() - proc.started) / 1000), exit: proc.exit, result: proc.result, tail: lines.slice(-400).join('\n') };
};
let job = null;
const jobView = (j = job) => j && { state: j.state, what: j.what, session: j.session || null, stage: j.stage || null, files: j.files, done: j.done, total: j.total,
  pct: j.total ? Math.round(100 * j.done / j.total) : 0, secs: Math.round((Date.now() - j.started) / 1000), out: j.out };
async function copyFiles(files, destDir, j) {
  const { createReadStream, createWriteStream } = await import('node:fs');
  const { pipeline } = await import('node:stream/promises');
  try {
    mkdirSync(destDir, { recursive: true });
    for (const f of files) {
      const to = join(destDir, basename(f)), size = statSync(f).size;
      if (existsSync(to) && statSync(to).size === size) { j.done += size; j.out += `${basename(f)}: already there (same size), skipped\n`; continue; }
      j.stage = `Copying ${basename(f)}…`;
      const part = to + '.part';
      const rs = createReadStream(f, { highWaterMark: 4 << 20 }); rs.on('data', c => { j.done += c.length; });
      await pipeline(rs, createWriteStream(part));      // original opened read-only
      const got = statSync(part).size;
      if (got !== size) throw new Error(`${basename(f)}: copied ${got} of ${size} bytes`);
      (await import('node:fs')).renameSync(part, to);
      j.out += `${basename(f)}: ${gb(size)} copied, size matches\n`;
    }
    j.state = 'done'; j.stage = 'Copy complete'; j.out += 'MATCH - copy complete.';
  } catch (e) { j.state = 'failed'; j.stage = 'Copy failed'; j.out += `FAILED: ${e.message}`; }
}
function folderStatus(dir, activeJob = job) {
  const meta = readJson(join(dir, 'session.json')) || {}, inputs = meta.inputs || {};
  const files = sub => safeList(join(dir, sub)).filter(e => e.isFile() && !/^README\.txt$|\.part$/i.test(e.name)).map(e => e.name);
  const dirs = sub => safeList(join(dir, sub)).filter(e => e.isDirectory()).map(e => e.name);
  const inp = k => inputs[k] ? (isAbsolute(inputs[k]) ? inputs[k] : join(dir, inputs[k])) : null;
  const robotDirs = dirs('robot'), maps = robotDirs.filter(d => existsSync(join(dir, 'robot', d, 'occ_grid.yaml')));
  const bags = robotDirs.filter(d => safeList(join(dir, 'robot', d)).some(e => e.name.endsWith('.db3')));
  const poseLogs = files('robot').filter(f => /^pose_log.*\.jsonl$/.test(f));
  // X5 original: .insv from the card, or VID_..._00_NNN.mp4 when it was started and downloaded over Wi-Fi
  const insv = files('x5').filter(f => /\.insv$/i.test(f) || /^VID_\d{8}_\d{6}_00_\d+\.mp4$/i.test(f)), lrv = files('x5').filter(f => /\.lrv$/i.test(f));
  // front camera: the controller's .mp4, or the robot's own recording (.mkv, lib/frontcam.mjs); rear: robot only
  const front = files('frontcam').filter(f => /\.(mp4|mkv)$/i.test(f)), rear = files('rearcam').filter(f => /\.mkv$/i.test(f));
  const exp = files('export').filter(f => /\.mp4$/i.test(f));
  const meta2 = meta.run || {};
  const exportFile = exp.length ? join(dir, 'export', exp[0]) : inp('export') && existsSync(inp('export')) ? inp('export') : null;
  const row = (name, ok, detail, need = true, extra = null) => extra ? { name, ok, detail, need, ...extra } : { name, ok, detail, need };
  const mapping = /-mapping$/.test(meta.route || '');
  const sessName = basename(dir);
  const hasMap = maps.length > 0 || !!(inp('map') && existsSync(inp('map')));
  const hasInsv = insv.length > 0 || !!(inp('insv') && existsSync(inp('insv')));
  const hasLrv = lrv.length > 0 || !!(inp('lrv') && existsSync(inp('lrv')));
  const hasFront = front.length > 0 || !!(inp('frontcam') && existsSync(inp('frontcam')));
  const hasRear = rear.length > 0;
  const robotDone = hasMap && bags.length > 0 && (!meta2.cams || (hasFront && hasRear));
  const x5Active = !!(activeJob && activeJob.state === 'copying' && activeJob.what === 'x5' && activeJob.session === sessName);
  const x5Failed = !!(activeJob && activeJob.state === 'failed' && activeJob.what === 'x5' && activeJob.session === sessName);
  const x5WaitingRobot = !x5Active && !x5Failed && !!meta2.x5File && !robotDone;
  const x5Pct = x5Active && activeJob.total > 0 ? Math.round(100 * activeJob.done / activeJob.total) : null;
  const x5Stage = x5Active ? (activeJob.stage || 'Downloading over X5 Wi-Fi…') : '';
  const x5Progress = x5Pct !== null ? `${x5Stage} (${x5Pct}% of ${gb(activeJob.total)})` : x5Stage;
  const x5InsvDetail = hasInsv ? (insv.join(', ') || basename(inp('insv')))
    : x5Active ? x5Progress
    : x5WaitingRobot ? `waiting for robot files first: ${meta2.x5File} will download over X5 Wi-Fi next (or copy from card)`
    : meta2.x5File ? `missing: ${meta2.x5File} downloads over the X5 Wi-Fi (or copy it from the card)`
    : 'missing: copy from the X5 card';
  const x5LrvDetail = hasLrv ? (lrv.join(', ') || basename(inp('lrv')))
    : x5Active ? (hasInsv ? x5Progress : `${x5Stage} (copied together with the 360 original)`)
    : x5WaitingRobot ? 'waiting for robot files first: copied together with the 360 original'
    : 'missing: copied together with the 360 original';
  const frontActive = !!(activeJob && activeJob.state === 'copying' && activeJob.what === 'frontcam' && activeJob.session === sessName);
  const frontDetail = hasFront ? (front.join(', ') || basename(inp('frontcam')))
    : frontActive ? (activeJob.stage || 'Copying front camera…')
    : meta2.cams ? 'missing: copied from the robot' : 'missing: copy from the controller';
  const rows = mapping ? [
    row('robot\\ map', hasMap, maps.join(', ') || 'missing: run Collect the map once mapping has stopped'),
    row('session.json site/floor/route', !!(meta.site && meta.floor && meta.route), [meta.site, meta.floor, meta.route].filter(Boolean).join(' / ') || 'missing', false),
  ] : [
    row('robot\\ map', hasMap, maps.join(', ') || 'missing: "Copy map into session"'),
    row('robot\\ path (on-board recording)', poseLogs.length > 0 || bags.length > 0,
      [poseLogs.length ? `pose log: ${poseLogs.join(', ')}` : '', bags.length ? `on-board: ${bags.join(', ')} (used first when it covers the video)` : ''].filter(Boolean).join(' · ') || 'missing'),
    row('x5\\ 360 original', hasInsv, x5InsvDetail, true, !hasInsv && x5Active ? { active: true } : !hasInsv && x5WaitingRobot ? { waiting: true } : null),
    row('x5\\ .lrv', hasLrv, x5LrvDetail, true, !hasLrv && x5Active ? { active: true } : !hasLrv && x5WaitingRobot ? { waiting: true } : null),
    row('frontcam\\ front camera', hasFront, frontDetail, true, !hasFront && frontActive ? { active: true } : null),
    row('rearcam\\ rear camera', hasRear, rear.join(', ') || (meta2.cams ? 'missing: copied from the robot' : 'not recorded'), !!meta2.cams),
    row('export\\ stitched .mp4', !!exportFile, exportFile ? basename(exportFile) : 'none yet: Process stitches it (Insta360 MediaSDK, 4K)', false),
    row('session.json site/floor/route', !!(meta.site && meta.floor && meta.route), [meta.site, meta.floor, meta.route].filter(Boolean).join(' / ') || 'missing', false),
  ];
  const has = mapping
    ? { map: rows[0].ok, bag: false, insv: false, front: false, rear: false, export: false }
    : { map: rows[0].ok, bag: bags.length > 0, insv: rows[2].ok, front: rows[4].ok, rear: hasRear, export: !!exportFile };
  return { ok: rows.every(r => r.ok || !r.need), rows, has, insvName: mapping ? null : (insv[0] || (inp('insv') ? basename(inp('insv')) : null)), exportFile: mapping ? null : exportFile, dir };
}

// ---------- on-board recording: bash run on the NOS ----------
// Pose candidates from the 7 Dec topic list (which one is the map-frame pose is settled when the converter is written),
// plus tf so odometry can be put in the map frame. No point clouds or images: the bag stays a few MB.
const BAG_TOPICS = ['/LIO_ODOM', '/ODOM', '/fibo_fusion_pose_', '/LOCATION_STATUS', '/LOCATION_STATUS/MATCHING_ERROR', '/RELOC_STATUS',
  '/pose_in_apriltag_corrected', '/local_path', '/tf', '/tf_static'];
// The recorder runs as root (sudo, same vendor password): as user "user" the topics are listed but no data arrives
// (Fast DDS shared memory owned by root; tested 7 Dec: /ODOM 10 Hz as root, 0 messages as user).
function bagScript(cmd, session = '') {
  const s = `B=~/robot360_bags; mkdir -p $B; source /opt/robot/scripts/setup_ros2.sh >/dev/null 2>&1
${device.elevate()}
alive() { P=$(cat $B/current.pid 2>/dev/null); [ -n "$P" ] && [ -d /proc/$P ]; }
info() { D=$(cat $B/current.dir 2>/dev/null); [ -n "$D" ] && echo "SIZE $(du -sh $D 2>/dev/null | cut -f1) $D"; }
case ${JSON.stringify(cmd)} in
start)
  if alive; then echo "ALREADY running: $(cat $B/current.dir)"; exit 1; fi
  D=$B/${session}; i=2; while [ -e $D ]; do D=$B/${session}_$i; i=$((i+1)); done
  SU bash -c "source /opt/robot/scripts/setup_ros2.sh >/dev/null 2>&1; umask 022; setsid nohup ros2 bag record -o $D ${BAG_TOPICS.join(' ')} > $D.log 2>&1 < /dev/null & echo \\$!" > $B/current.pid
  echo $D > $B/current.dir
  sleep 6
  if alive; then echo "STARTED $D (pid $(cat $B/current.pid))"; else echo "FAILED to start"; fi
  tail -n 15 $D.log ;;
status)
  if alive; then echo "RUNNING pid $(cat $B/current.pid)"; else echo "NOT RUNNING"; fi; info ;;
stop)
  if ! alive; then echo "NOT RUNNING"; info; exit 1; fi
  P=$(cat $B/current.pid); SU kill -INT $P
  for i in $(seq 1 40); do [ -d /proc/$P ] || break; sleep 0.5; done
  if [ -d /proc/$P ]; then echo "STILL RUNNING after 20 s"; exit 1; fi
  D=$(cat $B/current.dir); rm -f $B/current.pid; echo "STOPPED $D"; info
  SU bash -c "source /opt/robot/scripts/setup_ros2.sh >/dev/null 2>&1; timeout 30 ros2 bag info $D" 2>&1 | head -n 40 ;;
last)
  D=$(cat $B/current.dir 2>/dev/null); if alive; then echo "STILL RECORDING $D"; exit 1; fi
  [ -d "$D" ] && echo "LAST $D $(find $D -type f | wc -l) $(find $D -type f -printf '%s\\n' | awk '{s+=$1} END {print s+0}')" ;;
esac`;
  return `echo ${Buffer.from(s).toString('base64')} | base64 -d | bash`;
}

// ---------- navigation-state log (docs/design/ROBOT_AUTOSTOP_PLAN.md phase 0, team OK 9 Dec) ----------
// Read-only: while a route run records, the laptop asks the robot for its navigation task state (1007/1) twice a second
// and its pose once a second, into <session>\robot\navstate.jsonl (lib/navlog.mjs). It tells us what a controller
// route looks like in 1007/1, before a robot-side auto-stop is built. Gaps while the laptop is out of range are logged.
// Once per Start, also a read-only look at the NOS (python3 there? which ROS 2 topics?) into robot\nos_info.txt.
let NAVLOG = null;
async function navLogStart(dir) {
  await navLogStop();
  const host = protocolHostOf();
  if (!host) return 'navigation state: not logged (robot.local.json has no protocolHost)';
  try { NAVLOG = await startNavLog(join(dir, 'robot', 'navstate.jsonl'), {host}); return 'navigation state: logging (read-only) to robot\\navstate.jsonl'; }
  catch (e) { NAVLOG = null; return `navigation state: not logged (${e.message})`; }
}
async function navLogStop() {
  if (!NAVLOG) return null;
  const f = NAVLOG.file; await NAVLOG.stop().catch(() => { }); NAVLOG = null;
  const s = navSummary(f);
  return s ? `navigation state log: ${s.changes} changes, ${s.sawNavigation ? `points ${s.points.join(', ')}` : 'no navigation seen'}${s.longestWaitS !== null ? `, longest stop wait ${s.longestWaitS} s` : ''}${s.errors.length ? `, ${s.errors.length} error(s): ${[...new Set(s.errors.map(e => e.name))].join(', ')}` : ''}${s.gaps ? `, ${s.gaps} gap(s) out of range` : ''}` : null;
}
function nosInfo(dir) {     // not awaited: Start doesn't wait for it
  const sh = 'echo "python3: $(python3 --version 2>&1)"; echo "node: $(node --version 2>&1)"; source /opt/robot/scripts/setup_ros2.sh >/dev/null 2>&1; echo "ROS_DISTRO: $ROS_DISTRO"; echo "--- ros2 topic list -t"; timeout 30 ros2 topic list -t 2>&1';
  ssh(sh, 60000).then(r => { try { mkdirSync(join(dir, 'robot'), { recursive: true }); writeFileSync(join(dir, 'robot', 'nos_info.txt'), `${new Date().toISOString()}\n${r.out}`); } catch { } }).catch(() => { });
}

// ---------- the run's time window (session.json "run") ----------
// Written when the on-board recording starts and stops, so files can be matched to the run by their own times: the X5
// names its files VID_YYYYMMDD_HHMMSS (X5 clock), the robot app YYYY-MM-DD-HH-MM-SS (controller clock). Device clocks
// are a minute or two apart at most, so the windows below have slack.
function setRun(dir, patch) {
  const f = join(dir, 'session.json'), meta = readJson(f) || {};
  meta.run = { ...(meta.run || {}), ...patch }; writeFileSync(f, JSON.stringify(meta, null, 1)); return meta.run;
}
function runWindow(dir) {
  const meta = readJson(join(dir, 'session.json')) || {}, r = meta.run || {};
  const from = Date.parse(r.started || meta.created || 0) || statSync(dir).birthtimeMs;
  const to = Date.parse(r.stopped || 0) || Date.now();
  return { from, to, known: !!r.started };
}
const nameTime = name => {            // VID_20261207_111225 / 2026-12-07-11-12-14 -> ms (this PC's time zone), or null
  const m = /(\d{4})-?(\d{2})-?(\d{2})[-_ T](\d{2})[-_:]?(\d{2})[-_:]?(\d{2})/.exec(name);
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : null;
};
const fmtTime = ms => new Date(ms).toLocaleTimeString('en-GB', { hour12: false });

// ---------- collect: everything of the run into the session, by itself ----------
// One pass per call (the page calls it every few seconds while the step is open). Each pass starts at most one big
// copy (one job at a time); robot copies are tried at most once a minute so an unplugged laptop doesn't stall the page.
// Originals are only READ: the X5 card and Downloads keep their files.
const lastRobotTry = new Map();
// X5 original over the camera's Wi-Fi (when the wizard started the X5 that way): the laptop stays on the X5 Wi-Fi for the
// whole download (~30 s per GB, 7 Dec), so this runs only after everything from the robot is in.
function x5WifiDownload(dir, name, opts = {}) {
  const dest = join(dir, 'x5'); mkdirSync(dest, { recursive: true });
  const lrvName = name.replace(/^VID_/i, 'LRV_').replace(/_00_(\d+)\.(mp4|insv)$/i, '_01_$1.lrv');
  const j = { state: 'copying', what: 'x5', session: basename(dir), stage: 'Waking X5 Wi-Fi over Bluetooth…', files: [name, lrvName], done: 0, total: 0, started: Date.now(), out: 'over the X5 Wi-Fi (the laptop is off the robot Wi-Fi until this ends)\n' };
  job = j;
  const setStage = (text) => {
    if (!text) return;
    j.stage = text;
    const line = `${text}\n`;
    if (!j.out.endsWith(line)) j.out += line;
  };
  return withX5s(async (osc) => {
    setStage('Listing X5 card…');
    const all = await osc.listAll(), want = [name, lrvName].map(n => all.find(e => e.name === n)).filter(Boolean);
    if (!want.length) throw new Error(`${name} is not on the X5 card`);
    j.total = want.reduce((s, e) => s + e.size, 0);
    let before = 0;
    for (const e of want) {
      const to = join(dest, e.name);
      if (existsSync(to)) { j.out += `${e.name}: already here\n`; before += e.size; j.done = before; continue; }
      setStage(`Downloading ${e.name}…`);
      const r = await osc.download(e.fileUrl, to, { onProgress: (n) => { j.done = before + n; } });   // checks bytes against Content-Length
      before += r.bytes; j.done = before; j.out += `${e.name}: ${gb(r.bytes)} in ${Math.round(r.secs)} s, size matches\n`;
    }
  }, { waitMs: 5000, ...opts, onStage: setStage }).then(r => { j.state = 'done'; j.stage = 'Download complete'; j.out += `MATCH - download complete.\n${r.log.join('\n')}`; })
    .catch(e => { j.state = 'failed'; j.stage = 'Download failed'; j.out += `FAILED: ${e.message}${e.log ? '\n' + e.log.join('\n') : ''}`; });
}

// One pass at a time (controller INFLIGHT). Status can show the current search while a copy is awaiting I/O.
let collecting = null;
async function collect(dir, robot, progress) {
  const { session: sess, log } = progress;
  function report(message) {
    const line = `[${fmtTime(Date.now())}] ${message}`.replace(/[\x00-\x1f\x7f]/g, ' ');
    log.push(line);
    if (log.length > 32) log.shift();
    console.log('[Collect %s] %s', sess, line);
  }
  function describe(status) {
    const required = status.rows.filter(row => row.need);
    const labels = rows => rows.map(row => row.name.split('\\ ').at(-1)).join(', ');
    const found = labels(required.filter(row => row.ok));
    const missing = labels(required.filter(row => !row.ok));
    if (found) report('Found in session: ' + found);
    if (missing) report('Still needed: ' + missing);
  }
  function snapshot(status) {
    if (status.rows.some((row, i) => row.need && row.ok !== fs.rows[i]?.ok)) describe(status);
    return { ok: true, window: { from: w.from, to: w.to, known: w.known }, log, status, job: jobView() };
  }
  report('Checking the session folder…');
  const fs = folderStatus(dir), w = runWindow(dir);
  describe(fs);
  const now = Date.now(), run = (readJson(join(dir, 'session.json')) || {}).run || {};
  const mapping = isMapping(dir);
  const retryMs = 60000 - (now - (lastRobotTry.get(sess) || 0));
  const copying = job && job.state === 'copying';
  if (copying) report(job.session === sess ? job.stage || 'Copy in progress…' : 'Waiting for another session to finish copying.');
  const camsMissing = !!run.cams && (!fs.has.front || !fs.has.rear);
  const needsRobot = !fs.has.map || (!mapping && (!fs.has.bag || camsMissing));
  if (robot && needsRobot && !copying && retryMs > 0) report(`Waiting to retry the robot in ${Math.ceil(retryMs / 1000)} s.`);
  const tryRobot = robot && needsRobot && !copying && retryMs <= 0;
  if (tryRobot) {
    lastRobotTry.set(sess, now);
    if (!fs.has.map) {
      report('Looking for the map on the robot and copying it if available…');
      const r = await actions.copyMap({ session: sess });
      report(r.ok ? `Map ${r.name} copied, sizes match.` : `Map not copied: ${(r.out || '').split('\n')[0] || 'robot not reachable'}`);
    }
  }
  if (mapping) {
    // Map a floor (Hafiz, 13–14 Dec): general floor mapping only, no camera or X5 recording.
    if (folderStatus(dir).has.map && !run.mapSaved) {
      const r = saveSessionMap(dir);
      report(`map library: ${r.out.split('\n')[0]}`);
    }
    return snapshot(folderStatus(dir));
  }
  if (tryRobot) {
    if (!fs.has.bag) {
      report('Looking for the on-board recording and copying it if available…');
      const r = await actions.bagCopy({ session: sess });
      report(r.ok ? 'On-board recording copied, sizes match.' : `On-board recording not copied: ${(r.out || '').split('\n')[0]}`);
    }
    if (camsMissing) {
      report('Checking robot camera recordings and copying available files…');
      // copies every closed recording, checks size + md5 + full decode, then deletes the robot copy (approved by team)
      const r = await cams.copy(dir, { log: report }).catch(e => ({ ok: false, out: e.message }));
      if (r.files?.length) {
        for (const file of r.files) report(`${basename(file.file)}: ${file.ok ? 'copied and verified' : 'verification failed'}`);
      } else report(`Robot cameras: ${(r.out || '').split('\n').find(l => l.trim()) || 'not copied yet'}`);
    }
  }
  const after = folderStatus(dir), robotDone = after.has.map && after.has.bag && (!run.cams || (after.has.front && after.has.rear));
  const busy = job && job.state === 'copying';
  // 2. X5 originals from the card: the VID whose name time falls in the run (X5 recording starts just after the
  //    on-board recording; 3 min slack before for clock differences). Several in the window: the longest one.
  //    Started over Wi-Fi and no card in: download it over the X5 Wi-Fi once everything from the robot is in.
  if (!fs.has.insv && !busy) {
    report('Searching the X5 card for this run…');
    const x = await actions.findX5(), inRun = x.found.filter(f => { const t = nameTime(f.name); return t && t >= w.from - 180000 && t <= w.to + 60000; });
    const pick = inRun.sort((a, b) => b.size - a.size)[0];
    if (pick) { report('Found on X5 card: ' + pick.name); await actions.copyIn({ session: sess, what: 'x5', path: pick.path }); report(`X5: copying ${pick.name}${pick.lrv ? ' + ' + pick.lrv : ''} (recorded ${fmtTime(nameTime(pick.name))})`); }
    else if (run.x5File && robot && robotDone) { x5WifiDownload(dir, run.x5File); report(`X5: downloading ${run.x5File} over the X5 Wi-Fi`); }
    else if (run.x5File) report(`X5: ${run.x5File} downloads over the X5 Wi-Fi once the robot files are in (or put the X5 card in a card reader)`);
    else report(x.found.length ? `X5: card in, but no recording started between ${fmtTime(w.from - 180000)} and ${fmtTime(w.to)} (newest on the card: ${x.found[0].name})` : 'No X5 recording found. Insert the card or connect the X5 by USB.');
  }
  // 3. front camera: ShareMe drops the robot app's recording into Downloads; its name is when it started
  //    (not when the robot recorded its own cameras: those come with the robot files above)
  if (!run.cams && !fs.has.front && !(job && job.state === 'copying')) {
    report('Searching Downloads for the front camera recording…');
    const v = (await actions.recentVideos(30)).list.map(f => ({ ...f, t: nameTime(f.name) ?? Date.parse(f.mtime) }))
      .filter(f => f.t >= w.from - 300000 && f.t <= w.to + 60000 && !/^VID_|_360_/i.test(f.name)).sort((a, b) => b.size - a.size)[0];
    if (v) { report('Found in Downloads: ' + v.name); await actions.copyIn({ session: sess, what: 'frontcam', path: v.path }); report(`front camera: copying ${v.name}`); }
    else report(`No matching front camera file in Downloads. Send it from the controller with ShareMe (it lands in Downloads; looking for one started ${fmtTime(w.from - 300000)}-${fmtTime(w.to)})`);
  }
  return snapshot(folderStatus(dir));
}

// The robot checks wait while the laptop is on the X5 Wi-Fi (Check X5 pressed at the same time), instead of failing.
async function afterHop(maxMs = 150000) { const t = Date.now(); while (existsSync(LOCK) && Date.now() - t < maxMs) await new Promise(r => setTimeout(r, 1000)); }

// ---------- actions ----------
export const actions = {
  async status() { watchDevices(); return { mapping: mappingControl.status(), collecting, devices:!!device, login:robotLogin(), busyWith: [...INFLIGHT.keys()], restartBlock: busyNow(), ble: BLE_SETUP, dataRoot: DATA_ROOT, dataSource: DATA_SOURCE, dataCandidates: DATA_CANDIDATES, sessions: listSessions(), job: jobView(), processing: procView(), conn: { ...CONN, now: Date.now(), nav: NAVLOG ? navText(NAVLOG.state()) : null }, x5: { ...X5S, now: Date.now() }, sites: siteNames(), library: library() }; },

  async mapping({ session, op, confirmed }) {
    if (!device) return unavailable();
    const dir = sessionDir(session);
    if (!isMapping(dir)) throw new Error('Choose a Map a floor session.');
    if (['start', 'stop', 'release'].includes(op) && confirmed !== true) throw new Error('Confirm this mapping action first.');
    if (op === 'start' && (CONN.recording || X5S.recording || riskyNow().some(k => k !== 'mapping')))
      throw new Error('Finish recording or copying before starting a map.');
    if (op === 'start' && folderStatus(dir).has.map) throw new Error('This session already has a map. Create a new mapping session.');
    const saved = readJson(join(dir, 'session.json'))?.run?.mapping;
    const result = await mappingControl.act({ op, session, prefix: mapPrefix(dir), saved,
      save(mapping) { setRun(dir, { mapping }); lastRobotTry.delete(session); } });
    return { ok: true, mapping: result };
  },

  // robot check: answers on its app port (position, battery, localisation), read-only
  async check() {
    if(!device) return unavailable();
    const host = protocolHostOf();
    if (!host) return { ok: false, result: 'FAIL', error: `No robot protocolHost in ${robotConf(DATA_ROOT)}`, out: `Put robot.local.json (with host, protocolHost, user, password and cameras) in ${dirname(robotConf(DATA_ROOT))}, let Drive sync, then try again.` };
    await afterHop();
    const r = await run(process.execPath, [join(PIPE, 'robot-check.mjs'), '--host', host], { timeoutMs: 90000 });
    const m = r.out.match(/RESULT: (PASS|WARN|FAIL)/);
    return { ok: !!m && m[1] === 'PASS', result: m ? m[1] : 'FAIL', out: r.out };
  },
  async collect({ session, robot = true }) {
    const dir = sessionDir(session);
    collecting = { session, log: [], started: Date.now() };
    const heartbeat = setInterval(() => {
      console.log('[Collect %s] Still working (%d s) %s', session,
        Math.floor((Date.now() - collecting.started) / 1000), collecting.log.at(-1));
    }, 15000);
    try {
      return await collect(dir, robot, collecting);
    } catch (e) {
      console.log('[Collect %s] Check failed. See Wizard for details.', session);
      return { ok: false, error: e.message, log: collecting.log };
    } finally {
      clearInterval(heartbeat);
      collecting = null;
    }
  },

  async activeMap() {
    await afterHop();
    const r = await ssh(`readlink -f ${MAPS}/active; echo ---; ls -la ${MAPS}/active/; echo ---; ls -t ${MAPS} | head -n 4`);
    const name = (r.out.split('\n').find(l => l.startsWith(MAPS + '/')) || '').trim().split('/').pop() || null;
    const grids = (r.out.match(/occ_grid[^\s]*\.pgm/g) || []);
    return { ok: r.code === 0 && !!name, name, grids, out: r.out };
  },

  // ---- map library (<workspace>\maps). Reading the robot's map list is read-only (ls, readlink).
  async robotMaps() {
    await afterHop();
    const r = await ssh(`readlink -f ${MAPS}/active; echo ---; ls -t ${MAPS}`);
    const [act, list] = r.out.split('---\n'), active = (act || '').trim().split('/').pop() || null;
    return { ok: r.code === 0, active, names: (list || '').split('\n').map(x => x.trim()).filter(n => n && n !== 'active' && SAFE_NAME.test(n)), out: r.out };
  },
  async loadMap({ name, confirmed }) {
    if (!device) return unavailable();
    if (mappingBusy() || CONN.recording || X5S.recording || riskyNow().length)
      throw new Error('Stop recording, mapping or copying before loading a map on the robot.');
    await afterHop();
    return loadRobotMap({ name, confirmed, connect: () => device.mappingConnection() });
  },
  async mapSave({ session }) { const r = saveSessionMap(sessionDir(session)); return { ...r, library: library(true) }; },
  async mapUse({ site, floor, name }) { const r = useMap(MAPLIB, site, floor, name); return { ok: r.ok, out: r.out, library: library(true) }; },
  // map-to-map alignment takes 10-60 s of number crunching: run it as its own process so the page keeps updating
  async mapAlign({ site, floor, from, to }) {
    for (const v of [site, floor, from, to]) if (v && !SAFE_NAME.test(v)) throw new Error('Bad map name.');
    const r = await run(process.execPath, [join(PIPE, 'maps.mjs'), 'align', site, floor, ...(from ? ['--from', from] : []), ...(to ? ['--to', to] : [])], { timeoutMs: 600000 });
    const F = readFloor(MAPLIB, site, floor), a = F.aligns.filter(x => (!from || x.from === from) && (!to || x.to === to)).at(-1) || null;
    return { ok: r.code === 0 && !!a, align: a, out: r.out, library: library(true) };
  },
  async mapAccept({ site, floor, from, to }) { const r = acceptAlign(MAPLIB, site, floor, from, to); return { ok: r.ok, out: r.out, library: library(true) }; },
  // a library picture (alignment overlay) or a library map's floor plan, as base64 PNG
  async mapPicture({ site, floor, file, map }) {
    const fdir = floorDir(MAPLIB, site, floor);
    if (file) { if (!/^align_[A-Za-z0-9._-]+\.png$/.test(file)) throw new Error('Bad picture name.'); const f = join(fdir, file); return { ok: existsSync(f), png: existsSync(f) ? readFileSync(f).toString('base64') : null }; }
    if (!SAFE_NAME.test(map || '')) throw new Error('Bad map name.');
    const pgm = join(fdir, map, 'occ_grid.pgm'), tmp = join(os.tmpdir(), `robot360_plan_${process.pid}.png`);
    const r = await run('ffmpeg', ['-v', 'error', '-y', '-i', pgm, '-vf', 'scale=640:-2:flags=area', tmp], { timeoutMs: 30000 });
    const png = r.code === 0 && existsSync(tmp) ? readFileSync(tmp).toString('base64') : null; try { unlinkSync(tmp); } catch { }
    return { ok: !!png, png };
  },

  // Fix a run's site / floor / route after capture (team): session.json is rewritten (the old values kept in its
  // "siteHistory"), the run's own issues follow it to the new floor, and the site(s) are rebuilt; no Process needed.
  // Not for mapping runs (their map is filed under the floor in the map library) or a run whose issues would have to move
  // to another site's list.
  async editSession({ session, site, floor, route }) {
    const dir = sessionDir(session), f = join(dir, 'session.json'), meta = readJson(f);
    if (!meta) throw new Error(`No session.json in ${session}.`);
    const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/, to = { site: String(site || '').trim(), floor: String(floor || '').trim(), route: String(route || '').trim() };
    for (const [k, v] of Object.entries(to)) if (!NAME.test(v)) throw new Error(`The ${k} must be 1-40 letters, digits, spaces, dots, dashes or underscores.`);
    const from = { site: meta.site || '', floor: meta.floor || '', route: meta.route || '' };
    if (from.site === to.site && from.floor === to.floor && from.route === to.route) return { ok: true, out: 'Nothing changed.' };
    if (/-mapping$/.test(from.route) || /-mapping$/.test(to.route)) throw new Error('This is a mapping run: its map is kept in the map library under its floor, so its site and floor are not changed here.');
    if (proc.proc && proc.session === session) throw new Error('This session is being processed: change it once that has finished.');
    const { buildSite, writeReports, loadIssues, writeJsonAtomic } = await import('../lib/site.mjs');
    const out = [];
    // the run's own issues: those it raised that no other run has looked at follow it; others stay where they are
    if (from.site) {
      const sdir = join(SITES, from.site), doc = loadIssues(sdir), mine = doc.items.filter(it => it.firstRun === session);
      if (mine.length && from.site !== to.site) throw new Error(`${mine.length} issue(s) of site ${from.site} were raised in this run, so it can't move to another site here. Change the floor or route only.`);
      if (mine.length && from.floor !== to.floor) {
        let moved = 0, kept = 0;
        for (const it of mine.filter(it => it.floor === from.floor)) if ((it.observations || []).every(o => o.run === session) && !(it.closed && it.closed.run !== session)) { it.floor = to.floor; moved++; } else kept++;
        if (moved) writeJsonAtomic(join(sdir, 'issues.json'), doc, { backup: true });
        out.push(`${moved} issue(s) raised in this run moved to ${to.floor}${kept ? `; ${kept} stay on ${from.floor}, because other runs there have marked them` : ''}.`);
      }
    }
    writeJsonAtomic(f, { ...meta, ...to, siteHistory: [...(meta.siteHistory || []), { at: new Date().toISOString(), from, to }] });
    out.unshift(`Saved: ${[to.site, to.floor, to.route].join(' / ')} (was ${[from.site, from.floor, from.route].filter(Boolean).join(' / ') || 'not set'}).`);
    for (const id of [...new Set([from.site, to.site].filter(Boolean))]) {
      try {
        const S = buildSite(id, { sessionsDir: SESSIONS, sitesDir: SITES, log: () => { } }); writeReports(join(SITES, id), S, loadIssues(join(SITES, id)));
        const R = S.runs.find(r => r.id === session), sk = S.skipped.find(r => r.id === session);
        out.push(`Site ${id} rebuilt: ${S.runs.length} run(s)${id === to.site ? (R ? `, this run is on ${(S.floors.find(F => F.id === R.floor) || {}).name || R.floor}` : sk ? `, this run is left out: ${sk.reason}` : ', this run is not in it') : ''}.`);
      } catch (e) { out.push(`Site ${id} not rebuilt: ${e.message} (robot360 site build ${id})`); }
    }
    return { ok: true, out: out.join('\n') };
  },

  async newSession({ name, site, floor, route }) {
    if([name, site, floor, route].some(x=>x && (typeof x!=='string'||/^--/.test(x.trim())||/[\\/\x00-\x1f]/.test(x)||x.trim()==='..')))throw new Error('Use a name without path separators or control characters.');
    if (!name || !name.trim()) throw new Error('Type a short name for the run.');
    const args = [join(PIPE, 'new-session.mjs'), name.trim(), '--no-open'];
    for (const [k, v] of Object.entries({ site, floor, route })) if (v && v.trim()) args.push('--' + k, v.trim());
    const r = await run(process.execPath, args, { timeoutMs: 60000 });
    const m = r.out.match(/New session: (.+)/);
    // Google Drive dropped the connection more often than the retries cover (feedback d976): say so plainly
    const drive = !m && /ECONNRESET|EBUSY|ETIMEDOUT|connection reset/i.test(r.out);
    return { ok: !!m, session: m ? basename(m[1].trim()) : null, out: drive ? 'Google Drive did not answer while the session folder was made. Wait a moment and press New session again.\n\n' + r.out : r.out };
  },

  // Route run: the active map (the one the run was localised on). Mapping run: the newest map named <site>-<floor>-<date>-<time>
  // (drmap mapping -n <site>-<floor>), whether or not it was made active, and only once mapping has finished writing it.
  async copyMap({ session }) {
    const dir = sessionDir(session), robot = join(dir, 'robot'); mkdirSync(robot, { recursive: true });
    let a;
    if (isMapping(dir)) {
      const attempt = readJson(join(dir, 'session.json'))?.run?.mapping;
      if (attempt && !attempt.name) return { ok: false, out: 'Finish mapping and check the result in Map the floor first.' };
      const pre = mapPrefix(dir), l = await ssh(`ls -t ${MAPS}`);
      if (l.code !== 0) return { ok: false, out: 'robot not reachable\n' + l.out };
      const name = l.out.split('\n').map(x => x.trim()).find(n => n.startsWith(pre + '-') && SAFE_NAME.test(n) && (!attempt || attempt.name === n));
      if (!name) return { ok: false, out: `no map named ${pre}-<date>-<time> on the robot yet (mapping not started with -n ${pre}, or not stopped yet)` };
      const done = await ssh(`test -s ${MAPS}/${name}/occ_grid.yaml && test -s ${MAPS}/${name}/occ_grid.pgm && test -s ${MAPS}/${name}/full_cloud.pcd && echo DONE`);
      if (!/^DONE$/m.test(done.out)) return { ok: false, out: `${name} is not finished yet (no grid or point cloud): stop mapping first (sudo drmap stop_mapping)` };
      a = { ok: true, name };
    } else a = await actions.activeMap();
    if (!a.ok || !SAFE_NAME.test(a.name)) return { ok: false, out: 'Could not read the active map name.\n' + a.out };
    const remote = `${MAPS}/${a.name}`;
    const cnt = await ssh(`find ${remote} -type f -printf '%s\\n' | awk '{s+=$1} END {print NR, s}'`);
    const scp = await device.download(remote, robot, true);
    const local = join(robot, a.name);
    const [ln, lb] = existsSync(local) ? walk(local) : [0, 0];
    const [rn, rb] = (cnt.out.trim().split(/\s+/).map(Number));
    const ok = scp.code === 0 && ln === rn && lb === rb && ln > 0;
    const out = `${isMapping(dir) ? 'New map' : 'Active map'}: ${a.name}\nRobot:  ${rn} files, ${rb} bytes\nLaptop: ${ln} files, ${lb} bytes  (${local})\n` +
      `${ok ? 'MATCH - copy complete.' : 'MISMATCH or error - press Copy again.'}\n${scp.out}`;
    return { ok, name: a.name, local, out };
  },

  // ---- one button for the whole recording (team: pose recording, front + rear robot cameras and the X5 together).
  // Start: robot first (needs the robot Wi-Fi), then the X5 over its own Wi-Fi (the laptop hops there and back, ~10 s).
  // Stop: the X5 first, then the robot. Each part reports on its own; a part that fails does not stop the others.
  async runStart({ session, x5 = true }) {
    const dir = sessionDir(session), out = [], res = {};
    if (isMapping(dir)) return { ok: false, parts: {}, error: 'Map a floor does not record cameras or X5. Use Map the floor, then Collect the map.' };
    if (!await reach()) return { ok: false, unreachable: true, parts: {}, out: `Robot not reachable (${hostOf() || 'robot.local.json not configured'}), laptop Wi-Fi: ${await wlanSsid() || 'not connected'}. Nothing was started.\nJoin the robot Wi-Fi next to the robot and press Start all recording again.` };
    const sp = await robotSpace();
    if (sp.freeMB !== null && sp.freeMB < MIN_FREE_MB) return { ok: false, lowSpace: true, parts: {}, out: `Not enough space on the robot: ${sp.text}. Nothing was started.\nCopy the last run's files in (Collect the files), or delete set-aside attempts in ~/robot360_cams/discarded and ~/robot360_bags/discarded.` };
    out.push(`ROBOT STORAGE: ${sp.text}`);
    // mapping run: no path recording (the new map holds the mapping path); the run's window starts here instead
    const mapping = isMapping(dir), bag = mapping ? { ok: true, out: 'not needed: a mapping run has its own path in the new map' } : await actions.bagStart({ session });
    if (mapping) setRun(dir, { started: new Date().toISOString(), stopped: null, bag: false });
    else res.bag = bag.ok;
    out.push(`POSE RECORDING: ${mapping ? 'not needed (mapping run: the new map has the path)' : bag.ok ? 'started' : 'FAILED'}\n${bag.out.trim()}`);
    const c = await cams.start({ cams: 'front,rear' }).catch(e => ({ ok: false, out: e.message }));
    res.cams = c.ok; out.push(`ROBOT CAMERAS: ${c.ok ? 'front + rear recording on the robot' : 'FAILED'}\n${(c.out || '').trim()}`);
    if (c.ok) setRun(dir, { cams: ['front', 'rear'] });
    if (!mapping && (bag.ok || c.ok)) { out.push(await navLogStart(dir)); nosInfo(dir); }
    // remember this attempt's files on the robot, so "discard this attempt" touches exactly these and nothing else:
    // the bag folder (STARTED <dir>) and the camera parts <cam>_t<robot epoch>_pNN (from the status line)
    setRun(dir, { bagDir: (bag.out.match(/^STARTED (\S+)/m) || [])[1] || null, camsT: (c.out || '').match(/_t(\d{9,11})_p\d+\.mkv\.part/)?.[1] || null });
    if (bag.ok || c.ok) { CONN.recording = session; CONN.robotSsid = await wlanSsid() || CONN.robotSsid; }
    const b = x5 ? await bleX5('start') : null;
    if (b?.ok) {
      res.x5 = true; X5S.recording = Date.now(); setRun(dir, { x5Started: new Date().toISOString(), x5File: null });
      ble.hold(4 * 3600);     // keep the link (and its keep-alive) while it lasts; it drops when the robot walks out of range
      out.push(`X5: ${b.out}`);
    } else if (x5) {
      if (b) out.push(`X5: ${bleNote(b)}`);
      try {
        const r = await withX5s(async (o) => {
          await o.startVideo();
          const st = await o.state(), sp = await o.getOptions(['remainingSpace', 'totalSpace']).catch(() => null);   // card space: not every camera reports it
          return { st, sp: sp?.results?.options || null };
        });
        res.x5 = true; X5S.recording = Date.now(); setRun(dir, { x5Started: new Date().toISOString(), x5File: null });
        // the X5 reports card space in KB, not bytes (8 Dec: remainingSpace 228234240, totalSpace 249806848 on a 256 GB card)
        const kb = v => Number.isFinite(v) ? v * 1024 : NaN, free = kb(r.out.sp?.remainingSpace), total = kb(r.out.sp?.totalSpace);
        const card = Number.isFinite(free) ? `, card ${gb(free)} free${Number.isFinite(total) ? ` of ${gb(total)}` : ''}` : '';
        out.push(`X5: recording (battery ${Math.round((r.out.st?.state?.batteryLevel ?? 0) * 100)}%${card})\n${r.log.join('\n')}`);
      } catch (e) { res.x5 = false; out.push(`X5: FAILED - ${e.message}${e.log ? '\n' + e.log.join('\n') : ''}\nPress record on the camera itself.`); }
    }
    return { ok: Object.values(res).every(Boolean), parts: res, out: out.join('\n\n') };
  },
  async runStop({ session, x5 = true }) {
    const dir = sessionDir(session), out = [], res = {};
    // Stop only when the robot answers: stopping the X5 and then failing to reach the robot would leave the run half
    // stopped. Out of range nothing is lost, everything keeps recording.
    if (!await reach()) return { ok: false, unreachable: true, parts: {}, out: `Robot not reachable yet (${hostOf() || 'robot.local.json not configured'}), laptop Wi-Fi: ${await wlanSsid() || 'not connected'}. Nothing was stopped: the robot and the X5 keep recording.\nWait until the top bar shows "robot connected", then press Stop all recording again.` };
    const b = x5 ? await bleX5('stop') : null;
    if (b?.ok) {
      res.x5 = true; X5S.recording = null; if (b.file) setRun(dir, { x5File: basename(b.file) });
      ble.hold(0); out.push(`X5: ${b.out}`);
    } else if (x5) {
      if (b) out.push(`X5: ${bleNote(b)}`);
      try {
        const r = await withX5s(o => o.stopVideo());
        const res0 = r.out?.results || {}, file = [].concat(res0._localFileUrls || res0.fileUrls || res0.fileUrl || [])[0];
        res.x5 = true; X5S.recording = null; if (file) setRun(dir, { x5File: basename(file) });
        out.push(`X5: stopped${file ? `, file ${basename(file)}` : ''}\n${r.log.join('\n')}`);
      } catch (e) { res.x5 = false; out.push(`X5: FAILED - ${e.message}${e.log ? '\n' + e.log.join('\n') : ''}\nPress stop on the camera itself.`); }
    }
    // after the X5 hop the laptop needs a moment to be back on the robot Wi-Fi
    for (let i = 0; i < 10 && !await reach(); i++) await new Promise(r => setTimeout(r, 3000));
    const c = await cams.stop({ cams: 'front,rear' }).catch(e => ({ ok: false, out: e.message }));
    res.cams = c.ok; out.push(`ROBOT CAMERAS: ${c.ok ? 'stopped' : 'FAILED'}\n${(c.out || '').trim()}`);
    if (isMapping(dir)) { setRun(dir, { stopped: new Date().toISOString() }); if (c.ok) CONN.recording = null; return { ok: Object.values(res).every(Boolean), parts: res, out: out.join('\n\n') }; }
    const bag = await actions.bagStop({ session });
    const bagIdle = !bag.ok && /^NOT RUNNING/m.test(bag.out);   // never started, or already stopped: nothing to stop
    res.bag = bag.ok || bagIdle; out.push(`POSE RECORDING: ${bag.ok ? 'stopped' : bagIdle ? 'was not running' : 'FAILED'}\n${bag.out.trim()}`);
    if (c.ok && res.bag) { CONN.recording = null; const n = await navLogStop(); if (n) out.push(n); }
    return { ok: Object.values(res).every(Boolean), parts: res, out: out.join('\n\n') };
  },
  // Interrupted run: stop everything, then set this attempt's robot files aside (keep) or delete them (del), the
  // operator's choice each time (team: storage matters, interrupted videos aren't needed, but it must be a choice).
  // Only this attempt's files are touched: its bag folder, its camera parts and (delete only) its X5 clip + .lrv.
  async runDiscard({ session, del = false }) {
    const dir = sessionDir(session);
    if (!await reach()) return { ok: false, unreachable: true, out: `Robot not reachable yet (${hostOf() || 'robot.local.json not configured'}). Nothing was stopped or discarded: the robot and the X5 keep recording.\nWhen the top bar shows "robot connected", press it again.` };
    const stop = await actions.runStop({ session });
    if (!stop.parts?.cams || !(stop.parts?.bag || isMapping(dir))) return { ok: false, out: `Could not stop everything, so nothing was discarded.\n\n${stop.out}` };
    const r0 = (readJson(join(dir, 'session.json')) || {}).run || {};
    const D = r0.bagDir && /^\/home\/[A-Za-z0-9._-]+\/robot360_bags\/[A-Za-z0-9._-]+$/.test(r0.bagDir) ? r0.bagDir : null;
    const T = /^\d{9,11}$/.test(r0.camsT || '') ? r0.camsT : null;
    if (!D && !T) return { ok: false, out: `Stopped, but this attempt's robot files are not known (no bag folder or camera time in session.json), so nothing was discarded.\n\n${stop.out}` };
    const C = cams.REMOTE, B = '~/robot360_bags';
    const sh = `${device.elevate()}; C=${C}; B=${B}; ` + (del
      // \${C:?}: the shell stops instead of running rm/mv if C were ever empty; T and D are checked above (digits / bag path)
      ? `${T ? `ls "\${C:?}"/*_t${T}_p* 2>/dev/null | sed 's/^/deleting /'; rm -f "\${C:?}"/*_t${T}_p*; ` : ''}${D ? `echo "deleting ${D}"; SU rm -rf "${D}" "${D}.log"; ` : ''}`
      : `mkdir -p "\${C:?}"/discarded "\${B:?}"/discarded; ${T ? `ls "\${C:?}"/*_t${T}_p* 2>/dev/null | sed 's/^/moving /'; mv "\${C:?}"/*_t${T}_p* "\${C:?}"/discarded/ 2>/dev/null; ` : ''}${D ? `echo "moving ${D}"; SU mv "${D}" "${D}.log" "\${B:?}"/discarded/; ` : ''}`) +
      `echo DONE; df -h $C | tail -1`;
    const r = await ssh(`echo ${Buffer.from(sh).toString('base64')} | base64 -d | bash`, 60000), ok = /^DONE$/m.test(r.out);   // base64: no quoting surprises
    const disc = { at: new Date().toISOString(), deleted: !!del, bagDir: D, camsT: T, x5File: r0.x5File || null };
    setRun(dir, { discarded: [...(r0.discarded || []), disc], started: null, stopped: null, bagDir: null, camsT: null, x5File: null, x5Started: null });
    // X5: kept on the card when the attempt is set aside; deleted (this clip and its .lrv only) when the operator chose delete
    let x5 = '';
    const m = (r0.x5File || '').match(/^VID_(\d{8}_\d{6})_\d{2}_(\d{3})\./);
    if (r0.x5File && !del) x5 = `\nThe X5 clip ${r0.x5File} stays on the X5 card and will not be copied.`;
    else if (r0.x5File && !m) x5 = `\nX5: clip name ${r0.x5File} not recognised, so it was left on the card: delete it on the camera.`;
    else if (m) {
      try {
        const same = new RegExp(`^(VID|LRV)_${m[1]}_\\d{2}_${m[2]}\\.(mp4|insv|lrv)$`, 'i');
        const x = await withX5s(async (o) => {
          const pick = (await o.listAll()).filter(e => same.test(e.name || ''));
          if (!pick.length) return { names: [], left: [] };
          await o.deleteClips(pick.map(e => e.fileUrl));
          const names = pick.map(e => e.name), left = (await o.listAll()).filter(e => names.includes(e.name)).map(e => e.name);
          return { names, left };
        });
        x5 = x.out.left.length ? `\nX5: could not delete ${x.out.left.join(', ')}: delete on the camera.` : `\nX5: ${x.out.names.length ? `deleted ${x.out.names.join(', ')} from the card (checked: gone)` : `${r0.x5File} was not on the card any more`}.`;
      } catch (e) { x5 = `\nX5: not deleted (${e.message}): delete ${r0.x5File} on the camera.`; }
    }
    return { ok, out: `${del ? 'DELETED' : 'SET ASIDE'} this attempt's robot files${del ? '' : ` (in ${C}/discarded and ${B}/discarded on the robot)`}.${x5}\n\n${r.out.trim()}\n\n--- stop ---\n${stop.out}` };
  },
  async camsStart({ session }) {
    const dir = sessionDir(session), c = await cams.start({ cams: 'front,rear' }).catch(e => ({ ok: false, out: e.message }));
    if (c.ok) { setRun(dir, { cams: ['front', 'rear'], camsT: (c.out || '').match(/_t(\d{9,11})_p\d+\.mkv\.part/)?.[1] || null }); CONN.recording = session; }
    return { ok: c.ok, out: c.out };
  },
  async camsStop() { const c = await cams.stop({ cams: 'front,rear' }).catch(e => ({ ok: false, out: e.message })); return { ok: c.ok, out: c.out }; },
  async camsStatus() { const c = await cams.status({ cams: 'front,rear' }).catch(e => ({ ok: false, running: {}, out: e.message })); return { ok: c.ok, running: c.running, out: c.out }; },
  // what the current start recorded, shown before Cancel/Redo deletes or sets it aside
  async runAttempt({ session }) {
    const r = (readJson(join(sessionDir(session), 'session.json')) || {}).run || {};
    return { ok: true, bagDir: r.bagDir || null, camsT: r.camsT || null, camsUtc: r.camsT ? new Date(Number(r.camsT) * 1000).toISOString() : null, x5Started: r.x5Started || null, x5File: r.x5File || null };
  },
  async runStatus() {
    // the X5 too when Bluetooth reaches it (no Wi-Fi hop here: the robot stays reachable)
    const [b, c, x] = await Promise.all([actions.bagStatus(), cams.status({ cams: 'front,rear' }).catch(e => ({ ok: false, running: {}, out: e.message })), bleX5('status')]);
    const running = { bag: !!b.running, front: !!c.running?.front, rear: !!c.running?.rear, x5: x.ok ? x.recording : null };
    const x5line = x.ok ? `X5: ${x.out}` : `X5: not reached over Bluetooth (${x.error}): look for its red light, or Check X5`;
    if (!b.ok && !c.ok && /^ssh:/m.test(`${b.out}\n${c.out}`)) return { ok: false, reachable: false, running, out: `Robot not reachable (no answer from ${hostOf() || 'robot.local.json not configured'}): is the laptop on the robot Wi-Fi?\n\n${b.out}\n${c.out || ''}` };
    const sp = await robotSpace();
    return { ok: b.ok && c.ok, reachable: true, running, space: sp, out: `robot storage: ${sp.text}\npose recording: ${running.bag ? 'RUNNING' : 'not running'}${NAVLOG ? `\nnavigation (read-only log): ${navText(NAVLOG.state())}` : ''}\nfront camera: ${running.front ? 'RUNNING' : 'not running'}\nrear camera: ${running.rear ? 'RUNNING' : 'not running'}\n${x5line}\n\n${b.out}\n${c.out || ''}` };
  },

  // ---- on-board pose recording (runbook section 9, approved by team): ros2 bag record on the NOS, detached so a
  // Wi-Fi drop can't stop it. Only starts/stops that one recording process under ~/robot360_bags; no settings change.
  async bagStart({ session }) {
    const dir = sessionDir(session);
    const r = await ssh(bagScript('start', session), 60000), ok = /^STARTED /m.test(r.out);
    if (ok) setRun(dir, { started: new Date().toISOString(), stopped: null, bagDir: (r.out.match(/^STARTED (\S+)/m) || [])[1] || null });   // the run's window: files are matched to it
    return { ok, out: r.out };
  },
  async bagStatus() { const r = await ssh(bagScript('status'), 40000); return { ok: r.code === 0, running: /^RUNNING /m.test(r.out), out: r.out }; },
  async bagStop({ session = undefined } = {}) {
    const r = await ssh(bagScript('stop'), 90000), ok = /^STOPPED /m.test(r.out);
    if (ok && session) setRun(sessionDir(session), { stopped: new Date().toISOString() });
    return { ok, out: r.out };
  },
  async bagCopy({ session }) {
    const dir = sessionDir(session), robot = join(dir, 'robot'); mkdirSync(robot, { recursive: true });
    const st = await ssh(bagScript('last'), 40000);
    const m = st.out.match(/^LAST (\S+) (\d+) (\d+)/m);
    if (!m || !SAFE_NAME.test(basename(m[1]))) return { ok: false, out: 'No finished on-board recording found.\n' + st.out };
    const scp = await device.download(m[1], robot, false);
    const local = join(robot, basename(m[1])), [ln, lb] = existsSync(local) ? walk(local) : [0, 0];
    const ok = scp.code === 0 && ln === +m[2] && lb === +m[3] && ln > 0;
    return { ok, out: `On-board recording: ${m[1]}\nRobot:  ${m[2]} files, ${m[3]} bytes\nLaptop: ${ln} files, ${lb} bytes  (${local})\n${ok ? 'MATCH - copy complete.' : 'MISMATCH or error - press Copy again.'}\n${scp.out}` };
  },

  // ---- after the run: fill x5\ frontcam\ export\ (originals are only READ and copied, never moved or changed) ----
  async findX5() {
    const drives = [], found = [];
    for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      const root = `${L}:\\`; if (!existsSync(root)) continue;
      if (L === 'G' && !existsSync(join(root, 'DCIM'))) continue;      // Google Drive
      drives.push(root);
      const dcim = join(root, 'DCIM'); if (!existsSync(dcim)) continue;
      for (const d of [dcim, ...safeList(dcim).filter(e => e.isDirectory()).map(e => join(dcim, e.name))])
        for (const e of safeList(d)) if (e.isFile() && /^VID_\d{8}_\d{6}_00_\d+\.insv$/i.test(e.name)) {
          const p = join(d, e.name), st = statSync(p), lrv = lrvFor(p);
          found.push({ path: p, name: e.name, size: st.size, mtime: st.mtime.toISOString(), lrv: lrv && basename(lrv), lrvSize: lrv && statSync(lrv).size });
        }
    }
    found.sort((a, b) => b.name.localeCompare(a.name));
    return { ok: true, drives, found, free: await freeBytes(SESSIONS) };
  },
  async copyIn({ session, what, path }) {             // what: x5 (insv + matching lrv) | frontcam | export
    const dir = sessionDir(session);
    if (job && job.state === 'copying') throw new Error('A copy is already running.');
    if (!path || !existsSync(path) || !statSync(path).isFile()) throw new Error(`No such file: ${path}`);
    const dest = join(dir, { x5: 'x5', frontcam: 'frontcam', export: 'export' }[what] || 'extras');
    const files = [path]; if (what === 'x5') { const l = lrvFor(path); if (l) files.push(l); }
    const total = files.reduce((s, f) => s + statSync(f).size, 0), free = await freeBytes(SESSIONS);
    if (free !== null && free < total + 2e9) throw new Error(`Not enough disk space: need ${gb(total)} plus 2 GB, ${gb(free)} free.`);
    job = { state: 'copying', what, session: basename(dir), stage: `Copying ${basename(files[0])}…`, files: files.map(f => basename(f)), done: 0, total, started: Date.now(), out: '' };
    copyFiles(files, dest, job);                       // runs in the background; the page polls status
    return { ok: true, job: jobView() };
  },
  // Windows "Open file" dialog on this computer, so a file anywhere (phone, controller, Downloads) can be picked by clicking.
  async pickFile({ kind }) {
    const filter = { insv: '360 originals (VID_*.insv)|VID_*.insv|All files|*.*', mp4: 'Video (*.mp4)|*.mp4|All files|*.*' }[kind] || 'All files|*.*';
    const start = kind === 'mp4' ? DOWNLOADS : '';
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Filter = '${filter}'; ` +
      (start ? `$d.InitialDirectory = '${start.replace(/'/g, "''")}'; ` : '') +
      `$d.Title = 'Robot360 wizard: pick the file to copy (it is only read, never changed)'; $f = New-Object System.Windows.Forms.Form; $f.TopMost = $true; ` +
      `if ($d.ShowDialog($f) -eq 'OK') { [Console]::Out.Write($d.FileName) }`;
    const r = await run('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { timeoutMs: 600000 });
    const p = r.out.trim();
    return { ok: !!p && existsSync(p), path: p || null };
  },
  // Front camera: the controller sends it with ShareMe; run 003's file (2026-12-03-15-31-41-1.mp4) arrived in Downloads.
  async recentVideos(n = 6) {
    n = typeof n === 'number' ? n : 6;                 // also called over http with a body object
    const list = safeList(DOWNLOADS).filter(e => e.isFile() && /\.mp4$/i.test(e.name))
      .map(e => { const p = join(DOWNLOADS, e.name), st = statSync(p); return { path: p, name: e.name, size: st.size, mtime: st.mtime.toISOString() }; })
      .sort((a, b) => Date.parse(b.mtime) - Date.parse(a.mtime)).slice(0, n);
    return { ok: true, dir: DOWNLOADS, list };
  },
  // ---- processing and viewing (on the PC that has the files and ffmpeg: the processing computer) ----
  async processStart({ session, redo, force, only }) {     // only: 'stitch' = the Stitch step's button
    const dir = sessionDir(session);
    if (proc.proc) throw new Error(`Already processing ${proc.session}.`);
    const lk = readJson(join(dir, 'processing.json'));
    if (!force && lk && lk.host !== os.hostname() && Date.now() - Date.parse(lk.started) < 3 * 3600e3)
      return { ok: false, otherHost: lk.host, error: `${lk.host} started processing this session at ${new Date(lk.started).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}. Two laptops on the same session would overwrite each other's results.` };
    writeFileSync(join(dir, 'processing.json'), JSON.stringify({ host: os.hostname(), started: new Date().toISOString() }));
    only = only === 'stitch' ? 'stitch' : null;
    const args = [join(PIPE, 'process-session.mjs'), dir, '--no-wait', ...(redo ? ['--redo', only ? 'stitch' : 'all'] : []), ...(only ? ['--only', 'stitch'] : [])];
    const needSqliteFlag = (await sqliteSupport()) === 'flag' && !process.execArgv.includes('--experimental-sqlite');
    const nodeArgs = [...(needSqliteFlag ? ['--experimental-sqlite', '--no-warnings'] : []), ...process.execArgv];
    const p = spawn(process.execPath, [...nodeArgs, ...args], { windowsHide: true, cwd: PIPE });
    Object.assign(proc, { proc: p, session, only, text: '', started: Date.now(), exit: null, result: null });
    const add = d => { proc.text += d; if (proc.text.length > 400000) proc.text = proc.text.slice(-200000); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    p.on('close', code => { proc.exit = code; proc.proc = null; proc.result = lastResult(dir); try { unlinkSync(join(dir, 'processing.json')); } catch { } });
    return { ok: true };
  },
  // Stop ends the stitcher and ffmpeg under it too (taskkill /T), so nothing keeps writing; the next run clears its parts
  // and the unfinished files of this session in process-session's temp folder are deleted once they have stopped
  async processStop() {
    if (!proc.proc) return { ok: true };
    const sess = proc.session, parts = partDir();
    const clean = () => { try { for (const e of readdirSync(parts)) if (e.includes(sess)) rmSync(join(parts, e), { force: true }); } catch { } };
    if (process.platform === 'win32') spawn('taskkill', ['/PID', String(proc.proc.pid), '/T', '/F'], { windowsHide: true }).on('close', () => setTimeout(clean, 1500));
    else { proc.proc.kill(); setTimeout(clean, 1500); }
    return { ok: true };
  },
  async lastResult({ session }) { return { ok: true, result: lastResult(sessionDir(session)) }; },
  // X5 start / stop / status over the camera's Wi-Fi (laptop bench option; the laptop leaves the robot Wi-Fi for ~20 s).
  async x5({ op, session }) {
    const t0 = Date.now(), dir = session ? sessionDir(session) : null;
    // check = Check X5 before the run: recording state over Bluetooth, then battery, card and free space over the X5 Wi-Fi
    // (the X5 has no battery over Bluetooth, 8 Dec); withX5s switches the X5 Wi-Fi on over Bluetooth first if it is off
    const b = ['status', 'start', 'stop', 'check'].includes(op) ? await bleX5(op === 'check' ? 'status' : op) : { ok: false };
    if (b.ok && op !== 'check') {
      if (op === 'start') { X5S.recording = Date.now(); if (dir) setRun(dir, { x5Started: new Date().toISOString(), x5File: null }); }
      if (op === 'stop' && dir && b.file) setRun(dir, { x5File: basename(b.file) });
      return { ok: true, out: `${b.out}${op === 'status' ? '\n(card space is only reported over the X5 Wi-Fi)' : ''}` };
    }
    const note = op === 'check' && b.ok ? `Bluetooth: ${b.out}\n` : b.error ? bleNote(b) + '\n' : '';
    try {
      const r = await withX5s(async (osc) => {
        if (op === 'start') { await osc.startVideo(); X5S.recording = Date.now(); if (dir) setRun(dir, { x5Started: new Date().toISOString(), x5File: null }); return 'X5 recording started'; }
        if (op === 'stop') {
          const s = await osc.stopVideo(); X5S.recording = null; const res0 = s?.results || {}, urls = [].concat(res0._localFileUrls || res0.fileUrls || res0.fileUrl || []);
          if (dir && urls[0]) setRun(dir, { x5File: basename(urls[0]) });
          return `X5 stopped: ${urls.map(u => basename(u)).join(', ') || 'no file named'}`;
        }
        const [i, st] = [await osc.info(), await osc.state()];
        const sp = (await osc.getOptions(['remainingSpace', 'totalSpace']).catch(() => null))?.results?.options || {};   // in KB on the X5
        const free = Number.isFinite(sp.remainingSpace) ? `, ${gb(sp.remainingSpace * 1024)} free${Number.isFinite(sp.totalSpace) ? ` of ${gb(sp.totalSpace * 1024)}` : ''}` : '';
        const cap = st.state?._captureStatus, hm = t => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        if (cap && /idle/i.test(cap)) X5S.recording = null;
        const rec = op === 'check' && b.ok ? (b.recording ? 'X5 recording' : 'X5 not recording') : cap ? (/idle/i.test(cap) ? 'X5 not recording' : `X5 recording (${cap})`) : X5S.recording ? `X5 started by the wizard at ${hm(X5S.recording)} (check its red light)` : 'X5 recording state not reported: look for its red light';
        return `${rec} · battery ${Math.round((st.state?.batteryLevel ?? 0) * 100)}% · card ${st.state?._cardState}${free} · ${i.model} firmware ${i.firmwareVersion}`;
      });
      return { ok: true, ...r, out: `${r.out}\n${note}${r.log.join('\n')}\n(${((Date.now() - t0) / 1000).toFixed(0)} s)` };
    } catch (e) {
      // half an answer: amber, not green (feedback field report "why is this green")
      if (op === 'check' && b.ok) return { ok: true, warn: true, out: `${b.out.replace(/ · Bluetooth.*/, '')} (Bluetooth) · battery and card not read: the X5 Wi-Fi was not reached\n${e.message}${e.log ? '\n' + e.log.join('\n') : ''}` };
      return { ok: false, error: e.message + '\n' + note + (e.log ? e.log.join('\n') : '') };
    }
  },
  // Start today fresh: list (x5 false = skip the X5 card, no Wi-Fi hop), then delete exactly the ticked items that are
  // still today's and still there (listed again first)
  async freshList({ x5 = true } = {}) { return freshScan({ x5 }); },
  async freshDelete({ ids }) {
    const want = new Set([].concat(ids || []));
    if (!want.size) return { ok: false, error: 'Nothing ticked.' };
    if (proc.proc) return { ok: false, error: 'Processing is running: wait for it to finish or stop it first.' };
    // the X5 card is listed when a card clip is ticked, or a ticked session holds X5 originals (to check they stay on the card)
    const needCard = [...want].some(i => i.startsWith('x5:') || (i.startsWith('session:') && SAFE_NAME.test(i.slice(8)) && sessionNeeds(join(SESSIONS, i.slice(8))).x5.length));
    const scan = await freshScan({ x5: needCard, md5: true });
    if (scan.notes.some(n => /recording right now/.test(n))) return { ok: false, error: scan.notes.join('\n') };
    const pick = scan.items.filter(i => want.has(i.id)), out = [], kept = [];
    // 1. device files, against the session folders that stay; 2. sessions, against the device files that stay
    const going = new Set(pick.filter(i => i.id.startsWith('session:')).map(i => i.name));
    const stay = allSessions().filter(s => !going.has(s.name)), devGo = new Set();
    for (const i of pick.filter(i => !i.id.startsWith('session:'))) {
      if (i.copy.ok && going.has(i.copyIn)) i.copy = { ok: false, why: `its copy is in session ${i.copyIn}, which is ticked too` };
      else if (i.where === 'X5 card') i.copy = x5Copy(i, stay);
      if (i.copy.ok) devGo.add(i.where === 'X5 card' ? 'x5:' + i.name : i.name);
      else kept.push(`NOT deleted (no verified copy): ${i.where} ${i.name}: ${i.copy.why}`);
    }
    for (const i of pick.filter(i => i.id.startsWith('session:'))) {
      if (!i.copy.ok) { kept.push(`NOT deleted (no verified copy): session ${i.name}: ${i.copy.why}`); continue; }
      const lost = (i.sources || []).filter(s => devGo.has(s));
      if (lost.length) kept.push(`NOT deleted (no verified copy): session ${i.name}: its originals ${lost.map(s => s.replace(/^x5:/, '')).join(', ')} are being deleted from the ${lost.some(s => s.startsWith('x5:')) ? 'X5 card' : 'robot'}`);
      else {
        const dir = join(SESSIONS, i.name);
        rmSync(dir, { recursive: true, force: true });
        out.push((existsSync(dir) ? 'NOT deleted' : 'deleted') + ': session ' + i.name + ' (' + gb(i.size) + ')');
      }
    }
    const rp = pick.filter(i => i.where === 'Robot' && devGo.has(i.name)).map(i => i.id.slice(6)).filter(p => ROBOT_PATH.test(p));
    if (rp.length) {
      const sh = device.elevate() + "; " + rp.map(p => 'SU rm -rf -- "' + p + '"; [ -e "' + p + '" ] && echo "NOT deleted: robot ' + p + '" || echo "deleted: robot ' + p + '"; ').join('');
      const r = await ssh('echo ' + Buffer.from(sh).toString('base64') + ' | base64 -d | bash', 60000);
      out.push(r.out.trim().replace(/\/home\/[^/]+\//g, '~/') || 'robot: no answer');
    }
    const xp = pick.filter(i => i.where === 'X5 card' && devGo.has('x5:' + i.name));
    if (xp.length) {
      try {
        const r = await withX5s(async o => {
          for (let k = 0; k < xp.length; k += 2) await o.deleteClips(xp.slice(k, k + 2).map(i => i.id.slice(3)));   // 1-4 URLs per call
          const left = new Set((await o.listAll()).map(e => e.name));
          return xp.map(i => (left.has(i.name) ? 'NOT deleted' : 'deleted') + ': X5 ' + i.name + ' (' + gb(i.size) + ', copy in ' + i.copy.copy + ')');
        });
        out.push(...r.out);
      } catch (e) { out.push('X5: NOT deleted (' + e.message.split('\n')[0] + ')'); }
    }
    const gone = want.size - pick.length;
    if (gone) out.push(gone + ' ticked item(s) were no longer there or no longer today\'s: left alone.');
    out.push(...kept);
    return { ok: !out.some(l => /NOT deleted/.test(l)), kept: kept.length, out: out.join('\n'), day: scan.day };
  },
  async checkFolders({ session }) { return folderStatus(sessionDir(session)); },
  async checkFiles({ session }) { return checkFiles(sessionDir(session)); },
  // before Process: what this computer has (ffmpeg, space, the SDK, up-to-date code) and whether Drive has the whole session
  async preflight({ session }) {
    const dir = sessionDir(session), f = folderStatus(dir), row = (name, ok, detail, need = true) => ({ name, ok, detail, need });
    const tool = async t => { const r = await run(t, ['-version'], { timeoutMs: 20000 }); return r.code === 0 ? r.out.split('\n')[0].slice(0, 60) : null; };
    const [ff, fp, sq] = await Promise.all([tool('ffmpeg'), tool('ffprobe'), sqliteSupport()]);
    let sdk = null, sdkErr = ''; try { sdk = findStitcher(); } catch (e) { sdkErr = e.message; }
    const fetch = await run('git', ['fetch', '-q'], { cwd: PIPE, timeoutMs: 30000 }), behind = await run('git', ['rev-list', '--count', 'HEAD..@{u}'], { cwd: PIPE, timeoutMs: 10000 });
    const nBehind = fetch.code === 0 && behind.code === 0 ? Number(behind.out.trim()) : null;
    const missing = f.rows.filter(r => r.need && !r.ok && !/^export/.test(r.name)).map(r => r.name);
    const rows = [
      row('Session files (Google Drive)', !missing.length, missing.length ? `missing: ${missing.join(', ')}. If they are in Drive on the recording laptop, Drive is still bringing them here.` : `all here (${DATA_ROOT})`),
      row('Stitched 360 video', !!f.exportFile || !!sdk, f.exportFile ? basename(f.exportFile) : sdk ? 'Process stitches it (4K) with the SDK on this computer' : 'not yet, and no SDK on this computer (see Try this under Stitch the 360 video)'),
      // the robot's path recording (robot\<session>\*.db3) is read with node:sqlite (lib/bag.mjs); 9 Dec: 22.9 on the laptop
      row('Node.js (reads the robot path)', !!sq || !f.has.bag, sq === 'built-in' ? process.version : sq ? `${process.version}: works (read with --experimental-sqlite); updating is better: winget upgrade OpenJS.NodeJS.LTS` : `${process.version} is too old to read the robot's path recording: winget upgrade OpenJS.NodeJS.LTS, then reopen the wizard`, !!f.has.bag),
      row('ffmpeg and ffprobe', !!(ff && fp), ff && fp ? ff : 'not found: install ffmpeg (winget install Gyan.FFmpeg) and reopen the wizard'),
      ...spaceRows(dir, f),
      ...(() => {
        const miss = robotConfMissing(DATA_ROOT);
        const detail = !miss.length ? `found (${robotConf(DATA_ROOT)})`
          : miss[0] === 'file' ? `missing: put robot.local.json (host, user, password, cameras) in ${dirname(robotConf(DATA_ROOT))} (Drive syncs it to every PC)`
          : `incomplete (${robotConf(DATA_ROOT)}): missing ${miss.join(', ')}`;
        return [row('Robot config file', !miss.length, detail, false)];
      })(),
      row('X5 Wi-Fi file', existsSync(x5Conf(DATA_ROOT)), existsSync(x5Conf(DATA_ROOT)) ? `found (${x5Conf(DATA_ROOT)})` : `missing: put x5.local.json (X5 Wi-Fi name and password) in ${dirname(x5Conf(DATA_ROOT))} (Drive syncs it to every PC)`, false),
      row('Code up to date', nBehind === 0, nBehind == null ? 'could not check (offline?)' : nBehind ? `${nBehind} update(s) waiting: run git pull and reopen the wizard` : 'yes', false),
      row('Insta360 SDK (stitching)', !!sdk, sdk ? `found: ${sdk}` : sdkErr || `not found: put the SDK in ${join(toolsOf(DATA_ROOT), 'Insta360_SDK')} (Drive syncs it), set INSTA360_MEDIASDK, or export in Studio.`, false),
    ];
    return { ok: rows.every(r => r.ok || !r.need), rows, host: os.hostname() };
  },
  // the temp folder for Process on this computer (e.g. on D: when C: is small); empty = Windows' temp folder again
  async setWorkDir({ path }) {
    const p = String(path || '').trim().replace(/^"|"$/g, '');
    if (!p) { saveLocalSettings({ workDir: null }); const w = workDir(); return { ok: true, out: `Process uses Windows' temp folder again: ${w.dir} (${driveOf(w.dir)}, ${gb(freeSync(w.dir))} free).` }; }
    if (!isAbsolute(p)) return { ok: false, error: `Give the full path, with the drive letter, for example D:\\Robot360_temp (not ${p}).` };
    if (onDriveStream(p) || /[\\/](My Drive|Google Drive)([\\/]|$)/i.test(p)) return { ok: false, error: 'Pick a folder on this computer\'s own disk, not in Google Drive: the temp files are big and must not be uploaded.' };
    try { mkdirSync(p, { recursive: true }); const t = join(p, `.robot360_write_test_${process.pid}`); writeFileSync(t, 'ok'); rmSync(t); }
    catch (e) { return { ok: false, error: `Can't write to ${p}: ${e.code || e.message}. Is the drive there?` }; }
    saveLocalSettings({ workDir: resolve(p) });
    return { ok: true, out: `Saved for this computer: Process makes its big temp files in ${resolve(p)} (${driveOf(p)}, ${gb(freeSync(p))} free). It counts from the next Process.` };
  },
  async checkExport({ session }) {
    const dir = sessionDir(session), fs = folderStatus(dir), f = fs.exportFile;
    if (!f) return { ok: false, out: `No .mp4 in ${join(dir, 'export')} (or session.json inputs.export).` };
    const p = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_frames', '-show_entries', 'format=duration', '-of', 'compact', f], { timeoutMs: 120000 });
    const jpg = join(os.tmpdir(), 'export_check.jpg');
    const d = await run('ffmpeg', ['-v', 'error', '-ss', '10', '-i', f, '-frames:v', '1', '-vf', 'scale=1600:-2', '-y', jpg], { timeoutMs: 300000 });
    const v = Object.fromEntries((p.out.match(/(\w+)=([^|\n]+)/g) || []).map(s => s.split('=')));
    // 4K (the SDK default, H.264) or larger; 8K needs H.265 (hardware H.264 stops at 4096 px)
    const w = +v.width, h = +v.height, okSize = w >= 3840 && w === 2 * h, okCodec = v.codec_name === 'hevc' || (v.codec_name === 'h264' && w <= 4096);
    const frameOk = d.code === 0 && existsSync(jpg) && statSync(jpg).size > 10000;
    const ok = p.code === 0 && okCodec && okSize && frameOk;
    return { ok, file: f, frame: frameOk ? readFileSync(jpg).toString('base64') : null,
      out: `${f}\n${p.out.trim()}\n\ncodec ${v.codec_name} ${okCodec ? 'OK' : '(expected h264 at 4K or hevc)'} · ${v.width}x${v.height} ${okSize ? 'OK' : '(expected 3840x1920 or larger, 2:1)'} · ` +
        `fps ${v.r_frame_rate}${v.r_frame_rate === '30000/1001' ? ' OK' : ' (expected 30000/1001)'} · ${(+v.duration / 60).toFixed(1)} min\n` +
        `frame at 10 s: ${frameOk ? 'decodes OK' : 'FAILED ' + d.out.trim()}` };
  },

  async open({ session, what }) {
    const dir = sessionDir(session), extras = join(dir, 'extras'); mkdirSync(extras, { recursive: true });
    const files = {
      notes: ['notes.txt', `Notes - ${basename(dir)}\n`],
      tape: ['tape_measurements.txt', '# name | from - to | metres | tool | nearest stop\n# 1 | door width, plant room | left frame - right frame, at 1.0 m height | 0.915 | tape | stop 4\n'],
      staged: ['staged_changes.txt', '# what | where | nearest stop | photo\n'],
    };
    if (what === 'folder') { spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    if (['x5', 'frontcam', 'export'].includes(what)) { const p = join(dir, what); mkdirSync(p, { recursive: true }); spawn('explorer.exe', [p], { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
    const f = files[what]; if (!f) throw new Error('unknown file');
    const p = join(extras, f[0]); if (!existsSync(p)) writeFileSync(p, f[1]);
    spawn('notepad.exe', [p], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, file: p };
  },

  async saveNotes({ session, fields }) {
    const dir = sessionDir(session), extras = join(dir, 'extras'); mkdirSync(extras, { recursive: true });
    const p = join(extras, 'notes.txt');
    const body = Object.entries(fields || {}).filter(([, v]) => String(v ?? '').trim()).map(([k, v]) => `${k}: ${String(v).trim()}`).join('\n');
    appendFileSync(p, `\n--- ${localStamp()} (capture wizard) ---\n${body}\n`);
    return { ok: true, file: p };
  },
};
export const INFLIGHT = new Map();   // which ones: action name -> how many
// Only work that a restart would cut off halfway holds up Update & restart and Quit (team: "its for dangerous
// actions like creating, deleting or processing. checking is harmless to restart"). These only read, so a restart
// just drops their answer (the page reloads); anything not listed here (copies, collect, new session, map changes,
// recording start/stop, the X5, which may switch this computer's Wi-Fi) still holds it up.
const HARMLESS = new Set(['check', 'activeMap', 'robotMaps', 'mapPicture', 'camsStatus', 'runStatus', 'runAttempt', 'bagStatus', 'viewerLink',
  'lastResult', 'openResult', 'outside', 'freshList', 'checkFolders', 'checkFiles', 'preflight', 'checkExport', 'open', 'recentVideos']);
const RISKY_NAME = { collect: 'collecting the files', copyIn: 'a copy into the session', bagCopy: 'copying the robot recording', copyMap: 'copying the map',
  x5: 'an X5 command (it can switch this computer to the X5 Wi-Fi)', newSession: 'creating a session', editSession: 'changing a session',
  freshDelete: 'deleting files', runStart: 'starting the recording', runStop: 'stopping the recording', runDiscard: 'setting a run aside',
  camsStart: 'starting the cameras', camsStop: 'stopping the cameras', bagStart: 'starting the robot recording', bagStop: 'stopping the robot recording',
  processStart: 'starting processing', processStop: 'stopping processing', mapSave: 'saving a map', mapUse: 'switching the map', mapAlign: 'aligning a map',
  mapAccept: 'accepting a map', setDataRoot: 'setting the data folder', setWorkDir: 'setting the temp folder', saveNotes: 'saving notes', pickFile: 'a file picker' };
const riskyNow = () => [...INFLIGHT.keys()].filter(k => !HARMLESS.has(k));
export const busyNow = () => mappingBusy() ? 'Return to Map the floor and finish mapping first' : proc.proc ? `${proc.only ? 'Stitching' : 'Processing'} ${proc.session} is running` : job && job.state === 'copying' ? 'Files are being copied into the session'
  : CONN.recording || X5S.recording ? 'A run is recording' : riskyNow().length ? `The wizard is still busy with ${riskyNow().map(k => RISKY_NAME[k] || k).join(', ')}` : null;
export { withX5s, x5WifiDownload, folderStatus, jobView };
