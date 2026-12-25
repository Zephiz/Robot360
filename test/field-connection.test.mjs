import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { X509Certificate } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const openssl =
  process.platform === 'win32' && existsSync('C:/Program Files/Git/usr/bin/openssl.exe')
    ? 'C:/Program Files/Git/usr/bin/openssl.exe'
    : 'openssl'

test('the connection page offers only a public certificate that phones can trust', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'field-connection-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ['index.html', 'field.css', 'web'])
    cpSync(new URL('../field/' + name, import.meta.url), join(root, name), { recursive: true })
  rmSync(join(root, 'web/dist'), { recursive: true, force: true })
  const build = (...args) =>
    execFileSync(process.execPath, [join(root, 'web/build.mjs'), ...args], { stdio: 'pipe' })
  const dist = (name) => join(root, 'web/dist', name)
  const issue = (name, ca) =>
    execFileSync(
      openssl,
      `req -x509 -newkey rsa:2048 -nodes -days 1 -keyout ${name}.key -out ${name}.pem -config test.cnf -extensions ${ca}`.split(
        ' ',
      ),
      { cwd: root, stdio: 'pipe' },
    )
  writeFileSync(
    join(root, 'test.cnf'),
    '[req]\nprompt=no\ndistinguished_name=name\n[name]\nCN=Robot360 test\n[yes]\nbasicConstraints=critical,CA:TRUE\n[no]\nbasicConstraints=critical,CA:FALSE\n',
  )
  issue('root', 'yes')
  issue('server', 'no')

  build(join(root, 'root.pem'))
  const page = readFileSync(dist('index.html'), 'utf8')
  assert.match(page, /href="\/robot360-field\.crt"/)
  assert.match(page, /<b>Robot360 test<\/b>/)
  assert.match(readFileSync(dist('_headers'), 'utf8'), /application\/x-x509-ca-cert/)
  const published = readFileSync(dist('robot360-field.crt'))
  assert.deepEqual(published, new X509Certificate(readFileSync(join(root, 'root.pem'))).raw)

  // A key next to the certificate, a server's own certificate and any other file are refused.
  writeFileSync(
    join(root, 'both.pem'),
    readFileSync(join(root, 'root.pem'), 'utf8') + readFileSync(join(root, 'root.key'), 'utf8'),
  )
  for (const name of ['both.pem', 'server.pem', 'root.key', 'test.cnf'])
    assert.throws(() => build(join(root, name)), name)
  assert.deepEqual(readFileSync(dist('robot360-field.crt')), published)

  build()
  assert.ok(!existsSync(dist('robot360-field.crt')))
  assert.doesNotMatch(
    readFileSync(dist('index.html'), 'utf8'),
    /certificate -->|robot360-field\.crt/,
  )
})
