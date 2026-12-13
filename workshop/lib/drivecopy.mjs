// Copy a folder on Google Drive for desktop without failing on its hiccups. Drive's virtual drive (G:\) now and then
// answers a read or write with ECONNRESET, EBUSY or EPERM while it syncs (feedback field report: New session
// stopped with "ECONNRESET: connection reset by peer, copyfile ... _template\robot\README.txt"). Each file is tried
// again a few times with a short wait; a file that still fails is listed, not thrown, so the caller decides.
import { readdirSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

export const TRANSIENT = new Set(['ECONNRESET', 'EBUSY', 'EPERM', 'EACCES', 'EAGAIN', 'ETIMEDOUT', 'EIO', 'UNKNOWN', 'ENOTCONN', 'EPIPE']);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Run fn, again after a wait while it throws a transient error; other errors and the last one are thrown.
export function withRetry(fn, { tries = 5, waitMs = 400, wait = sleep } = {}) {
  for (let i = 1; ; i++) {
    try { return fn(); }
    catch (e) { if (i >= tries || !TRANSIENT.has(e && e.code)) throw e; wait(waitMs * i); }
  }
}

// Copy src into dst (folders made as needed). Returns { files, failed: [{ path, code, message }] }.
export function copyTree(src, dst, opt = {}) {
  const io = { readdir: readdirSync, mkdir: mkdirSync, copyFile: copyFileSync, ...opt.io };
  const out = { files: 0, failed: [] };
  const walk = (s, d, rel) => {
    let ents;
    try { withRetry(() => io.mkdir(d, { recursive: true }), opt); ents = withRetry(() => io.readdir(s, { withFileTypes: true }), opt); }
    catch (e) { out.failed.push({ path: rel || '.', code: e.code, message: e.message }); return; }
    for (const e of ents) {
      const r = rel ? join(rel, e.name) : e.name;
      if (e.isDirectory()) { walk(join(s, e.name), join(d, e.name), r); continue; }
      try { withRetry(() => io.copyFile(join(s, e.name), join(d, e.name)), opt); out.files++; }
      catch (err) { out.failed.push({ path: r, code: err.code, message: err.message }); }
    }
  };
  walk(src, dst, '');
  return out;
}
