// Stage timings are sequential. An operation is listed under the stage it
// started in and never added to its wall time: work that is done ahead can
// run on into later stages. CPU and peak RSS refer to this Node process only.
import { performance } from 'node:perf_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function publishText(file, text) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, text, { flag: 'wx' });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

const seconds = ms => (ms / 1000).toFixed(2) + ' s';
export class ProcessingAudit {
  constructor(work, mode) {
    this.work = work;
    this.start = performance.now();
    this.data = { version: 1, started: new Date().toISOString(), mode, node: process.version,
      platform: process.platform, stages: [], operations: [], reused: [], counts: {} };
  }
  stage(name, failed = false) {
    const now = performance.now();
    if (this.current) {
      const cpu = process.cpuUsage(this.cpu);
      this.data.stages.push({ name: this.current, wallMs: Math.round(now - this.since),
        nodeCpuMs: Math.round((cpu.user + cpu.system) / 1000), failed });
    }
    this.current = name;
    this.since = now;
    this.cpu = process.cpuUsage();
  }
  async time(name, run) {
    const begin = performance.now();
    const op = { stage: this.current, name, failed: true };
    try {
      const result = await run();
      op.failed = false;
      return result;
    } finally {
      op.wallMs = Math.round(performance.now() - begin);
      this.data.operations.push(op);
    }
  }
  reuse(name) {
    if (!this.data.reused.includes(name)) this.data.reused.push(name);
  }
  section() {
    const rows = this.data.stages.map(s => [s.name, seconds(s.wallMs), seconds(s.nodeCpuMs)]);
    return { title: 'Processing time before report creation', head: ['Stage', 'Elapsed', 'Node CPU'], rows };
  }
  finish(status) {
    this.stage(null, status === 'failed');
    const d = this.data;
    d.status = status;
    d.totalMs = Math.round(performance.now() - this.start);
    d.nodePeakMiB = Math.round(process.resourceUsage().maxRSS / 1024);
    const suffix = d.mode === 'process' ? '' : '-' + d.mode;
    const file = 'performance' + suffix + (status === 'complete' ? '' : '-' + status) + '.json';
    publishText(join(this.work, file), JSON.stringify(d, null, 2) + '\n');
    return file;
  }
}

export function readTour(file) {
  const match = /^\s*(?:\/\/[^\n]*\n\s*)*window\.TOUR\s*=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(readFileSync(file, 'utf8'));
  if (!match) throw new Error('Cannot parse generated track.js');
  return JSON.parse(match[1]);
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function fingerprints(t) {
  if (!Number.isInteger(t.frames) || t.frames < 1 || !Number.isFinite(t.fps) || t.fps <= 0 ||
      !Array.isArray(t.rows) || t.rows.length !== t.frames * 4 || !t.rows.every(Number.isFinite) ||
      (t.cut && t.cut.c1 - t.cut.c0 !== t.frames)) throw new Error('Invalid frame count, cut, timing or pose data');
  return {
    timing: hash([t.frames, t.fps, t.duration, t.cut?.c0 ?? 0, t.cut?.c1 ?? t.frames, t.robotOffset, t.ctrlOffset, t.rearOffset]),
    pathAndHeading: hash(t.rows), camera: hash([t.camera, t.mountYaw, t.viewTurnShare]),
    landmarks: hash([t.keyframes, t.events]), map: hash([t.map, t.cloudInfo]),
    media: hash([t.video, t.controller, t.rear, t.thumbs, t.cloud, t.edges]),
  };
}

export function compareTrack(file, tour) {
  const current = fingerprints(tour);
  if (!existsSync(file)) return { current, previous: 'absent', changed: [] };
  let before;
  try { before = fingerprints(readTour(file)); }
  catch { return { current, previous: 'unreadable', changed: [] }; }
  const changed = Object.keys(current).filter(key => current[key] !== before[key]);
  return { current, previous: changed.length ? 'changed' : 'matched', changed };
}
