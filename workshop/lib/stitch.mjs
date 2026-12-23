import {existsSync,statSync} from 'node:fs';
import {join,dirname,basename,isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import { DATA_ROOT } from './paths.mjs';
import { findSdk, toolsOf } from './setup.mjs';

export const STITCH_SIZES = {
  '4k': { width: 3840, height: 1920, args: ['-output_size', '3840x1920', '-bitrate', '30000000'] },
  '8k': { width: 7680, height: 3840, args: ['-output_size', '7680x3840', '-enable_h265_encoder'] },
};
export const DEFAULT_STITCH = '4k';
export const STITCH_VERSION = 1;
export const EXE = 'MediaSDKTest.exe';
// An export this pipeline stitched: <session>_360_sdk_4k.mp4. Anything else in export\ came from Studio.
export const sdkExportName = (id, size) => `${id}_360_sdk_${size}.mp4`;
export const sdkExportSize = f => (/_360_sdk_(\w+)\.mp4$/i.exec(basename(f || '')) || [])[1]?.toLowerCase() || null;
export const sdkSearched=()=> [`Put the SDK in ${join(toolsOf(DATA_ROOT), 'Insta360_SDK')} (Drive syncs it), or set INSTA360_MEDIASDK to a trusted SDK folder.`];
// INSTA360_MEDIASDK (or the saved setting) if set, else the SDK in the team workspace's Tools folder (setup.mjs)
export function findStitcher(){const d=process.env.INSTA360_MEDIASDK||findSdk(DATA_ROOT); if(!d||!isAbsolute(d))return null;const exe=join(d,EXE);return existsSync(exe)?exe:null;}

export const stitchArgs = (input, output, size) => {
  const s = STITCH_SIZES[size]; if (!s) throw new Error(`Unknown stitch size "${size}" (use ${Object.keys(STITCH_SIZES).join(' or ')}).`);
  return ['-inputs', input, '-output', output, '-stitch_type', 'optflow', ...s.args, '--log_level', 'error'];
};

// Runs the stitcher. MediaSDKTest.exe exits with 0 even when stitching fails, so success needs its "process = 100%"
// line, no "error:" line and an output file; the caller decode-checks the video as well.
// onProgress(fraction) is called as the stitcher reports percentages. signal stops it. Resolves with { seconds, lines }.
export function stitch(exe, input, output, size, { onProgress = undefined, signal = undefined } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const p = spawn(exe, stitchArgs(input, output, size), { cwd: dirname(exe), windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    const lines = [], errors = []; let buf = '', done = false;
    const take = d => {
      buf += d; const parts = buf.split(/\r\n|\r|\n/); buf = parts.pop();
      for (const raw of parts) {
        const line = raw.trim(); if (!line) continue;
        const m = /^process = (\d+)%/.exec(line);
        if (m) { if (+m[1] >= 100) done = true; if (onProgress) onProgress(+m[1] / 100); continue; }
        if (/^error:/i.test(line)) errors.push(line);
        if (lines.length < 400) lines.push(line);
      }
    };
    p.stdout.on('data', take); p.stderr.on('data', take);
    p.on('error', e => { if (!signal?.aborted) reject(new Error(`Could not start ${exe}: ${e.message}`)); }); // stopped: 'close' follows
    p.on('close', code => {
      if (signal?.aborted) return reject(signal.reason);
      take('\n');
      const seconds = (Date.now() - t0) / 1000;
      const why = errors.length ? errors.join('; ') : code !== 0 ? `exit code ${code}` : !done ? 'it stopped before 100%'
        : !existsSync(output) || statSync(output).size === 0 ? 'it wrote no file' : null;
      if (why) { const e = new Error(`The Insta360 stitcher failed on ${basename(input)}: ${why}`); return reject(Object.assign(e,{log:lines.slice(-20)})); }
      resolve({ seconds, lines });
    });
  });
}
