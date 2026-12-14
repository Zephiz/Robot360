// Run X5 OSC commands from this laptop: hop the laptop Wi-Fi to the X5, run fn(osc), hop back. See docs/HARDWARE.md (X5 over Wi-Fi).
//   import { withX5 } from './x5wifi.mjs';
//   const { out, log } = await withX5(osc => osc.state());
// Only one hop runs at a time on this laptop, across every process: a lock file in %TEMP% guards it, so the wizard
// and other scripts never switch the Wi-Fi at the same time. A lock older than 3 minutes counts as stale.
// SSID and password: <workspace>\Tools\Robot360\x5.local.json (on Drive, never in Git: the repo is public):
// {"ssid": "X5 ….OSC", "password": "…"}.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, openSync, closeSync, unlinkSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { DATA_ROOT } from './paths.mjs';
import { x5Conf } from './setup.mjs';

export const X5_CONF = x5Conf(DATA_ROOT);
export const LOCK = join(os.tmpdir(), 'robot360_wifi_hop.lock');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, args, verbatim = false) {
  return new Promise((res) => {
    let out = '';
    const p = spawn(cmd, args, { windowsHide: true, windowsVerbatimArguments: verbatim });
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    p.on('error', (e) => (out += e.message));
    p.on('close', (code) => res({ code, out }));
  });
}

export const wlanSsid = async () => ((await run('netsh', ['wlan', 'show', 'interfaces'])).out.match(/^\s*SSID\s*:\s*(.+)$/m) || [])[1]?.trim() || null;
const wifiIp = async () => (await run('powershell.exe', ['-NoProfile', '-Command',
  "(Get-NetIPAddress -InterfaceAlias 'Wi-Fi' -AddressFamily IPv4 -ErrorAction SilentlyContinue).IPAddress"])).out.trim();

async function wlanJoin(ssid, test) {
  for (let i = 0; i < 4; i++) {
    // netsh wants name="X5 ….OSC" (quote after the =), which Node's own quoting does not produce
    await run('netsh', ['wlan', 'connect', `name="${ssid}"`, `ssid="${ssid}"`, 'interface="Wi-Fi"'], true);
    for (let j = 0; j < 10; j++) { await sleep(2000); if (await wlanSsid() === ssid && test(await wifiIp())) return true; }
  }
  return false;
}

async function ensureProfile({ ssid, password }) {
  if ((await run('netsh', ['wlan', 'show', 'profiles', `name="${ssid}"`], true)).code === 0) return;
  const x = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const xml = `<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>${x(ssid)}</name>` +
    `<SSIDConfig><SSID><name>${x(ssid)}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode>` +
    `<MSM><security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption>` +
    `<sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${x(password)}</keyMaterial></sharedKey></security></MSM></WLANProfile>`;
  const f = join(os.tmpdir(), 'r360_x5wifi.xml');
  writeFileSync(f, xml);
  try { await run('netsh', ['wlan', 'add', 'profile', `filename="${f}"`, 'user=current'], true); } finally { try { unlinkSync(f); } catch {} }
}

async function lock(waitMs, onWait) {
  const until = Date.now() + waitMs;
  let waited = false;
  for (;;) {
    try { const fd = openSync(LOCK, 'wx'); writeFileSync(fd, `${process.pid} ${new Date().toISOString()}\n`); closeSync(fd); return; } catch {}
    try { if (Date.now() - statSync(LOCK).mtimeMs > 180000) { unlinkSync(LOCK); continue; } } catch { continue; }
    if (Date.now() > until) throw new Error(`The laptop Wi-Fi is busy with another X5 command (${LOCK}).`);
    if (!waited) { waited = true; onWait?.(); }
    await sleep(1000);
  }
}

// fn gets the x5osc module. Returns { out, log, secs }. Throws with err.log set on failure.
export async function withX5(fn, { waitMs = 60000, onStage = null } = {}) {
  const stage = (s) => { try { onStage?.(s); } catch {} };
  let conf;
  try { conf = JSON.parse(readFileSync(X5_CONF, 'utf8')); } catch {}
  if (!conf?.ssid) throw new Error(`No X5 Wi-Fi details: create ${X5_CONF} with {"ssid": "...", "password": "..."} (shown on the X5 under Settings > Wi-Fi Settings).`);
  await lock(waitMs, () => stage('Waiting for another X5 command…'));
  const t0 = Date.now(), back = await wlanSsid(), log = [`laptop Wi-Fi was: ${back || 'not connected'}`];
  try {
    stage('Joining X5 Wi-Fi…');
    if (conf.password) await ensureProfile(conf);
    if (!await wlanJoin(conf.ssid, (ip) => ip.startsWith('192.168.42.'))) throw new Error(`Could not join "${conf.ssid}": is the X5 on with Wi-Fi switched on?`);
    log.push(`joined ${conf.ssid}`);
    const out = await fn(await import('./x5osc.mjs'));
    return { out, log, secs: (Date.now() - t0) / 1000 };
  } catch (e) {
    e.log = log; throw e;
  } finally {
    if (back && back !== conf.ssid) {
      stage('Reconnecting previous Wi-Fi…');
      log.push(await wlanJoin(back, (ip) => !!ip && !ip.startsWith('192.168.42.')) ? `back on ${back}` : `NOT back on ${back}: reconnect the laptop Wi-Fi by hand`);
    }
    try { unlinkSync(LOCK); } catch {}
  }
}
