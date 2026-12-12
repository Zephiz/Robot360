// LAS 1.2 export of a lidar cloud at full detail (every point of the robot's full_cloud.pcd), for CloudCompare and
// other survey tools. Point format 0 (x, y, z, intensity), coordinates in the robot map frame (metres), stored as
// integers of 0.1 mm. Nothing is decimated or moved: the file holds the same points, in the same frame, as the map.
import { openSync, writeSync, closeSync, readSync, fstatSync } from 'node:fs';

const HEADER = 227, REC = 20, SCALE = 0.0001;

// Map folder names look like map-20261203-162418: the time the robot made the map (robot clock).
export function mapTime(name) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name || '');
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

// pcd: { n, xyz: Float32Array, intensity?: Float32Array }. Returns { n, bytes, min, max }.
export function writeLas(file, pcd, { software = 'Robot360 process-session', when = new Date() } = {}) {
  const { n, xyz } = pcd, inten = pcd.intensity;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { const v = xyz[3 * i + k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
  if (!n) { min.fill(0); max.fill(0); }
  // offsets on whole metres near the minimum, so every point fits an int32 at 0.1 mm (+/-214 km of range)
  const off = min.map(v => Math.floor(v));
  const h = Buffer.alloc(HEADER);
  h.write('LASF', 0, 'latin1');
  // 4 file source id, 6 global encoding, 8 GUID (16 bytes): zero
  h.writeUInt8(1, 24); h.writeUInt8(2, 25);                                  // version 1.2
  h.write('Robot360 (LYNX M20 map frame)'.padEnd(32, '\0'), 26, 32, 'latin1');  // system identifier
  h.write(software.slice(0, 31).padEnd(32, '\0'), 58, 32, 'latin1');         // generating software
  const y0 = Date.UTC(when.getUTCFullYear(), 0, 1), doy = Math.floor((when.getTime() - y0) / 864e5) + 1;
  h.writeUInt16LE(doy, 90); h.writeUInt16LE(when.getUTCFullYear(), 92);
  h.writeUInt16LE(HEADER, 94); h.writeUInt32LE(HEADER, 96); h.writeUInt32LE(0, 100);   // header size, point offset, no VLRs
  h.writeUInt8(0, 104); h.writeUInt16LE(REC, 105); h.writeUInt32LE(n, 107);           // format 0, 20-byte records, count
  h.writeUInt32LE(n, 111);                                                             // all points are first returns
  for (let k = 0; k < 3; k++) { h.writeDoubleLE(SCALE, 131 + 8 * k); h.writeDoubleLE(off[k], 155 + 8 * k); }
  for (let k = 0; k < 3; k++) { h.writeDoubleLE(max[k], 179 + 16 * k); h.writeDoubleLE(min[k], 187 + 16 * k); }
  const fd = openSync(file, 'w');
  try {
    writeSync(fd, h);
    const CH = 65536, b = Buffer.alloc(CH * REC);
    for (let s = 0; s < n; s += CH) {
      const e = Math.min(n, s + CH); b.fill(0);
      for (let i = s; i < e; i++) {
        const o = (i - s) * REC;
        for (let k = 0; k < 3; k++) b.writeInt32LE(Math.round((xyz[3 * i + k] - off[k]) / SCALE), o + 4 * k);
        b.writeUInt16LE(inten ? Math.max(0, Math.min(65535, Math.round(inten[i]))) : 0, o + 12);
        b.writeUInt8(0b001001, o + 14);   // return 1 of 1
      }
      writeSync(fd, b, 0, (e - s) * REC);
    }
  } finally { closeSync(fd); }
  return { n, bytes: HEADER + n * REC, min, max };
}

// Read a LAS file back (header + every point) and check it is whole: used after writing, like the video decode-check.
export function checkLas(file) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, h = Buffer.alloc(HEADER); readSync(fd, h, 0, HEADER, 0);
    if (h.toString('latin1', 0, 4) !== 'LASF') throw new Error('not a LAS file');
    const off = h.readUInt32LE(96), rec = h.readUInt16LE(105), n = h.readUInt32LE(107);
    if (size !== off + n * rec) throw new Error(`size ${size} bytes, expected ${off + n * rec} for ${n} points`);
    const sc = [0, 1, 2].map(k => h.readDoubleLE(131 + 8 * k)), of = [0, 1, 2].map(k => h.readDoubleLE(155 + 8 * k));
    const hmax = [0, 1, 2].map(k => h.readDoubleLE(179 + 16 * k)), hmin = [0, 1, 2].map(k => h.readDoubleLE(187 + 16 * k));
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], CH = 65536, b = Buffer.alloc(CH * rec);
    for (let s = 0; s < n; s += CH) {
      const e = Math.min(n, s + CH); readSync(fd, b, 0, (e - s) * rec, off + s * rec);
      for (let i = 0; i < e - s; i++) for (let k = 0; k < 3; k++) { const v = b.readInt32LE(i * rec + 4 * k) * sc[k] + of[k]; if (v < min[k]) min[k] = v; if (v > max[k]) max[k] = v; }
    }
    for (let k = 0; k < 3; k++) if (n && (Math.abs(min[k] - hmin[k]) > sc[k] || Math.abs(max[k] - hmax[k]) > sc[k])) throw new Error('point bounds do not match the header');
    return { n, min, max, version: `${h[24]}.${h[25]}`, format: h[104] };
  } finally { closeSync(fd); }
}
