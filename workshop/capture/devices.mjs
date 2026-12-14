// Robot and X5 connections for the Wizard (from the original app's wizard/server.mjs and lib/, as Hafiz asked 13 Dec):
// robot SSH, scp downloads, X5 over Wi-Fi and Bluetooth, the robot cameras.
// Robot addresses, credentials and camera URLs stay out of public Git in <workspace>/Tools/Robot360/robot.local.json;
// X5 Wi-Fi details stay in <workspace>/Tools/Robot360/x5.local.json.
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { DATA_ROOT } from '../lib/paths.mjs';
import { askpass, elevateScript, robotHost as getRobotHost, robotProtocolHost as getRobotProtocolHost, robotLogin as getRobotLogin, robotTarget } from '../lib/setup.mjs';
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
// SSH password, host and user from <workspace>/Tools/Robot360/robot.local.json (lib/setup.mjs), never from Git
function enable() { writeFileSync(ASKPASS, askpass(DATA_ROOT)); }
const SSH_ENV = { SSH_ASKPASS: ASKPASS, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: 'robot360' };
const SSH_OPTS = ['-o', 'ConnectTimeout=20', '-o', 'StrictHostKeyChecking=accept-new'];
const robotHost = () => getRobotHost(DATA_ROOT);
const robotProtocolHost = () => getRobotProtocolHost(DATA_ROOT);
const robotLogin = () => getRobotLogin(DATA_ROOT);
const ssh = (cmd, timeoutMs = 60000) => {
  const { target } = robotTarget(DATA_ROOT);
  enable();
  return run('ssh', [...SSH_OPTS, target, cmd], { env: SSH_ENV, timeoutMs });
};
export { robotHost, robotProtocolHost, robotLogin, ssh }
export * from "../lib/x5wifi.mjs"
export * as ble from "../lib/x5ble.mjs"
export * as cams from "../lib/frontcam.mjs"
export async function download(remote, robot, folder) {
  const { target } = robotTarget(DATA_ROOT);
  enable();
  const args = folder ? [...SSH_OPTS, '-r', '-q', `${target}:${remote}`, '.'] : [...SSH_OPTS, '-r', '-q', `${target}:${remote}`, '.'];
  return run('scp', args, { cwd: robot, env: SSH_ENV, timeoutMs: 900000 });
}
export const elevate = () => elevateScript(DATA_ROOT)
