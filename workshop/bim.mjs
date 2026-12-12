// robot360 bim import <model.ifc> --site <site> --floor <floor>   the design model for one floor of a site (every run on it)
// robot360 bim import <model.ifc> --session <name>                 the design model for one session only
// robot360 bim import <model.ifc> --out <folder>                   anywhere (tests)
// robot360 bim info [--site <site> --floor <floor> | --session <name> | <folder>]
// Converts an IFC file (IFC2x3, IFC4, IFC4x3) into the viewer's web model (model.json + model.bin, lib/bim.mjs).
// The model is placed on the robot map in the viewer ("BIM" > "Align": 2-3 matching points), saved as align.json
// next to the model, so every run on the floor uses the same placement. Needs `npm install` once (web-ifc).
import { existsSync, mkdirSync, writeFileSync, renameSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { join, resolve, isAbsolute } from 'node:path';
import { SESSIONS, SITES, partDir } from './lib/paths.mjs';
import { importIfc } from './lib/bim.mjs';

const args = process.argv.slice(2);
const opt = n => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : undefined; };
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
const [cmd, file] = pos;

function target() {
  if (opt('out')) return resolve(opt('out'));
  if (opt('site')) { if (!opt('floor')) throw new Error('--site needs --floor (the floor id in session.json, e.g. L3)'); return join(SITES, opt('site'), 'bim', opt('floor')); }
  if (opt('session')) { const s = opt('session'), d = isAbsolute(s) ? s : join(SESSIONS, s); return join(d, 'viewer', 'data', 'bim'); }
  return null;
}

if (cmd === 'import') {
  const dir = target();
  if (!file || !existsSync(file) || !dir) {
    console.log('usage: robot360 bim import <model.ifc> --site <site> --floor <floor> | --session <name> | --out <folder>');
    process.exit(2);
  }
  console.log(`Reading ${file} ...`);
  const t0 = Date.now();
  const { json, bin } = await importIfc(resolve(file), { log: console.log });
  json.source.path = resolve(file);
  // written beside, then moved into place, so an interrupted import never leaves half a model
  const part = join(partDir(), 'bim_' + process.pid); rmSync(part, { recursive: true, force: true }); mkdirSync(part, { recursive: true });
  writeFileSync(join(part, 'model.bin'), bin); writeFileSync(join(part, 'model.json'), JSON.stringify(json));
  const back = JSON.parse(readFileSync(join(part, 'model.json'), 'utf8')); if (back.counts.triangles !== json.counts.triangles || readFileSync(join(part, 'model.bin')).length !== bin.length) throw new Error('model files did not read back');
  mkdirSync(dir, { recursive: true });
  for (const f of ['model.bin', 'model.json']) { try { renameSync(join(part, f), join(dir, f)); } catch (e) { if (e.code !== 'EXDEV') throw e; copyFileSync(join(part, f), join(dir, f)); } }
  rmSync(part, { recursive: true, force: true });
  const al = join(dir, 'align.json');
  console.log(`Wrote ${dir}  (${(bin.length / 1e6).toFixed(1)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  console.log(`  storeys: ${json.storeys.map(s => `${s.name} (z ${s.z} m, ${s.elements} elements)`).join(', ') || 'none'}`);
  console.log(`  types: ${Object.entries(json.types).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(existsSync(al) ? `  kept the existing placement (align.json); check it in the viewer: BIM > Align` : `  next: open the viewer, BIM > Align, and click 2-3 matching points on the model and the robot's plan`);
} else if (cmd === 'info') {
  const dir = target() || (file && resolve(file));
  if (!dir || !existsSync(join(dir, 'model.json'))) { console.log('No model there. usage: robot360 bim info --site <site> --floor <floor> | --session <name> | <folder>'); process.exit(1); }
  const j = JSON.parse(readFileSync(join(dir, 'model.json'), 'utf8'));
  console.log(`${dir}\n  ${j.source.file} (${j.source.schema}${j.source.app ? ', ' + j.source.app : ''}), imported ${j.source.imported}`);
  console.log(`  ${j.counts.elements} elements, ${j.counts.triangles} triangles; storeys: ${j.storeys.map(s => s.name).join(', ')}`);
  const al = join(dir, 'align.json');
  if (existsSync(al)) { const a = JSON.parse(readFileSync(al, 'utf8')); console.log(`  placed on the map: rotation ${a.theta?.toFixed(2)} deg, shift ${a.tx?.toFixed(3)}, ${a.ty?.toFixed(3)} m, floor z ${a.tz?.toFixed(3)} m, storey ${a.storey ?? 'all'}, ${a.pairs?.length || 0} point pairs${a.rms != null ? `, fit ${Math.round(a.rms * 100)} cm` : ''}`); }
  else console.log('  not placed on the map yet (viewer: BIM > Align)');
} else {
  console.log(`robot360 bim import <model.ifc> --site <site> --floor <floor>   design model for a floor (all its runs)
robot360 bim import <model.ifc> --session <name>                 design model for one session
robot360 bim info --site <site> --floor <floor>                  what is there and how it is placed`);
  process.exitCode = cmd ? 1 : 0;
}
