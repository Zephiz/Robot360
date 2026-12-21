import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
const file = (name) => new URL(name, import.meta.url)
const read = (name) => readFileSync(file(name), 'utf8')
const shell = read('../index.html')
const markup = shell
  .split('<div class="timer"')[0]
  .replace('<script src="/field.js" defer>', '<script src="/home.js" defer>')
  .replace('<script src="/panel.js" defer></script>', '')
  .replace('<link rel="stylesheet" href="/panel.css" />', '')
  .replace('Connecting…', 'M20')
  .replace('>Map a site<', '>Open Field<')
  .replace('>MAPPING<', '>LOCAL CONNECTION<')
if (
  !markup.includes('<h1 id="title">') ||
  markup.includes('<form') ||
  markup.includes('/field.js') ||
  !markup.includes('/home.js')
)
  throw Error('Check the shared Field layout')
const html =
  markup +
  '</div>' +
  read('home.html') +
  `
</section>
<footer>
  <span id="foot">Robot360 Field</span>
  <button class="link" id="forget" hidden>Forget address</button>
</footer>
</main>
</body>
</html>`
const assets = {
  'index.html': html,
  'field.css': read('../field.css') + '\n' + read('home.css'),
  'home.js': read('home.js'),
  _headers: `/*
  Content-Security-Policy: default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Cache-Control: no-cache
`,
}
const version = createHash('sha256').update(JSON.stringify(assets)).digest('hex').slice(0, 12)
assets['offline.js'] = read('offline.js').replace('BUILD_ID', version)
mkdirSync(file('dist/'), { recursive: true })
for (const name of readdirSync(file('dist/'))) {
  if (!Object.hasOwn(assets, name)) throw Error('Unexpected release file: ' + name)
}
for (const [name, contents] of Object.entries(assets)) writeFileSync(file('dist/' + name), contents)
console.log('Field connection page', version, Object.keys(assets))
