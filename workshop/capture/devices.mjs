// Desktop capture only. Mapping keeps one SSH target for the entire walk.
import { DATA_ROOT } from '../lib/paths.mjs';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { run } from '../lib/util.mjs';
import { robotSsh, elevateScript, robotHost as getRobotHost, robotProtocolHost as getRobotProtocolHost, robotLogin as getRobotLogin } from '../lib/setup.mjs';
const robotHost = () => getRobotHost(DATA_ROOT);
const robotProtocolHost = () => getRobotProtocolHost(DATA_ROOT);
const robotLogin = () => getRobotLogin(DATA_ROOT);
const ssh = (cmd, timeoutMs = 60000) => {
  const { target, options, env } = robotSsh(DATA_ROOT);
  return run('ssh', [...options, target, cmd], { env, timeoutMs });
};
export { robotHost, robotProtocolHost, robotLogin, ssh }
// Keep the same SSH target for a whole mapping attempt. Send the sudo helper
// through stdin so neither the process arguments nor a temporary file contain it.
export function mappingConnection() {
  const { target, options, env } = robotSsh(DATA_ROOT);
  const su = elevateScript(DATA_ROOT);
  return (script, { timeoutMs = 30000, onOutput, elevated = false } = {}) =>
    run('ssh', [...options, '-o', 'ServerAliveInterval=10', '-T', '--', target, 'bash -s'], {
      env, timeoutMs, onOutput, input: (elevated ? su + '\n' : '') + script + '\n',
    });
}
// Copies one file that only `user` on the robot can read. The script goes through stdin, as above.
export async function fetchAs(user, remote, file, { timeoutMs = 1800000, onData = () => { } } = {}) {
  const { target, options, env } = robotSsh(DATA_ROOT);
  const child = spawn('ssh', [...options, '-T', '--', target, 'bash -s'], { env: { ...process.env, ...env }, windowsHide: true, timeout: timeoutMs });
  let err = '';
  child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-2000); });
  child.stdin.on('error', () => { });
  const closed = new Promise((res, rej) => { child.on('error', rej); child.on('close', res); });
  child.stdin.end(`${elevateScript(DATA_ROOT)}\nSU -u ${user} cat -- '${remote.replace(/'/g, "'\\''")}'\n`);
  child.stdout.on('data', d => onData(d.length));
  const [code] = await Promise.all([closed, pipeline(child.stdout, createWriteStream(file))]);
  if (code !== 0) throw new Error(err.trim().split('\n').pop() || 'the robot closed the connection');
}
export * from "../lib/x5wifi.mjs"
export * as ble from "../lib/x5ble.mjs"
export * as cams from "../lib/frontcam.mjs"
export async function download(remote, robot) {
  const { target, options, env } = robotSsh(DATA_ROOT);
  return run('scp', [...options, '-r', '-q', `${target}:${remote}`, '.'], { cwd: robot, env, timeoutMs: 900000 });
}
export const elevate = () => elevateScript(DATA_ROOT)
