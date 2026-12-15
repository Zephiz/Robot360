// Robot360 - turn one recording session into a 360 viewer with a QA report.
// usage: node process-session.mjs [session folder] [--redo all|stitch,transcode,front,body,calib,cloud] [--stitch 4k|8k|studio] [--no-wait] [--only stitch]
//   --only stitch: only the stitched 360 export, decode-checked (the wizard's Stitch step).
//   With no export in export\, the Insta360 MediaSDK stitches one (4K unless --stitch 8k; --stitch studio waits for Studio).
//   Without a folder it lists the sessions in the data folder (see lib/paths.mjs) and asks which one.
//   Slow steps are remembered in work\steps.json and skipped next time unless their inputs changed (or --redo).
import { ProcessingAudit, compareTrack, publishText } from './lib/performance.mjs';
import {lock} from '../core/store.mjs'
import { realpathSync, existsSync, readdirSync, statSync, mkdirSync, copyFileSync, writeFileSync, rmSync, statfsSync } from 'node:fs';
import { join, dirname, basename, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { FFMPEG, FFPROBE, IS_WIN, log, warn, setLog, readJson, writeJson, fileSig, Steps, probe, ffmpeg, decodeCheck, ffBuffer, ffSync, motionSignal, grayFrames, audioClip, saveImage, progress, wrap180, writeThumbs, verifyThumbs } from './lib/util.mjs';
import { findMapDir, readMap, pathOnMap, drawPath } from './lib/map.mjs';
import { findPoseLogs, readPoseLogs, poseLogStats, keyframesFromLog, navEvents, videoWindow } from './lib/poselog.mjs';
import { findBags, readBagPoses, sqliteSupport } from './lib/bag.mjs';
import { readImu, activity, gyroBias, yawRate } from './lib/insv.mjs';
import { fitRobot, xcorrMotion, audioLag } from './lib/sync.mjs';
import { motionFromFile, trackFile, smoothShift } from './lib/bodyshift.mjs';
import { buildTrack, gyroLag, findEvents, tourData, steadyCameraDirection } from './lib/track.mjs';
import { readPcd, floorCeil, voxel, packForViewer, calibrate, yawOffsets, smoothYaw } from './lib/calib.mjs';
import { writeReport } from './lib/qa.mjs';
import { writeLas, checkLas, mapTime } from './lib/las.mjs';
import { findEdges, edgesDoc, readCloudBin } from './lib/edges.mjs';
import { edgeYaw, edgeOverlay, edgeAlignSummary, EDGE_MIN_SHARP } from './lib/edgealign.mjs';
import { cutWindow, cutFrames, cutInputArgs, clipFilter, navSpan, plannerSpan } from './lib/cut.mjs';
import { STITCH_SIZES, DEFAULT_STITCH, STITCH_VERSION, EXE, sdkExportName, sdkExportSize, findStitcher, stitch, sdkSearched } from './lib/stitch.mjs';
import { replaceFile, replaceDir } from './lib/safemove.mjs';

const VERSION = 1;
import { SESSIONS, MOUNT_FILE, MOUNT_SEED, VIEWER_FILES as TEMPLATE_FILES, partDir, driveOf } from './lib/paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(HERE, 'viewer-template');
const CUT_NOTE = 'The stitched export and the X5 originals stay whole; only the viewer copy is cut. --no-cut (or session.json "cut": false) keeps everything.';
const GYRO_LAG_DEFAULT = 0.19;   // s - X5 gyro clock ahead of the video frames when it cannot be measured (test capture, fitted on a door)
const AAC_DELAY = 0;          // s - audio lag of an untrimmed Studio export against the .insv
const AAC_FRAME = 1024 / 48000; // s - one AAC frame of the X5's 48 kHz audio (the encoder delay, see step 6)
const DEFAULT_MOUNT = { cz: 0.6, dfwd: 0, dleft: 0 };

const argv = process.argv.slice(2);
const flag = n => argv.includes(n), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const positional = argv.filter((a, i) => !a.startsWith('--') && !['--redo','--only','--stitch'].includes(argv[i - 1]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mb = b => `${(b / 1e6).toFixed(0)} MB`, gb = b => `${(b / 1e9).toFixed(2)} GB`;
const fmtT = s => s < 0 ? `-${fmtT(-s)}` : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
// Slow outputs are made in a temp folder on this PC and moved into place when ffmpeg finishes. So a run that stops
// halfway never leaves a broken video where a working one was, and Google Drive never uploads a half-written file.
// The temp folder is Windows' temp folder unless another one (e.g. on D:) is set in the wizard (lib/paths.mjs workDir).
const PART_DIR = join(partDir(),String(process.pid));
const part = f => join(PART_DIR, `${createHash('sha1').update(f).digest('hex').slice(0, 10)}_${basename(f)}`);
const dropParts = (...files) => { for (const f of files) rmSync(part(f), { force: true }); };   // a failed step leaves nothing
// parts left by a run that was stopped (Stop, or the window closed): not written to for 30 min, so no run is using them
function clearOldParts() {
  try { for (const e of readdirSync(PART_DIR)) { const f = join(PART_DIR, e); if (Date.now() - statSync(f).mtimeMs > 30 * 60e3) { rmSync(f, { force: true }); log(`  removed a leftover part of a stopped run: ${e}`); } } } catch { }
}
const freeBytes = p => { try { const s = statfsSync(p); return s.bavail * s.bsize; } catch { return null; } };
// finished outputs into place: the old file stays until the new one is complete beside it, and Drive's busy refusals
// are tried again (lib/safemove.mjs; a reprocess lost pano_4k.mp4 when Drive said EPERM after the old was deleted)
const commit = (...files) => { for (const f of files) replaceFile(part(f), f, { onRetry: m => log(`  ${m}`) }); };

async function chooseSession() {
  if (positional[0]) { const p = resolve(positional[0]); if (!existsSync(p)) throw new Error(`No such folder: ${p}`); return p; }
  const list = existsSync(SESSIONS) ? readdirSync(SESSIONS, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('_') && !d.name.startsWith('.')).map(d => join(SESSIONS, d.name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs) : [];
  if (!list.length) throw new Error(`No sessions in ${SESSIONS}. Place a copy in the sessions folder first.`);
  if (list.length === 1) return list[0];
  if (!process.stdin.isTTY) throw new Error('Several sessions - give the folder to process.');
  console.log(`Sessions in ${SESSIONS} (newest first):`); list.forEach((p, i) => console.log(`  ${i + 1}. ${basename(p)}`));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question('Which one? Type the number and press Enter [1]: ')).trim(); rl.close();
  const k = a ? Number(a) : 1; if (!(k >= 1 && k <= list.length)) throw new Error('No such number.');
  return list[k - 1];
}

function listFiles(dir, re) {
  if (!existsSync(dir)) return [];
  const out = [], walk = (q, depth) => { for (const e of readdirSync(q, { withFileTypes: true })) { const p = join(q, e.name); if (e.isDirectory() && depth < 1) walk(p, depth + 1); else if (e.isFile() && re.test(e.name)) out.push(p); } };
  walk(dir, 0); return out.sort((a, b) => statSync(b).size - statSync(a).size);
}
// Inputs come from the session's own folders, or from paths in session.json "inputs" (absolute or relative to the session).
function findInputs(sess, cfg) {
  const I = cfg.inputs || {}, abs = p => p && (isAbsolute(p) ? p : join(sess, p));
  for (const [k, value] of Object.entries(I)) for(const p of [value].flat()) if (p && !existsSync(abs(p))) throw new Error(`session.json inputs.${k} not found: ${abs(p)}`);
  const map = findMapDir(abs(I.map) || join(sess, 'robot'));
  // an X5 recording started over Wi-Fi (lib/x5osc.mjs) is VID_..._00_NNN.mp4: the same two lens streams and the same
  // motion trailer as an .insv (9536 gyro samples read from the 9 s test clip)
  const insv = abs(I.insv) || listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.insv$/i)[0] || listFiles(join(sess, 'x5'), /\.insv$/i)[0]
    || listFiles(join(sess, 'x5'), /^VID_.*_00_.*\.mp4$/i)[0] || null;
  let lrv = abs(I.lrv) || null;
  if (!lrv && insv) {
    const stem = basename(insv).replace(/\.(insv|mp4)$/i, '').replace(/^VID_/i, 'LRV_').replace(/_00_/, '_01_').toUpperCase();
    lrv = [...listFiles(join(sess, 'x5'), /\.lrv$/i), ...listFiles(dirname(insv), /\.lrv$/i)].find(f => basename(f).toUpperCase().startsWith(stem)) || null;
  }
  const frontcam = abs(I.frontcam) || listFiles(join(sess, 'frontcam'), /\.(mp4|mov|mkv)$/i)[0] || null;
  // rear camera: only recorded on the robot (lib/frontcam.mjs), so it is always a .mkv with robot-clock times
  const rearcam = abs(I.rearcam) || listFiles(join(sess, 'rearcam'), /\.mkv$/i)[0] || null;
  // robot\cams.json (lib/frontcam.mjs copy): first-frame time of each robot-camera file on the robot clock
  const camsJson = existsSync(join(sess, 'robot', 'cams.json')) ? readJson(join(sess, 'robot', 'cams.json')) : null;
  const exp = abs(I.export) || listFiles(join(sess, 'export'), /\.mp4$/i)[0] || null;
  // pose logs from the laptop pose logger (route runs before ; removed since, the robot records its own path); session.json inputs.poselog may name one or a list
  const poselog = I.poselog ? [I.poselog].flat().map(abs) : findPoseLogs(join(sess, 'robot'));
  // the robot's own recording (ros2 bag from the capture wizard, robot\<session>\*.db3); session.json inputs.bag may name one
  const bags = I.bag ? [I.bag].flat().map(abs) : findBags(join(sess, 'robot'));
  return { map, insv, lrv, frontcam, rearcam, camsJson, export: exp, poselog, bags };
}

// The cams.json entry for a robot-camera file, matched by file name. Its robot-clock time of the first frame (UTC epoch s)
// plus the file's own start_time gives: robot clock = epoch0 + t, with t the time inside the file as players count it.
function robotCamClock(inp, file) {
  if (!file || !inp.camsJson) return null;
  const e = (inp.camsJson.files || []).find(f => f.file && basename(f.file) === basename(file));
  if (!e || !Number.isFinite(e.first_frame_epoch)) return null;
  const st = Number(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'csv=p=0', file], { encoding: 'utf8' }).stdout.trim()) || 0;
  // a player counts from the first frame, so t = pts - start_time; robot clock = first_frame_epoch + pts
  return { epoch0: e.first_frame_epoch + st, entry: e };
}

// Where the robot path of a route run comes from. A session can hold leftovers of an earlier attempt (the laptop
// log of a 10:40 try that was stopped, next to the 11:12 run's video), so a source is only used if its time span
// overlaps the X5 recording (10 min slack for clock differences between the robot, the laptop and the X5).
// The on-board recording wins over laptop logs: it has no Wi-Fi gaps and the two use different clocks, so they are never mixed.
async function choosePath(inp, x5Start, x5Dur) {
  const cands = [];
  for (const f of inp.bags) { const l = await readBagPoses(f); if (l.samples.length) cands.push({ ...l, onboard: true, label: `on-board recording (${l.source})`, clock: 'robot' }); else log(`  on-board recording ${f}: no poses in it, not used`); }
  for (const f of inp.poselog) { const l = readPoseLogs([f]); if (l.samples.length) cands.push({ ...l, onboard: false, label: 'pose log (laptop)', clock: 'laptop' }); else log(`  pose log ${f}: no poses in it, not used`); }
  if (!cands.length) return null;
  const when = t => new Date(t * 1000).toLocaleTimeString('en-GB', { hour12: false });
  const near = c => !x5Start || (c.samples.at(-1).t >= x5Start - 600 && c.samples[0].t <= x5Start + x5Dur + 600);
  const pick = cands.filter(c => c.onboard && near(c)).sort((a, b) => b.samples.length - a.samples.length).slice(0, 1);
  if (!pick.length) pick.push(...cands.filter(c => !c.onboard && near(c)));
  if (!pick.length) { pick.push(...cands.filter(c => !c.onboard)); if (!pick.length) pick.push(cands[0]); log('  no path source overlaps the X5 recording in time; using what there is (check the clocks)'); }
  const skipped = cands.filter(c => !pick.includes(c));
  for (const c of skipped) log(`  not used: ${c.files[0]} (${c.label}, ${when(c.samples[0].t)}-${when(c.samples.at(-1).t)}${near(c) ? '' : ', not during the X5 recording'})`);
  const merged = pick.length === 1 ? pick[0] : { ...readPoseLogs(pick.flatMap(c => c.files)), onboard: false, label: pick[0].label, clock: 'laptop' };
  log(`  robot path from: ${merged.files.join(', ')} (${merged.label}, ${when(merged.samples[0].t)}-${when(merged.samples.at(-1).t)})`);
  return { ...merged, skipped: skipped.flatMap(c => c.files) };
}

async function waitForExport(sess, cfg) {
  const dir = join(sess, 'export'); let last = null;
  log(`\nWaiting for the stitched export to appear in ${dir}`);
  log('(checks every 15 s and carries on once the file has stopped growing; press Ctrl+C to stop and run this again later)');
  for (;;) {
    await sleep(15000);
    const f = findInputs(sess, cfg).export; if (!f) continue;
    const size = statSync(f).size;
    if (last && last.f === f && last.size === size) { try { const p = probe(f); if (p.video && p.duration > 0) return f; } catch { } }
    if (!last || last.f !== f || last.size !== size) process.stdout.write(`\r  ${basename(f)}: ${gb(size)} so far...   `);
    last = { f, size };
  }
}

function studioInstructions(sess, insv, lrv) {
  return [
    'Stitch the 360 video in Insta360 Studio (this PC has no Insta360 MediaSDK, or --stitch studio was given):',
    `  1. Open ${insv} in Studio${lrv ? ' (keep the LRV file next to it)' : ''}.`,
    '  2. Do NOT trim the start. Trimming the end is fine.',
    '  3. FlowState Stabilization ON. Direction Lock on or off - either works.',
    '  4. Export as 360 Video, 4K (3840 x 1920; 5.7K and 8K also work), frame rate "match source".',
    `  5. Save it into ${join(sess, 'export')}`,
  ].join('\n');
}

let audit;
function finishAudit(status) {
  if (!audit) return;
  try {
    const report = audit.finish(status);
    const slowest = audit.data.stages.reduce((a, b) => a && a.wallMs >= b.wallMs ? a : b, null);
    if (slowest) log('  Timing: work/' + report + ' | longest stage: ' + slowest.name + ' (' + (slowest.wallMs / 1000).toFixed(1) + ' s)');
  } catch (e) { warn('Could not save performance report: ' + e.message); }
  audit = null;
}

async function main() {
  if ((await sqliteSupport()) === 'flag' && !process.execArgv.includes('--experimental-sqlite')) {
    const r = spawnSync(
      process.execPath,
      ['--experimental-sqlite', '--no-warnings', ...process.execArgv, ...process.argv.slice(1)],
      { stdio: 'inherit', windowsHide: true },
    );
    process.exitCode = r.status ?? 1;
    return;
  }
  if (!FFMPEG || !FFPROBE) throw new Error('ffmpeg / ffprobe not found. Install them with:  winget install Gyan.FFmpeg   (then open a new window)');
  const sess = await chooseSession(), id = basename(sess);
  if (dirname(realpathSync(sess)) !== realpathSync(SESSIONS)) throw new Error('Process a copy inside the workshop sessions folder.');
  const release=await lock(sess);
  let released = false; const unlock = () => { if (!released) { released = true; release(); } };
  process.once('exit',unlock);
  const cfgFile = join(sess, 'session.json'), cfg = existsSync(cfgFile) ? readJson(cfgFile) : {};
  const work = join(sess, 'work'), viewer = join(sess, 'viewer'), qa = join(sess, 'qa');
  for (const d of [work, join(viewer, 'data'), join(viewer, 'media'), qa]) mkdirSync(d, { recursive: true });
  setLog(join(work, 'log.txt'));
  audit = new ProcessingAudit(work, opt('--only') === 'stitch' ? 'stitch' : 'process');
  const steps = new Steps(join(work, 'steps.json')), redo = new Set((opt('--redo') || '').split(',').filter(Boolean));
  // --redo front matches the steps front_video and motion_front (a redo word matches any part of a step name).
  const done = (name, key, outs = []) => !redo.has('all') && !name.split('_').some(p => redo.has(p)) && !redo.has(name) && steps.ok(name, key, outs);
  const checks = [], check = (name, status, value, note) => { checks.push({ name, status, value, note }); if (status === 'warn' || status === 'fail') warn(`${name}: ${value}${note ? ' - ' + note : ''}`); };
  const sections = [], images = [];
  const t00 = Date.now(), STEPS = 11; let stepNo = 0;
  const head = s => { audit.stage(s); log('\n[' + (++stepNo) + '/' + STEPS + '] ' + s); };
  // A video step: encode into the temp folder, decode-check every frame, then move into place. A cached video made
  // before this check existed is checked once, and made again if it is damaged. outs[0] is the video.
  const videoStep = async (name, key, outs, encode, verify = decodeCheck) => {
    const vid = outs[0];
    const sizes = steps.info(name).sizes;
    if (done(name, key, outs) && (!sizes || outs.every((o, i) => statSync(o).size === sizes[i]))) {
      if (steps.info(name).decoded) { audit.reuse(name); log('  already done'); return; }
      const c = await audit.time(name + ' cached decode', () => decodeCheck(vid));
      if (c.ok) { audit.reuse(name); steps.mark(name, key, { decoded: true }); log(`  already done (${basename(vid)} decodes cleanly)`); return; }
      warn(`${basename(vid)} is damaged (${c.errors} decode errors, first: ${c.first}) - making it again`);
    }
    mkdirSync(PART_DIR, { recursive: true }); clearOldParts();
    try { await audit.time(name + ' encode', encode); } catch (e) { dropParts(...outs); const [h, ...r] = e.message.split('\n'); e.message = [h + ' (the unfinished file was deleted; nothing was saved)', ...r].join('\n'); throw e; }
    log(`  checking every frame of ${basename(vid)} decodes…`);
    try {
      await audit.time(name === 'transcode' ? '4K decode and preview generation' : name + ' decode', async () => {
        const result = await verify(part(vid));
        if (!result.ok) throw new Error(basename(vid) + ' failed decoding: ' + result.first);
      });
    } catch (e) { dropParts(...outs); throw e; }
    log(`  decode check: ${basename(vid)} decodes cleanly`);
    await audit.time(name + ' publish', () => commit(...outs)); steps.mark(name, key, { decoded: true, sizes: outs.map(f => statSync(f).size) });
  };
  // Step 4, the stitched export: the Insta360 MediaSDK stitches one into export\ when there is none (lib/stitch.mjs).
  // Also run on its own with --only stitch (the wizard's Stitch step). Returns who stitched it; sets inp.export.
  let stitchSecs = null;
  const sdkStitch = async inp => {
    const stitchWant = String(opt('--stitch') || cfg.stitch || DEFAULT_STITCH).toLowerCase();
    if (stitchWant !== 'studio' && !STITCH_SIZES[stitchWant]) throw new Error(`--stitch ${stitchWant}: use ${Object.keys(STITCH_SIZES).join(', ')} or studio.`);
    const madeSize = sdkExportSize(inp.export);
    let stitchedBy = inp.export ? (madeSize ? `Insta360 MediaSDK (${madeSize.toUpperCase()})` : 'Insta360 Studio') : null;
    if (stitchWant !== 'studio') {
      const out = join(sess, 'export', sdkExportName(id, stitchWant)), key = `${STITCH_VERSION}|${fileSig(inp.insv)}|${stitchWant}`;
      if (!inp.export || (madeSize && (madeSize !== stitchWant || !done('stitch', key, [out])))) {
        const exe = findStitcher({ log });
        if (!exe) log(`  The Insta360 MediaSDK is not on this PC (no ${EXE}; set INSTA360_MEDIASDK to its folder), so the export comes from Studio.`);
        else {
          mkdirSync(dirname(out), { recursive: true });
          // room for it first: the stitched file is made on this laptop's disk (temp folder), then copied into the session
          // (Google Drive keeps a copy on this disk too). Twice the X5 file is a safe estimate (4K: 0.56 GB for a 0.7 GB file).
          mkdirSync(PART_DIR, { recursive: true }); clearOldParts();
          const need = 2 * statSync(inp.insv).size + 1e9, free = freeBytes(PART_DIR);
          if (!done('stitch', key, [out]) && free != null && free < need)
            throw new Error(`Not enough free space to stitch: ${gb(free)} free on ${driveOf(PART_DIR)} (the temp folder ${PART_DIR}), it needs about ${gb(need)} (twice the X5 file plus 1 GB). Nothing was written. Free space there, or in the wizard's Process step set the temp folder to a drive with more room (Change, beside Free space).`);
          await videoStep('stitch', key, [out], async () => {
            log(`  stitching ${basename(inp.insv)} at ${stitchWant.toUpperCase()} with ${exe}`);
            const r = await stitch(exe, inp.insv, part(out), stitchWant, { onProgress: f => progress('stitching', f) })
              .catch(e => { if (e.log && e.log.length) e.message += '\nLast lines from the stitcher:\n' + e.log.slice(-8).map(l => '  ' + l).join('\n'); throw e; });
            stitchSecs = r.seconds;
            log(`  stitched in ${(r.seconds / 60).toFixed(1)} min`);
          });
          // an export of the other size that this pipeline made earlier is replaced (never a Studio export)
          for (const f of listFiles(join(sess, 'export'), /_360_sdk_\w+\.mp4$/i)) if (f !== out) { rmSync(f); log(`  removed ${basename(f)} (stitched here earlier at another size)`); }
          inp.export = out; stitchedBy = `Insta360 MediaSDK (${stitchWant.toUpperCase()})`;
        }
      }
    }
    return stitchedBy;
  };
  // --only stitch: just the stitched export, every frame decode-checked; no map or path needed. Ends with a STITCHED:
  // line the wizard shows (file, size, length, time, decode check) or an ERROR: that says why.
  const stitchOnly = async inp => {
    if (!inp.insv) throw new Error(`No X5 video in this session: there is no VID_…_00_….insv (or .mp4) in ${join(sess, 'x5')}. Collect the X5 clip first.`);
    log(`  X5 original:  ${inp.insv} (${gb(statSync(inp.insv).size)})`);
    const had = inp.export, by = await sdkStitch(inp);
    if (!inp.export) throw new Error(`The Insta360 SDK (${EXE}) was not found on this computer, so it cannot stitch here. Looked in:\n${sdkSearched().map(l => '  - ' + l).join('\n')}`);
    if (!(sdkExportSize(inp.export) && steps.info('stitch').decoded)) {
      log(`  checking every frame of ${basename(inp.export)} decodes…`);
      const c = await audit.time('Existing export decode', () => decodeCheck(inp.export));
      if (!c.ok) throw new Error(`${basename(inp.export)} does not decode cleanly (${c.errors} errors, first: ${c.first}).`);
    }
    const pe = probe(inp.export), size = statSync(inp.export).size, mins = s => `${(s / 60).toFixed(1)} min`;
    const how = stitchSecs != null ? `stitched in ${mins(stitchSecs)}, whole step ${mins((Date.now() - t00) / 1000)}` : had === inp.export ? `already there (${by}), checked in ${mins((Date.now() - t00) / 1000)}` : by;
    audit.data.counts = { exportBytes: size, fps: pe.video.fps, frames: pe.video.frames };
    finishAudit('complete');
    log(`\nSTITCHED: ${basename(inp.export)} · ${pe.video.width} x ${pe.video.height} · ${fmtT(pe.duration)} long · ${size >= 1e9 ? gb(size) : mb(size)} · ${how} · decode check OK`);
  };
  log(`Robot360 pipeline - session ${id}`);

  // ---------------------------------------------------------------- 1. inputs
  head('Finding the recordings');
  let inp = findInputs(sess, cfg);
  if (opt('--only') === 'stitch') { audit.stage('Stitch and verify'); return stitchOnly(inp); }
  if (!inp.map) throw new Error(`No robot map found. Put the map folder from the robot (map-YYYYMMDD-HHMMSS) into ${join(sess, 'robot')}`);
  if (!inp.insv) throw new Error(`No X5 video found. Put the VID_..._00_....insv file (and its LRV_ file) into ${join(sess, 'x5')}`);
  const pi = probe(inp.insv);
  log(`  map:          ${inp.map}`);
  log(`  pose log:     ${inp.poselog.length ? inp.poselog.join(', ') : 'none'}`);
  log(`  on-board rec: ${inp.bags.length ? inp.bags.join(', ') : 'none (a mapping run needs neither; a route run on an existing map needs one of the two)'}`);
  log(`  X5 original:  ${inp.insv} (${pi.duration.toFixed(1)} s, ${gb(pi.size)})`);
  log(`  X5 preview:   ${inp.lrv || 'none (optional - used to double-check timing)'}`);
  log(`  front camera: ${inp.frontcam || 'none (optional - the viewer then has no front-camera panel)'}`);
  log(`  rear camera:  ${inp.rearcam || 'none (optional, recorded on the robot)'}${inp.camsJson ? ' (times from robot\\cams.json)' : ''}`);
  log(`  360 export:   ${inp.export || 'not there yet'}`);
  const dateM = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})?/.exec(basename(inp.insv));
  const x5Start = dateM ? new Date(+dateM[1], +dateM[2] - 1, +dateM[3], +dateM[4], +dateM[5], +(dateM[6] || 0)).getTime() / 1000 : null; // X5 clock, this PC's time zone
  const recDate = dateM ? new Date(+dateM[1], +dateM[2] - 1, +dateM[3]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const title = cfg.title || `${cfg.name || id}${recDate ? ' - ' + recDate : ''}`;

  // ---------------------------------------------------------------- 2. map
  head('Reading the robot map and path');
  const plog = await choosePath(inp, x5Start, pi.duration);
  const map = readMap(inp.map, { needPoses: !plog });
  const KIND = plog ? 'Route' : 'Mapping', mappingPoses = map.poses;
  if (plog) {
    const kf = keyframesFromLog(plog.samples);
    if (kf.length < 5) throw new Error(`The ${plog.label} has only ${kf.length} localised poses (${plog.samples.length} in all) - was the robot localised on its map, and was robot360 log running during the run?`);
    map.poses = kf; map.posesFile = plog.files.join(', '); map.extraSessions = 0;
    log(`  path from the ${plog.label}: ${plog.samples.length} poses -> ${kf.length} keyframes${plog.bad ? ` (${plog.bad} unreadable lines skipped)` : ''}`);
    if (mappingPoses.length) log(`  (the map's own mapping path, ${mappingPoses.length} keyframes in poses.txt, is not used)`);
  }
  if (!map.cloud) throw new Error(`${inp.map} has no full_cloud.pcd - copy the whole map folder from the robot.`);
  const onMap = pathOnMap(map), span = map.poses.at(-1).t - map.poses[0].t;
  log(`  ${map.poses.length} keyframes over ${span.toFixed(1)} s, grid ${map.W} x ${map.H} at ${map.res} m`);
  check('Map and path line up', onMap.free >= 0.95 ? 'ok' : onMap.free >= 0.8 ? 'warn' : 'fail', `${(onMap.free * 100).toFixed(0)}% of keyframes on open floor`, 'The robot path should run through open floor on its own map.');
  if (map.extraSessions) check('Map sessions', 'warn', `${map.extraSessions + 1} sessions in the map`, 'Only the first mapping session is used.');
  if (x5Start) {
    // A route run on an existing map still carries the old mapping run's poses.txt: catch it being used by mistake.
    const dh = (map.poses[0].t - x5Start) / 3600, when = t => new Date(t * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    if (Math.abs(dh) > 6) check('Robot path is from this run', plog ? 'warn' : 'fail', `path starts ${when(map.poses[0].t)}, X5 recording ${when(x5Start)}`,
      plog ? `The ${plog.clock} clock (${plog.label}) and the X5 clock are far apart; check the X5 date and time.` : 'This map\'s poses.txt is from another run. A route run on an existing map needs a pose log: robot360 log during the run (robot\\pose_log.jsonl).');
    else check('Robot path is from this run', 'ok', `path starts ${(dh * 60).toFixed(0)} min from the X5 start`, plog ? `${plog.label} (${plog.clock} clock) against the X5 file name (X5 clock).` : 'Mapping path (robot clock) against the X5 file name (X5 clock).');
  }
  drawPath(map, join(qa, 'path.png'));
  ffSync(['-i', map.pgm, join(viewer, 'data', 'occ_grid.png')]);
  images.push({ src: 'path.png', caption: 'Robot path on its own floor plan (green = start, orange = end, blue ticks = heading at each keyframe).' });

  // ---------------------------------------------------------------- 3. X5 gyro <-> robot
  head('Syncing the X5 to the robot (gyro vs. robot turns)');
  const imu = readImu(inp.insv), act = activity(imu), gb_ = gyroBias(imu, act), W = yawRate(imu, gb_.bias);
  log(`  ${imu.n} motion samples (${imu.rate.toFixed(0)} per s); gyro zero from ${gb_.from}`);
  let fit = fitRobot(imu, W, map.poses), routeCover = null;
  if (plog) {
    // The logger usually runs longer than the X5. Measure how much of the robot's movement the video holds, then keep
    // only the keyframes inside the video and fit again (robot_t is counted from the first kept keyframe).
    const vw = videoWindow(map.poses, fit.D, imu.T[imu.n - 1]), kept = vw.kept;
    routeCover = vw.cover;
    if (kept.length >= 5 && kept.length < map.poses.length) {
      log(`  robot path trimmed to the video: ${kept.length} of ${map.poses.length} keyframes`);
      map.poses = kept; fit = fitRobot(imu, W, map.poses);
    }
  }
  log(`  robot_t = x5_t ${fit.D >= 0 ? '+' : '-'} ${Math.abs(fit.D).toFixed(3)} s; turn match ${fit.rms.toFixed(2)} deg per keyframe (next best offset ${fit.runnerUp.D.toFixed(1)} s: ${fit.runnerUp.rms.toFixed(2)} deg)`);
  check('X5 <-> robot timing', fit.rms <= 1.5 ? 'ok' : fit.rms <= 3 ? 'warn' : 'fail', `x5 gyro_t = robot_t ${-fit.D >= 0 ? '+' : '-'} ${Math.abs(fit.D).toFixed(3)} s (match ${fit.rms.toFixed(2)} deg/keyframe)`,
    'Every robot turn between keyframes compared with the X5 gyro over the same moment. Under 1.5 deg is good.');
  const sep = fit.runnerUp.rms / Math.max(0.01, fit.rms);
  check('Timing is unambiguous', sep >= 2 ? 'ok' : sep >= 1.4 ? 'warn' : 'fail', `next best offset fits ${sep.toFixed(1)}x worse`, 'If another offset fits almost as well, do the sync turns more clearly next time.');
  if (!plog) check('X5 covered the whole mapping run', fit.inVideo >= 0.97 ? 'ok' : 'warn', `${(fit.inVideo * 100).toFixed(0)}% of the robot path is in the video`, 'Start the X5 before mapping starts and stop it after.');
  else {
    check('X5 covered the whole route', routeCover >= 0.97 ? 'ok' : 'warn', `${(routeCover * 100).toFixed(0)}% of the robot's logged movement is in the video`, 'Start the X5 before the robot sets off and stop it after the robot has stopped.');
    const r0 = map.poses[0].t, st = poseLogStats(plog, r0 + fit.D, r0 + fit.D + imu.T[imu.n - 1]);
    log(`  ${plog.label} during the video: ${st.n} poses, ${st.rate.toFixed(1)} per s, longest gap ${st.maxGap.toFixed(1)} s, ${st.locKnown ? `${st.lost} not localised` : 'localisation not reported'}${st.rttMedian !== null ? `, reply ${st.rttMedian} ms` : ''}`);
    check(plog.onboard ? 'On-board recording' : 'Pose log', st.rate >= 8 && st.maxGap <= 2 ? 'ok' : st.rate >= 4 && st.maxGap <= 5 ? 'warn' : 'fail', `${st.rate.toFixed(1)} poses per s during the video, longest gap ${st.maxGap.toFixed(1)} s`,
      plog.onboard ? 'Recorded on the robot itself (ros2 bag), so Wi-Fi drops leave no gaps.' : 'From the laptop pose logger. Gaps mean the Wi-Fi dropped; the track is filled in across them from the X5 gyro.');
    if (st.locKnown) check('Robot localised', st.lostShare <= 0.01 && st.lostRun <= 2 ? 'ok' : st.lostShare <= 0.05 ? 'warn' : 'fail', `${((1 - st.lostShare) * 100).toFixed(1)}% of poses localised${st.confMedian !== null ? `, confidence median ${st.confMedian}` : ''}`,
      'The robot reports when it has lost its place on the map; those poses are left out.');
  }
  check('Gyro scale', Math.abs(fit.lsbPerDps / 16.4 - 1) <= 0.05 ? 'ok' : 'warn', `${fit.lsbPerDps.toFixed(2)} units per deg/s (nominal 16.4)`, 'A far-off value means the match latched onto the wrong turns.');
  sections.push({ title: 'Biggest robot turns: robot map vs. X5 gyro', text: 'Each row is one turn between two robot keyframes. Both columns should agree within a degree or two.',
    head: ['Robot time (s)', 'X5 video time (s)', 'Robot turned (deg)', 'X5 turned (deg)', 'Difference'],
    rows: fit.turns.map(t => [`${t.a.toFixed(1)}-${t.b.toFixed(1)}`, `${(t.a - fit.D).toFixed(1)}-${(t.b - fit.D).toFixed(1)}`, t.robot.toFixed(1), t.camera.toFixed(1), (t.camera - t.robot).toFixed(1)]) });

  // ---------------------------------------------------------------- 4. the stitched export
  // With no export yet, the Insta360 MediaSDK stitches one into export\ (lib/stitch.mjs): 4K by default, --stitch 8k
  // (or session.json "stitch": "8k") for full size, --stitch studio to wait for a Studio export instead. A Studio
  // export in export\ is always used as it is.
  head('Getting the stitched 360 export');
  let stitchedBy = await sdkStitch(inp);
  if (!inp.export) {
    log(studioInstructions(sess, inp.insv, inp.lrv));
    if (flag('--no-wait') || !process.stdin.isTTY) { log('\nRun this again once the export is in the export folder.'); finishAudit('waiting'); process.exitCode = 2; return; }
    inp.export = await audit.time('Waiting for Studio', () => waitForExport(sess, cfg)); log(''); stitchedBy = 'Insta360 Studio';
  }
  audit.data.counts.exportBytes = statSync(inp.export).size;
  const pe = probe(inp.export), fps = pe.video.fps, fpsStr = pe.video.rate;
  log(`  ${basename(inp.export)}: ${pe.video.width} x ${pe.video.height}, ${fps.toFixed(3)} fps, ${pe.duration.toFixed(1)} s`);
  if (Math.abs(pe.video.width - 2 * pe.video.height) > 2) throw new Error(`${inp.export} is ${pe.video.width} x ${pe.video.height}, not a 2:1 360 video. Export it as "360 Video" in Studio.`);
  check('Export format', pe.video.width >= 3840 ? 'ok' : 'warn', `${pe.video.width} x ${pe.video.height}, ${fps.toFixed(2)} fps, stitched by ${stitchedBy}`, '4K or larger; paused frames are shown at this size (--stitch 8k for sharper ones).');
  if (pi.video && Math.abs(pi.video.fps - fps) > 0.01) check('Export frame rate', 'fail', `${fps.toFixed(3)} fps vs. ${pi.video.fps.toFixed(3)} fps original`, 'Export with frame rate "match source".');

  // ---------------------------------------------------------------- 4b. cut to the route (route runs)
  // The viewer keeps only the route itself: from the moment the robot reaches point 1 to the moment it stops at the
  // last point, with no margins (lib/cut.mjs; the export and the originals stay whole). c0 = the export frame that becomes the viewer's
  // frame 0. Off with --no-cut or session.json "cut": false; mapping runs are never cut.
  let cut = null; const c0 = () => (cut ? cut.c0 : 0), clockFile = join(work, 'cut_clock.json');
  if (plog && !flag('--no-cut') && cfg.cut !== false) {
    log('\n  Cutting the video to the route (stage 4 continued)');
    // the wizard's navigation log first, else the planner path in the on-board recording (runs before 14:30)
    const nav = plog.clock === 'robot' ? (navSpan(join(sess, 'robot', 'navstate.jsonl')) || plannerSpan(plog.planner)) : null;
    const w = cutWindow({ samples: plog.samples, nav });
    // export frame 0 on the robot clock: r0 + D + gyro lag + export start. The lag and the export start are measured
    // only after the 4K copy is made (stages 6 and 7), so the first Process uses the default lag; when the measured
    // clocks move an end by more than a frame, Process saves them (work\cut_clock.json) and cuts once more with them.
    let clk = null; try { clk = existsSync(clockFile) ? readJson(clockFile) : null; } catch { clk = null; }
    const useClk = !!(clk && clk.export === fileSig(inp.export) && Number.isFinite(clk.lag) && Number.isFinite(clk.Ef));
    const R = map.poses[0].t + fit.D + (useClk ? clk.lag + clk.Ef / fps : GYRO_LAG_DEFAULT), total = Math.round(pe.duration * fps);
    log(useClk ? `  clocks measured on this export: gyro lag ${clk.lag.toFixed(3)} s, export start ${clk.Ef} frames` : `  clocks not measured yet on this export: gyro lag ${GYRO_LAG_DEFAULT} s assumed`);
    const fr = w && cutFrames(w, { R, fps, frames: total });
    if (!w) log('  could not tell where the route starts and ends: the whole video is kept');
    else if (!fr) log(`  the video already holds only the route: nothing to cut (${fmtT((w.from - R))} - ${fmtT((w.to - R))} of ${fmtT(pe.duration)})`);
    else {
      cut = { ...fr, from: +(fr.c0 / fps).toFixed(3), to: +(fr.c1 / fps).toFixed(3), full: +pe.duration.toFixed(3), how: w.how, nav: !!nav, start: w.start, end: w.end, measuredClock: useClk };
      // keyframes outside the kept part would draw the set-up and the walk back on the floor plan: keep 1 s around it.
      // robot_t is counted from the first keyframe, so the fit's offset moves with it.
      const kept = map.poses.filter(p => p.t >= w.from - 1 && p.t <= w.to + 1);
      if (kept.length >= 5 && kept.length < map.poses.length) {
        const r0 = map.poses[0].t; fit = { ...fit, D: fit.D + r0 - kept[0].t, robotT0: kept[0].t }; map.poses = kept;
        log(`  robot path cut to the route: ${kept.length} keyframes kept`);
      }
      log(`  kept ${fmtT(cut.from)} - ${fmtT(cut.to)} of the ${fmtT(pe.duration)} export (frames ${cut.c0}-${cut.c1 - 1}); start: ${w.how.start}, end: ${w.how.end}`);
      check('Cut to the route', 'ok', `${fmtT(cut.to - cut.from)} kept of ${fmtT(pe.duration)}: ${fmtT(cut.from)} before the start and ${fmtT(pe.duration - cut.to)} after the end left out`,
        `Start: ${w.how.start}; end: ${w.how.end}. ${CUT_NOTE}`);
    }
  }

  // ---------------------------------------------------------------- 5. 4K copy + motion + robot-body band (one pass)
  head('Making the 4K playback copy');
  const pano = join(viewer, 'media', 'pano_4k.mp4'), motRaw = join(work, 'motion_192x96.gray'), bandRaw = join(work, 'band_960x120.gray');
  const tcKey = `${VERSION}|${fileSig(inp.export)}${cut ? `|cut-v3 ${cut.c0}-${cut.c1}` : ''}`;
  const checkCutCounts = (pFile, mFile, bFile) => {
    const bN = statSync(bFile).size / (960 * 120);
    const mSize = statSync(mFile).size;
    const vN = probe(pFile).video?.frames;
    if (!Number.isInteger(bN) || !bN || (cut && bN !== cut.c1 - cut.c0) || vN !== bN || mSize !== bN * 192 * 96) {
      throw new Error('Inconsistent frame counts (expected ' + (cut ? cut.c1 - cut.c0 : 'matching streams') +
        ', video=' + vN + ', band=' + bN + ', motion=' + mSize / (192 * 96) + '). Retry with --redo transcode.');
    }
    return bN;
  };
  const thumbsDir = join(viewer, 'data', 'thumbs'), thumbsMeta = join(thumbsDir, 'thumbs.json');
  const thumbsKey = () => VERSION + '|' + fileSig(pano);
  const tmpDir = part(thumbsDir);
  let thumbs, encodedFrames;
  function publishThumbs(meta) {
    thumbs = { dir: 'data/thumbs', ...meta };
    writeJson(join(tmpDir, 'thumbs.json'), thumbs);
    replaceDir(tmpDir, thumbsDir, { onRetry: m => log('  ' + m) });
    steps.mark('thumbs', thumbsKey());
    log('  hover previews: ' + thumbs.n + ' pictures, all checked');
  }
  const encodePano = async () => {
    const range = pe.video.range === 'tv' ? 'tv' : 'full';
    // -fps_mode passthrough on rawvideo prevents FFmpeg 7/8 from resampling filtered 24 fps streams to default 25 fps CFR
    await ffmpeg(['-y', '-threads', String(os.cpus().length), ...(cut ? cutInputArgs(cut, fps) : []), '-i', inp.export, '-filter_complex',
      `[0:v]${clipFilter(cut)}split=3[a][b][c];[a]scale=3840:1920:flags=bicubic:in_range=${range}:out_range=tv,format=yuv420p[v4k];[b]scale=192:96:flags=area,format=gray[m];[c]crop=iw:ih/4:0:ih*3/4,scale=960:120:flags=area,format=gray[band]`,
      '-map', '[v4k]', '-map', '0:a:0?', '-fps_mode', 'passthrough', '-c:v', 'libx264', '-preset', 'faster', '-crf', '20', '-profile:v', 'high', '-level', '5.1', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0',
      '-c:a', 'copy', '-movflags', '+faststart', '-color_range', 'tv', part(pano),
      '-map', '[m]', '-fps_mode', 'passthrough', '-f', 'rawvideo', part(motRaw),
      '-map', '[band]', '-fps_mode', 'passthrough', '-f', 'rawvideo', part(bandRaw)], { total: cut ? cut.to - cut.from : pe.duration, label: 'making the 4K copy' });
    encodedFrames = checkCutCounts(part(pano), part(motRaw), part(bandRaw));
  };
  // Only publish after the full decode and all JPEGs pass. On a retry with
  // cached video, the normal preview step below still handles missing previews.
  let prepared;
  try {
    await videoStep('transcode', tcKey, [pano, motRaw, bandRaw], encodePano, async file => {
      const previews = { outDir: tmpDir, duration: encodedFrames / fps };
      const result = await decodeCheck(file, { previews });
      if (result.ok) prepared = await verifyThumbs(previews);
      return result;
    });
    if (prepared) publishThumbs(prepared);
  } finally { rmSync(tmpDir, { recursive: true, force: true }); }
  const N = checkCutCounts(pano, motRaw, bandRaw);
  Object.assign(audit.data.counts, { frames: N, fps, panoBytes: statSync(pano).size,
    motionBytes: statSync(motRaw).size, bandBytes: statSync(bandRaw).size });
  log(`  ${N} frames (${(N / fps).toFixed(2)} s); 4K copy ${mb(statSync(pano).size)}`);

  // ---------------------------------------------------------------- 6. export timing (was the start trimmed?)
  head('Checking the export starts at the first recorded frame');
  const expMotion = motionFromFile(motRaw, 192, 96);
  const cachedMotion = async (name, file, w, h) => {
    const out = join(work, `motion_${name}.json`), key = `${VERSION}|${fileSig(file)}|${fpsStr}`;
    if (done('motion_' + name, key, [out])) { audit.reuse('motion_' + name); return readJson(out); }
    const m = await motionSignal(file, w, h, { fps: fpsStr, total: probe(file).duration, label: `motion of ${basename(file)}` });
    writeJson(out, m); steps.mark('motion_' + name, key); return m;
  };
  const lrvMotion = inp.lrv ? await cachedMotion('lrv', inp.lrv, 160, 80) : null;
  let Ef = 0, mE = null, aE = null;
  // with a cut, picture frame i is export frame i + c0, so the preview offset carries c0 (taken off again below)
  if (lrvMotion) { mE = xcorrMotion(expMotion, lrvMotion, { range: [c0() - 300, Math.min(lrvMotion.length - 600, c0() + Math.round(120 * fps))] }); mE.L -= c0(); log(`  picture motion vs. X5 preview: offset ${mE.L} frames (match ${mE.r.toFixed(2)})`); }
  if (pe.audio && pi.audio) {
    try { aE = audioLag(await audioClip(inp.insv, 0, 90), await audioClip(inp.export, 0, 40), 45); log(`  sound vs. X5 original: ${(aE.lag * 1000).toFixed(1)} ms (match ${aE.r.toFixed(2)})`); }
    catch (e) { warn('sound check skipped: ' + e.message.split('\n')[0]); }
  }
  // Sound decides (it is sample-accurate; on test capture the picture match said -1 frame where sound and a careful
  // hand check both said 0). Picture motion is used only without sound, and only for trims of 2 frames or more.
  // The sound reading is uncertain by one AAC frame (1024 samples, 21.3 ms = 0.64 video frames): the camera's AAC
  // encoder delay is not marked in the .insv while Studio's is marked in the export, and ffmpeg builds differ in what
  // they skip (test capture: -1.6 ms on the laptop, -23.0 ms with ffmpeg 9.1 on the gaming PC). An export can only start on
  // a whole frame, so of lag and lag +/- 1024 samples the reading that lands closest to a whole frame is used.
  let aFrames = null, aLag = null; const mOk = !!(mE && mE.r > 0.5);
  if (aE && aE.r > 0.3) {
    const c = [0, AAC_FRAME, -AAC_FRAME].map(d => { const l = aE.lag + d, x = (l - AAC_DELAY) * fps; return { l, f: Math.round(x), off: Math.abs(x - Math.round(x)) }; })
      .reduce((p, q) => q.off < p.off - 0.05 ? q : p);   // ties keep the reading as measured
    aFrames = c.f; aLag = c.l;
    if (c.l !== aE.lag) log(`  sound, allowing for the 1024-sample AAC delay: ${(c.l * 1000).toFixed(1)} ms = ${c.f} frames`);
  }
  if (aFrames !== null) Ef = aFrames; else if (mOk) Ef = Math.abs(mE.L) >= 2 ? mE.L : 0;
  else check('Export start', 'warn', 'could not be checked', 'No X5 preview (LRV) and no usable sound - assuming the start was not trimmed.');
  if (mOk || aFrames !== null) {
    const agree = !(mOk && aFrames !== null) || Math.abs(mE.L - aFrames) <= 1;
    check('Export start', Ef === 0 && agree ? 'ok' : 'warn', Ef === 0 ? 'starts at frame 0 of the recording' : `starts ${Ef} frames (${(Ef / fps).toFixed(2)} s) into the recording - corrected`,
      `${mE ? `picture: ${mE.L} frames` : ''}${mE && aE ? ', ' : ''}${aLag !== null ? `sound: ${(aLag * 1000).toFixed(0)} ms` : ''}${agree ? '' : ' - the two disagree; check the export settings'}`);
  }
  const E = (Ef + c0()) / fps; // x5_t = video_t + E (video = the 4K copy: export frame c0 is its frame 0)

  // ---------------------------------------------------------------- 7. robot body -> robot-forward direction per frame
  head('Tracking which way the robot faces in every frame');
  const refF = Math.max(0, Math.min(N - 1, Math.round(((gb_.still[0] + gb_.still[1]) / 2 - E) * fps)));
  const bodyFile = join(work, 'bodyshift.json'), bodyKey = `${VERSION}|${tcKey}|${refF}`;
  let body;
  if (done('body', bodyKey, [bodyFile])) { audit.reuse('body'); body = readJson(bodyFile); log('  already done'); }
  else {
    const t0 = Date.now(); body = trackFile(bandRaw, 960, 120, refF, f => progress('tracking the robot body', f));
    writeJson(bodyFile, body); steps.mark('body', bodyKey); log(`  took ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  }
  log(`  match ${body.nccMean.toFixed(3)} on average; ${(body.lowShare * 100).toFixed(1)}% of frames poor; ${body.stablePixels} robot pixels used`);
  check('Robot body tracking', body.nccMean >= 0.85 && body.lowShare <= 0.05 ? 'ok' : body.nccMean >= 0.7 ? 'warn' : 'fail', `match ${body.nccMean.toFixed(2)}, ${(body.lowShare * 100).toFixed(1)}% poor frames`,
    'The robot body at the bottom of the 360 picture shows which way the robot faces. Poor frames are filled in from their neighbours.');
  const sm = smoothShift(body);

  // the X5 gyro clock against the video frames: everything from the gyro and the robot (heading, position, robot-clock
  // cameras, task points) is read at gyro time = video time + E + G
  const gl = gyroLag({ imu, W, sm, fps, E }), glOk = gl.r >= 0.5 && !gl.edge;
  const G = glOk ? +gl.lag.toFixed(3) : GYRO_LAG_DEFAULT, Eg = E + G, DV = fit.D + G;   // DV: robot_t = video x5_t + DV
  log(`  X5 gyro clock ${G >= 0 ? 'ahead of' : 'behind'} the video frames by ${Math.abs(G).toFixed(3)} s (turning matches ${gl.r.toFixed(2)}; ${gl.r0.toFixed(2)} without the correction)`);
  log(`  video vs. robot: robot_t = x5_t ${DV >= 0 ? '+' : '-'} ${Math.abs(DV).toFixed(3)} s`);
  check('X5 gyro clock vs. video', glOk ? 'ok' : 'warn', glOk ? `gyro ${G.toFixed(2)} s ${G >= 0 ? 'ahead' : 'behind'}, corrected (turning match ${gl.r.toFixed(2)}, ${gl.r0.toFixed(2)} before)` : `could not be measured (match ${gl.r.toFixed(2)}): ${G} s assumed`,
    'The X5 counts its gyro time from frames the video does not keep. Measured from the robot body turning in the picture against the gyro; without it the floor path and the heading run late and swing at every turn.');
  // Exact cut (no margins): where the first and last frames really are on the robot clock, now that the export start and
  // the gyro lag are measured. Each end should be within one frame before its event; this is the landmark test's number.
  if (cut) {
    const first = map.poses[0].t + fit.D + Eg, last = first + (N - 1) / fps, f1 = 1 / fps + 0.02;
    const dS = first - cut.start, dE = last - cut.end, sgn = d => `${d >= 0 ? '+' : '-'}${Math.abs(d).toFixed(2)} s`;
    const okS = dS <= 0.02 && dS > -f1, okE = dE <= 0.02 && dE > -f1;
    cut.ends = { firstMinusStart: +dS.toFixed(3), lastMinusEnd: +dE.toFixed(3) };
    log(`  cut ends on the measured clocks: first frame ${sgn(dS)} from the route start, last frame ${sgn(dE)} from the route end`);
    // the measured clocks, for the next cut of this export (only when the gyro lag was really measured)
    if (glOk) writeJson(clockFile, { export: fileSig(inp.export), lag: G, Ef, at: new Date().toISOString() });
    if (!(okS && okE) && glOk && !cut.measuredClock && !flag('--recut')) {
      log('  an end is off by more than a frame: cutting again with the measured clocks (the 4K copy is made once more)');
      const args = [sess, ...argv.filter((a, i) => !positional.includes(a) && a !== '--redo' && argv[i - 1] !== '--redo')];
      finishAudit('recut');
      unlock();
      const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...args, '--recut'], { stdio: 'inherit', windowsHide: true });
      process.exitCode = r.status ?? 1; return;
    }
    check('Cut ends', okS && okE ? 'ok' : 'warn', `first frame ${sgn(dS)} from the route start, last frame ${sgn(dE)} from the route end`,
      `Exact cut, no margins. A + start means the arrival at point 1 is cut off; a - end means the stop at the last point is cut off. Check both against a landmark; if both are off the same way, correct that offset (then --redo transcode) before adding margins.`);
  }

  // ---------------------------------------------------------------- 8. front camera
  head('Syncing the front camera');
  let ctrlOffset = 0, hasFront = false, fr = null;
  // Robot cameras recorded on the robot (lib/frontcam.mjs) carry robot-clock times, the clock of the on-board pose
  // recording. Then robot clock at video_t = R0 + robotOffset + video_t (R0 = first keyframe), so
  // cam_t = video_t + R0 + D + E + G - epoch0, with no picture matching needed. Picture motion is still compared near that
  // offset, as a check only.
  const R0 = map.poses[0].t, onRobotClock = !!(plog && plog.clock === 'robot');
  const robotCam = async (name, file, outName) => {
    const clk = robotCamClock(inp, file);
    if (!clk) return null;
    if (!onRobotClock) { warn(`${name} camera: ${basename(file)} has robot-clock times, but the robot path is not from the on-board recording - matched by picture instead`); return null; }
    const off = R0 + fit.D + Eg - clk.epoch0, pf = probe(file);
    const m = await cachedMotion(name, file, 80, 60), ref = lrvMotion || expMotion, refOff = lrvMotion ? Ef + c0() : 0;
    const L0 = Math.round(off * fps) - refOff, near = xcorrMotion(ref, m, { range: [L0 - Math.round(2 * fps), L0 + Math.round(2 * fps)] });
    const dm = (near.L - L0) / fps;
    log(`  ${name} camera (${basename(file)}, robot clock): cam_t = video_t ${off >= 0 ? '+' : '-'} ${Math.abs(off).toFixed(3)} s; picture motion agrees within ${dm.toFixed(2)} s (match ${near.r.toFixed(2)})`);
    check(`${name[0].toUpperCase() + name.slice(1)} camera timing`, Math.abs(dm) <= 0.2 && near.r >= 0.4 ? 'ok' : Math.abs(dm) <= 0.5 || near.r < 0.4 ? 'warn' : 'fail',
      `${off >= 0 ? '+' : '-'}${Math.abs(off).toFixed(3)} s from the robot clock; picture says ${dm >= 0 ? '+' : ''}${dm.toFixed(2)} s more (match ${near.r.toFixed(2)})`,
      'Recorded on the robot with the robot clock, the same clock as the on-board pose recording. The picture comparison is only a check; a still robot gives a weak match.');
    const out = join(viewer, 'media', outName), key = `${VERSION}|${fileSig(file)}|vfr-ms`;
    // frames keep their own times (passthrough): the rear camera runs at ~13 fps with gaps, and the robot-clock offset
    // only holds if no frame is added or dropped
    await videoStep(`${name}_video`, key, [out], () => ffmpeg(['-y', '-i', file, '-map', '0:v:0', '-an', '-fps_mode', 'passthrough', '-enc_time_base', '1/1000', '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-video_track_timescale', '1000', '-movflags', '+faststart', '-f', 'mp4', part(out)], { total: pf.duration, label: `${name}-camera copy` }));
    return off;
  };
  let rearOffset = null;
  if (inp.frontcam && /\.mkv$/i.test(inp.frontcam)) {
    const off = await robotCam('front', inp.frontcam, 'controller.mp4');
    if (off !== null) { ctrlOffset = off; hasFront = true; }
  }
  if (inp.rearcam) {
    rearOffset = await robotCam('rear', inp.rearcam, 'rear.mp4');
    if (rearOffset === null) log(`  rear camera ${basename(inp.rearcam)}: no robot-clock time for it (robot\\cams.json) - not shown`);
  }
  if (hasFront) { /* front camera already placed from the robot clock */ }
  else if (!inp.frontcam) log('  no front-camera video - skipped');
  else {
    const pf = probe(inp.frontcam), fMotion = await cachedMotion('front', inp.frontcam, 80, 60);
    const ref = lrvMotion || expMotion, refOff = lrvMotion ? Ef + c0() : 0;
    // Both file names carry their start time (X5 VID_YYYYMMDD_HHMMSS, robot app / ShareMe YYYY-MM-DD-HH-MM-SS). Search
    // near that first: on the robot stood still for a minute at the start and the free search latched onto
    // -137.7 s (match 0.93 vs 0.87) where the names say about +11 s. Clocks of the phone/robot and the X5 can differ,
    // so the window is +-45 s; outside it only if nothing inside matches.
    const fm = /(\d{4})-?(\d{2})-?(\d{2})[-_ T](\d{2})[-_:]?(\d{2})[-_:]?(\d{2})/.exec(basename(inp.frontcam));
    const fStart = fm ? new Date(+fm[1], +fm[2] - 1, +fm[3], +fm[4], +fm[5], +fm[6]).getTime() / 1000 : null;
    const prior = x5Start && fStart && Math.abs(x5Start - fStart) < 600 ? Math.round((x5Start - fStart) * fps) - (lrvMotion ? Ef : -c0()) : null;
    const free = xcorrMotion(ref, fMotion);
    fr = free;
    if (prior !== null) {
      const near = xcorrMotion(ref, fMotion, { range: [prior - Math.round(45 * fps), prior + Math.round(45 * fps)] });
      log(`  file names: front camera started ${(x5Start - fStart).toFixed(0)} s before the X5; best match near that ${((near.L + refOff) / fps).toFixed(3)} s (${near.r.toFixed(2)}), anywhere ${((free.L + refOff) / fps).toFixed(3)} s (${free.r.toFixed(2)})`);
      // the free answer on only overlapped the last third of the video (the other two parts had no overlap at all),
      // the one near the file times agreed in all three parts (499 / 499 / 498 frames): trust whichever agrees with itself
      const agrees = x => x.windows.every(w => w.r > 0 && Math.abs(w.L - x.L) <= 3);
      if (near.r >= 0.4 && (agrees(near) || !agrees(free) || near.r >= free.r - 0.1)) fr = { ...near, second: agrees(free) && Math.abs(free.L - near.L) > 90 ? free : near.second };
    }
    ctrlOffset = (fr.L + refOff) / fps;
    const drift = Math.max(...fr.windows.map(w => Math.abs(w.L - fr.L)));
    log(`  front_t = video_t ${ctrlOffset >= 0 ? '+' : '-'} ${Math.abs(ctrlOffset).toFixed(3)} s (match ${fr.r.toFixed(2)}, next best ${fr.second.r.toFixed(2)}; parts differ by up to ${drift} frames)`);
    const good = fr.r >= 0.6 && fr.second.r < fr.r * 0.75, ok2 = fr.r >= 0.4;
    check('Front camera timing', good ? 'ok' : ok2 ? 'warn' : 'fail', `${ctrlOffset >= 0 ? '+' : '-'}${Math.abs(ctrlOffset).toFixed(3)} s (match ${fr.r.toFixed(2)}, next ${fr.second.r.toFixed(2)})`,
      'Movement in the front camera compared with movement in the 360 video. Check the side-by-side pictures below.');
    check('Front camera keeps time', drift <= 2 ? 'ok' : 'warn', `start / middle / end agree within ${drift} frames`, 'A growing difference means the front-camera recording drops frames.');
    sections.push({ title: 'Front camera match in three parts of the run', head: ['Part of the 360 video', 'Offset (frames)', 'Match'],
      rows: fr.windows.map(w => [`${fmtT((w.i0 - refOff) / fps)} - ${fmtT((w.i1 - refOff) / fps)}`, String(w.L + refOff), w.r.toFixed(2)]) });
    if (fr.r >= 0.4) {
      hasFront = true;
      const ctrl = join(viewer, 'media', 'controller.mp4'), key = `${VERSION}|${fileSig(inp.frontcam)}`;
      await videoStep('front_video', key, [ctrl], () => ffmpeg(['-y', '-i', inp.frontcam, '-map', '0:v:0', '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-g', '15', '-keyint_min', '15', '-sc_threshold', '0', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-f', 'mp4', part(ctrl)], { total: pf.duration, label: 'front-camera copy' }));
    }
  }


  // ---------------------------------------------------------------- 9. track
  head('Building the robot track');
  const track = buildTrack({ imu, W, k: fit.k, D: fit.D, act, poses: map.poses, frames: N, fps, E: Eg });
  const heading = track.rows.map(r => r[2]), events = findEvents(track.rows, heading, track.keyframes, fps, KIND);
  if (plog) {
    // task points reached (navigation state 1007/1 -> "point reached"), in export time
    const r0 = map.poses[0].t;
    for (const e of navEvents(plog)) { const t = e.t - r0 - fit.D - Eg; if (e.status === 4 && t >= 0 && t <= N / fps) events.push({ t: +t.toFixed(2), label: `Task point ${e.point} reached` }); }
    events.sort((a, b) => a.t - b.t);
  }
  log(`  gyro drift corrected to the keyframes: ${track.driftRms.toFixed(2)} deg rms (max ${track.driftMax.toFixed(1)})`);
  log(`  events: ${events.map(e => `${e.label} ${fmtT(e.t)}`).join(', ')}`);
  const syncTurns = events.filter(e => e.label.startsWith('Sync turn')).length;
  check('Sync turns found', syncTurns === 2 ? 'ok' : 'warn', `${syncTurns} of 2`, 'Turning on the spot at the start and end makes the timing match reliable.');
  check('Gyro drift', track.driftMax <= 5 ? 'ok' : 'warn', `${track.driftRms.toFixed(2)} deg rms, max ${track.driftMax.toFixed(1)} deg`, 'Difference between the X5 gyro heading and the robot keyframe heading, corrected between keyframes.');

  // ---------------------------------------------------------------- 10. camera mount (fit to the lidar) + cloud
  head('Fitting the camera position to the lidar map');
  const pcd = readPcd(map.cloud), fc = floorCeil(pcd.xyz);
  writeJson(join(qa,'cloud.json'),pcd.qa)
  check('Lidar integrity', pcd.qa.atOrigin>pcd.n*.01 || pcd.qa.span.includes(0) ? 'warn' : 'ok', pcd.n+' finite points', 'Extent in metres '+pcd.qa.span.map(v=>v.toFixed(2)).join(' × ')+'. Points at origin '+pcd.qa.atOrigin+'.')
  log(`  ${pcd.n} lidar points; floor at ${fc.floorZ} m, ceiling at ${fc.ceilZ} m (lidar height)`);
  const prior = existsSync(MOUNT_FILE) ? readJson(MOUNT_FILE) : existsSync(MOUNT_SEED) ? readJson(MOUNT_SEED) : DEFAULT_MOUNT;
  const calFile = join(work, 'calib.json'), calKey = `${VERSION}|${tcKey}|${fileSig(map.cloud)}|${fit.D.toFixed(3)}|${Ef}|${G}|${bodyKey}|${JSON.stringify([prior.cz, prior.dfwd, prior.dleft])}`;
  let cal;
  if (done('calib', calKey, [calFile])) { audit.reuse('calib'); cal = readJson(calFile); log('  already done'); }
  else {
    const t0 = Date.now(), rate = i => Math.abs(heading[Math.min(N - 1, i + 15)] - heading[Math.max(0, i - 15)]) * fps / 30;
    const kt0 = track.keyframes[0].t + 2, kt1 = track.keyframes.at(-1).t - 1, picks = [];
    for (let j = 0; j < 12; j++) {
      const tc = kt0 + (kt1 - kt0) * (j + 0.5) / 12; let best = null;
      for (let dt = -1.5; dt <= 1.5; dt += 0.1) { const f = Math.round((tc + dt) * fps); if (f >= 0 && f < N && (!best || rate(f) < best.r)) best = { f, r: rate(f) }; }
      if (best && !picks.some(p => Math.abs(p.f - best.f) < fps)) picks.push(best);
    }
    const frames = picks.map(({ f }, i) => { progress('reading frames', (i + 1) / picks.length);
      return { f, gray: ffBuffer(['-ss', ((f + 0.5) / fps).toFixed(4), '-i', pano, '-frames:v', '1', '-vf', 'scale=1024:512:flags=area,format=gray', '-f', 'rawvideo']),
        r: { x: track.rows[f][0], y: track.rows[f][1], h: heading[f], fwd: sm[f] } }; });
    const c = calibrate({ cloud: voxel(pcd.xyz, 0.04), frames, floorZ: fc.floorZ, ceilZ: fc.ceilZ, prior, log });
    for (const [j, k] of [0, 4, 7, 10].filter(k => k < frames.length).entries()) saveImage(join(qa, `align_${j + 1}.jpg`), c.W, c.H, c.overlay(k), 3);
    cal = { ...c.q, score: c.score, perFrame: c.perFrame, yawSearch: c.yawSearch, heightCheck: c.heightCheck, frames: picks.map(p => p.f), overlays: [0, 4, 7, 10].filter(k => k < frames.length).map(k => picks[k].f) };
    writeJson(calFile, cal); steps.mark('calib', calKey); log(`  took ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  }
  const camera = { mountYaw: cal.dyaw, cz: cal.cz, dfwd: cal.dfwd, dleft: cal.dleft, floorZ: fc.floorZ, ceilZ: fc.ceilZ };
  const camHeight = cal.cz - fc.floorZ;
  log(`  camera ${camHeight.toFixed(2)} m above the floor, ${cal.dfwd.toFixed(2)} m ahead, ${(-cal.dleft).toFixed(2)} m right of the lidar; robot forward at ${wrap180(cal.dyaw).toFixed(1)} deg in the reference frame`);
  const ys = cal.yawSearch;
  check('Camera direction fit', ys.ratio >= 1.5 ? 'ok' : ys.ratio >= 1.2 ? 'warn' : 'fail', `best direction ${ys.ratio.toFixed(1)}x clearer than the next (${wrap180(ys.secondYaw - ys.yaw).toFixed(0)} deg away)`,
    'Lidar edges rendered from the camera position compared with edges in 12 frames, all the way round. Red lines in the pictures should sit on the real edges.');
  const hOk = camHeight > 0.6 && camHeight < 2.0;
  check('Camera height', hOk ? 'ok' : 'warn', `${camHeight.toFixed(2)} m above the floor`, 'Should match where the X5 is mounted on the robot.');
  if (hOk && ys.ratio >= 1.5) writeJson(MOUNT_FILE, { cz: cal.cz, dfwd: cal.dfwd, dleft: cal.dleft, from: id, at: new Date().toISOString() });
  // heading check against the map every 0.5 s: the mount fit is one number for the whole run, but the X5's direction
  // lock and the robot heading wander a few degrees (2-5 deg near the fire-exit wall), which moves a click
  // 20-40 cm sideways at 6 m and makes measurements slip onto nearer surfaces
  audit.stage('Checking camera heading');
  const yawFile = join(work, 'yawfix.json'), yawKey = `${VERSION}|${calKey}|${cal.cz}|${cal.dfwd}|${cal.dleft}|${cal.dyaw}`;
  let yawS;
  if (done('yawfix', yawKey, [yawFile])) { audit.reuse('yawfix'); yawS = readJson(yawFile); log('  heading check already done'); }
  else {
    const t0 = Date.now(), STEP = 15, FS = 1024 * 512;
    const buf = ffBuffer(['-i', pano, '-vf', `select='not(mod(n\\,${STEP}))',scale=1024:512:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo']);
    const frames = []; for (let j = 0; j * FS < buf.length && j * STEP < N; j++) { const f = j * STEP; frames.push({ f, gray: buf.subarray(j * FS, (j + 1) * FS), r: { x: track.rows[f][0], y: track.rows[f][1], h: heading[f], fwd: sm[f] } }); }
    yawS = yawOffsets({ cloud: voxel(pcd.xyz, 0.04), frames, floorZ: fc.floorZ, ceilZ: fc.ceilZ, q: { cz: cal.cz, dfwd: cal.dfwd, dleft: cal.dleft, dyaw: cal.dyaw }, maxDeg: 8 })
      .map(s => ({ ...s, deg: +s.deg.toFixed(2), gain: +s.gain.toFixed(3), sharp: +s.sharp.toFixed(3) }));
    writeJson(yawFile, yawS); steps.mark('yawfix', yawKey); log(`  heading check: ${frames.length} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  const yf = smoothYaw(yawS, N, fps);
  let yss = 0, ymx = 0; for (const v of yf.corr) { yss += v * v; ymx = Math.max(ymx, Math.abs(v)); }
  const yrms = Math.sqrt(yss / N), yshare = yf.used / Math.max(1, yawS.length);
  log(`  heading corrected to the map: ${yrms.toFixed(1)} deg rms, max ${ymx.toFixed(1)} deg (${yf.used} of ${yawS.length} checks clear)`);
  check('Heading matches the map', yshare >= 0.5 && ymx <= 8 ? 'ok' : 'warn', `corrected by ${yrms.toFixed(1)} deg rms (max ${ymx.toFixed(1)}), ${Math.round(yshare * 100)}% of checks clear`,
    'Every half second the lidar edges are matched with the picture, turning only. Clicks and notes land where the picture shows them.');
  const fwd0 = Array.from(sm, (v, i) => v + cal.dyaw + yf.corr[i]);
  // camera direction wobble (lib/track.mjs steadyCameraDirection): smoothed over 1 s when the stitch holds the picture
  // still in the building, before the edge alignment measures what is left
  const sd = steadyCameraDirection(fwd0, heading, fps), fwd = sd.fwd;
  log(sd.smoothed ? `  camera direction steadied: ${sd.wobble.toFixed(2)} deg rms of step wobble removed (the picture holds still: turns with the robot ${sd.share.toFixed(2)})`
    : `  camera direction kept frame by frame (the picture turns with the robot: ${sd.share.toFixed(2)})`);
  images.push(...(cal.overlays || []).map((f, j) => ({ src: `align_${j + 1}.jpg`, wide: true, caption: `Frame at ${fmtT(f / fps)}: red = edges of the lidar map drawn from where the camera is calculated to be. They should sit on walls, doors and floor edges.` })));

  audit.stage('Packing the viewer point cloud');
  const cloudOut = join(viewer, 'data', 'cloud.bin'), cloudKey = `${VERSION}|${fileSig(map.cloud)}|${fit.D.toFixed(2)}|${N}`;
  if (done('cloud', cloudKey, [cloudOut])) { audit.reuse('cloud'); log('  viewer cloud already packed'); }
  else {
    const path = []; for (let f = 0; f < N; f += 15) path.push([track.rows[f][0], track.rows[f][1]]);
    const pk = packForViewer(pcd.xyz, path, 45, 0.03);
    if (!pk.data.length || pk.data.length % 3) throw new Error('Invalid packed cloud');
    mkdirSync(PART_DIR, { recursive: true });
    writeFileSync(part(cloudOut), Buffer.from(pk.data.buffer, pk.data.byteOffset, pk.data.byteLength));
    commit(cloudOut);
    log(`  viewer cloud: ${pk.data.length / 3} points within 45 m of the path, ${mb(pk.data.byteLength)}${pk.clipped ? ` (${pk.clipped} points beyond 327 m left out)` : ''}`);
    steps.mark('cloud', cloudKey);
  }
  // every point of the map cloud as LAS, for measuring at full detail in CloudCompare (the viewer's cloud is on a 3 cm grid)
  audit.stage('Writing full resolution LAS');
  const lasOut = join(viewer, 'data', 'cloud_full.las'), lasKey = `${VERSION}|${fileSig(map.cloud)}`;
  if (done('cloud_las', lasKey, [lasOut])) { audit.reuse('cloud_las'); log('  LAS export already written'); }
  else {
    mkdirSync(PART_DIR, { recursive: true });
    writeLas(part(lasOut), pcd); const c = checkLas(part(lasOut));
    if (c.n !== pcd.n) throw new Error(`LAS export holds ${c.n} of ${pcd.n} points`);
    commit(lasOut); steps.mark('cloud_las', lasKey);
    log(`  LAS export: all ${c.n} points, ${mb(statSync(lasOut).size)}, read back OK (data/cloud_full.las)`);
  }
  // the edges the ruler snaps to (corners, door and opening frames, wall-floor / ceiling lines, top edges), from the web
  // cloud with the viewer's own code (viewer-template/edges-core.js); older runs work them out in the browser
  audit.stage('Finding measurement edges');
  const edgesOut = join(viewer, 'data', 'edges.json'), edgesKey = `${cloudKey}|edges2|${fc.floorZ}|${fc.ceilZ}`;
  if (done('edges', edgesKey, [edgesOut])) { audit.reuse('edges'); log('  edges for the ruler already found'); }
  else {
    try {
      const fz = { floorZ: fc.floorZ, ceilZ: fc.ceilZ }, res = findEdges(readCloudBin(cloudOut), fz);
      if (!res) throw new Error('no wall points between floor and ceiling');
      const d = edgesDoc(res, fz); writeJson(edgesOut, d); steps.mark('edges', edgesKey);
      log(`  edges for the ruler: ${d.walls} walls, ${d.corners} corners, ${d.openings.length} doors / openings, ${d.lines.length} edges (${(d.ms / 1000).toFixed(1)} s)`);
    } catch (e) { warn(`  edges for the ruler not found (${e.message}): the viewer works them out itself`); rmSync(edgesOut, { force: true }); }
  }
  // fine heading alignment to the building edges (lib/edgealign.mjs): corners, door frames and wall-floor lines from
  // edges.json drawn into this run's own frames at 2048 px every 0.5 s and slid sideways to where they sit on the picture's
  // edges. Measured per frame on every run, never a fixed number; added on top of the heading check above.
  audit.stage('Checking alignment against video');
  const alignFile = join(work, 'edgealign.json');
  if (existsSync(edgesOut)) {
    const alignKey = `${VERSION}|${yawKey}|${fileSig(edgesOut)}|${N}|steady${sd.smoothed ? 1 : 0}`, STEP = 15, AW = 2048, AH = 1024;
    const camOf = f => { const h = heading[f], c = Math.cos(h * Math.PI / 180), s = Math.sin(h * Math.PI / 180);
      return { x: track.rows[f][0] + cal.dfwd * c - cal.dleft * s, y: track.rows[f][1] + cal.dfwd * s + cal.dleft * c, z: cal.cz, F: fwd[f] + h }; };
    let ea;
    if (done('edgealign', alignKey, [alignFile])) { audit.reuse('edgealign'); ea = readJson(alignFile); log('  edge alignment already done'); }
    else {
      const t0 = Date.now(), lines = readJson(edgesOut).lines, ci = readCloudBin(cloudOut), cloudM = new Float32Array(ci.length), samples = [];
      for (let i = 0; i < ci.length; i++) cloudM[i] = ci[i] / 100;
      await grayFrames(pano, AW, AH, (g, n) => { if (n % STEP || n >= N) return;
        samples.push(...edgeYaw({ lines, cloud: cloudM, frames: [{ f: n, gray: g, cam: camOf(n) }], W: AW, H: AH, maxDeg: 4 })); },
      { total: N / fps, label: 'edge alignment', fps: fpsStr });
      ea = { samples: samples.map(s => ({ ...s, deg: +s.deg.toFixed(3), sharp: +s.sharp.toFixed(3), gain: +s.gain.toFixed(3), s0: +s.s0.toFixed(3), s1: +s.s1.toFixed(3) })) };
      writeJson(alignFile, ea); steps.mark('edgealign', alignKey); log(`  edge alignment: ${samples.length} frames in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
    const ef = smoothYaw(ea.samples, N, fps, { minSharp: EDGE_MIN_SHARP });
    for (let i = 0; i < N; i++) fwd[i] += ef.corr[i];
    const sum = edgeAlignSummary(ef.corr, ea.samples, ef.used, yf.corr);
    log(`  heading fine-aligned to the building edges: ${sum.text}`);
    check('Picture lined up with the building edges', sum.share >= 0.3 ? 'ok' : 'warn', sum.text,
      'Corners, door frames and wall-floor lines of the lidar map drawn into the video every half second and slid sideways to where the picture shows them. The correction is measured on this run, frame by frame.');
    if (ea.samples.length) {
      const best = ea.samples.filter(s => s.sharp >= EDGE_MIN_SHARP && !s.atEdge).sort((a, b) => Math.abs(ef.corr[b.f]) - Math.abs(ef.corr[a.f]))[0];
      if (best) {
        const g = ffBuffer(['-ss', ((best.f + 0.5) / fps).toFixed(4), '-i', pano, '-frames:v', '1', '-vf', `scale=${AW}:${AH}:flags=area,format=gray`, '-f', 'rawvideo']);
        const lines = readJson(edgesOut).lines, ci = readCloudBin(cloudOut), cloudM = Float32Array.from(ci, v => v / 100), cam = camOf(best.f);
        saveImage(join(qa, 'edge_align_before.jpg'), AW, AH, edgeOverlay(g, AW, AH, lines, cloudM, { ...cam, F: cam.F - ef.corr[best.f] }), 3);
        saveImage(join(qa, 'edge_align_after.jpg'), AW, AH, edgeOverlay(g, AW, AH, lines, cloudM, cam, [40, 220, 40]), 3);
        images.push({ src: 'edge_align_before.jpg', wide: true, caption: `Frame at ${fmtT(best.f / fps)} before the edge alignment: red = building edges from the lidar map.` },
          { src: 'edge_align_after.jpg', wide: true, caption: `The same frame after it (turned ${ef.corr[best.f] >= 0 ? '+' : ''}${ef.corr[best.f].toFixed(2)} deg): green should sit on the corners, door frames and wall-floor lines.` });
      }
    }
  } else rmSync(alignFile, { force: true });
  const mapName = basename(dirname(map.cloud));
  const cloudInfo = { grid: 0.03, points: statSync(cloudOut).size / 6, full: pcd.n, las: 'data/cloud_full.las', lasBytes: statSync(lasOut).size,
    map: mapName, mapped: mapTime(mapName), from: KIND === 'Mapping' ? 'this mapping run' : 'the mapping run' };

  audit.stage('Checking or rebuilding hover previews');
  // A cached panorama can need a separate preview rebuild.
  if (!thumbs) {
    if (done('thumbs', thumbsKey(), [thumbsMeta])) {
      try {
        const meta = readJson(thumbsMeta);
        const names = new Set(readdirSync(thumbsDir));
        if (Number.isInteger(meta.n) && meta.n > 0 && meta.n <= names.size &&
            meta.n >= Math.floor(N / fps * meta.fps) && meta.dir === 'data/thumbs' &&
            Array.from({ length: meta.n }, (_, i) => String(i).padStart(5, '0') + '.jpg').every(file => names.has(file))) {
          audit.reuse('thumbs'); thumbs = meta;
        }
      } catch (e) { warn('Cannot reuse hover previews: ' + e.message); }
    }
    if (thumbs) {
      log('  hover previews already made (' + thumbs.n + ')');
    } else {
      try {
        publishThumbs(await writeThumbs(pano, tmpDir, { duration: N / fps, label: 'floor-plan hover previews' }));
      } finally { rmSync(tmpDir, { recursive: true, force: true }); }
    }
  }

  // ---------------------------------------------------------------- 11. viewer + QA
  head('Writing the viewer and the QA report');
  for (const f of TEMPLATE_FILES) copyFileSync(join(TEMPLATE, f), join(viewer, f));
  const robotOffset = fit.D + Eg;
  const tour = tourData({ id, title, fps, rows: track.rows, heading, fwd, keyframes: track.keyframes, events, map, camera, ctrlOffset, robotOffset, hasFront, rearOffset, kind: KIND, cloudInfo, thumbs, cut,
    sync: `x5_t = robot_t ${-DV >= 0 ? '+' : '-'} ${Math.abs(DV).toFixed(3)} s; X5 gyro clock ${G} s ahead of the frames; export frame n = X5 frame n${Ef ? (Ef > 0 ? ' + ' : ' - ') + Math.abs(Ef) : ''}${hasFront ? `; front_t = export_t ${ctrlOffset >= 0 ? '+' : '-'} ${Math.abs(ctrlOffset).toFixed(3)} s` : ''}` });
  if (existsSync(edgesOut)) tour.edges = 'data/edges.json';
  const trackFilePath = join(viewer, 'data', 'track.js');
  if (tour.frames !== N || body.frames !== N || !Number.isInteger(cloudInfo.points) || cloudInfo.points <= 0)
    throw new Error('Viewer track, body or point cloud is incomplete');
  audit.data.verification = compareTrack(trackFilePath, tour);
  Object.assign(audit.data.counts, { points: cloudInfo.points, fullPoints: pcd.n, previews: thumbs.n });
  const { previous, changed } = audit.data.verification;
  check('Viewer data', 'ok', N + ' frames', 'Video, motion, body and track counts agree.');
  if (previous !== 'absent') check('Previous viewer', 'info', previous, changed.length ?
    'Review changes before relying on existing findings: ' + changed.join(', ') :
    previous === 'unreadable' ? 'The previous track could not be compared.' :
      'Compared track geometry, timing, camera, landmarks and map metadata.');
  publishText(trackFilePath, '// generated by Robot360 process-session.mjs\nwindow.TOUR = ' + JSON.stringify(tour) + ';\n');
  const insideSess = !relative(sess, inp.export).startsWith('..') && !isAbsolute(relative(sess, inp.export));
  publishText(join(viewer, 'data', 'viewer.json'), JSON.stringify({ id, title, master: insideSess ? relative(viewer, inp.export).replace(/\\/g, '/') : inp.export, masterName: basename(inp.export),
    width: pe.video.width, height: pe.video.height, fps, masterFrame0: c0(), pipeline: HERE }, null, 1));
  writeFileSync(join(viewer, 'README.txt'), viewerReadme({ title, inp, fit, Ef, fps, ctrlOffset, hasFront, cal, camHeight, fc, map, pe, plog, DV, G, glOk }));

  // pictures for the QA: front camera side by side with the 360 view straight ahead, and a contact sheet
  if (hasFront) {
    const k0 = track.keyframes[0].t, k1 = track.keyframes.at(-1).t;
    for (const [j, u] of [0.2, 0.5, 0.8].entries()) {
      const t = k0 + (k1 - k0) * u, f = Math.round(t * fps), lon = wrap180(fwd[f]), x = Math.round(((lon / 360 + 0.5) * 3840 - 480 + 3840) % 3840);
      try {
        ffSync(['-ss', ((f + 0.5) / fps).toFixed(3), '-i', pano, '-ss', Math.max(0, t + ctrlOffset).toFixed(3), '-i', join(viewer, 'media', 'controller.mp4'), '-filter_complex',
          `[0:v]split[a][b];[a][b]hstack,crop=960:720:${x}:600,scale=480:360[l];[1:v]scale=480:360,setsar=1[r];[l][r]hstack`, '-frames:v', '1', join(qa, `front_${j + 1}.jpg`)]);
        images.push({ src: `front_${j + 1}.jpg`, caption: `${fmtT(t)}: left = 360 video looking where the robot faces, right = front camera at the matched time. They should show the same view.` });
      } catch (e) { warn('front-camera picture skipped: ' + e.message.split('\n')[0]); }
    }
  }
  try {
    const every = (N / fps) / 20;
    // Windows needs a font file for drawtext; elsewhere ffmpeg finds a default font through fontconfig.
    const font = IS_WIN ? "fontfile='C\\:/Windows/Fonts/arial.ttf':" : '';
    ffSync(['-skip_frame', 'nokey', '-i', pano, '-vf', `fps=1/${every.toFixed(3)},scale=384:192,drawtext=${font}text='%{pts\\:hms}':x=6:y=6:fontsize=16:fontcolor=yellow:box=1:boxcolor=black@0.6,tile=5x4`, '-frames:v', '1', join(qa, 'contact.jpg')]);
    images.push({ src: 'contact.jpg', wide: true, caption: 'The 360 export, one frame every ' + every.toFixed(0) + ' s.' });
  } catch (e) { warn('contact sheet skipped: ' + e.message.split('\n')[0]); }

  const inputs = [
    { what: 'Robot map', file: inp.map, details: plog ? `floor plan and lidar map (path from the ${plog.label})` : `${map.poses.length} keyframes, ${span.toFixed(0)} s` },
    ...(plog ? [{ what: plog.onboard ? 'On-board recording' : 'Pose log', file: plog.files.join(', '), details: `${plog.samples.length} poses, ${map.poses.length} keyframes in the video` }] : []),
    { what: 'X5 original', file: inp.insv, details: `${pi.duration.toFixed(1)} s, ${gb(pi.size)}` },
    { what: 'X5 preview (LRV)', file: inp.lrv, details: inp.lrv ? 'used to check the export timing' : 'optional' },
    { what: 'Front camera', file: inp.frontcam, details: inp.frontcam ? `${probe(inp.frontcam).duration.toFixed(1)} s` : 'optional' },
    { what: '360 export', file: inp.export, details: `${pe.video.width} x ${pe.video.height}, ${pe.duration.toFixed(1)} s, ${gb(pe.size)}` },
  ];
  sections.unshift({ title: 'Results', head: ['What', 'Value'], rows: [
    ['X5 video time vs. robot time', `x5_t = robot_t ${-DV >= 0 ? '+' : '-'} ${Math.abs(DV).toFixed(3)} s`],
    ['X5 gyro clock vs. video', `${G >= 0 ? 'ahead' : 'behind'} by ${Math.abs(G).toFixed(3)} s${glOk ? ' (measured)' : ' (assumed)'}`],
    ['Export frame vs. X5 frame', Ef ? `export n = X5 n ${Ef > 0 ? '-' : '+'} ${Math.abs(Ef)}` : 'same frame numbers'],
    ['Front camera time', hasFront ? `front_t = video_t ${ctrlOffset >= 0 ? '+' : '-'} ${Math.abs(ctrlOffset).toFixed(3)} s` : 'no front camera'],
    ['Camera on the robot', `${camHeight.toFixed(2)} m above the floor, ${cal.dfwd.toFixed(2)} m ahead / ${(-cal.dleft).toFixed(2)} m right of the lidar`],
    ['Robot forward in the export', `${wrap180(cal.dyaw).toFixed(1)} deg at the reference frame (${fmtT(refF / fps)})`],
    ['Floor / ceiling (lidar height)', `${fc.floorZ} m / ${fc.ceilZ} m`],
    [`${KIND} in the video`, `${fmtT(track.keyframes[0].t)} - ${fmtT(track.keyframes.at(-1).t)}`],
    ['Robot path from', plog ? `${plog.label}, ${plog.files.length} file(s)${plog.skipped.length ? `; not used (not during this video): ${plog.skipped.map(f => basename(f)).join(', ')}` : ''}` : 'the map\'s mapping path (poses.txt)'],
  ] });
  audit.stage('Writing QA and session results');
  const timings = audit.section();
  timings.text = 'Elapsed time includes external tools. CPU time covers Node only. Reused steps: ' + (audit.data.reused.join(', ') || 'none') + '.';
  sections.push(timings);
  const verdict = writeReport(join(qa, 'report.html'), { title, when: new Date().toLocaleString('en-GB'), checks, inputs, sections, images });

  audit.data.qaVerdict = verdict;
  cfg.processed = { at: new Date().toISOString(), pipeline: VERSION, verdict, viewer: 'viewer', report: 'qa/report.html', path_source: plog ? (plog.onboard ? 'onboard_bag' : 'pose_log') : 'mapping', stitched_by: stitchedBy,
    sync: { x5_minus_robot_s: +(-DV).toFixed(3), gyro_ahead_of_video_s: G, export_frame_offset: Ef, front_minus_export_s: hasFront ? +ctrlOffset.toFixed(3) : null, rear_minus_export_s: rearOffset !== null ? +rearOffset.toFixed(3) : null },
    camera: { height_above_floor_m: +camHeight.toFixed(3), cz: cal.cz, dfwd: cal.dfwd, dleft: cal.dleft, mount_yaw_deg: +wrap180(cal.dyaw).toFixed(2) },
    inputs: { map: inp.map, poselog: plog ? plog.files : [], insv: inp.insv, lrv: inp.lrv, frontcam: inp.frontcam, rearcam: inp.rearcam, export: inp.export } };
  writeJson(cfgFile, cfg);

  const warns = checks.filter(c => c.status === 'warn').length, fails = checks.filter(c => c.status === 'fail').length;
  log(`\nDone in ${((Date.now() - t00) / 60000).toFixed(1)} min. ${fails ? `${fails} check(s) FAILED, ` : ''}${warns ? `${warns} warning(s)` : fails ? '' : 'all checks passed'}.`);
  log(`  Viewer:     ${join(viewer, 'Open 360 Viewer.cmd')}`);
  log(`  QA report:  ${join(qa, 'report.html')}`);
  writeFileSync(join(work, 'last_result.txt'), `${verdict}\n${join(qa, 'report.html')}\n${join(viewer, 'Open 360 Viewer.cmd')}\n`);
  if (flag('--open')) spawn('cmd', ['/c', 'start', '', join(qa, 'report.html')], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
  if (cfg.site) {   // the run belongs to a site (repeat inspections): rebuild the site so it shows up there
    audit.stage('Rebuilding Site reports');
    try { const { buildSite, loadIssues, writeReports } = await import('./lib/site.mjs'); const { SITES } = await import('./lib/paths.mjs');
      const site = buildSite(cfg.site, { sessionsDir: dirname(sess), sitesDir: SITES, log }); writeReports(join(SITES, cfg.site), site, loadIssues(join(SITES, cfg.site)));
      log(`  Site:       robot360 view --site ${cfg.site}`); }
    catch (e) { log(`  ! site ${cfg.site} not rebuilt: ${e.message} (run: robot360 site build ${cfg.site})`); }
  }
}

function viewerReadme({ title, inp, fit, Ef, fps, ctrlOffset, hasFront, cal, camHeight, fc, map, pe, plog, DV, G, glOk }) {
  return `${title.toUpperCase()}
${'='.repeat(title.length)}

Start:  double-click "Open 360 Viewer.cmd" and open the printed address. Close the window to stop it.
        Use Chrome or Edge. If another viewer is already open, this one uses the next free port.

Controls
  drag ............ look around (also while paused)        wheel / + - ... zoom
  click / Space ... play / pause                            <- / -> ....... 1 s (Shift: 5 s)
  , / . ........... previous / next frame                   [ / ] ......... previous / next map keyframe
  F ............... view turns with the robot               B ............. view stays fixed to the building
  R ............... look straight ahead                     M / C ......... floor plan / front camera on-off
  N ............... new note                                L ............. notes list on-off
  Click the orange path on the floor plan to jump to when the robot was there.

Notes (highlight something and write about it)
  1. Pause where you can see the thing, press N (or "+ Note").
  2. Click points around it (dragging still looks around). Finish with a double-click, Enter, or by clicking
     the first point. One click then Enter drops a pin; two points make a line. Backspace undoes, Esc cancels.
  3. Fill in the card: category, status, severity 1-5, notes, your name. "Save note" (Ctrl+Enter) saves it.
  - Every note keeps its video time: click the time on the card, a note in the list (L), its dot under the
    timeline or its pin on the floor plan to jump back to that moment.
  - Notes are pinned to the building with the robot's lidar map and hide when a wall is in the way.
  - Notes list: search, filter by status, "Export CSV". A link like http://127.0.0.1:8360/#note=3 opens note 3.
  - Saved in data\\annotations.json (previous version in annotations.bak.json) and data\\snapshots\\.
    Processing the session again keeps the notes.

How it lines up (worked out by the Robot360 pipeline - see ..\\qa\\report.html)
  - 360 video: ${basename(inp.export)} (${pe.video.width} x ${pe.video.height}); the viewer plays a 4K copy
    (media\\pano_4k.mp4) and shows the full-size frame from the export when paused.
    Export frame n = X5 frame n${Ef ? ` ${Ef > 0 ? '+' : '-'} ${Math.abs(Ef)}` : ''}.
  - Robot position/heading: ${plog ? plog.label + ' on map ' + basename(map.dir) : basename(map.dir) + ' poses'}, synced to the X5 gyro: x5_t = robot_t ${-DV >= 0 ? '+' : '-'} ${Math.abs(DV).toFixed(3)} s
    (turn match ${fit.rms.toFixed(2)} deg per keyframe). The X5 gyro clock runs ${G.toFixed(3)} s ahead of the video frames${glOk ? ' (measured from the robot turning in the picture)' : ' (assumed)'}.
${hasFront ? `  - Front camera: ${basename(inp.frontcam)}, front_t = video_t ${ctrlOffset >= 0 ? '+' : '-'} ${Math.abs(ctrlOffset).toFixed(3)} s.\n` : '  - No front-camera video in this session.\n'}  - 360 camera on the robot (fitted to the lidar): ${camHeight.toFixed(2)} m above the floor, ${cal.dfwd.toFixed(2)} m ahead of and
    ${(-cal.dleft).toFixed(2)} m right of the lidar pose. Floor ${fc.floorZ} m, ceiling ${fc.ceilZ} m (lidar height).
  - Robot forward in the export is measured every frame from the robot body at the bottom of the picture.

Keep this folder private. Open locally on a trusted workstation.
`;
}

main().then(() => finishAudit('complete')).catch(e => { finishAudit('failed'); log(`\nERROR: ${e.message}`); if (process.env.R360_DEBUG) console.error(e); process.exitCode = 1; });
