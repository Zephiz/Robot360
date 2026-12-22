// prepare.mjs: copies what the version check needs out of a workspace. It only reads the workspace.
//   node prepare.mjs --from WORKSPACE --to COPY --view VISIT,VISIT,... --process VISIT,VISIT,...
// --view visits come with their finished 360 page, --process visits also with their recordings.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1] }
const from = resolve(arg('from')), to = resolve(arg('to')), list = (n) => arg(n, '').split(',').filter(Boolean)
if ((to + '/').startsWith(from + '/') || to.toLowerCase().includes('my drive')) throw new Error('--to must be outside the workspace')
let bytes = 0
function copy(a, b, skip = () => false) {
  if (!existsSync(a)) return
  if (!statSync(a).isDirectory()) { if (!existsSync(b) || statSync(b).size !== statSync(a).size) copyFileSync(a, b); bytes += statSync(b).size; return }
  mkdirSync(b, { recursive: true })
  for (const n of readdirSync(a)) if (n !== 'desktop.ini' && !skip(n)) copy(join(a, n), join(b, n), skip)
}
mkdirSync(join(to, 'sessions'), { recursive: true })
for (const n of ['sites', 'maps', 'fixtures', 'camera_mount.json', '.robot360-workspace.json']) copy(join(from, n), join(to, n))
const full = new Set(list('process'))
for (const id of new Set([...list('view'), ...full])) {
  const heavy = full.has(id) ? ['work'] : ['work', 'x5', 'robot', 'frontcam', 'rearcam', 'export', 'extras']
  mkdirSync(join(to, 'sessions', id), { recursive: true })
  for (const n of readdirSync(join(from, 'sessions', id))) if (n !== 'desktop.ini' && !heavy.includes(n)) copy(join(from, 'sessions', id, n), join(to, 'sessions', id, n))
  console.log('copied', id, full.has(id) ? 'with its recordings' : '')
}
console.log(Math.round(bytes / 1e6), 'MB in', to)
