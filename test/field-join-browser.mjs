// Start a join on a phone, close it, and accept the result on a laptop. Live sign-in over HTTPS with the made-up
// practice site behind it. Run with `node test/field-join-browser.mjs`. R360_SHOTS=folder keeps pictures.
import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { practiceDriver } from '../field/driver.mjs'
import { JoinLater } from '../field/join-link.mjs'
import { practiceSite } from '../field/join-practice.mjs'
import { createJoins } from '../field/joins.mjs'
import { serveField } from '../field/server.mjs'
import { createField } from '../field/session.mjs'

const dir = mkdtempSync(join(tmpdir(), 'field-join-'))
const gitSsl = 'C:/Program Files/Git/usr/bin/openssl.exe'
execFileSync(
  process.platform === 'win32' && existsSync(gitSsl) ? gitSsl : 'openssl',
  (
    'req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 ' +
    '-keyout key.pem -out cert.pem -subj /CN=localhost -addext subjectAltName=IP:127.0.0.1'
  ).split(' '),
  { cwd: dir, windowsHide: true, stdio: 'pipe' },
)
const example = practiceSite({ stepMs: 500 })
const field = createField({
  connect: practiceDriver,
  sessions: example.sessions,
  store: { read: () => null, write: () => {} },
})
let gone = false
const joins = createJoins({
  ...example,
  joiner: {
    run(task) {
      if (gone) throw new JoinLater('The robot’s second computer does not answer.')
      return example.joiner.run(task)
    },
  },
  busy: () =>
    ['idle', 'connected', 'finished'].includes(field.state().phase) ? '' : 'The robot is mapping.',
  tickMs: 100,
  retryMs: 300,
})
const code = 'test-only'
const server = serveField({
  host: '127.0.0.1',
  port: 0,
  field,
  joins,
  sessions: example.sessions,
  recording: example.recording,
  dirs: example.dirs,
  command: example.command,
  code,
  tls: { key: readFileSync(join(dir, 'key.pem')), cert: readFileSync(join(dir, 'cert.pem')) },
})
await once(server, 'listening')
const browser = await chromium.launch({
  ...(process.env.BROWSER_PATH
    ? { executablePath: process.env.BROWSER_PATH }
    : { channel: process.platform === 'win32' ? 'msedge' : undefined }),
})
const errors = []

async function device(name, width, height, mobile) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: process.env.R360_SHOTS ? 2 : 1,
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(name + ': ' + e.message))
  await page.goto('https://127.0.0.1:' + server.address().port)
  await page.fill('#code', code)
  await page.getByRole('button', { name: 'Pair device' }).click()
  await page.locator('#tools').waitFor()
  const tap = (label) => page.getByRole('button', { name: label, exact: true }).click()
  let count = 0
  return {
    page,
    tap,
    see: (text) => page.locator('#panel').getByText(text).first().waitFor(),
    async session() {
      await tap('Sessions')
      await page.getByRole('button', { name: /^Example office/ }).click()
      await page.getByRole('heading', { name: 'Joined map' }).waitFor()
    },
    async shot(step) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), step)
      assert.ok(
        await page.locator('#panel').evaluate((d) => !d.open || d.scrollWidth <= d.clientWidth),
        step + ' is wider than the screen',
      )
      if (!process.env.R360_SHOTS) return
      const whole = await page.evaluate(() => {
        const open = document.querySelector('dialog[open]')
        return (open || document.documentElement).scrollHeight
      })
      await page.setViewportSize({ width, height: Math.max(height, whole + 4) })
      await page.waitForTimeout(200)
      await page.screenshot({
        path: join(process.env.R360_SHOTS, `${name}-${++count}-${step}.png`),
      })
      await page.setViewportSize({ width, height })
    },
  }
}
const joinRow = (page, label) =>
  page.locator('.joined .line', { hasText: label }).getByRole('button', { name: 'Join' })

try {
  const phone = await device('phone', 390, 844, true)
  await phone.session()
  await phone.shot('session')
  await joinRow(phone.page, 'East rooms').click()
  await phone.shot('start')
  await phone.tap('Join')
  await phone.see('Matching the walk with the map')
  await phone.shot('progress')
  await phone.page.context().close()
  console.log('A join started on a phone, and the phone is gone')

  const laptop = await device('laptop', 1280, 800, false)
  await laptop.session()
  await laptop.page.getByRole('button', { name: /East rooms Ready for your answer/ }).click()
  await laptop.see('Lines up with the map')
  await laptop.see('1: 0.7 × 0.7 × 1.1 m, from Lift lobby')
  await laptop.page.locator('.join-legend').waitFor()
  // It only watches, so it can look but not decide
  for (const name of ['Use the new map', 'Keep the old map', 'Walk it again'])
    assert.equal(await laptop.page.getByRole('button', { name }).count(), 0, name)
  const small = await device('small', 320, 568, true)
  await small.session()
  await small.page.getByRole('button', { name: /East rooms Ready/ }).click()
  await small.see('Lines up with the map')
  await small.page.locator('.join-legend').waitFor()
  await small.shot('watching')

  await laptop.page.locator('#panelTake').click()
  await laptop.page.locator('#confirm').click()
  await laptop.page.getByLabel(/^1: 0.7/).check()
  await laptop.shot('review')
  await laptop.tap('Use the new map')
  await laptop.see('This is now the map')
  await small.see('This is now the map')
  await laptop.tap('Open the map')
  await laptop.see('Version 3')
  await laptop.page.getByRole('button', { name: /^Version 1/ }).click()
  await laptop.tap('Use this version')
  await laptop.page.locator('.rows .line', { hasText: 'Version 1' }).getByText('In use').waitFor()
  await laptop.shot('versions')
  await laptop.page.getByRole('button', { name: /^Version 3/ }).click()
  await laptop.tap('Use this version')
  await laptop.page.locator('.rows .line', { hasText: 'Version 3' }).getByText('In use').waitFor()
  console.log('Accepted on a laptop without the object that is gone, went back, and forward again')

  gone = true
  await laptop.tap('‹ Back')
  await joinRow(laptop.page, 'Plant room').click()
  await laptop.tap('Join')
  await laptop.see('Waiting to join')
  await laptop.see(/second computer does not answer/)
  await laptop.shot('waiting')
  gone = false
  await laptop.see('Not sure')
  await laptop.page.locator('.join-legend').waitFor()
  await laptop.shot('not-sure')
  await laptop.tap('Keep the old map')
  await laptop.page.getByRole('button', { name: /Plant room Draft, not used/ }).waitFor()
  await joinRow(laptop.page, 'Car park').click()
  await laptop.tap('Join')
  await laptop.page.getByRole('heading', { name: 'Poor match' }).waitFor()
  await laptop.see(/may be in the wrong place/)
  await laptop.page.locator('.join-legend').waitFor()
  await laptop.shot('poor')
  await laptop.tap('Keep the old map')
  await laptop.page.getByRole('button', { name: /Car park Draft, not used/ }).click()
  await laptop.tap('Look at it again')
  await laptop.tap('Use it anyway')
  await laptop.see('This is now the map')
  await laptop.tap('Open the map')
  await laptop.page.locator('.rows .line', { hasText: 'Poor match' }).getByText('In use').waitFor()
  await laptop.page.locator('.join-versions').scrollIntoViewIfNeeded()
  await laptop.shot('poor-in-use')
  await laptop.page.getByRole('button', { name: /^Version 3/ }).click()
  await laptop.tap('Use this version')
  await laptop.page.locator('.rows .line', { hasText: 'Version 3' }).getByText('In use').waitFor()
  console.log(
    'A lost second computer, a doubtful walk and a poor match are shown for what they are. The poor one was used and undone',
  )

  await laptop.tap('‹ Back')
  await laptop.tap('Continue this map')
  await laptop.page.getByRole('button', { name: 'Set up the walk' }).waitFor()
  await laptop.shot('continue')
  await laptop.tap('Set up the walk')
  await laptop.page.locator('#panel').waitFor({ state: 'hidden' })
  await laptop.page.getByLabel('Section', { exact: true }).fill('Second try')
  await laptop.tap('Check connection')
  await laptop.tap('Start mapping')
  await laptop.page.locator('#confirm').click()
  await laptop.page.getByText('Building map', { exact: true }).waitFor()
  await laptop.tap('Stop mapping')
  await laptop.page.locator('#confirm').click()
  await laptop.page.getByText('Map saved', { exact: true }).waitFor()
  await laptop.session()
  await laptop.page.getByRole('button', { name: /Second try Ready for your answer/ }).waitFor()
  await laptop.shot('joined-by-itself')
  console.log('A walk recorded with Continue this map joined by itself')
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  joins.close()
  server.close()
  server.closeAllConnections()
  example.clear()
  rmSync(dir, { recursive: true, force: true })
}
