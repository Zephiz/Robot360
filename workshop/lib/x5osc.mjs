// Insta360 X5 control over OSC (Open Spherical Camera API) on the camera's own Wi-Fi.
// The computer running this must be joined to the X5's Wi-Fi; the camera is then at 192.168.42.1.
//   node x5osc.mjs info | state | start | stop | files [n] | test [seconds] [logfile]
// Commands are sent one at a time (Insta360 asks for that); /osc/info at most once a second.

const HOST = process.env.X5_HOST || '192.168.42.1';
const HEADERS = {
  'Content-Type': 'application/json;charset=utf-8',
  Accept: 'application/json',
  'X-XSRF-Protected': '1',
};

async function req(path, body, timeoutMs = 10000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`http://${HOST}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: HEADERS,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ac.signal,
    });
    const text = await r.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} on ${path}: ${text.slice(0, 300)}`), { json });
    return json;
  } finally {
    clearTimeout(t);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const info = () => req('/osc/info');
export const state = () => req('/osc/state', {});

// Runs a command; if the camera answers "inProgress", polls /osc/commands/status until it is done.
export async function exec(name, parameters = {}, { timeoutMs = 30000 } = {}) {
  let res = await req('/osc/commands/execute', { name, parameters }, timeoutMs);
  const until = Date.now() + timeoutMs;
  while (res.state === 'inProgress' && res.id && Date.now() < until) {
    await sleep(500);
    res = await req('/osc/commands/status', { id: res.id });
  }
  if (res.state === 'error') throw Object.assign(new Error(`${name}: ${JSON.stringify(res.error)}`), { json: res });
  return res;
}

export async function startVideo() {
  await exec('camera.setOptions', { options: { captureMode: 'video' } });
  return exec('camera.startCapture');
}

export const stopVideo = () => exec('camera.stopCapture', {}, { timeoutMs: 60000 });

// Deletes the named clips only. camera.delete also takes the special values "all", "image" and "video", which wipe the
// card, so every entry must be a full URL on the camera ending in one VID_/LRV_ clip name; anything else is refused
// before a request is sent. Returns the camera's answer (results.fileUrls = files it could not delete).
const CLIP_URL = /^https?:\/\/192\.168\.42\.1(:\d+)?\/(.+\/)?(VID|LRV)_\d{8}_\d{6}_\d{2}_\d{3}\.(mp4|insv|lrv)$/i;
export async function deleteClips(urls) {
  if (!Array.isArray(urls) || !urls.length || urls.length > 4 || !urls.every(u => typeof u === 'string' && CLIP_URL.test(u)))
    throw new Error(`refused to delete (not a list of 1-4 clip URLs): ${JSON.stringify(urls)}`);
  return exec('camera.delete', { fileUrls: urls }, { timeoutMs: 60000 });
}

export async function listFiles(n = 5) {
  return exec('camera.listFiles', { fileType: 'video', startPosition: 0, entryCount: n, maxThumbSize: 0 });
}

// The X5 returns at most 15 entries per call whatever entryCount says, and "all" and "video" are ordered
// differently (7 Dec: the newest clip only showed under "video"), so page both until a page adds nothing.
export async function listAll(types = ['video', 'image']) {
  const seen = new Map();
  for (const fileType of [].concat(types)) {
    for (let start = 0; start < 5000; ) {
      const r = await exec('camera.listFiles', { fileType, startPosition: start, entryCount: 50, maxThumbSize: 0 });
      const e = r?.results?.entries || [];
      const before = seen.size;
      for (const x of e) seen.set(x.name, x);
      if (!e.length || seen.size === before) break;
      start += e.length;
    }
  }
  return [...seen.values()];
}

export const getOptions = (optionNames) => exec('camera.getOptions', { optionNames });

// Streams one camera file to `dest` (written as dest.part, renamed when complete). Returns {bytes, secs}.
export async function download(fileUrl, dest, { onProgress } = {}) {
  const fs = await import('node:fs');
  const { Readable } = await import('node:stream');
  const { pipeline } = await import('node:stream/promises');
  const t0 = Date.now();
  const r = await fetch(fileUrl, { headers: { Accept: '*/*' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} on ${fileUrl}`);
  const total = Number(r.headers.get('content-length')) || 0;
  let bytes = 0;
  const body = Readable.fromWeb(/** @type {any} */ (r.body));
  body.on('data', (c) => { bytes += c.length; onProgress?.(bytes, total); });
  await pipeline(body, fs.createWriteStream(dest + '.part'));
  if (total && bytes !== total) throw new Error(`short download ${bytes}/${total}`);
  fs.renameSync(dest + '.part', dest);
  return { bytes, total, secs: (Date.now() - t0) / 1000 };
}

// Bench test: info, state, list, record `secs` seconds, stop, list again; one JSON line per step.
export async function test(secs = 10, log = console.log) {
  const step = async (name, fn) => {
    const t0 = new Date().toISOString();
    try {
      const out = await fn();
      log(JSON.stringify({ t: t0, step: name, ok: true, out }));
      return out;
    } catch (e) {
      log(JSON.stringify({ t: t0, step: name, ok: false, err: String(e.message || e), out: e.json }));
      throw e;
    }
  };
  await step('info', info);
  await step('state', state);
  const names = (l) => l.map((e) => e.name);
  const before = names(await listAll());
  log(JSON.stringify({ step: 'files_before', n: before.length }));
  await step('start', startVideo);
  await sleep(secs * 1000);
  const stopped = await step('stop', stopVideo);
  await sleep(2000);
  const after = await listAll();
  const added = after.filter((e) => !before.includes(e.name)).map((e) => ({ name: e.name, size: e.size }));
  log(JSON.stringify({ step: 'result', newFiles: added, stopFileUrls: stopped?.results?.fileUrls ?? stopped?.results?.fileUrl ?? null }));
  return added;
}

if (process.argv[1]?.endsWith('x5osc.mjs')) {
  const [cmd = 'info', a, b] = process.argv.slice(2);
  const fs = await import('node:fs');
  const log = b ? (l) => { console.log(l); fs.appendFileSync(b, l + '\n'); } : console.log;
  const show = (o) => console.log(JSON.stringify(o, null, 1));
  try {
    if (cmd === 'info') show(await info());
    else if (cmd === 'state') show(await state());
    else if (cmd === 'start') show(await startVideo());
    else if (cmd === 'stop') show(await stopVideo());
    else if (cmd === 'files') show(await listFiles(Number(a) || 5));
    else if (cmd === 'exec') show(await exec(a, b ? JSON.parse(b) : {}));
    else if (cmd === 'list') show((await listAll(a ? a.split(',') : undefined)).map((e) => ({ name: e.name, size: e.size, w: e.width, h: e.height, t: e._dateTime })));
    else if (cmd === 'options') show(await getOptions(a.split(',')));
    else if (cmd === 'get') {
      // node x5osc.mjs get <file name> <dest folder>
      const path = await import('node:path');
      const e = (await listAll()).find((x) => x.name === a);
      if (!e) throw new Error(`not on the card: ${a}`);
      const dest = path.join(b, e.name);
      let last = 0;
      const r = await download(e.fileUrl, dest, { onProgress: (n, t) => { if (n - last > 256e6) { last = n; console.error(`${(n / 1e6).toFixed(0)}/${(t / 1e6).toFixed(0)} MB`); } } });
      show({ name: e.name, listed: e.size, ...r, mbps: +(r.bytes * 8 / 1e6 / r.secs).toFixed(1), dest });
    }
    else if (cmd === 'test') await test(Number(a) || 10, log);
    else { console.error('usage: node x5osc.mjs info|state|start|stop|files [n]|test [secs] [logfile]'); process.exit(2); }
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}
