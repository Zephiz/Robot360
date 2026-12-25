// feedback-store.mjs - the Feedback button's items (): someone using the viewer, the site viewer or the
// Capture Wizard drags a box around what they mean, writes a note, and it is saved here with where they were (run,
// video time, mode, view, browser, screen). A later Claude session reads the open items and answers each one.
//
// Folder: <data folder>/feedback/  (Sync_Workspace/feedback, so every PC and every session sees the same)
//   <id>.json        the item as sent: note, kind, name (typed, optional), context, server facts. Never changed.
//   <id>.jpg         the screenshot (JPEG, at most 1600 px across, about 100-300 KB)
//   <id>.a1.jpg ...  more pictures with the note: snips kept with + on other pages, or pictures attached from the
//                    person's device: at most MAX_ATTACH. item.pictures says where each came from.
//   <id>.reply.json  the answer, when there is one: { status, reply, by, at }. A separate file, so answering never
//                    rewrites the item (Drive copies of one file edited on two PCs conflict) and a cloud session can
//                    answer by adding a file through the Drive connector.
//   history/         the person edited an item (edit or delete from Sent earlier): the version before,
//                    <id>.<time>.json, and any picture taken off it, <id>.<time>.<picture>. The item gets "edited".
//                    An item edited after its answer counts as open again (the answer is kept, marked earlier).
//   deleted/         an item the person deleted, with its pictures and answer (moved, not erased: it can be put back)
// Snips kept with + (one item can hold snips from the wizard, the site, the 360 view, compare) wait in
// <app home>/feedback-kept/<device>/ until the note is sent: on this PC only, not on Drive, one list per device
// (this PC's browsers share one; each guest on a shared link has their own until that link stops), so a snip kept on
// the wizard is there on the site viewer.
// Used by viewer-template/serve.mjs (copied with it into each session's viewer, so no imports outside this folder),
// site-viewer/serve.mjs (including Wizard).
// The browser side is feedback.js.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, statSync, createReadStream, rmSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { readBody, json as sendJson } from './http.mjs';

// This app's own folder on this PC (R360_HOME, else ~/.robot360). Machine-local things (kept snips, picture cache,
// tools) live here, never in the system temp folder or %LOCALAPPDATA%\Robot360, which the original app also uses.
export const APP = 'robot360';
export const appHome = () => resolve(process.env.R360_HOME || join(os.homedir(), '.robot360'));

// What an answer can say. "open" is no answer yet.
export const STATUSES = {
  open: 'Not answered yet',
  fixed: 'Fixed: it was wrong and now works',
  improved: 'Improved: changed to work better',
  explained: 'Explained: works as meant, here is why',
  duplicate: 'Already there: the feature exists (the reply says where)',
  'hard-to-find': 'Hard to find: it exists but not where it was looked for (moved or made easier to find, or the reply says where)',
  minimal: 'A minimal version covers it for now; the fuller request is kept for later',
  'too-big': 'Too big to build straight away: planned separately (the reply says where)',
};
export const KINDS = { problem: 'Something is wrong', idea: 'Idea or wish', question: 'Question' };
const ID = /^fb-\d{8}-\d{6}-[a-z0-9]{4}$/;
export const isId = s => ID.test(String(s || ''));

// The folder: R360_FEEDBACK if set, else <data folder>/feedback.
export const feedbackDir = dataRoot => process.env.R360_FEEDBACK || join(dataRoot, 'feedback');

// The code version the server runs (short commit and date), once per folder; null outside a git clone.
const commits = new Map();
export function codeVersion(dir) {
  if (!dir) return null;
  if (!commits.has(dir)) {
    let v = null;
    try {
      const out = execFileSync('git', ['-C', dir, 'log', '-1', '--format=%h %cs %s'], { timeout: 4000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      const m = /^(\S+) (\S+) (.*)$/.exec(out); if (m) v = { commit: m[1], date: m[2], subject: m[3].slice(0, 100) };
    } catch { }
    commits.set(dir, v);
  }
  return commits.get(dir);
}

const pad = n => String(n).padStart(2, '0');
function newId(d = new Date()) {
  return `fb-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${randomBytes(3).toString('hex').slice(0, 4)}`;
}
function writeAtomic(file, data) { const tmp = file + '.part'; writeFileSync(tmp, data); renameSync(tmp, file); }
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
// IDs sort by submission time. Count deleted slots too, without reading deleted notes
// or writing a shared counter that two Drive clients could overwrite.
function feedbackIds(dir, active = readdirSync(dir)) {
  const deleted = join(dir, 'deleted');
  const files = existsSync(deleted) ? active.concat(readdirSync(deleted)) : active;
  return [...new Set(files.filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(isId))].sort();
}
const str = (v, n) => String(v == null ? '' : v).replace(/\r\n/g, '\n').slice(0, n);
// the page's context: plain values only, kept small
function cleanContext(c, depth = 0) {
  if (c == null || depth > 4) return null;
  if (typeof c === 'number') return Number.isFinite(c) ? c : null;
  if (typeof c === 'boolean') return c;
  if (typeof c === 'string') return c.slice(0, 500);
  if (Array.isArray(c)) return c.slice(0, 20).map(v => cleanContext(v, depth + 1));
  if (typeof c === 'object') { const o = {}; for (const [k, v] of Object.entries(c).slice(0, 60)) o[String(k).slice(0, 40)] = cleanContext(v, depth + 1); return o; }
  return null;
}

// Save one item. body: { note, kind, name, context, image: 'data:image/jpeg;base64,...' (optional),
//   attachments: [ 'data:image/jpeg;base64,...', ... ] (optional, at most MAX_ATTACH),
//   context.added: [ { from: 'snip' | 'file', page, where, link, at, name, caption }, ... ] one per attachment,
//   imageCaption: a caption for the marked picture (optional) }
// Captions ("attaching captions to the images" for changes across places): one short line per picture,
// typed by the person, kept in pictures[<name>].caption and imageCaption.
export const MAX_ATTACH = 8;
const PIC = /^fb-[0-9a-z-]+\.a\d{1,2}\.jpg$/;
// a picture's details: where it came from, its caption, and (snips) the page as it was: view, mode, open menus, device,
// the browser's last errors, the code version (stored with the item, not shown in the box)
const infoOf = (a, code) => {
  const o = {}; if (!a || typeof a !== 'object') return o;
  for (const k of ['from', 'page', 'where', 'link', 'at', 'name', 'region']) if (a[k] != null) o[k] = str(a[k], 500);
  const c = str(a.caption, 300).trim(); if (c) o.caption = c;
  const x = a.context && typeof a.context === 'object' ? cleanContext(a.context) : null;
  if (x) { if (code && !x.code) x.code = cleanContext(code); o.context = x; }
  return o;
};
const jpeg = v => typeof v === 'string' && v.startsWith('data:image/jpeg;base64,') ? Buffer.from(v.slice(23), 'base64') : null;
const isJpeg = b => b && b[0] === 0xff && b[1] === 0xd8;
export function saveFeedback(dir, body, server = {}) {
  const note = str(body && body.note, 4000).trim();
  const image = body ? jpeg(body.image) : null;
  const extra = (body && Array.isArray(body.attachments) ? body.attachments : []).map(jpeg).filter(Boolean);
  if (body && Array.isArray(body.attachments) && body.attachments.length > MAX_ATTACH) throw Object.assign(new Error(`at most ${MAX_ATTACH} added pictures`), { code: 400 });
  if (!note && !image && !extra.length) throw Object.assign(new Error('write a note or add a picture'), { code: 400 });
  if (image && !isJpeg(image)) throw Object.assign(new Error('the picture is not a JPEG'), { code: 400 });
  if (extra.some(b => !isJpeg(b))) throw Object.assign(new Error('an added picture is not a JPEG'), { code: 400 });
  mkdirSync(dir, { recursive: true });
  let id = newId(); while (existsSync(join(dir, id + '.json'))) id = newId();
  const item = {
    version: 1, id, number: feedbackIds(dir).length + 1, created: new Date().toISOString(),
    kind: KINDS[body.kind] ? body.kind : 'problem',
    note, name: str(body.name, 80).trim(),   // typed by the person, never filled in
    image: image ? id + '.jpg' : null,
    ...(image && str(body.imageCaption, 300).trim() ? { imageCaption: str(body.imageCaption, 300).trim() } : {}),
    attachments: extra.map((_, i) => `${id}.a${i + 1}.jpg`),
    pictures: Object.fromEntries(extra.map((_, i) => [`${id}.a${i + 1}.jpg`, infoOf(body.context && Array.isArray(body.context.added) ? body.context.added[i] : null, server.code)])),
    // each picture's own context is under pictures, not repeated here
    context: cleanContext(body.context && Array.isArray(body.context.added) ? { ...body.context, added: body.context.added.map(a => { if (!a || typeof a !== 'object') return a; const { context, ...r } = a; return r; }) } : body.context) || {},
    server: { ...server, host: os.hostname() },
  };
  if (image) writeAtomic(join(dir, id + '.jpg'), image);
  extra.forEach((b, i) => writeAtomic(join(dir, `${id}.a${i + 1}.jpg`), b));
  writeAtomic(join(dir, id + '.json'), JSON.stringify(item, null, 1));
  return item;
}

// Every item with its answer (newest first). filter: { status: 'open' | 'answered' | <a status> | 'all' }
export function listFeedback(dir, { status = 'all' } = {}) {
  if (!existsSync(dir)) return [];
  const out = [];
  const groups = new Map(), files = readdirSync(dir);
  const slots = new Map(feedbackIds(dir, files).map((id, i) => [id + '.json', i + 1]));
  for (const file of files) {
    if (!slots.has(file)) continue;
    const it = readJson(join(dir, file)); if (!it || it.id !== file.slice(0, -5)) continue;
    // Older submissions have no stored number. Leave their files and replies untouched.
    if (!Number.isSafeInteger(it.number) || it.number < 1) it.number = slots.get(file);
    if (!groups.has(it.number)) groups.set(it.number, []);
    groups.get(it.number).push(it);
    const r = readJson(join(dir, it.id + '.reply.json'));
    it.status = r && STATUSES[r.status] ? r.status : 'open';
    it.answer = r && STATUSES[r.status] ? r : null;
    // edited after its answer: open again, the answer kept as the earlier one
    if (it.answer && it.status !== 'open' && it.edited && String(it.edited) > String(it.answer.at || '')) { it.status = 'open'; it.answer = { ...it.answer, earlier: true }; it.editedAfterAnswer = true; }
    if (it.image && !existsSync(join(dir, it.image))) it.image = null;
    it.attachments = (Array.isArray(it.attachments) ? it.attachments : []).filter(a => PIC.test(a) && a.startsWith(it.id + '.') && existsSync(join(dir, a)));
    out.push(it);
  }
  // Offline PCs can independently reserve the same number. Disambiguate before filtering.
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    const short = new Set(group.map(it => it.id.slice(-4))).size === group.length;
    for (const it of group) it.numberSuffix = short ? it.id.slice(-4) : it.id.slice(3);
  }
  out.sort((a, b) => String(b.created).localeCompare(String(a.created)));
  return out.filter(it => status === 'all' || (status === 'answered' ? it.status !== 'open' : it.status === status));
}
export const getFeedback = (dir, id) => isId(id) ? listFeedback(dir).find(it => it.id === id) || null : null;

// Answer an item (or open it again with status 'open'): writes <id>.reply.json, the item itself is not touched.
export function answerFeedback(dir, id, { status, reply = '', by = '' }) {
  if (!isId(id) || !existsSync(join(dir, id + '.json'))) throw Object.assign(new Error(`no feedback item ${id} in ${dir}`), { code: 404 });
  if (!STATUSES[status]) throw Object.assign(new Error(`status must be one of: ${Object.keys(STATUSES).join(', ')}`), { code: 400 });
  const F = join(dir, id + '.reply.json');
  if (status === 'open') {
    const old = readJson(F); if (old) writeAtomic(F.replace(/\.reply\.json$/, `.reply.${Date.now()}.old.json`), JSON.stringify(old, null, 1));
    writeAtomic(F, JSON.stringify({ version: 1, status: 'open', reply: str(reply, 4000), by: str(by, 200), at: new Date().toISOString() }, null, 1));
    return getFeedback(dir, id);
  }
  if (!String(reply).trim()) throw Object.assign(new Error('write a reply: what changed, why it stays, or where the feature is'), { code: 400 });
  writeAtomic(F, JSON.stringify({ version: 1, status, reply: str(reply, 4000).trim(), by: str(by, 200).trim(), at: new Date().toISOString() }, null, 1));
  return getFeedback(dir, id);
}

// The person changes an item they sent (): the note, what kind it is, the name, pictures taken off
// (remove: picture file names, the marked part included) and pictures added (add: JPEG data URLs, addInfo: where each
// came from). The version before and the pictures taken off go to history/, so nothing is lost.
export function editFeedback(dir, id, body = {}) {
  const F = join(dir, id + '.json'), it = isId(id) && existsSync(F) ? readJson(F) : null;
  if (!it) throw Object.assign(new Error(`no feedback item ${id}`), { code: 404 });
  const add = (Array.isArray(body.add) ? body.add : []).map(jpeg);
  if (add.some(b => !isJpeg(b))) throw Object.assign(new Error('an added picture is not a JPEG'), { code: 400 });
  const remove = new Set((Array.isArray(body.remove) ? body.remove : []).map(String));
  const keep = (Array.isArray(it.attachments) ? it.attachments : []).filter(a => !remove.has(a));
  if (keep.length + add.length > MAX_ATTACH) throw Object.assign(new Error(`at most ${MAX_ATTACH} added pictures`), { code: 400 });
  const next = { ...it };
  if (body.note !== undefined) next.note = str(body.note, 4000).trim();
  if (body.kind !== undefined && KINDS[body.kind]) next.kind = body.kind;
  if (body.name !== undefined) next.name = str(body.name, 80).trim();
  if (next.image && remove.has(next.image)) next.image = null;
  if (!next.note && !next.image && !keep.length && !add.length) throw Object.assign(new Error('keep a note or a picture (or delete the item)'), { code: 400 });
  const H = join(dir, 'history'), stamp = new Date().toISOString().replace(/[:.]/g, '-');
  mkdirSync(H, { recursive: true });
  writeAtomic(join(H, `${id}.${stamp}.json`), JSON.stringify(it, null, 1));
  for (const n of [it.image, ...(it.attachments || [])]) if (n && remove.has(n) && existsSync(join(dir, n))) renameSync(join(dir, n), join(H, `${id}.${stamp}.${n}`));
  const pictures = { ...(it.pictures || {}) }; for (const n of remove) delete pictures[n];
  // new numbers after every number the item ever had: a picture taken off never has its name reused
  const num = n => +((/\.a(\d+)\.jpg$/.exec(n) || [])[1] || 0);
  const used = new Set([...keep, ...readdirSync(dir).filter(n => n.startsWith(id + '.a'))]);
  let k = Math.max(0, it.lastPic || 0, ...(it.attachments || []).map(num)) + 1;
  const names = add.map((b, i) => {
    while (used.has(`${id}.a${k}.jpg`) || existsSync(join(dir, `${id}.a${k}.jpg`))) k++;
    const n = `${id}.a${k}.jpg`; used.add(n); writeAtomic(join(dir, n), b);
    pictures[n] = infoOf(Array.isArray(body.addInfo) ? body.addInfo[i] : null); return n;
  });
  // captions: { <picture name>: 'text' } for pictures it keeps (the marked one included); '' takes a caption off
  if (body.captions && typeof body.captions === 'object') for (const [n, v] of Object.entries(body.captions)) {
    const c = str(v, 300).trim();
    if (n === next.image) { if (c) next.imageCaption = c; else delete next.imageCaption; }
    else if (keep.includes(n)) { pictures[n] = { ...(pictures[n] || {}) }; if (c) pictures[n].caption = c; else delete pictures[n].caption; }
  }
  if (!next.image) delete next.imageCaption;
  next.attachments = [...keep, ...names]; next.pictures = pictures; next.lastPic = Math.max(k - 1, it.lastPic || 0, ...(it.attachments || []).map(num));
  next.edited = new Date().toISOString(); next.edits = (it.edits || 0) + 1;
  writeAtomic(F, JSON.stringify(next, null, 1));
  return getFeedback(dir, id);
}
// The person deletes an item: it and its pictures and answer move to deleted/ (they can be moved back by hand).
export function deleteFeedback(dir, id) {
  if (!isId(id) || !existsSync(join(dir, id + '.json'))) throw Object.assign(new Error(`no feedback item ${id}`), { code: 404 });
  const D = join(dir, 'deleted'); mkdirSync(D, { recursive: true });
  const files = readdirSync(dir).filter(n => n.startsWith(id + '.'));
  for (const n of files.filter(n => n !== id + '.json')) renameSync(join(dir, n), join(D, n));
  renameSync(join(dir, id + '.json'), join(D, id + '.json'));   // the item last: a half-done delete still lists it
  return { id, moved: files.length, to: D };
}

// ---------------------------------------------------------------- snips kept with + (not sent yet)
export const keptRoot = () => process.env.R360_FEEDBACK_KEPT || join(appHome(), 'feedback-kept');
// which device: this PC (any of its addresses on loopback), a phone or laptop on the network, an outside visitor
export function deviceKey(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return 'outside-' + String(cf).replace(/[^0-9a-fA-F]/g, '-').slice(0, 60);
  const a = String(req.socket && req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!a || a === '::1' || /^127\./.test(a)) return 'this-pc';
  return 'ip-' + a.replace(/[^0-9a-fA-F]/g, '-').slice(0, 60);
}
const keptDir = key => join(keptRoot(), key);
export function listKept(key) {
  const D = keptDir(key), L = readJson(join(D, 'kept.json'));
  return (Array.isArray(L) ? L : []).filter(s => s && /^k\d+$/.test(s.id) && existsSync(join(D, s.id + '.jpg')));
}
export function addKept(key, body = {}, code = null) {   // code: the server's code version, kept with the snip
  const b = jpeg(body.image); if (!isJpeg(b)) throw Object.assign(new Error('the snip is not a JPEG'), { code: 400 });
  const L = listKept(key); if (L.length >= MAX_ATTACH) throw Object.assign(new Error(`at most ${MAX_ATTACH} snips with one note: send this one first`), { code: 400 });
  const D = keptDir(key); mkdirSync(D, { recursive: true });
  let n = L.reduce((m, s) => Math.max(m, +s.id.slice(1)), 0) + 1;
  // from: a snipped area, or a picture attached, pasted or dropped in the note box (they all wait together)
  const from = ['file', 'pasted', 'dropped'].includes(body.info && body.info.from) ? body.info.from : 'snip';
  const s = { id: 'k' + n, ...infoOf({ ...(body.info || {}), from }, code), at: new Date().toISOString() };
  writeAtomic(join(D, s.id + '.jpg'), b); L.push(s); writeAtomic(join(D, 'kept.json'), JSON.stringify(L, null, 1));
  return L;
}
export function captionKept(key, sid, caption) {   // a caption typed under a kept snip, sent with it
  const D = keptDir(key), L = listKept(key), s = L.find(q => q.id === sid);
  if (!s) throw Object.assign(new Error('no snip ' + sid), { code: 404 });
  const c = str(caption, 300).trim(); if (c) s.caption = c; else delete s.caption;
  writeAtomic(join(D, 'kept.json'), JSON.stringify(L, null, 1));
  return L;
}
export function dropKept(key, sid) {
  const D = keptDir(key);
  if (!sid) { rmSync(D, { recursive: true, force: true }); return []; }
  const L = listKept(key).filter(s => s.id !== sid);
  try { unlinkSync(join(D, sid + '.jpg')); } catch { }
  if (existsSync(D)) writeAtomic(join(D, 'kept.json'), JSON.stringify(L, null, 1));
  return L;
}
// A link stopped: what its guests kept and never sent goes, and so does anything a guest left behind over a day ago.
export function forgetGuests(link) {
  const root = keptRoot();
  try {
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      if (!name.startsWith(link) && !(/^(?:ip|wifi|outside)-/.test(name) && statSync(join(root, name)).mtimeMs < Date.now() - 86400e3)) continue;
      rmSync(join(root, name), { recursive: true, force: true }); keptBytes.delete(name);
    }
  } catch (e) { console.warn('Unsent guest pictures were not cleared:', e.message); }
}

// What the browser's list shows (no server facts but the link it came through, no context beyond the place).
const brief = it => ({ id: it.id, number: it.number, numberSuffix: it.numberSuffix, created: it.created, kind: it.kind, note: it.note, name: it.name, via: (it.server && it.server.via) || null, image: !!it.image, attachments: it.attachments.length, status: it.status,
  pics: [...(it.image ? [it.image] : []), ...it.attachments], imageName: it.image || null,
  picInfo: Object.fromEntries(it.attachments.map(a => { const { context, ...f } = (it.pictures && it.pictures[a]) || {}; return [a, f]; })),   // not the stored context
  captions: Object.fromEntries([...(it.image && it.imageCaption ? [[it.image, it.imageCaption]] : []), ...it.attachments.filter(a => it.pictures && it.pictures[a] && it.pictures[a].caption).map(a => [a, it.pictures[a].caption])]),
  edited: it.edited || null, editedAfterAnswer: !!it.editedAfterAnswer,
  statusText: STATUSES[it.status], answer: it.answer ? { reply: it.answer.reply, at: it.answer.at, earlier: !!it.answer.earlier } : null,
  page: it.context && (it.context.page || ''), where: it.context && (it.context.where || '') });

// The HTTP side, the same for the three servers. Returns true when it answered the request.
//   POST /api/feedback            save one (JSON, at most 8 MB)
//   GET  /api/feedback            all workspace feedback, newest first, with replies
//   GET  /api/feedback/<id>.jpg   its screenshot;  /api/feedback/<id>.a<n>.jpg  a picture added to it
//   PUT  /api/feedback/<id>       edit it: { note, kind, name, remove: [picture names], add: [JPEG data URLs], addInfo }
//   DELETE /api/feedback/<id>     delete it (moved to deleted/). Neither through an outside link.
//   GET  /api/feedback/kept       this device's kept snips;  GET /api/feedback/kept/<k>.jpg  one of them
//   POST /api/feedback/kept       keep one { image, info: { page, where, link, caption } };  DELETE /api/feedback/kept[/<k>]
//   PATCH /api/feedback/kept/<k>  its caption { caption }
// guest: the device key of someone on a shared link. They can send and keep their own snips, nothing else.
// dir: () => folder, or null when there is no data folder (the reply says so and nothing is written)
// network: who a guest's limits are counted for (outside.mjs). Counted since the program started, except items.
export const GUEST_LIMITS = { items: 20, each: 40e6, bytes: 200e6 };   // notes in an hour and bytes from one network; bytes from all guests (sent, and again for what waits)
const sent = new Map(), sentBytes = new Map(), keptBytes = new Map(); let guestBytes = 0;   // by network, but keptBytes by device
const refuse = m => Object.assign(new Error(m), { code: 429 });
const weight = bytes => Math.max(bytes, 10e3);   // a small note still takes room and attention
function guestRoom(network, bytes = 0) {
  for (const [k, times] of sent) { const recent = times.filter(t => t > Date.now() - 3600e3); if (recent.length) sent.set(k, recent); else sent.delete(k); }
  if ((sent.get(network) || []).length >= GUEST_LIMITS.items) throw refuse(`${GUEST_LIMITS.items} notes were sent from your network in the last hour, the most a shared link takes. Try again later.`);
  if ((sentBytes.get(network) || 0) + weight(bytes) > GUEST_LIMITS.each || guestBytes + weight(bytes) > GUEST_LIMITS.bytes) throw refuse('This link takes no more feedback for now. Tell the person who shared it.');
}
function guestSent(network, bytes) {
  sent.set(network, [...(sent.get(network) || []), Date.now()]);
  sentBytes.set(network, (sentBytes.get(network) || 0) + weight(bytes)); guestBytes += weight(bytes);
}
// Kept snips count only while they wait, so keeping and removing them uses nothing up. What waits has the same limits.
function keptRoom(network, device, bytes) {
  let own = weight(bytes) + keptSize(device), all = own;
  for (const [k, v] of keptBytes) if (k !== device) { all += v.bytes; if (v.network === network) own += v.bytes; }
  if (own > GUEST_LIMITS.each) throw refuse('Too many pictures are waiting to be sent from your network. Send or remove some first.');
  if (all > GUEST_LIMITS.bytes) throw refuse('This link takes no more pictures for now. Send your note without them.');
}
const keptSize = device => listKept(device).reduce((n, s) => n + weight(statSync(join(keptDir(device), s.id + '.jpg')).size), 0);
function countKept(network, device) { const bytes = keptSize(device); if (bytes) keptBytes.set(device, { network, bytes }); else keptBytes.delete(device); }
export async function feedbackApi(req, res, url, { dir, server = {}, noDir = '', guest = '', network = guest }) {
  const p = url.pathname;
  if (p !== '/api/feedback' && !p.startsWith('/api/feedback/')) return false;
  const json = (code, obj) => sendJson(res, code, obj);
  const D = typeof dir === 'function' ? dir() : dir;
  try {
    // snips kept with + wait in this PC's temp folder, so keeping one works before a data folder is set (
    // "Not kept" in a wizard still asking for its data folder); only sending and reading notes need the data folder
    if (p === '/api/feedback/kept' || p.startsWith('/api/feedback/kept/')) {
      const key = guest || deviceKey(req), k = /^\/api\/feedback\/kept\/(k\d+)(\.jpg)?$/.exec(p);
      if (p === '/api/feedback/kept' && req.method === 'GET') return json(200, { kept: listKept(key), max: MAX_ATTACH }), true;   // with each snip's context: it goes with the note
      if (p === '/api/feedback/kept' && req.method === 'POST') { const sv = typeof server === 'function' ? server() : server; const raw = await readBody(req, 4e6); if (guest) keptRoom(network, key, raw.length); const kept = addKept(key, JSON.parse(raw.toString('utf8') || '{}'), sv && sv.code); if (guest) countKept(network, key); return json(200, { ok: true, kept }), true; }
      if (req.method === 'PATCH' && k && !k[2]) return json(200, { ok: true, kept: captionKept(key, k[1], (JSON.parse((await readBody(req, 1e4)).toString('utf8') || '{}')).caption) }), true;
      if (req.method === 'DELETE' && (p === '/api/feedback/kept' || (k && !k[2]))) { const kept = dropKept(key, k ? k[1] : null); if (guest) countKept(network, key); return json(200, { ok: true, kept }), true; }
      if (k && k[2] && req.method === 'GET') {
        const f = join(keptDir(key), k[1] + '.jpg'); if (!existsSync(f)) return json(404, { error: 'no snip' }), true;
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': statSync(f).size, 'Cache-Control': 'no-store' });
        createReadStream(f).pipe(res); return true;
      }
      return json(404, { error: 'unknown kept api' }), true;
    }
    if (!D) return json(503, { error: noDir || 'No data folder is set on this computer, so feedback cannot be saved here.' }), true;
    if (p === '/api/feedback' && req.method === 'POST') {
      if (guest) guestRoom(network);
      const raw = await readBody(req, 8e6); if (guest) guestRoom(network, raw.length);   // again: others may have sent meanwhile
      const body = JSON.parse(raw.toString('utf8') || '{}');
      const s = typeof server === 'function' ? server() : server;
      const it = saveFeedback(D, body, { ...s, client: String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''), userAgent: str(req.headers['user-agent'], 300) });
      if (guest) guestSent(network, raw.length);
      console.log(`Feedback saved: ${it.id}${it.note ? ' - ' + it.note.split('\n')[0].slice(0, 70) : ''}`);
      return json(200, { ok: true, id: it.id, number: it.number, ...(guest ? {} : { folder: D }) }), true;
    }
    if (guest) return json(403, { error: 'Team feedback opens on the computer that shares this link.' }), true;
    if (p === '/api/feedback' && req.method === 'GET') {
      const items = listFeedback(D).map(brief);
      return json(200, { folder: D, items, statuses: STATUSES }), true;
    }
    const e = /^\/api\/feedback\/(fb-[0-9a-z-]+)$/.exec(p);
    if (e && isId(e[1]) && (req.method === 'PUT' || req.method === 'DELETE')) {
      if (req.headers['x-robot360-outside'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray']) { req.resume(); return json(403, { error: 'Feedback is edited or deleted on the computer or its network, not through an outside link.' }), true; }
      if (req.method === 'DELETE') { const r = deleteFeedback(D, e[1]); console.log(`Feedback deleted: ${e[1]} (moved to ${r.to})`); return json(200, { ok: true, ...r }), true; }
      const it = editFeedback(D, e[1], JSON.parse((await readBody(req, 8e6)).toString('utf8') || '{}'));
      console.log(`Feedback edited: ${e[1]}`);
      return json(200, { ok: true, item: brief(it) }), true;
    }
    const m = /^\/api\/feedback\/(fb-[0-9a-z-]+)(\.a[1-9]\d?)?\.jpg$/.exec(p);
    if (m && isId(m[1]) && req.method === 'GET') {
      const f = join(D, m[1] + (m[2] || '') + '.jpg'); if (!existsSync(f)) return json(404, { error: 'no picture' }), true;
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': statSync(f).size, 'Cache-Control': 'no-cache' });
      createReadStream(f).pipe(res); return true;
    }
    return json(404, { error: 'unknown feedback api' }), true;
  } catch (e) {
    const code = [400, 404, 429].includes(e.code) ? e.code : e.message === 'too large' ? 413 : e instanceof SyntaxError ? 400 : 500;
    if (code === 429) req.resume();
    if (guest && code === 500) console.warn('Shared link:', e.message);   // can name folders on this computer
    return json(code, { error: guest && code === 500 ? 'Could not save this. Ask the person who shared the link.' : String(e.message || e) }), true;
  }
}
