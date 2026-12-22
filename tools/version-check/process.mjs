// process.mjs: processes the same recordings with several versions of Robot360, in turn, and compares times and results.
//   node process.mjs --base VERSIONS --data COPY --work SCRATCH --out FOLDER --visit VISIT --order old,new,new,old
// Every run starts from the recordings alone: no export, no viewer, no earlier results. COPY comes from prepare.mjs.
import { spawn } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1] }
const base = resolve(arg('base')), data = resolve(arg('data')), work = resolve(arg('work')), out = resolve(arg('out')), visit = arg('visit'), order = arg('order', 'prev,cur').split(',')
mkdirSync(out, { recursive: true })
const readTrack = (f) => { const s = readFileSync(f, 'utf8'); return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)) }
const plain = (html) => html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '').replace(/<img[^>]*>/g, '').replace(/<\/(tr|p|h\d|li|div)>/g, '\n').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n')
const q = (l, p) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN }
const wrap = (d) => ((d + 540) % 360) - 180
const files = (dir, at = '') => readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(dir, at + e.name + '/') : [[at + e.name, statSync(join(dir, at + e.name)).size]]))

function difference(a, b) {
  const l = [], A = readTrack(join(out, a, 'track.js')), B = readTrack(join(out, b, 'track.js'))
  for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) if (!['rows', 'keyframes'].includes(k) && JSON.stringify(A[k]) !== JSON.stringify(B[k])) l.push(`  ${k}: ${JSON.stringify(A[k])?.slice(0, 300)} | ${JSON.stringify(B[k])?.slice(0, 300)}`)
  // the same moment of the camera's own recording, so a different cut does not matter
  const shift = (A.cut?.c0 ?? 0) - (B.cut?.c0 ?? 0), pos = [], head = [], look = []
  for (let i = 0; i < A.frames; i++) {
    const j = i + shift; if (j < 0 || j >= B.frames) continue
    const p = A.rows.slice(4 * i, 4 * i + 4), r = B.rows.slice(4 * j, 4 * j + 4)
    pos.push(Math.hypot(p[0] - r[0], p[1] - r[1])); head.push(Math.abs(wrap((p[2] - r[2]) / 10)))
    // where a fixed point of the building lands in the picture: this is what notes and measurements depend on
    look.push(Math.abs(wrap((p[2] + p[3] - r[2] - r[3]) / 10 + (A.camera?.dyaw || 0) - (B.camera?.dyaw || 0))))
  }
  const say = (n, v, u) => `  ${n}: middle ${q(v, 0.5).toFixed(2)}${u}, 95% within ${q(v, 0.95).toFixed(2)}${u}, most ${Math.max(...v).toFixed(2)}${u}`
  l.push(`  ${pos.length} shared frames`, say('path apart', pos, ' cm'), say('robot heading apart', head, '°'), say('picture direction apart', look, '°'))
  const fa = JSON.parse(readFileSync(join(out, a, 'files.json'))), fb = JSON.parse(readFileSync(join(out, b, 'files.json'))), ma = new Map(fa), mb = new Map(fb)
  for (const [n] of fa) if (!mb.has(n)) l.push('  only in the first: ' + n)
  for (const [n] of fb) if (!ma.has(n)) l.push('  only in the second: ' + n)
  for (const [n, s] of fa) if (mb.has(n) && Math.abs(mb.get(n) - s) > s * 0.02 && s > 2000) l.push(`  size of ${n}: ${s} | ${mb.get(n)}`)
  const qa = [a, b].map((x) => readFileSync(join(out, x, 'report.txt'), 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)), sb = new Set(qa[1]), sa = new Set(qa[0])
  l.push('  report lines only in the first:', ...qa[0].filter((s) => !sb.has(s)).map((s) => '    - ' + s), '  report lines only in the second:', ...qa[1].filter((s) => !sa.has(s)).map((s) => '    + ' + s))
  return l.join('\n')
}

const runs = []
for (const [i, v] of order.entries()) {
  const tag = `${i + 1}-${v}`, w = join(work, 'process'), root = join(w, 'root'), s = join(root, 'sessions', visit), o = join(out, tag)
  rmSync(w, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); mkdirSync(join(w, 'home'), { recursive: true }); mkdirSync(join(w, 'tmp')); mkdirSync(o, { recursive: true })
  for (const n of ['sites', 'maps', 'fixtures', 'camera_mount.json', '.robot360-workspace.json']) if (existsSync(join(data, n))) cpSync(join(data, n), join(root, n), { recursive: true })
  cpSync(join(data, 'sessions', visit), s, { recursive: true })
  for (const n of ['viewer', 'qa', 'work']) rmSync(join(s, n), { recursive: true, force: true })
  for (const n of existsSync(join(s, 'export')) ? readdirSync(join(s, 'export')) : []) if (/\.mp4$/i.test(n)) rmSync(join(s, 'export', n))
  const t = performance.now()
  let log = ''
  const code = await new Promise((done) => {
    const c = spawn(process.execPath, ['workshop/process-session.mjs', s, '--no-wait'], { cwd: join(base, v), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, R360_PROJECT: root, R360_HOME: join(w, 'home'), R360_TEMP: join(w, 'tmp'), R360_OFFLINE: '1' } })
    c.stdout.on('data', (b) => (log += b)); c.stderr.on('data', (b) => (log += b)); c.once('exit', done)
  })
  const seconds = Math.round((performance.now() - t) / 100) / 10
  writeFileSync(join(o, 'run.log'), log)
  const perf = existsSync(join(s, 'work/performance.json')) ? JSON.parse(readFileSync(join(s, 'work/performance.json'), 'utf8')) : null
  if (perf) writeFileSync(join(o, 'performance.json'), JSON.stringify(perf, null, 1))
  if (existsSync(join(s, 'viewer/data/track.js'))) {
    copyFileSync(join(s, 'viewer/data/track.js'), join(o, 'track.js')); writeFileSync(join(o, 'files.json'), JSON.stringify(files(join(s, 'viewer')).filter(([n]) => /^(data|media)\//.test(n))))
    writeFileSync(join(o, 'report.txt'), plain(readFileSync(join(s, 'qa/report.html'), 'utf8'))); copyFileSync(join(s, 'session.json'), join(o, 'session.json'))
  }
  runs.push({ tag, version: v, code, seconds, peakMiB: perf?.nodePeakMiB, verdict: perf?.qaVerdict, stages: Object.fromEntries((perf?.stages || []).map((x) => [x.name, x.wallMs / 1000])) })
  console.log(tag, 'exit', code, seconds + ' s', 'result', perf?.qaVerdict, 'memory', perf?.nodePeakMiB, 'MiB')
}
let text = `${visit}\n\n` + runs.map((r) => `${r.tag}: exit ${r.code}, ${r.seconds} s, result ${r.verdict}, memory ${r.peakMiB} MiB`).join('\n') + '\n\nseconds per step\n'
for (const n of [...new Set(runs.flatMap((r) => Object.keys(r.stages)))]) text += `  ${n}: ${runs.map((r) => `${r.version} ${r.stages[n]?.toFixed(1) ?? '-'}`).join(', ')}\n`
const good = runs.filter((r) => existsSync(join(out, r.tag, 'track.js')))
for (const r of good.slice(1)) text += `\n${good[0].tag} | ${r.tag}\n${difference(good[0].tag, r.tag)}\n`
writeFileSync(join(out, 'summary.txt'), text); writeFileSync(join(out, 'runs.json'), JSON.stringify(runs, null, 1))
console.log('\n' + text)
