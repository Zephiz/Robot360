import http from 'node:http';
import { isIPv6 } from 'node:net';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, rmSync, statSync, createWriteStream, chmodSync } from 'node:fs';
import { join, delimiter } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { appHome } from './feedback-store.mjs';

const WIN = process.platform === 'win32';
// cloudflared: R360_CLOUDFLARED, else <app home>/tools (not %LOCALAPPDATA%\Robot360: the original app downloads there),
// else one installed on PATH or by Cloudflare's installer, else it is downloaded once into <app home>/tools from
// Cloudflare's GitHub releases (about 55 MB). On Windows the download must carry a valid Authenticode signature from
// Cloudflare, Inc. or it is deleted. So a new PC needs nothing set up by hand for outside sharing.
export const TOOL_DIR = join(appHome(), 'tools');
const EXE = WIN ? 'cloudflared.exe' : 'cloudflared';
const ASSET = { 'win32-x64': 'cloudflared-windows-amd64.exe', 'win32-ia32': 'cloudflared-windows-386.exe', 'win32-arm64': 'cloudflared-windows-amd64.exe',
  'linux-x64': 'cloudflared-linux-amd64', 'linux-arm64': 'cloudflared-linux-arm64' }[`${process.platform}-${process.arch}`];
const RELEASE = n => `https://github.com/cloudflare/cloudflared/releases/latest/download/${n}`;
const START_TIMEOUT = 60000;
export function findCloudflared(env = process.env) {
  if (env.R360_CLOUDFLARED) return existsSync(env.R360_CLOUDFLARED) ? env.R360_CLOUDFLARED : null;
  const c = [join(TOOL_DIR, EXE), ...String(env.PATH || '').split(delimiter).filter(Boolean).map(d => join(d, EXE)),
    ...(WIN ? [join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'cloudflared', EXE), join(env.ProgramFiles || 'C:\\Program Files', 'cloudflared', EXE)] : [])];
  return c.find(f => { try { return statSync(f).isFile(); } catch { return false; } }) || null;
}
function signedByCloudflare(file) {   // Windows: Authenticode signature valid and from Cloudflare, Inc.
  const ps = `$s=Get-AuthenticodeSignature -LiteralPath $env:R360_FILE; "$($s.Status)|$($s.SignerCertificate.Subject)"`;
  return new Promise(res => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30000, env: { ...process.env, R360_FILE: file } },
    (err, out) => { const [st, subj] = String(out || '').trim().split('|'); res(!err && st === 'Valid' && /O="?Cloudflare, Inc\.?"?/i.test(subj || '')); }));
}
export async function download(onProgress = (_got, _total) => { }) {
  if (!ASSET) throw new Error(`No cloudflared download for ${process.platform} ${process.arch}: install cloudflared or set R360_CLOUDFLARED, then retry.`);
  mkdirSync(TOOL_DIR, { recursive: true });
  const to = join(TOOL_DIR, EXE), part = to + '.part';
  const r = await fetch(RELEASE(ASSET), { redirect: 'follow', signal: AbortSignal.timeout(15 * 60000) });
  if (!r.ok || !r.body) throw new Error(`Could not download cloudflared (HTTP ${r.status}). This PC needs the internet to share outside.`);
  const total = Number(r.headers.get('content-length')) || 0; let got = 0;
  const body = Readable.fromWeb(/** @type {any} */ (r.body)); body.on('data', d => { got += d.length; onProgress(got, total); });
  try { await pipeline(body, createWriteStream(part)); } catch (e) { rmSync(part, { force: true }); throw new Error(`cloudflared download stopped: ${e.message}`); }
  if (statSync(part).size < 10e6 || (total && statSync(part).size !== total)) { rmSync(part, { force: true }); throw new Error('cloudflared download was incomplete: try again.'); }
  if (WIN && !(await signedByCloudflare(part))) { rmSync(part, { force: true }); throw new Error('The downloaded cloudflared.exe is not signed by Cloudflare, so it was deleted. Try again later, or install it yourself (winget install Cloudflare.cloudflared).'); }
  if (!WIN) chmodSync(part, 0o755);
  renameSync(part, to);
  return to;
}
const esc = t => String(t).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const loginPage = (title, next, wrong) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title>
<body style="font:16px/1.5 system-ui,sans-serif;background:#0f1418;color:#e8eef2;display:grid;place-items:center;min-height:100vh;margin:0">
<form method="post" action="/__robot360/login" style="background:#18212a;padding:28px;border-radius:12px;width:min(340px,86vw)">
<div style="font-size:19px;font-weight:600;margin-bottom:4px">${esc(title)}</div>
<div style="color:#9fb0bd;font-size:14px;margin-bottom:16px">Shared from Robot360. Enter the password you were given.</div>
<input type="hidden" name="next" value="${esc(next)}">
<input name="password" type="password" autofocus autocomplete="current-password" placeholder="Password" style="width:100%;box-sizing:border-box;font:inherit;padding:10px;border-radius:8px;border:1px solid #33414d;background:#0f1418;color:inherit">
${wrong ? '<div style="color:#ff9b8a;font-size:14px;margin-top:8px">That password is not right.</div>' : ''}
<button style="margin-top:14px;width:100%;font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:#2f9e6e;color:#fff">Open</button></form>
<script>document.querySelector('[name=next]').value += location.hash</script>`;   // the exact moment is after the #, which a browser never sends
const readSmall = req => new Promise((res, rej) => { let b = ''; req.on('data', d => { b += d; if (b.length > 4096) { rej(new Error('too big')); req.destroy(); } }); req.on('end', () => res(b)); req.on('error', rej); });
const same = (a, b) => { const x = createHash('sha256').update(String(a)).digest(), y = createHash('sha256').update(String(b)).digest(); return timingSafeEqual(x, y); };
const NEVER_RE = /^\/(api\/outside|api\/build|site)\/?$/i;   // not through the link, in either mode (also spelled with %2F)
const FEEDBACK_RE = /^\/api\/feedback(?:\/kept(?:\/k\d+)?)?$/;   // sent on a view-only link too: target decides what a guest may do with it
const NEVER = { test: p => { let d = p; try { d = decodeURIComponent(p); } catch { } return NEVER_RE.test(p) || NEVER_RE.test(d); } };
// Who limits are counted for. One IPv6 connection has a huge range of addresses, and one customer can hold a block of them, so the first 48 bits stand for it.
export function network(address) {
  const ip = String(address || 'unknown').replace(/^::ffff:(?=\d+\.)/i, '');
  if (!isIPv6(ip)) return ip.slice(0, 60);
  const [head, tail] = ip.toLowerCase().split('::').map(part => part ? part.split(':') : []);
  const all = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return all.slice(0, 3).map(part => part.padStart(4, '0')).join(':');
}
export function makeGate({ target, password = '', title = 'Robot360', edit = false }) {
  const token = randomBytes(24).toString('hex'), cookie = `r360o=${token}`;
  const lines = new Map(); let waiting = 0;   // passwords are checked one at a time for each network, so nobody holds up the others
  const hasCookie = req => String(req.headers.cookie || '').split(/;\s*/).includes(cookie);
  return http.createServer(async (req, res) => {
    const base = { 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' };
    let url; try {url = new URL(req.url, 'http://local')} catch {res.writeHead(400);return res.end()}
    if (password && url.pathname === '/__robot360/login' && req.method === 'POST') {
      let f; try { f = new URLSearchParams(await readSmall(req)); } catch { res.writeHead(413); return res.end(); }
      const next = /^\/(?![\/\\])[^\x00-\x1f\x7f-\uffff]*$/.test(f.get('next') || '') ? f.get('next') : '/';
      const who = network(req.headers['cf-connecting-ip']), line = lines.get(who) || { turn: Promise.resolve(false), waiting: 0 };
      if (line.waiting >= 20 || (line.waiting && waiting >= 200)) { res.writeHead(429, { ...base, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '30' }); return res.end('Too many people are signing in. Wait half a minute and try again.'); }
      lines.set(who, line); line.waiting++; waiting++;
      const right = line.turn = line.turn.then(async () => {
        const ok = same(f.get('password') || '', password);
        if (!ok) await new Promise(r => setTimeout(r, 1000));
        return ok;
      });
      const ok = await right; waiting--; if (!--line.waiting) lines.delete(who);
      if (ok) {
        res.writeHead(303, { ...base, Location: next, 'Set-Cookie': `${cookie}; Path=/; HttpOnly; Secure; SameSite=Lax` }); return res.end();
      }
      res.writeHead(401, { ...base, 'Content-Type': 'text/html; charset=utf-8' }); return res.end(loginPage(title, next, true));
    }
    if (password && !hasCookie(req)) {
      if (req.method === 'GET' && !url.pathname.startsWith('/api/') && (req.headers.accept || '').includes('text/html')) {
        res.writeHead(401, { ...base, 'Content-Type': 'text/html; charset=utf-8' }); return res.end(loginPage(title, req.url, false));
      }
      res.writeHead(401, { ...base, 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'password needed: open the link again' }));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && ((!edit && !FEEDBACK_RE.test(url.pathname)) || NEVER.test(url.pathname))) {
      req.resume(); res.writeHead(403, { ...base, 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'View only: this link was shared from outside the network, so nothing can be changed through it.' }));
    }
    if (NEVER.test(url.pathname) || url.pathname === '/__robot360/login') {
      res.writeHead(404, { ...base, 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body style="font:16px system-ui,sans-serif;margin:60px auto;max-width:520px">Not shared on this link. <a href="/">Back</a>');
    }
    return target(req, res, edit);
  });
}

// ---------------------------------------------------------------- one sharing per server process
let S = { phase: 'off' }, child = null, gate = null, startT = undefined;
export const outsideStatus = () => ({ phase: S.phase, url: S.url || null, error: S.error || null, password: !!S.password, edit: !!S.edit, since: S.since || null,
  progress: S.progress || null, ...(process.env.R360_OUTSIDE_TEST ? { gatePort: S.gatePort } : {}) });

function stopAll(phase = 'off', error = null) {
  clearTimeout(startT);
  if (child) { const c = child; child = null; c.kill(); }
  if (gate) { try { gate.close(); gate.closeAllConnections?.(); } catch { } gate = null; }
  const { onStop } = S;
  S = { phase, ...(error ? { error } : {}) };
  onStop?.();
}
export function stopOutside() { stopAll(); return outsideStatus(); }
let fetching = null;   // one download at a time, also when a start is cancelled and tried again
const getCloudflared = () => fetching ??= download((n, t) => { if (S.phase === 'download') S.progress = t ? Math.round(n / t * 100) : null; }).finally(() => { fetching = null; });
let hooked = false;   // cloudflared ends with this server (closing its window, Ctrl+C)
function hookExit() {
  if (hooked) return; hooked = true;
  process.on('exit', () => { if (child) stopAll(); });
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', ...(WIN ? ['SIGBREAK'] : [])]) process.on(sig, () => { if (child) stopAll(); process.exit(0); });
}

export async function startOutside({ target, password = '', edit = false, title = 'Robot360', log = (_message) => { }, onStop = () => { } }) {
  if (['download', 'starting', 'on'].includes(S.phase)) return outsideStatus();
  password = String(password || '').slice(0, 200); edit = !!edit;
  if (edit && password.length < 8) { S = { phase: 'error', error: 'Sharing with edit needs a password (8 characters or more), so only the people you give it to can change notes.' }; return outsideStatus(); }
  hookExit();
  // The sharing this call started. Once it is stopped, S is another object and this start must not carry on.
  const mine = S = { phase: 'download', password, edit, since: new Date().toISOString(), onStop };
  (async () => {
    try {
      let exe = findCloudflared();
      if (!exe) { log('Downloading cloudflared (once, about 55 MB)...'); exe = await getCloudflared(); }
      if (S !== mine) return;   // stopped while downloading
      S.phase = 'starting'; S.progress = null;
      gate = makeGate({ target, password, title, edit });
      const current = gate;
      await new Promise((res, rej) => { current.once('error', rej); current.listen(0, '127.0.0.1', res); });
      if (gate !== current) {current.close();return;}
      S.gatePort = gate.address().port;
      const js = /\.(m?js)$/i.test(exe);   // tests stand in a small script for cloudflared
      child = spawn(js ? process.execPath : exe, [...(js ? [exe] : []), 'tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${S.gatePort}`],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = ''; const me = child;
      const read = d => {
        out = (out + d).slice(-20000);
        const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i.exec(out);
        if (m && !S.url) S.url = m[0] + '/';
        if (S.url && S.phase === 'starting' && /Registered tunnel connection/i.test(out)) { S.phase = 'on'; clearTimeout(startT); log(`Shared outside this network: ${S.url} (${edit ? 'can edit' : 'view only'}${password ? ', password' : ''})`); }
      };
      child.stdout.on('data', read); child.stderr.on('data', read);
      child.on('error', e => { if (child === me) stopAll('error', `cloudflared did not start: ${e.message}`); });
      child.on('close', code => {
        if (child !== me) return;
        const cfg = ['config.yml', 'config.yaml'].map(f => join(os.homedir(), '.cloudflared', f)).find(f => existsSync(f));
        const why = S.phase === 'on' ? 'Sharing outside stopped: cloudflared ended.' : `The tunnel did not start (cloudflared ended, code ${code}).`;
        const last = out.split('\n').filter(l => /ERR|error/i.test(l)).slice(-2).join(' ').slice(0, 300);
        stopAll('error', `${why}${cfg ? ` Rename ${cfg} for now: quick tunnels do not start while it is there.` : ''}${last ? ' ' + last : ''}`);
      });
      startT = setTimeout(() => { if (S.phase === 'starting') { if (S.url) { S.phase = 'on'; return; } stopAll('error', 'The tunnel did not start within a minute: check this PC is on the internet, then try again.'); } }, START_TIMEOUT);
    } catch (e) { if (S === mine) stopAll('error', e.message); }
  })();
  return outsideStatus();
}

// ---------------------------------------------------------------- /api/outside on the viewer servers
