// Start today fresh: nothing is deleted before a verified copy exists (Hafiz; tier 1 in the Codex answers, Q15).
//
// The X5 card and the robot hold the originals; a session folder holds the copies Collect made of them. So:
//   - an X5 card clip is deleted only when a session folder that stays (not ticked too) has the same file name with
//     the same size in x5\ (the card can't give a fingerprint without downloading the whole clip);
//   - a robot path recording (a folder in ~/robot360_bags) or camera part (~/robot360_cams) is deleted only when a
//     session folder that stays has the same files with the same sizes and the same MD5 (robot\<name>\ for a
//     recording, frontcam\ rearcam\ or extras\ for a camera part). Anything else on the robot (recorder logs,
//     unfinished parts, set-aside attempts that were never copied) has no copy and is kept;
//   - a session folder is deleted only while every recording in it (X5 original and preview, robot path recording,
//     robot camera parts, controller front camera video) is still in the place it was copied from, with the same size
//     (robot files also the same MD5), and that original is not being deleted in the same go. A session that holds typed
//     notes, a map or other files without a copy elsewhere is kept too, and so is a run that is not collected yet: its
//     session.json says which files on the robot are its own. What the laptop made itself (navigation log,
//     processed viewer, export) goes with the session.
// Device files are decided first, against the sessions that stay; sessions then count only device files that stay.
// So when both copies are ticked, the device copy is kept and the session goes: one copy always remains.
import { existsSync, statSync, readdirSync, readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename } from 'node:path';

export const md5File = f => new Promise((res, rej) => {
  const h = createHash('md5'); createReadStream(f).on('data', d => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
});
const sizeOf = f => { try { const s = statSync(f); return s.isFile() ? s.size : null; } catch { return null; } };
const entries = d => { try { return readdirSync(d, { withFileTypes: true }); } catch { return []; } };

// Every file under dir: [{ rel (forward slashes), size }], sorted.
export function filesUnder(dir, pre = '') {
  const out = [];
  for (const e of entries(dir)) {
    const p = join(dir, e.name), rel = pre ? pre + '/' + e.name : e.name;
    if (e.isDirectory()) out.push(...filesUnder(p, rel));
    else if (e.isFile()) out.push({ rel, size: statSync(p).size });
  }
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

// ---------- the robot side: one bash script, read-only ----------
// paths: absolute robot paths (/home/<user>/robot360_bags/NAME, .../discarded/NAME), ~/robot360_(bags|cams)/NAME, or a
// map folder of the robot (ROBOT_MAPS + NAME).
// Prints, per path, "P\t<path>\tD|F|-" and per file "H\t<path>\t<rel or ->\t<size>\t<md5 or ->". md5 false = sizes only.
export const ROBOT_ITEM = /^((\/home\/[A-Za-z0-9._-]+|~)\/robot360_(bags|cams)(\/discarded)?|\/var\/opt\/robot\/data\/maps)\/[A-Za-z0-9._-]+$/;
export function robotPrintScript(paths, { md5 = true } = {}) {
  const sum = md5 ? '$(md5sum < "$2" | cut -c1-32)' : '-';
  const lines = ['T="$(printf \'\\t\')"',
    `h() { echo "H$T$1$T$3$T$(stat -c %s "$2")$T${sum}"; }`];
  for (const p of paths) {
    if (!ROBOT_ITEM.test(p) || /(^|\/)\.\.?(\/|$)/.test(p)) throw new Error('Not a Robot360 recording path on the robot: ' + p);
    const q = p.replace(/^~\//, '$HOME/');
    lines.push(`q="${q}"; if [ -d "$q" ]; then echo "P$T${p}${'$'}{T}D"; ( cd "$q" && find . -type f -printf '%P\\n' | LC_ALL=C sort | while IFS= read -r r; do h "${p}" "$r" "$r"; done );` +
      ` elif [ -f "$q" ]; then echo "P$T${p}${'$'}{T}F"; h "${p}" "$q" "-"; else echo "P$T${p}$T-"; fi`);
  }
  return lines.join('\n') + '\ntrue\n';
}
// -> Map path -> { path, name, kind: 'dir' | 'file' | null (not there), files: [{ rel, size, md5 }] }
export function parseRobotPrints(out) {
  const m = new Map();
  for (const line of String(out || '').split(/\r?\n/)) {
    const f = line.split('\t');
    if (f[0] === 'P' && f.length === 3) m.set(f[1], { path: f[1], name: basename(f[1]), kind: f[2] === 'D' ? 'dir' : f[2] === 'F' ? 'file' : null, files: [] });
    else if (f[0] === 'H' && f.length === 5 && m.has(f[1]) && /^\d+$/.test(f[3])) m.get(f[1]).files.push({ rel: f[2], size: Number(f[3]), md5: f[4] === '-' ? null : f[4] });
  }
  return m;
}

// ---------- device file -> its copy in a session that stays ----------
// kept: [{ name, dir }] session folders that are not being deleted.
export function x5Copy(clip, kept) {
  if (!clip || !clip.name || !Number.isFinite(clip.size) || clip.size <= 0) return { ok: false, why: 'its size on the card is not known' };
  let near = null;
  for (const s of kept) {
    const f = join(s.dir, 'x5', clip.name), n = sizeOf(f);
    if (n === clip.size) return { ok: true, copy: s.name + '/x5/' + clip.name, how: 'same name and size' };
    if (n !== null) near = `${s.name}/x5/${clip.name} is ${n} bytes, the card has ${clip.size}`;
  }
  return { ok: false, why: near ? 'the copy does not match: ' + near : 'no copy in a session that stays' };
}

// print: from parseRobotPrints. md5 null on either side = sizes only (the list's quick look); the delete always checks MD5.
export async function robotCopy(print, kept, { md5 = md5File, needMd5 = true } = {}) {
  if (!print || !print.kind || !print.files.length) return { ok: false, why: 'not on the robot (or empty)' };
  if (needMd5 && print.files.some(f => !f.md5)) return { ok: false, why: 'no MD5 from the robot' };
  const same = async (local, f) => { const n = sizeOf(local); if (n !== f.size) return n === null ? 'missing' : `${n} bytes, the robot has ${f.size}`; return !f.md5 || (await md5(local)) === f.md5 ? null : 'different content (MD5)'; };
  let near = null;
  for (const s of kept) {
    if (print.kind === 'dir') {
      const d = join(s.dir, 'robot', print.name);
      if (!existsSync(d)) continue;
      let bad = null;
      for (const f of print.files) { const w = await same(join(d, ...f.rel.split('/')), f); if (w) { bad = `${s.name}/robot/${print.name}/${f.rel}: ${w}`; break; } }
      if (!bad) return { ok: true, copy: `${s.name}/robot/${print.name}`, how: `${print.files.length} files, same sizes${needMd5 ? ' and MD5' : ''}` };
      near = bad;
    } else {
      const f = print.files[0];
      for (const sub of ['frontcam', 'rearcam', 'extras']) {
        const local = join(s.dir, sub, print.name);
        if (!existsSync(local)) continue;
        const w = await same(local, f);
        if (!w) return { ok: true, copy: `${s.name}/${sub}/${print.name}`, how: `same size${needMd5 ? ' and MD5' : ''}` };
        near = `${s.name}/${sub}/${print.name}: ${w}`;
      }
    }
  }
  return { ok: false, why: near ? 'the copy does not match: ' + near : 'no copy in a session that stays' };
}

// ---------- session folder -> its recordings, each still at its source? ----------
const X5_FILE = /^(VID|LRV)_\d{8}_\d{6}_\d{2}_\d{3}\.(insv|lrv|mp4)$/i;
const CAM_PART = /^[A-Za-z]+_t\d{9,11}_p\d+\.(mkv|mp4)$/;
const AROUND = /(^|\/)(README\.txt|WHERE FILES GO\.txt|desktop\.ini|Thumbs\.db|\.DS_Store)$/i;   // from the template, Windows or a Mac
// [{ kind: 'x5' | 'robot' | 'front', name, rel (in the session), size?, remote? }]
export function sessionOriginals(dir) {
  const out = [], files = sub => entries(join(dir, sub)).filter(e => e.isFile() && !/\.part$/i.test(e.name) && !AROUND.test(e.name));
  for (const e of files('x5')) out.push({ kind: 'x5', name: e.name, rel: 'x5/' + e.name, size: statSync(join(dir, 'x5', e.name)).size, known: X5_FILE.test(e.name) });
  for (const e of entries(join(dir, 'robot')))
    if (e.isDirectory() && entries(join(dir, 'robot', e.name)).some(f => /\.db3$/i.test(f.name))) out.push({ kind: 'robot', name: e.name, rel: 'robot/' + e.name, remote: '~/robot360_bags/' + e.name });
  for (const sub of ['frontcam', 'rearcam'])
    for (const e of files(sub)) {
      if (!/\.(mp4|mkv)$/i.test(e.name)) continue;
      const size = statSync(join(dir, sub, e.name)).size;
      out.push(CAM_PART.test(e.name) ? { kind: 'robot', name: e.name, rel: sub + '/' + e.name, size, remote: '~/robot360_cams/' + e.name } : { kind: 'front', name: e.name, rel: sub + '/' + e.name, size });
    }
  return out;
}

// What a session's recordings need from the devices: robot paths to print, and whether the X5 card must be listed.
// sources: the same as ids of device items ('x5:<name>', '~/robot360_...'), for "is its original being deleted too?"
export const sessionNeeds = dir => {
  const o = sessionOriginals(dir), robot = o.filter(x => x.kind === 'robot').map(x => x.remote), x5 = o.filter(x => x.kind === 'x5').map(x => x.name);
  return { robot, x5, sources: [...robot, ...x5.map(n => 'x5:' + n)] };
};

// ---------- session folder -> what else it holds that nobody can make again ----------
// Made by the Wizard or Process, or part of every new session.
const MADE = [/^(session|processing|stops|\.source|\.inspection)\.json$/, /^owner\.sqlite(-journal|-wal|-shm)?$/, /^(viewer|export|qa|work|stop-stills)\//, /^robot\/(navstate\.jsonl|nos_info\.txt|cams\.json)$/, /\.part$/i];
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const saved = f => { const text = read(f); try { return JSON.parse(text) || {}; } catch { return text ? { items: [text] } : {}; } };   // unreadable: still somebody's work
const items = d => [d, ...[].concat(d?.earlier || [])].some(x => x?.items?.length);                                          // earlier: made on a map before this one
const TYPED = { 'extras/notes.txt': 'notes', 'extras/staged_changes.txt': 'staged changes', 'extras/tape_measurements.txt': 'tape measurements' };
// lines the Wizard writes around a note, and the first lines of a new file
const OWN_LINES = /^(#|Notes - |--- .+ \(capture wizard\) ---$|(Run|Map|Run redone at|Interrupted attempt): )/;
/** @type {[string, string, (saved: any) => any][]} */
const IN_VIEWER = [
  ['annotations.json', 'notes made in the 360 view', items], ['measurements.json', 'measurements', items], ['rooms.json', 'rooms', items],
  ['camera.json', 'camera height set by hand', d => d.height_m != null || items(d)],
  ['bim/align.json', 'design model placement', d => Object.keys(d).length], ['bim/measurements.json', 'design measurements', items],
];
const isMapDir = d => ['occ_grid.yaml', 'full_cloud.pcd', '.sessions'].some(f => existsSync(join(d, f)));
// Recorded, but not in the session yet. Its session.json is then the only thing that says which run those files are of.
function notCollected(dir) {
  const run = saved(join(dir, 'session.json')).run || {}, names = sub => entries(join(dir, sub)).map(e => e.name);
  const bags = [run.bagDir, ...(run.bagDirs || [])].filter(Boolean), times = [run.camsT, ...(run.camsTs || [])].filter(Boolean), videos = [...names('frontcam'), ...names('rearcam')];
  return [
    (bags.length || run.unsure) && !bags.some(d => names('robot').includes(basename(d))) && 'the path recording',
    times.some(t => !videos.some(n => n.includes(`_t${t}_p`))) && 'the robot cameras',
    (run.x5File || run.x5Started) && !names('x5').some(n => /\.(insv|mp4)$/i.test(n)) && 'the X5 video',
  ].filter(Boolean);
}
// a map's own files: the LAS file is made from its point cloud (pcd-to-las.mjs)
const mapFiles = d => filesUnder(d).filter(f => !AROUND.test(f.rel) && f.rel !== basename(d) + '.las');
// maps: name -> [{ dir, where }], folders that may hold the same map (the map library, the sessions that stay).
// -> { only: what has no copy, such as ['notes', '2 other files (extras/photo.jpg, ...)'], maps: [{ name, where }],
//      waiting: recordings that are not in the session yet }.
// where: the place with a copy of that map, or null. mapsLeft then looks for it on the robot.
export async function sessionExtras(dir, { maps = /** @type {(name: string) => { dir: string, where: string }[]} */ (() => []), md5 = md5File, needMd5 = true } = {}) {
  const only = [], held = [], mine = sessionOriginals(dir).map(o => o.rel), all = filesUnder(dir);
  for (const [rel, what] of Object.entries(TYPED))
    if (read(join(dir, rel)).split(/\r?\n/).some(l => l.trim() && !OWN_LINES.test(l))) only.push(what);
  for (const [file, what, has] of IN_VIEWER) if (has(saved(join(dir, 'viewer', 'data', file)))) only.push(what);
  for (const e of entries(join(dir, 'robot'))) {
    const d = join(dir, 'robot', e.name); if (!e.isDirectory() || !isMapDir(d)) continue;
    mine.push('robot/' + e.name);
    const files = mapFiles(d), same = async (a, f) => sizeOf(a) === f.size && (!needMd5 || (await md5(a)) === (await md5(join(d, ...f.rel.split('/')))));
    let where = null;
    for (const c of maps(e.name)) {
      let ok = files.length > 0;
      for (const f of files) if (!await same(join(c.dir, ...f.rel.split('/')), f)) { ok = false; break; }
      if (ok) { where = c.where; break; }
    }
    held.push({ name: e.name, where });
  }
  const rest = all.filter(f => !TYPED[f.rel] && !AROUND.test(f.rel) && !MADE.some(re => re.test(f.rel)) && !mine.some(m => f.rel === m || f.rel.startsWith(m + '/')));
  if (rest.length) only.push(`${rest.length} other file${rest.length === 1 ? '' : 's'} (${rest.slice(0, 3).map(f => f.rel).join(', ')}${rest.length > 3 ? ', …' : ''})`);
  return { only, maps: held, waiting: notCollected(dir) };
}
// The robot keeps its own maps, so a map without another copy may still be there. A copy that broke off holds fewer files
// than the robot: nothing is lost with it.
export const ROBOT_MAPS = '/var/opt/robot/data/maps/';
export async function mapsLeft(dir, maps, robot, opt) {
  const left = { lost: [], unread: false, places: new Set() };
  for (const m of maps) {
    const p = !m.where && robot?.get(ROBOT_MAPS + m.name), rels = new Set(mapFiles(join(dir, 'robot', m.name)).map(f => f.rel));
    if (m.where) left.places.add(m.where);
    else if (!robot) left.unread = true;
    else if (!p?.kind) left.lost.push('map ' + m.name);
    else if (rels.size && [...rels].every(rel => p.files.some(f => f.rel === rel)) && (await robotCopy({ ...p, files: p.files.filter(f => rels.has(f.rel)) }, [{ name: basename(dir), dir }], opt)).ok) left.places.add('the robot');
    else left.lost.push(`map ${m.name} (it differs from the one on the robot)`);
  }
  return left;
}

// card: Map name -> size of everything on the X5 card, or null when the card was not listed.
// robot: Map from parseRobotPrints (keyed by the ~/ paths of sessionNeeds), or null when the robot was not reached.
// going: Set of 'x5:<name>' and robot paths ('~/robot360_...' form) of device files being deleted in the same go.
// downloads: the folder the controller's front camera videos come from. extras: from sessionExtras.
// -> { ok, state, count (recordings), maps, places, why }. state: 'safe' (every recording was found where it came from, nothing else is
// lost), 'unchecked' (a place could not be read) or 'only' (something in it has no copy). Only 'safe' is ok.
export async function sessionCopy(dir, { card = null, robot = null, going = new Set(), downloads = null, extras = /** @type {{ only: string[], maps: any[], waiting?: string[] }} */ ({ only: [], maps: [] }), md5 = md5File, needMd5 = true } = {}) {
  const missing = [], unread = new Set(), places = new Set(), all = sessionOriginals(dir);
  for (const o of all) {
    if (o.kind === 'x5') {
      if (!o.known) { missing.push(`${o.rel}: not an X5 card file name, so its source can't be checked`); continue; }
      if (!card) { unread.add('the X5 card was not listed'); continue; }
      if (going.has('x5:' + o.name)) { missing.push(`${o.rel}: the card copy is ticked too`); continue; }
      if (card.get(o.name) !== o.size) missing.push(`${o.rel}: ${card.has(o.name) ? `the card has ${card.get(o.name)} bytes, the session ${o.size}` : 'not on the X5 card any more'}`);
      else places.add('the X5 card');
    } else if (o.kind === 'robot') {
      if (!robot) { unread.add('the robot was not reached'); continue; }
      if (going.has(o.remote)) { missing.push(`${o.rel}: the robot copy is ticked too`); continue; }
      const p = robot.get(o.remote);
      if (!p || !p.kind) { missing.push(`${o.rel}: not on the robot any more`); continue; }
      const r = await robotCopy(p, [{ name: basename(dir), dir }], { md5, needMd5 });
      const added = p.kind === 'dir' ? filesUnder(join(dir, o.rel)).filter(f => !AROUND.test(f.rel) && !/\.db3-(wal|shm|journal)$/i.test(f.rel) && !p.files.some(x => x.rel === f.rel)) : [];
      if (!r.ok) missing.push(`${o.rel}: ${r.why.replace(/^the copy does not match: /, 'differs from the robot: ')}`);
      else if (added.length) missing.push(`no other copy of ${o.rel}/${added[0].rel}${added.length > 1 ? ` and ${added.length - 1} more` : ''}`);
      else places.add('the robot');
    } else {
      const src = downloads && join(downloads, o.name);
      if (!src || sizeOf(src) !== o.size) missing.push(`${o.rel}: not in Downloads with the same size`);
      else places.add('Downloads');
    }
  }
  const left = await mapsLeft(dir, extras.maps, robot, { md5, needMd5 }), only = [...extras.only, ...left.lost];
  for (const p of left.places) places.add(p);
  if (left.unread) unread.add('the robot was not reached');
  const waiting = extras.waiting || [];
  const state = missing.length || only.length || waiting.length ? 'only' : unread.size ? 'unchecked' : 'safe';
  const why = [waiting.length ? 'not collected yet: ' + waiting.join(', ') : '', only.length ? 'no other copy of ' + only.join(', ') : '', missing.join('; '), unread.size ? 'not checked: ' + [...unread].join(', ') : ''].filter(Boolean).join('; ');
  return { ok: state === 'safe', state, count: all.length, maps: extras.maps.length, places: [...places], ...(why && { why }) };
}
