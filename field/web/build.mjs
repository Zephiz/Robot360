// node field/web/build.mjs [certificate]
// Name the robot's public certificate to offer it as a download. It is never part of this repository.
import { createHash, X509Certificate } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
const file = (name) => new URL(name, import.meta.url)
const read = (name) => readFileSync(file(name), 'utf8')
const shell = read('../index.html')
const markup = shell
  .split('<div class="timer"')[0]
  .replace('<script src="/field.js" type="module">', '<script src="/home.js" defer>')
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

const download = 'robot360-field.crt'
const certificate = process.argv[2] ? publicCertificate(process.argv[2]) : null

function publicCertificate(path) {
  const bytes = readFileSync(path)
  if (bytes.includes('PRIVATE KEY')) throw Error('That file holds a private key. Never publish it.')
  const cert = new X509Certificate(bytes)
  if (!cert.ca) throw Error('Phones need the certificate that signed the robot’s own, local-ca.pem')
  if (Date.parse(cert.validTo) < Date.now()) throw Error('This certificate expired ' + cert.validTo)
  const name = /^CN=([\w .-]+)$/m.exec(cert.subject)?.[1]
  if (!name) throw Error('Check the certificate’s name')
  return { name, bytes: cert.raw }
}

const html =
  markup +
  '</div>' +
  read('home.html').replace('<!-- certificate -->', () =>
    certificate ? read('certificate.html').replace('CERTIFICATE_NAME', certificate.name) : '',
  ) +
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
${certificate ? `/${download}\n  Content-Type: application/x-x509-ca-cert\n` : ''}`,
}
if (certificate) assets[download] = certificate.bytes
const version = createHash('sha256').update(JSON.stringify(assets)).digest('hex').slice(0, 12)
assets['offline.js'] = read('offline.js').replace('BUILD_ID', version)
mkdirSync(file('dist/'), { recursive: true })
if (!certificate) rmSync(file('dist/' + download), { force: true })
for (const name of readdirSync(file('dist/'))) {
  if (!Object.hasOwn(assets, name)) throw Error('Unexpected release file: ' + name)
}
for (const [name, contents] of Object.entries(assets)) writeFileSync(file('dist/' + name), contents)
console.log('Field connection page', version, Object.keys(assets))
console.log(
  certificate
    ? 'Certificate download: ' + new X509Certificate(certificate.bytes).fingerprint256
    : 'No certificate named, so the page offers no download.',
)
