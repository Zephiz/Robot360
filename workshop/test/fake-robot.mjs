// Test double for the robot check's networking only: answers 1007/2 and 1007/1 the way development guide V1.3.1 chapter 1
// describes (16-byte header + JSON, ID echoed, a general call-status reply first). It says nothing about how the
// real robot behaves; that is what `robot360 check` on the robot Wi-Fi is for.
//   node test/fake-robot.mjs [poses.txt] [--port 30000] [--speed 1] [--no-echo-id] [--no-status] [--nav <script>] [--silent a-b]
// --nav: a made-up navigation-state timeline for lib/navlog.mjs tests, "seconds:point:status[:error],..." from the
// start (--silent a-b: no answers from second a to b, like a walk out of Wi-Fi range), e.g. "0:0:0,1:1:3,3:1:4:0x2300,4:2:3,6:2:4:0xA34B". Also made up: says nothing about what the robot sends.
import dgram from 'node:dgram';
import net from 'node:net';
import { readFileSync } from 'node:fs';
import { Deframer, localTime } from '../lib/robotproto.mjs';

const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const UDP = Number(opt('--port') || 30000), TCP = UDP + 1, SPEED = Number(opt('--speed') || 1);
const posesFile = argv.find(a => a.endsWith('.txt'));
const P = posesFile ? readFileSync(posesFile, 'utf8').trim().split(/\r?\n/).map(l => l.trim().split(/\s+/).map(Number)).filter(p => p.length >= 8)
  .map(p => ({ t: p[0], x: p[1], y: p[2], z: p[3], yaw: Math.atan2(2 * (p[7] * p[6] + p[4] * p[5]), 1 - 2 * (p[5] * p[5] + p[6] * p[6])) })) : [{ t: 0, x: 1, y: 2, z: 0, yaw: 0.5 }];
const t0 = Date.now() / 1000;
const poseAt = () => {
  const t = P[0].t + (Date.now() / 1000 - t0) * SPEED; let i = 0; while (i + 1 < P.length && P[i + 1].t < t) i++;
  const a = P[i], b = P[Math.min(i + 1, P.length - 1)], u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
  let dy = b.yaw - a.yaw; if (dy > Math.PI) dy -= 2 * Math.PI; if (dy < -Math.PI) dy += 2 * Math.PI;
  return { Location: 0, PosX: a.x + (b.x - a.x) * u, PosY: a.y + (b.y - a.y) * u, PosZ: a.z, Roll: 0, Pitch: 0, Yaw: a.yaw + dy * u, Confidence: 0.97, Relocation: 1 };
};
const NAV = (opt('--nav') || '0:0:0').split(',').map(e => e.split(':')).map(([s, v, st, er]) => ({ s: Number(s), Value: Number(v), Status: Number(st), ErrorCode: er ? parseInt(er, er.startsWith('0x') ? 16 : 10) : 0 }));
const navAt = () => { const t = (Date.now() / 1000 - t0) * SPEED; const n = [...NAV].reverse().find(e => e.s <= t) || NAV[0]; return { Value: n.Value, Status: n.Status, ErrorCode: n.ErrorCode }; };
const frame = (id, type, command, items) => {
  const body = Buffer.from(JSON.stringify({ PatrolDevice: { Type: type, Command: command, Time: localTime(), Items: items } }));
  const h = Buffer.alloc(16); h.set([0xeb, 0x91, 0xeb, 0x90]); h.writeUInt16LE(body.length, 4); h.writeUInt16LE(argv.includes('--no-echo-id') ? 0 : id, 6); h[8] = 1;
  return Buffer.concat([h, body]);
};
const SILENT = (opt('--silent') || '').split('-').map(Number);
const answer = (m, send) => {
  if (SILENT.length === 2) { const t = Date.now() / 1000 - t0; if (t >= SILENT[0] && t < SILENT[1]) return; }
  if (!argv.includes('--no-status')) send(frame(m.id, m.type, m.command, { ErrorCode: 0, ErrorMessage: 'Success' }));
  if (m.type === 1007 && m.command === 2) send(frame(m.id, 1007, 2, poseAt()));
  else if (m.type === 1007 && m.command === 1) send(frame(m.id, 1007, 1, navAt()));
};
const u = dgram.createSocket('udp4');
u.on('message', (msg, rinfo) => { for (const m of new Deframer().push(msg)) if (m.ok) answer(m, b => u.send(b, rinfo.port, rinfo.address)); });
u.bind(UDP, '127.0.0.1');
net.createServer(s => { const d = new Deframer(); s.on('data', c => { for (const m of d.push(c)) if (m.ok) answer(m, b => s.write(b)); }); s.on('error', () => { }); }).listen(TCP, '127.0.0.1');
console.log(`fake robot on 127.0.0.1 udp ${UDP} / tcp ${TCP}${posesFile ? `, replaying ${P.length} poses at ${SPEED}x` : ''}`);
