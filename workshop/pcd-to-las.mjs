// pcd-to-las: write a LAS 1.2 file holding every point of a PCD (full detail), for CloudCompare and survey tools.
// usage: node pcd-to-las.mjs <cloud.pcd | map folder | session folder> [out.las]
//   A map folder means its full_cloud.pcd; a session folder means the map in its robot\ folder.
//   Default output: next to the PCD, <map folder name>.las. Coordinates stay in the robot map frame (metres).
import { existsSync, statSync, renameSync, rmSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { readPcd } from './lib/calib.mjs';
import { findMapDir } from './lib/map.mjs';
import { writeLas, checkLas } from './lib/las.mjs';

const [inArg, outArg] = process.argv.slice(2).filter(a => !a.startsWith('--'));
if (!inArg) { console.log('usage: node pcd-to-las.mjs <cloud.pcd | map folder | session folder> [out.las]'); process.exit(1); }
let pcdFile = resolve(inArg);
if (existsSync(pcdFile) && statSync(pcdFile).isDirectory()) {
  const dir = findMapDir(pcdFile) || findMapDir(join(pcdFile, 'robot'));
  if (!dir || !existsSync(join(dir, 'full_cloud.pcd'))) { console.error(`No map folder with full_cloud.pcd in ${pcdFile}`); process.exit(1); }
  pcdFile = join(dir, 'full_cloud.pcd');
}
if (!existsSync(pcdFile)) { console.error(`No such file: ${pcdFile}`); process.exit(1); }
const out = resolve(outArg || join(dirname(pcdFile), (basename(dirname(pcdFile)) || 'cloud') + '.las'));
const t0 = Date.now(), pcd = readPcd(pcdFile), part = out + '.part';
const w = writeLas(part, pcd, { software: 'Robot360 pcd-to-las' });
const c = checkLas(part);
if (c.n !== pcd.n) throw new Error(`wrote ${c.n} of ${pcd.n} points`);
rmSync(out, { force: true }); renameSync(part, out);
const f = v => v.map(x => x.toFixed(2)).join(', ');
console.log(`${out}\n  ${c.n} points (every point of ${basename(pcdFile)}), LAS ${c.version} format ${c.format}, ${(w.bytes / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
console.log(`  read back OK: x y z from (${f(c.min)}) to (${f(c.max)}) m, robot map frame`);
