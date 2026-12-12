// robot360 site build [site] | site list - build the repeat-inspection layer (sites/<site>/) from the sessions.
// A session joins a site through its session.json: "site": "example", "floor": "L3", "route": "l3-loop"
// (optional: "start": "2026-12-07T10:15:04" when the X5 file name doesn't give it, "map": "<map folder name>").
import { join } from 'node:path';
import { SESSIONS, SITES } from './lib/paths.mjs';
import { buildSite, listSites, loadIssues, writeReports } from './lib/site.mjs';

const [cmd = 'list', name] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const sites = listSites(SESSIONS, SITES);
if (cmd === 'list') {
  console.log(sites.length ? `Sites (from ${SESSIONS}):\n` + sites.map(s => '  ' + s).join('\n') : `No sites yet. Add "site": "<name>" to a session's session.json, then: robot360 site build <name>`);
} else if (cmd === 'build') {
  const todo = name ? [name] : sites;
  if (!todo.length) { console.log('No sites to build.'); process.exitCode = 1; }
  for (const id of todo) {
    const site = buildSite(id, { sessionsDir: SESSIONS, sitesDir: SITES });
    writeReports(join(SITES, id), site, loadIssues(join(SITES, id)));
    if (!site.runs.length) { console.log(`  no processed runs say "site": "${id}" yet`); process.exitCode = 1; }
  }
} else { console.log('usage: robot360 site build [site] | robot360 site list'); process.exitCode = 1; }
