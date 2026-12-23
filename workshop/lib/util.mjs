// Shared helpers for the Robot360 pipeline: ffmpeg/ffprobe, logging, step cache, small maths.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, statSync, appendFileSync, mkdirSync, unlinkSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import os from 'node:os';
import { retry } from './safemove.mjs';

// A zero timeout leaves the lifetime to the caller. Only streamed logs are capped.
/** @param {{cwd?: string, env?: NodeJS.ProcessEnv, timeoutMs?: number, input?: string, verbatim?: boolean, onOutput?: (text: string) => void}} [options] */
export function run(cmd, args, options = {}) {
  const { cwd, env, timeoutMs = 120000, input, verbatim = false, onOutput } = options;
  return new Promise(resolve => {
    let out = '';
    const child = spawn(cmd, args, {
      cwd, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: verbatim,
    });
    const timer = timeoutMs && setTimeout(() => {
      out += `\n[stopped after ${timeoutMs / 1000} s]`;
      child.kill();
    }, timeoutMs);
    const receive = chunk => {
      out += chunk;
      if (onOutput) {
        out = out.slice(-8192);
        onOutput(out);
      }
    };
    child.stdout.setEncoding('utf8').on('data', receive);
    child.stderr.setEncoding('utf8').on('data', receive);
    child.stdin.on('error', () => {}); // A failed connection can close stdin before the script is sent.
    child.on('error', e => { out += `\n${e.message}`; });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, out });
    });
    child.stdin.end(input);
  });
}

export const D2R = Math.PI / 180;
export const wrap180 = a => ((a % 360) + 540) % 360 - 180;

// FFMPEG_PATH / FFPROBE_PATH, else the PATH ("where" on Windows, "which" elsewhere, so cloud and Linux runs work),
// else where winget or a manual Windows install puts it.
export const IS_WIN = process.platform === 'win32';
function findTool(name) {
  const env = process.env[name.toUpperCase() + '_PATH'];
  if (env && existsSync(env)) return env;
  const r = spawnSync(IS_WIN ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true });
  if (r.status === 0) { const p = r.stdout.split(/\r?\n/).map(s => s.trim()).find(s => s); if (p) return p; }
  const known = IS_WIN ? [join(os.homedir(), 'AppData/Local/Microsoft/WinGet/Links', name + '.exe'), `C:/ffmpeg/bin/${name}.exe`]
    : [`/usr/bin/${name}`, `/usr/local/bin/${name}`, `/opt/homebrew/bin/${name}`];
  for (const p of known) if (existsSync(p)) return p;
  return null;
}
export const FFMPEG = findTool('ffmpeg'), FFPROBE = findTool('ffprobe');

// ---------- logging ----------
let LOG = null;
export function setLog(file) { LOG = file; mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `\n==== ${new Date().toISOString()} ====\n`); }
// A percentage is written over and over on one line. Work beside it can log meanwhile, and starts a new line then.
let onLine = false;
const show = (text, last) => { process.stdout.write(`\r  ${text}${last ? '\n' : ''}`); onLine = !last; };
export function log(...a) { const s = a.join(' '); if (onLine) { process.stdout.write('\n'); onLine = false; } console.log(s); if (LOG) appendFileSync(LOG, s + '\n'); }
export function warn(...a) { log('  ! ' + a.join(' ')); }
export function progress(label, frac) { show(`${label} ${Math.min(100, frac * 100).toFixed(0)}%   `, frac >= 1); }

// ---------- json / files ----------
export const readJson = f => JSON.parse(readFileSync(f, 'utf8'));
// Written beside the old file and then swapped in, so a run stopped halfway never leaves session.json cut short. If
// Drive keeps refusing the swap, it is written in place.
export function writeJson(f, o) {
  mkdirSync(dirname(f), { recursive: true });
  const text = JSON.stringify(o, null, 1), next = f + '.tmp';
  writeFileSync(next, text, { flush: true });
  try { retry(() => renameSync(next, f), { tries: 4, waitMs: 250 }); }
  catch { writeFileSync(f, text); rmSync(next, { force: true }); }
}
// A file's identity for the step cache: name, size and time, not its folder, so moving a session or opening it
// on another PC (Google Drive keeps the times) doesn't redo the slow steps.
export function fileSig(f) { const s = statSync(f); return `${basename(f)}|${s.size}|${Math.round(s.mtimeMs)}`; }

// Two step keys match when every part is the same, except file times (ms since 1970) may differ by up to 2 s:
// Google Drive can shift a file's time by a few ms after sync (X5 file of example_aisle, +8 ms), which
// would otherwise redo a 20-minute stitch and everything after it. Names, sizes and settings must still be equal.
export function sameStepKey(a, b) {
  if (a === b) return true;
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const A = a.split('|'), B = b.split('|');
  return A.length === B.length && A.every((p, i) => p === B[i] ||
    (/^\d{12,14}$/.test(p) && /^\d{12,14}$/.test(B[i]) && Math.abs(Number(p) - Number(B[i])) <= 2000));
}

// Remembers which heavy steps are done, keyed by their inputs, so a re-run skips them.
export class Steps {
  constructor(file) {
    this.file = file; this.s = {};
    if (existsSync(file)) try { this.s = readJson(file) || {}; } catch { warn(`${basename(file)} is damaged: every step is done again`); }
  }
  ok(name, key, outputs = []) { const e = this.s[name]; return !!e && sameStepKey(e.key, key) && outputs.every(o => existsSync(o) && statSync(o).size > 0); }
  mark(name, key, info = {}) { this.s[name] = { key, at: new Date().toISOString(), ...info }; writeJson(this.file, this.s); }
  info(name) { return this.s[name] || {}; }
}

// ---------- maths ----------
export function interp(X, V, x) {
  const m = X.length; if (x <= X[0]) return V[0]; if (x >= X[m - 1]) return V[m - 1];
  let lo = 0, hi = m - 1; while (hi - lo > 1) { const md = (lo + hi) >> 1; if (X[md] <= x) lo = md; else hi = md; }
  const d = X[hi] - X[lo]; return d > 0 ? V[lo] + (V[hi] - V[lo]) * (x - X[lo]) / d : V[lo];
}

// ---------- ffprobe / ffmpeg ----------
export function probe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file], { encoding: 'utf8', windowsHide: true, maxBuffer: 1e8 });
  if (r.status !== 0) throw new Error(`Could not read ${file}: ${r.stderr.trim()}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find(s => s.codec_type === 'video'), a = j.streams.find(s => s.codec_type === 'audio');
  const rate = v ? (v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : v.r_frame_rate) : '0/1';
  const [rn, rd] = rate.split('/').map(Number);
  return { file, duration: Number(j.format.duration), size: Number(j.format.size),
    video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: rd ? rn / rd : 0, rate, frames: Number(v.nb_frames) || 0, start: Number(v.start_time) || 0, range: v.color_range || 'unknown' } : null, audio: !!a };
}

// What still runs when a run fails ends with it. low: it gives way to something slower that has the machine.
const running = new Set(), stopped = new WeakSet();
let ended = false;
function endsWithRun(p, low) {
  running.add(p); p.on('close', () => running.delete(p));
  if (ended) endRunning();
  if (low) try { os.setPriority(p.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { } // it only runs a little less politely
}
export const endRunning = () => { ended = true; for (const p of running) { stopped.add(p); p.kill('SIGKILL'); } };

// Runs ffmpeg; shows a percentage when `total` (seconds of output) and `label` are given.
// `stdout(stream)` receives ffmpeg's stdout when the output is '-'. back: it runs in the background,
// without a percentage while back.quiet.
export function ffmpeg(args, { total = 0, label = '', stdout = null, back = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-v', 'error', '-progress', 'pipe:2', ...args],
      { windowsHide: true, stdio: ['ignore', stdout ? 'pipe' : 'ignore', 'pipe'] });
    if (back) inBackground(p);
    let err = '', last = -1, buf = '';
    p.stderr.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m) { if (total && label && !back?.quiet) { const pct = Math.min(100, Math.floor(Number(m[1]) / 1e4 / total)); if (pct >= last + 5) { last = pct; show(`${label} ${pct}%   `); } } }
        else if (line && !/^[a-z_0-9.]+=/.test(line)) err += line + '\n';
      }
    });
    if (stdout) stdout(p.stdout);
    p.on('error', reject);
    p.on('close', code => {
      if (total && label && !back?.quiet) show(`${label} done      `, true);
      code === 0 ? resolve(err) : reject(new Error(`ffmpeg failed (${code}): ${err.slice(-1500)}`));
    });
  });
}

// Makes a video and decodes it while it is being made: the encoder's packets go to the file and, at the same time, to a
// second ffmpeg that decodes every frame (and makes the previews). holdsPackets then only has to show that the file on the
// disk holds those packets, which is a read, not a second decode. args end before the output file. Returns
// { ok, first, packets }; not ok only means that the file still has to be decoded.
const PACKETS = ['-map', '0:v:0', '-c', 'copy', '-bsf:v', 'h264_metadata', '-f', 'hash', '-hash', 'murmur3', '-'];
const listen = p => new Promise(resolve => {
  let out = '', err = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
  p.on('error', e => resolve({ code: -1, out: '', err: e.message })); p.on('close', code => resolve({ code, out: out.trim(), err: err.trim() }));
});
// one output of ffmpeg's tee: every character that means something there is taken literally
const teeName = file => file.replace(/[\\'| ]/g, '\\$&');
export async function encodeAndDecode(args, file, { previews = null, ...options } = {}) {
  const check = spawn(FFMPEG, ['-hide_banner', '-nostats', '-v', 'error', '-y', '-f', 'nut', '-i', 'pipe:0', '-map', '0:v:0', '-f', 'null', '-',
    ...(previews ? thumbnailOutput(previews) : []), ...PACKETS], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const checked = listen(check);
  // If the second ffmpeg stops early, the encoder must not wait for it: the rest is read and thrown away.
  const feed = s => { s.pipe(check.stdin); const drain = () => { s.unpipe(check.stdin); s.resume(); }; check.stdin.on('error', drain); check.on('close', drain); };
  try {
    await ffmpeg([...args, '-flags', '+global_header', '-f', 'tee', `[onfail=abort:movflags=+faststart]${teeName(file)}|[onfail=ignore:select=v:f=nut]pipe\\:1`], { ...options, stdout: feed });
  } catch (e) { check.kill(); await checked; throw e; }
  const { code, out, err } = await checked;
  return { ok: code === 0 && !err && /^murmur3=\w+$/m.test(out), first: err.split('\n')[0] || (code ? `ffmpeg exit code ${code}` : ''), packets: out };
}
export async function holdsPackets(file, packets) {
  const [all, start] = await Promise.all([['-i', file, ...PACKETS], ['-t', '0.5', '-i', file, '-map', '0:v:0', '-f', 'null', '-']].map(a =>
    listen(spawn(FFMPEG, ['-hide_banner', '-nostats', '-v', 'error', ...a], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }))));
  return all.code === 0 && !all.err && all.out === packets && start.code === 0 && !start.err;
}

// Decodes every frame of a video and reports decoder errors. A damaged mp4 once passed silently (test capture's
// controller.mp4 had two moov boxes after ffmpeg's +faststart rewrite inside the Google Drive folder), so every
// encode is checked before it is used. The null muxer's "non monotonically increasing dts" lines come from some
// cameras' timestamps, not from damage, so they don't count. back: it runs at a low priority. stopped in the answer
// says that endRunning ended it, which tells nothing about the video.
export function decodeCheck(file, { previews = null, before = [], outputs = [], back = false } = {}) {
  // Keep the full-rate null output. More outputs can use that same
  // decode without decoding the whole 4K movie a second time.
  const extra = [...(previews ? thumbnailOutput(previews) : []), ...outputs];
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-v', 'error', '-y', '-i', file, ...before, '-map', '0:v:0', '-f', 'null', '-', ...extra], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    endsWithRun(p, back);
    let err = ''; p.stderr.on('data', d => { err += d; });
    p.on('error', reject);
    p.on('close', code => {
      // "Last message repeated N times" follows those dts lines (robot camera .mkv files, ), so it is not damage either
      const lines = err.split(/\r?\n/).filter(l => l.trim() && !/non monotonically increasing dts|Last message repeated \d+ times/.test(l));
      resolve({ ok: code === 0 && lines.length === 0, errors: lines.length, first: lines[0] || (code ? `ffmpeg exit code ${code}` : ''), stopped: stopped.has(p) });
    });
  });
}

// Decodes a video to small gray frames and hands each frame (a Buffer, valid only during the call) to onFrame.
export async function grayFrames(input, w, h, onFrame, { pre = [], vf = '', total = 0, label = '', fps = '30000/1001', back = false } = {}) {
  const F = w * h; let pending = Buffer.alloc(0), n = 0;
  const filter = `${vf ? vf + ',' : ''}fps=${fps},scale=${w}:${h}:flags=area,format=gray`;
  await ffmpeg([...pre, '-i', input, '-map', '0:v:0', '-vf', filter, '-f', 'rawvideo', '-'], { total, label, back, stdout: s => s.on('data', c => {
    pending = pending.length ? Buffer.concat([pending, c]) : c;
    let off = 0; while (pending.length - off >= F) { onFrame(pending.subarray(off, off + F), n++); off += F; }
    pending = Buffer.from(pending.subarray(off));
  }) });
  return n;
}

// The key frames of a video as small gray pictures. The decoder waits while the reader is busy.
export async function* keyFrames(input, w, h) {
  const F = w * h;
  const p = spawn(FFMPEG, ['-hide_banner', '-v', 'error', '-discard', 'nokey', '-skip_frame', 'nokey', '-i', input, '-map', '0:v:0', '-vf', `scale=${w}:${h}:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; p.stderr.on('data', d => { err += d; });
  const closed = new Promise((resolve, reject) => { p.on('error', reject); p.on('close', resolve); });
  closed.catch(() => { });
  try {
    let frame = Buffer.allocUnsafeSlow(F), at = 0;
    for await (const c of p.stdout) for (let o = 0; o < c.length;) {
      const n = c.copy(frame, at, o, Math.min(c.length, o + F - at)); at += n; o += n;
      if (at === F) { yield frame; frame = Buffer.allocUnsafeSlow(F); at = 0; }
    }
    const code = await closed;
    if (code !== 0 || at) throw new Error(`Could not read ${basename(input)}: ${err.trim().slice(-500) || 'it ends in the middle of a frame'}`);
  } finally { p.kill(); }
}

// Mean absolute difference between consecutive frames (a motion signal for lining videos up).
export async function motionSignal(input, w, h, opts = {}) {
  const m = []; let prev = null;
  await grayFrames(input, w, h, (f) => {
    let s = 0; if (prev) for (let i = 0; i < f.length; i++) s += Math.abs(f[i] - prev[i]);
    m.push(prev ? s / f.length : 0); prev = Buffer.from(f);
  }, opts);
  return m;
}

// Mono 8 kHz float audio from a file (start ss, duration dur seconds).
export async function audioClip(file, ss, dur) {
  const chunks = [];
  await ffmpeg(['-ss', String(ss), '-t', String(dur), '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], { stdout: s => s.on('data', c => chunks.push(c)) });
  const b = Buffer.concat(chunks); return new Float32Array(b.buffer, b.byteOffset, Math.floor(b.length / 4));
}

// Writes an RGB (3 channels) or gray (1 channel) image as PNG/JPG through ffmpeg.
export function saveImage(file, w, h, data, channels = 3) {
  const tmp = file + (channels === 3 ? '.tmp.ppm' : '.tmp.pgm');
  writeFileSync(tmp, Buffer.concat([Buffer.from(`${channels === 3 ? 'P6' : 'P5'}\n${w} ${h}\n255\n`), Buffer.from(data.buffer, data.byteOffset, data.byteLength)]));
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', '-i', tmp, ...(file.endsWith('.jpg') ? ['-q:v', '3'] : []), file], { windowsHide: true, encoding: 'utf8' });
  try { unlinkSync(tmp); } catch { }
  if (r.status !== 0) throw new Error('image write failed: ' + r.stderr);
}
// ffmpeg writing raw output to stdout; returns it as a Buffer
export function ffBuffer(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', ...args, '-'], { windowsHide: true, maxBuffer: 2e9 });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + String(r.stderr || '').slice(-1500));
  return r.stdout;
}
export function ffSync(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-v', 'error', '-y', ...args], { windowsHide: true, encoding: 'utf8', maxBuffer: 1e9 });
  if (r.status !== 0) throw new Error('ffmpeg failed: ' + (r.stderr || '').slice(-1500));
  return r;
}

function thumbnailOutput({ outDir, fps = 1, w = 768 }) {
  rmSync(outDir, { recursive: true, force: true }); mkdirSync(outDir, { recursive: true });
  return ['-map', '0:v:0', '-vf', 'fps=' + fps + ':round=near,scale=' + w + ':' + w / 2 + ':flags=area',
    '-q:v', '5', '-start_number', '0', join(outDir, '%05d.jpg')];
}

// Standalone regeneration still works for cached videos and --redo thumbs.
export async function writeThumbs(video, outDir, { duration = 0, w = 768, fps = 1, label = 'hover previews' } = {}) {
  await ffmpeg(['-y', '-i', video, ...thumbnailOutput({ outDir, w, fps })], { total: duration, label });
  return verifyThumbs({ outDir, duration, w, fps });
}

export async function verifyThumbs({ outDir, duration = 0, w = 768, fps = 1 }) {
  const files = readdirSync(outDir).filter(n => /^\d{5}\.jpg$/.test(n)).sort();
  for (const [k, n] of files.entries()) {
    if (n !== `${String(k).padStart(5, '0')}.jpg`) throw new Error(`hover previews: ${n} out of order`);
    const b = readFileSync(join(outDir, n));
    if (b.length < 1000 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) throw new Error(`hover previews: ${n} is damaged`);
  }
  if (!files.length || (duration && files.length < Math.floor(duration * fps))) throw new Error(`hover previews: ${files.length} pictures for ${duration.toFixed(1)} s`);
  const decoded = await decodeCheck(join(outDir, '%05d.jpg'));
  if (!decoded.ok) throw new Error('Hover previews failed JPEG decoding: ' + decoded.first);
  return { fps, w, h: w / 2, n: files.length };
}
