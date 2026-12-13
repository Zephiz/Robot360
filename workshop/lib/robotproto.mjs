// LYNX M20 inspection protocol (development guide V1.3.1, chapter 1): a small read-only client.
// Frame = 16-byte header + JSON ASDU:
//   eb 91 eb 90 | u16 LE ASDU length | u16 LE message ID | u8 format (0x01 = JSON) | 7 reserved bytes
//   {"PatrolDevice":{"Type":..,"Command":..,"Time":"YYYY-MM-DD HH:MM:SS","Items":{..}}}
// The robot answers on the same socket and echoes the message ID. Each request can also get a "general call
// status" reply ({ErrorCode, ErrorMessage}, section 1.5) with the same Type/Command.
// Only query messages are sent from here (1007/2 pose, 1007/1 navigation task state, optional 100/100 heartbeat).
// Nothing here moves the robot or changes its settings or clock.
import dgram from 'node:dgram';
import net from 'node:net';

export const ROBOT_HOST = '127.0.0.1', UDP_PORT = 30000, TCP_PORT = 30001;
export const MSG = { POSE: [1007, 2], NAV_STATE: [1007, 1], HEARTBEAT: [100, 100] };
const SYNC = [0xeb, 0x91, 0xeb, 0x90];

const pad = n => String(n).padStart(2, '0');
// The ASDU "Time" field: sending time in local time, as the guide asks. It is informational; it does not set any clock.
export const localTime = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

export function encode(type, command, id, items = {}) {
  const body = Buffer.from(JSON.stringify({ PatrolDevice: { Type: type, Command: command, Time: localTime(), Items: items } }), 'utf8');
  const h = Buffer.alloc(16);
  SYNC.forEach((b, i) => { h[i] = b; });
  h.writeUInt16LE(body.length, 4); h.writeUInt16LE(id & 0xffff, 6); h[8] = 0x01;
  return Buffer.concat([h, body]);
}

// The guide's own samples contain full-width colons and bare words; be forgiving.
export function parseLoose(text) {
  const s = text.replace(/\0+$/, '').trim();
  try { return JSON.parse(s); } catch { }
  try { return JSON.parse(s.replace(/：/g, ':').replace(/:\s*([A-Za-z_][A-Za-z0-9_]*)\s*([,}])/g, (m, w, e) => (w === 'true' || w === 'false' || w === 'null') ? m : `:"${w}"${e}`)); } catch { }
  return null;
}

// Splits a byte stream (TCP) or a datagram (UDP) into frames; skips bytes until the sync word.
export class Deframer {
  constructor() { this.buf = Buffer.alloc(0); this.junk = 0; }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    for (;;) {
      let i = 0; while (i + 4 <= this.buf.length && !(this.buf[i] === 0xeb && this.buf[i + 1] === 0x91 && this.buf[i + 2] === 0xeb && this.buf[i + 3] === 0x90)) i++;
      if (i > 0) { const skip = Math.min(i, Math.max(0, this.buf.length - 3)); this.junk += skip; this.buf = this.buf.subarray(skip); }
      if (this.buf.length < 16) break;
      if (this.buf[0] !== 0xeb) break;
      const len = this.buf.readUInt16LE(4);
      if (this.buf.length < 16 + len) break;
      out.push(decodeFrame(this.buf.subarray(0, 16 + len)));
      this.buf = this.buf.subarray(16 + len);
    }
    return out;
  }
}

export function decodeFrame(f) {
  const id = f.readUInt16LE(6), format = f[8], text = f.subarray(16).toString('utf8');
  const j = format === 0x01 || text.trimStart().startsWith('{') ? parseLoose(text) : null;
  const pd = j && (j.PatrolDevice || j.patrolDevice);
  if (!pd) return { id, format, ok: false, raw: text.slice(0, 400) };
  return { id, format, ok: true, type: Number(pd.Type), command: Number(pd.Command), time: pd.Time ?? null, items: pd.Items || {}, raw: null };
}

// A general call-status reply (section 1.5) rather than the data itself.
export const isCallStatus = m => m.ok && m.items && 'ErrorCode' in m.items && 'ErrorMessage' in m.items && Object.keys(m.items).length <= 2;

// Wall-clock seconds that never jump: anchored to Date.now() once, then advanced by the monotonic clock,
// so a Windows time correction in the middle of a run can't bend the log.
const T0 = Date.now() / 1000, P0 = performance.now();
export const nowS = () => T0 + (performance.now() - P0) / 1000;

export class RobotClient {
  constructor({ host = ROBOT_HOST, proto = 'udp', port = undefined } = {}) {
    if (!net.isIPv4(host)) throw new Error('Select an IPv4 address.');
    this.host = host; this.proto = proto; this.port = port || (proto === 'tcp' ? TCP_PORT : UDP_PORT);
    this.nextId = Math.floor(Math.random() * 1000); this.pending = new Map(); this.onOther = null;
    this.stats = { sent: 0, frames: 0, bad: 0, unmatched: 0, statusErrors: 0 };
    this.lastBad = null;
  }

  async open(timeoutMs = 3000) {
    const df = new Deframer();
    const onData = chunk => { const t = nowS(); for (const m of df.push(chunk)) this._onFrame(m, t); };
    if (this.proto === 'udp') {
      const socket = dgram.createSocket('udp4'); this.sock = socket;
      this.sock.on('message', (msg, peer) => { if (peer.address !== this.host || peer.port !== this.port) return; df.buf = Buffer.alloc(0); onData(msg); });
      this.sock.on('error', e => { this.error = e; });
      await new Promise((res, rej) => { this.sock.once('error', rej); socket.bind(0, () => { this.sock.off('error', rej); res(undefined); }); });
    } else {
      this.closed = false;
      const socket = net.createConnection({ host: this.host, port: this.port }); this.sock = socket;
      this.sock.setNoDelay(true);
      this.sock.on('data', onData);
      this.sock.on('error', e => { this.error = e; });
      this.sock.on('close', () => { this.closed = true; });
      await new Promise((res, rej) => {
        const to = setTimeout(() => { socket.destroy(); rej(new Error(`no TCP connection to ${this.host}:${this.port} within ${timeoutMs / 1000} s`)); }, timeoutMs);
        this.sock.once('connect', () => { clearTimeout(to); res(undefined); });
        this.sock.once('error', e => { clearTimeout(to); rej(e); });
      });
    }
    return this;
  }

  close() { try { this.sock instanceof net.Socket ? this.sock.destroy() : this.sock.close(); } catch { } for (const p of this.pending.values()) { clearTimeout(p.to); p.resolve(null); } this.pending.clear(); }

  send(type, command, items = {}) {
    if (!Object.values(MSG).some(([t,c])=>t===type&&c===command)||Object.keys(items).length) throw new Error('Only telemetry queries are supported.');
    const id = this.nextId = (this.nextId + 1) & 0xffff, buf = encode(type, command, id, items);
    if ('send' in this.sock) this.sock.send(buf, this.port, this.host); else if (!this.closed) this.sock.write(buf);
    this.stats.sent++;
    return id;
  }

  // Resolves with { msg, tSend, tRecv } for the data reply, { status } for an error status, or null on timeout.
  request(type, command, { timeoutMs = 500, want = null } = {}) {
    return new Promise(resolve => {
      const tSend = nowS(), id = this.send(type, command);
      const to = setTimeout(() => { this.pending.delete(id); resolve(null); }, timeoutMs);
      this.pending.set(id, { id, type, command, tSend, want, resolve: v => { clearTimeout(to); this.pending.delete(id); resolve(v); }, to });
    });
  }

  _onFrame(m, tRecv) {
    this.stats.frames++;
    if (!m.ok) { this.stats.bad++; this.lastBad = m.raw; return; }
    let p = this.pending.get(m.id);
    if (!p || p.type !== m.type || p.command !== m.command) {
      // A delayed response must never satisfy a new poll.
      this.stats.unmatched++;
      return;
    }
    if (!p) { if (this.onOther) this.onOther(m, tRecv); return; }
    if (isCallStatus(m)) {
      const code = Number(m.items.ErrorCode);
      if (code !== 0) { this.stats.statusErrors++; p.resolve({ status: m.items, tSend: p.tSend, tRecv }); }
      return; // success status: keep waiting for the data reply
    }
    if (p.want && !p.want(m.items)) { if (this.onOther) this.onOther(m, tRecv); return; }
    p.resolve({ msg: m, tSend: p.tSend, tRecv });
  }
}

// 1007/2 reply -> one pose-log record. Angles stay in radians, as the robot sends them.
export function poseRecord(r) {
  const it = r.msg.items, num = (v, d) => (v === undefined || v === null || v === '' ? null : d === undefined ? Number(v) : +Number(v).toFixed(d));
  return {
    t: +((r.tSend + r.tRecv) / 2).toFixed(4), rtt: +((r.tRecv - r.tSend) * 1000).toFixed(1),
    x: num(it.PosX, 4), y: num(it.PosY, 4), z: num(it.PosZ, 4), roll: num(it.Roll, 5), pitch: num(it.Pitch, 5), yaw: num(it.Yaw, 5),
    loc: num(it.Location), conf: num(it.Confidence), reloc: num(it.Relocation), rtime: r.msg.time,
  };
}
export const isPoseItems = it => it && ('PosX' in it || 'posX' in it) && 'Yaw' in it;

// Robot "Time" string ("YYYY-MM-DD HH:MM:SS", robot local time, 1 s steps) -> seconds since the epoch, read as
// local time on this PC. Only used to log how far the robot clock is from the laptop clock.
export function robotTimeS(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(String(s || ''));
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() / 1000 : null;
}
