// The X5 over Bluetooth LE from this laptop, through lib/x5ble.py (Python + bleak). The laptop Wi-Fi stays on the robot.
//   import * as ble from './x5ble.mjs';
//   const r = await ble.op('status');      // { ok, recording, battery, out } or { ok:false, error }
//   await ble.wifiOn();                    // before a Wi-Fi hop: switches the X5 hotspot on, keeps the link while it runs
// One Python process, started on first use, keeps the Bluetooth link and its 2 s keep-alive; it drops the link after
// 5 idle minutes (or when the wizard closes) so the phone app can connect again. If Python with bleak is missing, or the
// X5 isn't found, the caller falls back to the Wi-Fi hop (lib/x5wifi.mjs).
// Python: R360_PYTHON if set, else the newest %LOCALAPPDATA%\Programs\Python\Python3*\python.exe, else python on PATH,
// whichever can import bleak (README: New laptop setup).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { DATA_ROOT } from './paths.mjs';
import { x5Conf } from './setup.mjs';

const PY_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'x5ble.py');
let py = undefined, why = '', proc = null, nextId = 1, lastFail = 0;
const waiting = new Map();

function findPython() {
  if (py !== undefined) return py;
  const progs = join(process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local'), 'Programs', 'Python');
  let local = [];
  try { local = readdirSync(progs).filter(d => /^Python3\d+$/i.test(d)).sort((a, b) => Number(b.slice(7)) - Number(a.slice(7))).map(d => join(progs, d, 'python.exe')); } catch { }
  const cands = [process.env.R360_PYTHON, ...local, 'python', 'python3'].filter(Boolean);
  for (const c of cands) {
    if (c.includes('\\') && !existsSync(c)) continue;
    const r = spawnSync(c, ['-c', 'import bleak'], { windowsHide: true, timeout: 20000 });
    if (r.status === 0) return (py = c);
  }
  why = 'Python with bleak not found on this computer (install Python 3.12, then: python -m pip install bleak; see README, New laptop setup)';
  return (py = null);
}

export function available() { return findPython() ? { ok: true, python: py } : { ok: false, why }; }

function start() {
  if (proc) return proc;
  // the X5's Bluetooth name comes from the X5 Wi-Fi file in the workspace (lib/setup.mjs x5Conf)
  const p = spawn(py, ['-u', PY_SCRIPT, 'serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, R360_X5_CONF: x5Conf(DATA_ROOT) } });
  let buf = '';
  p.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      const w = waiting.get(m.id); if (w) { waiting.delete(m.id); clearTimeout(w.t); w.res(m); }
    }
  });
  p.stderr.on('data', () => { });   // bleak warnings; results come on stdout
  const gone = () => { if (proc === p) proc = null; for (const [id, w] of waiting) { clearTimeout(w.t); w.res({ ok: false, error: 'Bluetooth helper stopped' }); waiting.delete(id); } };
  p.on('exit', gone); p.on('error', gone);
  process.once('exit', () => { try { p.kill(); } catch { } });
  return (proc = p);
}

// one operation: status | start | stop | wifi-on | wifi-off | hold | disconnect. Never throws.
export async function op(name, extra = {}, timeoutMs = 60000) {
  if (!findPython()) return { ok: false, error: why, unavailable: true };
  const p = start(), id = nextId++;
  const r = await new Promise(res => {
    const t = setTimeout(() => { waiting.delete(id); res({ ok: false, error: `No answer from the Bluetooth helper in ${timeoutMs / 1000} s` }); }, timeoutMs);
    waiting.set(id, { res, t });
    p.stdin.write(JSON.stringify({ id, op: name, ...extra }) + '\n');
  });
  if (!r.ok && name !== 'hold') lastFail = Date.now();
  if (r.ok) lastFail = 0;
  return r;
}

// keep the link up (and so the X5 hotspot) for secs; 0 lets it go after the idle time
export const hold = (secs, connect = false) => op('hold', { secs, connect });

// Before a Wi-Fi hop: X5 Wi-Fi on over Bluetooth, link held for the hop (the hotspot stays up while a BLE session is
// held, and goes ~2 min after it ends). Best effort: skipped quickly when Bluetooth failed in the last minute.
export async function wifiOn(holdSecs = 1800) {
  if (!findPython() || Date.now() - lastFail < 60000) return { ok: false, skipped: true };
  const r = await op('wifi-on');
  if (r.ok) await hold(holdSecs);
  return r;
}
