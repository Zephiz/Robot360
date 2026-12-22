// Putting a finished output in place without losing the one it replaces (team, 11-a reprocess on 11 Dec
// deleted viewer\media\pano_4k.mp4 first, then Google Drive refused the new copy with EPERM, and the run was left with
// no 360 video). Rules: the old file stays until the new one is complete next to it; Drive's "busy" refusals
// (EPERM / EBUSY / EACCES, usually a viewer still playing the old file or Drive still syncing it) are tried again a few
// times; if it still fails, the old file is still there and the new one waits beside it as <name>.new.
//
//   replaceFile(src, dest)   src: a complete file (e.g. in the temp folder); it is moved, so src is gone afterwards
//   replaceDir(srcDir, destDir)
import * as nodeFs from 'node:fs';
import { dirname } from 'node:path';

// The file operations used, as one object so test/safemove.mjs can make them fail the way Google Drive does.
export const fs = { ...nodeFs };
const { existsSync, statSync, mkdirSync, readdirSync } = nodeFs;
const renameSync = (a, b) => fs.renameSync(a, b), copyFileSync = (a, b) => fs.copyFileSync(a, b), cpSync = (a, b, o) => fs.cpSync(a, b, o), rmSync = (a, o) => fs.rmSync(a, o);

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Runs fn, again after a pause while the error is a "busy" one. tries x waitMs = how long Drive gets (default 30 s).
export function retry(fn, { tries = 6, waitMs = 5000, what = '', onRetry = null } = {}) {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) {
      if (!BUSY.has(e.code) || i >= tries) throw e;
      if (onRetry) onRetry(`${what}: ${e.code}, trying again in ${Math.round(waitMs / 1000)} s (${i} of ${tries - 1})`);
      sleep(waitMs);
    }
  }
}

const busyHint = 'Google Drive or another program is still using the old file (a viewer or site viewer playing this run, or Drive still syncing it). Close the viewers of this run and run Process again.';

export function replaceFile(src, dest, opts = {}) {
  mkdirSync(dirname(dest), { recursive: true });
  // same drive: one rename replaces the old file in a single step
  try { retry(() => renameSync(src, dest), { ...opts, what: `saving ${dest}` }); return dest; }
  catch (e) { if (e.code !== 'EXDEV') throw keep(e, dest, null); }
  // another drive (temp on C:, session on Drive): copy in full beside the old one, check it, then swap
  const next = dest + '.new';
  try { retry(() => { rmSync(next, { force: true }); copyFileSync(src, next); }, { ...opts, what: `copying ${next}` }); }
  catch (e) { discard(next); throw keep(e, dest, null); }   // a full disk leaves half a copy
  if (statSync(next).size !== statSync(src).size) throw new Error(`${next} is ${statSync(next).size} bytes, ${statSync(src).size} expected: the old ${dest} was kept`);
  try { retry(() => renameSync(next, dest), { ...opts, what: `saving ${dest}` }); } catch (e) { throw keep(e, dest, next); }
  rmSync(src, { force: true });
  return dest;
}

export function replaceDir(srcDir, destDir, opts = {}) {
  mkdirSync(dirname(destDir), { recursive: true });
  const next = destDir + '.new', old = destDir + '.old', n = readdirSync(srcDir).length;
  try { retry(() => { rmSync(next, { recursive: true, force: true }); try { renameSync(srcDir, next); } catch (e) { if (e.code !== 'EXDEV') throw e; cpSync(srcDir, next, { recursive: true }); } }, { ...opts, what: `copying ${next}` }); }
  catch (e) { discard(next); throw keep(e, destDir, null); }
  if (readdirSync(next).length !== n) throw new Error(`${next} holds ${readdirSync(next).length} of ${n} files: the old ${destDir} was kept`);
  rmSync(old, { recursive: true, force: true });
  if (existsSync(destDir)) { try { retry(() => renameSync(destDir, old), { ...opts, what: `setting aside ${destDir}` }); } catch (e) { throw keep(e, destDir, next); } }
  try { retry(() => renameSync(next, destDir), { ...opts, what: `saving ${destDir}` }); }
  catch (e) {
    if (existsSync(old) && !existsSync(destDir)) {   // put the old folder back
      try { retry(() => renameSync(old, destDir), { ...opts, what: `putting back ${destDir}` }); }
      catch { throw Object.assign(new Error(`could not save ${destDir} (${e.code}). The old one is in ${old} and the new one in ${next}: rename one of them to ${destDir}. ${busyHint}`), { code: e.code }); }
    }
    throw keep(e, destDir, next);
  }
  rmSync(old, { recursive: true, force: true }); rmSync(srcDir, { recursive: true, force: true });
  return destDir;
}

// an unfinished copy: worth nothing, and it takes the room the next try needs
function discard(next) { try { rmSync(next, { recursive: true, force: true }); } catch { } }

function keep(e, dest, next) {
  return Object.assign(new Error(`could not save ${dest} (${e.code || e.message}). ${existsSync(dest) ? 'The old one is still there' : 'Nothing was there before'}${next && existsSync(next) ? `; the new one waits beside it as ${next}` : ''}. ${BUSY.has(e.code) ? busyHint : ''}`.trim()), { code: e.code });
}
