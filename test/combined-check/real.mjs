import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
const repo = process.argv[2]
const { processFixture } = await import(pathToFileURL(join(repo, 'test/process-fixture.mjs')))
const { movePoint } = await import(pathToFileURL(join(repo, 'workshop/lib/mapframe.mjs')))
const root = mkdtempSync('/tmp/r360-real-'), sessions = join(root, 'sessions')
console.log('root', root)
const env = { ...process.env, TZ: 'UTC', R360_PROJECT: root, R360_HOME: join(root, 'home'), R360_TEMP: join(root, 'tmp'), R360_OFFLINE: '1' }
const run = (label) => { const t = Date.now(), r = spawnSync(process.execPath, ['workshop/process-session.mjs', visit, '--no-wait'], { cwd: repo, env, encoding: 'utf8' }); writeFileSync(join(root, label + '.log'), r.stdout + r.stderr); console.log(label, 'exit', r.status, ((Date.now() - t) / 1000).toFixed(0) + ' s'); console.log((r.stdout+r.stderr).split('\n').filter(l => /findings|saved notes|kept .* of|ERROR|Site /i.test(l)).join('\n')); return r }
const visit = await processFixture(sessions, 'visit', { kind: 'route' })
const sj = join(visit, 'session.json'), cfg = existsSync(sj) ? JSON.parse(readFileSync(sj)) : {}
Object.assign(cfg, { site: 'demo', floor: 'L1', route: 'loop' }); writeFileSync(sj, JSON.stringify(cfg))
const A = 'map-20260105-095000', B = 'map-20260201-095000'
run('one')
const tourOf = () => JSON.parse(/window\.TOUR = (.*);/.exec(readFileSync(join(visit, 'viewer/data/track.js'), 'utf8'))[1])
const t1 = tourOf(); console.log('cut', t1.cut?.c0, t1.cut?.c1, t1.frames, t1.cloudInfo.map)
const at = (T, f) => [T.rows[4 * f] / 100, T.rows[4 * f + 1] / 100, T.rows[4 * f + 2] / 10]
const data = join(visit, 'viewer/data'), F = 200, p = at(t1, F)
const mk = (id, num, anchor, extra = {}) => ({ id, num, category: 'Crack', status: 'Open', notes: '', frame: F, t: +(F / t1.fps).toFixed(3), dirs: [[0, 0]], anchor, updated: '2026-01-06T00:00:00Z', robot: { x: p[0], y: p[1], heading: p[2] }, ...extra })
writeFileSync(join(data, 'annotations.json'), JSON.stringify({ version: 1, items: [mk('pin', 1, 'world', { world: { c: [7, 1, 0.5], pts: [[7, 1, 0.5]], cam: [p[0], p[1], .6], normal: [-1, 0, 0], dist: 3 } }), mk('pic', 2, 'moment')] }))
writeFileSync(join(data, 'measurements.json'), JSON.stringify({ version: 1, items: [{ id: 'm', num: 1, frame: F, a: [7, 0, 0], b: [7, 1, 0], rays: { a: { f: F, dir: [0, 0] }, b: { f: F + 3, dir: [0, 0] } } }] }))
// build the site so the notes become issues
const site = await import(pathToFileURL(join(repo, 'workshop/lib/site.mjs')))
const dirs = { sessionsDir: sessions, sitesDir: join(root, 'sites'), mapsDir: join(root, 'maps') }
console.log('sites', existsSync(join(root, 'sites')) && readdirSync(join(root, 'sites')))
site.buildSite('demo', dirs)
// ---- map B = A turned 180 deg and shifted
const L = { theta: 180, tx: 1.5, ty: -0.5, dz: 0 }, move = (x, y) => movePoint(L, [x, y])
const old = join(visit, 'robot', A), dir = join(visit, 'robot', B); renameSync(old, dir)
{ const f = join(dir, 'full_cloud.pcd'), b = readFileSync(f), i = b.indexOf('DATA binary\n') + 12, pts = new Float32Array(b.buffer.slice(b.byteOffset + i, b.byteOffset + b.length)); for (let k = 0; k < pts.length; k += 4) [pts[k], pts[k + 1]] = move(pts[k], pts[k + 1]); writeFileSync(f, Buffer.concat([b.subarray(0, i), Buffer.from(pts.buffer)])) }
{ const f = join(dir, 'occ_grid.pgm'), b = readFileSync(f), i = b.indexOf('255\n') + 4, c = Buffer.from(b.subarray(i)).reverse(); writeFileSync(f, Buffer.concat([b.subarray(0, i), c]))
  const [x, y] = move(-7.5 + 15, -5.5 + 11); writeFileSync(join(dir, 'occ_grid.yaml'), `image: occ_grid.pgm\nresolution: 0.05\norigin: [${x}, ${y}, 0.0]\n`) }
const turn = (qz, qw) => { const h = 2 * Math.atan2(qz, qw) + Math.PI; return [Math.sin(h / 2), Math.cos(h / 2)] }
{ const f = join(dir, '.sessions/session_0/poses.txt'); writeFileSync(f, readFileSync(f, 'utf8').trim().split('\n').map((l) => { const v = l.split(' ').map(Number), [x, y] = move(v[1], v[2]), [a, b] = turn(v[6], v[7]); return [v[0], x, y, v[3], v[4], v[5], a, b].map((n) => n.toFixed(6)).join(' ') }).join('\n') + '\n') }
{ const db = new DatabaseSync(join(visit, 'robot/run/run_0.db3')), up = db.prepare('UPDATE messages SET data=? WHERE id=?'); db.exec('BEGIN'); for (const m of db.prepare('SELECT id,data FROM messages').all()) { const b = Buffer.from(m.data), [x, y] = move(b.readDoubleLE(36), b.readDoubleLE(44)), [s, c] = turn(b.readDoubleLE(36 + 40), b.readDoubleLE(36 + 48)); b.writeDoubleLE(x, 36); b.writeDoubleLE(y, 44); b.writeDoubleLE(s, 76); b.writeDoubleLE(c, 84); up.run(b, m.id) } db.exec('COMMIT'); db.close() }
// ---- another cut: the route starts at the walk's second corner instead of its first
{ const f = join(visit, 'robot/navstate.jsonl'), lines = readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse), d = lines[2]; const old = d.t, nt = old - 8 + 12; d.t = nt; d.rt = new Date(nt * 1000).toISOString().replace('T', ' ').slice(0, 23); writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n') }
{ const s = JSON.parse(readFileSync(sj)); delete s.map; if (s.inputs) s.inputs.map = null; writeFileSync(sj, JSON.stringify(s)) }
mkdirSync(join(root, 'maps/demo/L1'), { recursive: true }); writeFileSync(join(root, 'maps/demo/L1/floor.json'), JSON.stringify({ aligns: [{ from: A, to: B, ...L, rms: 0.02, accepted: true }] }))
run('two')
const t2 = tourOf(); console.log('cut', t2.cut?.c0, t2.cut?.c1, t2.frames, t2.cloudInfo.map)
const shift = t1.cut.c0 - t2.cut.c0, want = F + shift
const r2 = (v) => v?.map?.((n) => +(+n).toFixed(3))
const show = (o) => o.map((n) => ({ id: n.id, map: n.map, frame: n.frame, robot: n.robot, c: r2(n.world?.c) }))
console.log('expect frame', want, 'robot', at(t2, want), 'pin', movePoint(L, [7, 1, .5]))
console.log('notes', JSON.stringify(show(JSON.parse(readFileSync(join(data, 'annotations.json'))).items)))
const m = JSON.parse(readFileSync(join(data, 'measurements.json'))); console.log('meas', JSON.stringify({ items: m.items, earlier: m.earlier }))
const sdir = join(root, 'sites/demo'); const S = JSON.parse(readFileSync(join(sdir, 'site.json'))), D = site.loadIssues(sdir)
console.log('issues', JSON.stringify(show(D.items))); console.log('seen', JSON.stringify(show(site.notesForRun(S, D, S.runs[0], site.readTour(join(visit, 'viewer'))).items)))
console.log('stops', JSON.stringify(S.runs[0].stops.map((s) => [s.n, s.frame, s.d])), S.floors[0].map)
