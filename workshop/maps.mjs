// robot360 maps - the map library in Sync_Workspace\maps (lib/maplib.mjs). Nothing here talks to the robot: maps come
// from sessions (the wizard's Collect step copies the robot's map into <session>\robot\) or from a map folder.
//   robot360 maps list                                   every floor, its maps (newest last) and the one in use
//   robot360 maps save <session|map folder> [--site s --floor f] [--use]   keep a dated copy (never overwrites)
//   robot360 maps import                                 save the map of every session that names a site and floor
//   robot360 maps use <site> <floor> <map>               the map route runs on this floor use
//   robot360 maps align <site> <floor> [--from old --to new]   line an older map up with a newer one (overlay picture)
//   robot360 maps accept <site> <floor> <from> <to>      after checking the picture: use that alignment
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { MAPS, SESSIONS, SITES } from './lib/paths.mjs';
import { findMapDir } from './lib/map.mjs';
import { saveMap, useMap, alignMaps, acceptAlign, listLibrary } from './lib/maplib.mjs';

const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const pos = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').match(/^--(site|floor|from|to)$/));
const [cmd = 'list', ...args] = pos;
const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };

function sessionMap(arg) {       // a session name / folder, or a map folder
  const dir = existsSync(arg) ? arg : join(SESSIONS, arg), meta = readJson(join(dir, 'session.json')) || {};
  const map = existsSync(join(dir, 'occ_grid.yaml')) ? dir : findMapDir(join(dir, 'robot'));
  return { map, site: opt('--site') || meta.site, floor: opt('--floor') || meta.floor, session: meta.site ? basename(dir) : null, mapping: /-mapping$/.test(meta.route || '') };
}

try {
  if (cmd === 'list') {
    const L = listLibrary(MAPS);
    if (!L.length) console.log(`No maps in ${MAPS} yet. The wizard saves each mapping run's map there; or: robot360 maps import`);
    for (const F of L) {
      console.log(`${F.site} ${F.floor}: in use ${F.inUse || '(none)'}`);
      for (const m of F.maps) console.log(`  ${m.name === F.inUse ? '*' : ' '} ${m.name}  ${m.grid ? `${m.grid.widthM} x ${m.grid.heightM} m` : ''}${m.points ? `, ${(m.points / 1e6).toFixed(2)} M points` : ''}${m.session ? `  (from ${m.session})` : ''}`);
      for (const a of F.aligns) console.log(`    aligned ${a.from} -> ${a.to}: ${a.theta} deg, ${a.tx}/${a.ty} m, ${Math.round(a.inliers * 100)}% walls on walls, ${a.verdict}${a.accepted ? ', accepted' : ', NOT accepted yet'}`);
    }
  } else if (cmd === 'save') {
    if (!args[0]) throw new Error('usage: robot360 maps save <session|map folder> [--site s --floor f] [--use]');
    const s = sessionMap(args[0]);
    if (!s.map) throw new Error(`No map folder (occ_grid.yaml) in ${args[0]}.`);
    if (!s.site || !s.floor) throw new Error('Which site and floor? Add --site and --floor (or set them in session.json).');
    const r = saveMap(MAPS, s.map, { site: s.site, floor: s.floor, session: s.session, madeBy: s.mapping ? 'mapping run' : 'imported', use: argv.includes('--use') || undefined });
    console.log(r.out); if (!r.ok) process.exitCode = 1;
  } else if (cmd === 'import') {
    // every session's map once, oldest first, so the first map of each floor becomes its map in use
    const S = existsSync(SESSIONS) ? readdirSync(SESSIONS).filter(n => !n.startsWith('_')).sort() : [];
    let n = 0;
    for (const name of S) {
      const s = sessionMap(join(SESSIONS, name)); if (!s.map || !s.site || !s.floor) continue;
      const r = saveMap(MAPS, s.map, { site: s.site, floor: s.floor, session: name, madeBy: s.mapping ? 'mapping run' : 'imported' });
      if (r.status !== 'same') console.log(`${name}: ${r.out}`); n += r.status === 'saved';
    }
    console.log(`${n} map${n === 1 ? '' : 's'} saved in ${MAPS}.`);
  } else if (cmd === 'use') {
    const [site, floor, name] = args; if (!name) throw new Error('usage: robot360 maps use <site> <floor> <map>');
    console.log(useMap(MAPS, site, floor, name).out);
  } else if (cmd === 'align') {
    const [site, floor] = args; if (!floor) throw new Error('usage: robot360 maps align <site> <floor> [--from old --to new]');
    const r = alignMaps(MAPS, site, floor, { from: opt('--from'), to: opt('--to'), plans: join(SITES, site, 'plans') });
    console.log(`${r.out}\nPicture: ${r.pictureFile}\nIf it lines up: robot360 maps accept ${site} ${floor} ${r.from} ${r.to}`);
  } else if (cmd === 'accept') {
    const [site, floor, from, to] = args; if (!to) throw new Error('usage: robot360 maps accept <site> <floor> <from> <to>');
    console.log(acceptAlign(MAPS, site, floor, from, to).out);
  } else throw new Error('usage: robot360 maps list | save | import | use | align | accept');
} catch (e) { console.error(e.message); process.exitCode = 1; }
