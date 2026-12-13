// Robot and X5 connections for the Wizard (from the original app's wizard/server.mjs and lib/, as Hafiz asked 13 Dec):
// robot SSH with the vendor password (user-approved), scp downloads, X5 over Wi-Fi and Bluetooth, the robot cameras.
// The X5 Wi-Fi password is not in Git: lib/x5wifi.mjs reads <workspace>/Tools/Robot360/x5.local.json.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdirSync, appendFileSync, statfsSync, unlinkSync, rmSync, renameSync, copyFileSync } from 'node:fs';
import { join, dirname, basename, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile as readFileP, copyFile as copyFileP } from 'node:fs/promises';
import os from 'node:os';
import { DATA_ROOT } from '../lib/paths.mjs';
import { askpass } from '../lib/setup.mjs';
const NOS = '10.21.31.106';
function run(cmd, args, { cwd, env, timeoutMs = 120000, input, verbatim } = {}) {
  return new Promise(res => {
    let out = '', done = false;
    const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, windowsVerbatimArguments: !!verbatim });
    const t = setTimeout(() => { if (!done) { out += `\n[stopped after ${timeoutMs / 1000} s]`; p.kill(); } }, timeoutMs);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
    p.on('error', e => { out += `\n${e.message}`; });
    p.on('close', code => { done = true; clearTimeout(t); res({ code, out }); });
    if (input !== undefined) p.stdin.end(input); else p.stdin.end();
  });
}
const ASKPASS = join(os.tmpdir(), 'r360_askpass.cmd');
// SSH password from <workspace>/Tools/Robot360/robot.local.json (lib/setup.mjs askpass), never from Git
function enable() { writeFileSync(ASKPASS, askpass(DATA_ROOT)); }
const SSH_ENV = { SSH_ASKPASS: ASKPASS, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'robot360' };
const SSH_OPTS = ['-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new'];
const ssh = (cmd, timeoutMs = 60000) => (enable(), run('ssh', [...SSH_OPTS, `user@${NOS}`, cmd], { env: SSH_ENV, timeoutMs }));
export { NOS, ssh }
export * from "../lib/x5wifi.mjs"
export * as ble from "../lib/x5ble.mjs"
export * as cams from "../lib/frontcam.mjs"
export async function download(remote,robot,folder) { enable(); if(folder){    const scp = await run('scp', [...SSH_OPTS, '-r', '-q', `user@${NOS}:${remote}`, '.'], { cwd: robot, env: SSH_ENV, timeoutMs: 900000 });return scp } const m=[null,remote];    const scp = await run('scp', [...SSH_OPTS, '-r', '-q', `user@${NOS}:${m[1]}`, '.'], { cwd: robot, env: SSH_ENV, timeoutMs: 900000 });return scp }
export const elevate=()=>`SU() { printf "'\\n" | sudo -S -p '' "$@"; }`

export const login='ssh user@'+NOS
