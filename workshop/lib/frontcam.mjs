// Front and rear robot cameras recorded ON the robot (nos), so a walk out of Wi-Fi range loses nothing.
// After copying to the session, only delete the robot copy once the copy is verified (size + md5 + full decode).
//
//   import * as cams from './frontcam.mjs';
//   await cams.start({ cams: ['front', 'rear'] });   // detached ffmpeg per camera on nos, -c copy (no re-encode)
//   await cams.status();
//   await cams.stop();                                // SIGINT, ffmpeg closes the files cleanly
//   await cams.copy(sessionDir);                      // -> <session>\frontcam\, rearcam\, robot\cams.json
//
// Streams (from <workspace>/Tools/Robot360/robot.local.json): front and rear RTSP URLs. HEVC 800x600. Front ~30 fps, rear ~14 fps.
// Every frame is stamped with the nos clock when it arrives (-use_wallclock_as_timestamps), so
//   robot clock (UTC epoch s) = first_frame_epoch + frame pts      (cams.json, per file)
// That is the same clock as the on-board pose bag. The robot clock is never changed.
// A recorder restarts by itself if the stream drops (stalls > 5 s), so one run can give several parts (_p01, _p02...).
//
// Command line: node frontcam.mjs start [front,rear] | status | stop | copy <sessionDir> [--keep]
import { spawn } from 'node:child_process';
import { writeFileSync, existsSync, mkdirSync, statSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { md5File } from './freshguard.mjs';
import { fileURLToPath } from 'node:url';
import { DATA_ROOT } from './paths.mjs';
import { robotSsh, robotCameraUrl, robotHost } from './setup.mjs';
import { run, probe, FFMPEG, FFPROBE } from './util.mjs';

export const REMOTE = '~/robot360_cams';
export const CAMS = {
  front: { folder: 'frontcam' },
  rear: { folder: 'rearcam' },
};

function ssh(cmd, opts) {
  const { target, options, env } = robotSsh(DATA_ROOT);
  return run('ssh', [...options, target, cmd], { ...opts, env });
}

// Recorder loop, runs on nos as user `user` (no root, no install: plain bash + the robot's own ffmpeg 4.2).
// Files per part P = <cam>_t<launch epoch>_pNN: P.mkv.part while recording, P.mkv when closed, P.log (ffmpeg log, its
// "start:" line is the nos-clock epoch of the first frame), P.launch / P.end (nos clock when ffmpeg started / ended).
const REC_SH = `#!/bin/bash
cam=$1; url=$2; B=$3; base=$4
echo $$ > $B/$cam.pid
n=0
while [ -f $B/$cam.run ]; do
  n=$((n+1)); P=\${base}_p$(printf %02d $n)
  date -u +%s.%N > $B/$P.launch
  ffmpeg -nostdin -hide_banner -stimeout 5000000 -use_wallclock_as_timestamps 1 -rtsp_transport tcp -i "$url" \\
    -map 0:v -c copy -f matroska $B/$P.mkv.part > $B/$P.log 2>&1 < /dev/null &
  echo $! > $B/$cam.ffpid
  wait $!
  date -u +%s.%N > $B/$P.end
  if [ -s $B/$P.mkv.part ]; then mv $B/$P.mkv.part $B/$P.mkv; else rm -f $B/$P.mkv.part; fi
  [ -f $B/$cam.run ] && sleep 1
done
rm -f $B/$cam.pid $B/$cam.ffpid
`;

const camList = cams => {
  const l = (Array.isArray(cams) ? cams : String(cams || 'front,rear').split(',')).map(s => s.trim()).filter(Boolean);
  for (const c of l) if (!CAMS[c]) throw new Error(`Unknown camera: ${c} (front, rear)`);
  return l;
};

const STATUS_SH = cams => cams.map(c => `P=$(cat $B/${c}.pid 2>/dev/null); if [ -n "$P" ] && [ -d /proc/$P ]; then ` +
  `F=$(ls -t $B/${c}_*.mkv.part 2>/dev/null | head -1); echo "${c} RUNNING pid $P $(basename "$F") $(stat -c %s "$F" 2>/dev/null || echo 0) bytes"; ` +
  `else echo "${c} NOT RUNNING"; fi`).join('; ');

export async function status({ cams = 'front,rear' } = {}) {
  const l = camList(cams);
  const r = await ssh(`B=${REMOTE}; mkdir -p $B; ${STATUS_SH(l)}; echo "waiting to copy: $(ls $B/*.mkv 2>/dev/null | wc -l) files, $(du -cb $B/*.mkv 2>/dev/null | tail -1 | cut -f1) bytes"; df -h $B | tail -1`);
  const running = Object.fromEntries(l.map(c => [c, new RegExp(`^${c} RUNNING`, 'm').test(r.out)]));
  return { ok: r.code === 0, running, out: r.out.trim() };
}

export async function start({ cams = 'front,rear' } = {}) {
  const l = camList(cams);
  const urls = Object.fromEntries(l.map(c => [c, robotCameraUrl(DATA_ROOT, c)]));
  const up = await ssh(`B=${REMOTE}; mkdir -p $B; cat > $B/rec.sh; chmod +x $B/rec.sh; echo uploaded`, { input: REC_SH });
  if (up.code !== 0) return { ok: false, out: `Could not reach the robot (${robotHost(DATA_ROOT) || 'host not set'}).\n${up.out}` };
  const cmd = `B=${REMOTE}; T=$(date -u +%s); ` + l.map(c => {
    const url = `'${urls[c].replace(/'/g, "'\\''")}'`;
    return `P=$(cat $B/${c}.pid 2>/dev/null); if [ -n "$P" ] && [ -d /proc/$P ]; then echo "${c} already running"; else ` +
      `touch $B/${c}.run; setsid nohup $B/rec.sh ${c} ${url} $B ${c}_t$T > /dev/null 2>&1 < /dev/null & fi`;
  }).join('; ') + `; sleep 3; ${STATUS_SH(l)}`;
  const r = await ssh(cmd);
  const ok = r.code === 0 && l.every(c => new RegExp(`^${c} RUNNING`, 'm').test(r.out));
  return { ok, out: r.out.trim() };
}

export async function stop({ cams = 'front,rear' } = {}) {
  const l = camList(cams);
  const cmd = `B=${REMOTE}; ` + l.map(c => `rm -f $B/${c}.run; F=$(cat $B/${c}.ffpid 2>/dev/null); [ -n "$F" ] && kill -INT $F 2>/dev/null`).join('; ') +
    `; for i in $(seq 1 40); do A=0; ` + l.map(c => `P=$(cat $B/${c}.pid 2>/dev/null); [ -n "$P" ] && [ -d /proc/$P ] && A=1`).join('; ') +
    `; [ $A = 0 ] && break; sleep 0.5; done; ` +
    l.map(c => `P=$(cat $B/${c}.pid 2>/dev/null); if [ -n "$P" ] && [ -d /proc/$P ]; then echo "${c} STILL RUNNING"; else echo "${c} STOPPED"; fi`).join('; ') +
    `; ls -l $B/*.mkv 2>/dev/null; grep -h "Exiting normally" $B/*.log 2>/dev/null | sort | uniq -c`;
  const r = await ssh(cmd);
  return { ok: r.code === 0 && l.every(c => new RegExp(`^${c} STOPPED`, 'm').test(r.out)), out: r.out.trim() };
}

// Full decode. The frames carry arrival times in 1 ms steps, so two frames that arrive in one burst can share a time:
// the null muxer then prints "non monotonically increasing dts" and "Last message repeated" lines. Those are not
// damage (every packet still decodes: ffprobe -count_frames matched -count_packets on 7 Dec). One laptop-side
// "Cannot allocate memory" showed once in 6 decodes of the same file, so a failed check is run once more.
function decodeOnce(file) {
  return new Promise((res, rej) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err += d; }); p.on('error', rej);
    p.on('close', code => {
      const lines = err.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/non monotonically increasing dts|^Last message repeated/.test(l));
      res({ ok: code === 0 && !lines.length, first: lines[0] || (code ? `ffmpeg exit code ${code}` : '') });
    });
  });
}
const decodeCheck = async f => { const a = await decodeOnce(f); return a.ok ? a : decodeOnce(f); };

function framePts(file) {           // all frame times (s since the first frame), from the file itself
  return new Promise(res => {
    let out = ''; const p = spawn(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time', '-of', 'csv=p=0', file], { windowsHide: true });
    p.stdout.on('data', d => out += d); p.on('close', () => res(out.split(/\r?\n/).map(s => s.replace(/,$/, '').trim()).filter(Boolean).map(Number).filter(Number.isFinite)));
  });
}

function openIndex(sessionDir) {
  const camsJson = join(sessionDir, 'robot', 'cams.json');
  const index = existsSync(camsJson) ? JSON.parse(readFileSync(camsJson, 'utf8')) : { note: '', files: [] };
  index.note = 'Robot front/rear cameras recorded on nos. robot_clock_epoch = first_frame_epoch + pts (s). ' +
    'first_frame_epoch is the nos clock (UTC) when the first frame arrived; same clock as the on-board pose bag. See lib/frontcam.mjs.';
  return { camsJson, index };
}
// The cams.json entry of one copied recording
async function describe(it, local, ok) {
  const cam = it.name.split('_')[0], folder = (CAMS[cam] || { folder: 'extras' }).folder;
  const entry = { camera: cam, file: `${folder}/${it.name}`, bytes: it.bytes, md5: it.md5, ok,
    first_frame_epoch: it.first, launch_epoch: it.launch, end_epoch: it.end,
    first_frame_utc: it.first ? new Date(it.first * 1000).toISOString() : null };
  if (!ok) return entry;
  const p = probe(local), pts = await framePts(local), dts = pts.slice(1).map((v, i) => v - pts[i]).filter(d => d > 0);
  const span = pts.length > 1 ? pts[pts.length - 1] - pts[0] : 0;
  return { ...entry, codec: p.video.codec, width: p.video.width, height: p.video.height, frames: pts.length,
    duration_s: +p.duration.toFixed(3), fps_measured: span ? +((pts.length - 1) / span).toFixed(2) : null,
    max_gap_s: dts.length ? +Math.max(...dts).toFixed(3) : null, copied: new Date().toISOString() };
}

// Checks one recording that was copied another way (Field's, which stay on the robot) and adds it to cams.json.
// it: { name, bytes, md5, first } with the robot's size and MD5, and the robot clock (s) at the first frame.
export async function addCopied(sessionDir, it, local) {
  const size = existsSync(local) ? statSync(local).size : -1;
  if (size !== it.bytes || await md5File(local) !== it.md5) return { ok: false, why: `copied ${size} of ${it.bytes} bytes, or the content differs` };
  const dec = await decodeCheck(local);
  if (!dec.ok) return { ok: false, why: 'does not decode: ' + dec.first };
  const entry = await describe({ launch: null, end: null, ...it }, local, true), { camsJson, index } = openIndex(sessionDir);
  index.files = [...index.files.filter(f => f.file !== entry.file), entry];
  mkdirSync(dirname(camsJson), { recursive: true });
  writeFileSync(camsJson, JSON.stringify(index, null, 1));
  return { ok: true };
}

// Copies every closed recording (.mkv) from the robot into the session, checks it, writes robot\cams.json, and deletes
// the robot copy of each file that passed (unless keepRobotCopy). A recording still running is left alone.
export async function copy(sessionDir, { keepRobotCopy = false, log = () => {} } = {}) {
  if (!sessionDir || !existsSync(sessionDir)) throw new Error(`No such session folder: ${sessionDir}`);
  const list = await ssh(`B=${REMOTE}; cd $B 2>/dev/null || exit 0; for f in *_t*_p*.mkv; do [ -f "$f" ] || continue; P=\${f%.mkv}; ` +
    `echo "FILE $f $(stat -c %s $f) $(md5sum < $f | cut -c1-32) $(cat $P.launch 2>/dev/null || echo -) $(cat $P.end 2>/dev/null || echo -) ` +
    `$(grep -m1 -o "start: [0-9.]*" $P.log 2>/dev/null | cut -d" " -f2 || echo -)"; done`, { timeoutMs: 300000 });
  if (list.code !== 0) return { ok: false, files: [], out: `Could not reach the robot (${robotHost(DATA_ROOT) || 'host not set'}).\n${list.out}` };
  const items = [...list.out.matchAll(/^FILE (\S+) (\d+) ([0-9a-f]{32}) (\S+) (\S+) (\S*)$/gm)]
    .map(m => ({ name: m[1], bytes: +m[2], md5: m[3], launch: +m[4] || null, end: +m[5] || null, first: +m[6] || null }));
  if (!items.length) return { ok: true, files: [], out: 'No finished camera recordings on the robot.' };

  const { camsJson, index } = openIndex(sessionDir);
  const out = [], files = [], verified = [];
  for (const it of items) {
    const cam = it.name.split('_')[0], folder = (CAMS[cam] || { folder: 'extras' }).folder, dest = join(sessionDir, folder);
    mkdirSync(dest, { recursive: true });
    const local = join(dest, it.name);
    log(`copying ${it.name} (${(it.bytes / 1e6).toFixed(1)} MB)`);
    const t0 = Date.now();
    const { target, options, env } = robotSsh(DATA_ROOT);
    const scp = await run('scp', [...options, '-q', `${target}:${REMOTE}/${it.name}`, '.'], { cwd: dest, env, timeoutMs: 1800000 });
    const secs = (Date.now() - t0) / 1000;
    const lb = existsSync(local) ? statSync(local).size : -1, lm = lb === it.bytes ? await md5File(local) : '';
    const dec = lm === it.md5 ? await decodeCheck(local) : { ok: false, first: 'not checked (copy mismatch)' };
    const ok = scp.code === 0 && lb === it.bytes && lm === it.md5 && dec.ok;
    const entry = await describe(it, local, ok);
    if (ok) verified.push(it);
    index.files = [...index.files.filter(f => f.file !== entry.file), entry];
    files.push(entry);
    out.push(`${it.name}: robot ${it.bytes} B md5 ${it.md5} | laptop ${lb} B ${lm === it.md5 ? 'md5 match' : 'md5 MISMATCH'} | ` +
      `decode ${dec.ok ? 'ok' : 'FAILED ' + dec.first} | ${secs.toFixed(1)} s${ok ? ` | ${entry.frames} frames, ${entry.fps_measured} fps` : ''}`);
  }
  mkdirSync(dirname(camsJson), { recursive: true });
  writeFileSync(camsJson, JSON.stringify(index, null, 1));

  if (verified.length && !keepRobotCopy) {
    // Delete only files whose robot md5 still equals the verified one.
    const del = await ssh(`B=${REMOTE}; cd $B && ` + verified.map(it => { const P = it.name.replace(/\.mkv$/, '');
      return `if [ "$(md5sum < ${it.name} | cut -c1-32)" = ${it.md5} ]; then rm -f ${it.name} ${P}.log ${P}.launch ${P}.end && echo "deleted ${it.name}"; else echo "KEPT ${it.name} (md5 changed)"; fi`; }).join('; '), { timeoutMs: 300000 });
    out.push(del.out.trim());
  } else if (verified.length) out.push('Robot copies kept (keepRobotCopy).');
  const ok = files.length > 0 && files.every(f => f.ok);
  out.push(ok ? `ALL ${files.length} FILES COPIED AND VERIFIED.` : 'SOME FILES FAILED - press Copy again (robot copies of failed files are kept).');
  return { ok, files, out: out.join('\n') };
}

// ---------- command line ----------
if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2), keep = process.argv.includes('--keep');
  const show = r => { console.log(r.out); if (r.files) console.log(JSON.stringify(r.files, null, 1)); process.exitCode = r.ok ? 0 : 1; };
  if (cmd === 'start') show(await start({ cams: arg || 'front,rear' }));
  else if (cmd === 'status') show(await status());
  else if (cmd === 'stop') show(await stop());
  else if (cmd === 'copy') show(await copy(arg && resolve(arg), { keepRobotCopy: keep, log: s => console.log(s) }));
  else console.log('node frontcam.mjs start [front,rear] | status | stop | copy <sessionDir> [--keep]');
}
